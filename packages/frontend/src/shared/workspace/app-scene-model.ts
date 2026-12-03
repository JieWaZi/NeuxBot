import type { SceneTab } from "@/shared/ui/scene-tab-strip";
import {
  chatPanelOwnerFromState,
  sameChatOwner,
  withChatPanelOwner,
  type ChatPanelOwner,
} from "./chat-panel-navigation";

export type ChatSceneOwner = { kind: "waker" | "team"; id: string };

export type AppSceneKind = "route" | "settings" | "workspace";

export type AppSceneBackground = "suspend" | "preserve";

export type AppSceneTab = SceneTab & {
  /** 隐藏时暂停 Effect 或保留原生工作区生命周期，由路由注册统一声明。 */
  background?: AppSceneBackground;
  chatOwner?: ChatSceneOwner;
  /** 从任务或搜索加入的页签可出现在原归属之外的面板。 */
  chatPanels?: readonly ChatPanelOwner[];
  customLabel?: string;
  href?: string;
  kind: AppSceneKind;
  lastUsed: number;
  mountKey?: string;
  /** 仅属于该Scene的Router展示状态，不持久化或复制业务资源。 */
  navigationState?: unknown;
  ownerTabId?: string;
  workspaceTabId?: string;
};

export type AppSceneSnapshot = {
  activeTabId?: string;
  tabs: AppSceneTab[];
};

export type AppSceneCommand =
  | {
      type: "open";
      tab: Omit<AppSceneTab, "lastUsed">;
      now?: number;
      replaceTemporary?: boolean;
    }
  | {
      type: "select";
      tabId: string;
      now?: number;
      chatPanelOwner?: ChatPanelOwner;
    }
  | {
      type: "close";
      tabId: string;
      fallbackTab?: Omit<AppSceneTab, "lastUsed">;
      fallbackTabIds?: readonly string[];
      chatPanelOwner?: ChatPanelOwner;
    }
  | { type: "rename-tab"; tabId: string; label: string }
  | {
      type: "close-others";
      tabId: string;
      candidateTabIds?: readonly string[];
      chatPanelOwner?: ChatPanelOwner;
    }
  | { type: "rename"; tabId: string; label: string }
  | {
      type: "sync-workspace";
      chatOwner?: ChatSceneOwner;
      activeWorkspaceTabId: string;
      now?: number;
      ownerHref?: string;
      ownerTabId: string;
      primaryWorkspaceTabId: string;
      tabs: Array<{
        closeable?: boolean;
        draggable?: boolean;
        id: string;
        label: string;
      }>;
    };

export function initialAppSceneSnapshot(
  tab: Omit<AppSceneTab, "lastUsed">,
  now = Date.now(),
): AppSceneSnapshot {
  return {
    activeTabId: tab.id,
    tabs: [openScene(tab, now)],
  };
}

function openScene(
  tab: Omit<AppSceneTab, "lastUsed">,
  now: number,
  existing?: AppSceneTab,
  previous?: AppSceneTab,
): AppSceneTab {
  const navigationState =
    previous && chatPanelOwnerFromState(tab.navigationState) === undefined
      ? withChatPanelOwner(
          tab.navigationState,
          chatPanelOwnerFromState(previous.navigationState),
        )
      : tab.navigationState;
  const panel = chatPanelOwnerFromState(navigationState);
  const panels = existing?.chatPanels ?? previous?.chatPanels;
  return {
    ...existing,
    ...tab,
    navigationState,
    chatPanels:
      panel !== undefined &&
      !panels?.some((entry) => sameChatOwner(entry, panel))
        ? [...(panels ?? []), panel]
        : panels,
    lastUsed: now,
    mountKey: previous
      ? (previous.mountKey ?? previous.id)
      : (existing?.mountKey ?? tab.mountKey ?? tab.id),
  };
}

function teamDraftChannelId(sceneId: string): string | undefined {
  if (!sceneId.startsWith("team-draft:")) return undefined;
  const rest = sceneId.slice("team-draft:".length);
  const separator = rest.indexOf(":");
  if (separator <= 0) return undefined;
  return rest.slice(0, separator);
}

function replacesTemporaryScene(
  active: AppSceneTab | undefined,
  next: Omit<AppSceneTab, "lastUsed">,
): active is AppSceneTab {
  if (active?.kind !== "route" || next.kind !== "route") return false;
  const replacingTemporaryChat =
    (active.id.startsWith("chat-entry:") ||
      active.id.startsWith("chat-draft:")) &&
    next.id.startsWith("chat:");
  if (replacingTemporaryChat) return true;
  if (
    active.id === "waker-create" &&
    (next.id.startsWith("chat:") || next.id.startsWith("waker:"))
  )
    return true;
  if (
    active.id.startsWith("workflow-draft:") &&
    next.id.startsWith("workflow:")
  )
    return true;
  const channelId = teamDraftChannelId(active.id);
  return Boolean(channelId && next.id.startsWith(`team:${channelId}:thread:`));
}

