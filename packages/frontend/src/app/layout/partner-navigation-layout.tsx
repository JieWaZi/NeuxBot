import "./partner-navigation-pages.css";

import {
  Bot,
  FolderPlus,
  ListTodo,
  LoaderCircle,
  MessageSquareText,
  PanelLeft,
  Plus,
  Search,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate } from "react-router-dom";

import {
  PartnerPicker,
  WakerShowcaseDialog,
  type Waker,
} from "@/modules/waker";
import { ProjectCatalogPane } from "@/modules/project";
import { WorkspaceProjectWorkbench } from "@/modules/chat";
import { useSettingsNavigationGuard } from "@/modules/settings";
import {
  workAttentionHref,
  type WorkAttentionTarget,
} from "@/modules/work-board";
import { prepareShowcaseTextures } from "@/shared/companion/prepared-appearance";
import { HoverListFill } from "@/shared/ui/hover-list-fill";
import { trackHorizontalDrag } from "@/shared/lib/horizontal-drag";
import type { GithubComJieWaZiNeuxBotServerApisChannelsChannelDetail as ChannelDetail } from "@/shared/api/generated/types.gen";
import { cn } from "@/shared/lib/cn";
import type { ExecutorAttention } from "@/modules/workspaceattention";
import { platform } from "@/shared/platform/provider";
import { AppModuleRail } from "./app-module-rail";
import { resolveAppNavigation, type AppModuleId } from "./app-navigation-model";
import { NativeTaskChoice } from "./native-task-choice";
import { SidebarTaskList } from "./sidebar-task-list";
import { sidebarProjectGroupKey } from "./sidebar-task-group";
import { useSidebarWorkMotion } from "./sidebar-work-motion";
import { useSidebarWidthMotion } from "./use-sidebar-width-motion";
import { SidebarWorkScope, SidebarWorkTree } from "./sidebar-work-tree";
import {
  EntityNavigation,
  EntityRowSkeleton,
  type NavigationEntity,
  type RenderEntityRow,
} from "./entity-navigation";
import { SidebarConversationSearch } from "./sidebar-conversation-search";
import {
  SidebarConversationAction,
  SidebarConversationHeader,
  SidebarConversationToolbar,
} from "./sidebar-conversation-toolbar";
import { useOptionalAppSceneWorkspace } from "@/shared/workspace/app-scene-workspace";
import type { ChatSceneOwner } from "@/shared/workspace/app-scene-model";
import {
  withChatPanelOwner,
  type ChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import { chatDraftHref } from "@/shared/lib/chat-navigation";
import { Button } from "@/shared/ui/button";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { CornerLauncherButton } from "@/shared/ui/corner-launcher-button";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import {
  clampContextSidebarWidth,
  defaultContextSidebarWidth,
  pinnedAppModules,
  contextSidebarWidthRange,
  moveItem,
  reconcilePartnerOrder,
  type NavigationDropPlacement,
  type PartnerNavigationPreferences,
} from "./partner-navigation-preferences";
import { WakerNavigationMenu } from "./waker-navigation-menu";
import { ChatPanelContext } from "./use-chat-panel-navigation";
import { useWakerNavigationGroups } from "./use-waker-navigation-groups";
import { mainConversationOwner } from "../scenes/main-conversation-route";
import { TeamNavigationMenu } from "./team-navigation-menu";
import { VerticalResizeHandle } from "@/shared/ui/vertical-resize-handle";
import {
  SceneChromeHost,
  SceneChromePortalProvider,
} from "@/shared/ui/scene-chrome-portal";
import {
  FloatingChatLauncherProvider,
  useFloatingChatLauncher,
} from "@/shared/workspace/floating-chat-launcher";

const PartnerContextSidebar = lazy(() =>
  import("./partner-context-sidebar").then((module) => ({
    default: module.PartnerContextSidebar,
  })),
);
type PartnerNavigationLayoutProps = {
  activeChatId?: string;
  chatPanelOwner?: ChatPanelOwner;
  channels: ChannelDetail[];
  children: ReactNode;
  contextSidebar?: ReactNode;
  notificationBell?: ReactNode;
  renderTitlebar?: (navigationToggle: ReactNode) => ReactNode;
  sidebarToolbar?: ReactNode;
  contextSidebarHidden?: boolean;
  entityStatus?: Record<
    NavigationEntity["kind"],
    "error" | "loading" | "ready"
  >;
  entityCounts?: Partial<Record<NavigationEntity["kind"], number>>;
  executorAttention?: ReadonlyMap<string, ExecutorAttention>;
  onManageEntities: (mode: NavigationEntity["kind"]) => void;
  onOpenPartnerDetail: (partnerId: string) => void;
  onNavigateModule: (moduleId: AppModuleId) => void;
  moduleSidebar?: ReactNode;
  onPreferencesChange: Dispatch<SetStateAction<PartnerNavigationPreferences>>;
  onSelectPartner: (partnerId: string) => void;
  onSelectTeam: (channelId: string) => void;
  preferences: PartnerNavigationPreferences;
  sceneContentFlush?: boolean;
  selectedPartnerId?: string;
  mainConversationActive?: boolean;
  selectedRailKey: string;
  settingsSidebar?: ReactNode;
  settingsOpen: boolean;
  taskOwnerPagination?: {
    hasMore: boolean;
    pending: boolean;
    error?: unknown;
    onLoadMore: () => void;
  };
  teamContext?: {
    channelId: string;
    threadId?: string;
  };
  wakers: Waker[];
};

function captureShowcase(waker: Waker, origin: HTMLElement) {
  const rect = origin.getBoundingClientRect();
  return {
    origin,
    rect: {
      height: rect.height,
      left: rect.left,
      top: rect.top,
      width: rect.width,
    },
    waker,
  };
}

export function PartnerNavigationLayout(props: PartnerNavigationLayoutProps) {
  const kind = props.chatPanelOwner?.kind;
  const id = props.chatPanelOwner?.id;
  const emptyOwner = props.chatPanelOwner === null ? null : undefined;
  const chatPanelOwner = useMemo(
    () => (kind && id !== undefined ? { kind, id } : emptyOwner),
    [emptyOwner, id, kind],
  );
  return (
    <ChatPanelContext.Provider value={chatPanelOwner}>
      <FloatingChatLauncherProvider>
        <PartnerNavigationLayoutContent
          {...props}
          chatPanelOwner={chatPanelOwner}
        />
      </FloatingChatLauncherProvider>
    </ChatPanelContext.Provider>
  );
}

function PartnerNavigationLayoutContent({
  activeChatId,
  chatPanelOwner,
  channels,
  children,
  contextSidebar,
  notificationBell,
  renderTitlebar,
  sidebarToolbar,
  taskOwnerPagination,
  contextSidebarHidden = false,
  entityStatus,
  entityCounts,
  executorAttention,
  onManageEntities,
  onOpenPartnerDetail,
  onNavigateModule,
  moduleSidebar,
  onPreferencesChange,
  onSelectPartner,
  onSelectTeam,
  preferences,
  sceneContentFlush = false,
  selectedPartnerId,
  mainConversationActive,
  selectedRailKey,
  settingsSidebar,
  settingsOpen,
  wakers,
}: PartnerNavigationLayoutProps) {
  const navigate = useNavigate();
  const guardSettingsNavigation = useSettingsNavigationGuard();
  const { t } = useTranslation("common");
  const sidebarBodyId = useId();
  const appScenes = useOptionalAppSceneWorkspace();
  const openNewChat = appScenes?.openNewChat;
  const openNewOwnerChat = useCallback(
    (owner: ChatSceneOwner, panel?: ChatPanelOwner, projectId?: string) => {
      if (!projectId && owner.kind === "waker" && openNewChat?.(owner, panel))
        return;
      navigate(
        owner.kind === "waker"
          ? chatDraftHref(owner.id, undefined, projectId)
          : chatDraftHref(undefined, owner.id, projectId),
        { flushSync: true, state: withChatPanelOwner(undefined, panel) },
      );
    },
    [openNewChat, navigate],
  );
  const location = useLocation();
  const currentRouteKey = useRef(location.key);
  useLayoutEffect(() => {
    currentRouteKey.current = location.key;
  }, [location.key]);
  const [projectRoute, setProjectRoute] = useState<string>();
  const projectOrigin = useRef<HTMLElement | undefined>(undefined);
  const [projectFocus, setProjectFocus] = useState<{ key: string }>();
  const openProjectCatalog = useCallback((origin?: HTMLElement) => {
    projectOrigin.current = origin;
    setProjectRoute(currentRouteKey.current);
  }, []);
  const closeProjectCatalog = useCallback((restoreFocus = true) => {
    setProjectRoute(undefined);
    const origin = projectOrigin.current;
    projectOrigin.current = undefined;
    if (restoreFocus) origin?.focus();
  }, []);
  const addSidebarProject = useCallback(
    (projectId: string, name: string) => {
      const key = sidebarProjectGroupKey(name);
      onPreferencesChange((current) => ({
        ...current,
        sidebarProjectIds: [
          ...new Set([...(current.sidebarProjectIds ?? []), projectId]),
        ],
        collapsedGroups: {
          ...current.collapsedGroups,
          tasks: (current.collapsedGroups.tasks ?? []).filter(
            (group) => group !== key,
          ),
        },
      }));
      closeProjectCatalog(false);
      setProjectFocus({ key });
    },
    [closeProjectCatalog, onPreferencesChange],
  );
  const projectRequested = projectRoute === location.key;
  const projectWorkbench = useMemo(
    () => ({
      requested: projectRequested,
      open: openProjectCatalog,
      close: closeProjectCatalog,
      title: t("partnerNavigation.newSidebarProject"),
      icon: FolderPlus,
      pane: (close: () => void) => (
        <ProjectCatalogPane
          onBack={close}
          onAdd={addSidebarProject}
          addedProjectIds={preferences.sidebarProjectIds ?? []}
        />
      ),
    }),
    [
      projectRequested,
      openProjectCatalog,
      closeProjectCatalog,
      addSidebarProject,
      preferences.sidebarProjectIds,
      t,
    ],
  );
  const workflowChatOpen = /^\/workflows\/[^/]+(?:\/runs\/[^/]+)?$/.test(
    location.pathname,
  );
  const navigation = resolveAppNavigation(location);
  const navigationGroups = useWakerNavigationGroups(
    preferences,
    onPreferencesChange,
  );
  const availableTeamKeys = useMemo(
    () =>
      channels.flatMap((detail) =>
        detail.channel?.id ? [`team:${detail.channel.id}`] : [],
      ),
    [channels],
  );
  const availableWakerKeys = useMemo(
    () => wakers.flatMap((waker) => (waker.id ? [`waker:${waker.id}`] : [])),
    [wakers],
  );
  useEffect(() => {
    if (availableTeamKeys.length === 0) return;
    onPreferencesChange((current) => {
      const nextOrder = [
        ...current.railOrder.filter((key) => key.startsWith("waker:")),
        ...reconcilePartnerOrder(availableTeamKeys, current.railOrder),
      ];
      if (
        nextOrder.length === current.railOrder.length &&
        nextOrder.every((id, index) => id === current.railOrder[index])
      ) {
        return current;
      }
      return { ...current, railOrder: nextOrder };
    });
  }, [availableTeamKeys, onPreferencesChange]);
  const navigationEntityByKey = useMemo(() => {
    const entries = new Map<string, NavigationEntity>();
    for (const waker of wakers) {
      if (!waker.id) continue;
      entries.set(`waker:${waker.id}`, {
        id: waker.id,
        key: `waker:${waker.id}`,
        kind: "waker",
        waker,
        attention: executorAttention?.get(waker.id),
      });
    }
    for (const team of channels) {
      const channelId = team.channel?.id;
      if (!channelId) continue;
      entries.set(`team:${channelId}`, {
        id: channelId,
        key: `team:${channelId}`,
        kind: "team",
        team,
        attention: executorAttention?.get(channelId),
      });
    }
    return entries;
  }, [wakers, channels, executorAttention]);
  const railItems = useMemo(
    () => ({
      waker: reconcilePartnerOrder(
        availableWakerKeys,
        navigationGroups.wakerOrder.map((id) => `waker:${id}`),
      ),
      team: reconcilePartnerOrder(availableTeamKeys, preferences.railOrder),
    }),
    [
      availableWakerKeys,
      availableTeamKeys,
      navigationGroups.wakerOrder,
      preferences.railOrder,
    ],
  );
  const orderedItems = useMemo(() => {
    const resolve = (keys: string[]) =>
      keys.flatMap((key) => {
        const item = navigationEntityByKey.get(key);
        return item ? [item] : [];
      });
    return { waker: resolve(railItems.waker), team: resolve(railItems.team) };
  }, [navigationEntityByKey, railItems]);
  const selectedRailItem = navigationEntityByKey.get(selectedRailKey);
  const resizeCleanup = useRef<() => void>(() => undefined);
  const [sidebarResizing, setSidebarResizing] = useState(false);
  const [contextSidebarWidth, setContextSidebarWidth] = useState(() =>
    clampContextSidebarWidth(preferences.contextSidebarWidth),
  );
  const [showcase, setShowcase] = useState<{
    origin: HTMLElement;
    rect: { height: number; left: number; top: number; width: number };
    waker: Waker;
  } | null>(null);
  const showcaseTextureCleanup = useRef<(() => void) | undefined>(undefined);
  const releaseShowcaseTextures = useCallback(() => {
    showcaseTextureCleanup.current?.();
    showcaseTextureCleanup.current = undefined;
  }, []);
  useEffect(() => releaseShowcaseTextures, [releaseShowcaseTextures]);
  useEffect(() => () => resizeCleanup.current(), []);
  const updateOrder = (
    sourceId: string,
    targetId: string,
    placement: NavigationDropPlacement,
  ) => {
    const source = navigationEntityByKey.get(sourceId);
    const target = navigationEntityByKey.get(targetId);
    if (source?.kind === "waker" && target?.kind === "waker") {
      void navigationGroups.place(source.id, target.id, placement);
      return;
    }
    onPreferencesChange((current) => ({
      ...current,
      railOrder: [
        ...current.railOrder.filter((key) => key.startsWith("waker:")),
        ...moveItem(
          reconcilePartnerOrder(availableTeamKeys, current.railOrder),
          sourceId,
          targetId,
          placement,
        ),
      ],
    }));
  };
  const settingsLayout = settingsOpen ? settingsSidebar : undefined;
  const partnerContext = !settingsOpen && navigation.sidebarKind === "partners";
  const chatHistoryItem =
    partnerContext && !workflowChatOpen ? selectedRailItem : undefined;
  const sidebar = settingsLayout ?? moduleSidebar;
  const pageSidebar = Boolean(sidebar);
  const hasSidebar = pageSidebar || partnerContext;
  const sidebarCollapsed = hasSidebar && preferences.globalSidebarCollapsed;
  const sidebarExpanded = hasSidebar && !sidebarCollapsed;
  const {
    frame: sidebarFrame,
    prepareToggle: prepareSidebarToggle,
    animating: sidebarAnimating,
    layoutWidth: sidebarLayoutWidth,
  } = useSidebarWidthMotion({
    expanded: sidebarExpanded,
    canAnimate: hasSidebar && !sidebarResizing,
    width: contextSidebarWidth + 1,
    route: location.key,
  });
  const sidebarToggleLabel = t(
    sidebarCollapsed
      ? "appNavigation.expandSidebar"
      : "appNavigation.collapseSidebar",
  );
  const toggleSidebar = () => {
    prepareSidebarToggle();
    resizeCleanup.current();
    setSidebarResizing(false);
    onPreferencesChange((current) => ({
      ...current,
      globalSidebarCollapsed: !current.globalSidebarCollapsed,
    }));
  };
  const resizeSidebar = (value: number, commit: boolean) => {
    const width = clampContextSidebarWidth(value);
    setContextSidebarWidth(width);
    if (commit)
      onPreferencesChange((current) =>
        current.contextSidebarWidth === width
          ? current
          : { ...current, contextSidebarWidth: width },
      );
  };
  const beginContextResize = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    resizeCleanup.current();
    setSidebarResizing(true);
    const startX = event.clientX;
    const startWidth = contextSidebarWidth;
    const zoom = event.currentTarget.currentCSSZoom || 1;
    resizeCleanup.current = trackHorizontalDrag({
      initialX: startX,
      initialValue: startWidth,
      valueAt: (x) =>
        clampContextSidebarWidth(startWidth + (x - startX) / zoom),
      onChange: setContextSidebarWidth,
      onCommit: (width) => resizeSidebar(width, true),
      onFinish: () => {
        resizeCleanup.current = () => undefined;
        setSidebarResizing(false);
      },
    });
  };
  const bodyContextSidebarHidden = contextSidebarHidden || !partnerContext;
  const showContextSidebar =
    !bodyContextSidebarHidden && Boolean(contextSidebar);
  const showPartnerSettingsNavigation =
    !bodyContextSidebarHidden &&
    !contextSidebar &&
    Boolean(selectedPartnerId) &&
    /^\/wakers\/[^/]+(?:\/|$)/.test(location.pathname);
  const [sidebarSearchOpen, setSidebarSearchOpen] = useState(false);
  const sidebarSearchOrigin = useRef<{
    element: HTMLElement;
    fromPointer: boolean;
  } | null>(null);
  const sidebarView = preferences.conversationSidebarView ?? "partners";
  const conversationFilter = preferences.conversationFilter ?? "all";
  const allConversationItems = useMemo(
    () => [...navigationEntityByKey.values()],
    [navigationEntityByKey],
  );
  const startProjectTask = useCallback(
    (owner: NavigationEntity, projectId: string) =>
      openNewOwnerChat(owner, chatPanelOwner, projectId),
    [openNewOwnerChat, chatPanelOwner],
  );
  const startPartnerTask = useCallback(
    (wakerId: string) =>
      openNewOwnerChat({ kind: "waker", id: wakerId }, chatPanelOwner),
    [openNewOwnerChat, chatPanelOwner],
  );
  const sidebarEntityName = useCallback(
    (key: string) => {
      const item = navigationEntityByKey.get(key);
      return item?.kind === "waker"
        ? item.waker.name
        : item?.team.channel?.name;
    },
    [navigationEntityByKey],
  );
  const openSidebarSearch = useCallback(
    (event?: ReactMouseEvent<HTMLButtonElement>) => {
      const element = event?.currentTarget ?? document.activeElement;
      sidebarSearchOrigin.current =
        element instanceof HTMLElement
          ? { element, fromPointer: Boolean(event?.detail) }
          : null;
      setSidebarSearchOpen(true);
    },
    [setSidebarSearchOpen],
  );
  const showConversationSidebar =
    partnerContext && !pageSidebar && !showPartnerSettingsNavigation;
  // 外层按钮、裁切和 inert 由即时展开状态控制，逐主体恢复查询在随后提交。
  const showWorkRows = useDeferredValue(
    sidebarExpanded && sidebarView === "partners",
  );
  const workVisible = showConversationSidebar && showWorkRows;
  const { viewport: workViewport, capture: captureWorkLayout } =
    useSidebarWorkMotion(workVisible);
  const workScope = useMemo(
    () => ({ active: workVisible, captureLayout: captureWorkLayout }),
    [captureWorkLayout, workVisible],
  );
  const deleteNavigationOwner = (item: NavigationEntity) => {
    if (item.kind === "team") {
      onPreferencesChange((current) =>
        current.currentRailKey === item.key
          ? { ...current, currentRailKey: "" }
          : current,
      );
      if (
        location.pathname === `/teams/${item.id}` ||
        location.pathname.startsWith(`/teams/${item.id}/`)
      )
        navigate("/chat", { replace: true });
      return;
    }
    void navigationGroups.refresh();
    const owner = mainConversationOwner(location.pathname);
    if (
      owner
        ? owner.kind === "waker" && owner.id === item.id
        : selectedRailKey === item.key &&
          (location.pathname === "/chat" || activeChatId)
    )
      navigate("/wakers", { replace: true });
  };
  const rowActions = {
    onManageEntities,
    onSelectPartner,
    onSelectTeam,
    updateOrder,
    deleteNavigationOwner,
    openNewOwnerChat,
    move: navigationGroups.move,
  };
  const navigationActions = useRef(rowActions);
  useLayoutEffect(() => {
    // 动作读取最近一次提交的路由和偏好，身份行不跟随 Shell 回调的创建频率重新渲染。
    navigationActions.current = rowActions;
  });
  const manageEntities = useCallback(
    (kind: NavigationEntity["kind"]) =>
      navigationActions.current.onManageEntities(kind),
    [],
  );
  const selectPartner = useCallback(
    (id: string) => navigationActions.current.onSelectPartner(id),
    [],
  );
  const selectTeam = useCallback(
    (id: string) => navigationActions.current.onSelectTeam(id),
    [],
  );
  const openSidebarRequest = useCallback(
    (request: WorkAttentionTarget, partnerId: string) =>
      guardSettingsNavigation(() => {
        navigate(workAttentionHref(request), {
          flushSync: true,
          state: withChatPanelOwner(undefined, {
            kind: "waker",
            id: partnerId,
          }),
        });
      }),
    [guardSettingsNavigation, navigate],
  );
  const reorderEntities = useCallback(
    (sourceId: string, targetId: string, placement: NavigationDropPlacement) =>
      navigationActions.current.updateOrder(sourceId, targetId, placement),
    [],
  );
  const showcaseWaker = useCallback(
    (waker: Waker, origin: HTMLElement) => {
      const nextTextureCleanup = prepareShowcaseTextures(
        waker.avatar,
        waker.name?.trim() || t("partnerNavigation.partner"),
      );
      releaseShowcaseTextures();
      showcaseTextureCleanup.current = nextTextureCleanup;
      setShowcase(captureShowcase(waker, origin));
    },
    [releaseShowcaseTextures, t],
  );
  const { canMove, groups, migrationResolved } = navigationGroups;
  const renderSidebarRow = useCallback(
    (item: NavigationEntity, row: RenderEntityRow) => (
      <SidebarWorkTree
        key={item.key}
        kind={item.kind}
        id={item.id}
        chats={item.kind === "waker" ? item.attention?.chats : undefined}
        sourceName={sidebarEntityName}
        active={
          conversationFilter === "all" || conversationFilter === item.kind
        }
        renderOwner={(disclosure) =>
          item.kind === "team" ? (
            <TeamNavigationMenu
              key={item.key}
              detail={item.team}
              onNewChat={() =>
                navigationActions.current.openNewOwnerChat({
                  kind: item.kind,
                  id: item.id,
                })
              }
              onDeleted={() =>
                navigationActions.current.deleteNavigationOwner(item)
              }
            >
              {row(disclosure)}
            </TeamNavigationMenu>
          ) : (
            <WakerNavigationMenu
              key={item.key}
              waker={item.waker}
              wakerId={item.id}
              groups={groups}
              canMove={canMove}
              canDuplicate={migrationResolved}
              onNewChat={() =>
                navigationActions.current.openNewOwnerChat({
                  kind: item.kind,
                  id: item.id,
                })
              }
              onMove={(name) => navigationActions.current.move(item.id, name)}
              onDeleted={() =>
                navigationActions.current.deleteNavigationOwner(item)
              }
            >
              {row(disclosure)}
            </WakerNavigationMenu>
          )
        }
      />
    ),
    [canMove, conversationFilter, groups, migrationResolved, sidebarEntityName],
  );
  const restoreSearchFocus = (restore: boolean) => {
    const origin = sidebarSearchOrigin.current;
    sidebarSearchOrigin.current = null;
    if (!restore || !origin?.element.isConnected) return;
    // Esc 会让浏览器切到键盘模式，回焦时沿用搜索入口的打开方式。
    if (origin.fromPointer) origin.element.dataset.sidebarSearchRestored = "";
    origin.element.focus({ preventScroll: true });
  };
  useEffect(() => {
    const focusSearch = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "k" ||
        (!sidebarSearchOpen &&
          document.querySelector(
            '[role="dialog"][data-state="open"],[role="alertdialog"]',
          ))
      )
        return;
      event.preventDefault();
      if (sidebarSearchOpen) setSidebarSearchOpen(false);
      else openSidebarSearch();
    };
    window.addEventListener("keydown", focusSearch);
    return () => window.removeEventListener("keydown", focusSearch);
  }, [openSidebarSearch, sidebarSearchOpen]);
  const navigationInset = platform().chrome?.navigationInset ?? 8;
  const nativeDarwin =
    platform().kind === "desktop" &&
    platform().chrome?.nativeWindowControls === "darwin";

  return (
    <SceneChromePortalProvider>
      {/* 工作台框架只负责布局，Scene 保活由原所有者负责。 */}
      <div
        className="app-window-shell bg-surface-chrome grid h-full min-h-0 min-w-0 grid-cols-[var(--shell-rail-width)_minmax(0,1fr)] overflow-hidden"
        data-workflow-canvas-shell={
          (workflowChatOpen && !settingsOpen) || undefined
        }
      >
        <AppModuleRail
          activeModule={settingsOpen ? "settings" : navigation.moduleId}
          onNavigate={onNavigateModule}
          pinnedModules={pinnedAppModules(preferences.railPins)}
          onPinChange={(id, pinned) =>
            onPreferencesChange((current) => ({
              ...current,
              railPins: { ...current.railPins, [id]: pinned },
            }))
          }
        />
        <div
          ref={sidebarFrame}
          data-app-workspace-frame
          data-sidebar-animating={sidebarAnimating || undefined}
          data-page-sidebar={pageSidebar || undefined}
          className={cn(
            "app-workspace-frame relative isolate grid min-h-0 min-w-0 grid-cols-[var(--shell-sidebar-layout-width)_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] overflow-hidden",
            sidebarResizing && "transition-none",
          )}
          style={
            {
              "--shell-context-width": `${contextSidebarWidth}px`,
              "--shell-sidebar-body-width": sidebarExpanded
                ? `${contextSidebarWidth + 1}px`
                : "0px",
              "--shell-sidebar-layout-width": `${sidebarLayoutWidth}px`,
              "--shell-sidebar-toolbar-min-width": hasSidebar
                ? "var(--shell-sidebar-compact-width)"
                : "var(--shell-context-width)",
              "--shell-navigation-leading-inset": `${navigationInset}px`,
              // 原生窗口按钮不随页面缩放。扣除模块栏后，给顶栏首个按钮留足空间。
              "--shell-sidebar-header-inset": nativeDarwin
                ? "max(24px, var(--shell-navigation-leading-inset) / var(--interface-scale, 1) - var(--shell-rail-width))"
                : "12px",
              "--shell-sidebar-header-height": "38px",
            } as CSSProperties
          }
        >
          <div aria-hidden="true" className="app-workspace-surface" />
          <div
            className="app-context-sidebar col-start-1 row-start-1 grid min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[var(--shell-sidebar-header-height)_minmax(0,1fr)]"
            data-app-context-sidebar
          >
            <div
              className="app-sidebar-topbar flex min-w-0 items-center justify-between"
              data-app-sidebar-toolbar
              data-desktop-drag-region
            >
              <div
                className="flex shrink-0 items-center"
                data-desktop-no-drag-region
              >
                {hasSidebar ? (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        aria-controls={sidebarBodyId}
                        aria-expanded={sidebarExpanded}
                        aria-label={sidebarToggleLabel}
                        className="shrink-0"
                        data-desktop-no-drag-region
                        onClick={toggleSidebar}
                        size="icon"
                        type="button"
                        variant="ghost"
                      >
                        <PanelLeft aria-hidden="true" strokeWidth={1.5} />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>{sidebarToggleLabel}</TooltipContent>
                  </Tooltip>
                ) : null}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      aria-label={t("partnerNavigation.sidebarSearch")}
                      aria-keyshortcuts="Meta+K Control+K"
                      aria-haspopup="dialog"
                      aria-expanded={sidebarSearchOpen}
                      size="icon"
                      variant="ghost"
                      type="button"
                      onFocus={(event) => {
                        if (
                          event.currentTarget.hasAttribute(
                            "data-sidebar-search-restored",
                          )
                        )
                          event.preventDefault();
                      }}
                      onBlur={(event) => {
                        delete event.currentTarget.dataset
                          .sidebarSearchRestored;
                      }}
                      onKeyDown={(event) => {
                        delete event.currentTarget.dataset
                          .sidebarSearchRestored;
                      }}
                      onClick={openSidebarSearch}
                    >
                      <Search aria-hidden strokeWidth={1.5} />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent>
                    {t("partnerNavigation.sidebarSearch")}{" "}
                    {/Mac|iPhone|iPad/.test(navigator.platform)
                      ? "⌘K"
                      : "Ctrl K"}
                  </TooltipContent>
                </Tooltip>
                {notificationBell}
              </div>
              <div
                data-sidebar-history-slot
                className="flex shrink-0 items-center"
                data-desktop-no-drag-region
              >
                {sidebarToolbar}
              </div>
            </div>
            <div
              className="app-sidebar-body min-h-0 min-w-0 overflow-hidden"
              aria-hidden={!sidebarExpanded || undefined}
              hidden={!hasSidebar}
              id={sidebarBodyId}
              inert={!sidebarExpanded}
            >
              <div
                hidden={
                  !partnerContext ||
                  pageSidebar ||
                  showPartnerSettingsNavigation
                }
                aria-hidden={
                  !partnerContext ||
                  pageSidebar ||
                  showPartnerSettingsNavigation ||
                  undefined
                }
                inert={
                  !partnerContext ||
                  pageSidebar ||
                  showPartnerSettingsNavigation
                }
                data-sidebar-entity-body
                className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
              >
                <div className="min-h-0 flex-1 overflow-clip">
                  <div data-sidebar-page-track={sidebarView}>
                    <div
                      className="flex min-h-0 flex-col overflow-hidden"
                      data-sidebar-page="partners"
                      aria-hidden={sidebarView !== "partners" || undefined}
                      inert={sidebarView !== "partners"}
                    >
                      <SidebarConversationToolbar
                        counts={entityCounts}
                        filter={conversationFilter}
                        onFilterChange={(filter) =>
                          onPreferencesChange((current) => ({
                            ...current,
                            conversationFilter:
                              filter === "all" ? undefined : filter,
                          }))
                        }
                        onManageEntities={onManageEntities}
                      />
                      <SidebarWorkScope value={workScope}>
                        <div
                          ref={workViewport}
                          className="hover-list scrollbar-hidden min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-3 pb-2"
                        >
                          <HoverListFill />
                          {conversationFilter === "all" &&
                            !allConversationItems.length &&
                            (entityStatus?.waker ?? "ready") === "ready" &&
                            (entityStatus?.team ?? "ready") === "ready" && (
                              <p className="text-content-muted type-ui px-2 py-4 text-center">
                                {t("partnerNavigation.noChats")}
                              </p>
                            )}
                          {(["waker", "team"] as const).map((mode) => {
                            const status = entityStatus?.[mode] ?? "ready";
                            const modeVisible =
                              conversationFilter === mode ||
                              (conversationFilter === "all" &&
                                (railItems[mode].length > 0 ||
                                  status !== "ready"));
                            return (
                              <div key={mode} hidden={!modeVisible}>
                                <EntityNavigation
                                  canReorder={
                                    modeVisible &&
                                    (mode !== "waker" ||
                                      navigationGroups.canMove)
                                  }
                                  collapsed={false}
                                  embedded
                                  entityStatus={status}
                                  mode={mode}
                                  onManageEntities={manageEntities}
                                  onOpenRequest={openSidebarRequest}
                                  onReorder={reorderEntities}
                                  onRetryGroupImport={
                                    navigationGroups.retryImport
                                  }
                                  onSelectPartner={selectPartner}
                                  onSelectTeam={selectTeam}
                                  onShowcaseWaker={showcaseWaker}
                                  mainConversationActive={
                                    mainConversationActive
                                  }
                                  selectedKey={selectedRailKey}
                                  items={orderedItems[mode]}
                                  wakerGroups={navigationGroups.groups}
                                  renderTeamRow={renderSidebarRow}
                                  renderWakerRow={renderSidebarRow}
                                />
                              </div>
                            );
                          })}
                          {taskOwnerPagination &&
                            sidebarView === "partners" &&
                            sidebarExpanded &&
                            showConversationSidebar && (
                              <ResourceInfiniteScroll
                                {...taskOwnerPagination}
                                pendingContent={<EntityRowSkeleton />}
                              />
                            )}
                        </div>
                      </SidebarWorkScope>
                    </div>
                    <div
                      data-sidebar-page="conversations"
                      aria-hidden={sidebarView !== "conversations" || undefined}
                      inert={sidebarView !== "conversations"}
                      role="region"
                      aria-label={t("partnerNavigation.sidebarConversations")}
                      className="min-h-0 overflow-hidden"
                    >
                      {sidebarView === "conversations" && (
                        <ChatHistoryPanel
                          activeChatId={activeChatId}
                          owners={allConversationItems}
                          ownerPagination={taskOwnerPagination}
                          onPreferencesChange={onPreferencesChange}
                          preferences={preferences}
                          onOpenProjects={openProjectCatalog}
                          projectFocus={projectFocus}
                          onStartProjectTask={startProjectTask}
                          onNewTask={startPartnerTask}
                        />
                      )}
                    </div>
                  </div>
                </div>
                <div className="flex shrink-0 justify-center px-3 pt-1 pb-2">
                  <SegmentedControl
                    appearance="icons"
                    ariaLabel={t("partnerNavigation.sidebarView")}
                    onValueChange={(value) =>
                      onPreferencesChange((current) => ({
                        ...current,
                        conversationSidebarView: value,
                      }))
                    }
                    options={[
                      {
                        icon: <Bot aria-hidden="true" strokeWidth={1.5} />,
                        label: t("partnerNavigation.partnerList"),
                        value: "partners",
                      },
                      {
                        icon: <ListTodo aria-hidden="true" strokeWidth={1.5} />,
                        label: t("partnerNavigation.sidebarConversations"),
                        value: "conversations",
                      },
                    ]}
                    value={sidebarView}
                  />
                </div>
              </div>
              {sidebar || showPartnerSettingsNavigation ? (
                <div
                  className="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain"
                  data-sidebar-page-nav
                >
                  {sidebar ??
                    (selectedPartnerId ? (
                      <Suspense fallback={null}>
                        <PartnerContextSidebar partnerId={selectedPartnerId} />
                      </Suspense>
                    ) : null)}
                </div>
              ) : null}
            </div>
            {sidebarExpanded && !sidebarAnimating ? (
              <div
                className="absolute end-0 top-(--shell-titlebar-height) bottom-0 z-10"
                onDoubleClick={() =>
                  resizeSidebar(defaultContextSidebarWidth, true)
                }
              >
                <VerticalResizeHandle
                  appearance="hover"
                  className="h-full"
                  ariaLabel={t("appNavigation.resizeSidebar")}
                  ariaValueMin={contextSidebarWidthRange.min}
                  ariaValueMax={contextSidebarWidthRange.max}
                  ariaValueNow={contextSidebarWidth}
                  onMouseDown={beginContextResize}
                  onKeyDown={(event) => {
                    let next: number | undefined;
                    if (event.key === "Home") {
                      event.preventDefault();
                      resizeSidebar(contextSidebarWidthRange.min, true);
                      return;
                    }
                    if (event.key === "End") next = 400;
                    else if (event.key === "ArrowRight")
                      next = contextSidebarWidth + 12;
                    else if (event.key === "ArrowLeft")
                      next = contextSidebarWidth - 12;
                    if (next === undefined) return;
                    event.preventDefault();
                    resizeSidebar(next, true);
                  }}
                />
              </div>
            ) : null}
          </div>
          <section
            aria-label={t("sceneWorkspace")}
            data-app-scene-workspace
            data-content-spans-sidebar={!sidebarExpanded || undefined}
            className="relative col-start-2 row-start-1 grid min-h-0 min-w-0 grid-rows-[var(--shell-titlebar-height)_minmax(0,1fr)] overflow-hidden"
          >
            <div className="app-content-header min-w-0">
              <SceneChromeHost>{renderTitlebar?.(null)}</SceneChromeHost>
            </div>
            <div
              data-app-scene-body
              className={cn(
                "row-start-2 grid h-full min-h-0 min-w-0",
                sceneContentFlush || showPartnerSettingsNavigation
                  ? "pl-0"
                  : "pl-4",
                showContextSidebar
                  ? "grid-cols-[var(--shell-context-width)_minmax(0,1fr)]"
                  : "grid-cols-[minmax(0,1fr)]",
              )}
            >
              {showContextSidebar ? contextSidebar : null}
              <div className="app-scene-body-clip h-full min-h-0 min-w-0">
                <WorkspaceProjectWorkbench.Provider value={projectWorkbench}>
                  {children}
                </WorkspaceProjectWorkbench.Provider>
              </div>
            </div>
            {chatHistoryItem ? <CornerLauncher /> : null}
          </section>
        </div>
        <SidebarConversationSearch
          open={sidebarSearchOpen}
          onOpenChange={setSidebarSearchOpen}
          owners={allConversationItems}
          settingsOpen={settingsOpen}
          onSelectOwner={({ kind, id }) => {
            if (kind === "waker") onSelectPartner(id);
            else onSelectTeam(id);
          }}
          restoreFocus={restoreSearchFocus}
        />
        <WakerShowcaseDialog
          onOpenDetail={onOpenPartnerDetail}
          onStartChat={(wakerId) =>
            openNewOwnerChat({ kind: "waker", id: wakerId })
          }
          open={Boolean(showcase)}
          origin={showcase?.origin}
          originRect={showcase?.rect}
          waker={showcase?.waker ?? null}
          onOpenChange={(open) => {
            if (open) return;
            releaseShowcaseTextures();
            setShowcase(null);
          }}
        />
      </div>
    </SceneChromePortalProvider>
  );
}

