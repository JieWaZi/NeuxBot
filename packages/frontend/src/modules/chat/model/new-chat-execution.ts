import type {
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeModelOption as RuntimeModel,
  GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeOption as Runtime,
} from "@/shared/api/generated/types.gen";
import {
  defaultNewChatPermission,
  permissionLevels,
  supportedPermissionLevels,
  type PermissionLevel,
} from "@/shared/lib/runtime-permissions";

/** 新会话的权限默认值与模型能力提示分开。 */
export function resolveNewChatExecution({
  runtime,
  accountId,
  model,
  catalog,
  reasoning,
  partnerDefault,
  permission,
}: {
  runtime?: Runtime;
  accountId: string;
  model?: string;
  catalog: RuntimeModel[];
  reasoning?: string;
  partnerDefault?: { model?: string; reasoning?: string };
  permission?: PermissionLevel;
}) {
  const usesRuntimeAccount =
    accountId === (runtime?.defaultAccountId || "system");
  const selectedModel =
    model || (usesRuntimeAccount ? runtime?.defaultModel : undefined) || "";
  const detectedModels = usesRuntimeAccount ? (runtime?.models ?? []) : [];
  const models = catalog.length ? catalog : detectedModels;
  const option = selectedModel
    ? models.find((candidate) => candidate.id === selectedModel)
    : undefined;
  const provider = runtime?.baseRuntimeId || runtime?.id;
  const supported = supportedPermissionLevels(option?.permissionLevels);
  // Codex 的审批和沙箱预设与账号及模型无关。
  const knownPermissions =
    provider === "codex" ? new Set(permissionLevels) : supported;
  const permissionOptions =
    knownPermissions.size || !runtime
      ? knownPermissions
      : new Set<PermissionLevel>([
          "default",
          defaultNewChatPermission,
          ...(permission ? [permission] : []),
        ]);
  const selectedPermission = permission ?? defaultNewChatPermission;

  return {
    model: selectedModel,
    models,
    reasoning:
      reasoning ??
      (selectedModel && selectedModel === partnerDefault?.model
        ? partnerDefault.reasoning
        : undefined) ??
      "",
    reasoningOptions: option?.reasoningOptions ?? [],
    permission: selectedPermission,
    permissionOptions,
    permissionUnsupported:
      knownPermissions.size > 0 && !knownPermissions.has(selectedPermission),
  };
}
