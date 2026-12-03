import type { AppModuleId } from "./app-navigation-model";

const partnerNavigationStorageKey = "bot.partner-navigation";
export const defaultContextSidebarWidth = 248;

export type WakerNavigationGroup = { name: string; wakerIds: string[] };
export type SidebarConversationFilter = "all" | "team" | "waker";

export type PartnerNavigationPreferences = {
  collapsedGroups: Record<string, string[]>;
  contextSidebarWidth: number;
  currentPartnerId: string;
  currentRailKey: string;
  /** 左侧导航的伙伴与会话视图。 */
  conversationSidebarView?: "conversations" | "partners";
  conversationFilter?: SidebarConversationFilter;
  /** Shell 左侧栏的手动收起状态。 */
  globalSidebarCollapsed: boolean;
  lastTeamThreads: Record<string, string>;
  railExpanded: boolean;
  railOrder: string[];
  railPins?: Record<string, boolean>;
  /** 任务栏中由用户显示的项目，按工作区项目身份记录。 */
  sidebarProjectIds?: string[];
  /** 待导入 Core 的旧版分组。服务端确认后从本机偏好移除。 */
  wakerGroups?: WakerNavigationGroup[];
};

const defaultPreferences: PartnerNavigationPreferences = {
  collapsedGroups: {},
  contextSidebarWidth: defaultContextSidebarWidth,
  currentPartnerId: "",
  currentRailKey: "",
  globalSidebarCollapsed: false,
  lastTeamThreads: {},
  railExpanded: false,
  railOrder: [],
};

export const contextSidebarWidthRange = {
  max: 400,
  min: 216,
} as const;

export function clampContextSidebarWidth(value: number): number {
  if (!Number.isFinite(value)) return defaultPreferences.contextSidebarWidth;
  return Math.min(
    contextSidebarWidthRange.max,
    Math.max(contextSidebarWidthRange.min, Math.round(value)),
  );
}

export type AppPinnableModuleId = Exclude<
  AppModuleId,
  "partners" | "resources" | "settings" | "work-board"
>;
// 工作看板由顶栏通知入口打开；其余模块按用户偏好固定到模块栏。
export const appPinnableModules = [
  "usage",
  "knowledge",
  "automatic-tasks",
] as const satisfies readonly AppPinnableModuleId[];
export function pinnedAppModules(
  choices: Readonly<Record<string, boolean>> = {},
): readonly AppPinnableModuleId[] {
  return appPinnableModules.filter(
    (id) => choices[id] ?? (id === "usage" || id === "automatic-tasks"),
  );
}
function booleanRecord(value: unknown): Record<string, boolean> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
    ),
  );
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return Array.from(
    new Set(
      value.filter(
        (item): item is string => typeof item === "string" && Boolean(item),
      ),
    ),
  );
}

function stringArrayRecord(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, items]) => {
      const normalized = stringArray(items);
      return key && normalized.length > 0 ? [[key, normalized]] : [];
    }),
  );
}

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      key && typeof item === "string" && item ? [[key, item]] : [],
    ),
  );
}

function normalizeWakerGroups(value: unknown): WakerNavigationGroup[] {
  if (!Array.isArray(value)) return [];
  const groups: WakerNavigationGroup[] = [];
  const names = new Set<string>();
  const assigned = new Set<string>();
  for (const group of value) {
    if (!group || typeof group.name !== "string") continue;
    const name = group.name.trim();
    if (!name || names.has(name)) continue;
    names.add(name);
    const wakerIds = stringArray(group.wakerIds).filter(
      (id) => !assigned.has(id),
    );
    for (const id of wakerIds) assigned.add(id);
    groups.push({ name, wakerIds });
  }
  return groups;
}

