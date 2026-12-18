import { SchedulePanel, Prompt } from "#affectui/agent-schedules-panel";
import { SceneBreadcrumbs } from "@/shared/ui/scene-breadcrumbs";
import { applicationErrorMessage } from "@/shared/api/error-presentation";
import { useRunViewing } from "@/shared/api/run-viewing";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Pause, Play, Repeat2, Webhook, Zap } from "lucide-react";
import { useState, useRef, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { checkAutomaticEventRuleMutation } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { QueryState } from "@/shared/ui/query-state";
import { Pagination } from "@/shared/ui/pagination";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/shared/ui/collapsible";
import { AutomaticTaskSettings } from "../components/automatic-task-settings";
import { AutomaticTaskActions } from "../components/automatic-task-actions";
import { AutomaticTaskRunRow } from "../components/automatic-task-run-row";
import { Skeleton } from "@/shared/ui/skeleton";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  taskDetailOptions,
  listAutomaticRunsOptions,
  refreshAutomaticTasks,
  setAutomaticTaskEnabledMutation,
  triggerAutomaticTaskMutation,
} from "../api/task-queries";
import {
  SchemaForm,
  useSchemaFormValidity,
} from "@/shared/json-schema/schema-form";
import { schemaRecord } from "../model/workflow-inputs";

import { WorkflowInputSummary } from "../components/workflow-input-summary";
import {
  formatTime,
  RunState,
  scheduleSummary,
  useTaskPaginationLabels,
} from "../components/task-presentation";
import { SchedulePreview } from "../components/schedule-fields";
import { automaticRunHref, automaticTaskHref } from "../model/task-navigation";

const historySize = 5;

