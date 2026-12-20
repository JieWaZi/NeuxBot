import { CircleAlert, Info, Sparkles, UserRound } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeOption as RuntimeOption } from "@/shared/api/generated/types.gen";
import {
  useExecutionSelection,
  type ExecutionSelectionState,
} from "@/shared/hooks/use-execution-selection";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { ModelWheel, type WheelModel } from "@/shared/ui/model-wheel";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import { SettingsSelect } from "@/shared/ui/settings-select";
import { SettingsEmptyState } from "./settings-empty-state";
import type { RuntimePatch } from "./runtime-settings-update";
import { SettingsInset, SettingsRow } from "./settings-section-layout";

export function useRuntimeSelection(
  runtime: RuntimeOption,
  enabled: boolean,
  options?: {
    loadNativeCatalog: boolean;
    loadAccounts: boolean;
    requireCatalogCredential: boolean;
  },
) {
  return useExecutionSelection({
    runtime,
    enabled,
    ...options,
    value: {
      runtimeId: runtime.id,
      accountId: runtime.defaultAccountId || "system",
      model: runtime.defaultModel ?? "",
      reasoning: runtime.defaultReasoning ?? "",
      fast: runtime.defaultFast,
      permissionLevel: runtime.defaultPermissionLevel,
    },
  });
}

export function accountDefaults(defaultAccountId: string): RuntimePatch {
  return {
    defaultAccountId,
    defaultModel: "",
    defaultReasoning: "",
    defaultFast: undefined,
  };
}

type RuntimeModelProps = {
  runtime: RuntimeOption;
  selection: ExecutionSelectionState;
  disabled: boolean;
  onSave: (patch: RuntimePatch) => void;
  onRequestOptions?: () => void;
  conversation?: boolean;
};

function InheritedModelPreview({
  runtime,
  selection,
}: Pick<RuntimeModelProps, "runtime" | "selection">) {
  const { t } = useTranslation("aiAccounts");
  const accountId = runtime.defaultAccountId || "system";
  const system = accountId === "system";
  const account = selection.accounts.find((item) => item.id === accountId);
  if (!system && !account?.hasCredential) return null;
  const name = runtimeDisplayName(runtime);
  const mark = (
    <RuntimeCliIcon runtimeId={runtime.baseRuntimeId || runtime.id} />
  );
  const inherit = {
    name: t("agents.inherit"),
    icon: <Sparkles size={16} strokeWidth={1.5} />,
  };
  // 不为插图探测账号或请求目录。内置账号可以展示本机已检测的模型，
  // 自定义账号仅展示与当前凭据匹配的目录，不能沿用另一账号的快照。
  const source =
    !selection.usesNativeCatalog || selection.catalogState === "fresh"
      ? selection.models
      : system && !selection.catalogState
        ? runtime.models
        : undefined;
  const names = new Set<string>();
  for (const model of source ?? []) {
    if (model.id) names.add(model.name?.trim() || model.id);
    if (names.size >= 8) break;
  }
  const models: WheelModel[] = Array.from(names, (label) => ({
    name: label,
    icon: mark,
  }));
  const illustration =
    models.length < 2
      ? [
          inherit,
          models[0] ?? {
            name: system ? t("system") : account?.name || accountId,
            icon: <UserRound size={16} strokeWidth={1.5} />,
          },
          { name, icon: mark },
        ]
      : [inherit, ...models];
  return (
    <SettingsInset
      title={t("agents.inheritTitle")}
      description={t("agents.inheritDescription", { name })}
      points={[t("agents.overrideInChat"), t("agents.keepPartnerModels")]}
      visual={
        <ModelWheel
          models={illustration}
          still={models.length < 2}
          hold={1800}
        />
      }
    />
  );
}