function CornerLauncher() {
  const floatingChat = useFloatingChatLauncher();
  if (!floatingChat) return null;

  return (
    <div className="absolute right-0 bottom-0 z-40">
      <CornerLauncherButton
        aria-label={floatingChat.ariaLabel}
        data-activity-state={floatingChat.state}
        data-floating-chat-shell-launcher
        icon={
          floatingChat.state === "running" ? (
            <LoaderCircle
              className="motion-safe:animate-spin"
              strokeWidth={1.5}
            />
          ) : (
            <MessageSquareText strokeWidth={1.5} />
          )
        }
        indicator={
          floatingChat.state === "waiting" ? (
            <span className="bg-warning absolute top-0.5 right-0.5 size-1 rounded-full" />
          ) : null
        }
        label={floatingChat.label}
        onClick={floatingChat.onActivate}
        title={floatingChat.ariaLabel}
        wide
      />
    </div>
  );
}

function ChatHistoryPanel({
  activeChatId,
  owners,
  ownerPagination,
  onPreferencesChange,
  preferences,
  onOpenProjects,
  onNewTask,
  projectFocus,
  onStartProjectTask,
}: {
  activeChatId?: string;
  owners: NavigationEntity[];
  ownerPagination?: PartnerNavigationLayoutProps["taskOwnerPagination"];
  onPreferencesChange: Dispatch<SetStateAction<PartnerNavigationPreferences>>;
  preferences: PartnerNavigationPreferences;
  teamContext?: { channelId: string; threadId?: string };
  onOpenProjects: (origin: HTMLElement) => void;
  onNewTask: (wakerId: string) => void;
  projectFocus?: { key: string };
  onStartProjectTask: (owner: NavigationEntity, projectId: string) => void;
}) {
  const { t } = useTranslation("common");
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <SidebarConversationHeader title={t("partnerNavigation.sidebarTasks")}>
        <SidebarConversationAction
          icon={FolderPlus}
          label={t("partnerNavigation.newSidebarProject")}
          onClick={(event) => onOpenProjects(event.currentTarget)}
        />
        <Tooltip>
          <PartnerPicker
            selected={[]}
            label={t("partnerNavigation.newSidebarTask")}
            renderFirstAction={(close) => <NativeTaskChoice close={close} />}
            onChange={([wakerId]) => {
              if (wakerId) onNewTask(wakerId);
            }}
            actionTrigger={
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={t("partnerNavigation.newSidebarTask")}
                >
                  <Plus aria-hidden="true" strokeWidth={1.5} />
                </Button>
              </TooltipTrigger>
            }
          />
          <TooltipContent>
            {t("partnerNavigation.newSidebarTask")}
          </TooltipContent>
        </Tooltip>
      </SidebarConversationHeader>
      <div
        className="hover-list scrollbar-hidden min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-2.5 pb-2"
        data-chat-history-list
      >
        <HoverListFill />
        <SidebarTaskList
          activeChatId={activeChatId}
          owners={owners}
          onPreferencesChange={onPreferencesChange}
          collapsedTaskGroups={preferences.collapsedGroups.tasks}
          sidebarProjectIds={preferences.sidebarProjectIds}
          projectFocus={projectFocus}
          onStartProjectTask={onStartProjectTask}
        />
        {ownerPagination && <ResourceInfiniteScroll {...ownerPagination} />}
      </div>
    </div>
  );
}
