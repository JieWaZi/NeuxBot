import type { GlobalEventObserver } from "@/shared/api/global-events";
import {
  QueryClient,
  QueryClientProvider,
  useQuery,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  useEffect,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  MemoryRouter,
  Outlet,
  createMemoryRouter,
  Route,
  RouterProvider,
  Routes,
  useLocation,
  useNavigate,
  useParams,
  useOutletContext,
} from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import "@/shared/i18n";
import glassStyles from "@/shared/styles/window-glass.css?raw";
import { useAppSceneWorkspace } from "@/shared/workspace/app-scene-workspace";
import type { ChatPanelOwner } from "@/shared/workspace/chat-panel-navigation";
import { useSceneWorkspace } from "@/shared/workspace/workspace-context";

import { TooltipProvider } from "@/shared/ui/tooltip";
import type { ReactElement } from "react";
const render = (ui: ReactElement) =>
  renderView(ui, { wrapper: TooltipProvider });

import { imConnectionsQueryKey } from "@/modules/im/connection-cache";
import { useSettingsDraftGuard } from "@/modules/settings";
import { AppShell } from "./app-shell";
import { getChatOptions, listChatsOptions } from "@/modules/chat";
import { chatListInfiniteOptions } from "@/modules/chat/api/chat-queries";
import { mainConversationOptions } from "@/modules/chat/api/main-conversation";
import { teamThreadsInfiniteOptions } from "@/modules/team";
import type {
  GetChatResponse,
  GetChannelThreadResponse,
  ListChatsResponse,
} from "@/shared/api/generated/types.gen";
import type * as PluginQueries from "@/modules/plugin/api/plugin-queries";
import type * as WakerModule from "@/modules/waker";
import type { ExecutorAttention } from "@/modules/workspaceattention";
import { ApiError } from "@/shared/api/errors";
import type { AppModuleId } from "./app-navigation-model";
import type { PartnerNavigationPreferences } from "./partner-navigation-preferences";
import { TeamThreadPage } from "../pages/team-thread-page";
import {
  AppRouteScene as ProductionRouteScene,
  type AppRouteSceneProps,
} from "../scenes/app-route-scene";

function getContent(options: { name: string }) {
  return screen.getByRole("tab", options);
}
function findContent(options: { name: string }) {
  return screen.findByRole("tab", options);
}
function queryContent(options: { name: string }) {
  return screen.queryByRole("tab", options);
}
function allContents(options?: { name: string }) {
  return screen.getAllByRole("tab", options);
}
function closeContent(label: string) {
  return screen.getByRole("button", { name: `关闭 ${label}` });
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const teamHistoryRender = vi.hoisted(() => vi.fn());
const shellChromeRender = vi.hoisted(() => vi.fn());
const routeSceneRender = vi.hoisted(() => vi.fn());
const executorAttentionFixture = vi.hoisted(
  () => new Map<string, ExecutorAttention>(),
);
const railActivityFixture = vi.hoisted(() => ({
  team: "running" as "idle" | "running" | "waiting",
  waker: "running" as "idle" | "running" | "waiting",
}));
const sceneLifecycle = vi.hoisted(() => ({
  mounts: 0,
  unmounts: 0,
}));

vi.mock("@/modules/team/pages/team-thread-page", () => ({
  TeamThreadPage: ({ renderChat }: { renderChat: () => ReactNode }) => {
    teamHistoryRender();
    return renderChat();
  },
}));

const globalListeners = vi.hoisted(
  () => new Map<string, Set<GlobalEventObserver>>(),
);
vi.mock("@/shared/api/global-events", () => ({
  registerCoreConnectionRecovery: () => () => {},
  subscribeGlobalEvents: (
    topic: string,
    _resource: unknown,
    observer: GlobalEventObserver,
  ) => {
    const listeners = globalListeners.get(topic) ?? new Set();
    listeners.add(observer);
    globalListeners.set(topic, listeners);
    return () => listeners.delete(observer);
  },
}));
vi.mock("@/modules/workspaceattention", () => ({
  useWorkspaceAttention: () => ({
    hasAction: false,
    hasUnread: useQuery({
      queryKey: ["test-bell-unread"],
      queryFn: () => false,
      initialData: false,
      staleTime: Infinity,
    }).data,
    synced: true,
  }),
  useExecutorAttention: () => executorAttentionFixture,
  AttentionBell: ({
    active,
    hasUnread,
    onOpen,
  }: {
    active?: boolean;
    hasUnread: boolean;
    onOpen: () => void;
  }) => (
    <button
      data-unread={hasUnread}
      aria-label="通知，打开任务看板"
      aria-current={active ? "page" : undefined}
      onClick={() => onOpen()}
    />
  ),
}));
vi.mock("@/modules/chat/pages/team-chat-page", () => ({
  TeamChatPageContent: () => <div>团队历史内容</div>,
}));

vi.mock("@/modules/chat/pages/chat-page", () => ({
  ChatPageContent: ({ chatId }: { chatId?: string }) => (
    <div>{chatId ? `聊天内容 ${chatId}` : "聊天入口"}</div>
  ),
}));

vi.mock("@/modules/im", () => ({
  IMPage: () => <h1>IM 平台列表</h1>,
  useIMConnections: () => ({
    data: { resources: [{ id: "one", name: "飞书连接", platform: "feishu" }] },
  }),
  IMConnectionDetailPage: ({
    connectionId,
    initialBindingId,
    onBack,
  }: {
    connectionId: string;
    initialBindingId?: string;
    onBack: () => void;
  }) => {
    const [draft, setDraft] = useState("");
    useSettingsDraftGuard({ dirty: Boolean(draft) });
    return (
      <section aria-label="IM 连接详情">
        <p>
          {connectionId}/{initialBindingId}
        </p>
        <input
          aria-label="IM配置草稿"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
        />
        <button onClick={onBack}>关闭连接</button>
      </section>
    );
  },
}));

// Shell 集成保留真实路由与项目面板，主会话的消息流由聊天集成测试覆盖。
vi.mock("@/modules/chat/pages/main-conversation-page", () => ({
  MainConversationPage: () => {
    const { subjectId } = useParams();
    const { renderPartnerSettings: Settings } =
      useOutletContext<AppRouteSceneProps["outletContext"]>();
    const location = useLocation();
    return (
      <>
        <output data-testid="project-scene-search">{location.search}</output>
        {Settings &&
          subjectId &&
          new URLSearchParams(location.search).get("partnerSettings") ===
            "projects" && (
            <Settings
              wakerId={subjectId}
              title="项目"
              section="projects"
              onBack={() => {}}
            />
          )}
      </>
    );
  },
}));
vi.mock("@/modules/project/api/project-queries", () => ({
  getProjectOptions: () => ({
    queryKey: ["project", "desk"],
    queryFn: async () => ({
      id: "desk",
      name: "Research Desk",
      available: true,
      sources: [],
    }),
  }),
  listProjectsOptions: () => ({
    queryKey: ["project-list"],
    queryFn: async () => ({
      resources: [{ id: "desk", name: "Research Desk", available: true }],
      total: 1,
    }),
  }),
  projectCatalogOptions: (search: string) => ({
    queryKey: ["project-catalog", search],
    initialPageParam: 1,
    getNextPageParam: () => undefined,
    queryFn: async () => ({
      resources: [
        { id: "desk", name: "Research Desk", available: true, selected: true },
      ],
      totalSize: 1,
    }),
  }),
  setTeamProjectSelectionMutation: () => ({ mutationFn: async () => ({}) }),
  setPartnerProjectSelectionMutation: () => ({ mutationFn: async () => ({}) }),
  listProjectsQueryKey: () => ["project-list"],
  deleteProjectMutation: () => ({ mutationFn: async () => ({}) }),
}));
vi.mock("@/modules/project/components/project-form-dialog", () => ({
  ProjectFormDialog: function ProjectFormDialogStateProbe() {
    const location = useLocation();
    return (
      <output data-testid="project-scene-navigation-state">
        {JSON.stringify(location.state)}
      </output>
    );
  },
}));
vi.mock("@/modules/project/components/project-delete-dialog", () => ({
  ProjectDeleteDialog: () => null,
}));
vi.mock("@/modules/plugin/api/plugin-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof PluginQueries>()),
  getPluginSkillOptions: () => ({
    queryKey: ["state-plugin-skill"],
    queryFn: async () => ({
      skill: { key: "guide", name: "操作指南" },
      content: "# 使用指南",
      resources: [],
      version: { id: "pinned" },
    }),
  }),
  getPluginOptions: () => ({
    queryKey: ["state-plugin"],
    queryFn: async () => ({
      plugin: { id: "p", name: "办公" },
      versions: [{ id: "pinned", package: { manifest: { name: "office" } } }],
    }),
  }),
}));

const storage = new Map<string, string>();

const latestChatFixture = vi.hoisted(() => ({
  historyBlocked: false,
  missingThread: false,
  missingChat: false,
  showPanelEntries: false,
  latestChatId: undefined as string | undefined,
  details: new Map<
    string,
    Promise<{ chat: { id: string; wakerId: string; title: string } }>
  >(),
  detailRequests: new Map<string, number>(),
  threadTitles: new Map<string, string>(),
  resolvedEntryOwner: undefined as string | undefined,
}));

vi.mock("@/modules/chat", () => ({
  listChatsOptions: ({
    query,
  }: {
    query: { wakerId: string; limit: number };
  }) => ({
    queryKey: ["chats", "latest", query.wakerId],
    queryFn: async () => {
      if (query.limit !== 1) throw new Error("最近会话只请求一条");
      return {
        resources: [
          {
            id: latestChatFixture.latestChatId ?? `${query.wakerId}-latest`,
            title: "最新会话",
            wakerId: query.wakerId,
          },
        ],
      };
    },
  }),
  nativeChatListInfiniteOptions: () => ({
    queryKey: ["chats", "list", { chatMode: "cli" }],
    initialPageParam: undefined,
    getNextPageParam: () => undefined,
    queryFn: async () => ({ resources: [] }),
  }),
  chatListInfiniteOptions: (wakerId: string) => ({
    getNextPageParam: () => undefined,
    initialPageParam: undefined,
    queryFn: async () => {
      if (latestChatFixture.historyBlocked) await new Promise(() => {});
      return {
        resources: [
          {
            id: `${wakerId}-latest`,
            title: `${wakerId} 最新会话`,
            wakerId,
          },
        ],
      };
    },
    queryKey: ["chats", "list", wakerId],
  }),
  getChatOptions: ({ path }: { path: { chatId: string } }) => ({
    queryKey: ["chat", path.chatId],
    queryFn: async () => {
      latestChatFixture.detailRequests.set(
        path.chatId,
        (latestChatFixture.detailRequests.get(path.chatId) ?? 0) + 1,
      );
      const delayed = latestChatFixture.details.get(path.chatId);
      if (delayed) return delayed;
      return {
        chat: latestChatFixture.missingChat
          ? undefined
          : {
              id: path.chatId,
              title: `会话 ${path.chatId}`,
              wakerId:
                path.chatId.includes("waker-2") || path.chatId === "bare-b"
                  ? "waker-2"
                  : "waker-1",
            },
      };
    },
  }),
}));

vi.mock("@/shared/ui/sonner", () => ({
  Toaster: () => {
    shellChromeRender();
    return <div aria-label="通知容器" />;
  },
}));

