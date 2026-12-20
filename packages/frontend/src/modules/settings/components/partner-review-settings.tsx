import {
  keepPreviousData,
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { Bot, MessagesSquare, NotebookText, UsersRound } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";

import { SemanticSearchSettingsForm } from "@/modules/memory";
import {
  getReviewSettingsOptions,
  getWakerOptions,
  getWakerReviewSettingsOptions,
  getWakerReviewSettingsQueryKey,
  listAiAccountsOptions,
  listWakerReviewSettingsOptions,
  listWakerReviewSettingsQueryKey,
  retryWakerReviewMutation,
  updateReviewSettingsMutation,
  updateWakerReviewSettingsMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type { ListWakerReviewSettingsResponse } from "@/shared/api/generated/types.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { listRuntimesOptions } from "@/shared/api/runtime-queries";
import {
  useExecutionSelection,
  type ExecutionSelection,
} from "@/shared/hooks/use-execution-selection";
import { useReducedMotionPreference } from "@/shared/hooks/use-reduced-motion-preference";
import { useContentVisibility } from "@/shared/lib/content-presentation";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import type { PartnerReviewTab } from "@/shared/lib/partner-review-settings";
import { Button } from "@/shared/ui/button";
import { ExecutionConfigurationFields } from "@/shared/ui/execution-configuration-fields";
import { Pagination } from "@/shared/ui/pagination";
import { ResourcePartnerAvatar } from "@/shared/ui/resource-management-card";
import { SceneBreadcrumbs } from "@/shared/ui/scene-breadcrumbs";
import { SearchField } from "@/shared/ui/search-field";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { SettingsSelect } from "@/shared/ui/settings-select";
import { Skeleton } from "@/shared/ui/skeleton";
import { StatusNotice } from "@/shared/ui/status-notice";
import { Switch } from "@/shared/ui/switch";
import { useSettingsNavigationGuard } from "./settings-draft-guard";
import { SettingsEmptyState } from "./settings-empty-state";
import {
  SettingsCard,
  SettingsContentShell,
  SettingsGroup,
  SettingsInset,
  SettingsRow,
} from "./settings-section-layout";

const skillModes = ["ask", "automatic"] as const;
const reviewIntervals = [5, 10, 20, 30, 50] as const;
const partnerPageSize = 50;

export function PartnerReviewSettings({
  showSceneChrome = true,
}: {
  showSceneChrome?: boolean;
}) {
  const { t } = useTranslation(["memory", "aiAccounts"]);
  const [params, setParams] = useSearchParams();
  const guardNavigation = useSettingsNavigationGuard();
  const embeddingOpen = params.get("semanticSearch") === "1";
  const setEmbeddingOpen = (open: boolean) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (open) next.set("semanticSearch", "1");
        else next.delete("semanticSearch");
        return next;
      },
      { replace: true },
    );
  };

  const searchHeader = (pending: boolean) => (
    <SettingsRow
      grouped
      title={t("aiAccounts:agents.searchConfig")}
      description={
        embeddingOpen ? undefined : t("aiAccounts:agents.searchHint")
      }
    >
      <Button
        size="settings"
        variant="settings-outline"
        aria-label={t("review.semanticSearch")}
        aria-expanded={embeddingOpen}
        disabled={pending}
        onClick={() => {
          if (embeddingOpen) guardNavigation(() => setEmbeddingOpen(false));
          else setEmbeddingOpen(true);
        }}
      >
        {embeddingOpen
          ? t("aiAccounts:agents.collapse")
          : t("review.configure")}
      </Button>
    </SettingsRow>
  );
  return (
    <>
      {showSceneChrome ? (
        <SceneBreadcrumbs
          ariaLabel={t("review.title")}
          items={[{ label: t("review.title") }]}
        />
      ) : null}
      <SettingsContentShell showHeader={false}>
        <SettingsGroup title={t("aiAccounts:agents.automaticReview")}>
          <SettingsCard>
            <ReviewAgentSettings />
          </SettingsCard>
        </SettingsGroup>
        <PartnerReviewList />
        <SettingsGroup title={t("review.semanticSearch")}>
          <SettingsCard>
            {embeddingOpen ? (
              <SemanticSearchSettingsForm
                renderHeader={searchHeader}
                onClose={() => setEmbeddingOpen(false)}
              />
            ) : (
              searchHeader(false)
            )}
          </SettingsCard>
        </SettingsGroup>
      </SettingsContentShell>
    </>
  );
}

