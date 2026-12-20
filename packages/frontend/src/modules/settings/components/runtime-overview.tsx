import { Download, Monitor, RotateCw, UserRound } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  listRuntimesQueryKey,
  refreshRuntimesMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type { GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeOption as RuntimeOption } from "@/shared/api/generated/types.gen";
import { withLocalErrorMutation } from "@/shared/api/local-error-surface";
import {
  runtimeDisplayName,
  runtimeDisplayVersion,
} from "@/shared/lib/runtime-display-name";
import { Button } from "@/shared/ui/button";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import { SearchField } from "@/shared/ui/search-field";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { SettingsSelect } from "@/shared/ui/settings-select";
import { SettingsEmptyState } from "./settings-empty-state";
import { StatusPill } from "@/shared/ui/status-pill";
import { Switch } from "@/shared/ui/switch";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { useRuntimeUpdate, type RuntimePatch } from "./runtime-settings-update";
import { runtimeHeaderState } from "../lib/runtime-status";
import {
  RuntimeInstallationControls,
  runtimeInstallationOptions,
} from "./runtime-installation-controls";
import {
  accountDefaults,
  RuntimeModelFields,
  useRuntimeSelection,
} from "./runtime-model-settings";
import {
  SettingsCard,
  SettingsDisclosure,
  SettingsGroup,
  SettingsRow,
} from "./settings-section-layout";

type OverviewProps = {
  readFailed: boolean;
  runtimes: RuntimeOption[];
  onOpenRuntime: (runtimeId: string) => void;
};

type EditorProps = {
  runtime: RuntimeOption;
  pending: boolean;
  save: (patch: RuntimePatch) => void;
};

function ConversationDefaults({ runtime, pending, save }: EditorProps) {
  const { t } = useTranslation(["aiAccounts", "common"]);
  const active = useRouteSceneActive();
  const accountId = runtime.defaultAccountId || "system";
  const [accountsRequested, setAccountsRequested] = useState(false);
  const [modelsRequested, setModelsRequested] = useState(false);
  const disabled = pending || !runtime.enabled || !runtime.installed;
  // 已保存的模型需要真实目录才能显示推理和 Fast。跟随智能体时只在用户选模型时读取。
  const readSavedModel = Boolean(
    runtime.defaultModel &&
    runtime.auth !== "missing" &&
    (accountId !== "system" || runtime.auth === "ok"),
  );
  const loadAccounts = accountId !== "system" || accountsRequested;
  const selection = useRuntimeSelection(
    runtime,
    active && Boolean(runtime.installed),
    {
      loadAccounts,
      requireCatalogCredential: true,
      loadNativeCatalog: Boolean(
        runtime.enabled && (readSavedModel || modelsRequested),
      ),
    },
  );
  const account = selection.accounts.find((item) => item.id === accountId);
  const accountMissing = accountId !== "system" && !account;
  const accountIcon = <UserRound size={15} strokeWidth={1.5} aria-hidden />;
  return (
    <>
      <SettingsRow grouped title={t("agents.defaultAccount")}>
        <SettingsSelect
          className="ui-sm-pick"
          aria-label={t("agents.accountFor", {
            name: runtimeDisplayName(runtime),
          })}
          value={accountId}
          disabled={disabled}
          onOpen={() => setAccountsRequested(true)}
          onChange={(value) =>
            save(accountDefaults(value === "system" ? "" : value))
          }
          options={[
            { value: "system", label: t("system"), icon: accountIcon },
            ...(accountMissing
              ? [
                  {
                    value: accountId,
                    icon: accountIcon,
                    label: selection.accountsQuery.isPending
                      ? t("loadingAccounts")
                      : t("common:executionSelection.unavailable"),
                    disabled: true,
                  },
                ]
              : []),
            ...selection.accounts.flatMap((item) =>
              item.id
                ? [
                    {
                      value: item.id,
                      icon: accountIcon,
                      label: item.name || item.id,
                      disabled: !item.hasCredential,
                    },
                  ]
                : [],
            ),
            ...(selection.accountsQuery.isFetching && !accountMissing
              ? [
                  {
                    value: "__loading",
                    label: t("loadingAccounts"),
                    disabled: true,
                  },
                ]
              : []),
          ]}
        />
      </SettingsRow>
      {loadAccounts && selection.accountsQuery.isError ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3"
          role="alert"
        >
          <p className="type-ui text-destructive">
            {selection.accountsQuery.error.message}
          </p>
          <Button
            size="settings"
            variant="settings-outline"
            onClick={() => void selection.accountsQuery.refetch()}
          >
            {t("common:retry")}
          </Button>
        </div>
      ) : null}
      <RuntimeModelFields
        conversation
        runtime={runtime}
        selection={selection}
        disabled={
          disabled ||
          accountMissing ||
          Boolean(account && !account.hasCredential)
        }
        onSave={save}
        onRequestOptions={() => setModelsRequested(true)}
      />
    </>
  );
}