vi.mock("@/shared/theme", () => ({
  useTheme: () => ({ mode: "system", setMode: vi.fn() }),
}));

vi.mock("@/modules/waker", async (importOriginal) => ({
  ...(await importOriginal<typeof WakerModule>()),
  listWakersOptions: () => ({
    queryKey: ["wakers"],
    queryFn: async () => ({
      resources: [
        {
          activityState: railActivityFixture.waker,
          id: "waker-1",
          name: "伙伴一",
          roleName: "项目管理员",
        },
        { id: "waker-2", name: "伙伴二" },
      ],
    }),
  }),
}));

vi.mock("@/modules/team/api/channel-queries", () => ({
  getChannelOptions: ({ path }: { path: { channelId: string } }) => ({
    queryKey: ["channel", path.channelId],
    queryFn: async () => ({
      channel:
        path.channelId === "gone"
          ? undefined
          : {
              id: path.channelId,
              leadWakerId: "waker-1",
              name: "团队一",
            },
      members: [
        { waker: { id: "waker-1", name: "伙伴一" } },
        { waker: { id: "waker-2", name: "伙伴二" } },
      ],
    }),
  }),
  getChannelThreadOptions: ({
    path,
  }: {
    path: { channelId: string; threadId: string };
  }) => ({
    queryKey: ["channel-thread", path.channelId, path.threadId],
    queryFn: async () => ({
      members: [
        {
          chatId: "lead-chat",
          displayName: "伙伴一",
          isLead: true,
          position: 0,
          wakerId: "waker-1",
        },
        {
          chatId: "member-chat",
          displayName: "伙伴二",
          position: 1,
          wakerId: "waker-2",
        },
      ],
      thread: latestChatFixture.missingThread
        ? undefined
        : {
            id: path.threadId,
            title: latestChatFixture.threadTitles.get(
              `${path.channelId}:${path.threadId}`,
            ),
            leadChatId: "lead-chat",
            leadWakerId: "waker-1",
          },
    }),
  }),
  teamChannelsInfiniteOptions: () => ({
    getNextPageParam: () => undefined,
    initialPageParam: 1,
    queryFn: async () => ({
      resources: [
        {
          activityState: railActivityFixture.team,
          channel: { id: "team-1", name: "团队一" },
          members: [
            { waker: { id: "waker-1", name: "伙伴一" } },
            { waker: { id: "waker-2", name: "伙伴二" } },
          ],
        },
        {
          activityState: "idle",
          channel: { id: "team-2", name: "团队二" },
          members: [],
        },
      ],
    }),
    queryKey: ["channels"],
  }),
  teamThreadsInfiniteOptions: (channelId: string) => ({
    getNextPageParam: () => undefined,
    initialPageParam: 1,
    queryFn: async () => ({
      resources: [
        {
          id: `${channelId}-latest`,
          title: `${channelId} 最新会话`,
        },
      ],
    }),
    queryKey: ["channel-threads", channelId],
  }),
}));

vi.mock("./partner-navigation-layout", async () => {
  const { SceneChromeHost, SceneChromePortalProvider } =
    await import("@/shared/ui/scene-chrome-portal");
  const { AppModuleRail } = await import("./app-module-rail");
  const { ChatPanelContext, useChatPanelNavigation } =
    await import("./use-chat-panel-navigation");
  function ChatEntries() {
    const { openChatLink } = useChatPanelNavigation();
    return (
      <>
        <button
          onClick={(event) =>
            openChatLink(event, "/teams/team-1/threads/panel-thread")
          }
        >
          从任务打开团队会话
        </button>
        <button
          onClick={(event) =>
            openChatLink(event, "/chats/waker-2-panel-chat?wakerId=waker-2")
          }
        >
          从搜索打开伙伴二会话
        </button>
      </>
    );
  }
  return {
    PartnerNavigationLayout: ({
      children,
      chatPanelOwner,
      notificationBell,
      renderTitlebar,
      sidebarToolbar,
      preferences,
      settingsOpen,
      settingsSidebar,
      onManageEntities,
      onOpenPartnerDetail,
      onNavigateModule,
      onPreferencesChange,
      moduleSidebar,
      onSelectPartner,
      onSelectTeam,
      selectedPartnerId,
      channels,
      wakers,
    }: {
      channels: Array<{
        activityState?: "idle" | "running" | "waiting";
        channel?: { id?: string; name?: string };
      }>;
      children: ReactNode;
      chatPanelOwner?: ChatPanelOwner;
      notificationBell?: ReactNode;
      renderTitlebar?: (navigationToggle: ReactNode) => ReactNode;
      sidebarToolbar?: ReactNode;
      preferences: PartnerNavigationPreferences;
      onPreferencesChange: Dispatch<
        SetStateAction<PartnerNavigationPreferences>
      >;
      settingsOpen: boolean;
      settingsSidebar?: ReactNode;
      onManageEntities: (mode: "team" | "waker") => void;
      onOpenPartnerDetail: (partnerId: string) => void;
      onNavigateModule: (id: AppModuleId) => void;
      moduleSidebar?: ReactNode;
      onSelectPartner: (partnerId: string) => void;
      onSelectTeam: (channelId: string) => void;
      selectedPartnerId: string;
      wakers: Array<{
        activityState?: "idle" | "running" | "waiting";
        id: string;
        name: string;
      }>;
    }) => (
      <SceneChromePortalProvider>
        <div data-app-sidebar-toolbar>
          {notificationBell}
          {sidebarToolbar}
        </div>
        <SceneChromeHost>{renderTitlebar?.(null)}</SceneChromeHost>
        <AppModuleRail
          activeModule={settingsOpen ? "settings" : "partners"}
          onNavigate={onNavigateModule}
        />
        <output data-testid="sidebar-collapsed">
          {String(preferences.globalSidebarCollapsed)}
        </output>
        <div>
          <nav aria-label="伙伴头像栏">
            {wakers.map((waker) => (
              <button
                key={waker.id}
                type="button"
                aria-current={
                  waker.id === selectedPartnerId ? "page" : undefined
                }
                data-activity-state={waker.activityState ?? "idle"}
                onClick={() => onSelectPartner(waker.id)}
              >
                {waker.name}
              </button>
            ))}
            {wakers.map((waker) => (
              <button
                key={`manage:${waker.id}`}
                type="button"
                onClick={() => onOpenPartnerDetail(waker.id)}
              >
                管理{waker.name}
              </button>
            ))}
            {channels.map((channel) => (
              <button
                key={channel.channel?.id}
                type="button"
                data-activity-state={channel.activityState ?? "idle"}
                onClick={() => onSelectTeam(channel.channel?.id ?? "")}
              >
                {channel.channel?.name}
              </button>
            ))}
            <button type="button" onClick={() => onManageEntities("waker")}>
              新建伙伴
            </button>
          </nav>
          {latestChatFixture.showPanelEntries && (
            <ChatPanelContext.Provider value={chatPanelOwner}>
              <ChatEntries />
              {(
                [
                  ["conversations", "切到任务视图"],
                  ["partners", "切到伙伴视图"],
                ] as const
              ).map(([view, label]) => (
                <button
                  key={view}
                  type="button"
                  onClick={() =>
                    onPreferencesChange((current) => ({
                      ...current,
                      conversationSidebarView: view,
                    }))
                  }
                >
                  {label}
                </button>
              ))}
            </ChatPanelContext.Provider>
          )}
          {settingsSidebar}
          {moduleSidebar}
          {children}
        </div>
      </SceneChromePortalProvider>
    ),
  };
});

