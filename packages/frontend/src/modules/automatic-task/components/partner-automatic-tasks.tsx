import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock3, MoreHorizontal, Plus } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Pagination } from "@/shared/ui/pagination";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import { SettingsCard, SettingsNavigationRow } from "@/modules/settings";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
  SettingsPaneSearch,
} from "@/shared/ui/settings-pane";
import { Switch } from "@/shared/ui/switch";
import {
  listAutomaticTasksOptions,
  listAutomaticTasksQueryKey,
  refreshAutomaticTasks,
  setAutomaticTaskEnabledMutation,
  triggerAutomaticTaskMutation,
} from "../api/task-queries";
import { automaticRunHref } from "../model/task-navigation";
import type { TaskView } from "../model/types";

import {
  RunState,
  scheduleSummary,
  useTaskPaginationLabels,
} from "./task-presentation";

const TaskForm = lazy(() =>
  import("./task-form-dialog").then((module) => ({ default: module.TaskForm })),
);

const pageSize = 20;

export function PartnerAutomaticTasks({
  wakerId,
  title,
  onBack,
}: {
  wakerId: string;
  title: string;
  onBack: () => void;
}) {
  const { t } = useTranslation("automaticTask");
  const labels = useTaskPaginationLabels();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<TaskView | null>();
  const submissions = useRef(new Map<string, string>());
  const path = { wakerId };
  const query = useQuery(
    listAutomaticTasksOptions(
      withLocalErrorSurface({
        path,
        query: { directExecutor: true, query: search, pageNum: page, pageSize },
      }),
    ),
  );
  useQueryEvents({
    topic: "automatic-tasks",
    resource: { kind: "waker", id: wakerId },
    queryKeys: [listAutomaticTasksQueryKey({ path })],
  });
  const toggle = useMutation({
    ...withLocalErrorMutation(setAutomaticTaskEnabledMutation()),
    onSuccess: (_, { path: { taskId } }) =>
      refreshAutomaticTasks(client, wakerId, taskId),
  });
  const run = useMutation({
    ...withLocalErrorMutation(triggerAutomaticTaskMutation()),
    onSuccess: (_, { path: { taskId } }) => {
      submissions.current.delete(taskId);
      return refreshAutomaticTasks(client, wakerId, taskId);
    },
  });
  const start = (taskId: string) => {
    const clientRequestId =
      submissions.current.get(taskId) ?? crypto.randomUUID();
    submissions.current.set(taskId, clientRequestId);
    run.mutate({ path: { wakerId, taskId }, body: { clientRequestId } });
  };
  const error = toggle.error ?? run.error;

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
          fixedWaker
          layout="pane"
          onCancel={closeForm}
          onSaved={closeForm}
        />
      </Suspense>
    );
  }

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
          <SettingsPaneSearch
            value={search}
            placeholder={t("search")}
            aria-label={t("search")}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          {error ? (
            <p role="alert" className="text-destructive type-caption">
              {localApiErrorMessage(error, t("actionFailed"))}
            </p>
          ) : null}
          {query.data?.resources?.length ? (
            <SettingsCard role="list">
              {query.data.resources.flatMap((task) => {
                const taskId = task.id;
                if (!taskId) return [];
                const lastRun = task.lastRun;
                return [
                  <div
                    key={taskId}
                    role="listitem"
                    className="border-border-subtle flex min-w-0 items-center gap-2 border-t pr-2 first:border-t-0"
                  >
                    <div className="min-w-0 flex-1">
                      <SettingsNavigationRow
                        density="compact"
                        title={
                          <span className="block truncate">{task.name}</span>
                        }
                        description={
                          task.trigger === "schedule"
                            ? scheduleSummary(task.schedule, t)
                            : t(task.trigger === "event" ? "event" : "api")
                        }
                        visual={
                          <Clock3 className="size-icon-sm text-content-secondary shrink-0" />
                        }
                        onClick={() => setForm(task)}
                        showChevron={false}
                      />
                      {lastRun ? (
                        <Link
                          className="text-link type-caption block px-3 pb-2"
                          to={automaticRunHref(lastRun)}
                        >
                          {t("lastRun")} <RunState state={lastRun.state} />
                        </Link>
                      ) : null}
                    </div>
                    <Switch
                      aria-label={task.name}
                      checked={Boolean(task.enabled)}
                      disabled={toggle.isPending || task.revision === undefined}
                      onClick={() =>
                        toggle.mutate({
                          path: { wakerId, taskId },
                          body: {
                            enabled: !task.enabled,
                            revision: task.revision ?? 0,
                          },
                        })
                      }
                    />
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          type="button"
                          size="icon"
                          variant="ghost"
                          aria-label={task.name}
                        >
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setForm(task)}>
                          {t("edit")}
                        </DropdownMenuItem>
                        {task.trigger !== "event" ? (
                          <DropdownMenuItem
                            disabled={
                              !task.enabled ||
                              Boolean(
                                task.activeRunId && !task.reportDestination,
                              ) ||
                              Boolean(task.configurationError) ||
                              run.isPending
                            }
                            onSelect={() => start(taskId)}
                          >
                            {t("run")}
                          </DropdownMenuItem>
                        ) : null}
                        <DropdownMenuItem asChild>
                          <Link to={`/automatic-tasks/${taskId}`}>
                            {t("title")}
                          </Link>
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>,
                ];
              })}
            </SettingsCard>
          ) : (
            <QueryState
              dense
              loadingLayout="rows"
              pending={query.isPending}
              error={query.error}
              emptyLabel={t(search ? "noResults" : "empty")}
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
          {(query.data?.totalSize ?? 0) > pageSize ? (
            <Pagination
              labels={labels}
              page={page}
              pageSize={pageSize}
              totalItems={query.data?.totalSize ?? 0}
              onPageChange={setPage}
            />
          ) : null}
        </div>
      </SettingsPaneBody>
    </>
  );
}
