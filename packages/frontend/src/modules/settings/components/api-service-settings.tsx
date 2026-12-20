import { Pencil } from "lucide-react";
import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type FormEvent,
  type Ref,
} from "react";
import {
  integrationServiceOptions,
  integrationServiceMutation,
  integrationServiceQueryKey,
} from "@/shared/api/integration-service";
import type { GetApiServiceResponse } from "@/shared/api/generated/types.gen";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { IntegrationCopyButton } from "./integration-copy-button";
import { SettingsPageFooter } from "./settings-page-footer";
import { useSettingsDraftGuard } from "./settings-draft-guard";
import { useIntegrationCopy } from "../use-integration-copy";
import {
  useIntegrationService,
  type IntegrationServiceRead,
} from "../api/integration-queries";
import { SettingsFieldGroup, SettingsFieldRow } from "./settings-field-group";
import {
  SettingsCard,
  SettingsGroup,
  SettingsRow,
} from "./settings-section-layout";
import { ServiceStatus } from "./integration-service-status";

type ServiceDraft = {
  ip: string;
  port: string;
  enabled: boolean;
  publicURL: string;
};

/** 客户端通过代理访问时，保留独立的本机监听地址。 */
function matchesListener(base: string, ip: string, port: number) {
  try {
    const url = new URL(base);
    const publicPort = Number(
      url.port || (url.protocol === "https:" ? 443 : 80),
    );
    return url.hostname.replace(/^\[|\]$/g, "") === ip && publicPort === port;
  } catch {
    return false;
  }
}

