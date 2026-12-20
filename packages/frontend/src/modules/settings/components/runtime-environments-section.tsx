import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Power, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";

import { listRuntimesOptions } from "@/shared/api/runtime-queries";
import {
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import {
  listRuntimesQueryKey,
  restartRuntimeMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type { GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeOption as RuntimeOption } from "@/shared/api/generated/types.gen";
import { RuntimeOverview } from "./runtime-overview";
import {
  accountDefaults,
  RuntimeModelFields,
  useRuntimeSelection,
} from "./runtime-model-settings";
import {
  runtimeDisplayName,
  runtimeDisplayVersion,
} from "@/shared/lib/runtime-display-name";
import { StatusPill } from "@/shared/ui/status-pill";
import { runtimeHeaderState } from "../lib/runtime-status";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/shared/ui/tooltip";
import { ExecutionPermissionPicker } from "@/shared/ui/execution-permission-picker";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import { SceneBreadcrumbs } from "@/shared/ui/scene-breadcrumbs";
import { PageHeader } from "@/shared/ui/page-header";
import { SettingsSelect } from "@/shared/ui/settings-select";
import { SettingsEmptyState } from "./settings-empty-state";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import { permissionLevelOf } from "@/shared/lib/runtime-permissions";
import { useRuntimeUpdate, type RuntimePatch } from "./runtime-settings-update";
import { AIAccountsSection } from "./ai-accounts-section";
import {
  RuntimeInstallationControls,
  runtimeInstallationOptions,
} from "./runtime-installation-controls";
import { runtimeAuthenticationOptions } from "./runtime-authentication-controls";
import { RuntimeProgramRemoval } from "./runtime-program-removal";
import { PartnerReviewSettings } from "./partner-review-settings";
import {
  SettingsCard,
  SettingsContentShell,
  SettingsGroup,
  SettingsRow,
} from "./settings-section-layout";

function RuntimeSkeleton() {
  const { t } = useTranslation("aiAccounts");
  return (
    <SettingsCard
      role="status"
      aria-label={t("agents.loading")}
      aria-busy="true"
    >
      {[0, 1, 2].map((index) => (
        <div
          aria-hidden="true"
          key={index}
          className="min-h-row-detail flex items-center gap-4 px-4 py-3"
        >
          <Skeleton className="size-8 shrink-0 rounded-lg" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-4 w-full max-w-32" />
            <Skeleton className="h-3 w-full max-w-48" />
          </div>
        </div>
      ))}
    </SettingsCard>
  );
}

function RuntimeDetail({
  runtime,
  readFailed,
  onBack,
}: {
  runtime: RuntimeOption;
  readFailed: boolean;
  onBack: () => void;
}) {
  const { t } = useTranslation(["aiAccounts", "common"]);
  const queryClient = useQueryClient();
  const readRuntime = useRouteSceneActive() && Boolean(runtime.id);
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: listRuntimesQueryKey() });
  const update = useRuntimeUpdate([runtime], readFailed);
  const restart = useMutation({
    ...withLocalErrorMutation(restartRuntimeMutation()),
    onSuccess: invalidate,
  });
  const installation = useQuery({
    ...runtimeInstallationOptions(runtime.id ?? ""),
    enabled: readRuntime,
    subscribed: readRuntime,
  });
  const programInstalled = installation.data?.installed ?? runtime.installed;
  const readAuthentication = readRuntime && Boolean(programInstalled);
  const authentication = useQuery({
    ...runtimeAuthenticationOptions(runtime.id ?? ""),
    enabled: readAuthentication,
    subscribed: readAuthentication,
  });
  const installing = installation.data?.state === "installing";
  const authenticatingSystem = Boolean(
    authentication.data?.jobId &&
    authentication.data.scope === "system" &&
    authentication.data.cancelable &&
    (authentication.data.state === "authenticating" ||
      authentication.data.state === "checking"),
  );
  const pending =
    update.isPending || installing || restart.isPending || authenticatingSystem;
  const modelPending =
    update.isPending ||
    installing ||
    restart.isPending ||
    (authenticatingSystem && !runtime.defaultAccountId);
  const selection = useRuntimeSelection(
    runtime,
    readRuntime && Boolean(programInstalled),
  );
  const save = (patch: RuntimePatch) => update.save(runtime, patch);
  const errorShownInline = Boolean(
    update.variables?.body.installationPath ||
    update.variables?.body.defaultAccountId !==
      (runtime.defaultAccountId ?? ""),
  );
  const name = runtimeDisplayName(runtime);
  const status = runtimeHeaderState(
    runtime,
    installation.data,
    authentication.data,
  );
  const modelProps = {
    runtime,
    selection,
    disabled:
      modelPending || selection.loading || selection.models.length === 0,
    onSave: (patch: RuntimePatch) => void save(patch).catch(() => undefined),
  };
  const version = runtimeDisplayVersion(
    installation.data?.version || runtime.version,
  );
  const installationsByVersion = new Map<
    string,
    { path: string; version: string }
  >();
  for (const item of runtime.installations ?? []) {
    if (!item.available || !item.path) continue;
    const selected = item.path === runtime.resolvedBinary;
    const itemVersion = runtimeDisplayVersion(item.version);
    const displayVersion = selected ? version || itemVersion : itemVersion;
    const versionKey = displayVersion.replace(/^(?:rust-)?v(?=\d)/i, "");
    const key = versionKey ? `version:${versionKey}` : `path:${item.path}`;
    if (selected || !installationsByVersion.has(key)) {
      installationsByVersion.set(key, {
        path: item.path,
        version: displayVersion,
      });
    }
  }
  const installations = [...installationsByVersion.values()];
  const multipleInstallations = installations.length > 1;
  const installationPath = programInstalled
    ? runtime.resolvedBinary ||
      installation.data?.installationPath ||
      installations[0]?.path
    : undefined;
  const versionDescription = !programInstalled
    ? t("agents.status.notInstalled")
    : !version
      ? t("agents.versionUnknown")
      : installation.data?.updateAvailable && installation.data.latestVersion
        ? t("agents.versionAvailable", {
            version,
            latest: installation.data.latestVersion,
          })
        : installation.data?.source === "managed"
          ? t("agents.versionManaged", { version })
          : installation.data?.source === "system"
            ? t("agents.versionSystem", { version })
            : version;
  return (
    <>
      <PageHeader
        appearance="compact"
        layout="detail"
        title={name}
        status={
          <StatusPill tone={status.tone}>
            {t(`agents.status.${status.label}`)}
          </StatusPill>
        }
        backAction={{ label: t("agents.back"), onClick: onBack }}
        description={runtime.isDefault ? t("agents.defaultHint") : undefined}
        visual={
          <div className="ui-ss-tile">
            <RuntimeCliIcon
              runtimeId={runtime.baseRuntimeId || runtime.id}
              size={24}
            />
          </div>
        }
        actions={
          <div className="flex items-center gap-2">
            <Switch
              hitArea="comfortable"
              aria-label={t("agents.enabled")}
              checked={runtime.enabled ?? false}
              disabled={
                pending ||
                (!runtime.enabled &&
                  (!programInstalled || runtime.state !== "ready"))
              }
              onClick={() =>
                void save({ enabled: !runtime.enabled }).catch(() => undefined)
              }
            />
            <ExecutionPermissionPicker
              hitArea="comfortable"
              ariaLabel={t("agents.permission")}
              value={
                permissionLevelOf(runtime.defaultPermissionLevel) ?? "auto"
              }
              supported={selection.supportedPermissions}
              disabled={
                pending || !programInstalled || runtime.state !== "ready"
              }
              onChange={(defaultPermissionLevel) =>
                void save({ defaultPermissionLevel }).catch(() => undefined)
              }
            />
          </div>
        }
      />
      {!programInstalled ? (
        <SettingsGroup title={t("login")}>
          <SettingsCard>
            <SettingsEmptyState
              kind="account"
              title={t("agents.installForLogin", { name })}
            />
          </SettingsCard>
        </SettingsGroup>
      ) : null}
      {programInstalled ? (
        <AIAccountsSection
          authentication={authentication}
          runtime={runtime}
          disabled={pending}
          onSelectAccount={(defaultAccountId) =>
            save(accountDefaults(defaultAccountId))
          }
        />
      ) : null}
      {programInstalled ? (
        <SettingsGroup
          title={t("agents.models")}
          trailing={
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  size="icon"
                  variant="plain"
                  disabled={selection.catalogRefreshing || modelPending}
                  aria-label={t("agents.refreshModels")}
                  onClick={() => void selection.refreshCatalog()}
                >
                  <RefreshCw
                    className={
                      selection.catalogRefreshing
                        ? "motion-safe:animate-spin"
                        : undefined
                    }
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("agents.refreshModels")}</TooltipContent>
            </Tooltip>
          }
        >
          <SettingsCard>
            {selection.loading ? (
              <div
                role="status"
                aria-busy="true"
                className="px-4 py-3"
                aria-label={t("loadingNativeModels")}
              >
                <Skeleton className="h-control-md w-full" />
              </div>
            ) : (
              <RuntimeModelFields {...modelProps} />
            )}
          </SettingsCard>
        </SettingsGroup>
      ) : null}
      <SettingsGroup title={t("agents.runtime")}>
        <SettingsCard>
          <SettingsRow
            grouped
            title={t("agents.version")}
            description={
              multipleInstallations ? undefined : (
                <span title={installationPath}>{versionDescription}</span>
              )
            }
          >
            {multipleInstallations ? (
              <SettingsSelect
                className="ui-sm-pick"
                aria-label={t("agents.version")}
                placeholder={versionDescription}
                value={runtime.resolvedBinary}
                disabled={pending}
                onChange={(installationPath) =>
                  void save({ installationPath }).catch(() => undefined)
                }
                options={installations.map((item) => ({
                  value: item.path,
                  label:
                    runtime.resolvedBinary === item.path
                      ? versionDescription
                      : item.version || t("agents.versionUnknown"),
                  description: item.path,
                }))}
              />
            ) : null}
            <RuntimeInstallationControls
              snapshot={installation}
              runtimeId={runtime.id ?? ""}
              baseRuntimeId={runtime.baseRuntimeId}
              installed={programInstalled ?? false}
              version={runtime.version}
              disabled={update.isPending || restart.isPending}
            />
          </SettingsRow>
          {update.error && update.variables?.body.installationPath ? (
            <p role="alert" className="type-body text-destructive px-4 py-3">
              {update.error.message}
            </p>
          ) : null}
          {programInstalled ? (
            <SettingsRow
              grouped
              title={t("agents.restart")}
              content={
                restart.error ? (
                  <p role="alert" className="text-destructive type-body mt-2">
                    {restart.error.message}
                  </p>
                ) : undefined
              }
            >
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    size="icon"
                    variant="plain"
                    disabled={pending}
                    aria-label={t("agents.restartNamed", { name })}
                    aria-busy={restart.isPending}
                    onClick={() =>
                      restart.mutate({ path: { runtimeId: runtime.id ?? "" } })
                    }
                  >
                    <Power
                      aria-hidden="true"
                      className={
                        restart.isPending
                          ? "motion-safe:animate-spin"
                          : undefined
                      }
                    />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {t(
                    restart.isPending ? "agents.restarting" : "agents.restart",
                  )}
                </TooltipContent>
              </Tooltip>
            </SettingsRow>
          ) : null}
        </SettingsCard>
      </SettingsGroup>
      {installation.data?.canUninstall || programInstalled ? (
        <RuntimeProgramRemoval
          runtimeId={runtime.id ?? ""}
          name={name}
          installation={installation.data}
          disabled={pending}
        />
      ) : null}
      {update.error && !errorShownInline ? (
        <p role="alert" className="type-body text-destructive">
          {update.error.message}
        </p>
      ) : null}
    </>
  );
}