function RuntimeCard({
  runtime,
  pending,
  save,
  onOpenRuntime,
  matching,
  clearSearch,
}: EditorProps &
  Pick<OverviewProps, "onOpenRuntime"> & {
    matching: boolean;
    clearSearch: () => void;
  }) {
  const { t } = useTranslation(["aiAccounts", "common"]);
  const active = useRouteSceneActive();
  const [expanded, setExpanded] = useState(Boolean(runtime.isDefault));
  const [versionRequested, setVersionRequested] = useState(false);
  const open = matching || expanded;
  const name = runtimeDisplayName(runtime);
  const id = runtime.id ?? "";
  const readVersion =
    open && active && (versionRequested || !runtime.installed);
  const installation = useQuery({
    ...runtimeInstallationOptions(id),
    enabled: readVersion,
    subscribed: readVersion,
  });
  const installed = installation.data?.installed ?? runtime.installed;
  const status = runtimeHeaderState(runtime, installation.data);
  const count =
    runtime.defaultAccountId && runtime.defaultAccountId !== "system"
      ? undefined
      : runtime.models?.length;
  const busy = pending || installation.data?.state === "installing";
  const version = runtimeDisplayVersion(
    installation.data?.version || runtime.version,
  );
  return (
    <SettingsDisclosure
      title={name}
      visual={
        <RuntimeCliIcon runtimeId={runtime.baseRuntimeId || id} size={15} />
      }
      status={
        status.label === "ready" && count ? (
          <StatusPill tone="idle">
            {t("agents.modelCount", { count })}
          </StatusPill>
        ) : (
          <StatusPill tone={status.tone}>
            {t(`agents.status.${status.label}`)}
          </StatusPill>
        )
      }
      open={open}
      onOpenChange={(next) => {
        if (matching) clearSearch();
        setExpanded(next);
        if (next) setVersionRequested(true);
      }}
    >
      {installed ? (
        <SettingsRow
          grouped
          className="ui-sm-model"
          title={
            <>
              {t("agents.enabled")}{" "}
              {runtime.isDefault ? (
                <StatusPill tone="idle">{t("agents.defaultBadge")}</StatusPill>
              ) : null}
            </>
          }
        >
          <Switch
            hitArea="comfortable"
            aria-label={t("agents.enabledFor", { name })}
            checked={runtime.enabled ?? false}
            disabled={busy || (!runtime.enabled && runtime.state !== "ready")}
            onClick={() => save({ enabled: !runtime.enabled })}
          />
        </SettingsRow>
      ) : null}
      <SettingsRow
        grouped
        className="ui-sm-model"
        title={t(installed ? "agents.version" : "agents.installProgram")}
        description={
          installed
            ? version || t("agents.versionUnknown")
            : t("agents.afterInstall")
        }
      >
        {open ? (
          <RuntimeInstallationControls
            runtimeId={id}
            baseRuntimeId={runtime.baseRuntimeId}
            installed={Boolean(installed)}
            snapshot={installation}
            onRequestSnapshot={
              readVersion ? undefined : () => setVersionRequested(true)
            }
            version={runtime.version}
            disabled={pending}
          />
        ) : null}
        <Button
          size="settings"
          variant="settings-outline"
          aria-label={t("agents.open", { name })}
          onClick={() => onOpenRuntime(id)}
        >
          {t("agents.detail")}
        </Button>
      </SettingsRow>
    </SettingsDisclosure>
  );
}

type RuntimeFilter = "all" | "installed" | "installable";

