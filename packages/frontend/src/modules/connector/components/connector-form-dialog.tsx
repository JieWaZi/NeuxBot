import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  SettingsFieldGroup,
  SettingsFormField as FormField,
} from "@/modules/settings";
import {
  createWakerConnectorMutation,
  invalidateVisibleConnectorQueries,
  updateWakerConnectorMutation,
} from "../api/connector-queries";
import {
  connectorTrustFieldsChanged,
  connectorTimeoutMsFromSeconds,
  parseArguments,
  toConnectorFormValue,
} from "../model/connector-view";
import {
  type ConnectorFormValue,
  type ConnectorRecord,
  type SecretField,
} from "../model/types";
import { Button } from "@/shared/ui/button";
import { Checkbox } from "@/shared/ui/checkbox";
import { Dialog, DialogContent } from "@/shared/ui/dialog";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { Input } from "@/shared/ui/input";
import { cn } from "@/shared/lib/cn";
import {
  SettingsPaneFooter,
  SettingsPaneHeader,
} from "@/shared/ui/settings-pane";
import { ResourcePageFooter } from "@/shared/ui/resource-page";
import { ResourceFormBody } from "@/shared/ui/resource-form";
import { ResourceCategoryInput } from "@/shared/ui/resource-category-field";
import { Textarea } from "@/shared/ui/textarea";
import { ConnectorSecretFields } from "./connector-secret-fields";

const validationMessages = {
  name: "form.nameRequired",
  command: "form.commandRequired",
  argumentsText: "form.argumentsInvalid",
  url: "form.urlRequired",
  timeoutSeconds: "form.timeoutInvalid",
  environment: "form.secretNameRequired",
  headers: "form.secretNameRequired",
  trust: "form.trustRequired",
} as const;

type InvalidField = keyof typeof validationMessages;

type Props = {
  connector?: ConnectorRecord;
  onOpenChange: (open: boolean) => void;
  onSaved?: (connectorId: string) => void;
  open: boolean;
  wakerId: string;
};