function LocationView() {
  const location = useLocation();
  const navigate = useNavigate();
  const outlet = useOutletContext<{
    chatRightPanel?: string;
    setChatRightPanel: (panel?: "workspace") => void;
  }>();
  const teamThread = /^\/teams\/([^/]+)\/threads\/([^/]+)$/.exec(
    location.pathname,
  );
  const workspaceScopeKey = teamThread
    ? `team:${teamThread[1]}:${teamThread[2]}`
    : "app-shell-test";
  const scenes = useAppSceneWorkspace();
  const workspace = useSceneWorkspace(workspaceScopeKey);
  const [fileOpen, setFileOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState(false);
  const fixtureChannelId = teamThread?.[1];
  const fixtureChatId = /^\/chats\/([^/]+)$/.exec(location.pathname)?.[1];
  const detailQuery = useQuery({
    ...getChatOptions({ path: { chatId: fixtureChatId ?? "pending" } }),
    enabled: Boolean(fixtureChatId),
  });
  const fixtureOwner =
    detailQuery.data?.chat?.wakerId ??
    new URLSearchParams(location.search).get("wakerId") ??
    (!fixtureChatId ? latestChatFixture.resolvedEntryOwner : undefined);
  useEffect(() => {
    if (
      !/^\/(?:chats\/[^/]+|chat)?$/.test(location.pathname) &&
      !fixtureChannelId
    )
      return;
    scenes.syncWorkspace({
      chatOwner: fixtureChannelId
        ? { kind: "team", id: fixtureChannelId }
        : fixtureOwner
          ? { kind: "waker", id: fixtureOwner }
          : undefined,
      ownerTabId: scenes.routeSceneId,
      ownerHref: `${location.pathname}${location.search}`,
      primaryWorkspaceTabId: "primary",
      activeWorkspaceTabId: selectedFile ? "test-file" : "primary",
      onClose: () => {
        setFileOpen(false);
        setSelectedFile(false);
      },
      onSelect: (id) => setSelectedFile(id === "test-file"),
      tabs: [
        { id: "primary", label: "对话" },
        ...(fileOpen
          ? [{ id: "test-file", label: "同会话文件", closeable: true }]
          : []),
      ],
    });
  }, [
    fileOpen,
    selectedFile,
    fixtureOwner,
    location.pathname,
    location.search,
    scenes,
    fixtureChannelId,
  ]);
  const activeTab = workspace.snapshot.tabs.find(
    (tab) => tab.id === workspace.snapshot.activeTabId,
  );
  return (
    <div>
      {`${location.pathname}${location.search}`}
      {new URLSearchParams(location.search).has("draftId") ? (
        <textarea aria-label="未发送消息" />
      ) : null}
      <button
        type="button"
        onClick={() => {
          setFileOpen(true);
          setSelectedFile(true);
        }}
      >
        打开同会话文件
      </button>
      {fileOpen && !teamThread ? (
        <button
          role="tab"
          aria-selected={selectedFile}
          onClick={() =>
            scenes.dispatch({
              type: "select",
              tabId: `workspace:${scenes.routeSceneId}:test-file`,
            })
          }
        >
          同会话文件
        </button>
      ) : null}
      <span data-testid="right-panel-state">
        {outlet.chatRightPanel ?? "closed"}
      </span>
      <span data-testid="active-workspace-tab">
        {activeTab?.kind ?? "chat"}
      </span>
      <button type="button" onClick={() => navigate("/wakers/waker-1/memory")}>
        前往记忆
      </button>
      <button type="button" onClick={() => navigate("/wakers/waker-1/skills")}>
        前往技能
      </button>
      <button
        type="button"
        onClick={() => navigate("/chats/chat-b?wakerId=waker-1")}
      >
        前往会话 B
      </button>
    </div>
  );
}

function ChatLifecycleView() {
  const navigate = useNavigate();
  const { routeSceneId } = useAppSceneWorkspace();
  useEffect(() => {
    sceneLifecycle.mounts += 1;
    return () => {
      sceneLifecycle.unmounts += 1;
    };
  }, []);
  return (
    <div>
      <span>保留中的 Chat Scene</span>
      <span data-testid="route-scene-scope">{routeSceneId}</span>
      <button type="button" onClick={() => navigate("/wakers/waker-1/memory")}>
        打开资源 Scene
      </button>
    </div>
  );
}

function ResourceLifecycleView() {
  const { routeSceneId } = useAppSceneWorkspace();
  return (
    <div>
      资源 Scene
      <span data-testid="route-scene-scope">{routeSceneId}</span>
    </div>
  );
}

function activeRouteScene() {
  const scene = document.querySelector<HTMLElement>(
    '[data-route-scene-active="true"]',
  );
  if (!scene) throw new Error("未找到激活的 Route Scene");
  return scene;
}

function TestRouteScene({ location, outletContext }: AppRouteSceneProps) {
  routeSceneRender(location);
  if (location === "/wakers/new")
    return (
      <ProductionRouteScene location={location} outletContext={outletContext} />
    );
  return (
    <Routes location={location}>
      <Route element={<Outlet context={outletContext} />}>
        <Route path="*" element={<LocationView />} />
      </Route>
    </Routes>
  );
}

function TestTeamRouteScene({ location, outletContext }: AppRouteSceneProps) {
  return (
    <Routes location={location}>
      <Route element={<Outlet context={outletContext} />}>
        <Route path="teams/:channelId" element={<TeamThreadPage />}>
          <Route index element={<></>} />
          <Route path="threads/:threadId" element={<></>} />
        </Route>
        <Route path="*" element={<LocationView />} />
      </Route>
    </Routes>
  );
}

function TestLifecycleRouteScene({
  location,
  outletContext,
}: AppRouteSceneProps) {
  return (
    <Routes location={location}>
      <Route element={<Outlet context={outletContext} />}>
        <Route path="chats/:chatId" element={<ChatLifecycleView />} />
        <Route
          path="wakers/:wakerId/memory"
          element={<ResourceLifecycleView />}
        />
      </Route>
    </Routes>
  );
}

function renderDataShell(
  initialEntry: string,
  routeScene: typeof TestRouteScene,
  queryClient: QueryClient,
) {
  const router = createMemoryRouter(
    [{ path: "*", element: <AppShell routeScene={routeScene} /> }],
    { initialEntries: [initialEntry] },
  );
  return {
    router,
    ...render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  };
}

function renderShell(
  initialEntry = "/chats/chat-a?wakerId=waker-1",
  withTeamPage = false,
  providedQueryClient?: QueryClient,
) {
  const queryClient =
    providedQueryClient ??
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

  if (withTeamPage)
    return renderDataShell(initialEntry, TestTeamRouteScene, queryClient);

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <Routes>
          <Route path="*" element={<AppShell routeScene={TestRouteScene} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function StatefulProductionScene(props: AppRouteSceneProps) {
  if (
    props.location.startsWith("/resources?") ||
    props.location === "/resources"
  )
    return <TestRouteScene {...props} />;
  return <ProductionRouteScene {...props} />;
}
function SceneStateControls() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <output data-testid="state-route">
        {location.pathname}
        {location.search}
      </output>
      <button
        onClick={() =>
          navigate("/resources/plugins/p/skills/guide?version=pinned", {
            state: {
              resourceBack:
                "/resources?category=skills&search=desk&source=plugin",
            },
          })
        }
      >
        打开资源技能详情
      </button>
      <button onClick={() => navigate(-1)}>浏览器返回</button>
    </>
  );
}
function renderStatefulProductionShell() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/wakers/waker-1/projects?search=desk"]}>
        <SceneStateControls />
        <AppShell routeScene={StatefulProductionScene} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function renderLifecycleShell() {
  latestChatFixture.latestChatId = "chat-a";
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: <AppShell routeScene={TestLifecycleRouteScene} />,
      },
    ],
    { initialEntries: ["/chats/chat-a?wakerId=waker-1"] },
  );
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