export function RuntimeOverview({
  runtimes,
  readFailed,
  onOpenRuntime,
}: OverviewProps) {
  const { t } = useTranslation("aiAccounts");
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<RuntimeFilter>("all");
  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: listRuntimesQueryKey() });
  const update = useRuntimeUpdate(runtimes, readFailed);
  const refresh = useMutation({
    ...withLocalErrorMutation(refreshRuntimesMutation()),
    onSuccess: invalidate,
  });
  const save = (runtime: RuntimeOption, patch: RuntimePatch) => {
    void update.save(runtime, patch).catch(() => undefined);
  };
  const current = runtimes.find((runtime) => runtime.isDefault);
  const defaultOptions = runtimes.flatMap((runtime) =>
    runtime.id &&
    (runtime.isDefault || (runtime.enabled && runtime.state === "ready"))
      ? [
          {
            value: runtime.id,
            label: runtimeDisplayName(runtime),
            icon: (
              <RuntimeCliIcon
                runtimeId={runtime.baseRuntimeId || runtime.id}
                size={15}
              />
            ),
          },
        ]
      : [],
  );
  const hasInstalled = runtimes.some(
    (runtime) => runtime.id && runtime.installed,
  );
  const query = search.trim().toLowerCase();
  const matches = runtimes.filter((runtime) => {
    if (
      !runtime.id ||
      (filter !== "all" &&
        Boolean(runtime.installed) !== (filter === "installed"))
    )
      return false;
    const values = [
      runtimeDisplayName(runtime),
      t(`agents.status.${runtimeHeaderState(runtime).label}`),
      runtime.defaultModel,
      ...(runtime.models ?? []).flatMap((model) => [model.id, model.name]),
    ];
    return (
      !query || values.some((value) => value?.toLowerCase().includes(query))
    );
  });
  return (
    <>
      {defaultOptions.length ? (
        <SettingsGroup title={t("agents.defaults")}>
          <SettingsCard>
            <SettingsRow grouped title={t("agents.defaultAgent")}>
              <SettingsSelect
                className="ui-sm-pick"
                aria-label={t("agents.defaultAgent")}
                value={current?.id ?? ""}
                disabled={update.isPending}
                placeholder={t("agents.chooseAgent")}
                onChange={(id) => {
                  const runtime = runtimes.find((item) => item.id === id);
                  if (runtime) save(runtime, { isDefault: true });
                }}
                options={defaultOptions}
              />
            </SettingsRow>
            {current ? (
              <ConversationDefaults
                key={`${current.id}:${current.defaultAccountId || "system"}`}
                runtime={current}
                pending={update.isPending}
                save={(patch) => save(current, patch)}
              />
            ) : null}
          </SettingsCard>
        </SettingsGroup>
      ) : null}
      <div className="ui-sm-bar">
        <SegmentedControl<RuntimeFilter>
          appearance="settings"
          size="sm"
          ariaLabel={t("agents.filter")}
          options={[
            { value: "all", label: t("agents.all") },
            { value: "installed", label: t("agents.installed") },
            { value: "installable", label: t("agents.installable") },
          ]}
          value={filter}
          onValueChange={setFilter}
        />
        <SearchField
          containerClassName="ui-sm-search"
          aria-label={t("agents.searchModels")}
          placeholder={t("agents.searchPlaceholder")}
          clearLabel={t("clearSearch")}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Button
          size="settings"
          variant="settings-outline"
          disabled={refresh.isPending || update.isPending}
          onClick={() => refresh.mutate({})}
        >
          <RotateCw
            strokeWidth={1.5}
            aria-hidden
            size={15}
            className={
              refresh.isPending ? "motion-safe:animate-spin" : undefined
            }
          />
          {t("agents.check")}
        </Button>
      </div>
      {update.error || refresh.error ? (
        <p role="alert" className="type-body text-destructive">
          {(update.error ?? refresh.error)?.message}
        </p>
      ) : null}
      {!matches.length || (!hasInstalled && filter === "all" && !query) ? (
        <SettingsCard>
          <SettingsEmptyState
            kind={query ? "search" : "agents"}
            title={t(
              query
                ? "agents.noMatches"
                : hasInstalled
                  ? "agents.noInstallable"
                  : "agents.noneInstalled",
            )}
            actions={
              query || filter !== "all" ? (
                <Button
                  size="settings"
                  variant="settings-outline"
                  onClick={() => {
                    setFilter("all");
                    setSearch("");
                  }}
                >
                  {t("agents.resetFilters")}
                </Button>
              ) : undefined
            }
          />
        </SettingsCard>
      ) : null}
      {[true, false].map((installed) => {
        const group = matches.filter(
          (runtime) => Boolean(runtime.installed) === installed,
        );
        const GroupIcon = installed ? Monitor : Download;
        const title = t(installed ? "agents.installed" : "agents.installable");
        if (!group.length) return null;
        return (
          <section key={title} className="ui-sm-region" aria-label={title}>
            <h3 className="ui-sm-region__head">
              <GroupIcon size={15} strokeWidth={1.5} aria-hidden />
              {title}
              <small>
                {t(installed ? "agents.local" : "agents.afterInstall")}
              </small>
            </h3>
            {group.map((runtime) => (
              <RuntimeCard
                key={runtime.id}
                runtime={runtime}
                pending={update.isPending}
                save={(patch) => save(runtime, patch)}
                matching={Boolean(query)}
                clearSearch={() => setSearch("")}
                onOpenRuntime={onOpenRuntime}
              />
            ))}
          </section>
        );
      })}
    </>
  );
}