export function readPartnerNavigationPreferences(): PartnerNavigationPreferences {
  if (typeof window === "undefined") return defaultPreferences;
  try {
    const raw = window.localStorage.getItem(partnerNavigationStorageKey);
    if (!raw) return defaultPreferences;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return defaultPreferences;
    const currentPartnerId =
      "currentPartnerId" in value && typeof value.currentPartnerId === "string"
        ? value.currentPartnerId
        : "";
    return {
      collapsedGroups:
        "collapsedGroups" in value
          ? stringArrayRecord(value.collapsedGroups)
          : {},
      contextSidebarWidth:
        "contextSidebarWidth" in value &&
        typeof value.contextSidebarWidth === "number"
          ? clampContextSidebarWidth(value.contextSidebarWidth)
          : defaultPreferences.contextSidebarWidth,
      currentPartnerId,
      currentRailKey:
        "currentRailKey" in value && typeof value.currentRailKey === "string"
          ? value.currentRailKey
          : currentPartnerId
            ? `waker:${currentPartnerId}`
            : "",
      conversationSidebarView:
        "conversationSidebarView" in value &&
        value.conversationSidebarView === "conversations"
          ? "conversations"
          : undefined,
      conversationFilter:
        "conversationFilter" in value &&
        (value.conversationFilter === "team" ||
          value.conversationFilter === "waker")
          ? value.conversationFilter
          : undefined,
      globalSidebarCollapsed:
        "globalSidebarCollapsed" in value &&
        value.globalSidebarCollapsed === true,
      lastTeamThreads:
        "lastTeamThreads" in value ? stringRecord(value.lastTeamThreads) : {},
      railExpanded: "railExpanded" in value && value.railExpanded === true,
      railOrder: "railOrder" in value ? stringArray(value.railOrder) : [],
      railPins: "railPins" in value ? booleanRecord(value.railPins) : {},
      ...("sidebarProjectIds" in value
        ? { sidebarProjectIds: stringArray(value.sidebarProjectIds) }
        : {}),
      wakerGroups:
        "wakerGroups" in value
          ? normalizeWakerGroups(value.wakerGroups)
          : undefined,
    };
  } catch {
    return defaultPreferences;
  }
}

export function rememberTeamThread(
  preferences: PartnerNavigationPreferences,
  channelId: string,
  threadId: string,
): PartnerNavigationPreferences {
  if (!channelId || !threadId) return preferences;
  if (preferences.lastTeamThreads[channelId] === threadId) return preferences;
  return {
    ...preferences,
    lastTeamThreads: {
      ...preferences.lastTeamThreads,
      [channelId]: threadId,
    },
  };
}

export function forgetTeamThread(
  preferences: PartnerNavigationPreferences,
  channelId: string,
  threadId: string,
): PartnerNavigationPreferences {
  if (preferences.lastTeamThreads[channelId] !== threadId) return preferences;
  const next = Object.fromEntries(
    Object.entries(preferences.lastTeamThreads).filter(
      ([storedChannelId]) => storedChannelId !== channelId,
    ),
  );
  return { ...preferences, lastTeamThreads: next };
}

export function writePartnerNavigationPreferences(
  preferences: PartnerNavigationPreferences,
) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(
      partnerNavigationStorageKey,
      JSON.stringify(preferences),
    );
  } catch {
    // 本地偏好不可用时不阻断伙伴导航。
  }
}

export function reconcilePartnerOrder(
  availablePartnerIds: readonly string[],
  preferredPartnerIds: readonly string[],
): string[] {
  const available = new Set(availablePartnerIds);
  const ordered = preferredPartnerIds.filter((id) => available.has(id));
  const known = new Set(ordered);
  for (const id of availablePartnerIds) {
    if (!known.has(id)) ordered.push(id);
  }
  return ordered;
}

export type NavigationDropPlacement = "before" | "after";

export function moveItem(
  items: readonly string[],
  sourceId: string,
  targetId: string,
  placement: NavigationDropPlacement,
): string[] {
  const sourceIndex = items.indexOf(sourceId);
  if (sourceIndex < 0 || !items.includes(targetId) || sourceId === targetId) {
    return [...items];
  }
  const next = [...items];
  next.splice(sourceIndex, 1);
  const targetIndex = next.indexOf(targetId);
  next.splice(targetIndex + Number(placement === "after"), 0, sourceId);
  return next;
}
