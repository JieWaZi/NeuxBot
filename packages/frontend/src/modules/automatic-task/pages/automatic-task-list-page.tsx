import { useQueryEvents } from "@/shared/api/use-query-events";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Clock3,
  Plus,
  ListTodo,
  CircleCheck,
  CalendarClock,
  Webhook,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/empty-state";
import { PaginatedTable } from "@/shared/ui/paginated-table";
import { QueryRefreshError } from "@/shared/ui/query-state";
import { ResourceLoadingState } from "@/shared/ui/resource-loading-state";
import { ResourceFilterSelect } from "@/shared/ui/resource-filter-select";
import {
  PageAction,
  PageActionLabel,
  ResourcePageHeader,
  ResourcePageLibraryLabel,
  ResourcePageSearchField,
  ResourcePageSurface,
  ResourcePageToolbar,
} from "@/shared/ui/resource-page";
import { Skeleton } from "@/shared/ui/skeleton";
import { OverviewCard } from "@/shared/ui/overview-card";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { TableBody, TableHead, TableHeader, TableRow } from "@/shared/ui/table";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  listGlobalAutomaticTasksOptions,
  refreshAutomaticTasks,
  setAutomaticTaskEnabledMutation,
} from "../api/task-queries";
import { TaskFormDialog } from "../components/task-dialogs";
import { AutomaticTaskTableRow } from "../components/automatic-task-table-row";
import { useTaskPaginationLabels } from "../components/task-presentation";
import type { SavedTask } from "../model/types";

const pageSize = 20;