export function RuntimeModelFields({
  runtime,
  selection,
  disabled,
  onSave,
  onRequestOptions,
  conversation = false,
}: RuntimeModelProps) {
  const { t } = useTranslation(["aiAccounts", "common"]);
  const title = t(
    conversation ? "agents.conversationModel" : "agents.defaultModel",
  );
  const id = runtime.defaultModel;
  const models = selection.models;
  const busy =
    selection.catalogRefreshing || selection.accountsQuery.isFetching;
  const unavailable =
    !onRequestOptions && (selection.loading || !models.length);
  const snapshot =
    !selection.catalogState &&
    (!runtime.defaultAccountId || runtime.defaultAccountId === "system")
      ? runtime.models?.find((model) => model.id === id)
      : undefined;
  const model =
    models.find((item) => item.id === (id || selection.effectiveModel)) ??
    snapshot;
  const reasoning = model
    ? model.reasoningOptions?.length
      ? model.reasoningOptions
      : selection.reasoningOptions
    : [];
  const fastSupported = Boolean(model?.fastSupported);
  const expanded = Boolean(model && (id || !conversation));
  const fast =
    runtime.defaultFast === undefined
      ? "__native_default"
      : runtime.defaultFast
        ? "on"
        : "off";
  return (
    <>
      <SettingsRow
        grouped
        title={title}
        description={conversation ? t("agents.modelSource") : undefined}
      >
        <SettingsSelect
          className="ui-sm-pick"
          aria-label={title}
          value={id || "__native_default"}
          disabled={disabled || unavailable}
          onOpen={onRequestOptions}
          onChange={(model) =>
            onSave({
              defaultModel: model === "__native_default" ? "" : model,
              defaultReasoning: "",
              defaultFast: undefined,
            })
          }
          options={[
            {
              value: "__native_default",
              label: t("agents.inherit"),
              icon: <Sparkles size={15} strokeWidth={1.5} aria-hidden />,
            },
            ...(id && !models.some((model) => model.id === id)
              ? [{ value: id, label: snapshot?.name || id, disabled: true }]
              : []),
            ...models.flatMap((model) =>
              model.id
                ? [
                    {
                      value: model.id,
                      label: model.name || model.id,
                      icon: (
                        <RuntimeCliIcon
                          runtimeId={runtime.baseRuntimeId || runtime.id}
                          size={15}
                        />
                      ),
                    },
                  ]
                : [],
            ),
            ...(!models.length && busy
              ? [
                  {
                    value: "__loading",
                    label: t("loadingNativeModels"),
                    disabled: true,
                  },
                ]
              : []),
          ]}
        />
      </SettingsRow>
      {conversation &&
      !id &&
      runtime.enabled &&
      runtime.installed &&
      !selection.catalogIssue &&
      !selection.error ? (
        <InheritedModelPreview runtime={runtime} selection={selection} />
      ) : null}
      {expanded && reasoning.length ? (
        <SettingsRow
          grouped
          className="ui-ss-rise"
          title={t("agents.reasoning")}
        >
          <SettingsSelect
            className="ui-sm-pick"
            aria-label={t("agents.reasoning")}
            value={runtime.defaultReasoning || "__native_default"}
            disabled={disabled}
            onOpen={onRequestOptions}
            onChange={(value) =>
              onSave({
                defaultReasoning: value === "__native_default" ? "" : value,
              })
            }
            options={[
              { value: "__native_default", label: t("agents.inherit") },
              ...(runtime.defaultReasoning &&
              !reasoning.some(
                (option) => option.id === runtime.defaultReasoning,
              )
                ? [
                    {
                      value: runtime.defaultReasoning,
                      label: runtime.defaultReasoning,
                      disabled: true,
                    },
                  ]
                : []),
              ...reasoning.flatMap((option) =>
                option.id
                  ? [{ value: option.id, label: option.name || option.id }]
                  : [],
              ),
            ]}
          />
        </SettingsRow>
      ) : null}
      {expanded && fastSupported ? (
        <SettingsRow grouped className="ui-ss-rise" title={t("agents.fast")}>
          <SettingsSelect
            className="ui-sm-pick"
            aria-label={t("agents.fast")}
            value={fast}
            disabled={disabled}
            onChange={(value) =>
              onSave({
                defaultFast:
                  value === "__native_default" ? undefined : value === "on",
              })
            }
            options={[
              { value: "__native_default", label: t("nativeDefault") },
              { value: "off", label: t("common:executionSelection.fastOff") },
              { value: "on", label: t("common:executionSelection.fastOn") },
            ]}
          />
        </SettingsRow>
      ) : null}
      {!conversation ||
      (selection.catalogState && !selection.accountsQuery.isError) ? (
        <RuntimeModelNotice runtime={runtime} selection={selection} />
      ) : null}
    </>
  );
}

function RuntimeModelNotice({
  runtime,
  selection,
}: Pick<RuntimeModelProps, "runtime" | "selection">) {
  const { t } = useTranslation(["aiAccounts", "common"]);
  const issue = selection.catalogIssue;
  if (
    issue === "catalogEmpty" &&
    runtime.auth !== "missing" &&
    !selection.error
  ) {
    return (
      <SettingsEmptyState
        kind="models"
        title={t(
          (runtime.baseRuntimeId || runtime.id) === "pi"
            ? "systemModelsUnconfigured"
            : "agents.noAccountModels",
        )}
      />
    );
  }
  if (issue) {
    const Icon = issue === "catalogModelUnavailable" ? Info : CircleAlert;
    return (
      <p
        role="status"
        className="type-body text-content-secondary flex items-start gap-2 px-4 py-3"
      >
        <Icon
          aria-hidden
          size={16}
          strokeWidth={1.5}
          className="mt-0.5 shrink-0"
        />
        {runtime.auth === "missing"
          ? t("agents.modelsRequireLogin")
          : t(`common:executionSelection.${issue}`)}
      </p>
    );
  }
  return selection.error ? (
    <p
      role="alert"
      className="type-body text-destructive flex items-start gap-2 px-4 py-3"
    >
      <CircleAlert
        aria-hidden
        size={16}
        strokeWidth={1.5}
        className="mt-0.5 shrink-0"
      />
      {t("agents.catalogFailed")}
    </p>
  ) : null;
}