function ReviewInset({
  turns,
  dedicated,
}: {
  turns: number;
  dedicated: boolean;
}) {
  const { t } = useTranslation("aiAccounts");
  const Agent = dedicated ? Bot : UsersRound;
  // 图示对读屏器隐藏，用外层说明区判断是否在视口内。
  const ref = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotionPreference(true);
  const visible = useContentVisibility(ref, !reduced, "viewport");
  return (
    <SettingsInset
      ref={ref}
      title={t(dedicated ? "agents.dedicatedReview" : "agents.partnerReview")}
      description={t("agents.reviewInterval", { count: turns })}
      visual={
        <div className="settings-review" data-visible={visible}>
          <span className="settings-review__tile">
            <MessagesSquare size={18} />
            <small>×{turns}</small>
          </span>
          <span className="settings-review__agent">
            <Agent size={22} />
          </span>
          <span className="settings-review__tile">
            <NotebookText size={18} />
          </span>
        </div>
      }
    />
  );
}

function ReviewAgentSettings() {
  const { t } = useTranslation(["memory", "common", "aiAccounts"]);
  const queryClient = useQueryClient();
  const options = getReviewSettingsOptions(withLocalErrorSurface({}));
  const settings = useQuery(options);
  useQueryEvents({
    topic: "resources",
    resource: { kind: "global" },
    queryKeys: [options.queryKey],
    eventTypes: ["partner.review.settings.changed"],
  });
  const [draft, setDraft] = useState<ExecutionSelection | null>(null);
  const update = useMutation({
    ...withLocalErrorMutation(updateReviewSettingsMutation()),
    onSuccess: async (data, { body }) => {
      await queryClient.cancelQueries({
        queryKey: options.queryKey,
        exact: true,
      });
      queryClient.setQueryData(options.queryKey, data);
      if (body.source) {
        setDraft(null);
        const [{ _id, baseUrl }] = getWakerReviewSettingsQueryKey({
          path: { wakerId: "" },
        });
        await queryClient.invalidateQueries({ queryKey: [{ _id, baseUrl }] });
      }
    },
  });
  const saved = settings.data;
  const turns = saved?.everyTurns ?? 20;
  const source = saved?.source === "global" ? "global" : "partner";
  const execution = useExecutionSelection({
    value: draft ?? saved ?? {},
    enabled: draft !== null,
  });
  const executionState = {
    ...execution,
    selection: { ...execution.selection, model: execution.effectiveModel },
  };
  const { runtimeId, accountId } = execution.selection;
  const model = execution.effectiveModel;
  const saveGlobal = () => {
    if (!runtimeId || !accountId || !model) return;
    update.mutate({ body: { source: "global", runtimeId, accountId, model } });
  };
  const beginGlobalEdit = () => {
    update.reset();
    setDraft({
      runtimeId: saved?.runtimeId,
      accountId: saved?.accountId,
      model: saved?.model,
    });
  };

  return (
    <>
      <SettingsRow
        grouped
        title={t("review.agent")}
        description={
          saved?.source === "global" && !draft ? (
            <ReviewConfigurationLabel value={saved} />
          ) : undefined
        }
        content={
          settings.isError ||
          draft ||
          (update.isError && update.variables?.body.source) ? (
            <>
              {settings.isError ? (
                <ReviewError
                  error={settings.error}
                  onRetry={() => void settings.refetch()}
                />
              ) : null}
              {draft ? (
                <div className="ui-spf-fields ui-ss-rise">
                  {execution.runtimes.length ? (
                    <ExecutionConfigurationFields
                      state={executionState}
                      disabled={update.isPending}
                      onChange={setDraft}
                      defaults
                      permissionHidden
                      reasoningHidden
                      helpHidden
                    />
                  ) : execution.runtimesQuery.isPending ? (
                    <ReviewLoading />
                  ) : execution.runtimesQuery.isError ? (
                    <ReviewError
                      error={execution.runtimesQuery.error}
                      onRetry={() => void execution.runtimesQuery.refetch()}
                    />
                  ) : (
                    <SettingsEmptyState
                      kind="agents"
                      title={t("review.noEligibleRuntime")}
                    />
                  )}
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button
                      size="settings"
                      variant="settings-outline"
                      disabled={update.isPending}
                      onClick={() => {
                        setDraft(null);
                        update.reset();
                      }}
                    >
                      {t("form.cancel")}
                    </Button>
                    <Button
                      size="settings"
                      disabled={
                        update.isPending ||
                        !execution.valid ||
                        !runtimeId ||
                        !model
                      }
                      onClick={saveGlobal}
                    >
                      {t(update.isPending ? "form.saving" : "form.save")}
                    </Button>
                  </div>
                </div>
              ) : null}
              {update.isError && update.variables?.body.source ? (
                <ReviewError error={update.error} />
              ) : null}
            </>
          ) : null
        }
      >
        {!settings.data ? (
          settings.isLoading ? (
            <ReviewLoading />
          ) : null
        ) : (
          <div className="flex max-w-full min-w-0 items-center gap-2">
            {saved?.source === "global" && !draft ? (
              <Button
                size="settings"
                variant="settings-outline"
                className="shrink-0"
                disabled={update.isPending}
                onClick={beginGlobalEdit}
              >
                {t("review.configure")}
              </Button>
            ) : null}
            <SettingsSelect
              className="ui-ss-select"
              aria-label={t("review.agent")}
              value={draft ? "global" : source}
              disabled={update.isPending}
              onChange={(source) => {
                if (source === "global") beginGlobalEdit();
                else if (saved?.source === "global")
                  update.mutate({ body: { source: "partner" } });
                else {
                  setDraft(null);
                  update.reset();
                }
              }}
              options={[
                { value: "partner", label: t("review.followPartner") },
                { value: "global", label: t("review.dedicated") },
              ]}
            />
          </div>
        )}
      </SettingsRow>
      <SettingsRow
        grouped
        title={t("review.frequency")}
        content={
          update.isError && update.variables?.body.everyTurns ? (
            <ReviewError error={update.error} />
          ) : null
        }
      >
        {saved ? (
          <SettingsSelect
            className="ui-ss-select"
            aria-label={t("review.frequency")}
            value={String(turns)}
            disabled={update.isPending}
            onChange={(value) =>
              update.mutate({ body: { everyTurns: Number(value) } })
            }
            options={reviewIntervals.map((count) => ({
              value: String(count),
              label: t("review.everyTurns", { count }),
            }))}
          />
        ) : settings.isPending ? (
          <ReviewLoading />
        ) : null}
      </SettingsRow>
      {saved ? (
        <ReviewInset turns={turns} dedicated={source === "global"} />
      ) : null}
    </>
  );
}

