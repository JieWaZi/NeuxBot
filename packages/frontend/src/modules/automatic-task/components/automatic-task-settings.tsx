import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  localApiErrorMessage,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import type { TaskView } from "../model/types";
import { integrationServiceOptions } from "@/shared/api/integration-service";
import { listRuntimesOptions } from "@/shared/api/runtime-queries";
import {
  getChannelOptions,
  getProjectOptions,
  getWorkflowOptions,
  listAiAccountsOptions,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { TaskExecutionFields } from "./task-execution-fields";
import { ContentLoadingState } from "@/shared/ui/content-loading-state";
import { ReadOnlyField } from "@/shared/ui/read-only-field";
import { EventRuleDetails } from "./event-rule-details";
import { CopyValue, apiExamples } from "./task-api-examples";
import { TeamExecutionSummary } from "./team-execution-summary";

const WorkflowAPIContract = lazy(() =>
  import("./workflow-api-contract").then((module) => ({
    default: module.WorkflowAPIContract,
  })),
);

/** 展开配置后再读取执行环境与触发服务，避免打开详情时请求无关目录。 */
export function AutomaticTaskSettings({
  task,
  taskId,
}: {
  task: TaskView;
  taskId: string;
}) {
  const { t, i18n } = useTranslation("automaticTask");
  const active = useRouteSceneActive();
  const isPartnerTask = !task.workflowId && !task.channelId;
  const team = useQuery({
    ...getChannelOptions({ path: { channelId: task.channelId || "" } }),
    enabled: active && Boolean(task.channelId),
    subscribed: active && Boolean(task.channelId),
  });
  const runtimeNeeded = active && isPartnerTask && Boolean(task.runtimeId);
  const runtimes = useQuery({
    ...listRuntimesOptions(),
    enabled: runtimeNeeded,
    subscribed: runtimeNeeded,
  });
  const workflow = useQuery({
    ...getWorkflowOptions({ path: { id: task.workflowId ?? "" } }),
    enabled: active && Boolean(task.workflowId),
    subscribed: active && Boolean(task.workflowId),
  });
  const accountNeeded =
    active &&
    isPartnerTask &&
    Boolean(task.accountId && task.accountId !== "system");
  const accounts = useQuery({
    ...listAiAccountsOptions(),
    enabled: accountNeeded,
    subscribed: accountNeeded,
  });
  const project = useQuery({
    ...getProjectOptions(
      withLocalErrorSurface({
        path: { projectId: task.projectId || "" },
      }),
    ),
    enabled: active && Boolean(task.projectId && !task.workingDirectory),
    subscribed: active && Boolean(task.projectId && !task.workingDirectory),
  });
  const apiNeeded = active && task.trigger === "api";
  const api = useQuery({
    ...integrationServiceOptions(),
    enabled: apiNeeded,
    subscribed: apiNeeded,
  });
  const runtime = runtimes.data?.resources?.find(
    (item) => item.id === task.runtimeId,
  );
  const model = runtime?.models?.find((item) => item.id === task.model);
  const examples =
    api.data?.publicBaseUrl && (!task.workflowId || task.workflowInputContract)
      ? apiExamples(
          taskId,
          api.data.publicBaseUrl,
          Boolean(task.workflowId),
          task.workflowInputContract,
        )
      : undefined;
  const workspace = (
    <ReadOnlyField layout="row" label={t("workspace")}>
      {task.workingDirectory ||
        workflow.data?.definition?.scopeBinding?.workingDirectory ||
        project.data?.name ||
        (task.workflowId
          ? i18n.t("workflow:noScope")
          : task.projectId
            ? task.projectId
            : t("temporaryWorkspace"))}
    </ReadOnlyField>
  );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 pt-2">
      {task.trigger !== "schedule" && (
        <section aria-label={t("triggerConfig")}>
          {task.trigger === "event" ? (
            <EventRuleDetails task={task} />
          ) : (
            <div className="grid gap-4">
              {api.isPending ? (
                <div
                  role="status"
                  aria-busy="true"
                  aria-label={t("common:detailState.loading")}
                >
                  <Skeleton className="h-4 w-36" />
                </div>
              ) : api.data ? (
                <p
                  className={
                    api.data.available
                      ? "text-success type-body"
                      : "text-warning type-body"
                  }
                >
                  {t(api.data.available ? "apiAvailable" : "apiUnavailable")}
                </p>
              ) : null}
              <p className="type-body text-content-secondary">
                {t("apiIntegrationHint")}
              </p>
              <CopyValue label={t("taskID")} value={taskId} />
              {task.workflowInputContract ? (
                <Suspense
                  fallback={
                    <div role="status" aria-busy="true">
                      <Skeleton className="h-32 w-full" />
                    </div>
                  }
                >
                  <WorkflowAPIContract contract={task.workflowInputContract} />
                </Suspense>
              ) : null}
              {examples ? (
                <>
                  <CopyValue label={t("endpoint")} value={examples.endpoint} />
                  <CopyValue
                    label={t("triggerExample")}
                    value={examples.trigger}
                  />
                  <CopyValue
                    label={t("statusExample")}
                    value={examples.status}
                  />
                  {task.workflowId ? (
                    <>
                      <CopyValue
                        label={t("fileUploadExample")}
                        value={examples.upload}
                      />
                      <CopyValue
                        label={t("resultExample")}
                        value={examples.result}
                      />
                      <CopyValue
                        label={t("fileDownloadExample")}
                        value={examples.download}
                      />
                    </>
                  ) : null}
                </>
              ) : task.workflowId && !task.workflowInputContract ? (
                <p role="alert" className="text-destructive type-body">
                  {t("configurationInvalid")}
                </p>
              ) : api.isError ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void api.refetch()}
                >
                  {t("retry")}
                </Button>
              ) : (
                <ContentLoadingState label={t("common:detailState.loading")} />
              )}
            </div>
          )}
        </section>
      )}
      <section aria-label={t("executionConfig")} className="grid min-w-0 gap-2">
        {isPartnerTask ? (
          <TaskExecutionFields
            permissionLevel={task.permissionLevel}
            runtime={runtime || { id: task.runtimeId }}
            model={task.model && (model?.name || task.model)}
            account={
              task.accountId && task.accountId !== "system" ? (
                accounts.isPending ? (
                  <Skeleton className="h-4 w-24" />
                ) : (
                  accounts.data?.resources?.find(
                    (item) => item.id === task.accountId,
                  )?.name || t("configurationInvalid")
                )
              ) : null
            }
            reasoning={
              task.reasoning &&
              (model?.reasoningOptions?.find(
                (option) => option.id === task.reasoning,
              )?.name ||
                task.reasoning)
            }
          >
            {workspace}
          </TaskExecutionFields>
        ) : (
          <dl className="grid min-w-0 gap-2">
            {task.workflowId ? (
              <ReadOnlyField
                layout="row"
                label={i18n.t("workflow:versionPolicy")}
              >
                {i18n.t(
                  task.workflowRevisionPolicy === "pinned"
                    ? "workflow:usePinnedVersion"
                    : "workflow:useCurrentVersion",
                )}{" "}
                {task.workflowRevisionId}
              </ReadOnlyField>
            ) : null}
            {workspace}
          </dl>
        )}
        {task.channelId ? (
          <div className="min-w-0">
            {team.data ? (
              <TeamExecutionSummary
                team={team.data}
                overrides={task.memberConfigs}
              />
            ) : team.error ? (
              <p role="alert" className="text-destructive type-body">
                {localApiErrorMessage(team.error, t("configurationInvalid"))}
              </p>
            ) : (
              <ContentLoadingState
                className="min-h-36"
                label={t("common:detailState.loading")}
              />
            )}
          </div>
        ) : null}
      </section>
    </div>
  );
}