export function APIServiceSettings({
  service: sharedService,
  editorRef,
}: { service?: IntegrationServiceRead; editorRef?: Ref<() => void> } = {}) {
  const t = useIntegrationCopy();
  const id = useId();
  const formId = `${id}-config`;
  const client = useQueryClient();
  const service = useIntegrationService(sharedService);
  const [copyFailed, setCopyFailed] = useState(false);
  const [draft, setDraft] = useState<ServiceDraft>();
  const [baseline, setBaseline] = useState<ServiceDraft>();
  const [readbackFailed, setReadbackFailed] = useState(false);
  const [awaitingReadback, setAwaitingReadback] = useState(false);
  const draftVersion = useRef(0);
  const savedVersion = useRef<number | undefined>(undefined);
  const readbackRun = useRef(0);
  function changeDraft(value: ServiceDraft) {
    draftVersion.current += 1;
    setDraft(value);
  }
  const dirty = Boolean(
    draft &&
    baseline &&
    (draft.ip !== baseline.ip ||
      draft.port !== baseline.port ||
      draft.enabled !== baseline.enabled ||
      draft.publicURL !== baseline.publicURL),
  );
  function closeEditor() {
    draftVersion.current += 1;
    setDraft(undefined);
    save.reset();
    requestAnimationFrame(() => document.getElementById(`${id}-edit`)?.focus());
  }
  async function refreshSaved() {
    const run = ++readbackRun.current;
    const version = draftVersion.current;
    try {
      await client.invalidateQueries(
        { queryKey: integrationServiceQueryKey() },
        { throwOnError: true },
      );
      if (run !== readbackRun.current) return;
      setReadbackFailed(false);
      setAwaitingReadback(false);
      // 读取期间的新输入与后续提交属于新版本，旧回调不能退出该编辑。
      if (version === draftVersion.current && version === savedVersion.current)
        closeEditor();
    } catch {
      if (run === readbackRun.current) setReadbackFailed(true);
    }
  }
  // 两个入口共享读回结果，一次写入确认完毕后再接受下一次提交。
  const mutationKey = integrationServiceQueryKey();
  const updatingService = useIsMutating({ mutationKey }) > 0;
  const save = useMutation({
    ...integrationServiceMutation(),
    mutationKey,
    onSuccess: async (_receipt, variables) => {
      // 写入回执已成功，后续读取失败不能让重试重复提交同一配置。
      const saved = {
        ip: variables.body.ip,
        port: String(variables.body.port),
        enabled: variables.body.enabled === true,
        publicURL: variables.body.publicBaseUrl ?? "",
      };
      draftVersion.current += 1;
      savedVersion.current = draftVersion.current;
      setDraft(saved);
      setBaseline(saved);
      setAwaitingReadback(true);
      setCopyFailed(false);
      const queryKey = integrationServiceOptions().queryKey;
      const updatedAt = client.getQueryState(queryKey)?.dataUpdatedAt ?? 0;
      await client.cancelQueries({ queryKey });
      // 回执确认接受字段；canonical URL与实际可用性仍等待GET，不把旧缓存当新配置。
      client.setQueryData<GetApiServiceResponse>(
        queryKey,
        (current) => ({
          ...current,
          ip: saved.ip,
          port: Number(saved.port),
          enabled: saved.enabled,
          publicBaseUrl: undefined,
          available: undefined,
          errorCode: undefined,
        }),
        { updatedAt },
      );
      await refreshSaved();
    },
  });
  useSettingsDraftGuard({ dirty, pending: save.isPending });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft || !dirty || invalid || updatingService || save.isPending)
      return;
    readbackRun.current += 1;
    save.mutate({
      body: {
        ip: draft.ip.trim(),
        port: Number(draft.port),
        enabled: draft.enabled,
        publicBaseUrl: draft.publicURL.trim(),
      },
    });
  }
  const invalid =
    !draft?.ip.trim() ||
    !Number.isInteger(Number(draft.port)) ||
    Number(draft.port) < 1 ||
    Number(draft.port) > 65535;
  const base = service.data?.publicBaseUrl ?? "";
  const configuredEnabled = awaitingReadback
    ? baseline?.enabled
    : service.data?.enabled;
  const address =
    awaitingReadback && !draft
      ? t("pendingPublicURL")
      : base ||
        t(
          service.error || typeof service.data?.available !== "boolean"
            ? "pendingPublicURL"
            : "noPublicURL",
        );
  const canEdit =
    !awaitingReadback &&
    !service.error &&
    typeof service.data?.available === "boolean";
  function openEditor() {
    if (draft || !canEdit) return;
    const values = {
      ip: service.data?.ip ?? "",
      port: String(service.data?.port ?? ""),
      enabled: service.data?.enabled === true,
      publicURL: base,
    };
    setBaseline(values);
    changeDraft(values);
    save.reset();
  }
  useImperativeHandle(editorRef, () => () => {
    openEditor();
    // MCP 依赖 API 开关；保留已打开的表单和所有未提交输入。
    requestAnimationFrame(() =>
      document.getElementById(`${id}-enabled`)?.focus(),
    );
  });
  const copyAction = base ? (
    <IntegrationCopyButton
      value={base}
      label={t("copyAddress")}
      successLabel={t("copiedAddress")}
      disabled={!canEdit}
      onErrorChange={setCopyFailed}
    />
  ) : null;
  const { ip, port } = service.data ?? {};
  return (
    <>
      <SettingsGroup
        title={t("service")}
        trailing={
          !draft && service.data ? (
            <Button
              id={`${id}-edit`}
              type="button"
              size="settings"
              variant="settings-outline"
              aria-label={t("editConnection")}
              disabled={!canEdit}
              onClick={openEditor}
            >
              <Pencil aria-hidden="true" />
              {t("editConfiguration")}
            </Button>
          ) : undefined
        }
      >
        <SettingsCard data-od-id="api-service">
          {service.isPending ? (
            <SettingsRow
              grouped
              role="status"
              aria-busy="true"
              aria-label={t("serviceStatus")}
              className="settings-service-row"
              title={<Skeleton className="h-4 w-56 max-w-full" />}
            >
              <Skeleton className="h-5 w-12" />
            </SettingsRow>
          ) : !service.data ? (
            <div className="px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p role="alert" className="type-resource-body text-destructive">
                  {localApiErrorMessage(service.error, t("readFailed"))}
                </p>
                <Button
                  type="button"
                  size="settings"
                  variant="settings-outline"
                  disabled={service.isFetching}
                  onClick={() => void service.refetch()}
                >
                  {t("retry")}
                </Button>
              </div>
            </div>
          ) : (
            <>
              {!draft && !awaitingReadback && !service.error ? (
                <SettingsRow
                  grouped
                  className="settings-service-row"
                  title={
                    <span className="settings-service-address">
                      <span>{t("address")}</span>
                      {base ? <code>{address}</code> : <span>{address}</span>}
                      {copyAction}
                    </span>
                  }
                  description={
                    ip && port && !matchesListener(base, ip, port) ? (
                      <span className="select-text">
                        {t("ip")} <span>{ip}</span> · {t("port")}{" "}
                        <span>{port}</span>
                      </span>
                    ) : null
                  }
                >
                  <ServiceStatus tab="api" service={service} />
                </SettingsRow>
              ) : (
                <form id={formId} onSubmit={submit} className="ui-ss-rise">
                  <SettingsFieldGroup surface="plain">
                    <SettingsFieldRow
                      label={t(
                        draft
                          ? awaitingReadback
                            ? "lastReadPublicURL"
                            : "savedPublicURL"
                          : "publicURL",
                      )}
                    >
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <p className="type-resource-body min-w-0 flex-1 break-all select-text">
                          {address}
                        </p>
                        {draft || !awaitingReadback ? copyAction : null}
                      </div>
                    </SettingsFieldRow>
                    <SettingsFieldRow
                      label={t("ip")}
                      htmlFor={draft ? `${id}-ip` : undefined}
                    >
                      {draft ? (
                        <div className="grid gap-2">
                          <Input
                            appearance="catalog"
                            id={`${id}-ip`}
                            value={draft.ip}
                            placeholder="127.0.0.1"
                            onChange={(event) =>
                              changeDraft({ ...draft, ip: event.target.value })
                            }
                            disabled={save.isPending}
                          />
                          <p className="type-ui text-content-secondary">
                            {t("ipHelp")}
                          </p>
                        </div>
                      ) : (
                        <p className="type-resource-body break-all select-text">
                          {(awaitingReadback
                            ? baseline?.ip
                            : service.data.ip) || t("unknownValue")}
                        </p>
                      )}
                    </SettingsFieldRow>
                    <SettingsFieldRow
                      label={t("port")}
                      htmlFor={draft ? `${id}-port` : undefined}
                    >
                      {draft ? (
                        <div className="grid gap-2">
                          <Input
                            appearance="catalog"
                            id={`${id}-port`}
                            type="number"
                            value={draft.port}
                            min={1}
                            max={65535}
                            placeholder="8431"
                            onChange={(event) =>
                              changeDraft({
                                ...draft,
                                port: event.target.value,
                              })
                            }
                            disabled={save.isPending}
                          />
                          <p className="type-ui text-content-secondary">
                            {t("portHelp")}
                          </p>
                        </div>
                      ) : (
                        <p className="type-resource-body select-text">
                          {(awaitingReadback
                            ? baseline?.port
                            : service.data.port) ?? t("unknownValue")}
                        </p>
                      )}
                    </SettingsFieldRow>
                    <SettingsFieldRow
                      label={t("enabled")}
                      htmlFor={draft ? `${id}-enabled` : undefined}
                    >
                      {draft ? (
                        <Switch
                          id={`${id}-enabled`}
                          checked={draft.enabled}
                          onClick={() =>
                            changeDraft({ ...draft, enabled: !draft.enabled })
                          }
                          disabled={save.isPending}
                        />
                      ) : (
                        <p className="type-resource-body">
                          {t(
                            typeof configuredEnabled !== "boolean"
                              ? "unknownValue"
                              : configuredEnabled
                                ? "configurationEnabled"
                                : "configurationDisabled",
                          )}
                        </p>
                      )}
                    </SettingsFieldRow>
                    {draft ? (
                      <SettingsFieldRow
                        label={t("publicURL")}
                        htmlFor={`${id}-url`}
                      >
                        <div className="grid gap-2">
                          <Input
                            appearance="catalog"
                            id={`${id}-url`}
                            value={draft.publicURL}
                            placeholder={t("publicURLPlaceholder")}
                            onChange={(event) =>
                              changeDraft({
                                ...draft,
                                publicURL: event.target.value,
                              })
                            }
                            disabled={save.isPending}
                          />
                          <p className="type-ui text-content-secondary">
                            {t("publicURLHelp")}
                          </p>
                        </div>
                      </SettingsFieldRow>
                    ) : null}
                  </SettingsFieldGroup>
                </form>
              )}
              {copyFailed ? (
                <p
                  role="alert"
                  className="type-resource-body text-destructive px-4 py-3"
                >
                  {t("mcp.copyFailed")}
                </p>
              ) : null}
              {readbackFailed ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <p
                    role="alert"
                    className="type-resource-body text-destructive"
                  >
                    {t("savedReadFailed")}
                  </p>
                  <Button
                    type="button"
                    size="settings"
                    variant="settings-outline"
                    disabled={service.isFetching || save.isPending}
                    onClick={() => void refreshSaved()}
                  >
                    {t("retry")}
                  </Button>
                </div>
              ) : service.error ? (
                <div className="px-4 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p
                      role="alert"
                      className="type-resource-body text-destructive"
                    >
                      {localApiErrorMessage(service.error, t("readFailed"))}
                    </p>
                    <Button
                      type="button"
                      size="settings"
                      variant="settings-outline"
                      disabled={service.isFetching}
                      onClick={() => void service.refetch()}
                    >
                      {t("retry")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </SettingsCard>
      </SettingsGroup>
      {draft ? (
        <SettingsPageFooter>
          <div
            className="type-resource-body min-w-0 flex-1"
            role={save.error ? "alert" : undefined}
          >
            {save.error ? (
              <span className="text-destructive">
                {localApiErrorMessage(save.error, t("failed"))}
              </span>
            ) : dirty ? (
              t("unsavedChanges")
            ) : null}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="settings"
              variant="ghost"
              disabled={save.isPending}
              onClick={closeEditor}
            >
              {t("cancel")}
            </Button>
            <Button
              type="submit"
              size="settings"
              form={formId}
              disabled={!dirty || invalid || updatingService || save.isPending}
              aria-busy={save.isPending}
            >
              {t(save.isPending ? "saving" : "save")}
            </Button>
          </div>
        </SettingsPageFooter>
      ) : null}
    </>
  );
}
