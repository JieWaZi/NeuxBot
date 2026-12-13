import { ExecutionPermissionControl } from "@/shared/ui/execution-selection-controls";
import type { ExecutionSelectionState } from "@/shared/hooks/use-execution-selection";
import { usesNativeModelCatalog } from "@/shared/api/runtime-queries";
import { listAiAccountsOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Folder } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useContext, type ComponentProps } from "react";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { WorkspaceProjectWorkbench } from "./chat-workspace-host";

import type {
  GithubComJieWaZiNeuxBotServerApisProjectsProjectResource as ProjectResource,
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeOption as RuntimeOption,
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeModelOption as RuntimeModelOption,
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeReasoningOption as RuntimeReasoningOption,
} from "@/shared/api/generated/types.gen";
import {
  permissionLevelTranslationKeys,
  permissionLevels,
  type PermissionLevel,
} from "@/shared/lib/runtime-permissions";
import {
  ComposerApproval,
  ComposerFolder,
} from "#affectui/chat-composer-clean";
import { useNavigate } from "react-router-dom";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { WorkspaceScopePicker } from "@/shared/ui/workspace-scope-picker";
import { OverflowText } from "@/shared/ui/overflow-text";
import { ExecutionPicker } from "@/shared/ui/execution-picker";
import { ChatEffortEffects } from "./chat-effort-effects";
import { isMaximumReasoning } from "@/shared/lib/runtime-reasoning";
import {
  ChatComposerWorkspaceStrip,
  composerContextControlClassName,
} from "./chat-composer-workspace-strip";

export type ChatExecutionSelectionPatch = Partial<{
  accountId: string;
  model: string;
  permissionLevel: PermissionLevel;
  reasoning: string;
  fast: boolean | null;
  contextWindow: string;
  runtimeId: string;
}>;

type ChatComposerControlsProps = {
  loadAccounts?: boolean;
  onModelPickerOpenChange?: (open: boolean) => void;
  preservePermissionOnModelChange?: boolean;
  executionControlsDisabled?: boolean;
  permissionDisabled?: boolean;
  workspaceReadOnly?: boolean;
  hideWorkspace?: boolean;
  selectedAccountId?: string;
  activeChatId?: string;
  availableReasoningOptions?: RuntimeReasoningOption[];
  modelOptionsOverride?: RuntimeModelOption[];
  defaultModel?: string;
  catalogState?: string;
  catalogIssue?: ExecutionSelectionState["catalogIssue"];
  catalogPending?: boolean;
  catalogRefreshing?: boolean;
  refreshCatalog?: () => unknown;
  fastSupported?: boolean;
  selectedFast?: boolean;
  selectedContextWindow?: string;
  enableContextWindow?: boolean;
  sessionSwitchPending?: boolean;
  thinkingPending?: boolean;
  historicalRuntime?: RuntimeOption;
  historicalRuntimeDisabled: boolean;
  wakerDefaultUnavailable?: boolean;
  onPickDirectory: () => void | Promise<void>;
  onSelectManaged: () => void;
  onSelectProject: (projectId: string) => void;
  onManageProjects?: () => void;
  projects: ProjectResource[];
  projectScope?: "team";
  runtimeId: string;
  runtimes: RuntimeOption[];
  selectedDraftProject?: ProjectResource;
  selectedModel: string;
  selectedModelName: string;
  permissionNote?: string;
  selectedPermissionLevel: PermissionLevel;
  selectedReasoning: string;
  selectedRuntime?: RuntimeOption;
  selectedWakerId?: string;
  supportedPermissions: ReadonlySet<PermissionLevel>;
  updateExecutionSelection: (patch: ChatExecutionSelectionPatch) => void;
  /** Git 分支查询目录；已有对话时优先用源目录而非受管工作区。 */
  workspaceDirectory: string;
  workspaceLabel: string;
};

// 入口在 ChatThread 内提供上下文，模型目录和账号仍由原选择器读取。
function ComposerModelPicker(props: ComponentProps<typeof ExecutionPicker>) {
  const ordinary = useOrdinaryConversation();
  return <ExecutionPicker {...props} clean={ordinary} />;
}

const stripControlClassName = composerContextControlClassName;

const approvalMode = {
  default: "ask",
  auto: "auto",
  "full-access": "full",
} as const;

