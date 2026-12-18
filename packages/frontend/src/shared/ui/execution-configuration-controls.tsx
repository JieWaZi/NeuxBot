import { useTranslation } from "react-i18next";

import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import type {
  ExecutionSelection,
  ExecutionSelectionState,
} from "@/shared/hooks/use-execution-selection";
import { permissionLevelOf } from "@/shared/lib/runtime-permissions";
import { ExecutionPicker } from "@/shared/ui/execution-picker";
import { ExecutionPermissionControl } from "@/shared/ui/execution-selection-controls";

/** 表单与聊天共用执行选择器，表单还可显式恢复为所选账号的默认模型。 */
export function ExecutionConfigurationControls({
  state,
  onChange,
  disabled = false,
  showPermissions = true,
  presentation = "default",
  savedSelection,
}: {
  state: ExecutionSelectionState;
  onChange: (value: ExecutionSelectionState["selection"]) => void;
  disabled?: boolean;
  showPermissions?: boolean;
  presentation?: "default" | "settings";
  savedSelection?: { value: ExecutionSelection; placeholder: string };
}) {
  const { t } = useTranslation("common");
  const { selection, runtime } = state;
  const displayed = savedSelection?.value ?? selection;
  const placeholder = savedSelection?.placeholder;
  const showStatus = presentation === "default";
  const change = (patch: Partial<ExecutionSelectionState["selection"]>) =>
    onChange({ ...selection, ...patch });
  const modelName = displayed.model
    ? state.models.find((item) => item.id === displayed.model)?.name ||
      displayed.model
    : (!displayed.runtimeId && placeholder) ||
      t("executionSelection.inheritModel");
  const chooseModel = (runtimeId: string, accountId: string, model: string) =>
    change({
      runtimeId,
      accountId,
      model,
      reasoning: "",
      fast: undefined,
      contextWindow:
        runtimeId === selection.runtimeId && accountId === selection.accountId
          ? selection.contextWindow
          : undefined,
    });
  return (
    <>
      <ExecutionPicker
        runtimes={state.runtimesQuery.data?.resources ?? []}
        accounts={state.accountsQuery.data?.resources ?? []}
        runtime={
          savedSelection && runtime?.id !== displayed.runtimeId
            ? undefined
            : runtime
        }
        historicalRuntime={
          displayed.runtimeId ? { id: displayed.runtimeId } : undefined
        }
        accountId={displayed.accountId}
        models={state.models}
        modelId={displayed.model ?? ""}
        modelName={modelName}
        defaultModel={state.defaultModel}
        reasoning={displayed.reasoning ?? ""}
        reasoningOptions={state.reasoningOptions}
        allowDefaultReasoning
        catalogState={state.catalogState}
        catalogIssue={state.catalogIssue}
        pending={state.loading || state.catalogPending}
        refreshing={state.catalogRefreshing}
        onRefresh={state.refreshCatalog}
        disabled={disabled || state.loading}
        onModel={(next, accountId, model) => {
          if (next.id && model.id) chooseModel(next.id, accountId, model.id);
        }}
        onDefaultModel={(next, accountId) => {
          if (next.id) chooseModel(next.id, accountId, "");
        }}
        onReasoning={(reasoning) => change({ reasoning })}
      />
      {showPermissions ? (
        <ExecutionPermissionControl
          selectedPermissionLevel={
            savedSelection
              ? permissionLevelOf(displayed.permissionLevel)
              : selection.permissionLevel
          }
          placeholder={placeholder}
          supportedPermissions={state.supportedPermissions}
          disabled={disabled || state.loading}
          onChange={(permissionLevel) => change({ permissionLevel })}
        />
      ) : null}
      {showStatus && state.loading ? (
        <span
          role="status"
          className="text-content-secondary type-caption w-full text-right"
        >
          {t("executionSelection.loading")}
        </span>
      ) : null}
      {showStatus && state.error ? (
        <span
          role="alert"
          className="text-destructive type-caption w-full text-right"
        >
          {localApiErrorMessage(state.error, t("executionSelection.loadError"))}
        </span>
      ) : null}
      {showStatus &&
      !state.loading &&
      !state.error &&
      !state.reasoningOptions.length &&
      runtime?.models?.some((item) => item.reasoningOptions?.length) ? (
        <span className="text-content-secondary type-caption w-full text-right">
          {t("executionSelection.reasoningUnavailable")}
        </span>
      ) : null}
    </>
  );
}