function PartnerReviewList() {
  const { t } = useTranslation(["memory", "waker", "common", "aiAccounts"]);
  const [params, setParams] = useSearchParams();
  const tab: PartnerReviewTab =
    params.get("tab") === "skill" ? "skill" : "memory";
  const focusedId = params.get("wakerId") || "";
  const pageParam = Number(params.get("page"));
  const page = Number.isSafeInteger(pageParam) && pageParam > 0 ? pageParam : 1;
  const search = params.get("query") || "";
  const list = useQuery({
    ...listWakerReviewSettingsOptions(
      withLocalErrorSurface({
        query: {
          pageNum: page,
          pageSize: partnerPageSize,
          query: search.trim(),
        },
      }),
    ),
    placeholderData: keepPreviousData,
  });
  useQueryEvents({
    topic: "resources",
    resource: { kind: "waker" },
    queryKeys: [listWakerReviewSettingsQueryKey()],
    eventTypes: ["partner.review.changed"],
  });
  const resources = list.isPlaceholderData ? [] : (list.data?.resources ?? []);
  const total = list.data?.totalSize ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / partnerPageSize));
  const hasCurrentPage = Boolean(list.data) && !list.isPlaceholderData;
  useEffect(() => {
    if (!hasCurrentPage || page <= lastPage) return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (lastPage === 1) next.delete("page");
        else next.set("page", String(lastPage));
        return next;
      },
      { replace: true },
    );
  }, [hasCurrentPage, lastPage, page, setParams]);
  const needsFocusedPartner =
    Boolean(
      focusedId &&
      list.data &&
      !list.isPlaceholderData &&
      !search &&
      page === 1,
    ) && !resources.some((row) => row.wakerId === focusedId);
  const focusedPartner = useQuery({
    ...getWakerOptions(withLocalErrorSurface({ path: { wakerId: focusedId } })),
    enabled: needsFocusedPartner,
  });
  const focusedSettings = useQuery({
    ...getWakerReviewSettingsOptions(
      withLocalErrorSurface({
        path: { wakerId: focusedId },
      }),
    ),
    enabled: needsFocusedPartner && Boolean(focusedPartner.data),
  });
  const extra =
    needsFocusedPartner && focusedPartner.data && focusedSettings.data
      ? {
          wakerId: focusedId,
          name: focusedPartner.data.name,
          avatar: focusedPartner.data.avatar,
          memoryEnabled: focusedSettings.data.memoryEnabled,
          skillMode: focusedSettings.data.skillMode,
        }
      : undefined;
  const rows = extra ? [extra, ...resources] : resources;
  const change = (values: Record<string, string>, replace = false) => {
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(values)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace },
    );
  };
  const tabs = (
    <SegmentedControl
      appearance="settings"
      size="sm"
      ariaLabel={t("aiAccounts:agents.partners")}
      value={tab}
      options={[
        { value: "memory", label: t("review.memory") },
        { value: "skill", label: t("review.skill") },
      ]}
      onValueChange={(value) => change({ tab: value })}
    />
  );
  return (
    <SettingsGroup
      title={t("aiAccounts:agents.partners")}
      description={t(
        tab === "memory" ? "review.memoryEvidence" : "review.skillEvidence",
      )}
      trailing={tabs}
    >
      {total > partnerPageSize || search ? (
        <SearchField
          width="full"
          aria-label={t("waker:search")}
          placeholder={t("waker:search")}
          clearLabel={t("common:clearSearch")}
          value={search}
          onChange={(event) =>
            change({ query: event.target.value, page: "", wakerId: "" }, true)
          }
        />
      ) : null}
      <SettingsCard>
        {rows.map((row) =>
          row.wakerId ? (
            <PartnerReviewRow
              key={row.wakerId}
              {...row}
              wakerId={row.wakerId}
              tab={tab}
              focused={row.wakerId === focusedId}
              onFocusChange={() =>
                change(
                  {
                    wakerId: row.wakerId === focusedId ? "" : row.wakerId || "",
                  },
                  true,
                )
              }
            />
          ) : null,
        )}
        {list.isError ||
        (needsFocusedPartner &&
          (focusedPartner.isError || focusedSettings.isError)) ? (
          <div className="px-4 py-3">
            <ReviewError
              error={
                list.error ?? focusedPartner.error ?? focusedSettings.error
              }
              onRetry={() => {
                if (list.isError) void list.refetch();
                else if (focusedPartner.isError) void focusedPartner.refetch();
                else void focusedSettings.refetch();
              }}
            />
          </div>
        ) : !list.data ||
          list.isPlaceholderData ||
          page > lastPage ||
          (needsFocusedPartner && !extra) ? (
          <div className="px-4 py-3">
            <ReviewLoading />
          </div>
        ) : rows.length === 0 ? (
          <SettingsEmptyState
            kind={search.trim() ? "search" : "partners"}
            title={t(search.trim() ? "review.noMatches" : "review.noPartner")}
          />
        ) : null}
      </SettingsCard>
      {total > partnerPageSize ? (
        <Pagination
          labels={{
            navigation: t("aiAccounts:agents.partners"),
            previous: t("waker:picker.previous"),
            next: t("waker:picker.next"),
            page: (page) => t("pagination.page", { page }),
            pageSize: (size) => t("pagination.pageSize", { size }),
            pageSizeSelection: t("pagination.pageSizeSelection"),
            total: (count) => t("waker:count", { count }),
          }}
          page={page}
          pageSize={partnerPageSize}
          totalItems={total}
          pending={list.isFetching}
          onPageChange={(value) =>
            change({ page: value > 1 ? String(value) : "", wakerId: "" })
          }
        />
      ) : null}
    </SettingsGroup>
  );
}