export function appSceneReducer(
  snapshot: AppSceneSnapshot,
  command: AppSceneCommand,
): AppSceneSnapshot {
  if (command.type === "open") {
    if (command.tab.id.startsWith("workflow:")) {
      const runPrefix = `/workflows/${command.tab.id.slice("workflow:".length)}/runs/`;
      const tabs = snapshot.tabs.filter(
        (tab) =>
          !(
            tab.id.startsWith("workflow-run:") &&
            tab.href?.startsWith(runPrefix)
          ),
      );
      if (tabs.length !== snapshot.tabs.length)
        return appSceneReducer({ ...snapshot, tabs }, command);
    }
    const now = command.now ?? Date.now();
    const activeTab = snapshot.tabs.find(
      (tab) => tab.id === snapshot.activeTabId,
    );
    const activeRoute =
      activeTab?.kind === "workspace"
        ? snapshot.tabs.find((tab) => tab.id === activeTab.ownerTabId)
        : activeTab;
    // 默认入口和创建表单完成导航后释放；目标主会话沿用自己的挂载与未发正文。
    if (
      command.replaceTemporary &&
      command.tab.id.startsWith("main:") &&
      (activeTab?.id.startsWith("chat-entry:") ||
        activeTab?.id === "waker-create")
    ) {
      return appSceneReducer(
        {
          ...snapshot,
          tabs: snapshot.tabs.filter(
            (tab) => tab.id !== activeTab.id && tab.ownerTabId !== activeTab.id,
          ),
        },
        { ...command, replaceTemporary: false },
      );
    }
    if (
      command.replaceTemporary &&
      replacesTemporaryScene(activeTab, command.tab)
    ) {
      const existing = snapshot.tabs.some((tab) => tab.id === command.tab.id);
      return {
        activeTabId: command.tab.id,
        tabs: existing
          ? snapshot.tabs
              .filter(
                (tab) =>
                  tab.id !== activeTab.id && tab.ownerTabId !== activeTab.id,
              )
              .map((tab) =>
                tab.id === command.tab.id
                  ? openScene(command.tab, now, tab, activeTab)
                  : tab,
              )
          : snapshot.tabs.flatMap((tab) => {
              if (tab.ownerTabId === activeTab.id) return [];
              return tab.id === activeTab.id
                ? [openScene(command.tab, now, undefined, activeTab)]
                : [tab];
            }),
      };
    }
    const existing = snapshot.tabs.some((tab) => tab.id === command.tab.id);
    return {
      activeTabId: command.tab.id,
      tabs: existing
        ? snapshot.tabs.map((tab) =>
            tab.id === command.tab.id
              ? openScene(
                  command.tab,
                  now,
                  tab,
                  activeRoute?.id === tab.id ? activeRoute : undefined,
                )
              : tab,
          )
        : [...snapshot.tabs, openScene(command.tab, now)],
    };
  }

  if (command.type === "select") {
    if (!snapshot.tabs.some((tab) => tab.id === command.tabId)) return snapshot;
    const now = command.now ?? Date.now();
    return {
      activeTabId: command.tabId,
      tabs: snapshot.tabs.map((tab) =>
        tab.id === command.tabId ? { ...tab, lastUsed: now } : tab,
      ),
    };
  }

  if (command.type === "rename-tab") {
    const label = command.label.trim();
    if (!label) return snapshot;
    return {
      ...snapshot,
      tabs: snapshot.tabs.map((tab) =>
        tab.id === command.tabId ? { ...tab, customLabel: label } : tab,
      ),
    };
  }

  if (command.type === "rename") {
    return {
      ...snapshot,
      tabs: snapshot.tabs.map((tab) =>
        tab.id === command.tabId ? { ...tab, label: command.label } : tab,
      ),
    };
  }

  if (command.type === "sync-workspace") {
    const now = command.now ?? Date.now();
    const incoming = command.tabs.filter(
      (tab) => tab.id !== command.primaryWorkspaceTabId,
    );
    const incomingIds = new Set(incoming.map((tab) => tab.id));
    const retained = snapshot.tabs.filter(
      (tab) =>
        tab.kind !== "workspace" ||
        tab.ownerTabId !== command.ownerTabId ||
        (tab.workspaceTabId ? incomingIds.has(tab.workspaceTabId) : false),
    );
    const nextTabs = retained.map((tab) =>
      tab.id === command.ownerTabId && command.chatOwner
        ? { ...tab, chatOwner: command.chatOwner }
        : tab,
    );
    for (const workspaceTab of incoming) {
      const id = workspaceSceneTabId(command.ownerTabId, workspaceTab.id);
      const index = nextTabs.findIndex((tab) => tab.id === id);
      const previous = index >= 0 ? nextTabs[index] : undefined;
      const next: AppSceneTab = {
        customLabel: previous?.customLabel,
        closeable: workspaceTab.closeable ?? true,
        draggable: workspaceTab.draggable,
        href: command.ownerHref,
        id,
        kind: "workspace",
        label: workspaceTab.label,
        lastUsed: previous?.lastUsed ?? now,
        mountKey: previous?.mountKey ?? id,
        ownerTabId: command.ownerTabId,
        workspaceTabId: workspaceTab.id,
      };
      if (index >= 0) nextTabs[index] = next;
      else nextTabs.push(next);
    }

    const activeBelongsToOwner =
      snapshot.activeTabId === command.ownerTabId ||
      snapshot.tabs.some(
        (tab) =>
          tab.id === snapshot.activeTabId &&
          tab.kind === "workspace" &&
          tab.ownerTabId === command.ownerTabId,
      );
    const desiredActiveTabId =
      command.activeWorkspaceTabId === command.primaryWorkspaceTabId
        ? command.ownerTabId
        : workspaceSceneTabId(command.ownerTabId, command.activeWorkspaceTabId);
    const activeTabId =
      activeBelongsToOwner &&
      nextTabs.some((tab) => tab.id === desiredActiveTabId)
        ? desiredActiveTabId
        : snapshot.activeTabId;
    const activationChanged = activeTabId !== snapshot.activeTabId;
    const tabs = nextTabs.map((tab) =>
      activationChanged && tab.id === activeTabId
        ? { ...tab, lastUsed: now }
        : tab,
    );
    const unchanged =
      activeTabId === snapshot.activeTabId &&
      tabs.length === snapshot.tabs.length &&
      tabs.every((tab, index) => {
        const previous = snapshot.tabs[index];
        return (
          previous &&
          previous.id === tab.id &&
          previous.chatOwner?.id === tab.chatOwner?.id &&
          previous.chatOwner?.kind === tab.chatOwner?.kind &&
          previous.label === tab.label &&
          previous.href === tab.href &&
          previous.closeable === tab.closeable &&
          previous.draggable === tab.draggable &&
          previous.lastUsed === tab.lastUsed
        );
      });
    return unchanged ? snapshot : { activeTabId, tabs };
  }

  if (command.type === "close-others") {
    const kept = snapshot.tabs.find((tab) => tab.id === command.tabId);
    if (!kept) return snapshot;
    // 工作台子页签依赖所属会话，保留子页签时不能卸载其宿主。
    const protectedIds = new Set([kept?.id, kept?.ownerTabId]);
    const candidates = command.candidateTabIds
      ? new Set(command.candidateTabIds)
      : undefined;
    const closingTabs = snapshot.tabs.filter(
      (tab) =>
        tab.closeable &&
        !protectedIds.has(tab.id) &&
        (!candidates || candidates.has(tab.id)),
    );
    let next = closingTabs.reduce(
      (current, tab) =>
        appSceneReducer(current, { type: "close", tabId: tab.id }),
      snapshot,
    );
    const activeTabId =
      kept?.id ??
      (next.tabs.some((tab) => tab.id === next.activeTabId)
        ? next.activeTabId
        : [...next.tabs].sort(
            (left, right) => right.lastUsed - left.lastUsed,
          )[0]?.id);
    next = { ...next, activeTabId };
    return next;
  }

  const closing = snapshot.tabs.find((tab) => tab.id === command.tabId);
  if (!closing?.closeable) return snapshot;
  const tabs = snapshot.tabs.filter(
    (tab) =>
      tab.id !== command.tabId &&
      !(tab.kind === "workspace" && tab.ownerTabId === command.tabId),
  );
  if (
    !snapshot.activeTabId ||
    tabs.some((tab) => tab.id === snapshot.activeTabId)
  )
    return { ...snapshot, tabs };
  if (command.fallbackTab)
    return appSceneReducer(
      { tabs },
      { type: "open", tab: command.fallbackTab },
    );
  const fallback = [...tabs].sort(
    (left, right) => right.lastUsed - left.lastUsed,
  );
  const preferred = fallback.find((tab) =>
    command.fallbackTabIds?.includes(tab.id),
  );
  return { activeTabId: (preferred ?? fallback[0])?.id, tabs };
}

export function workspaceSceneTabId(
  ownerTabId: string,
  workspaceTabId: string,
) {
  return `workspace:${ownerTabId}:${workspaceTabId}`;
}