type RuntimeEnvironmentsSectionProps = {
  runtimeId?: string;
  onOpenRuntime: (runtimeId: string) => void;
  onBack: () => void;
  showSceneChrome?: boolean;
};

export function MemorySettingsSection({
  showSceneChrome,
}: {
  showSceneChrome?: boolean;
}) {
  return <PartnerReviewSettings showSceneChrome={showSceneChrome} />;
}

export function RuntimeEnvironmentsSection({
  runtimeId,
  onOpenRuntime,
  onBack,
  showSceneChrome = true,
}: RuntimeEnvironmentsSectionProps) {
  const { t } = useTranslation(["aiAccounts", "common"]);
  const runtimesQuery = useQuery(
    listRuntimesOptions(withLocalErrorSurface({})),
  );
  const runtimes = runtimesQuery.data?.resources ?? [];
  const selected = runtimes.find((runtime) => runtime.id === runtimeId);
  return (
    <>
      {showSceneChrome ? (
        <SceneBreadcrumbs
          ariaLabel={t("appSettings:sections.runtimeEnvironments")}
          items={
            runtimeId
              ? [
                  {
                    label: t("appSettings:sections.runtimeEnvironments"),
                    href: "/settings/agents",
                  },
                  {
                    label: selected
                      ? runtimeDisplayName(selected)
                      : t("agents.detail"),
                  },
                ]
              : [{ label: t("appSettings:sections.runtimeEnvironments") }]
          }
        />
      ) : null}
      <SettingsContentShell showHeader={false}>
        {runtimesQuery.isError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2">
            <p className="type-body text-destructive">
              {runtimesQuery.error.message}
            </p>
            <Button
              size="settings"
              variant="settings-outline"
              onClick={() => void runtimesQuery.refetch()}
            >
              {t("common:retry")}
            </Button>
          </div>
        ) : null}
        {runtimeId ? (
          selected ? (
            <RuntimeDetail
              readFailed={runtimesQuery.isRefetchError}
              key={runtimeId}
              runtime={selected}
              onBack={onBack}
            />
          ) : runtimesQuery.isPending ? (
            <RuntimeSkeleton />
          ) : runtimesQuery.isError ? null : (
            <SettingsCard>
              <SettingsEmptyState
                kind="agents"
                title={t("agents.notFound")}
                actions={
                  <Button
                    size="settings"
                    variant="settings-outline"
                    onClick={onBack}
                  >
                    {t("agents.back")}
                  </Button>
                }
              />
            </SettingsCard>
          )
        ) : runtimesQuery.isPending ? (
          <RuntimeSkeleton />
        ) : runtimesQuery.data ? (
          <RuntimeOverview
            readFailed={runtimesQuery.isRefetchError}
            runtimes={runtimes}
            onOpenRuntime={onOpenRuntime}
          />
        ) : null}
      </SettingsContentShell>
    </>
  );
}