function ComposerPermission({
  selectedPermissionLevel,
  supportedPermissions,
  permissionNote,
  permissionDisabled,
  updateExecutionSelection,
}: Pick<
  ChatComposerControlsProps,
  | "selectedPermissionLevel"
  | "supportedPermissions"
  | "permissionNote"
  | "permissionDisabled"
  | "updateExecutionSelection"
>) {
  const { t } = useTranslation("common");
  const choice = (level: PermissionLevel) => ({
    id: approvalMode[level],
    label: t(permissionLevelTranslationKeys[level].label),
    description: t(permissionLevelTranslationKeys[level].description),
  });
  const mode = choice(selectedPermissionLevel);
  return (
    <ComposerApproval
      mode={mode}
      label={t("permission.pickerAria", { name: mode.label })}
      choices={permissionLevels
        .filter((level) => supportedPermissions.has(level))
        .map(choice)}
      disabled={permissionDisabled}
      note={permissionNote}
      onApprovalChange={(id) => {
        const level = permissionLevels.find(
          (level) => approvalMode[level] === id,
        );
        if (level && supportedPermissions.has(level))
          updateExecutionSelection({ permissionLevel: level });
      }}
    />
  );
}

function ComposerWorkspace({
  workspaceLabel,
  workspaceDirectory,
  workspaceReadOnly,
  selectedDraftProject,
  selectedWakerId,
  projects,
  projectScope,
  onManageProjects,
  onPickDirectory,
  onSelectManaged,
  onSelectProject,
}: Pick<
  ChatComposerControlsProps,
  | "workspaceLabel"
  | "workspaceDirectory"
  | "workspaceReadOnly"
  | "selectedDraftProject"
  | "selectedWakerId"
  | "projects"
  | "projectScope"
  | "onManageProjects"
  | "onPickDirectory"
  | "onSelectManaged"
  | "onSelectProject"
>) {
  const { t } = useTranslation(["chat", "project"]);
  const navigate = useNavigate();
  const manage =
    onManageProjects ??
    (selectedWakerId
      ? () => navigate("/wakers/" + selectedWakerId + "/projects")
      : undefined);
  return (
    <ComposerFolder
      label={t("selectWorkspace")}
      folder={workspaceLabel || t("selectWorkspace")}
      title={
        workspaceReadOnly
          ? t("workspaceLockedHint")
          : workspaceDirectory || t("selectWorkspace")
      }
      disabled={workspaceReadOnly}
      sections={
        workspaceReadOnly
          ? []
          : [
              {
                rows: [
                  {
                    id: "managed",
                    label: t("defaultWorkspace"),
                    checked: !selectedDraftProject && !workspaceDirectory,
                  },
                  { id: "local", label: t("chooseLocalDirectory") },
                ],
              },
              {
                title: t(
                  projectScope === "team"
                    ? "availableTeamProjects"
                    : "availableProjects",
                ),
                rows: [
                  ...projects.flatMap((project) =>
                    project.id
                      ? [
                          {
                            id: "project:" + project.id,
                            label: project.name || project.id,
                            description: project.available
                              ? [
                                  t(
                                    project.shared
                                      ? "project:catalog.shared"
                                      : "project:catalog.personal",
                                  ),
                                  project.sources?.find(
                                    (source) => source.isDefault,
                                  )?.path ||
                                    t("projectDirectoryCount", {
                                      count: project.sources?.length ?? 0,
                                    }),
                                ].join(" · ")
                              : t("projectUnavailable"),
                            checked: project.id === selectedDraftProject?.id,
                            disabled: !project.available,
                          },
                        ]
                      : [],
                  ),
                  ...(manage
                    ? [{ id: "manage", label: t("manageProjects") }]
                    : []),
                ],
              },
            ]
      }
      onFolderChange={(id) => {
        if (workspaceReadOnly) return;
        if (id === "managed") onSelectManaged();
        else if (id === "local") void onPickDirectory();
        else if (id === "manage") void manage?.();
        else {
          const project = projects.find((item) => "project:" + item.id === id);
          if (project?.id && project.available) onSelectProject(project.id);
        }
      }}
    />
  );
}

