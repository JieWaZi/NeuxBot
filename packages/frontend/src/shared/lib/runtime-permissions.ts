export type PermissionLevel = "default" | "auto" | "full-access";

export const defaultNewChatPermission: PermissionLevel = "full-access";

export const permissionLevels: readonly PermissionLevel[] = [
  "default",
  "auto",
  "full-access",
];

export const permissionLevelTranslationKeys = {
  default: {
    label: "permission.level.default.label",
    description: "permission.level.default.description",
  },
  auto: {
    label: "permission.level.auto.label",
    description: "permission.level.auto.description",
  },
  "full-access": {
    label: "permission.level.fullAccess.label",
    description: "permission.level.fullAccess.description",
  },
} as const;

type RuntimePermissionSource = {
  defaultModel?: string;
  models?: ReadonlyArray<{
    id?: string;
    permissionLevels?: ReadonlyArray<string>;
  }>;
};

export function permissionLevelOf(value?: string): PermissionLevel | undefined {
  return permissionLevels.find((level) => level === value);
}

export function supportedPermissionLevels(
  values?: readonly string[],
): ReadonlySet<PermissionLevel> {
  return new Set(values?.flatMap((value) => permissionLevelOf(value) ?? []));
}

export function modelPermissionLevels(
  models: RuntimePermissionSource["models"],
  modelID?: string,
): ReadonlySet<PermissionLevel> {
  const selectedID = modelID?.trim() || models?.[0]?.id || "";
  const selected = models?.find((model) => model.id === selectedID);
  return supportedPermissionLevels(selected?.permissionLevels);
}

export function runtimeDefaultPermissionLevels(
  runtime: RuntimePermissionSource,
): ReadonlySet<PermissionLevel> {
  return modelPermissionLevels(runtime.models, runtime.defaultModel);
}