function PartnerReviewRow({
  wakerId,
  name = wakerId,
  avatar,
  memoryEnabled = false,
  skillMode,
  tab,
  focused,
  onFocusChange,
}: {
  wakerId: string;
  name?: string;
  avatar?: string;
  memoryEnabled?: boolean;
  skillMode?: string;
  tab: PartnerReviewTab;
  focused: boolean;
  onFocusChange: () => void;
}) {
  const { t } = useTranslation("memory");
  const queryClient = useQueryClient();
  const rowRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focused) rowRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [focused]);
  const mode = skillModes.find((value) => value === skillMode) ?? "off";
  const skillEnabled = mode !== "off";
  const active = tab === "memory" ? memoryEnabled : skillEnabled;
  const path = { wakerId };
  const mutationKey = ["partner-review-settings", wakerId];
  const submitting = useIsMutating({ mutationKey }) > 0;
  const update = useMutation({
    ...withLocalErrorMutation(updateWakerReviewSettingsMutation()),
    mutationKey,
    onSuccess: async (data) => {
      const queryKey = listWakerReviewSettingsQueryKey();
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueriesData<ListWakerReviewSettingsResponse>(
        { queryKey },
        (current) =>
          current && {
            ...current,
            resources: current.resources?.map((row) =>
              row.wakerId === wakerId
                ? {
                    ...row,
                    memoryEnabled: data.memoryEnabled,
                    skillMode: data.skillMode,
                  }
                : row,
            ),
          },
      );
      const diagnostics = getWakerReviewSettingsOptions(
        withLocalErrorSurface({ path }),
      );
      await queryClient.cancelQueries({
        queryKey: diagnostics.queryKey,
        exact: true,
      });
      queryClient.setQueryData(diagnostics.queryKey, data);
    },
  });
  const identity = (
    <>
      <ResourcePartnerAvatar name={name} avatar={avatar} size="xs" />
      <span className="min-w-0 truncate">{name}</span>
    </>
  );
  return (
    <SettingsRow
      ref={rowRef}
      grouped
      inlineActions
      title={
        active ? (
          <Button
            type="button"
            variant="plain"
            size="row-label"
            className="max-w-full"
            aria-expanded={focused}
            onClick={onFocusChange}
          >
            {identity}
          </Button>
        ) : (
          <span className="flex min-w-0 items-center gap-2">{identity}</span>
        )
      }
      content={
        update.isError || (focused && active) ? (
          <>
            {update.isError ? <ReviewError error={update.error} /> : null}
            {focused && active ? (
              <PartnerReviewStatus wakerId={wakerId} />
            ) : null}
          </>
        ) : null
      }
    >
      {tab === "skill" && skillEnabled ? (
        <SettingsSelect
          className="ui-ss-select"
          aria-label={t("review.skillModeFor", { name })}
          value={mode}
          disabled={submitting}
          onChange={(value) => {
            const next = skillModes.find((item) => item === value);
            if (next)
              update.mutate({ path, body: { memoryEnabled, skillMode: next } });
          }}
          options={skillModes.map((value) => ({
            value,
            label: t(`review.modes.${value}`),
          }))}
        />
      ) : null}
      <Switch
        aria-label={t(
          tab === "memory" ? "review.memoryFor" : "review.skillFor",
          { name },
        )}
        checked={active}
        disabled={submitting}
        hitArea="comfortable"
        onClick={() =>
          update.mutate({
            path,
            body: {
              memoryEnabled: tab === "memory" ? !memoryEnabled : memoryEnabled,
              skillMode:
                tab === "skill" ? (skillEnabled ? "off" : "ask") : mode,
            },
          })
        }
      />
    </SettingsRow>
  );
}