export function AutomaticTaskListPage() {
  const { t } = useTranslation("automaticTask");
  const [params, setParams] = useSearchParams();
  const wakerId = params.get("wakerId") || "";
  const channelId = params.get("channelId") || "";
  const executorKind =
    params.get("executorKind") === "team"
      ? "team"
      : params.get("executorKind") === "waker"
        ? "waker"
        : params.get("executorKind") === "workflow"
          ? "workflow"
          : "all";
  const navigate = useNavigate();
  const client = useQueryClient();
  const active = useRouteSceneActive();
  const queryText = params.get("search") || "";
  const triggerParam = params.get("trigger");
  const trigger: "api" | "schedule" | "event" | "all" =
    triggerParam === "api" ||
    triggerParam === "schedule" ||
    triggerParam === "event"
      ? triggerParam
      : "all";
  const enabled =
    params.get("status") === "enabled"
      ? "enabled"
      : params.get("status") === "disabled"
        ? "disabled"
        : "all";
  const number = Number(params.get("page") || 1);
  const page = Number.isSafeInteger(number) && number > 0 ? number : 1;
  const [creatingLocally, setCreating] = useState(false);
  const creating = creatingLocally || params.get("create") === "1";
  const labels = useTaskPaginationLabels();
  const listOptions = listGlobalAutomaticTasksOptions(
    withLocalErrorSurface({
      query: {
        query: queryText,
        pageNum: page,
        pageSize,
        ...(channelId ? { channelId } : {}),
        ...(trigger !== "all" ? { trigger } : {}),
        ...(executorKind !== "all" ? { executorKind } : {}),
        ...(enabled !== "all" ? { enabled: enabled === "enabled" } : {}),
      },
    }),
  );
  const query = useQuery({
    ...listOptions,
    enabled: active,
    subscribed: active,
  });
  useQueryEvents({
    topic: "automatic-tasks",
    resource: { kind: "global" },
    queryKeys: [listGlobalAutomaticTasksOptions().queryKey],
    active,
  });
  const toggle = useMutation({
    ...withLocalErrorMutation(setAutomaticTaskEnabledMutation()),
    onSuccess: (_, variables) =>
      refreshAutomaticTasks(
        client,
        variables.path.wakerId,
        variables.path.taskId,
      ),
  });
  const change = (key: string, value: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        if (value && value !== "all") next.set(key, value);
        else next.delete(key);
        if (key === "executorKind" && value !== "team")
          next.delete("channelId");
        if (key !== "page") next.delete("page");
        return next;
      },
      { replace: true },
    );
  const saved = (receipt: SavedTask) => {
    setCreating(false);
    change("create", "");
    if (receipt.taskId) navigate(`/automatic-tasks/${receipt.taskId}`);
  };
  const keepPageInRange = () => {
    const total = client.getQueryData(listOptions.queryKey)?.totalSize;
    if (total === undefined) return;
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    if (page > lastPage) change("page", lastPage === 1 ? "" : String(lastPage));
  };
  const counts = query.data?.counts;
  const filtered = Boolean(
    queryText ||
    trigger !== "all" ||
    enabled !== "all" ||
    executorKind !== "all",
  );
  return (
    <ResourcePageSurface>
      <ResourcePageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            <PageAction
              aria-label={t("create")}
              onClick={() => setCreating(true)}
            >
              <Plus />
              <PageActionLabel>{t("create")}</PageActionLabel>
            </PageAction>
          </>
        }
      />
      <section className="mb-6" aria-label={t("overview")}>
        <div className="grid grid-cols-1 gap-3 @[24rem]/resource-page:grid-cols-2 @[48rem]/resource-page:grid-cols-4">
          {(
            [
              {
                metric: "total",
                value: counts?.total,
                Icon: ListTodo,
                description: t("totalHint"),
              },
              {
                metric: "enabledCount",
                value: counts?.enabled,
                Icon: CircleCheck,
                description: t("enabledHint"),
              },
              {
                metric: "scheduledCount",
                value: counts?.scheduled,
                Icon: CalendarClock,
                description: t("scheduleDescription"),
              },
              {
                metric: "apiCount",
                value: counts?.api,
                Icon: Webhook,
                description: t("apiDescription"),
              },
            ] as const
          ).map(({ metric, value, Icon, description }) => {
            const selected =
              metric === "total"
                ? trigger === "all" && enabled === "all"
                : metric === "enabledCount"
                  ? enabled === "enabled"
                  : trigger ===
                    (metric === "scheduledCount" ? "schedule" : "api");
            return (
              <OverviewCard
                key={metric}
                label={t(metric)}
                description={description}
                icon={<Icon aria-hidden="true" strokeWidth={1.5} />}
                selected={selected}
                onClick={() => {
                  if (selected) return;
                  if (metric === "total") {
                    setParams(
                      (previous) => {
                        const next = new URLSearchParams(previous);
                        next.delete("trigger");
                        next.delete("status");
                        next.delete("page");
                        return next;
                      },
                      { replace: true },
                    );
                  } else if (metric === "enabledCount") {
                    change("status", "enabled");
                  } else {
                    change(
                      "trigger",
                      metric === "scheduledCount" ? "schedule" : "api",
                    );
                  }
                }}
                value={
                  query.isPending && value === undefined ? (
                    <Skeleton className="h-control-md w-12" />
                  ) : value === undefined ? (
                    <span className="text-destructive type-ui">
                      {t("loadFailed")}
                    </span>
                  ) : (
                    value
                  )
                }
              />
            );
          })}
        </div>
      </section>
      <ResourcePageToolbar
        filters={
          <>
            <ResourceFilterSelect
              ariaLabel={t("executor")}
              value={executorKind}
              onValueChange={(value) => change("executorKind", value)}
              options={[
                { value: "all", label: t("allExecutors") },
                { value: "waker", label: t("partnerExecutor") },
                { value: "team", label: t("teamExecutor") },
                { value: "workflow", label: t("workflowExecutor") },
              ]}
            />
            <ResourceFilterSelect
              ariaLabel={t("filterTrigger")}
              value={trigger}
              onValueChange={(value) => change("trigger", value)}
              options={[
                { value: "all", label: t("allTriggers") },
                { value: "schedule", label: t("schedule") },
                { value: "api", label: t("api") },
                ...(trigger === "event" || (counts?.event ?? 0) > 0
                  ? [{ value: "event", label: t("event") }]
                  : []),
              ]}
            />
            <ResourceFilterSelect
              ariaLabel={t("filterEnabled")}
              value={enabled}
              onValueChange={(value) => change("status", value)}
              options={[
                { value: "all", label: t("allStates") },
                { value: "enabled", label: t("enabled") },
                { value: "disabled", label: t("disabled") },
              ]}
            />
            <RouteSearchDraft
              value={queryText}
              routeKey={queryText}
              active={active}
              onCommit={(value) => change("search", value)}
            >
              {(input) => (
                <ResourcePageSearchField
                  aria-label={t("search")}
                  placeholder={t("search")}
                  {...input}
                />
              )}
            </RouteSearchDraft>
          </>
        }
      >
        <ResourcePageLibraryLabel
          installed={t("all")}
          count={t("results", { count: query.data?.totalSize || 0 })}
        />
      </ResourcePageToolbar>
      <div className="mt-6 min-w-0">
        {toggle.error ? (
          <p role="alert" className="text-destructive type-ui mb-3">
            {localApiErrorMessage(toggle.error, t("actionFailed"))}
          </p>
        ) : null}
        {query.isPending ? (
          <ResourceLoadingState layout="rows" />
        ) : query.isError && !query.data ? (
          <EmptyState
            title={t("loadFailed")}
            description={localApiErrorMessage(query.error, t("actionFailed"))}
            actions={
              <Button variant="secondary" onClick={() => void query.refetch()}>
                {t("retry")}
              </Button>
            }
          />
        ) : !query.data?.resources?.length ? (
          <EmptyState
            icon={Clock3}
            title={t(filtered ? "noResults" : "empty")}
            description={t(filtered ? "noResultsHint" : "emptyHint")}
          />
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            <PaginatedTable
              aria-label={t("all")}
              className="min-w-[900px]"
              pagination={
                (query.data.totalSize ?? 0) > pageSize
                  ? {
                      labels,
                      page,
                      pageSize,
                      totalItems: query.data.totalSize ?? 0,
                      onPageChange: (value) => change("page", String(value)),
                    }
                  : undefined
              }
            >
              <TableHeader>
                <TableRow>
                  {[
                    "name",
                    "executor",
                    "filterTrigger",
                    "nextRun",
                    "lastRun",
                    "runCount",
                    "result",
                    "status",
                  ].map((key) => (
                    <TableHead key={key}>{t(key)}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {query.data.resources.map((task) => {
                  const taskId = task.id;
                  if (!taskId) return null;
                  return (
                    <AutomaticTaskTableRow
                      key={taskId}
                      task={task}
                      taskId={taskId}
                      onOpen={() => navigate(`/automatic-tasks/${taskId}`)}
                      togglePending={toggle.isPending}
                      onToggle={() =>
                        toggle.mutate({
                          path: { wakerId: task.wakerId || "", taskId },
                          body: {
                            enabled: !task.enabled,
                            revision: task.revision ?? 0,
                          },
                        })
                      }
                      onDeleted={keepPageInRange}
                    />
                  );
                })}
              </TableBody>
            </PaginatedTable>
            {query.isRefetchError ? (
              <QueryRefreshError
                error={query.error}
                pending={query.isFetching}
                onRetry={() => void query.refetch()}
              />
            ) : null}
          </div>
        )}
      </div>
      <TaskFormDialog
        key={channelId || wakerId}
        open={creating}
        onOpenChange={(open) => {
          setCreating(open);
          if (!open) change("create", "");
        }}
        wakerId={wakerId}
        initialConfiguration={
          channelId ? { channelId, targetKind: "team" } : undefined
        }
        onSaved={saved}
      />
    </ResourcePageSurface>
  );
}
