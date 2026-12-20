import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Clock3, Pause, Play, Plus } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { useSettingsPaneTransition } from "@/shared/hooks/use-settings-pane-transition";
import { SettingsCard, SettingsNavigationRow } from "@/modules/settings";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { DropdownMenuItem } from "@/shared/ui/dropdown-menu";
import { EmptyState } from "@/shared/ui/empty-state";
import { Pagination } from "@/shared/ui/pagination";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
  SettingsPaneSearch,
} from "@/shared/ui/settings-pane";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  listAutomaticTasksOptions,
  listAutomaticTasksQueryKey,
  listTeamAutomaticTasksOptions,
  listTeamAutomaticTasksQueryKey,
  refreshAutomaticTasks,
  setAutomaticTaskEnabledMutation,
  triggerAutomaticTaskMutation,
} from "../api/task-queries";
import type { TaskView } from "../model/types";

import { AutomaticTaskActions } from "./automatic-task-actions";
import { TeamAutomaticTaskRow } from "./team-automatic-task-row";
import { scheduleSummary, useTaskPaginationLabels } from "./task-presentation";

const TaskForm = lazy(() =>
  import("./task-form-dialog").then((module) => ({ default: module.TaskForm })),
);

const pageSize = 20;

export function PartnerAutomaticTasks({
  wakerId,
  channelId,
  title,
  onBack,
}: {
  wakerId: string;
  channelId?: string;
  title: string;
  onBack: () => void;
}) {
  const { t } = useTranslation("automaticTask");
  const labels = useTaskPaginationLabels();
  const active = useRouteSceneActive();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<TaskView | null>();
  useSettingsPaneTransition(form !== undefined);
  const submissions = useRef(new Map<string, string>());
  const path = { wakerId };
  const filter = { query: search, pageNum: page, pageSize };
  const partnerOptions = listAutomaticTasksOptions(
    withLocalErrorSurface({ path, query: { ...filter, directExecutor: true } }),
  );
  const teamOptions = listTeamAutomaticTasksOptions(
    withLocalErrorSurface({
      path: { channelId: channelId || "" },
      query: filter,
    }),
  );
  const partnerQuery = useQuery({
    ...partnerOptions,
    enabled: active && !channelId && Boolean(wakerId),
    subscribed: active && !channelId,
  });
  const teamQuery = useQuery({
    ...teamOptions,
    enabled: active && Boolean(channelId),
    subscribed: active && Boolean(channelId),
  });
  const query = channelId ? teamQuery : partnerQuery;
  useQueryEvents({
    topic: "automatic-tasks",
    resource: channelId ? { kind: "global" } : { kind: "waker", id: wakerId },
    queryKeys: [
      channelId
        ? listTeamAutomaticTasksQueryKey({ path: { channelId } })
        : listAutomaticTasksQueryKey({ path }),
    ],
    active,
    enabled: Boolean(channelId || wakerId),
  });
  const toggle = useMutation({
    ...withLocalErrorMutation(setAutomaticTaskEnabledMutation()),
    onSuccess: (_, { path: { taskId, wakerId: owner } }) =>
      refreshAutomaticTasks(client, owner, taskId),
  });
  const run = useMutation({
    ...withLocalErrorMutation(triggerAutomaticTaskMutation()),
    onSuccess: (_, { path: { taskId, wakerId: owner } }) => {
      submissions.current.delete(taskId);
      return refreshAutomaticTasks(client, owner, taskId);
    },
  });
  const start = (taskId: string, owner: string) => {
    const clientRequestId =
      submissions.current.get(taskId) ?? crypto.randomUUID();
    submissions.current.set(taskId, clientRequestId);
    run.mutate({ path: { wakerId: owner, taskId }, body: { clientRequestId } });
  };
  const error = toggle.error ?? run.error;
  // 本地删除和其他窗口的变更都可能让当前页消失。等刷新完成后再按最新总数翻页。
  const totalSize = query.data?.totalSize;
  const lastPage =
    totalSize === undefined
      ? page
      : Math.max(1, Math.ceil(totalSize / pageSize));
  if (query.isSuccess && !query.isFetching && page > lastPage) {
    setPage(lastPage);
  }

  const closeForm = () => setForm(undefined);
  if (form !== undefined) {
    return (
      <Suspense
        fallback={
          <>
            <SettingsPaneHeader
              title={t(form ? "edit" : "create")}
              onBack={closeForm}
            />
            <SettingsPaneBody>
              <QueryState
                dense
                pending
                loadingLayout="rows"
                onRetry={() => undefined}
              />
            </SettingsPaneBody>
          </>
        }
      >
        <TaskForm
          key={form?.id ?? "create"}
          task={form ?? undefined}
          wakerId={wakerId}
          fixedWaker={!channelId}
          fixedChannelId={channelId}
          initialConfiguration={channelId ? { channelId } : undefined}
          layout="pane"
          onCancel={closeForm}
          onSaved={closeForm}
        />
      </Suspense>
    );
  }

  const noResults = Boolean(search.trim());
  const rows = query.data?.resources?.map((task) => {
    const taskId = task.id;
    if (!taskId) return null;
    const owner = task.wakerId || wakerId;
    const onEdit = () => setForm(task);
    const onToggle = () =>
      toggle.mutate({
        path: { wakerId: owner, taskId },
        body: {
          enabled: !task.enabled,
          revision: task.revision ?? 0,
        },
      });
    const ToggleIcon = task.enabled ? Pause : Play;
    const actions = (
      <AutomaticTaskActions
        task={task}
        taskId={taskId}
        wakerId={owner}
        onEdit={onEdit}
      >
        {task.trigger !== "event" ? (
          <DropdownMenuItem
            disabled={
              !task.enabled ||
              Boolean(task.activeRunId && !task.reportDestination) ||
              Boolean(task.configurationError) ||
              run.isPending
            }
            onSelect={() => start(taskId, owner)}
          >
            <Play aria-hidden="true" />
            {t("run")}
          </DropdownMenuItem>
        ) : null}
        {channelId ? (
          <DropdownMenuItem asChild>
            <Link to={`/automatic-tasks/${taskId}`}>
              <ArrowUpRight aria-hidden="true" />
              {t("viewTask")}
            </Link>
          </DropdownMenuItem>
        ) : (
          <DropdownMenuItem
            disabled={toggle.isPending || task.revision === undefined}
            onSelect={onToggle}
          >
            <ToggleIcon aria-hidden="true" />
            {t(task.enabled ? "pauseTask" : "enableTask")}
          </DropdownMenuItem>
        )}
      </AutomaticTaskActions>
    );

    if (channelId) {
      return (
        <TeamAutomaticTaskRow
          key={taskId}
          task={task}
          onOpen={onEdit}
          togglePending={toggle.isPending}
          onToggle={onToggle}
          actions={actions}
        />
      );
    }

    const name = task.name || t("viewTask");
    const description =
      task.trigger === "schedule"
        ? scheduleSummary(task.schedule, t)
        : task.trigger === "event"
          ? task.event?.repository || t("event")
          : t("api");

    return (
      <div
        key={taskId}
        role="listitem"
        className="before:bg-border-subtle relative grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 pr-2 before:pointer-events-none before:absolute before:inset-x-4 before:top-0 before:z-10 before:h-px first:before:hidden"
      >
        <SettingsNavigationRow
          density="compact"
          title={<span className="block truncate">{name}</span>}
          description={<span className="block truncate">{description}</span>}
          visual={
            <Clock3
              className="text-content-secondary size-icon-sm shrink-0"
              aria-hidden="true"
            />
          }
          onClick={onEdit}
          showChevron={false}
        />
        {actions}
        {task.configurationError ? (
          <p className="text-destructive type-caption col-span-full px-3 pb-2">
            {t("configurationInvalid")}
          </p>
        ) : null}
      </div>
    );
  });

  return (
    <>
      <SettingsPaneHeader
        title={title}
        onBack={onBack}
        action={{
          label: t("create"),
          icon: Plus,
          onClick: () => setForm(null),
        }}
      />
      <SettingsPaneBody>
        <div className="grid min-w-0 gap-4">
          <RouteSearchDraft
            value={search}
            routeKey={JSON.stringify([wakerId, search])}
            active={active}
            onCommit={(value) => {
              setSearch(value);
              setPage(1);
            }}
          >
            {(input) => (
              <SettingsPaneSearch
                placeholder={t("search")}
                aria-label={t("search")}
                {...input}
              />
            )}
          </RouteSearchDraft>
          {error ? (
            <p role="alert" className="text-destructive type-caption">
              {localApiErrorMessage(error, t("actionFailed"))}
            </p>
          ) : null}
          {rows?.length ? (
            channelId ? (
              <ul aria-label={title} role="list" className="grid min-w-0 gap-2">
                {rows}
              </ul>
            ) : (
              <SettingsCard
                navigation={rows.length > 1}
                aria-label={title}
                role="list"
              >
                {rows}
              </SettingsCard>
            )
          ) : (
            <QueryState
              dense
              loadingLayout="rows"
              pending={query.isPending || (query.isFetching && page > lastPage)}
              error={query.error}
              emptyState={
                <EmptyState
                  density="compact"
                  scene={noResults ? "search" : "automatic-tasks"}
                  title={t(
                    noResults
                      ? "noResults"
                      : channelId
                        ? "teamEmpty"
                        : "partnerEmpty",
                  )}
                />
              }
              onRetry={() => void query.refetch()}
            />
          )}
          {query.isRefetchError && query.data?.resources?.length ? (
            <QueryRefreshError
              error={query.error}
              pending={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          ) : null}
          {totalSize !== undefined && totalSize > pageSize ? (
            <Pagination
              labels={labels}
              page={page}
              pageSize={pageSize}
              totalItems={totalSize}
              onPageChange={setPage}
            />
          ) : null}
        </div>
      </SettingsPaneBody>
    </>
  );
}