function PartnerReviewStatus({ wakerId }: { wakerId: string }) {
  const { t } = useTranslation("memory");
  const queryClient = useQueryClient();
  const path = { wakerId };
  const options = getWakerReviewSettingsOptions(
    withLocalErrorSurface({ path }),
  );
  const review = useQuery(options);
  useQueryEvents({
    topic: "entities",
    resource: { kind: "waker", id: wakerId },
    queryKeys: [options.queryKey],
    eventTypes: ["entities.changed"],
  });
  useQueryEvents({
    topic: "resources",
    resource: { kind: "waker", id: wakerId },
    queryKeys: [options.queryKey],
    eventTypes: ["partner.review.changed"],
  });
  useQueryEvents({
    topic: "resources",
    resource: { kind: "global" },
    queryKeys: [options.queryKey],
    eventTypes: ["partner.review.settings.changed"],
  });
  useQueryEvents({
    topic: "runtimes",
    resource: { kind: "runtime", id: review.data?.runtimeId },
    queryKeys: [options.queryKey],
    enabled: Boolean(review.data?.runtimeId),
    eventTypes: [
      "runtime.installation.changed",
      "runtime.authentication.changed",
    ],
  });
  const retry = useMutation({
    ...withLocalErrorMutation(retryWakerReviewMutation()),
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: options.queryKey }),
  });
  const blocked = review.data?.available === false;
  const failed = review.data?.status === "failed";
  if (review.isError)
    return (
      <ReviewError error={review.error} onRetry={() => void review.refetch()} />
    );
  if (!blocked && !failed) return null;
  return (
    <>
      <StatusNotice
        role="alert"
        className="mt-3 flex flex-wrap items-center justify-between gap-2"
      >
        <p>
          {t(
            blocked
              ? review.data?.reason === "runtimeUnsupported"
                ? "review.runtimeUnsupported"
                : "review.runtimeUnavailable"
              : "review.failed",
          )}
        </p>
        {failed && !blocked ? (
          <Button
            size="settings"
            variant="settings-outline"
            disabled={retry.isPending}
            onClick={() => retry.mutate({ path })}
          >
            {t("review.retry")}
          </Button>
        ) : null}
      </StatusNotice>
      {retry.isError ? <ReviewError error={retry.error} /> : null}
    </>
  );
}