describe("AppShell 伙伴导航", () => {
  beforeEach(() => {
    vi.useRealTimers();
    storage.clear();
    latestChatFixture.historyBlocked = false;
    latestChatFixture.missingThread = false;
    latestChatFixture.missingChat = false;
    latestChatFixture.showPanelEntries = false;
    latestChatFixture.latestChatId = undefined;
    latestChatFixture.details.clear();
    latestChatFixture.detailRequests.clear();
    latestChatFixture.threadTitles.clear();
    latestChatFixture.resolvedEntryOwner = undefined;
    teamHistoryRender.mockClear();
    executorAttentionFixture.clear();
    railActivityFixture.team = "running";
    railActivityFixture.waker = "running";
    sceneLifecycle.mounts = 0;
    sceneLifecycle.unmounts = 0;
    Object.defineProperty(window, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        removeItem: (key: string) => storage.delete(key),
        setItem: (key: string, value: string) => storage.set(key, value),
      },
    });
  });

  it("透明开启时真实 Shell 最外层不再用实色 Canvas 挡住原生材质", () => {
    const previous = document.documentElement.dataset.windowTransparent;
    const style = document.createElement("style");
    style.textContent = `.bg-canvas { background: rgb(255, 255, 255); }\n${glassStyles}`;
    document.head.append(style);
    try {
      document.documentElement.dataset.windowTransparent = "false";
      const view = renderShell();
      const root = view.container.querySelector<HTMLElement>(
        "[data-app-shell-root]",
      );
      if (!root) throw new Error("App shell root was not mounted");
      expect(getComputedStyle(root).backgroundColor).toBe("rgb(255, 255, 255)");
      document.documentElement.dataset.windowTransparent = "true";
      expect(getComputedStyle(root).backgroundColor).toBe("rgba(0, 0, 0, 0)");
    } finally {
      style.remove();
      if (previous === undefined)
        delete document.documentElement.dataset.windowTransparent;
      else document.documentElement.dataset.windowTransparent = previous;
    }
  });

  it("铃铛的未读变化只更新铃铛，不重新渲染工作台", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderShell("/chats/chat-a?wakerId=waker-1", false, client);
    await findContent({ name: "会话 chat-a" });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    const bell = screen.getByRole("button", { name: "通知，打开任务看板" });
    expect(bell).toHaveAttribute("data-unread", "false");
    shellChromeRender.mockClear();
    act(() => {
      client.setQueryData(["test-bell-unread"], true);
    });
    await waitFor(() => expect(bell).toHaveAttribute("data-unread", "true"));
    expect(shellChromeRender).not.toHaveBeenCalled();
  });

  it("聊天执行字段更新不唤醒只消费导航元数据的 Shell，标题更新仍即时生效", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderShell("/chats/chat-a?wakerId=waker-1", false, client);
    await findContent({ name: "会话 chat-a" });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    shellChromeRender.mockClear();
    await act(async () => {
      client.setQueryData<GetChatResponse>(
        getChatOptions({ path: { chatId: "chat-a" } }).queryKey,
        (data) => ({
          ...data,
          chat: {
            ...data?.chat,
            latestSequence: 123,
            activeExecutionId: "execution-new",
          },
        }),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(shellChromeRender).not.toHaveBeenCalled();
    routeSceneRender.mockClear();
    await act(async () => {
      client.setQueryData<GetChatResponse>(
        getChatOptions({ path: { chatId: "chat-a" } }).queryKey,
        (data) => ({
          ...data,
          chat: { ...data?.chat, title: "更新的真实标题" },
        }),
      );
    });
    expect(await findContent({ name: "更新的真实标题" })).toBeVisible();
    expect(routeSceneRender).not.toHaveBeenCalled();
  });

  it("团队 Thread 成员变化不唤醒 Shell，标题变化仍更新标签", async () => {
    latestChatFixture.threadTitles.set("team-1:thread-1", "团队讨论");
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const key = ["channel-thread", "team-1", "thread-1"];
    client.setQueryData<GetChannelThreadResponse>(key, {
      thread: { id: "thread-1", title: "团队讨论", leadChatId: "lead-chat" },
    });
    renderShell("/teams/team-1/threads/thread-1", false, client);
    await findContent({ name: "团队讨论" });
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    shellChromeRender.mockClear();
    await act(async () => {
      client.setQueryData<GetChannelThreadResponse>(key, (data) => ({
        ...data,
        members: [{ wakerId: "new-member", chatId: "new-chat" }],
      }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(shellChromeRender).not.toHaveBeenCalled();
    await act(async () => {
      client.setQueryData<GetChannelThreadResponse>(key, (data) => ({
        ...data,
        thread: { ...data?.thread, title: "更新的团队标题" },
      }));
    });
    expect(await findContent({ name: "更新的团队标题" })).toBeVisible();
  });

  it("普通对话直达时在同一行首位固定伙伴，点击加号仅新建该伙伴的普通对话", async () => {
    const user = userEvent.setup();
    renderShell("/chats/waker-2-chat?wakerId=waker-2");
    const main = await findContent({ name: "伙伴二" });
    expect(allContents()[0]).toBe(main);
    expect(main).not.toHaveTextContent("伙伴二");
    expect(main).toHaveAccessibleDescription("主会话");
    expect(screen.queryByRole("button", { name: "关闭 伙伴二" })).toBeNull();
    fireEvent.contextMenu(main);
    expect(screen.queryByRole("menu")).toBeNull();
    await user.click(screen.getByRole("tab", { selected: true }));
    await user.keyboard("{Home}");
    expect(main).toHaveFocus();
    expect(activeRouteScene()).toHaveTextContent("/chat/main/waker/waker-2");
    expect(main).toHaveAttribute("aria-selected", "true");
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(activeRouteScene()).toHaveTextContent(
      /\/chat\?draftId=.+wakerId=waker-2/,
    );
    expect(main).toHaveAttribute("aria-selected", "false");
    expect(allContents()[0]).toBe(main);
    await user.click(main);
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(allContents({ name: "新会话" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "新建团队对话" })).toBeNull();
  });

  it("切到任务时收起固定主会话，切回伙伴时恢复同一页签", async () => {
    latestChatFixture.showPanelEntries = true;
    const user = userEvent.setup();
    renderShell("/chats/waker-2-chat?wakerId=waker-2");
    const main = await findContent({ name: "伙伴二" });
    const fixed = main.closest("[data-fixed]");
    const ordinary = screen.getByRole("tab", { selected: true });
    const route = activeRouteScene().textContent;

    await user.click(screen.getByRole("button", { name: "切到任务视图" }));
    expect(fixed).toHaveAttribute("data-collapsed");
    expect(fixed).toHaveAttribute("inert");
    expect(queryContent({ name: "伙伴二" })).toBeNull();
    expect(screen.getByRole("tab", { selected: true })).toBe(ordinary);
    await user.click(ordinary);
    await user.keyboard("{Home}");
    expect(ordinary).toHaveFocus();
    expect(activeRouteScene().textContent).toBe(route);

    await user.click(screen.getByRole("button", { name: "切到伙伴视图" }));
    expect(getContent({ name: "伙伴二" })).toBe(main);
    expect(fixed).not.toHaveAttribute("data-collapsed");
    expect(fixed).not.toHaveAttribute("inert");
    expect(screen.getByRole("tab", { selected: true })).toBe(ordinary);

    await user.click(main);
    await user.click(screen.getByRole("button", { name: "切到任务视图" }));
    expect(queryContent({ name: "伙伴二" })).toBeNull();
    expect(activeRouteScene()).toHaveTextContent("/chat/main/waker/waker-2");
    expect(ordinary).toHaveAttribute("tabindex", "0");
    await user.click(screen.getByRole("button", { name: "切到伙伴视图" }));
    expect(getContent({ name: "伙伴二" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("任务和搜索会话加入当前页签栏，主动选择伙伴才切换分组", async () => {
    latestChatFixture.showPanelEntries = true;
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData<GetChannelThreadResponse>(
      ["channel-thread", "team-1", "panel-thread"],
      {
        thread: { id: "panel-thread", title: "团队任务" },
      },
    );
    const { router } = renderDataShell(
      "/chats/panel-a?wakerId=waker-1",
      TestRouteScene,
      client,
    );
    const main = await findContent({ name: "伙伴一" });
    await findContent({ name: "会话 panel-a" });

    await user.click(
      screen.getByRole("button", { name: "从任务打开团队会话" }),
    );
    expect(await findContent({ name: "团队任务" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(getContent({ name: "伙伴一" })).toBe(main);
    expect(getContent({ name: "会话 panel-a" })).toBeVisible();
    expect(router.state.location.pathname).toBe(
      "/teams/team-1/threads/panel-thread",
    );

    await user.click(
      screen.getByRole("button", { name: "从搜索打开伙伴二会话" }),
    );
    const result = await findContent({ name: "会话 waker-2-panel-chat" });
    expect(result).toHaveAttribute("aria-selected", "true");
    expect(getContent({ name: "团队任务" })).toBeVisible();
    expect(getContent({ name: "伙伴一" })).toBe(main);
    expect(router.state.location.pathname).toBe("/chats/waker-2-panel-chat");
    await user.click(
      screen.getByRole("button", { name: "从搜索打开伙伴二会话" }),
    );
    expect(allContents({ name: "会话 waker-2-panel-chat" })).toEqual([result]);

    await user.click(getContent({ name: "团队任务" }));
    await act(async () => router.navigate(-1));
    expect(getContent({ name: "会话 waker-2-panel-chat" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(getContent({ name: "伙伴一" })).toBe(main);
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(
      new URLSearchParams(router.state.location.search).get("wakerId"),
    ).toBe("waker-1");

    const identities = within(
      screen.getByRole("navigation", { name: "伙伴头像栏" }),
    );
    await user.click(identities.getByRole("button", { name: "伙伴二" }));
    expect(await findContent({ name: "伙伴二" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(queryContent({ name: "团队任务" })).toBeNull();
    expect(queryContent({ name: "会话 panel-a" })).toBeNull();
    await user.click(identities.getByRole("button", { name: "伙伴一" }));
    expect(await findContent({ name: "团队任务" })).toBeVisible();
    await user.click(getContent({ name: "会话 waker-2-panel-chat" }));
    expect(getContent({ name: "伙伴一" })).toBeVisible();
    await user.click(closeContent("会话 waker-2-panel-chat"));
    expect(getContent({ name: "伙伴一" })).toBeVisible();
    expect(queryContent({ name: "会话 waker-2-panel-chat" })).toBeNull();
  });

  it("暂时读取失败时保留固定伙伴，主会话确认已删除后关闭普通对话不会重建它", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderShell("/chats/chat-a?wakerId=waker-1", false, client);
    await findContent({ name: "伙伴一" });
    const { queryKey } = mainConversationOptions({
      subjectType: "waker",
      subjectId: "waker-1",
    });
    const fail = (status: number) =>
      act(async () => {
        await client
          .fetchQuery({
            queryKey,
            retry: false,
            queryFn: async () => {
              throw new ApiError("读取失败", "READ_FAILED", status);
            },
          })
          .catch(() => {});
      });
    await fail(503);
    expect(getContent({ name: "伙伴一" })).toBeVisible();
    await fail(404);
    expect(queryContent({ name: "伙伴一" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新建会话" })).toBeNull();
    await userEvent.setup().click(closeContent("会话 chat-a"));
    expect(screen.getByRole("region", { name: "欢迎页" })).toBeVisible();
    expect(
      document.querySelector('[data-route-scene-id="main:waker:waker-1"]'),
    ).toBeNull();
  });

  it("当前主会话确认缺失后显示资源插画并可关闭该页", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    renderShell("/chat/main/waker/waker-1", false, client);
    await findContent({ name: "伙伴一" });
    const { queryKey } = mainConversationOptions({
      subjectType: "waker",
      subjectId: "waker-1",
    });
    await act(async () => {
      await expect(
        client.fetchQuery({
          queryKey,
          queryFn: async () => {
            throw new ApiError("会话已删除", "READ_FAILED", 404);
          },
        }),
      ).rejects.toMatchObject({ status: 404 });
    });
    const missing = await screen.findByRole("region", { name: "资源已不可用" });
    expect(missing.querySelector("img")).toHaveAttribute(
      "src",
      expect.stringContaining("resource-unavailable.webp"),
    );
    expect(
      screen.queryByRole("button", { name: "工作区" }),
    ).not.toBeInTheDocument();
    await userEvent
      .setup()
      .click(within(missing).getByRole("button", { name: "关闭此页" }));
    expect(screen.getByRole("region", { name: "欢迎页" })).toBeVisible();
  });

  it("聊天入口确认没有伙伴时显示插画和新建伙伴入口", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    client.setQueryData(["wakers"], { resources: [] });
    const { router } = renderDataShell(
      "/",
      (props) => <ProductionRouteScene {...props} />,
      client,
    );
    const empty = await screen.findByRole("region", { name: "还没有伙伴" });
    expect(empty.querySelector("img")).toHaveAttribute(
      "src",
      expect.stringContaining("resource-unavailable.webp"),
    );
    await userEvent
      .setup()
      .click(within(empty).getByRole("link", { name: "新建伙伴" }));
    expect(router.state.location.pathname).toBe("/wakers/new");
  });

  it.each([
    { status: "待审批", requestKinds: ["approval"], unread: 2 },
    { status: "待回答", requestKinds: ["input"] },
    { status: "运行中", running: true },
    { status: "失败", failed: true },
    { status: "未读", unread: 2 },
  ])(
    "会话标签隐藏$status状态效果",
    async ({ requestKinds, running, failed, unread }) => {
      executorAttentionFixture.set("waker-1", {
        chats: [
          {
            work: { kind: "chat", id: "chat-a" },
            activity: running ? "running" : "idle",
            lastStatus: failed ? "failed" : undefined,
            requestKinds,
            unreadMessageCount: unread,
          },
        ],
      });
      renderShell();

      const tab = await screen.findByRole("tab", { name: /会话 chat-a/ });
      expect(tab.querySelector("[data-conversation-attention]")).toBeNull();
      expect(tab).not.toHaveAttribute("aria-description");
    },
  );

  it("伙伴和团队活动状态由统一资源事件刷新", async () => {
    renderShell();

    expect(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴一" }),
    ).toHaveAttribute("data-activity-state", "running");
    expect(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "团队一" },
      ),
    ).toHaveAttribute("data-activity-state", "running");

    railActivityFixture.team = "idle";
    railActivityFixture.waker = "idle";
    act(() => {
      for (const observer of globalListeners.get("entities") ?? [])
        observer.onEvent({
          protocolVersion: 1,
          epoch: "epoch",
          connectionId: "connection",
          deliverySequence: 1,
          topic: "entities",
          type: "entities.changed",
          resource: { kind: "global" },
          eventId: "event",
          payload: {},
        });
    });
    await waitFor(() => {
      expect(
        within(
          screen.getByRole("navigation", { name: "伙伴头像栏" }),
        ).getByRole("button", { name: "伙伴一" }),
      ).toHaveAttribute("data-activity-state", "idle");
      expect(
        within(
          screen.getByRole("navigation", { name: "伙伴头像栏" }),
        ).getByRole("button", { name: "团队一" }),
      ).toHaveAttribute("data-activity-state", "idle");
    });
  });

  it("伙伴活动变化只更新伙伴摘要，保留团队列表的缓存", async () => {
    renderShell();
    expect(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴一" }),
    ).toHaveAttribute("data-activity-state", "running");
    expect(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "团队一" },
      ),
    ).toHaveAttribute("data-activity-state", "running");
    railActivityFixture.waker = "idle";
    railActivityFixture.team = "idle";
    act(() => {
      for (const observer of globalListeners.get("entities") ?? [])
        observer.onEvent({
          protocolVersion: 1,
          epoch: "epoch",
          connectionId: "connection",
          deliverySequence: 1,
          topic: "entities",
          type: "entities.activity.changed",
          resource: { kind: "waker", id: "waker-1" },
          eventId: "activity",
          payload: {},
        });
    });
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("navigation", { name: "伙伴头像栏" }),
        ).getByRole("button", { name: "伙伴一" }),
      ).toHaveAttribute("data-activity-state", "idle"),
    );
    expect(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "团队一" },
      ),
    ).toHaveAttribute("data-activity-state", "running");
  });

  it("伙伴详情从列表行菜单打开，不再占用右上角入口", async () => {
    const user = userEvent.setup();
    renderShell("/chat?wakerId=waker-1");

    expect(
      screen.queryByRole("button", { name: "打开伙伴一详情" }),
    ).not.toBeInTheDocument();

    await user.click(await screen.findByRole("button", { name: "管理伙伴一" }));

    expect(screen.getByText("/wakers/waker-1")).toBeInTheDocument();
    expect(activeRouteScene()).toHaveAttribute(
      "data-route-scene-id",
      "waker:waker-1:overview",
    );
  });

  it("团队顶栏不再单独显示成员入口", async () => {
    renderShell("/teams/team-1/threads/thread-1");

    expect(screen.queryByRole("button", { name: /打开伙伴.*详情/ })).toBeNull();
    expect(await screen.findByRole("button", { name: "工作区" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "查看团队成员" })).toBeNull();
  });

  it("聊天页顶栏不再显示旧添加内容入口", async () => {
    renderShell();

    expect(await screen.findByRole("button", { name: "工作区" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "添加内容" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "任务列表" }),
    ).not.toBeInTheDocument();
  });

  it("伙伴聊天加号复用未发送的新会话，离开后仍复用", async () => {
    const user = userEvent.setup();
    const entry = "/chats/waker-2-chat?wakerId=waker-2";
    renderShell(entry);
    const savedTab = screen.getByRole("tab", { selected: true });
    await user.click(screen.getByRole("button", { name: "新建会话" }));

    const firstDraft = new URL(
      within(activeRouteScene()).getByText(/^\/chat\?/).firstChild
        ?.textContent ?? "",
      "https://bot.test",
    );
    const draftId = firstDraft.searchParams.get("draftId");
    expect(firstDraft.pathname).toBe("/chat");
    expect(firstDraft.searchParams.get("wakerId")).toBe("waker-2");
    expect(draftId).toBeTruthy();
    expect(screen.getByText(entry)).not.toBeVisible();

    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(within(activeRouteScene()).getByText(/^\/chat\?/)).toHaveTextContent(
      firstDraft.search,
    );
    await user.click(savedTab);
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(within(activeRouteScene()).getByText(/^\/chat\?/)).toHaveTextContent(
      firstDraft.search,
    );
  });

  it("团队聊天加号为每个独立草稿分配真实会话地址", async () => {
    const user = userEvent.setup();
    const teamMain = "/chat/main/team/team-1";
    const draftAddress = /^\/chat\/main\/team\/team-1\/[0-9a-f]{32}$/;
    renderShell(teamMain);

    await user.click(screen.getByRole("button", { name: "新建会话" }));
    const firstDraft =
      within(activeRouteScene()).getByText(draftAddress).firstChild
        ?.textContent;
    const firstTab = screen.getByRole("tab", { selected: true });
    expect(firstDraft).toMatch(draftAddress);

    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(
      within(activeRouteScene()).getByText(draftAddress).firstChild
        ?.textContent,
    ).not.toBe(firstDraft);

    await user.click(firstTab);
    expect(
      within(activeRouteScene()).getByText(draftAddress).firstChild
        ?.textContent,
    ).toBe(firstDraft);
  });

  it.each(["模块入口", "伙伴列表"])(
    "空白草稿经%s切回主会话后仍保留",
    async (entry) => {
      const user = userEvent.setup();
      renderShell("/chats/waker-2-chat?wakerId=waker-2");
      await user.click(screen.getByRole("button", { name: "新建会话" }));
      const original =
        activeRouteScene().textContent?.match(/draftId=([^&]+)/)?.[1];
      expect(original).toBeTruthy();
      if (entry === "模块入口") {
        await user.click(
          within(
            screen.getByRole("navigation", { name: "模块导航" }),
          ).getByRole("button", { name: "聊天" }),
        );
      } else {
        await user.click(
          within(
            screen.getByRole("navigation", { name: "伙伴头像栏" }),
          ).getByRole("button", { name: "伙伴二" }),
        );
      }
      await waitFor(() =>
        expect(activeRouteScene()).not.toHaveTextContent(original ?? "missing"),
      );
      await user.click(screen.getByRole("button", { name: "新建会话" }));
      expect(activeRouteScene()).toHaveTextContent(original ?? "missing");
      expect(screen.getAllByRole("tab", { name: "新会话" })).toHaveLength(1);
    },
  );

  it("空白草稿跨模块返回伙伴后仍复用同一个会话", async () => {
    const user = userEvent.setup();
    renderShell("/chats/waker-2-chat?wakerId=waker-2");
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    const original =
      activeRouteScene().textContent?.match(/draftId=([^&]+)/)?.[1];
    expect(original).toBeTruthy();
    await user.click(
      within(activeRouteScene()).getByRole("button", { name: "前往记忆" }),
    );
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴二" },
      ),
    );
    await waitFor(() =>
      expect(activeRouteScene()).toHaveTextContent("/chat/main/waker/waker-2"),
    );
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(activeRouteScene()).toHaveTextContent(original ?? "missing");
    expect(screen.getAllByRole("tab", { name: "新会话" })).toHaveLength(1);
  });

  it.each(["/", "/chat", "/chat?wakerId=waker-1"])(
    "从 %s 启动只显示主体主会话，切换伙伴不会带出普通草稿",
    async (entry) => {
      const user = userEvent.setup();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      });
      client.setQueryData(chatListInfiniteOptions("waker-1").queryKey, {
        pages: [{ resources: [{ id: "past", wakerId: "waker-1" }] }],
        pageParams: [undefined],
      });
      const { router } = renderDataShell(
        entry,
        (props) =>
          new Set(["/", "/chat"]).has(props.location.split("?")[0] ?? "") &&
          !props.location.includes("draftId=") ? (
            <ProductionRouteScene {...props} />
          ) : (
            <TestRouteScene {...props} />
          ),
        client,
      );
      await waitFor(() =>
        expect(router.state.location.pathname).toBe("/chat/main/waker/waker-1"),
      );
      await waitFor(() =>
        expect(allContents()).toEqual([getContent({ name: "伙伴一" })]),
      );
      await user.click(screen.getByRole("button", { name: "伙伴二" }));
      await waitFor(() =>
        expect(allContents()).toEqual([getContent({ name: "伙伴二" })]),
      );
      await user.click(screen.getByRole("button", { name: "新建会话" }));
      const draft = router.state.location.search;
      expect(new URLSearchParams(draft).get("draftId")).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "伙伴一" }));
      await waitFor(() =>
        expect(allContents()).toEqual([getContent({ name: "伙伴一" })]),
      );
      await user.click(screen.getByRole("button", { name: "伙伴二" }));
      expect(allContents()).toHaveLength(2);
      await user.click(getContent({ name: "新会话" }));
      expect(router.state.location.search).toBe(draft);
    },
  );

  it.each([
    {
      owner: "伙伴一",
      href: "/chat?draftId=partner-draft&wakerId=waker-1",
      menu: "资源库",
      destination: "/resources",
    },
    {
      owner: "团队一",
      href: "/teams/team-1?draftId=team-draft",
      menu: "通知，打开任务看板",
      destination: "/work-board",
    },
    {
      owner: "伙伴一",
      href: "/chat?draftId=partner-draft&wakerId=waker-1",
      menu: "资源库",
      destination: "/resources",
      alreadyOnDestination: true,
    },
  ])(
    "$owner 的历史查询晚到时保留原草稿与当前页面（$menu，已在目标页：$alreadyOnDestination）",
    async ({ owner, href, menu, destination, alreadyOnDestination }) => {
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const recent = deferred<{ resources: [] }>();
      const lookup =
        owner === "伙伴一"
          ? client.fetchQuery({
              ...listChatsOptions({ query: { wakerId: "waker-1", limit: 1 } }),
              queryFn: () => recent.promise,
            })
          : client.fetchInfiniteQuery({
              ...teamThreadsInfiniteOptions("team-1"),
              queryFn: () => recent.promise,
            });
      const { router } = renderDataShell(href, TestRouteScene, client);
      const draft = within(activeRouteScene()).getByRole("textbox", {
        name: "未发送消息",
      });
      fireEvent.change(draft, { target: { value: "保留这段草稿" } });
      const clickMenu = () =>
        fireEvent.click(screen.getByRole("button", { name: menu }));
      if (alreadyOnDestination) clickMenu();
      fireEvent.click(
        await within(
          screen.getByRole("navigation", { name: "伙伴头像栏" }),
        ).findByRole("button", { name: owner }),
      );
      clickMenu();
      expect(activeRouteScene()).toHaveTextContent(destination);

      await act(async () => {
        recent.resolve({ resources: [] });
        await lookup;
      });
      expect(router.state.location.pathname).toBe(destination);
      expect(activeRouteScene()).toHaveTextContent(destination);
      expect(draft).not.toBeVisible();

      await act(async () => router.navigate(href));
      expect(
        within(activeRouteScene()).getByRole("textbox", { name: "未发送消息" }),
      ).toBe(draft);
      expect(draft).toHaveValue("保留这段草稿");
    },
  );

  it("已完成的 Router 导航在 React 提交前也不会被迟到的会话查询覆盖", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const recent = deferred<ListChatsResponse>();
    const options = listChatsOptions({
      query: { wakerId: "waker-1", limit: 1 },
    });
    const lookup = client.fetchQuery({
      ...options,
      queryFn: () => recent.promise,
    });
    const { router } = renderDataShell(
      "/chat?draftId=partner-draft&wakerId=waker-1",
      TestRouteScene,
      client,
    );
    fireEvent.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴一" }),
    );

    const result = { resources: [{ id: "late", wakerId: "waker-1" }] };
    await act(async () => {
      await router.navigate("/resources");
      expect(router.state.location.pathname).toBe("/resources");
      recent.resolve(result);
      await lookup;
    });

    expect(router.state.location.pathname).toBe("/resources");
    expect(activeRouteScene()).toHaveTextContent("/resources");
    expect(client.getQueryData(options.queryKey)).toEqual(result);
  });

  it("资源 Scene 不显示聊天的新会话加号", () => {
    renderShell("/wakers/waker-1/memory");
    expect(screen.queryByRole("button", { name: "新建会话" })).toBeNull();
  });

  it("历史列表请求未完成时，单击伙伴即可进入主会话", async () => {
    latestChatFixture.historyBlocked = true;
    const user = userEvent.setup();
    renderShell("/wakers/waker-1/projects/project-a");
    await user.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴二" }),
    );
    expect(await screen.findByText("/chat/main/waker/waker-2")).toBeVisible();
  });

  it("从普通聊天的文件页签单击伙伴，进入主会话", async () => {
    const user = userEvent.setup();
    renderShell("/chats/waker-1-latest?wakerId=waker-1");
    await user.click(
      await screen.findByRole("button", { name: "打开同会话文件" }),
    );
    expect(getContent({ name: "同会话文件" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴一" },
      ),
    );
    await waitFor(() =>
      expect(getContent({ name: "伙伴一" })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(getContent({ name: "会话 waker-1-latest" })).toHaveAttribute(
      "aria-selected",
      "false",
    );
  });

  it("点击左侧伙伴时只打开该伙伴的主会话 Scene", async () => {
    const user = userEvent.setup();
    renderShell("/wakers/waker-1/projects/project-a");

    await user.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴二" }),
    );

    expect(
      await screen.findByText("/chat/main/waker/waker-2"),
    ).toBeInTheDocument();
    expect(queryContent({ name: "新会话" })).toBeNull();
    expect(await findContent({ name: "伙伴二" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("伙伴有最近会话时，点击仍进入主体主会话", async () => {
    executorAttentionFixture.set("waker-2", {
      executorId: "waker-2",
      latestChatId: "waker-2-live",
      latestWork: { kind: "chat", id: "waker-2-live" },
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const fetch = vi.spyOn(client, "fetchQuery");
    renderShell("/wakers/waker-1/projects/project-a", false, client);
    const partner = await within(
      screen.getByRole("navigation", { name: "伙伴头像栏" }),
    ).findByRole("button", { name: "伙伴二" });
    fetch.mockClear();
    fireEvent.click(partner);
    expect(activeRouteScene()).toHaveTextContent("/chat/main/waker/waker-2");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("团队有最近会话时，点击仍进入主体主会话", async () => {
    executorAttentionFixture.set("team-1", {
      executorId: "team-1",
      latestChatId: "team-lead",
      latestWork: { kind: "team_thread", id: "thread-live" },
    });
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const fetch = vi.spyOn(client, "fetchInfiniteQuery");
    renderShell("/wakers/waker-1/projects/project-a", false, client);
    const team = await within(
      screen.getByRole("navigation", { name: "伙伴头像栏" }),
    ).findByRole("button", { name: "团队一" });
    fetch.mockClear();
    fireEvent.click(team);
    expect(activeRouteScene()).toHaveTextContent("/chat/main/team/team-1");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("从临时会话点击伙伴时保留草稿并打开主会话", async () => {
    const user = userEvent.setup();
    renderShell("/chat?draftId=draft-a&wakerId=waker-1");

    expect(await findContent({ name: "新会话" })).toBeVisible();
    await user.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴一" }),
    );

    expect(await screen.findByText("/chat/main/waker/waker-1")).toBeVisible();
    expect(queryContent({ name: "新会话" })).toBeVisible();
    expect(allContents()).toHaveLength(2);
    expect(getContent({ name: "伙伴一" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("团队主区只保留会话和工作区入口", async () => {
    const user = userEvent.setup();
    renderShell("/teams/team-1/threads/thread-1");

    expect(await screen.findByRole("button", { name: "工作区" })).toBeVisible();
    expect(screen.getByRole("button", { name: "工作区" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "任务" }),
    ).not.toBeInTheDocument();
    expect(
      within(activeRouteScene()).getByTestId("right-panel-state"),
    ).toHaveTextContent("closed");

    await user.click(screen.getByRole("button", { name: "工作区" }));
    expect(screen.getByTestId("right-panel-state")).toHaveTextContent(
      "workspace",
    );
    expect(screen.getByTestId("active-workspace-tab")).toHaveTextContent(
      "chat",
    );
    expect(screen.queryByRole("button", { name: "查看团队成员" })).toBeNull();
    expect(screen.queryByRole("button", { name: "添加内容" })).toBeNull();
  });

  it("点击团队打开主会话，快速切换不会被先前团队带回", async () => {
    storage.set(
      "bot.partner-navigation",
      JSON.stringify({
        currentPartnerId: "waker-1",
        currentRailKey: "waker:waker-1",
        lastTeamThreads: {
          "team-1": "thread-remembered-1",
          "team-2": "thread-remembered-2",
        },
      }),
    );
    const user = userEvent.setup();
    renderShell();

    await user.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "团队一" }),
    );
    expect(
      await screen.findByText("/chat/main/team/team-1"),
    ).toBeInTheDocument();
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "团队二" },
      ),
    );

    expect(
      await screen.findByText("/chat/main/team/team-2"),
    ).toBeInTheDocument();
    expect(screen.getByText("/chat/main/team/team-1")).not.toBeVisible();
  });

  it.each([undefined, "thread-remembered"])(
    "点击团队打开主会话，保留原线程历史：%s",
    async (threadId) => {
      storage.set(
        "bot.partner-navigation",
        JSON.stringify({ lastTeamThreads: { "team-1": threadId } }),
      );
      renderShell("/chat?wakerId=waker-1", true);
      const teamButton = await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "团队一" });

      act(() => teamButton.click());
      expect(teamHistoryRender).not.toHaveBeenCalled();

      expect(await screen.findByText("/chat/main/team/team-1")).toBeVisible();
      expect(teamHistoryRender).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "任务" }),
      ).not.toBeInTheDocument();
      const main = getContent({ name: "团队一" });
      expect(main).toBeVisible();
      expect(main).toHaveAccessibleDescription("主会话");
      expect(main).not.toHaveTextContent("主会话");
      expect(main.querySelectorAll("svg[data-companion-avatar]")).toHaveLength(
        2,
      );
    },
  );

  it("团队内容就绪前切回伙伴，不再挂载已经离开的团队", async () => {
    renderShell("/chat?wakerId=waker-1", true);
    const partnerButton = await within(
      screen.getByRole("navigation", { name: "伙伴头像栏" }),
    ).findByRole("button", { name: "伙伴二" });

    act(() => {
      within(screen.getByRole("navigation", { name: "伙伴头像栏" }))
        .getByRole("button", { name: "团队一" })
        .click();
      fireEvent.click(partnerButton);
    });

    expect(teamHistoryRender).not.toHaveBeenCalled();
    expect(screen.queryByText("团队历史内容")).not.toBeInTheDocument();
    expect(await screen.findByText("/chat/main/waker/waker-2")).toBeVisible();
  });

  it("侧栏新建伙伴在正文打开创建表单，保留左栏伙伴及原聊天", async () => {
    const user = userEvent.setup();
    renderShell("/chats/current-chat?wakerId=waker-1");
    await findContent({ name: "会话 current-chat" });
    await user.click(screen.getByRole("button", { name: "新建伙伴" }));

    const form = await screen.findByRole("form", { name: "新建伙伴" });
    expect(activeRouteScene()).toContainElement(form);
    expect(within(form).getByRole("textbox", { name: "名称" })).toBeRequired();
    expect(within(form).getByRole("textbox", { name: "简介" })).toHaveAttribute(
      "rows",
      "2",
    );
    expect(
      within(form).getByRole("button", { name: "创建伙伴" }),
    ).toBeVisible();
    expect(within(form).getByRole("group", { name: "头像样式" })).toBeVisible();
    expect(within(form).getByRole("group", { name: "颜色" })).toBeVisible();
    expect(
      within(form).getByRole("button", { name: "默认模型" }),
    ).toHaveTextContent("跟随全局默认");
    expect(screen.getByRole("button", { name: "伙伴一" })).toBeVisible();
    expect(
      screen.getByText("/chats/current-chat?wakerId=waker-1"),
    ).not.toBeVisible();
  });

  it("伙伴管理页面不展示添加内容入口", async () => {
    renderShell("/wakers/waker-1");

    expect(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴一" }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "添加内容" }),
    ).not.toBeInTheDocument();
  });

  it("旧 IM 链接没有浏览历史时，顶栏返回实际平台并保留筛选", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    client.setQueryData(imConnectionsQueryKey, {
      resources: [{ id: "one", platform: "wecom" }],
    });
    const { router } = renderDataShell(
      "/im/one?chat=binding&filter=active",
      TestRouteScene,
      client,
    );
    await screen.findByRole("region", { name: "IM 连接详情" });
    await userEvent.click(screen.getByRole("button", { name: "后退" }));
    await screen.findByRole("heading", { name: "IM 平台列表" });
    const query = new URLSearchParams(router.state.location.search);
    expect(query.get("platform")).toBe("wecom");
    expect(query.get("filter")).toBe("active");
    expect(query.has("connection")).toBe(false);
    expect(query.has("binding")).toBe(false);
  });

  it("旧 IM 深链打开设置内详情，退出模块后可恢复已关闭详情的设置Scene", async () => {
    const user = userEvent.setup();
    renderShell("/im/connection-one?chat=binding-one");
    await screen.findByRole("region", { name: "IM 连接详情" });
    expect(
      screen.queryByRole("heading", { name: "IM 平台列表" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "IM 连接详情" }),
    ).toHaveTextContent("connection-one/binding-one");
    expect(screen.getByRole("button", { name: "消息接入" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getAllByRole("region", { name: "设置 Scene" })).toHaveLength(
      1,
    );
    await user.click(screen.getByRole("button", { name: "关闭连接" }));
    await user.click(screen.getByRole("button", { name: "聊天" }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "设置 Scene" })).toBeNull(),
    );
    expect(
      await screen.findByText("/chat/main/waker/waker-1", { exact: true }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(screen.getAllByRole("region", { name: "设置 Scene" })).toHaveLength(
      1,
    );
    expect(screen.queryByRole("region", { name: "IM 连接详情" })).toBeNull();
  });

  it("发布集成中切换 IM 分类后不会重开已关闭的深链详情", async () => {
    const user = userEvent.setup();
    renderShell("/im/connection-one?chat=binding-one");
    await screen.findByRole("region", { name: "IM 连接详情" });
    await user.click(screen.getByRole("button", { name: "关闭连接" }));
    await user.click(screen.getByRole("button", { name: "偏好设置" }));
    expect(screen.queryByRole("heading", { name: "IM 平台列表" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "消息接入" }));
    expect(screen.getByRole("heading", { name: "IM 平台列表" })).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByRole("region", { name: "设置 Scene" })).toHaveLength(
      1,
    );
  });

  it("旧配置伙伴深链直接定位记忆与学习，不产生重复详情", async () => {
    const { router } = renderDataShell(
      "/settings/agents?detail=partner-review&tab=skill&wakerId=waker-2",
      TestRouteScene,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/settings/memory"),
    );
    expect(router.state.location.search).toBe("?tab=skill&wakerId=waker-2");
    expect(
      screen.getByRole("heading", { name: "记忆与学习", level: 1 }),
    ).toBeVisible();
    expect(screen.queryByText("配置伙伴")).toBeNull();
    expect(screen.getByRole("region", { name: "设置 Scene" })).toBeVisible();
  });

  it("设置入口打开唯一 Scene，切到会话后保留设置 Scene", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(await screen.findByRole("button", { name: "设置" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("region", { name: "设置 Scene" }),
    ).toBeInTheDocument();
    expect(
      screen.getByText("/chats/chat-a?wakerId=waker-1"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "会话 chat-a" })).toBeNull();
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴一" },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "设置 Scene" })).toBeNull(),
    );

    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(
      screen.getByRole("region", { name: "设置 Scene" }),
    ).toBeInTheDocument();

    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴一" },
      ),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "设置 Scene" })).toBeNull(),
    );
    expect(activeRouteScene()).toHaveTextContent("/chat/main/waker/waker-1");
  });

  it("从 IM 深链切离后，设置入口恢复已有分类且不恢复临时详情", async () => {
    const user = userEvent.setup();
    renderShell("/im/connection-one?chat=binding-one");
    await user.click(await screen.findByRole("button", { name: "关闭连接" }));
    await user.click(screen.getByRole("button", { name: "管理伙伴一" }));
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "设置 Scene" })).toBeNull(),
    );

    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(
      await screen.findByRole("heading", { name: "IM 平台列表" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "消息接入" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getAllByRole("region", { name: "设置 Scene" })).toHaveLength(
      1,
    );
  });

  it.each([false, true])(
    "设置与聊天保留唯一通知入口及侧栏收起偏好（收起=%s）",
    async (globalSidebarCollapsed) => {
      const user = userEvent.setup();
      storage.set(
        "bot.partner-navigation",
        JSON.stringify({ currentPartnerId: "waker-1", globalSidebarCollapsed }),
      );
      renderShell();
      await user.click(await screen.findByRole("button", { name: "设置" }));
      expect(screen.getByRole("region", { name: "设置 Scene" })).toBeVisible();
      expect(
        screen.getAllByRole("button", { name: "通知，打开任务看板" }),
      ).toHaveLength(1);
      expect(screen.getByTestId("sidebar-collapsed")).toHaveTextContent(
        String(globalSidebarCollapsed),
      );
      await user.click(
        within(
          screen.getByRole("navigation", { name: "伙伴头像栏" }),
        ).getByRole("button", { name: "伙伴一" }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "设置 Scene" })).toBeNull(),
      );
      const bell = await screen.findByRole("button", {
        name: "通知，打开任务看板",
      });
      await user.click(bell);
      await waitFor(() =>
        expect(activeRouteScene()).toHaveAttribute(
          "data-route-scene-id",
          "work-board",
        ),
      );
      expect(activeRouteScene()).toHaveTextContent("/work-board");
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "设置 Scene" })).toBeNull(),
      );
      const activeBell = screen.getByRole("button", {
        name: "通知，打开任务看板",
      });
      expect(activeBell).toHaveAttribute("aria-current", "page");
      const toolbar = activeBell.closest("[data-app-sidebar-toolbar]");
      expect(toolbar).not.toBeNull();
      const toolbarButtons = toolbar?.querySelectorAll("button");
      expect(toolbarButtons?.[0]).toBe(activeBell);
      expect(toolbarButtons?.[1]).toHaveAccessibleName("后退");
      expect(toolbarButtons?.[2]).toHaveAccessibleName("前进");
      await user.click(activeBell);
      expect(
        document.querySelectorAll('[data-route-scene-id="work-board"]'),
      ).toHaveLength(1);
    },
  );

  it("不同会话使用真实标题并在顶部 SceneBar 中累积", async () => {
    const user = userEvent.setup();
    renderShell();

    expect(await findContent({ name: "会话 chat-a" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(screen.getByRole("button", { name: "前往会话 B" }));

    expect(getContent({ name: "会话 chat-a" })).toBeVisible();
    expect(getContent({ name: "会话 chat-b" })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    await user.click(getContent({ name: "会话 chat-a" }));
    expect(screen.getByText("/chats/chat-a?wakerId=waker-1")).toBeVisible();
  });

  it("切换到资源 Scene 后保持 Chat Scene 挂载", async () => {
    const user = userEvent.setup();
    renderLifecycleShell();

    expect(await screen.findByText("保留中的 Chat Scene")).toBeVisible();
    expect(sceneLifecycle).toEqual({ mounts: 1, unmounts: 0 });

    await user.click(screen.getByRole("button", { name: "打开资源 Scene" }));

    expect(await screen.findByText("资源 Scene")).toBeVisible();
    expect(sceneLifecycle).toEqual({ mounts: 1, unmounts: 0 });
    expect(
      screen
        .getAllByTestId("route-scene-scope")
        .map((node) => node.textContent),
    ).toEqual(["chat:chat-a", "waker:waker-1:resources"]);

    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴一" },
      ),
    );
    await user.click(await findContent({ name: "会话 chat-a" }));
    expect(await screen.findByText("保留中的 Chat Scene")).toBeVisible();
    expect(sceneLifecycle).toEqual({ mounts: 1, unmounts: 0 });
  });

  it("回到伙伴后关闭最后普通聊天，释放原内容并回到固定主会话", async () => {
    const user = userEvent.setup();
    renderLifecycleShell();
    await screen.findByText("保留中的 Chat Scene");
    await user.click(screen.getByRole("button", { name: "打开资源 Scene" }));
    expect(sceneLifecycle).toEqual({ mounts: 1, unmounts: 0 });
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴一" },
      ),
    );
    await user.click(await findContent({ name: "会话 chat-a" }));
    await user.click(closeContent("会话 chat-a"));
    expect(sceneLifecycle).toEqual({ mounts: 1, unmounts: 1 });
    expect(queryContent({ name: "会话 chat-a" })).toBeNull();
    expect(getContent({ name: "伙伴一" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("工作流资源列表沿用资源库 Scene 并显示分类侧栏", async () => {
    renderShell("/resources?category=workflows");
    expect(document.querySelector("[data-titlebar-breadcrumbs]")).toBeNull();
    expect(screen.getByRole("button", { name: "工作流" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("tablist", { name: "场景标签" })).toBeNull();
    expect(activeRouteScene()).toHaveTextContent(
      "/resources?category=workflows",
    );
  });

  it.each([
    "/workflows/new?draftId=d1",
    "/workflows/flow-1",
    "/workflows/flow-1/runs/run-1",
  ])("工作流创作与运行 %s 隐藏整个资源分类侧栏", (entry) => {
    renderShell(entry);
    expect(screen.queryByRole("heading", { name: "资源库" })).toBeNull();
    expect(screen.queryByRole("button", { name: "技能" })).toBeNull();
    expect(screen.queryByRole("button", { name: "工作流" })).toBeNull();
  });

  it("关闭伙伴唯一普通对话后回到该伙伴的固定页签", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(
      await screen.findByRole("button", { name: "关闭 会话 chat-a" }),
    );

    expect(allContents()).toHaveLength(1);
    expect(await findContent({ name: "伙伴一" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByText("/chats/chat-a?wakerId=waker-1"),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "添加内容" })).toBeNull();
    expect(screen.queryByRole("button", { name: "工作区" })).toBeNull();
  });

  it("依次关闭多个普通对话后，仅保留该伙伴主会话", async () => {
    const user = userEvent.setup();
    renderShell();

    await user.click(await screen.findByRole("button", { name: "前往会话 B" }));
    await user.click(closeContent("会话 chat-b"));
    await user.click(closeContent("会话 chat-a"));

    expect(allContents()).toHaveLength(1);
    expect(await findContent({ name: "伙伴一" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(screen.queryByText(/\/chats\/chat-[ab]/)).toBeNull();
  });

  it("同一伙伴的资源页面复用一个 Scene", async () => {
    const user = userEvent.setup();
    renderShell("/wakers/waker-1/memory");

    expect(activeRouteScene()).toHaveAttribute(
      "data-route-scene-id",
      "waker:waker-1:resources",
    );

    await user.click(screen.getByRole("button", { name: "前往技能" }));

    expect(activeRouteScene()).toHaveTextContent("/wakers/waker-1/skills");
    expect(
      document.querySelectorAll(
        '[data-route-scene-id="waker:waker-1:resources"]',
      ),
    ).toHaveLength(1);
  });

  it("主内容标题栏不重复展示伙伴及菜单信息", async () => {
    storage.set(
      "bot.partner-navigation",
      JSON.stringify({
        currentPartnerId: "waker-1",
        sidebarCollapsed: true,
      }),
    );
    renderShell("/wakers/waker-1/memory");

    expect(await screen.findAllByText("伙伴一")).toHaveLength(1);
    expect(activeRouteScene()).toHaveTextContent("/wakers/waker-1/memory");
    expect(screen.queryByText("项目管理员")).not.toBeInTheDocument();
  });

  it("在工作台挂载全局通知容器", () => {
    renderShell();

    expect(screen.getByLabelText("通知容器")).toBeInTheDocument();
  });
  it("伙伴模块入口打开当前伙伴主会话", async () => {
    const user = userEvent.setup();
    renderShell("/usage");
    await user.click(screen.getByRole("button", { name: "聊天" }));
    expect(await screen.findByText("/chat/main/waker/waker-1")).toBeVisible();
  });
  it("返回伙伴模块保持当前伙伴，不被其他伙伴的旧会话带走", async () => {
    storage.set(
      "bot.partner-navigation",
      JSON.stringify({
        currentPartnerId: "waker-2",
        currentRailKey: "waker:waker-2",
      }),
    );
    storage.set(
      "bot.chat.last-active",
      JSON.stringify({ chatId: "other-chat", wakerId: "waker-1" }),
    );
    const user = userEvent.setup();
    renderShell("/usage");
    await within(
      screen.getByRole("navigation", { name: "伙伴头像栏" }),
    ).findByRole("button", { name: "伙伴二" });
    await user.click(screen.getByRole("button", { name: "聊天" }));
    expect(await screen.findByText("/chat/main/waker/waker-2")).toBeVisible();
    expect(
      screen.queryByText("/chats/other-chat?wakerId=waker-1"),
    ).not.toBeInTheDocument();
  });
  it("伙伴模块入口打开记住的团队主会话", async () => {
    storage.set(
      "bot.partner-navigation",
      JSON.stringify({
        currentRailKey: "team:team-1",
        lastTeamThreads: { "team-1": "remembered" },
      }),
    );
    const user = userEvent.setup();
    renderShell("/usage");
    await waitFor(() =>
      expect(
        within(
          screen.getByRole("navigation", { name: "伙伴头像栏" }),
        ).getByRole("button", { name: "团队一" }),
      ).toBeVisible(),
    );
    await user.click(screen.getByRole("button", { name: "聊天" }));
    expect(await screen.findByText("/chat/main/team/team-1")).toBeVisible();
  });

  it.each(["/usage", "/teams/team-31/threads/recent-thread"])(
    "最近团队不在首批列表时仍打开该团队主会话：%s",
    async (entry) => {
      storage.set(
        "bot.partner-navigation",
        JSON.stringify({
          currentRailKey: "team:team-31",
          lastTeamThreads: { "team-31": "recent-thread" },
        }),
      );
      const user = userEvent.setup();
      renderShell(entry);
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "团队一" });
      await user.click(screen.getByRole("button", { name: "用量统计" }));
      await user.click(screen.getByRole("button", { name: "聊天" }));
      await waitFor(() =>
        expect(screen.getByText("/chat/main/team/team-31")).toBeVisible(),
      );
      const main = await findContent({ name: "团队一" });
      expect(main.querySelectorAll("svg[data-companion-avatar]")).toHaveLength(
        2,
      );
    },
  );

  it("从团队Thread深链切到其他模块后，伙伴入口恢复该团队", async () => {
    const user = userEvent.setup();
    renderShell("/teams/team-1/threads/direct-thread");
    await within(
      screen.getByRole("navigation", { name: "伙伴头像栏" }),
    ).findByRole("button", { name: "团队一" });
    await user.click(screen.getByRole("button", { name: "用量统计" }));
    await user.click(screen.getByRole("button", { name: "聊天" }));
    expect(await screen.findByText("/chat/main/team/team-1")).toBeVisible();
  });
  it("直接进入伙伴聊天后最近目标从团队更新到伙伴", async () => {
    storage.set(
      "bot.partner-navigation",
      JSON.stringify({
        currentRailKey: "team:team-1",
        lastTeamThreads: { "team-1": "old-thread" },
      }),
    );
    const user = userEvent.setup();
    renderShell("/chats/current-chat?wakerId=waker-1");
    await findContent({ name: "会话 current-chat" });
    await user.click(screen.getByRole("button", { name: "用量统计" }));
    await user.click(screen.getByRole("button", { name: "聊天" }));
    expect(await screen.findByText("/chat/main/waker/waker-1")).toBeVisible();
  });

  it.each(["deleted-team", "deleted-thread"])(
    "伙伴入口根据团队是否存在选择主会话：%s",
    async (kind) => {
      const teamId = kind === "deleted-team" ? "gone" : "team-1";
      latestChatFixture.missingThread = kind === "deleted-thread";
      storage.set(
        "bot.partner-navigation",
        JSON.stringify({
          currentRailKey: `team:${teamId}`,
          lastTeamThreads: { [teamId]: "gone-thread" },
        }),
      );
      const user = userEvent.setup();
      renderShell("/usage");
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴一" });
      await user.click(screen.getByRole("button", { name: "聊天" }));
      const destination =
        kind === "deleted-team"
          ? "/chat/main/waker/waker-1"
          : "/chat/main/team/team-1";
      expect(await screen.findByText(destination)).toBeVisible();
    },
  );
  it.each([false, true])(
    "伙伴入口始终打开主会话（原普通会话已删除=%s）",
    async (missingChat) => {
      latestChatFixture.missingChat = missingChat;
      storage.set(
        "bot.chat.last-active",
        JSON.stringify({ chatId: "remembered-chat", wakerId: "waker-1" }),
      );
      const user = userEvent.setup();
      renderShell("/usage");
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴一" });
      await user.click(screen.getByRole("button", { name: "聊天" }));
      expect(await screen.findByText("/chat/main/waker/waker-1")).toBeVisible();
    },
  );

  it("裸Chat深链在owner未知时不猜伙伴，Query迟到后只展示真实伙伴聊天", async () => {
    let resolveDetail!: (value: {
      chat: { id: string; wakerId: string; title: string };
    }) => void;
    latestChatFixture.details.set(
      "bare-b",
      new Promise((resolve) => {
        resolveDetail = resolve;
      }),
    );
    renderShell("/chats/bare-b");
    expect(screen.queryByRole("button", { name: "聊天列表" })).toBeNull();
    await act(async () =>
      resolveDetail({
        chat: { id: "bare-b", wakerId: "waker-2", title: "深链真实标题" },
      }),
    );
    expect(await findContent({ name: "深链真实标题" })).toBeVisible();
    expect(latestChatFixture.detailRequests.get("bare-b")).toBe(1);
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "新建会话" }));
    expect(activeRouteScene()).toHaveTextContent("wakerId=waker-2");
  });

  it("当前伙伴关闭其他不影响其他身份和设置", async () => {
    const user = userEvent.setup();
    renderShell();
    await findContent({ name: "会话 chat-a" });
    await user.click(screen.getByRole("button", { name: "前往会话 B" }));
    await user.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴二" }),
    );
    await findContent({ name: "伙伴二" });
    await user.click(screen.getByRole("button", { name: "设置" }));
    await user.click(screen.getByRole("button", { name: "消息接入" }));
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴一" },
      ),
    );
    await findContent({ name: "伙伴一" });
    fireEvent.contextMenu(getContent({ name: "会话 chat-a" }));
    await user.click(
      await screen.findByRole("menuitem", { name: "关闭其他页签" }),
    );
    expect(queryContent({ name: "会话 chat-b" })).toBeNull();
    expect(
      document.querySelector('[data-route-scene-id="main:waker:waker-2"]'),
    ).not.toBeNull();
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(screen.getByRole("button", { name: "消息接入" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("团队Thread和成员保持平铺Tab，当前Thread的成员不混到另一团队", async () => {
    renderShell("/teams/team-1/threads/thread-one");
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "打开同会话文件" }));
    expect(getContent({ name: "同会话文件" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "聊天列表" })).toBeNull();
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "团队二" },
      ),
    );
    await waitFor(() =>
      expect(activeRouteScene()).toHaveTextContent("/chat/main/team/team-2"),
    );
    expect(screen.queryByRole("tab", { name: "同会话文件" })).toBeNull();
    expect(screen.queryByRole("button", { name: "聊天列表" })).toBeNull();
  });

  it("后台Chat Query迟到标题仍进入其所属伙伴的Tab且不新增请求", async () => {
    let resolveDetail!: (value: {
      chat: { id: string; wakerId: string; title: string };
    }) => void;
    latestChatFixture.details.set(
      "slow",
      new Promise((resolve) => {
        resolveDetail = resolve;
      }),
    );
    renderShell("/chats/slow?wakerId=waker-1");
    const user = userEvent.setup();
    await user.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴二" }),
    );
    await findContent({ name: "伙伴二" });
    await act(async () =>
      resolveDetail({
        chat: { id: "slow", wakerId: "waker-1", title: "后台迟到的真实标题" },
      }),
    );
    await user.click(
      within(screen.getByRole("navigation", { name: "伙伴头像栏" })).getByRole(
        "button",
        { name: "伙伴一" },
      ),
    );
    expect(await findContent({ name: "后台迟到的真实标题" })).toBeVisible();
    expect(latestChatFixture.detailRequests.get("slow")).toBe(1);
  });

  it("顶栏按页面历史前进后退并恢复同一主体的工作来源", async () => {
    const home = "/chat/main/waker/waker-1";
    const source = `${home}?source=work-a&publication=report-a`;
    const details = "/wakers/waker-1/memory";
    const settings = "/settings/general";
    const { router } = renderDataShell(
      home,
      TestRouteScene,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    const user = userEvent.setup();
    const back = await screen.findByRole("button", { name: "后退" });
    const forward = screen.getByRole("button", { name: "前进" });
    const location = () =>
      router.state.location.pathname + router.state.location.search;
    expect(back).toBeDisabled();
    for (const page of [source, details, settings]) {
      await act(async () => {
        await router.navigate(page);
      });
    }
    for (const page of [details, source, home]) {
      await user.click(back);
      await waitFor(() => expect(location()).toBe(page));
    }
    expect(back).toBeDisabled();
    await user.click(forward);
    await waitFor(() => expect(location()).toBe(source));
    await act(async () => {
      await router.navigate("/usage");
    });
    expect(forward).toBeDisabled();
  });

  it("主会话和工作来源往返时导航历史只更新自己的控件", async () => {
    const home = "/chat/main/waker/waker-1";
    const search = "?source=work-a&publication=report-a";
    const { router } = renderDataShell(
      home,
      TestRouteScene,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    await findContent({ name: "伙伴一" });
    const attention = await import("@/modules/workspaceattention");
    const shellRead = vi.spyOn(attention, "useExecutorAttention");
    try {
      await act(() => router.navigate(`${home}${search}`, { flushSync: true }));
      expect(router.state.location.search).toBe(search);
      expect(shellRead).toHaveBeenCalledTimes(1);
      shellRead.mockClear();

      await act(() => router.navigate(-1));
      expect(router.state.location.search).toBe("");
      expect(shellRead).toHaveBeenCalledTimes(1);
    } finally {
      shellRead.mockRestore();
    }
  });

  it("直达工作来源可返回主体主会话", async () => {
    const home = "/chat/main/waker/waker-1";
    const { router } = renderDataShell(
      `${home}?source=work-a`,
      TestRouteScene,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    await userEvent.click(await screen.findByRole("button", { name: "后退" }));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(home);
      expect(router.state.location.search).toBe("");
    });
    expect(screen.getByRole("button", { name: "后退" })).toBeDisabled();
  });

  it("历史中已解析的伙伴不因实体分页列表未包含而失效", async () => {
    latestChatFixture.details.set(
      "out-of-page",
      Promise.resolve({
        chat: {
          id: "out-of-page",
          wakerId: "waker-outside",
          title: "分页外伙伴的聊天",
        },
      }),
    );
    renderShell("/chats/out-of-page");
    await findContent({ name: "分页外伙伴的聊天" });
    const user = userEvent.setup();
    await user.click(
      await within(
        screen.getByRole("navigation", { name: "伙伴头像栏" }),
      ).findByRole("button", { name: "伙伴二" }),
    );
    await findContent({ name: "伙伴二" });
    expect(screen.getByRole("button", { name: "后退" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "后退" }));
    await waitFor(() =>
      expect(activeRouteScene()).toHaveTextContent("/chats/out-of-page"),
    );
  });

  it("裸Chat Query解析后记住真实伙伴，切模块后打开该伙伴主会话", async () => {
    renderShell("/chats/bare-b");
    await findContent({ name: "会话 bare-b" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "用量统计" }));
    await user.click(screen.getByRole("button", { name: "聊天" }));
    await waitFor(() =>
      expect(activeRouteScene()).toHaveTextContent("/chat/main/waker/waker-2"),
    );
  });

  it("团队Thread使用既有Query中的真实标题而非通用类型标签", async () => {
    latestChatFixture.threadTitles.set(
      "team-1:titled-thread",
      "已落库的团队议题",
    );
    renderShell("/teams/team-1/threads/titled-thread");
    expect(await findContent({ name: "已落库的团队议题" })).toBeVisible();
  });

  it("项目旧链接进入伙伴项目面板，详情返回后保留原搜索", async () => {
    renderStatefulProductionShell();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "查看项目 Research Desk" }),
    );
    expect(
      await screen.findByRole("heading", { name: "Research Desk" }),
    ).toBeVisible();
    expect(screen.getByTestId("project-scene-search")).toHaveTextContent(
      "projectId=desk",
    );
    await user.click(
      within(activeRouteScene()).getByRole("button", { name: "后退" }),
    );
    expect(
      await screen.findByRole("button", { name: "查看项目 Research Desk" }),
    ).toBeVisible();
    expect(screen.getByTestId("state-route")).toHaveTextContent(
      "/chat/main/waker/waker-1?search=desk&partnerSettings=projects",
    );
  });

  it("真实路由分别保留后台项目的筛选和前台技能的返回地址", async () => {
    renderStatefulProductionShell();
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole("button", { name: "查看项目 Research Desk" }),
    );
    await screen.findByRole("heading", { name: "Research Desk" });
    await user.click(screen.getByRole("button", { name: "打开资源技能详情" }));
    expect(
      await screen.findByRole("heading", { name: "操作指南" }),
    ).toBeVisible();
    const skills = screen.getByRole("link", { name: "插件" });
    expect(skills).toHaveAttribute(
      "href",
      "/resources?category=skills&search=desk&source=plugin",
    );
    const project = screen.getByTestId("project-scene-search");
    expect(project).not.toBeVisible();
    expect(project).toHaveTextContent(
      "search=desk&partnerSettings=projects&projectId=desk",
    );
    await user.click(screen.getByRole("button", { name: "浏览器返回" }));
    expect(
      await screen.findByRole("heading", { name: "Research Desk" }),
    ).toBeVisible();
    expect(project).toBeVisible();
    expect(screen.getByTestId("state-route")).toHaveTextContent(
      "search=desk&partnerSettings=projects&projectId=desk",
    );
  });

  it("等待入口导航期间点击加号，会为已解析伙伴打开独立的草稿", async () => {
    latestChatFixture.resolvedEntryOwner = "waker-2";
    renderShell("/");
    const plus = await screen.findByRole("button", { name: "新建会话" });
    await waitFor(() => expect(plus).toBeEnabled());
    expect(plus).not.toHaveClass("hover:bg-action-quiet-hover");
    expect(screen.queryByRole("tab", { name: "新会话" })).toBeNull();
    const welcome = activeRouteScene();
    await userEvent.setup().click(plus);
    expect(activeRouteScene()).not.toBe(welcome);
    expect(screen.getAllByRole("tab", { name: "新会话" })).toHaveLength(1);
    expect(activeRouteScene()).toHaveTextContent(/draftId=.+wakerId=waker-2/);
  });

  it("工作区展开入口由聊天顶栏最右actions承载，展开后交给工作台顶栏", async () => {
    renderShell();
    const user = userEvent.setup();
    const toggle = await screen.findByRole("button", { name: "工作区" });
    expect(
      toggle.closest("[data-scene-chrome-accessory-wrapper]"),
    ).not.toBeNull();
    expect(toggle.closest("[data-scene-pane-actions]")).toBeNull();
    await user.click(toggle);
    expect(
      within(activeRouteScene()).getByTestId("right-panel-state"),
    ).toHaveTextContent("workspace");
    expect(
      screen.queryByRole("button", { name: "工作区" }),
    ).not.toBeInTheDocument();
  });
});

it("设置草稿阻止模块和分类离开，取消确认不卸载Scene，设置入口自身不询问", async () => {
  const user = userEvent.setup();
  renderShell("/im/connection-one", true);
  await user.type(
    await screen.findByRole("textbox", { name: "IM配置草稿" }),
    "未保存",
  );
  await user.click(screen.getByRole("button", { name: "设置" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "聊天" }));
  expect(
    screen.getByRole("region", { name: "设置 Scene", hidden: true }),
  ).toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "继续编辑" }));
  expect(screen.getByRole("textbox", { name: "IM配置草稿" })).toHaveValue(
    "未保存",
  );
  await user.click(screen.getByRole("button", { name: "偏好设置" }));
  await user.click(await screen.findByRole("button", { name: "继续编辑" }));
  expect(screen.getByRole("textbox", { name: "IM配置草稿" })).toHaveValue(
    "未保存",
  );
  await user.click(screen.getByRole("button", { name: "聊天" }));
  await user.click(await screen.findByRole("button", { name: "放弃更改" }));
  await waitFor(() =>
    expect(
      screen.queryByRole("region", { name: "设置 Scene" }),
    ).not.toBeInTheDocument(),
  );
});