export function AutomaticTaskDetailPage() {
  const { t, i18n } = useTranslation("automaticTask");
  const { taskId = "" } = useParams();
  const [params, setParams] = useSearchParams();
  const pageNumber = Number(params.get("historyPage") || 1);
  const page =
    Number.isSafeInteger(pageNumber) && pageNumber > 0 ? pageNumber : 1;
  const active = useRouteSceneActive();
  const selectedRunId = params.get("run") ?? "";
  const runResultRoot = useRef<HTMLDivElement>(null);
  const selectedRun = useRunViewing({
    ownerKind: "automatic_run",
    ownerId: selectedRunId,
    root: runResultRoot,
    selector: "[data-automatic-run-result]",
    rendered: active && Boolean(selectedRunId),
    automaticTaskId: taskId,
  });
  const navigate = useNavigate();
  const client = useQueryClient();
  const labels = useTaskPaginationLabels();
  const query = useQuery({
    ...taskDetailOptions(taskId),
    enabled: active && Boolean(taskId),
    subscribed: active,
  });
  const task = query.data;
  const wakerId = task?.wakerId || "";
  const path = { wakerId, taskId };
  const history = useQuery({
    ...listAutomaticRunsOptions(
      withLocalErrorSurface({
        path,
        query: { pageNum: page, pageSize: historySize },
      }),
    ),
    enabled: active && Boolean(wakerId),
    subscribed: active,
  });
  useQueryEvents({
    topic: "automatic-tasks",
    resource: { kind: "automatic_task", id: taskId },
    queryKeys: [
      taskDetailOptions(taskId).queryKey,
      listAutomaticRunsOptions({ path }).queryKey,
    ],
    active,
    enabled: Boolean(taskId),
  });
  const request = useRef<{ signature: string; id: string } | undefined>(
    undefined,
  );
  const [manualOpen, setManualOpen] = useState(false);
  const [eventTestOpen, setEventTestOpen] = useState(false);
  const [manualArgs, setManualArgs] = useState<unknown>({});
  const manualValidity = useSchemaFormValidity();
  const toggle = useMutation({
    ...withLocalErrorMutation(setAutomaticTaskEnabledMutation()),
    onSuccess: () => refreshAutomaticTasks(client, wakerId, taskId),
  });
  const run = useMutation(
    withLocalErrorMutation(triggerAutomaticTaskMutation()),
  );
  const checkEvent = useMutation({
    ...withLocalErrorMutation(checkAutomaticEventRuleMutation()),
    onSuccess: () => refreshAutomaticTasks(client, wakerId, taskId),
  });
  const start = async (args?: Record<string, unknown>) => {
    const signature = JSON.stringify({
      taskId,
      revision: task?.revision,
      args,
    });
    if (request.current?.signature !== signature)
      request.current = { signature, id: crypto.randomUUID() };
    const clientRequestId = request.current.id;
    try {
      const receipt = await run.mutateAsync({
        path,
        body: { clientRequestId, args },
      });
      request.current = undefined;
      setManualOpen(false);
      setEventTestOpen(false);
      await refreshAutomaticTasks(client, wakerId, taskId);
      if (receipt.chatId || receipt.workflowRunId)
        navigate(automaticRunHref(receipt));
    } catch {
      /* 同一次点击的网络重试复用原身份。 */
    }
  };
  const calendarHref = automaticTaskHref(params);
  const close = () => navigate(calendarHref, { replace: true });
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    if (active && !selectedRunId)
      heading.current?.focus({ preventScroll: true });
  }, [active, taskId, selectedRunId]);
  const title = task?.name || t("title");
  const onceFinished =
    task?.trigger === "schedule" &&
    task.schedule?.kind === "once" &&
    !task.nextRunAt &&
    Boolean(task.missedCount || task.lastRun);
  const showPreview =
    task?.trigger === "schedule" && task.enabled && !onceFinished;
  const TriggerIcon =
    task?.trigger === "api"
      ? Webhook
      : task?.trigger === "event"
        ? Zap
        : Repeat2;
  const header = (
    <header className="ui-ags-panel__head">
      <SceneBreadcrumbs
        ariaLabel={t("title")}
        items={[{ label: t("title"), href: calendarHref }, { label: title }]}
      />
      <span className="ui-ags-row__mark" aria-hidden="true" />
      <div className="ui-ags-panel__titles">
        <h1 ref={heading} tabIndex={-1} className="ui-ags-panel__title">
          {title}
        </h1>
        {task ? (
          <div className="ui-ags-panel__sub">
            <TriggerIcon className="size-icon-sm shrink-0" aria-hidden />
            <span className="[overflow-wrap:anywhere]">
              {task.trigger === "schedule"
                ? scheduleSummary(task.schedule, t)
                : t(task.trigger === "event" ? "event" : "api")}
              {task.trigger === "schedule" &&
              !showPreview &&
              task.schedule?.timezone
                ? ` · ${task.schedule.timezone}`
                : null}
              {task.workflowId ? (
                <>
                  {" "}
                  ·{" "}
                  <Link
                    className="hover:underline"
                    to={`/workflows/${task.workflowId}`}
                  >
                    {task.executorName || task.workflowId}
                  </Link>
                </>
              ) : task.executorName ? (
                ` · ${task.executorName}`
              ) : null}
              {!task.enabled ? (
                <>
                  {" "}
                  · <span>{t("disabled")}</span>
                </>
              ) : null}
            </span>
          </div>
        ) : null}
      </div>
    </header>
  );
  const panelProps = {
    "aria-label": title,
    className:
      "bg-surface-scene scrollbar-hidden h-full min-w-0 overflow-y-auto overscroll-contain px-5 py-4 [overflow-wrap:anywhere]",
  };
  if (!task)
    return (
      <aside {...panelProps}>
        <SchedulePanel id={taskId}>
          {header}
          <QueryState
            pending={query.isPending}
            error={query.error}
            emptyLabel={t("loadFailed")}
            onRetry={() => void query.refetch()}
          />
        </SchedulePanel>
      </aside>
    );
  const disabledReason = !task.enabled
    ? t("disabledHint")
    : task.activeRunId && !task.reportDestination
      ? t("busyHint")
      : task.configurationError
        ? t("configurationInvalid")
        : undefined;
  const timezone = task.schedule?.timezone;
  const showMissed =
    task.trigger === "schedule" &&
    task.schedule?.kind !== "once" &&
    (task.missedCount ?? 0) > 0;
  const errorLabel = (entry: {
    errorCode?: string;
    errorMessage?: string;
    errorParams?: Record<string, unknown>;
    errorMessageSource?: string;
  }) => {
    const code = entry.errorCode;
    return code
      ? applicationErrorMessage({
          code,
          params: entry.errorParams,
          message: entry.errorMessage,
          messageSource:
            entry.errorMessageSource === "public" ? "public" : "localized",
          fallback: t("runFailedHint"),
        })
      : "—";
  };
  return (
    <aside {...panelProps}>
      <SchedulePanel id={taskId}>
        {header}
        <Dialog
          open={active && Boolean(selectedRunId)}
          onOpenChange={(open) => {
            if (!open)
              setParams(
                (current) => {
                  const next = new URLSearchParams(current);
                  next.delete("run");
                  return next;
                },
                { replace: true },
              );
          }}
        >
          <DialogContent title={t("runFailureTitle")}>
            <div ref={runResultRoot}>
              {selectedRun.isPending ? (
                <Skeleton className="h-control-md w-full" />
              ) : selectedRun.data?.viewable ? (
                <p
                  data-automatic-run-result
                  className="type-body text-destructive"
                >
                  {errorLabel(selectedRun.data)}
                </p>
              ) : (
                <p role="status" className="type-body text-content-secondary">
                  {t("runUnavailable")}
                </p>
              )}
            </div>
          </DialogContent>
        </Dialog>

        <div className="ui-ags-panel__acts">
          <span title={disabledReason}>
            <Button
              size="sm"
              loading={run.isPending}
              disabled={Boolean(disabledReason) || checkEvent.isPending}
              onClick={() => {
                if (task.trigger === "event") {
                  setEventTestOpen(true);
                } else if (
                  task.workflowInputContract?.fields?.some(
                    (field) => field.source === "api",
                  )
                ) {
                  setManualArgs({});
                  setManualOpen(true);
                } else void start();
              }}
            >
              <Play aria-hidden />
              {t(task.trigger === "event" ? "eventTest" : "run")}
            </Button>
          </span>
          <Button
            variant="secondary"
            size="sm"
            loading={toggle.isPending}
            onClick={() =>
              toggle.mutate({
                path,
                body: { revision: task.revision || 0, enabled: !task.enabled },
              })
            }
          >
            {task.enabled ? <Pause aria-hidden /> : <Play aria-hidden />}
            {t(task.enabled ? "pauseTask" : "enableTask")}
          </Button>
          {task.trigger === "event" ? (
            <Button
              variant="secondary"
              size="sm"
              disabled={!task.enabled || run.isPending}
              loading={checkEvent.isPending}
              onClick={() => checkEvent.mutate({ path })}
            >
              {t("eventCheck")}
            </Button>
          ) : null}
          <div className="ml-auto">
            <AutomaticTaskActions
              task={task}
              taskId={taskId}
              wakerId={wakerId}
              onDeleted={close}
            />
          </div>
        </div>
        <Dialog open={eventTestOpen} onOpenChange={setEventTestOpen}>
          <DialogContent title={t("eventTest")}>
            <p className="type-body">{t("eventTestExplanation")}</p>
            {run.error ? (
              <p role="alert" className="type-ui text-destructive">
                {localApiErrorMessage(run.error, t("actionFailed"))}
              </p>
            ) : null}
            <DialogFooter>
              <Button
                variant="secondary"
                disabled={run.isPending}
                onClick={() => setEventTestOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button loading={run.isPending} onClick={() => void start()}>
                {t("eventTest")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>

        {query.isError ? (
          <QueryState
            error={query.error}
            onRetry={() => void query.refetch()}
          />
        ) : null}
        {task.configurationError ? (
          <p
            role="alert"
            className="bg-destructive/8 text-destructive type-body rounded-md p-3"
          >
            {t("configurationInvalid")}
          </p>
        ) : null}
        {toggle.error || run.error || checkEvent.error ? (
          <p role="alert" className="text-destructive type-body">
            {localApiErrorMessage(
              toggle.error || run.error || checkEvent.error,
              t("actionFailed"),
            )}
          </p>
        ) : null}
        {task.activeRun?.chatId || task.activeRun?.workflowRunId ? (
          <div className="flex flex-wrap items-center gap-3">
            <RunState state={task.activeRun.state} />
            <Button asChild variant="secondary" size="sm">
              <Link to={automaticRunHref(task.activeRun)}>
                {t(
                  task.activeRun.workflowRunId ? "openWorkflowRun" : "openChat",
                )}
              </Link>
            </Button>
          </div>
        ) : null}

        {task.workflowId ? (
          <section className="ui-ags-section">
            <h2 className="ui-ags-label">{t("workflowParameters")}</h2>
            {task.workflowInputContract?.fields?.length ? (
              <WorkflowInputSummary task={task} />
            ) : (
              <p className="type-body">—</p>
            )}
          </section>
        ) : task.instruction ? (
          <section className="ui-ags-section">
            <h2 className="ui-ags-label">{t("instruction")}</h2>
            <Prompt
              text={task.instruction}
              labels={{
                more: t("calendar.readMore"),
                less: t("calendar.less"),
              }}
            />
          </section>
        ) : null}
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button size="row" variant="plain" className="group">
              {t("triggerAndExecution")}
              <ChevronDown
                aria-hidden
                className="ml-auto transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <AutomaticTaskSettings task={task} taskId={taskId} />
          </CollapsibleContent>
        </Collapsible>
        {onceFinished ? (
          <p className="type-body text-content-secondary">
            {t(task.missedCount ? "onceMissed" : "onceDone")}
          </p>
        ) : showPreview ? (
          <SchedulePreview
            surface="plain"
            wakerId={wakerId}
            rule={task.schedule || {}}
            nextRunAt={task.nextRunAt}
          />
        ) : null}
        {showMissed ||
        history.isPending ||
        history.isError ||
        history.data?.resources?.length ||
        page > 1 ? (
          <section className="ui-ags-section">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <h2 className="ui-ags-label">{t("history")}</h2>
              {showMissed && (
                <span className="type-caption text-content-secondary tabular-nums">
                  {t("missedRuns", { count: task.missedCount })}
                  {task.lastMissedAt
                    ? ` · ${t("lastMissed", { time: formatTime(task.lastMissedAt, timezone, i18n.language) })}`
                    : null}
                </span>
              )}
            </div>
            {history.isError || history.isPending ? (
              <QueryState
                dense
                pending={history.isPending}
                error={history.error}
                onRetry={() => void history.refetch()}
              />
            ) : history.data?.resources?.length ? (
              <ul
                aria-label={t("history")}
                className="ui-ags-card ui-ags-history"
              >
                {history.data.resources.map((entry) => (
                  <AutomaticTaskRunRow
                    key={entry.id}
                    entry={entry}
                    timezone={timezone}
                    error={entry.errorCode ? errorLabel(entry) : undefined}
                  />
                ))}
              </ul>
            ) : page > 1 ? (
              <p className="type-body text-content-secondary">
                {t("noHistory")}
              </p>
            ) : null}
            {(history.data?.totalSize ?? 0) > historySize || page > 1 ? (
              <Pagination
                labels={labels}
                page={page}
                pageSize={historySize}
                totalItems={history.data?.totalSize ?? 0}
                onPageChange={(value) =>
                  setParams(
                    (previous) => {
                      const next = new URLSearchParams(previous);
                      next.set("historyPage", String(value));
                      return next;
                    },
                    { replace: true },
                  )
                }
              />
            ) : null}
          </section>
        ) : null}
        <Dialog
          open={manualOpen}
          onOpenChange={(open) => {
            if (!run.isPending) setManualOpen(open);
          }}
        >
          <DialogContent
            title={t("manualInputTitle")}
            description={t("manualInputHelp")}
            size="lg"
          >
            <div className="grid min-h-0 gap-4 overflow-y-auto px-6 pb-5">
              <WorkflowInputSummary task={task} configuredOnly />
              <SchemaForm
                fileWorkflowId={task.workflowId}
                schema={task.workflowInputContract?.schema ?? {}}
                value={manualArgs}
                onChange={setManualArgs}
                onValidityChange={manualValidity.onValidityChange}
              />
              {run.error ? (
                <p role="alert" className="text-destructive type-body">
                  {localApiErrorMessage(run.error, t("actionFailed"))}
                </p>
              ) : null}
            </div>
            <DialogFooter>
              <Button
                variant="secondary"
                disabled={run.isPending}
                onClick={() => setManualOpen(false)}
              >
                {t("cancel")}
              </Button>
              <Button
                disabled={!manualValidity.valid}
                loading={run.isPending}
                onClick={() => void start(schemaRecord(manualArgs))}
              >
                {t("run")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </SchedulePanel>
    </aside>
  );
}