function ReviewConfigurationLabel({ value }: { value: ExecutionSelection }) {
  const { t } = useTranslation("common");
  const runtimes = useQuery(listRuntimesOptions(withLocalErrorSurface({})));
  const { runtimeId, accountId, model } = value;
  const accounts = useQuery({
    ...listAiAccountsOptions(withLocalErrorSurface({})),
    enabled: Boolean(accountId && accountId !== "system"),
  });
  const runtime = runtimes.data?.resources?.find(({ id }) => id === runtimeId);
  const account = accounts.data?.resources?.find(({ id }) => id === accountId);
  return [
    runtimeDisplayName(runtime ?? { id: runtimeId }),
    accountId === "system"
      ? t("executionSelection.system")
      : account?.name || accountId,
    model,
  ]
    .filter(Boolean)
    .join(" · ");
}

function ReviewLoading() {
  const { t } = useTranslation("memory");
  return (
    <div role="status" aria-busy="true" aria-label={t("settings.loading")}>
      <Skeleton aria-hidden className="h-4 w-24" />
    </div>
  );
}

function ReviewError({
  error,
  onRetry,
}: {
  error: unknown;
  onRetry?: () => void;
}): ReactNode {
  const { t } = useTranslation(["memory", "common"]);
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2" role="alert">
      <p className="type-body text-destructive break-words">
        {localApiErrorMessage(error, t("review.requestFailed"))}
      </p>
      {onRetry ? (
        <Button size="settings" variant="settings-outline" onClick={onRetry}>
          {t("common:retry")}
        </Button>
      ) : null}
    </div>
  );
}