export function ConnectorFormDialog({ open, onOpenChange, ...props }: Props) {
  const { t } = useTranslation("connector");
  if (!open) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={props.connector ? t("form.editTitle") : t("form.createTitle")}
        size="lg"
        layout="form"
      >
        <ConnectorForm
          {...props}
          appearance="dialog"
          onCancel={() => onOpenChange(false)}
          onSaved={(id) => {
            onOpenChange(false);
            props.onSaved?.(id);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

/** 新建页与详情编辑使用同一配置及敏感值提交逻辑。 */
export function ConnectorForm({
  connector,
  onSaved,
  onCancel,
  wakerId,
  appearance = "page",
  renderHeader,
}: {
  connector?: ConnectorRecord;
  onSaved?: (connectorId: string) => void;
  onCancel?: () => void;
  wakerId: string;
  appearance?: "page" | "dialog" | "pane";
  renderHeader?: (transportControl: ReactNode) => ReactNode;
}) {
  const { t } = useTranslation("connector");
  const queryClient = useQueryClient();
  const formId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const pane = appearance === "pane";
  const initialValue = toConnectorFormValue(connector);
  const [form, setForm] = useState<ConnectorFormValue>(initialValue);
  const [trustConfirmed, setTrustConfirmed] = useState(false);
  const [issue, setIssue] = useState<{ field: InvalidField }>();
  useEffect(() => {
    if (issue)
      formRef.current
        ?.querySelector<HTMLElement>('[aria-invalid="true"]')
        ?.focus();
  }, [issue]);
  const fieldError = (field: InvalidField) =>
    issue?.field === field ? t(validationMessages[field]) : undefined;
  const change = (patch: Partial<ConnectorFormValue>) => {
    setForm((current) => ({ ...current, ...patch }));
    if (issue && (issue.field in patch || patch.transport)) setIssue(undefined);
  };
  const createConnector = useMutation(
    withLocalErrorMutation(createWakerConnectorMutation()),
  );
  const updateConnector = useMutation(
    withLocalErrorMutation(updateWakerConnectorMutation()),
  );
  const builtIn = connector?.scope === "built_in";
  const trustChanged =
    !builtIn &&
    connectorTrustFieldsChanged(connector ? initialValue : undefined, form);
  const pending = createConnector.isPending || updateConnector.isPending;
  const stdio = form.transport === "stdio";
  const secretField = stdio ? "environment" : "headers";
  const trustError = fieldError("trust");

  const save = async () => {
    const normalizedName = form.name.trim();
    const timeoutMs = connectorTimeoutMsFromSeconds(form.timeoutSeconds);
    if (!normalizedName) {
      setIssue({ field: "name" });
      return;
    }
    if (stdio && !form.command.trim()) {
      setIssue({ field: "command" });
      return;
    }
    if (!stdio && !/^https?:\/\//i.test(form.url.trim())) {
      setIssue({ field: "url" });
      return;
    }
    let commandArguments: string[];
    try {
      commandArguments = stdio ? parseArguments(form.argumentsText) : [];
    } catch {
      setIssue({ field: "argumentsText" });
      return;
    }
    if (timeoutMs === null) {
      setIssue({ field: "timeoutSeconds" });
      return;
    }
    if (form[secretField].some((item) => !item.name?.trim())) {
      setIssue({ field: secretField });
      return;
    }
    if (trustChanged && !trustConfirmed) {
      setIssue({ field: "trust" });
      return;
    }

    setIssue(undefined);
    const body = {
      arguments: commandArguments,
      command: stdio ? form.command.trim() : "",
      description: form.description.trim(),
      categories: form.categories,
      environment: stdio ? toSecretInputs(form.environment) : [],
      headers: stdio ? [] : toSecretInputs(form.headers),
      name: normalizedName,
      timeoutMs,
      transport: form.transport,
      trustConfirmed: trustChanged ? trustConfirmed : false,
      url: stdio ? "" : form.url.trim(),
    };
    try {
      const result = connector?.id
        ? await updateConnector.mutateAsync({
            path: { connectorId: connector.id, wakerId },
            body,
          })
        : await createConnector.mutateAsync({ path: { wakerId }, body });
      await invalidateVisibleConnectorQueries(queryClient);
      onSaved?.(result.connector?.id ?? connector?.id ?? "");
    } catch {
      // React Query 保存错误，由表单就近展示。
    }
  };

  const error =
    !issue && (createConnector.error || updateConnector.error)
      ? localApiErrorMessage(
          createConnector.error ?? updateConnector.error,
          t("form.saveFailed"),
        )
      : "";
  const dirty =
    JSON.stringify(form) !== JSON.stringify(initialValue) || trustConfirmed;
  const reset = () => {
    setForm(toConnectorFormValue(connector));
    setTrustConfirmed(false);
    setIssue(undefined);
    createConnector.reset();
    updateConnector.reset();
  };
  const transportControl = (
    <SegmentedControl
      appearance="catalog-form"
      size="sm"
      ariaLabel={t("form.transport")}
      value={form.transport}
      disabled={builtIn || pending}
      options={
        [
          { value: "stdio", label: t("transport.stdio") },
          {
            value: "streamable_http",
            label: t("transport.streamable_http"),
          },
          { value: "sse", label: t("transport.sse") },
        ] as const
      }
      onValueChange={(transport) => change({ transport })}
    />
  );
  const footerContent = (
    <>
      {(dirty || error) && (
        <p
          role={error ? "alert" : "status"}
          className={
            error
              ? "text-destructive type-caption min-w-0 [overflow-wrap:anywhere]"
              : "text-resource-muted type-caption"
          }
        >
          {error || t("form.unsaved")}
        </p>
      )}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size={pane ? "md" : "catalog-form"}
          variant={pane ? "secondary" : "catalog-ghost"}
          disabled={pending}
          onClick={appearance === "page" ? reset : onCancel}
        >
          {appearance === "page" ? t("form.reset") : t("common:cancel")}
        </Button>
        <Button
          type="submit"
          form={formId}
          size={pane ? "md" : "catalog-form"}
          variant={pane ? "primary" : "catalog-primary"}
          loading={pending}
          disabled={pane && !dirty}
        >
          {pending ? t("form.saving") : t("common:save")}
        </Button>
      </div>
    </>
  );
  return (
    <form
      data-slot="connector-form"
      ref={formRef}
      id={formId}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
        !pane && "gap-6",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) void save();
      }}
    >
      {pane && onCancel ? (
        <SettingsPaneHeader
          title={t("form.createTitle")}
          onBack={onCancel}
          backDisabled={pending}
        />
      ) : (
        renderHeader?.(transportControl)
      )}
      <ResourceFormBody
        appearance={appearance}
        slot="connector-form-content"
        control={!renderHeader && transportControl}
      >
        <SettingsFieldGroup title={t("form.basicInfo")}>
          <FormField
            label={t("form.name")}
            required={!builtIn}
            error={fieldError("name")}
          >
            <Input
              appearance="catalog"
              value={form.name}
              disabled={builtIn || pending}
              placeholder={t("form.namePlaceholder")}
              maxLength={120}
              onChange={(event) => change({ name: event.target.value })}
            />
          </FormField>
          <FormField label={t("form.connectorDescription")}>
            <Textarea
              appearance="catalog"
              value={form.description}
              placeholder={t("form.descriptionPlaceholder")}
              disabled={builtIn || pending}
              onChange={(event) => change({ description: event.target.value })}
            />
          </FormField>
          <FormField label={t("common:resourceCategory.label")}>
            <ResourceCategoryInput
              type="connector"
              value={form.categories}
              onValueChange={(categories) => change({ categories })}
              disabled={pending}
            />
          </FormField>
        </SettingsFieldGroup>

        <SettingsFieldGroup title={t("detail.configuration")}>
          {stdio ? (
            <>
              <FormField
                label={t("form.command")}
                required={!builtIn}
                error={fieldError("command")}
              >
                <Input
                  appearance="catalog"
                  value={form.command}
                  disabled={builtIn || pending}
                  placeholder="npx"
                  onChange={(event) => change({ command: event.target.value })}
                />
              </FormField>
              <FormField
                label={t("form.arguments")}
                help={builtIn ? undefined : t("form.argumentsHelp")}
                error={fieldError("argumentsText")}
              >
                <Input
                  appearance="catalog"
                  value={form.argumentsText}
                  disabled={builtIn || pending}
                  placeholder="-y @modelcontextprotocol/server-example"
                  onChange={(event) =>
                    change({ argumentsText: event.target.value })
                  }
                />
              </FormField>
            </>
          ) : (
            <FormField
              label={t("form.url")}
              required={!builtIn}
              help={builtIn ? undefined : t("form.urlHelp")}
              error={fieldError("url")}
            >
              <Input
                appearance="catalog"
                type="url"
                value={form.url}
                disabled={builtIn || pending}
                placeholder="https://example.com/mcp"
                onInvalid={(event) => {
                  event.preventDefault();
                  setIssue({ field: "url" });
                }}
                onChange={(event) => change({ url: event.target.value })}
              />
            </FormField>
          )}
          {connector && (
            <FormField
              label={t("form.timeout")}
              required={!builtIn}
              help={builtIn ? undefined : t("form.timeoutHelp")}
              error={fieldError("timeoutSeconds")}
            >
              <Input
                appearance="catalog"
                type="number"
                placeholder="10"
                min={0.1}
                max={300}
                step={0.001}
                value={form.timeoutSeconds}
                disabled={builtIn || pending}
                onInvalid={(event) => {
                  event.preventDefault();
                  setIssue({ field: "timeoutSeconds" });
                }}
                onChange={(event) =>
                  change({ timeoutSeconds: event.target.value })
                }
              />
            </FormField>
          )}
          <ConnectorSecretFields
            key={secretField}
            builtIn={builtIn}
            pending={pending}
            fields={form[secretField]}
            label={t(`form.${secretField}`)}
            namePlaceholder={stdio ? "API_TOKEN" : "Authorization"}
            error={fieldError(secretField)}
            onChange={(fields) => change({ [secretField]: fields })}
          />
        </SettingsFieldGroup>

        {trustChanged && (
          <label className="bg-resource-surface flex min-w-0 cursor-pointer items-start gap-3 rounded-lg p-4">
            <Checkbox
              disabled={pending}
              checked={trustConfirmed}
              aria-labelledby={`${formId}-trust`}
              aria-describedby={`${formId}-trust-help${trustError ? ` ${formId}-trust-error` : ""}`}
              aria-required
              aria-invalid={Boolean(trustError)}
              onCheckedChange={(checked) => {
                setTrustConfirmed(checked === true);
                if (issue?.field === "trust") setIssue(undefined);
              }}
            />
            <span className="grid min-w-0 gap-1">
              <span
                id={`${formId}-trust`}
                className="type-body text-resource-content font-medium"
              >
                {t("form.trustTitle")}
              </span>
              <span
                id={`${formId}-trust-help`}
                className="text-resource-secondary type-ui"
              >
                {t("form.trustDescription")}
              </span>
              {trustError && (
                <span
                  role="alert"
                  id={`${formId}-trust-error`}
                  className="text-destructive type-ui"
                >
                  {trustError}
                </span>
              )}
            </span>
          </label>
        )}
        {builtIn && (
          <p className="bg-resource-surface text-resource-secondary type-body rounded-lg p-4">
            {t("form.builtInHelp")}
          </p>
        )}
      </ResourceFormBody>
      {appearance === "pane" ? (
        <SettingsPaneFooter
          data-slot="connector-form-footer"
          aria-label={t("form.saveStatus")}
        >
          {footerContent}
        </SettingsPaneFooter>
      ) : dirty || error || appearance === "dialog" ? (
        <ResourcePageFooter
          appearance={appearance}
          data-slot="connector-form-footer"
          aria-label={t("form.saveStatus")}
        >
          {footerContent}
        </ResourcePageFooter>
      ) : null}
    </form>
  );
}

function toSecretInputs(fields: SecretField[]) {
  return fields.map((field) => ({
    clear: field.clear ?? false,
    id: field.id,
    name: field.name?.trim() ?? "",
    value: field.value ?? "",
  }));
}
