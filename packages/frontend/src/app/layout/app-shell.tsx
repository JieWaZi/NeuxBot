import {
  useInfiniteQuery,
  useQuery,
  useQueries,
  useQueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { PanelRight, Plus } from "lucide-react";
import {
  type ComponentType,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import {
  useLocation,
  useNavigate,
  useNavigationType,
  useSearchParams,
} from "react-router-dom";

import { isPartnerReviewDetail } from "@/shared/lib/partner-review-settings";
import type { ChatRightPanel } from "@/modules/chat";
import { getChatOptions } from "@/modules/chat";
import {
  SettingsNavigationGuardProvider,
  useSettingsNavigationGuard,
  SettingsContextSidebar,
  SettingsScene,
  IntegrationBreadcrumbs,
  type SettingsSection,
} from "@/modules/settings";
import { listWakersOptions } from "@/modules/waker";
import {
  AttentionBell,
  useWorkspaceAttention,
  useExecutorAttention,
} from "@/modules/workspaceattention";
import {
  captureChatOpenIntent,
  captureMainConversationOpenIntent,
  discardUnmatchedChatOpenIntent,
} from "@/shared/api/chat-reading";
import {
  workspaceAttentionMainOwner,
  workspaceAttentionOpenHref,
} from "../notifications/workspace-attention-navigation";
import { RuntimeUpdateNotifications } from "../notifications/runtime-update-notifications";
import { useNavigationAvatarPrewarm } from "../prewarm-navigation-avatars";
import { platform } from "@/shared/platform/provider";
import { createPanelLoader } from "@/shared/hooks/create-panel-loader";
import { ContentLoadingState } from "@/shared/ui/content-loading-state";
import { useMissingQueries } from "@/shared/api/use-missing-queries";
import type {
  GetChatResponse,
  GetChannelThreadResponse,
  ListWakersResponse,
} from "@/shared/api/generated/types.gen";
import { useQueryEvents } from "@/shared/api/use-query-events";
import {
  nativeModelCatalogQueryKey,
  isRuntimeConfigurationEvent,
} from "@/shared/api/runtime-queries";
import { listRuntimesQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  getChannelOptions,
  getChannelThreadOptions,
  teamChannelsInfiniteOptions,
  TeamFormDialog,
} from "@/modules/team";
import {
  AppSceneRouteScope,
  useAppSceneWorkspace,
} from "@/shared/workspace/app-scene-workspace";
import {
  chatLastActiveFromLocation,
  readChatLastWakerId,
  rememberChatLastActive,
} from "@/shared/lib/chat-navigation";
import { cn } from "@/shared/lib/cn";
import {
  conversationSubject,
  mainConversationAddress,
  mainConversationDefaultView,
  mainConversationHref,
  mainConversationRecordId,
  mainConversationSourceId,
} from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import { ResourceUnavailable } from "@/shared/ui/resource-unavailable";
import { SceneChromeActionsProvider } from "@/shared/ui/scene-chrome-actions";
import {
  AppTitlebar,
  pageOwnsSceneHeader,
  AppNavigationHistoryControls,
} from "./app-titlebar";
import { PartnerConversationTabStrip } from "./partner-conversation-tab-strip";
import {
  chatOwnerForScene,
  chatScenesForPanel,
} from "./entity-navigation-history";
import {
  chatPanelOwnerFromState,
  sameChatOwner,
  withChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import { Toaster } from "@/shared/ui/sonner";
import {
  useSceneWorkspace,
  WorkspaceProvider,
} from "@/shared/workspace/workspace-context";
import {
  type AppModuleId,
  resolveAppModuleHref,
  resolveAppNavigation,
} from "./app-navigation-model";
import { ResourcesContextSidebar } from "./resources-context-sidebar";
import {
  changeResourceCategory,
  resourceCategoryFromParams,
  resourceLibraryHref,
} from "../pages/resources-navigation";
import { PartnerNavigationLayout } from "./partner-navigation-layout";
import { TeamMemberMenu } from "./team-context-sidebar";
import { mainConversationOwner } from "../scenes/main-conversation-route";
import { useSubjectChatNavigation } from "./use-subject-chat-navigation";
import { WelcomeScene } from "../scenes/welcome-scene";
import {
  AppRouteScene,
  type AppRouteSceneProps,
} from "../scenes/app-route-scene";
import {
  routeSceneForLocation,
  settingsSceneTab,
  type RouteSceneLabels,
} from "../scenes/app-route-scene-model";
import { AppSceneWorkspaceProvider } from "../scenes/app-scene-workspace-provider";
import { AppSceneActivity } from "../scenes/app-scene-activity";
import type { AppSceneBackground } from "@/shared/workspace/app-scene-model";
import {
  legacyIMSettingsHref,
  integrationSettingsHref,
  settingsSectionFromPath,
} from "../scenes/settings-route";
import {
  readPartnerNavigationPreferences,
  forgetTeamThread,
  rememberTeamThread,
  writePartnerNavigationPreferences,
} from "./partner-navigation-preferences";

const useIMIntegrationModule = createPanelLoader(
  () => import("../scenes/im-integration-settings-content"),
);

function IMSettingsBreadcrumbs() {
  const module = useIMIntegrationModule();
  return module ? (
    <module.IMIntegrationBreadcrumbs />
  ) : (
    <IntegrationBreadcrumbs />
  );
}

function IMSettingsContent() {
  const module = useIMIntegrationModule();
  const { t } = useTranslation("common");
  return module ? (
    <module.IMIntegrationSettingsContent />
  ) : (
    <ContentLoadingState label={t("pageLoading")} layout="rows" />
  );
}

const titlebarActionClass =
  "border-transparent bg-transparent text-muted-foreground hover:bg-muted hover:text-foreground";

function WorkspaceAttentionBell({
  active,
  onOpen,
}: {
  active: boolean;
  onOpen: () => void;
}) {
  const attention = useWorkspaceAttention();
  return <AttentionBell active={active} onOpen={onOpen} {...attention} />;
}

// 导航只跟随身份和标题；执行序号、配置及成员详情仍由所属页面消费。
function combineWakerNavigationPages(
  pages: UseQueryResult<ListWakersResponse, unknown>[],
) {
  return {
    wakers: pages.flatMap((page) => page.data?.resources ?? []),
    pending: pages.some((page) => page.isPending),
    failed: pages.filter((page) => page.isLoadingError),
  };
}

function selectChatNavigation(data: GetChatResponse) {
  const chat = data.chat;
  return {
    chat: chat && {
      id: chat.id,
      title: chat.title,
      wakerId: chat.wakerId,
      teamId: chat.teamId,
    },
  };
}

function selectThreadNavigation(data: GetChannelThreadResponse) {
  const thread = data.thread;
  return {
    thread: thread && {
      id: thread.id,
      title: thread.title,
      leadChatId: thread.leadChatId,
    },
  };
}

export function AppShell({
  routeScene: RouteScene = AppRouteScene,
}: {
  routeScene?: ComponentType<AppRouteSceneProps>;
}) {
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  useEffect(() => {
    const href =
      legacyIMSettingsHref(location.pathname, location.search) ??
      integrationSettingsHref(location.pathname, location.search);
    if (href) navigate(href, { replace: true });
  }, [location.pathname, location.search, navigate]);
  return (
    <WorkspaceProvider>
      <SettingsNavigationGuardProvider>
        <AppSceneWorkspaceProvider
          navigationType={navigationType}
          location={{
            pathname: location.pathname,
            search: location.search,
            key: location.key,
            state: location.state,
          }}
          navigate={(href, state) => navigate(href, { flushSync: true, state })}
        >
          <AppShellContent RouteScene={RouteScene} />
        </AppSceneWorkspaceProvider>
      </SettingsNavigationGuardProvider>
    </WorkspaceProvider>
  );
}

function AppShellContent({
  RouteScene,
}: {
  RouteScene: ComponentType<AppRouteSceneProps>;
}) {
  const { t } = useTranslation(["team", "chat", "common", "automaticTask"]);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const navigation = resolveAppNavigation(location);
  const pageContent = useRef<HTMLDivElement>(null);
  const appScenes = useAppSceneWorkspace();
  const guardSettingsNavigation = useSettingsNavigationGuard();
  const [searchParams] = useSearchParams();
  const [preferences, setPreferences] = useState(
    readPartnerNavigationPreferences,
  );
  const hasActiveScene = Boolean(appScenes.snapshot.activeTabId);
  const activeScene = appScenes.snapshot.tabs.find(
    (tab) => tab.id === appScenes.snapshot.activeTabId,
  );
  const activeRouteSceneId =
    activeScene?.kind === "route"
      ? activeScene.id
      : activeScene?.kind === "workspace"
        ? activeScene.ownerTabId
        : undefined;
  const activeRouteTab = appScenes.snapshot.tabs.find(
    (tab) => tab.id === activeRouteSceneId,
  );
  const routePanel = chatPanelOwnerFromState(location.state);
  const panelOverride =
    routePanel !== undefined
      ? routePanel
      : activeRouteTab?.id === appScenes.routeSceneId
        ? chatPanelOwnerFromState(activeRouteTab.navigationState)
        : undefined;
  const settingsOpen = appScenes.snapshot.activeTabId === "settings";
  const [creatingTeam, setCreatingTeam] = useState(false);
  const [lastSettingsSection, setSettingsSection] =
    useState<SettingsSection>("general");
  const settingsTab = appScenes.snapshot.tabs.find(
    (tab) => tab.id === "settings",
  );
  const settingsSection =
    settingsSectionFromPath(location.pathname) ??
    settingsSectionFromPath(settingsTab?.href?.split("?")[0] || "") ??
    lastSettingsSection;
  const selectSettingsSection = (section: SettingsSection) =>
    guardSettingsNavigation(() => {
      setSettingsSection(section);
      navigate(
        section === "integrations" &&
          settingsTab?.href?.startsWith("/settings/integrations")
          ? settingsTab.href
          : `/settings/${section}`,
        { flushSync: true },
      );
    });
  const [chatRightPanel, setChatRightPanel] = useState<
    ChatRightPanel | undefined
  >(undefined);
  const wakersQuery = useQuery({
    ...listWakersOptions({ query: { pageNum: 1, pageSize: 100 } }),
  });
  useNavigationAvatarPrewarm(queryClient, wakersQuery.data);
  const [requestedWakerPages, setRequestedWakerPages] = useState(1);
  const wakerPageCount = Math.max(
    1,
    Math.ceil((wakersQuery.data?.totalSize ?? 0) / 100),
  );
  const otherWakerPages = useQueries({
    queries: Array.from(
      { length: Math.min(requestedWakerPages, wakerPageCount) - 1 },
      (_, index) =>
        listWakersOptions({ query: { pageNum: index + 2, pageSize: 100 } }),
    ),
    combine: combineWakerNavigationPages,
  });
  const firstWakers = wakersQuery.data?.resources;
  const wakers = useMemo(
    () => [...(firstWakers ?? []), ...otherWakerPages.wakers],
    [firstWakers, otherWakerPages.wakers],
  );
  const channelsQuery = useInfiniteQuery({
    ...teamChannelsInfiniteOptions(),
  });
  const channelPages = channelsQuery.data?.pages;
  const channels = useMemo(
    () => channelPages?.flatMap((page) => page.resources ?? []) ?? [],
    [channelPages],
  );
  const failedWakerPages = wakersQuery.isLoadingError
    ? [wakersQuery, ...otherWakerPages.failed]
    : otherWakerPages.failed;
  const taskOwnerPagePending =
    otherWakerPages.pending || channelsQuery.isFetchingNextPage;
  const taskOwnerPagination = {
    hasMore:
      taskOwnerPagePending ||
      requestedWakerPages < wakerPageCount ||
      Boolean(channelsQuery.hasNextPage) ||
      failedWakerPages.length > 0 ||
      channelsQuery.isLoadingError,
    pending: taskOwnerPagePending,
    error:
      failedWakerPages[0]?.error ??
      (channelsQuery.isLoadingError || channelsQuery.isFetchNextPageError
        ? channelsQuery.error
        : undefined),
    onLoadMore: () => {
      if (failedWakerPages.length) {
        for (const page of failedWakerPages) void page.refetch();
      } else if (requestedWakerPages < wakerPageCount) {
        setRequestedWakerPages((pages) => Math.min(pages + 1, wakerPageCount));
      }
      if (channelsQuery.isLoadingError) void channelsQuery.refetch();
      else if (channelsQuery.hasNextPage) void channelsQuery.fetchNextPage();
    },
  };
  const entityStatus = {
    waker: wakersQuery.isPending
      ? "loading"
      : wakersQuery.isError
        ? "error"
        : "ready",
    team: channelsQuery.isPending
      ? "loading"
      : channelsQuery.isError
        ? "error"
        : "ready",
  } as const;
  const executorIds = useMemo(
    () => [
      ...wakers.flatMap((waker) => (waker.id ? [waker.id] : [])),
      ...channels.flatMap((entry) =>
        entry.channel?.id ? [entry.channel.id] : [],
      ),
    ],
    [wakers, channels],
  );
  const executorAttention = useExecutorAttention(executorIds);
  useEffect(
    () => discardUnmatchedChatOpenIntent(queryClient, location.state),
    [queryClient, location.key, location.state],
  );
  useEffect(
    () =>
      platform().host?.onWorkspaceAttentionOpen?.((target) => {
        guardSettingsNavigation(() => {
          const targetHref = workspaceAttentionOpenHref(target);
          const main = workspaceAttentionMainOwner(target);
          navigate(targetHref, {
            flushSync: true,
            state:
              main && target?.operation !== "request_opened"
                ? captureMainConversationOpenIntent(
                    queryClient,
                    conversationSubject(main),
                    {
                      observedGeneration: target?.unreadGeneration,
                      freezeObservedGeneration: true,
                    },
                  )
                : target?.chatId && target.operation !== "request_opened"
                  ? captureChatOpenIntent(queryClient, target.chatId)
                  : undefined,
          });
        });
      }),
    [guardSettingsNavigation, navigate, queryClient],
  );
  useQueryEvents({
    topic: "entities",
    resource: { kind: "global" },
    queryKeys: [listWakersOptions().queryKey],
    eventFilter: (frame) =>
      frame.resource.kind === "global" || frame.resource.kind === "waker",
  });
  useQueryEvents({
    topic: "entities",
    resource: { kind: "global" },
    queryKeys: [teamChannelsInfiniteOptions().queryKey],
    eventFilter: (frame) =>
      frame.resource.kind === "global" || frame.resource.kind === "channel",
  });
  useQueryEvents({
    topic: "runtimes",
    eventFilter: isRuntimeConfigurationEvent,
    resource: { kind: "global" },
    queryKeys: [listRuntimesQueryKey(), nativeModelCatalogQueryKey()],
  });
  const mainAddress = mainConversationAddress(location.pathname);
  const mainOwner = mainConversationOwner(location.pathname);
  const workSource = mainOwner && mainConversationSourceId(searchParams);
  const publicRecord =
    mainOwner && !workSource
      ? mainConversationRecordId(searchParams)
      : undefined;
  const showingMainRecord = Boolean(
    workSource ||
    publicRecord ||
    (mainOwner && mainConversationDefaultView(mainOwner.kind, searchParams)),
  );
  const isChat =
    location.pathname === "/" ||
    location.pathname === "/chat" ||
    location.pathname.startsWith("/chats/");
  const teamRoute = /^\/teams\/([^/]+)(?:\/threads\/([^/]+))?$/.exec(
    location.pathname,
  );
  const currentChatId = /^\/chats\/([^/]+)$/.exec(location.pathname)?.[1];
  const currentChatQuery = useQuery({
    ...getChatOptions({ path: { chatId: currentChatId ?? "pending" } }),
    enabled: Boolean(currentChatId),
    select: selectChatNavigation,
  });
  const resolvedChat = currentChatQuery.data?.chat;
  const teamChannelId =
    teamRoute?.[1] ??
    (mainOwner?.kind === "team"
      ? mainOwner.id
      : isChat
        ? resolvedChat
          ? (resolvedChat.teamId ?? "")
          : (searchParams.get("teamId")?.trim() ?? "")
        : "");
  const teamThreadId = teamRoute?.[2];
  const isTeamContext = Boolean(teamChannelId);
  const isTeamChat = Boolean(teamRoute);
  const teamChatScope = isTeamChat
    ? `${teamChannelId}:${teamThreadId ?? `draft:${searchParams.get("draftId") ?? "default"}`}`
    : "";
  const teamWorkspaceScopeKey = teamChatScope
    ? `team:${teamChatScope}`
    : "app-shell";
  const teamWorkspace = useSceneWorkspace(teamWorkspaceScopeKey);
  const defaultedTeamChat = useRef(teamChatScope);
  useEffect(() => {
    if (!teamChatScope) {
      defaultedTeamChat.current = "";
      return;
    }
    if (defaultedTeamChat.current === teamChatScope) return;
    defaultedTeamChat.current = teamChatScope;
    setChatRightPanel(undefined);
  }, [teamChatScope]);
  const isWakerOverview =
    /^\/wakers\/(?!new(?:\/|$))[^/]+(?:\/overview)?$/.test(location.pathname);
  // 概览复用聊天页签栏，只有会话页面挂载右侧工作台。
  const isConversation = isChat || isTeamChat || Boolean(mainOwner);
  const isChatSurface = isConversation || isWakerOverview;
  const activeRightPanel = chatRightPanel;
  const isWakerCreate = location.pathname === "/wakers/new";
  const isWakerDetail =
    !isWakerCreate &&
    !isWakerOverview &&
    /^\/wakers\/[^/]+(?:\/(?:connectors|memory|overview|projects|skills|resources|plugins)(?:\/.*)?)?$/.test(
      location.pathname,
    );
  const hasPartnerContext = navigation.moduleId === "partners";
  const routePartnerId =
    !isWakerCreate && location.pathname.startsWith("/wakers/")
      ? location.pathname.split("/")[2]
      : searchParams.get("wakerId")?.trim();
  const currentChatHint = chatLastActiveFromLocation(location);
  const currentChat =
    currentChatId && resolvedChat?.wakerId
      ? { chatId: currentChatId, wakerId: resolvedChat.wakerId }
      : currentChatHint;
  const partnerWorkspaceScopeKey = isChat
    ? currentChatId
      ? `chat:${currentChatId}`
      : `draft:${searchParams.get("draftId") ?? "default"}`
    : "app-shell-partner";
  const partnerWorkspace = useSceneWorkspace(partnerWorkspaceScopeKey);
  const chatWorkspace = isTeamChat ? teamWorkspace : partnerWorkspace;
  const activeChatWorkspaceTab = isConversation
    ? chatWorkspace.snapshot.tabs.find(
        (tab) => tab.id === chatWorkspace.snapshot.activeTabId,
      )
    : undefined;
  const hasOpenSceneTabs = appScenes.snapshot.tabs.length > 0;
  const showChatChromeActions =
    hasOpenSceneTabs &&
    isConversation &&
    (Boolean(mainOwner) ||
      !activeChatWorkspaceTab ||
      activeChatWorkspaceTab.kind === "chat" ||
      activeChatWorkspaceTab.kind === "member");
  const availablePartnerIds = new Set(
    wakers.flatMap((waker) => (waker.id ? [waker.id] : [])),
  );
  const storedPartnerId = [
    preferences.currentPartnerId,
    readChatLastWakerId(),
  ].find((partnerId) => partnerId && availablePartnerIds.has(partnerId));
  const activeRouteOwner = activeRouteTab?.chatOwner;
  const selectedPartnerId =
    currentChatQuery.data?.chat?.wakerId ||
    (activeRouteOwner?.kind === "waker" ? activeRouteOwner.id : undefined) ||
    (mainOwner?.kind === "waker" ? mainOwner.id : undefined) ||
    routePartnerId ||
    currentChat?.wakerId ||
    (isChat && currentChatId ? "" : storedPartnerId || wakers[0]?.id || "");
  useEffect(() => {
    writePartnerNavigationPreferences(preferences);
  }, [preferences]);

  const mainPreferenceOwner =
    workSource && panelOverride !== undefined ? panelOverride : mainOwner;
  const mainOwnerKind = mainPreferenceOwner?.kind;
  const mainOwnerId = mainPreferenceOwner?.id;
  useLayoutEffect(() => {
    if (!mainOwnerKind || !mainOwnerId) return;
    const key = `${mainOwnerKind}:${mainOwnerId}`;
    // 历史返回和深链也更新聊天入口所用的主体偏好。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreferences((current) =>
      current.currentRailKey === key
        ? current
        : {
            ...current,
            currentRailKey: key,
            currentPartnerId:
              mainOwnerKind === "waker"
                ? mainOwnerId
                : current.currentPartnerId,
          },
    );
  }, [mainOwnerKind, mainOwnerId]);

  useLayoutEffect(() => {
    if (!currentChat?.chatId || !currentChat.wakerId) {
      return;
    }
    rememberChatLastActive(currentChat.wakerId, currentChat.chatId);
    if (
      panelOverride !== undefined &&
      !sameChatOwner(panelOverride, { kind: "waker", id: currentChat.wakerId })
    )
      return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreferences((current) =>
      current.currentRailKey === `waker:${currentChat.wakerId}`
        ? current
        : {
            ...current,
            currentPartnerId: currentChat.wakerId,
            currentRailKey: `waker:${currentChat.wakerId}`,
          },
    );
  }, [currentChat?.chatId, currentChat?.wakerId, panelOverride]);

  useLayoutEffect(() => {
    if (!currentChatId) return;
    const title = currentChatQuery.data?.chat?.title?.trim();
    if (!title) return;
    const tabId = `chat:${currentChatId}`;
    const tab = appScenes.snapshot.tabs.find((item) => item.id === tabId);
    if (!tab || tab.label === title) return;
    appScenes.dispatch({ type: "rename", tabId, label: title });
  }, [appScenes, currentChatId, currentChatQuery.data?.chat?.title]);

  useLayoutEffect(() => {
    if (!teamChannelId || !teamThreadId) return;
    // 路由是浏览器外部状态；进入已落库 Thread 后同步导航偏好一次。
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPreferences((current) => {
      const next = rememberTeamThread(current, teamChannelId, teamThreadId);
      return (panelOverride !== undefined &&
        !sameChatOwner(panelOverride, { kind: "team", id: teamChannelId })) ||
        next.currentRailKey === `team:${teamChannelId}`
        ? next
        : { ...next, currentRailKey: `team:${teamChannelId}` };
    });
  }, [teamChannelId, teamThreadId, panelOverride]);

  const openPartnerDetail = (partnerId: string) =>
    guardSettingsNavigation(() => {
      navigate(`/wakers/${partnerId}`, { flushSync: true });
    });

  const routeSceneLabels = useMemo<RouteSceneLabels>(
    () => ({
      resources: t("plugin:title"),
      knowledge: t("knowledge:knowledge"),
      workBoard: t("workBoard:title"),
      usage: t("usage:title"),
      im: t("im:title"),
      automaticTask: t("automaticTask:title"),
      workflow: t("workflow:title"),
      chat: t("common:sceneTabs.chat"),
      mainConversation: t("chat:mainConversation"),
      defaultConversation: t("chat:defaultConversationTitle"),
      workConversation: t("chat:workRecordTitle"),
      detail: t("common:sceneTabs.detail"),
      newChat: t("common:sceneTabs.newChat"),
      newWaker: t("common:partnerNavigation.createWaker"),
      page: t("common:sceneTabs.page"),
      partner: t("common:sceneTabs.partner"),
      partnerOverview: t("common:partnerNavigation.sections.overview"),
      settings: t("common:sceneTabs.settings"),
      team: t("common:sceneTabs.team"),
      teamChat: t("common:sceneTabs.teamChat"),
    }),
    [t],
  );
  const openWorkBoard = useCallback(
    () =>
      guardSettingsNavigation(() => {
        navigate(resolveAppModuleHref("work-board"), {
          flushSync: true,
          state: { workBoardOpenToken: crypto.randomUUID() },
        });
      }),
    [navigate, guardSettingsNavigation],
  );
  const workBoardActive = location.pathname === "/work-board" && !settingsOpen;
  const openSettings = useCallback(() => {
    if (settingsOpen) return;
    const href = resolveAppModuleHref("settings", {
      settingsHref: settingsTab?.href ?? `/settings/${settingsSection}`,
    });
    if (`${location.pathname}${location.search}` !== href) {
      navigate(href, { flushSync: true });
    } else {
      appScenes.dispatch({
        type: "open",
        tab: { ...settingsSceneTab(t("common:sceneTabs.settings")), href },
      });
    }
  }, [
    appScenes,
    navigate,
    settingsOpen,
    settingsSection,
    settingsTab?.href,
    location.pathname,
    location.search,
    t,
  ]);
  const rememberedTeamId = preferences.currentRailKey.startsWith("team:")
    ? preferences.currentRailKey.slice(5)
    : "";
  const rememberedTeamListed = channels.some(
    ({ channel }) => channel?.id === rememberedTeamId,
  );
  const lastTeamDetailQuery = useQuery({
    ...getChannelOptions({
      path: { channelId: rememberedTeamId || "pending" },
    }),
    enabled: Boolean(rememberedTeamId && !rememberedTeamListed),
  });
  const rememberedTeamExists =
    rememberedTeamListed ||
    (lastTeamDetailQuery.isSuccess &&
      lastTeamDetailQuery.data?.channel?.id === rememberedTeamId);
  const closeSettings = () =>
    guardSettingsNavigation(() => {
      setSettingsSection(settingsSection);
      appScenes.dispatch({ type: "close", tabId: "settings" });
      if (
        appScenes.snapshot.tabs.length === 1 &&
        settingsSectionFromPath(location.pathname)
      ) {
        navigate("/", { replace: true });
      }
    });
  useEffect(() => {
    const openGeneral = () =>
      guardSettingsNavigation(() => {
        setSettingsSection("general");
        navigate("/settings/general", { flushSync: true });
      });
    window.addEventListener("bot:open-general-settings", openGeneral);
    return () =>
      window.removeEventListener("bot:open-general-settings", openGeneral);
  }, [navigate, guardSettingsNavigation]);
  const chatRouteTabs = appScenes.snapshot.tabs.flatMap((tab) => {
    const match =
      tab.kind === "route" ? /^\/chats\/([^/?]+)/.exec(tab.href ?? "") : null;
    return match?.[1] ? [{ tab, chatId: match[1] }] : [];
  });
  // 只订阅页面已拥有的 Query Cache；后台标题与身份迟到不会新增请求。
  const cachedChats = useQueries({
    queries: chatRouteTabs.map(({ chatId }) => ({
      ...getChatOptions({ path: { chatId } }),
      enabled: false,
      select: selectChatNavigation,
    })),
  });
  const teamThreadTabs = appScenes.snapshot.tabs.flatMap((tab) => {
    const match =
      tab.kind === "route"
        ? /^\/teams\/([^/]+)\/threads\/([^/?]+)/.exec(tab.href ?? "")
        : null;
    return match?.[1] && match[2]
      ? [{ tab, channelId: match[1], threadId: match[2] }]
      : [];
  });
  const cachedThreads = useQueries({
    queries: teamThreadTabs.map(({ tab, channelId, threadId }) => ({
      ...getChannelThreadOptions({ path: { channelId, threadId } }),
      enabled: tab.id === activeRouteSceneId,
      select: selectThreadNavigation,
    })),
  });
  const chatByTab = new Map(
    chatRouteTabs.map(
      ({ tab, chatId }, index) =>
        [tab.id, { chatId, chat: cachedChats[index]?.data?.chat }] as const,
    ),
  );
  const threadByTab = new Map(
    teamThreadTabs.map(
      ({ tab }, index) => [tab.id, cachedThreads[index]?.data?.thread] as const,
    ),
  );
  const presentedTabs = appScenes.snapshot.tabs.map((tab) => {
    const chat = chatByTab.get(tab.id)?.chat;
    const thread = threadByTab.get(tab.id);
    return chat
      ? {
          ...tab,
          label: chat.title?.trim() || tab.label,
          chatOwner: chat.teamId
            ? { kind: "team" as const, id: chat.teamId }
            : chat.wakerId
              ? { kind: "waker" as const, id: chat.wakerId }
              : tab.chatOwner,
        }
      : thread?.title?.trim()
        ? { ...tab, label: thread.title.trim() }
        : tab;
  });
  const activeRouteScene = presentedTabs.find(
    (tab) => tab.id === activeRouteSceneId,
  );
  const activeChatOwner =
    isChat && currentChatQuery.data?.chat?.wakerId
      ? { kind: "waker" as const, id: currentChatQuery.data.chat.wakerId }
      : chatOwnerForScene(activeRouteScene);
  const chatPanelOwner =
    panelOverride === undefined ? (activeChatOwner ?? null) : panelOverride;
  const panelTeam =
    chatPanelOwner?.kind === "team"
      ? channels.find(({ channel }) => channel?.id === chatPanelOwner.id)
      : undefined;
  const panelTabs = chatScenesForPanel(presentedTabs, chatPanelOwner);
  const mainInPanel =
    mainOwner && sameChatOwner(mainOwner, chatPanelOwner)
      ? mainOwner
      : undefined;
  const draftOwner = chatPanelOwner ?? activeChatOwner;
  const memberTabs =
    activeChatOwner?.kind === "team"
      ? appScenes.snapshot.tabs.filter(
          (tab) =>
            tab.kind === "workspace" && tab.ownerTabId === activeRouteSceneId,
        )
      : [];
  const partnerReviewDetail =
    settingsSection === "agents" && isPartnerReviewDetail(searchParams);
  const pageBack =
    settingsOpen &&
    settingsSection === "agents" &&
    (searchParams.has("agent") || partnerReviewDetail)
      ? () => navigate("/settings/agents", { flushSync: true, replace: true })
      : settingsOpen && searchParams.has("connection")
        ? () => {
            const next = new URLSearchParams(searchParams);
            next.delete("connection");
            next.delete("binding");
            navigate(`${location.pathname}${next.size ? `?${next}` : ""}`, {
              flushSync: true,
              replace: true,
            });
          }
        : mainAddress && showingMainRecord
          ? () =>
              navigate(mainConversationHref(mainAddress), {
                flushSync: true,
                replace: true,
              })
          : undefined;
  const missingQueries = useMissingQueries();
  const subjectNavigation = useSubjectChatNavigation(
    draftOwner,
    chatPanelOwner,
    setPreferences,
    () => setChatRightPanel(undefined),
  );
  const openMainConversation = (
    owner: Parameters<typeof subjectNavigation.openMain>[0],
  ) =>
    subjectNavigation.openMain(owner, {
      observedGeneration: executorAttention.get(owner.id)
        ?.mainConversationUnreadGeneration,
    });
  const moduleChatOwner =
    (isChatSurface ? (chatPanelOwner ?? activeChatOwner) : undefined) ??
    (rememberedTeamId && rememberedTeamExists
      ? { kind: "team" as const, id: rememberedTeamId }
      : selectedPartnerId
        ? { kind: "waker" as const, id: selectedPartnerId }
        : undefined);
  const navigateModule = (moduleId: AppModuleId) => {
    if (moduleId === "partners" && moduleChatOwner) {
      openMainConversation(moduleChatOwner);
      return;
    }
    if (moduleId === "settings" && settingsOpen) return;
    guardSettingsNavigation(() => {
      if (moduleId === "settings") {
        openSettings();
        return;
      }
      const href = resolveAppModuleHref(moduleId);
      // 路由变化由 Provider 同步打开 Scene，不在同一点击中再提交一遍工作区。
      if (`${location.pathname}${location.search}` !== href) {
        navigate(href, { flushSync: true });
        return;
      }
      appScenes.dispatch({
        type: "open",
        tab: routeSceneForLocation(
          { pathname: href, search: "" },
          routeSceneLabels,
        ),
      });
    });
  };
  const missingChatScene =
    isChatSurface && !settingsOpen && activeRouteTab?.notFound
      ? activeRouteTab
      : undefined;
  const showWorkspaceAction =
    hasActiveScene &&
    !settingsOpen &&
    !missingChatScene &&
    showChatChromeActions &&
    (!mainOwner || showingMainRecord) &&
    activeRightPanel !== "workspace";
  const sceneActions = useMemo(
    () =>
      showWorkspaceAction ? (
        <Button
          aria-label={t("workspace")}
          onClick={() => setChatRightPanel("workspace")}
          className={titlebarActionClass}
          size="icon"
          title={t("workspace")}
          type="button"
          variant="ghost"
        >
          <PanelRight aria-hidden="true" strokeWidth={1.5} />
        </Button>
      ) : null,
    [showWorkspaceAction, t, setChatRightPanel],
  );
  const onTeamThreadDeleted = useCallback(
    (channelId: string, threadId: string) => {
      setPreferences((current) =>
        forgetTeamThread(current, channelId, threadId),
      );
    },
    [setPreferences],
  );

  return (
    <SceneChromeActionsProvider actions={sceneActions}>
      <div
        data-app-shell-root
        className="bg-canvas relative h-full overflow-hidden"
      >
        <PartnerNavigationLayout
          mainConversationActive={Boolean(
            mainInPanel && !mainAddress?.conversationId && !showingMainRecord,
          )}
          sidebarToolbar={
            <AppNavigationHistoryControls
              onPageBack={pageBack}
              contentRef={pageContent}
            />
          }
          renderTitlebar={() =>
            isChatSurface && hasActiveScene ? (
              <PartnerConversationTabStrip
                showingSource={Boolean(mainInPanel && showingMainRecord)}
                collapseMainTab={
                  preferences.conversationSidebarView === "conversations"
                }
                owner={chatPanelOwner ?? undefined}
                partners={wakers}
                loadingPartners={wakersQuery.isPending}
                listedTeam={panelTeam}
                loadingTeams={channelsQuery.isPending}
                missingQueries={missingQueries}
                onOpenMain={openMainConversation}
                activeTabId={appScenes.snapshot.activeTabId ?? ""}
                ariaLabel={t("chat:workspace.content")}
                tabs={[
                  ...(panelTabs.length
                    ? panelTabs
                    : activeRouteScene &&
                        !activeRouteScene.id.startsWith("chat-entry:")
                      ? [activeRouteScene]
                      : []),
                  ...memberTabs,
                ].map((tab) => {
                  const otherMainOwner =
                    tab.id.startsWith("main:") &&
                    !sameChatOwner(tab.chatOwner, chatPanelOwner)
                      ? tab.chatOwner
                      : undefined;
                  const mainName =
                    otherMainOwner?.kind === "waker"
                      ? wakers.find((waker) => waker.id === otherMainOwner.id)
                          ?.name
                      : otherMainOwner &&
                        channels.find(
                          ({ channel }) => channel?.id === otherMainOwner.id,
                        )?.channel?.name;
                  return {
                    ...tab,
                    separatorBefore: tab.id === memberTabs[0]?.id,
                    label: tab.customLabel ?? (mainName?.trim() || tab.label),
                  };
                })}
                onSelect={(tabId) => {
                  if (tabId === appScenes.snapshot.activeTabId) return;
                  guardSettingsNavigation(() => {
                    const chatId =
                      chatByTab.get(tabId)?.chatId ??
                      threadByTab.get(tabId)?.leadChatId;
                    const target = presentedTabs.find(
                      (tab) => tab.id === tabId,
                    );
                    if (chatId && target?.href) {
                      navigate(target.href, {
                        flushSync: true,
                        state: withChatPanelOwner(
                          captureChatOpenIntent(queryClient, chatId),
                          chatPanelOwner,
                        ),
                      });
                    } else {
                      appScenes.dispatch({
                        type: "select",
                        tabId,
                        chatPanelOwner,
                      });
                    }
                  });
                }}
                onClose={(tabId, fallbackTab) => {
                  const fallbackTabIds = panelTabs
                    .filter((tab) => tab.id !== tabId)
                    .map((tab) => tab.id);
                  const close = () =>
                    appScenes.dispatch({
                      type: "close",
                      tabId,
                      fallbackTab,
                      fallbackTabIds,
                      chatPanelOwner:
                        fallbackTab || fallbackTabIds.length
                          ? chatPanelOwner
                          : undefined,
                    });
                  if (tabId === appScenes.snapshot.activeTabId)
                    guardSettingsNavigation(close);
                  else close();
                }}
                onRename={(tabId, label) =>
                  appScenes.dispatch({ type: "rename-tab", tabId, label })
                }
                onCloseOthers={(tabId, keepId) =>
                  appScenes.dispatch({
                    type: "close-others",
                    tabId,
                    chatPanelOwner,
                    candidateTabIds: (memberTabs.some((tab) => tab.id === tabId)
                      ? memberTabs
                      : panelTabs
                    )
                      .filter((tab) => tab.id !== keepId)
                      .map((tab) => tab.id),
                  })
                }
                trailing={
                  <Button
                    aria-label={subjectNavigation.draftLabel}
                    onClick={subjectNavigation.openDraft}
                    disabled={!draftOwner}
                    size="icon"
                    title={subjectNavigation.draftLabel}
                    type="button"
                    variant={
                      chatPanelOwner?.kind === "waker" ? "plain" : "ghost"
                    }
                  >
                    <Plus />
                  </Button>
                }
              />
            ) : !hasActiveScene ||
              pageOwnsSceneHeader(location.pathname) ? null : (
              <AppTitlebar
                breadcrumbs={
                  <span aria-current="page">
                    {isChatSurface
                      ? routeSceneLabels.chat
                      : routeSceneForLocation(
                          {
                            pathname: location.pathname,
                            search: location.search,
                          },
                          routeSceneLabels,
                        ).label}
                  </span>
                }
              />
            )
          }
          notificationBell={
            <WorkspaceAttentionBell
              active={workBoardActive}
              onOpen={openWorkBoard}
            />
          }
          activeChatId={mainAddress?.conversationId ?? currentChat?.chatId}
          chatPanelOwner={chatPanelOwner}
          contextSidebarHidden={!hasActiveScene || !isWakerDetail}
          entityStatus={entityStatus}
          entityCounts={{
            waker: wakersQuery.data?.totalSize,
            team: channelsQuery.data?.pages[0]?.totalSize,
          }}
          executorAttention={executorAttention}
          onManageEntities={(mode) => {
            if (mode === "team") setCreatingTeam(true);
            else
              guardSettingsNavigation(() => {
                navigate("/wakers/new", { flushSync: true });
              });
          }}
          onOpenPartnerDetail={openPartnerDetail}
          onNavigateModule={navigateModule}
          moduleSidebar={
            navigation.sidebarKind === "resources" ? (
              <ResourcesContextSidebar
                active={hasActiveScene && !settingsOpen}
                currentPath={location.pathname}
                category={resourceCategoryFromParams(
                  location.pathname === "/resources"
                    ? searchParams
                    : new URLSearchParams(navigation.parentHref.split("?")[1]),
                )}
                onCategoryChange={(category) => {
                  const next = changeResourceCategory(
                    new URLSearchParams(
                      resourceLibraryHref(location).split("?")[1],
                    ),
                    category,
                  );
                  navigate(`/resources?${next.toString()}`, {
                    flushSync: true,
                  });
                }}
                onPluginSelect={(href) =>
                  navigate(href, {
                    state: { resourceBack: resourceLibraryHref(location) },
                    flushSync: true,
                  })
                }
              />
            ) : undefined
          }
          onPreferencesChange={setPreferences}
          onSelectPartner={(id) => openMainConversation({ kind: "waker", id })}
          onSelectTeam={(id) => openMainConversation({ kind: "team", id })}
          preferences={preferences}
          sceneContentFlush={
            settingsOpen ||
            isChatSurface ||
            isWakerCreate ||
            /^\/(?:knowledge|resources|usage|work-board|workflows|im|automatic-tasks)(?:\/|$)/.test(
              location.pathname,
            )
          }
          channels={channels}
          taskOwnerPagination={taskOwnerPagination}
          selectedRailKey={
            isChatSurface && panelOverride !== undefined
              ? chatPanelOwner
                ? `${chatPanelOwner.kind}:${chatPanelOwner.id}`
                : ""
              : isTeamContext
                ? `team:${teamChannelId}`
                : selectedPartnerId
                  ? `waker:${selectedPartnerId}`
                  : preferences.currentRailKey
          }
          selectedPartnerId={hasPartnerContext ? selectedPartnerId : undefined}
          settingsSidebar={
            settingsOpen ? (
              <SettingsContextSidebar
                activeSection={settingsSection}
                onSelect={selectSettingsSection}
              />
            ) : undefined
          }
          settingsOpen={settingsOpen}
          teamContext={
            isTeamContext
              ? {
                  channelId: teamChannelId,
                  threadId: teamThreadId,
                }
              : undefined
          }
          wakers={wakers}
        >
          <div
            ref={pageContent}
            className="relative h-full min-h-0 overflow-hidden"
          >
            {appScenes.snapshot.tabs
              .filter((tab) => tab.kind === "route" && tab.href)
              .map((tab) => {
                const active =
                  tab.id === activeRouteSceneId &&
                  !settingsOpen &&
                  !missingChatScene;
                return (
                  <RouteScenePanel
                    key={tab.mountKey ?? tab.id}
                    sceneId={tab.id}
                    mountKey={tab.mountKey}
                    location={tab.href ?? "/"}
                    locationState={tab.navigationState}
                    background={tab.background}
                    active={active}
                    RouteScene={RouteScene}
                    chatRightPanel={active ? activeRightPanel : undefined}
                    setChatRightPanel={setChatRightPanel}
                    onTeamThreadDeleted={onTeamThreadDeleted}
                    teamChannelId={isTeamChat ? teamChannelId : undefined}
                    teamThreadId={isTeamChat ? teamThreadId : undefined}
                  />
                );
              })}
            {missingChatScene ? (
              <div className="absolute inset-0 flex min-h-0 flex-col">
                <ResourceUnavailable
                  title={t("common:detailState.unavailable")}
                  description={t("common:detailState.unavailableDescription")}
                  action={
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() =>
                        appScenes.dispatch({
                          type: "close",
                          tabId: missingChatScene.id,
                          fallbackTabIds: panelTabs
                            .filter((tab) => !tab.notFound)
                            .map((tab) => tab.id),
                          chatPanelOwner,
                        })
                      }
                    >
                      {t("common:detailState.closeUnavailable")}
                    </Button>
                  }
                />
              </div>
            ) : null}
            {!hasActiveScene ? <WelcomeScene /> : null}
            {settingsOpen ? (
              <div className="absolute inset-0 z-10">
                <SettingsScene
                  section={settingsSection}
                  runtimeId={searchParams.get("agent") || undefined}
                  partnerReviewDetail={partnerReviewDetail}
                  storageOwnerId={
                    searchParams.get("files") === "wakers"
                      ? searchParams.get("owner") || undefined
                      : undefined
                  }
                  onOpenRuntime={(runtimeId) =>
                    navigate(
                      `/settings/agents?${new URLSearchParams({ agent: runtimeId })}`,
                      { flushSync: true },
                    )
                  }
                  onRuntimeBack={() =>
                    navigate("/settings/agents", { flushSync: true })
                  }
                  imIntegrationContent={<IMSettingsContent />}
                  integrationBreadcrumbs={
                    searchParams.has("connection") ? (
                      <IMSettingsBreadcrumbs />
                    ) : undefined
                  }
                  onClose={closeSettings}
                  onSelectSection={selectSettingsSection}
                  showSceneChrome
                />
              </div>
            ) : null}
          </div>
        </PartnerNavigationLayout>
        {creatingTeam ? (
          <TeamFormDialog open onOpenChange={setCreatingTeam} />
        ) : null}
        <RuntimeUpdateNotifications />
        <Toaster />
      </div>
    </SceneChromeActionsProvider>
  );
}

const RouteScenePanel = memo(function RouteScenePanel({
  sceneId,
  mountKey,
  location,
  locationState,
  background,
  active,
  RouteScene,
  chatRightPanel,
  setChatRightPanel,
  onTeamThreadDeleted,
  teamChannelId,
  teamThreadId,
}: Pick<
  AppRouteSceneProps["outletContext"],
  "chatRightPanel" | "setChatRightPanel" | "onTeamThreadDeleted"
> & {
  sceneId: string;
  mountKey?: string;
  location: string;
  locationState?: unknown;
  background?: AppSceneBackground;
  active: boolean;
  RouteScene: ComponentType<AppRouteSceneProps>;
  teamChannelId?: string;
  teamThreadId?: string;
}) {
  const outletContext = useMemo<AppRouteSceneProps["outletContext"]>(
    () => ({
      chatRightPanel,
      setChatRightPanel,
      onTeamThreadDeleted,
      renderTeamMembers: teamChannelId
        ? (onMemberOpened) => (
            <TeamMemberMenu
              channelId={teamChannelId}
              onMemberOpened={onMemberOpened}
              threadId={teamThreadId}
            />
          )
        : undefined,
    }),
    [
      chatRightPanel,
      setChatRightPanel,
      onTeamThreadDeleted,
      teamChannelId,
      teamThreadId,
    ],
  );
  return (
    <div
      aria-hidden={!active}
      data-route-scene-active={active || undefined}
      data-route-scene-id={sceneId}
      hidden={!active}
      className={cn("absolute inset-0 h-full min-h-0", !active && "hidden")}
      inert={!active}
    >
      <AppSceneActivity background={background} active={active}>
        <AppSceneRouteScope
          routeSceneId={sceneId}
          active={active}
          mountKey={mountKey}
        >
          <RouteScene
            location={location}
            locationState={locationState}
            outletContext={outletContext}
          />
        </AppSceneRouteScope>
      </AppSceneActivity>
    </div>
  );
});
