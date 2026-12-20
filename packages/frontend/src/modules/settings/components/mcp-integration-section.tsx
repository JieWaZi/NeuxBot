import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { useId, useState } from "react";
import {
  integrationMcpServiceMutation,
  integrationServiceQueryKey,
} from "@/shared/api/integration-service";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Switch } from "@/shared/ui/switch";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  SettingsCard,
  SettingsGroup,
  SettingsRow,
} from "./settings-section-layout";
import { mcpClientConfig, mcpConnection } from "../lib/mcp-connection";
import { IntegrationCopyButton } from "./integration-copy-button";
import { ServiceStatus } from "./integration-service-status";
import { useIntegrationCopy } from "../use-integration-copy";
import {
  useIntegrationService,
  type IntegrationServiceRead,
} from "../api/integration-queries";

export function MCPIntegrationSection({
  onOpenAPI,
  service: sharedService,
}: {
  onOpenAPI?: () => void;
  service?: IntegrationServiceRead;
}) {
  const t = useIntegrationCopy();
  const id = useId();
  const client = useQueryClient();
  const service = useIntegrationService(sharedService);
  const connection = mcpConnection(service.data?.publicBaseUrl);
  const config = connection ? mcpClientConfig(connection.url) : undefined;
  const [copyFailed, setCopyFailed] = useState(false);
  const enabled = service.data?.mcpEnabled;
  const apiEnabled = service.data?.enabled;
  const known =
    typeof enabled === "boolean" &&
    typeof apiEnabled === "boolean" &&
    !service.error;
  const effective = apiEnabled === true && enabled === true;
  // 两个入口共享读回结果，一次写入确认完毕后再接受下一次提交。
  const mutationKey = integrationServiceQueryKey();
  const updatingService = useIsMutating({ mutationKey }) > 0;
  const save = useMutation({
    ...integrationMcpServiceMutation(),
    mutationKey,
    onSuccess: async () => {
      setCopyFailed(false);
      // 启停仅返回成功回执；读取失败保留旧配置，并由所属Card提供读取重试。
      await client.invalidateQueries({
        queryKey: integrationServiceQueryKey(),
      });
    },
  });
  const description = service.isPending ? (
    <span role="status" aria-busy="true" aria-label={t("mcp.loading")}>
      <Skeleton className="h-3 w-48 max-w-full" />
    </span>
  ) : save.isPending ? (
    <span role="status">
      {t(save.variables?.body.enabled ? "mcp.enabling" : "mcp.disabling")}
    </span>
  ) : (
    t(known && !apiEnabled ? "mcp.requiresAPI" : "mcp.description")
  );
  return (
    <SettingsGroup title={t("mcp.service")}>
      <SettingsCard>
        <SettingsRow
          grouped
          title={<label htmlFor={id}>{t("mcp.switchLabel")}</label>}
          description={description}
        >
          {effective && service.data?.available !== true ? (
            <ServiceStatus tab="mcp" service={service} />
          ) : null}
          {known && !apiEnabled && onOpenAPI ? (
            <Button
              type="button"
              size="settings"
              variant="settings-outline"
              disabled={updatingService}
              onClick={onOpenAPI}
            >
              {t("mcp.openAPI")}
            </Button>
          ) : null}
          <Switch
            id={id}
            aria-label={t("mcp.switchLabel")}
            aria-busy={save.isPending}
            checked={enabled === true}
            disabled={
              !known ||
              apiEnabled !== true ||
              service.isPending ||
              updatingService ||
              save.isPending
            }
            hitArea="comfortable"
            onClick={() => save.mutate({ body: { enabled: !enabled } })}
          />
        </SettingsRow>
        {effective && connection ? (
          <SettingsRow
            grouped
            inlineActions
            className="settings-mcp-address ui-ss-rise"
            title={<label htmlFor={`${id}-address`}>{t("mcp.address")}</label>}
          >
            <Input
              id={`${id}-address`}
              appearance="catalog"
              className="ui-sg-field"
              readOnly
              value={connection.url}
              onFocus={(event) => event.currentTarget.select()}
            />
            <IntegrationCopyButton
              value={connection.url}
              label={t("mcp.copyAddress")}
              successLabel={t("mcp.copiedAddress")}
              disabled={!known || save.isPending}
              onErrorChange={setCopyFailed}
            />
          </SettingsRow>
        ) : null}
        {copyFailed ? (
          <p
            role="alert"
            className="type-resource-body text-destructive px-4 py-3"
          >
            {t("mcp.copyFailed")}
          </p>
        ) : null}
        {service.error ? (
          sharedService ? null : (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <p role="alert" className="type-resource-body text-destructive">
                {localApiErrorMessage(service.error, t("readFailed"))}
              </p>
              <Button
                type="button"
                size="settings"
                variant="settings-outline"
                disabled={service.isFetching || save.isPending}
                onClick={() => void service.refetch()}
              >
                {t("retry")}
              </Button>
            </div>
          )
        ) : !service.isPending && !known ? (
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
            <p className="type-resource-body text-content-secondary">
              {t("mcp.configurationUnknown")}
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
        ) : null}
        {save.error ? (
          <p
            role="alert"
            className="type-resource-body text-destructive px-4 py-3"
          >
            {localApiErrorMessage(save.error, t("failed"))}
          </p>
        ) : null}
        {effective && config ? (
          <SettingsRow
            grouped
            className="ui-ss-rise"
            title={t("mcp.config")}
            description={t("mcp.configHelp")}
            content={
              <pre
                tabIndex={0}
                aria-label={t("mcp.config")}
                className="settings-mcp-code"
              >
                <code>{config}</code>
              </pre>
            }
          >
            <IntegrationCopyButton
              showLabel
              value={config}
              label={t("mcp.copyConfig")}
              successLabel={t("mcp.copiedConfig")}
              disabled={!known || save.isPending}
              onErrorChange={setCopyFailed}
            />
          </SettingsRow>
        ) : effective && known && !updatingService ? (
          <p className="type-resource-body text-content-secondary px-4 py-3">
            {t("mcp.noURL")}
          </p>
        ) : null}
      </SettingsCard>
    </SettingsGroup>
  );
}
