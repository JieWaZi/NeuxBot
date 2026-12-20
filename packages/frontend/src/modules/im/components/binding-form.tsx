import { useMutation, useQuery } from "@tanstack/react-query";
import { ChevronDown, ChevronUp, ShieldOff } from "lucide-react";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getProjectOptions, useWorkspaceProjects } from "@/modules/project";
import { updateImBinding } from "@/shared/api/generated/sdk.gen";
import {
  localApiErrorMessage,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { selectDirectory } from "@/shared/platform";
import {
  useExecutionSelection,
  type ExecutionSelection,
} from "@/shared/hooks/use-execution-selection";
import { Button } from "@/shared/ui/button";
import { SettingsDangerButton } from "@/shared/ui/settings-danger-button";
import { StaticAvatar } from "@/shared/ui/avatar";
import { FormFooter } from "./form-footer";
import { ExecutionConfigurationControls } from "@/shared/ui/execution-configuration-controls";
import { WorkspaceScopePicker } from "@/shared/ui/workspace-scope-picker";
import { FieldControlTrigger } from "@/shared/ui/field-control-trigger";
import { Input } from "@/shared/ui/input";
import { SettingsSelect } from "@/shared/ui/settings-select";
import { Switch } from "@/shared/ui/switch";
import type { useWorkExecutors } from "@/shared/hooks/use-work-executors";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { useSettingsDraftGuard } from "@/modules/settings";
import type { IMBinding } from "../types";
import { canAuthorizeWithoutConfiguration } from "../model/binding-authorization";
import {
  BindingConfigurationFields,
  BindingExecutorKind,
} from "./binding-configuration-fields";
import { BindingStatus } from "./connection-status";
import { useBindingAuthorization } from "./use-binding-authorization";

function bindingDraft(binding: IMBinding) {
  const kind: "team" | "waker" = binding.channelId ? "team" : "waker";
  const options: ExecutionSelection = binding.options ?? {};
  return {
    kind,
    target: binding.channelId || binding.wakerId || "",
    projectID: binding.projectId || "",
    directory: binding.workingDirectory || "",
    controllers: binding.controllerIds?.join(", ") || "",
    allowWorkflow: binding.allowWorkflowDelivery ?? true,
    options,
  };
}

type BindingDraft = ReturnType<typeof bindingDraft>;

type BindingEditor = {
  initial: BindingDraft;
  draft: BindingDraft;
  directoryError?: unknown;
};

export function BindingForm({
  title,
  titleId,
  editAction,
  binding: currentBinding,
  executors,
  onClose,
  refreshBindings,
  manageAuthorization = false,
  readOnly = false,
  authorizationDisabled = false,
}: {
  title: string;
  titleId: string;
  editAction: ReactNode;
  binding: IMBinding;
  executors: ReturnType<typeof useWorkExecutors>;
  onClose: () => void;
  refreshBindings: () => Promise<unknown>;
  manageAuthorization?: boolean;
  readOnly?: boolean;
  authorizationDisabled?: boolean;
}) {
  const { t } = useTranslation("im");
  const active = useRouteSceneActive();
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  // 查看态展示已保存设置。编辑开始时初始化草稿，后续读取保留用户输入。
  const [editor, setEditor] = useState<BindingEditor>();
  if (!readOnly && !editor) {
    const initial = bindingDraft(currentBinding);
    setEditor({ initial, draft: initial });
  } else if (readOnly && editor) {
    setEditor(undefined);
  }
  function changeDraft(patch: Partial<BindingDraft>) {
    setEditor((current) =>
      current && current.initial === editor?.initial
        ? {
            ...current,
            draft: { ...current.draft, ...patch },
            directoryError: undefined,
          }
        : current,
    );
  }
  const approved = currentBinding.state === "approved";
  const initialDraft = editor?.initial ?? bindingDraft(currentBinding);
  const draft = editor?.draft ?? initialDraft;
  const {
    kind,
    target,
    projectID,
    directory,
    controllers,
    allowWorkflow,
    options,
  } = draft;
  const dirty = JSON.stringify(draft) !== JSON.stringify(initialDraft);
  const team = executors.data?.teams.find(
    (item) => item.channel?.id === target,
  );
  const owner = kind === "team" ? team?.channel?.leadWakerId || "" : target;
  const projectCatalogue = useWorkspaceProjects(
    active && !readOnly && Boolean(owner),
  );
  const { projects } = projectCatalogue;
  const listedProject = projects.find((item) => item.id === projectID);
  const selectedProject = useQuery({
    ...getProjectOptions(
      withLocalErrorSurface({ path: { projectId: projectID } }),
    ),
    enabled: active && Boolean(owner && projectID && !listedProject),
    subscribed: active,
  });
  const execution = useExecutionSelection({
    value: options,
    enabled:
      active && kind === "waker" && (!readOnly || Boolean(options.runtimeId)),
    loadNativeCatalog: !readOnly,
  });
  // 其他字段的编辑沿用已选运行配置，Core 负责校验提交。
  const executionOptions = options.runtimeId ? options : execution.selection;
  const canReuseConfiguration =
    !approved && !dirty && canAuthorizeWithoutConfiguration(currentBinding);
  const save = useMutation({
    mutationFn: () =>
      updateImBinding(
        withLocalErrorSurface({
          path: { bindingId: currentBinding.id || "" },
          body: {
            state: approved ? undefined : "approved",
            configuration: {
              name: currentBinding.name || currentBinding.externalChatId || "",
              wakerId: kind === "waker" ? target : "",
              channelId: kind === "team" ? target : "",
              projectId: projectID,
              workingDirectory: directory,
              options:
                kind === "waker"
                  ? {
                      ...executionOptions,
                      permissionLevel: execution.selection.permissionLevel,
                    }
                  : {},
              controllerIds: controllers.split(/[,，\s]+/).filter(Boolean),
              allowWorkflowDelivery: allowWorkflow,
            },
          },
          throwOnError: true,
        }),
      ),
    onSuccess: async () => {
      await refreshBindings();
      onClose();
    },
  });
  const authorization = useBindingAuthorization({
    binding: currentBinding,
    refresh: refreshBindings,
    onAuthorized: () => {
      if (!readOnly) onClose();
    },
  });
  const busy = save.isPending || authorization.isPending;
  const executionReady = kind === "team" || Boolean(executionOptions.runtimeId);
  const canSubmit =
    !readOnly &&
    !busy &&
    !authorization.confirmingRevocation &&
    (canReuseConfiguration
      ? !authorizationDisabled
      : dirty && Boolean(target) && executionReady);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!canSubmit) return;
    if (canReuseConfiguration) authorization.approve();
    else save.mutate();
  };
  const controlsDisabled =
    readOnly || busy || authorization.confirmingRevocation;
  const canRevoke = manageAuthorization && approved;
  const canApproveSaved =
    manageAuthorization &&
    !approved &&
    readOnly &&
    canAuthorizeWithoutConfiguration(currentBinding);
  const waker =
    kind === "waker"
      ? executors.data?.wakers.find((item) => item.id === target)
      : undefined;
  const executorName =
    (kind === "team" ? team?.channel?.name : waker?.name) || target;
  const executorOptions =
    kind === "waker"
      ? executors.data?.wakers.flatMap((item) =>
          item.id
            ? [
                {
                  value: item.id,
                  label: item.name || item.id,
                  icon: (
                    <StaticAvatar
                      name={item.name || item.id}
                      src={item.avatar}
                      size="xs"
                    />
                  ),
                },
              ]
            : [],
        )
      : executors.data?.teams.flatMap(({ channel }) =>
          channel?.id
            ? [
                {
                  value: channel.id,
                  label: channel.name || channel.id,
                },
              ]
            : [],
        );
  useSettingsDraftGuard({
    dirty: !readOnly && dirty,
    pending: busy,
  });
  const inlineApproval = !readOnly && !approved;
  const scope =
    directory || listedProject?.name || selectedProject.data?.name || projectID;
  const fieldError =
    executors.error ||
    projectCatalogue.error ||
    selectedProject.error ||
    editor?.directoryError;
  const executionError = !readOnly && execution.error;
  const authorizationError = authorization.error ? (
    <p role="alert" className="text-destructive type-body basis-full">
      {localApiErrorMessage(authorization.error, t("operationFailed"))}
    </p>
  ) : null;
  const actions = (
    <>
      {save.error ? (
        <p role="alert" className="text-destructive type-body basis-full">
          {localApiErrorMessage(save.error, t("bindingSaveFailed"))}
        </p>
      ) : null}
      {!inlineApproval && dirty ? (
        <span className="type-body text-content-secondary mr-auto">
          {t("unsavedChanges")}
        </span>
      ) : null}
      <Button
        type="button"
        variant="settings-outline"
        size="settings"
        disabled={busy}
        onClick={() => {
          save.reset();
          onClose();
        }}
      >
        {t("cancel")}
      </Button>
      <Button
        type="submit"
        size="settings"
        form={id + "-form"}
        aria-busy={busy}
        disabled={!canSubmit}
      >
        {t(approved ? "save" : "authorize")}
      </Button>
    </>
  );
  return (
    <form id={id + "-form"} onSubmit={submit}>
      <header className="ui-sg-row">
        <div className="ui-sg-label">
          <div className="flex flex-wrap items-center gap-2">
            <h4 id={titleId} className="type-ui font-medium wrap-anywhere">
              {title}
            </h4>
            <BindingStatus binding={currentBinding} />
          </div>
          <small>
            {executorName
              ? approved && readOnly
                ? t("repliesBy", { name: executorName })
                : executorName
              : t("notConfigured")}
          </small>
        </div>
        <div className="ui-sg-control flex-wrap">
          {canApproveSaved ? (
            <Button
              type="button"
              size="settings"
              variant="settings-outline"
              aria-busy={authorization.isPending}
              disabled={busy || authorizationDisabled}
              onClick={authorization.approve}
            >
              {t("authorize")}
            </Button>
          ) : canRevoke ? (
            <SettingsDangerButton
              icon={ShieldOff}
              disabled={
                busy ||
                authorizationDisabled ||
                authorization.confirmingRevocation
              }
              onClick={authorization.startRevocation}
            >
              {t("revoke")}
            </SettingsDangerButton>
          ) : null}
          {editAction}
          {readOnly ? (
            <Button
              type="button"
              size="icon"
              variant="ghost"
              aria-label={t(
                expanded ? "hideConfiguration" : "showConfiguration",
              )}
              title={t(expanded ? "hideConfiguration" : "showConfiguration")}
              aria-expanded={expanded}
              aria-controls={id + "-configuration"}
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? (
                <ChevronUp strokeWidth={1.5} aria-hidden="true" />
              ) : (
                <ChevronDown strokeWidth={1.5} aria-hidden="true" />
              )}
            </Button>
          ) : null}
        </div>
      </header>
      {authorizationError}
      {canRevoke && authorization.confirmingRevocation ? (
        <div className="ui-sg-confirm">
          <div className="ui-sg-label">
            <small>{t("revokeHint")}</small>
          </div>
          <div className="ui-sg-control">
            <Button
              type="button"
              size="settings"
              variant="settings-outline"
              disabled={busy}
              onClick={authorization.cancelRevocation}
            >
              {t("keepAuthorization")}
            </Button>
            <Button
              type="button"
              size="settings"
              variant="danger"
              loading={authorization.isPending}
              disabled={save.isPending || authorizationDisabled}
              onClick={authorization.confirmRevocation}
            >
              {t("confirmRevoke")}
            </Button>
          </div>
        </div>
      ) : null}
      <div
        id={id + "-configuration"}
        hidden={readOnly && !expanded}
        className="ui-ss-rise"
      >
        <fieldset disabled={controlsDisabled} className="min-w-0">
          <BindingConfigurationFields
            executor={
              <>
                <BindingExecutorKind
                  value={readOnly && !target ? "" : kind}
                  onChange={
                    controlsDisabled
                      ? undefined
                      : (value) =>
                          changeDraft({
                            kind: value,
                            target: "",
                            projectID: "",
                            directory: "",
                          })
                  }
                />
                <SettingsSelect
                  className="ui-ss-select"
                  value={target}
                  options={executorOptions ?? []}
                  aria-label={t("executor")}
                  placeholder={executorName || t("chooseExecutor")}
                  onChange={(value) =>
                    changeDraft({ target: value, projectID: "", directory: "" })
                  }
                  disabled={controlsDisabled}
                />
              </>
            }
            runtime={
              kind === "waker" ? (
                <>
                  <ExecutionConfigurationControls
                    state={execution}
                    onChange={(value) => changeDraft({ options: value })}
                    presentation="settings"
                    savedSelection={
                      readOnly
                        ? { value: options, placeholder: t("notConfigured") }
                        : undefined
                    }
                    disabled={controlsDisabled}
                  />
                  {executionError ? (
                    <div className="flex w-full flex-wrap items-center gap-2">
                      <p role="alert" className="text-destructive type-caption">
                        {localApiErrorMessage(
                          executionError,
                          t("common:executionSelection.loadError"),
                        )}
                      </p>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        disabled={
                          execution.runtimesQuery.isFetching ||
                          execution.accountsQuery.isFetching ||
                          execution.catalogRefreshing
                        }
                        onClick={() => {
                          if (execution.runtimesQuery.isError)
                            void execution.runtimesQuery.refetch();
                          if (execution.accountsQuery.isError)
                            void execution.accountsQuery.refetch();
                          if (execution.catalogIssue)
                            void execution.refreshCatalog();
                        }}
                      >
                        {t("reload")}
                      </Button>
                    </div>
                  ) : null}
                </>
              ) : (
                <p className="text-content-secondary type-caption">
                  {t("teamDefaults")}
                </p>
              )
            }
            scope={
              <WorkspaceScopePicker
                ownerId={owner}
                projects={
                  selectedProject.data?.id && !listedProject
                    ? [...projects, selectedProject.data]
                    : projects
                }
                projectId={projectID}
                onSelectManaged={() =>
                  changeDraft({ projectID: "", directory: "" })
                }
                onSelectProject={(value) =>
                  changeDraft({ projectID: value, directory: "" })
                }
                onPickDirectory={async () => {
                  try {
                    const path = await selectDirectory();
                    if (path) changeDraft({ directory: path, projectID: "" });
                  } catch (error) {
                    setEditor((current) =>
                      current && current.initial === editor?.initial
                        ? { ...current, directoryError: error }
                        : current,
                    );
                  }
                }}
                trigger={
                  <FieldControlTrigger
                    aria-label={t("scope")}
                    title={scope || undefined}
                    disabled={controlsDisabled}
                  >
                    <span>{scope || t("scopePlaceholder")}</span>
                  </FieldControlTrigger>
                }
              />
            }
            controllers={
              currentBinding.kind === "group"
                ? {
                    id: id + "-controllers",
                    control: (
                      <Input
                        appearance="catalog"
                        id={id + "-controllers"}
                        aria-describedby={id + "-controllers-hint"}
                        required
                        placeholder={
                          currentBinding.controllerIds?.join(", ") ||
                          t("controllers")
                        }
                        value={controllers}
                        onChange={(e) =>
                          changeDraft({ controllers: e.target.value })
                        }
                      />
                    ),
                  }
                : undefined
            }
            workflow={{
              id: id + "-workflow",
              control: (
                <Switch
                  id={id + "-workflow"}
                  checked={allowWorkflow}
                  onClick={() => changeDraft({ allowWorkflow: !allowWorkflow })}
                />
              ),
            }}
          />
        </fieldset>
      </div>
      {fieldError ? (
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          <p role="alert" className="text-destructive type-caption">
            {localApiErrorMessage(fieldError, t("operationFailed"))}
          </p>
          {executors.isError ||
          projectCatalogue.error ||
          selectedProject.isError ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                if (executors.isError) void executors.refetch();
                if (projectCatalogue.error) void projectCatalogue.retry();
                if (selectedProject.isError) void selectedProject.refetch();
              }}
            >
              {t("reload")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {inlineApproval || canApproveSaved ? (
        <div className="ui-sg-confirm">
          <div className="ui-sg-label">
            <small>
              {t(
                currentBinding.kind === "group"
                  ? "groupAuthorization"
                  : "directAuthorization",
              )}
            </small>
          </div>
          {inlineApproval ? (
            <div className="ui-sg-control">{actions}</div>
          ) : null}
        </div>
      ) : !readOnly ? (
        <FormFooter host="page">{actions}</FormFooter>
      ) : null}
    </form>
  );
}