/** 普通与 Team composer 共用工作区、权限、Runtime、模型和推理控件。 */
export function useChatComposerControls({
  loadAccounts = true,
  onModelPickerOpenChange,
  preservePermissionOnModelChange = true,
  executionControlsDisabled = false,
  permissionDisabled = executionControlsDisabled,
  workspaceReadOnly = false,
  hideWorkspace = false,
  selectedAccountId,
  activeChatId,
  availableReasoningOptions,
  modelOptionsOverride,
  defaultModel,
  catalogState,
  catalogIssue,
  catalogPending,
  catalogRefreshing,
  refreshCatalog,
  fastSupported,
  selectedFast,
  selectedContextWindow,
  enableContextWindow,
  sessionSwitchPending,
  thinkingPending,
  historicalRuntime,
  historicalRuntimeDisabled,
  wakerDefaultUnavailable,
  onPickDirectory,
  onSelectManaged,
  onSelectProject,
  onManageProjects,
  projects,
  projectScope,
  runtimeId,
  runtimes,
  selectedDraftProject,
  selectedModel,
  selectedModelName,
  permissionNote,
  selectedPermissionLevel,
  selectedReasoning,
  selectedRuntime,
  selectedWakerId,
  supportedPermissions,
  updateExecutionSelection,
  workspaceDirectory,
  workspaceLabel,
}: ChatComposerControlsProps) {
  const { t } = useTranslation(["chat", "common", "waker"]);
  const accountsQuery = useQuery({
    ...listAiAccountsOptions(),
    enabled: loadAccounts && selectedAccountId !== undefined,
  });
  const accounts = accountsQuery.data?.resources ?? [];
  const selectedAccount = accounts.find(
    (account) =>
      account.id === selectedAccountId &&
      account.runtimeId === selectedRuntime?.id,
  );
  const modelOptions =
    modelOptionsOverride ??
    (selectedAccountId &&
    selectedAccountId !== "system" &&
    selectedAccount?.authMode !== "subscription"
      ? (selectedAccount?.selectedModels ?? []).map((id) => ({
          id,
          name: id,
          reasoningOptions: [],
        }))
      : (selectedRuntime?.models ?? []));
  const projectWorkbench = useContext(WorkspaceProjectWorkbench);
  const workspaceLocked = workspaceReadOnly || Boolean(activeChatId);
  const workspaceControl = workspaceLocked ? (
    <span
      data-testid="composer-workspace-control"
      data-overflow-trigger
      aria-label={workspaceLabel}
      title={t("chat:workspaceLockedHint")}
      className={cn(
        stripControlClassName,
        "hover:text-muted-foreground max-w-45 cursor-default font-medium opacity-55 hover:bg-transparent",
      )}
    >
      <Folder aria-hidden className="size-icon-xs shrink-0" />
      <OverflowText className="min-w-0">{workspaceLabel}</OverflowText>
    </span>
  ) : (
    <WorkspaceScopePicker
      projects={projects}
      projectScope={projectScope}
      projectId={selectedDraftProject?.id}
      ownerId={selectedWakerId}
      onManageProjects={
        onManageProjects ??
        (projectWorkbench ? () => projectWorkbench.open() : undefined)
      }
      onPickDirectory={onPickDirectory}
      onSelectManaged={onSelectManaged}
      onSelectProject={onSelectProject}
      trigger={
        <Button
          type="button"
          data-testid="composer-workspace-control"
          data-overflow-trigger
          title={workspaceDirectory || t("chat:selectWorkspace")}
          variant="ghost"
          size="sm"
          className={cn(stripControlClassName, "max-w-45 font-medium")}
        >
          <Folder aria-hidden className="size-icon-xs shrink-0" />
          <OverflowText className="min-w-0">{workspaceLabel}</OverflowText>
          <ChevronDown className="text-muted-foreground" aria-hidden />
        </Button>
      }
    />
  );

  const renderPermissionControl = (simplified: boolean) => (
    <ExecutionPermissionControl
      disabled={permissionDisabled}
      selectedPermissionLevel={selectedPermissionLevel}
      supportedPermissions={supportedPermissions}
      note={permissionNote}
      iconOnly={simplified}
      triggerClassName={simplified ? undefined : stripControlClassName}
      onChange={(permissionLevel) =>
        updateExecutionSelection({ permissionLevel })
      }
    />
  );
  const renderComposerSettings = (simplified: boolean) => (
    <>
      {simplified ? renderPermissionControl(true) : null}
      <ComposerModelPicker
        iconOnly={simplified}
        disabled={executionControlsDisabled}
        onOpenChange={onModelPickerOpenChange}
        runtimes={runtimes}
        accounts={accounts}
        runtime={selectedRuntime}
        historicalRuntime={historicalRuntime}
        accountId={selectedAccountId}
        models={modelOptions}
        modelId={selectedModel}
        modelName={selectedModelName}
        defaultModel={defaultModel}
        reasoning={selectedReasoning}
        reasoningOptions={availableReasoningOptions}
        allowDefaultReasoning={Boolean(
          selectedAccount ||
          usesNativeModelCatalog(
            selectedRuntime?.baseRuntimeId || selectedRuntime?.id,
          ),
        )}
        catalogState={catalogState}
        catalogIssue={catalogIssue}
        pending={thinkingPending || catalogPending}
        refreshing={catalogRefreshing}
        sessionSwitchPending={sessionSwitchPending}
        onRefresh={refreshCatalog}
        fast={selectedFast}
        fastSupported={fastSupported}
        onFast={(fast) => updateExecutionSelection({ fast })}
        contextWindow={selectedContextWindow}
        onContextWindow={
          enableContextWindow
            ? (contextWindow) => updateExecutionSelection({ contextWindow })
            : undefined
        }
        onReasoning={(reasoning) => updateExecutionSelection({ reasoning })}
        onModel={(runtime, accountId, model) => {
          const usesNativeCatalog = usesNativeModelCatalog(
            runtime.baseRuntimeId || runtime.id,
          );
          const options = model.reasoningOptions?.length
            ? model.reasoningOptions
            : runtime.reasoningOptions;
          const reasoning =
            usesNativeCatalog || accountId !== "system"
              ? ""
              : (options?.find((item) => item.id === runtime.defaultReasoning)
                  ?.id ??
                options?.[0]?.id ??
                "");
          updateExecutionSelection({
            runtimeId: runtime.id ?? "",
            accountId,
            model: model.id ?? "",
            ...(preservePermissionOnModelChange
              ? { permissionLevel: selectedPermissionLevel }
              : {}),
            reasoning,
            fast: null,
            ...(enableContextWindow ? { contextWindow: "" } : {}),
          });
        }}
      />
      {wakerDefaultUnavailable ? (
        <span role="alert" className="text-destructive type-caption">
          {t("waker:form.modelUnavailable")}
        </span>
      ) : null}
      {historicalRuntimeDisabled && !runtimeId ? (
        <span className="text-destructive type-caption">
          {t("chat:runtimeDisabledSwitch")}
        </span>
      ) : null}
    </>
  );

  const renderContextStrip = (part?: "approval" | "folder") => {
    if (part === "approval")
      return (
        <ComposerPermission
          selectedPermissionLevel={selectedPermissionLevel}
          supportedPermissions={supportedPermissions}
          permissionNote={permissionNote}
          permissionDisabled={permissionDisabled}
          updateExecutionSelection={updateExecutionSelection}
        />
      );
    if (part === "folder")
      return (
        <ComposerWorkspace
          workspaceLabel={workspaceLabel}
          workspaceDirectory={workspaceDirectory}
          workspaceReadOnly={workspaceLocked || hideWorkspace}
          selectedDraftProject={selectedDraftProject}
          selectedWakerId={selectedWakerId}
          projects={projects}
          projectScope={projectScope}
          onManageProjects={
            onManageProjects ??
            (projectWorkbench ? () => projectWorkbench.open() : undefined)
          }
          onPickDirectory={onPickDirectory}
          onSelectManaged={onSelectManaged}
          onSelectProject={onSelectProject}
        />
      );
    return (
      <ChatComposerWorkspaceStrip
        permissionControl={renderPermissionControl(false)}
        workspaceControl={hideWorkspace ? undefined : workspaceControl}
        workspaceDirectory={workspaceDirectory}
        workspaceLabel={hideWorkspace ? undefined : workspaceLabel}
      />
    );
  };

  return {
    composerEffects: (
      <ChatEffortEffects
        active={
          !thinkingPending &&
          isMaximumReasoning(
            availableReasoningOptions,
            selectedReasoning,
            selectedAccount?.defaultReasoning ||
              selectedRuntime?.defaultReasoning,
          )
        }
      />
    ),
    renderComposerSettings,
    renderContextStrip,
  };
}
