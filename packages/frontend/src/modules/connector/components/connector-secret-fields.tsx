import { Plus, Trash2 } from "lucide-react";
import { useId, useRef } from "react";
import { useTranslation } from "react-i18next";

import { SettingsFormField, SettingsRow } from "@/modules/settings";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import type { SecretField } from "../model/types";

export function ConnectorSecretFields({
  builtIn,
  pending,
  fields,
  kind,
  error,
  onChange,
}: {
  builtIn: boolean;
  pending: boolean;
  fields: SecretField[];
  kind: "environment" | "headers";
  error?: string;
  onChange: (fields: SecretField[]) => void;
}) {
  const { t } = useTranslation("connector");
  const variable = kind === "environment";
  const id = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const newRow = useRef<string | null>(null);
  if (builtIn && !fields.length) return null;

  const add = () => {
    const draftId = crypto.randomUUID();
    newRow.current = draftId;
    onChange([...fields, { draftId, name: "", value: "" }]);
  };
  const update = (field: SecretField, patch: Partial<SecretField>) => {
    onChange(
      fields.map((item) => (item === field ? { ...field, ...patch } : item)),
    );
  };
  const invalid = error
    ? fields.find((field) => !field.name?.trim())
    : undefined;

  return (
    <SettingsRow
      grouped
      aria-labelledby={id}
      title={<span id={id}>{t(`form.${kind}`)}</span>}
      content={
        fields.length > 0 && (
          <TooltipProvider>
            <div className="@container/secrets grid min-w-0 gap-3">
              {fields.map((field) => {
                const key = field.id ?? field.draftId ?? field.name;
                const removeLabel = [t("form.removeSecret"), field.name?.trim()]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <div key={key} className="flex min-w-0 flex-wrap gap-2">
                    <div className="grid min-w-0 flex-1 basis-60 gap-3 @min-[30rem]/secrets:grid-cols-[minmax(0,1fr)_minmax(0,1.3fr)]">
                      <SettingsFormField
                        layout="stack"
                        label={t(
                          variable ? "form.variableName" : "form.headerName",
                        )}
                        required={!builtIn}
                        error={field === invalid ? error : undefined}
                      >
                        <Input
                          ref={(node) => {
                            if (node && newRow.current === field.draftId) {
                              newRow.current = null;
                              node.focus();
                            }
                          }}
                          value={field.name ?? ""}
                          disabled={builtIn || pending}
                          placeholder={variable ? "API_TOKEN" : "Authorization"}
                          onChange={(event) =>
                            update(field, { name: event.target.value })
                          }
                        />
                      </SettingsFormField>
                      <SettingsFormField
                        layout="stack"
                        label={t(
                          variable ? "form.variableValue" : "form.headerValue",
                        )}
                      >
                        <Input
                          type="password"
                          revealPassword={{
                            show: t("form.showValue"),
                            hide: t("form.hideValue"),
                          }}
                          spellCheck={false}
                          autoCapitalize="none"
                          autoComplete="new-password"
                          disabled={pending}
                          value={field.value ?? ""}
                          placeholder={
                            field.clear
                              ? t("form.secretWillClear")
                              : field.configured
                                ? t("form.secretKeep")
                                : t(
                                    variable
                                      ? "form.variableValuePlaceholder"
                                      : "form.headerValuePlaceholder",
                                  )
                          }
                          onChange={(event) =>
                            update(field, {
                              clear: undefined,
                              value: event.target.value,
                            })
                          }
                        />
                      </SettingsFormField>
                    </div>
                    <div className="ml-auto flex items-center gap-1 self-end @min-[30rem]/secrets:mt-6 @min-[30rem]/secrets:self-start">
                      {field.configured && (
                        <Button
                          type="button"
                          size="settings"
                          variant={
                            field.clear ? "settings-outline" : "danger-quiet"
                          }
                          disabled={pending}
                          onClick={() =>
                            update(field, {
                              clear: field.clear ? undefined : true,
                              value: "",
                            })
                          }
                        >
                          {field.clear
                            ? t("form.undoClear")
                            : t("form.clearSecret")}
                        </Button>
                      )}
                      {!builtIn && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon-sm"
                              variant="danger-quiet"
                              className="size-control-md"
                              disabled={pending}
                              aria-label={removeLabel}
                              onClick={() => {
                                onChange(
                                  fields.filter((item) => item !== field),
                                );
                                addButton.current?.focus();
                              }}
                            >
                              <Trash2 aria-hidden />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>{removeLabel}</TooltipContent>
                        </Tooltip>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </TooltipProvider>
        )
      }
    >
      {!builtIn && (
        <Button
          ref={addButton}
          type="button"
          size="settings"
          variant="settings-outline"
          disabled={pending}
          onClick={add}
        >
          <Plus aria-hidden />
          {t("form.addSecret")}
        </Button>
      )}
    </SettingsRow>
  );
}
