import type { DragEndEvent } from "@dnd-kit/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AssistantRuntime } from "@assistant-ui/react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  memo,
  useEffect,
  useId,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import type * as ChatModule from "@/modules/chat";
import type * as ProjectModule from "@/modules/project";
import type * as WakerModule from "@/modules/waker";
import type { Waker } from "@/modules/waker";
import { FloatingChat } from "@/modules/chat/components/floating-chat";
import { ChatWorkspaceSurface } from "@/modules/chat/components/chat-workspace-surface";
import type { ChatRightPanel } from "@/modules/chat/components/chat-right-panel-host";
import { conversationKeyOf } from "@/modules/chat/model/conversation-identity";
import { WorkbenchProvider } from "@/modules/chat/workbench/workbench-store";
import { SettingsContextSidebar } from "@/modules/settings/components/settings-context-sidebar";
import type { GlobalEventObserver } from "@/shared/api/global-events";
import { client as apiClient } from "@/shared/api/generated/client.gen";
import { i18n } from "@/shared/i18n";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { configurePlatform, platform } from "@/shared/platform/provider";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { ChatSceneOwner } from "@/shared/workspace/app-scene-model";
import {
  chatPanelOwnerFromState,
  withChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import {
  useSceneWorkspace,
  WorkspaceProvider,
} from "@/shared/workspace/workspace-context";
import { ResourcesContextSidebar } from "./resources-context-sidebar";
import { PartnerNavigationLayout } from "./partner-navigation-layout";
import * as sidebarGroups from "./sidebar-task-group";
import type { PartnerNavigationPreferences } from "./partner-navigation-preferences";

const history = vi.hoisted(() => ({
  executionId: undefined as string | undefined,
  waitingApproval: false,
  waitingElicitation: false,
  nextPage: false,
  nativeHistory: "empty" as "empty" | "pending" | "api",
  extraPartnerChat: false,
  noProjects: false,
  sameNamedProject: false,
  teamLocalDirectory: false,
  firstPageGate: undefined as Promise<void> | undefined,
  observers: new Set<GlobalEventObserver>(),
}));
const duplicateWaker = vi.hoisted(() => vi.fn());
const removeWaker = vi.hoisted(() => vi.fn(async () => ({})));
const navigationGroups = vi.hoisted(() => ({
  groups: [] as { name: string; wakerIds: string[] }[],
  ungrouped: [] as string[],
  finishDrag: undefined as ((event: DragEndEvent) => void) | undefined,
  queryKey: ["waker-navigation-groups"],
  move: vi.fn(),
  place: vi.fn(),
  import: vi.fn(),
}));

beforeEach(() => {
  history.firstPageGate = undefined;
  history.nextPage = false;
  history.nativeHistory = "empty";
  history.extraPartnerChat = false;
  history.noProjects = false;
  history.sameNamedProject = false;
  history.teamLocalDirectory = false;
  removeWaker.mockClear();
  navigationGroups.groups = [];
  navigationGroups.ungrouped = [];
  navigationGroups.finishDrag = undefined;
  navigationGroups.place
    .mockReset()
    .mockImplementation(
      async ({
        path,
        body,
      }: {
        path: { wakerId: string };
        body: { targetWakerId: string; placement: string };
      }) => {
        const listFor = (id: string) =>
          navigationGroups.groups.find((group) => group.wakerIds.includes(id))
            ?.wakerIds ?? navigationGroups.ungrouped;
        const source = listFor(path.wakerId);
        const target = listFor(body.targetWakerId);
        source.splice(source.indexOf(path.wakerId), 1);
        target.splice(
          target.indexOf(body.targetWakerId) +
            Number(body.placement === "after"),
          0,
          path.wakerId,
        );
      },
    );
  navigationGroups.move
    .mockReset()
    .mockImplementation(
      async ({
        path,
        body,
      }: {
        path: { wakerId: string };
        body: { name: string };
      }) => {
        for (const group of navigationGroups.groups)
          group.wakerIds = group.wakerIds.filter((id) => id !== path.wakerId);
        navigationGroups.ungrouped = navigationGroups.ungrouped.filter(
          (id) => id !== path.wakerId,
        );
        if (!body.name) {
          navigationGroups.ungrouped.push(path.wakerId);
          return;
        }
        const group = navigationGroups.groups.find(
          ({ name }) => name === body.name,
        );
        if (group) group.wakerIds.push(path.wakerId);
        else
          navigationGroups.groups.push({
            name: body.name,
            wakerIds: [path.wakerId],
          });
      },
    );
  navigationGroups.import
    .mockReset()
    .mockImplementation(
      async ({
        body,
      }: {
        body: { groups: typeof navigationGroups.groups; wakerOrder: string[] };
      }) => {
        if (navigationGroups.groups.length) return;
        navigationGroups.groups = structuredClone(body.groups);
        navigationGroups.ungrouped = body.wakerOrder.filter(
          (id) => !body.groups.some((group) => group.wakerIds.includes(id)),
        );
      },
    );
});

vi.mock("@/modules/chat/api/work-ticket-activity", () => ({
  useWorkTicketActivity: () => ({ data: [] }),
}));

vi.mock("@/modules/project", async (original) => ({
  ...(await original<typeof ProjectModule>()),
  listProjectsOptions: ({ query }: { query: { projectIds: string } }) => ({
    queryKey: ["sidebar-projects", query.projectIds],
    queryFn: async () => ({
      resources: [
        { id: "project-1", name: "项目甲", available: true },
        { id: "project-2", name: "项目甲", shared: true, available: true },
        { id: "project-empty", name: "空项目", available: true },
      ].filter(({ id }) => query.projectIds.split(",").includes(id)),
    }),
  }),
  ProjectCatalogPane: () => <div>全局项目选择器</div>,
}));

vi.mock(import("@/modules/waker/api/waker-queries"), async (original) => ({
  ...(await original()),
  deleteWakerMutation: () => ({ mutationFn: removeWaker }),
}));

vi.mock(import("@dnd-kit/core"), async (importOriginal) => {
  const core = await importOriginal();
  return {
    ...core,
    DndContext: memo(function CaptureSidebarDrop(
      props: ComponentProps<typeof core.DndContext>,
    ) {
      const { onDragStart, onDragCancel, onDragEnd, sensors } = props;
      useEffect(() => {
        if (!onDragStart || !onDragCancel || !sensors?.length) return;
        navigationGroups.finishDrag = onDragEnd;
        return () => {
          if (navigationGroups.finishDrag === onDragEnd)
            navigationGroups.finishDrag = undefined;
        };
      }, [onDragStart, onDragCancel, onDragEnd, sensors]);
      return <core.DndContext {...props} />;
    }),
  };
});

vi.mock("@/modules/chat/components/chat-thread", () => ({
  ChatThread: () => null,
}));

vi.mock("@/modules/waker", async (importOriginal) => ({
  ...(await importOriginal<typeof WakerModule>()),
  duplicateWakerMutation: () => ({ mutationFn: duplicateWaker }),
  listWakerNavigationGroupsQueryKey: () => navigationGroups.queryKey,
  listWakerNavigationGroupsOptions: () => ({
    queryKey: navigationGroups.queryKey,
    queryFn: async () => ({
      groups: structuredClone(navigationGroups.groups),
      ungroupedWakerIds: [...navigationGroups.ungrouped],
    }),
  }),
  moveWakerToNavigationGroupMutation: () => ({
    mutationFn: navigationGroups.move,
  }),
  placeWakerInNavigationMutation: () => ({
    mutationFn: navigationGroups.place,
  }),
  importWakerNavigationGroupsMutation: () => ({
    mutationFn: navigationGroups.import,
  }),
}));

vi.mock(import("@/shared/api/global-events"), async (importOriginal) => ({
  ...(await importOriginal()),
  subscribeGlobalEvents: (
    _topic: string,
    _resource: unknown,
    observer: GlobalEventObserver,
  ) => {
    history.observers.add(observer);
    return () => history.observers.delete(observer);
  },
}));

vi.mock("@/modules/chat", async (importOriginal) => {
  const chat = await importOriginal<typeof ChatModule>();
  return {
    ...chat,
    ChatForkMenuItem: () => null,
    ChatTaskDialog: () => null,
    nativeChatListInfiniteOptions: (query?: string) => {
      const options = chat.nativeChatListInfiniteOptions(query);
      if (history.nativeHistory === "api") return options;
      return {
        ...options,
        queryFn: async ({ signal }: { signal: AbortSignal }) => {
          if (history.nativeHistory === "pending") {
            await new Promise<void>((resolve) =>
              signal.addEventListener("abort", () => resolve(), { once: true }),
            );
          }
          return { resources: [] };
        },
      };
    },
    teamChatListInfiniteOptions: (teamId: string, query?: string) => ({
      queryKey: ["chats", "team", teamId, query],
      initialPageParam: undefined,
      getNextPageParam: () => undefined,
      queryFn: async () => ({
        resources:
          teamId === "team-1"
            ? [
                {
                  id: "thread-project",
                  title: "团队项目会话",
                  projectId: "project-1",
                  projectName: "团队项目",
                  teamId,
                  wakerId: "waker-6",
                  lastRuntimeId: "claude",
                  lastModel: "claude-sonnet",
                  updatedAt: 20,
                },
                {
                  id: "thread-temp",
                  title: "团队临时会话",
                  teamConversation: history.teamLocalDirectory,
                  additionalWorkingDirectories: history.teamLocalDirectory
                    ? ["/tmp/临时目录"]
                    : undefined,
                  teamId,
                  wakerId: "waker-6",
                  updatedAt: 10,
                },
              ].filter(({ title }) => !query || title.includes(query))
            : [],
      }),
    }),
    chatListInfiniteOptions: (wakerId: string, query?: string) =>
      query
        ? chat.chatListInfiniteOptions(wakerId, query)
        : {
            getNextPageParam: (page: { nextCursor?: string }) =>
              page.nextCursor,
            initialPageParam: "",
            queryFn: async ({ pageParam }: { pageParam: string }) => {
              if (!pageParam && history.firstPageGate)
                await history.firstPageGate;
              return {
                nextCursor:
                  !pageParam &&
                  history.nextPage &&
                  (wakerId === "waker-6" ||
                    (wakerId === "waker-2" && history.extraPartnerChat))
                    ? "older"
                    : undefined,
                resources:
                  pageParam === "older"
                    ? [
                        {
                          id: `chat-older-${wakerId}`,
                          title:
                            wakerId === "waker-6"
                              ? "更早的会话"
                              : "其他伙伴更早的会话",
                          wakerId,
                        },
                      ]
                    : wakerId === "waker-6"
                      ? [
                          {
                            id: "chat-project",
                            activeExecutionId: history.executionId,
                            waitingApproval: history.waitingApproval,
                            waitingElicitation: history.waitingElicitation,
                            lastRuntimeId: "codex",
                            lastModel: "gpt-5.6",
                            projectId: history.noProjects
                              ? undefined
                              : "project-1",
                            projectName: history.noProjects
                              ? undefined
                              : "项目甲",
                            title: "项目会话",
                            updatedAt: Date.now(),
                            wakerId,
                          },
                          {
                            additionalWorkingDirectories: [
                              "/managed/chat-a/workspace",
                            ],
                            workspaceDirectory: "/managed/chat-a/workspace",
                            projectName: "workspace",
                            id: "chat-temp-a",
                            title: "临时会话甲",
                            updatedAt: 2,
                            wakerId,
                          },
                          {
                            additionalWorkingDirectories: [
                              "C:\\managed\\chat-b\\workspace",
                            ],
                            workspaceDirectory:
                              "C:\\managed\\chat-b\\workspace",
                            id: "chat-temp-b",
                            title: "临时会话乙",
                            updatedAt: 1,
                            wakerId,
                          },
                          {
                            additionalWorkingDirectories: ["/tmp/临时目录"],
                            id: "chat-folder",
                            title: "临时会话",
                            updatedAt: Date.now() - 60_000,
                            wakerId,
                          },
                        ]
                      : history.extraPartnerChat && wakerId === "waker-2"
                        ? [
                            {
                              id: "chat-other",
                              wakerId,
                              projectId: history.sameNamedProject
                                ? "project-2"
                                : undefined,
                              projectName: history.sameNamedProject
                                ? "项目甲"
                                : undefined,
                              title: "另一个伙伴的会话",
                            },
                          ]
                        : [],
              };
            },
            queryKey: ["chats", wakerId, query],
          },
    chatMessagesInfiniteOptions: (chatId: string) => ({
      getNextPageParam: () => undefined,
      initialPageParam: undefined,
      queryFn: async () => ({ resources: [] }),
      queryKey: ["chat-messages", chatId],
    }),
    getChatOptions: ({ path }: { path: { chatId: string } }) => ({
      queryFn: async () => ({
        chat: {
          id: path.chatId,
          projectId: "project-1",
          projectName: "项目甲",
          title: "项目会话",
          wakerId: "waker-6",
        },
      }),
      queryKey: ["chat", path.chatId],
    }),
  };
});

vi.mock("@/modules/team/api/channel-queries", () => ({
  deleteChannelMutation: () => ({ mutationFn: vi.fn() }),
  deleteChannelThreadMutation: () => ({ mutationFn: vi.fn() }),
  getChannelOptions: ({ path }: { path: { channelId: string } }) => ({
    queryFn: async () => ({
      channel: {
        id: path.channelId,
        leadWakerId: "waker-1",
        name: "研发团队",
      },
      members: [
        { waker: { id: "waker-1", name: "伙伴 1" } },
        { waker: { id: "waker-2", name: "伙伴 2" } },
      ],
    }),
    queryKey: ["channel", path.channelId],
  }),
  getChannelThreadOptions: ({
    path,
  }: {
    path: { channelId: string; threadId: string };
  }) => ({
    queryFn: async () => ({
      members: [
        { chatId: "lead-chat", isLead: true, wakerId: "waker-1" },
        { chatId: "member-chat", wakerId: "waker-2" },
      ],
      thread: {
        id: path.threadId,
        projectId: "project-1",
        projectName: "项目甲",
        title: "团队项目会话",
      },
    }),
    queryKey: ["channel-thread", path.channelId, path.threadId],
  }),
  getChannelThreadQueryKey: ({
    path,
  }: {
    path: { channelId: string; threadId: string };
  }) => ["channel-thread", path.channelId, path.threadId],
  teamThreadsInfiniteOptions: (channelId: string, query?: string) => ({
    queryFn: async () => ({
      resources: [
        {
          id: "thread-project",
          leadRuntimeId: "claude",
          leadModel: "claude-sonnet",
          projectId: "project-1",
          projectName: "项目甲",
          title: "团队项目会话",
          updatedAt: Date.now(),
        },
        {
          additionalWorkingDirectories: ["/tmp/团队临时目录"],
          id: "thread-folder",
          title: "团队临时会话",
          updatedAt: Date.now() - 60_000,
        },
      ].filter((thread) => !query || thread.title.includes(query)),
    }),
    queryKey: ["channel-threads", channelId, query],
    initialPageParam: 1,
    getNextPageParam: () => undefined,
  }),
  teamQueryKeys: {
    channels: () => ["channels"],
    threads: (channelId: string) => ["channel-threads", channelId],
    timelinePages: (channelId: string, threadId: string) => [
      "channel-timeline",
      channelId,
      threadId,
    ],
  },
}));

const wakers = Array.from({ length: 6 }, (_, index) => ({
  activityState:
    index === 4
      ? ("waiting" as const)
      : index === 5
        ? ("running" as const)
        : ("idle" as const),
  id: `waker-${index + 1}`,
  name: `伙伴 ${index + 1}`,
  avatar: index === 0 ? "bloub:plush:nuage:curieux:38bdf8" : undefined,
  roleName: `角色 ${index + 1}`,
  runningCount: index === 5 ? 4 : 0,
  waitingCount: index === 4 ? 1 : 0,
})) as Waker[];

const initialPreferences: PartnerNavigationPreferences = {
  collapsedGroups: {},
  contextSidebarWidth: 240,
  currentPartnerId: "waker-6",
  currentRailKey: "waker:waker-6",
  globalSidebarCollapsed: false,
  lastTeamThreads: {},
  railExpanded: false,
  railOrder: [],
};

function LocationProbe() {
  const location = useLocation();
  const owner = chatPanelOwnerFromState(location.state);
  return (
    <output
      data-testid="current-route"
      data-chat-panel-owner={owner && `${owner.kind}:${owner.id}`}
    >
      {location.pathname}
      {location.search}
    </output>
  );
}

function LayoutChatWorkbench() {
  const scopeKey = useId();
  const workspace = useSceneWorkspace(scopeKey);
  const [panel, setPanel] = useState<ChatRightPanel>();
  return (
    <ChatWorkspaceSurface
      activeRightPanel={panel}
      workspace={workspace}
      onAddCodeReference={() => {}}
      onDismissRightPanel={() => setPanel(undefined)}
      onOpenRightPanel={() => setPanel("workspace")}
      adapter={{
        identity: {
          scopeKey,
          key: conversationKeyOf(scopeKey),
          workspaceDirectory: "",
        },
        snapshot: {
          isRunning: false,
          pendingApprovalCount: 0,
          pendingElicitationCount: 0,
          streamState: "closed",
        },
        thread: {
          runtime: {} as AssistantRuntime,
          messages: [],
          wakerName: "伙伴 6",
          emptyState: null,
          sendFailure: { kind: "none" },
          hasEarlierMessages: false,
          isHistoryLoading: false,
          isLoadingEarlier: false,
          onLoadEarlier: async () => {},
        },
      }}
      showSummary={false}
    />
  );
}

function TestLayout({
  activeChatId,
  contextSidebarHidden,
  floatingChat = false,
  selectedPartnerId = "waker-6",
  sceneContentFlush = false,
  settingsOpen = false,
  settingsSidebar,
  renderTitlebar,
  navigationPreferences,
  sidebarToolbar,
  notificationBell,
  teamContext,
  channels,
  executorAttention,
  taskOwnerPagination,
  withoutPartners,
}: {
  withoutPartners?: boolean;
  activeChatId?: string;
  contextSidebarHidden?: boolean;
  floatingChat?: boolean;
  selectedPartnerId?: string;
  sceneContentFlush?: boolean;
  settingsOpen?: boolean;
  settingsSidebar?: ReactNode;
  renderTitlebar?: (navigationToggle: ReactNode) => ReactNode;
  navigationPreferences?: Partial<PartnerNavigationPreferences>;
  sidebarToolbar?: ReactNode;
  notificationBell?: ReactNode;
  teamContext?: { channelId: string; threadId?: string };
  channels?: Parameters<typeof PartnerNavigationLayout>[0]["channels"];
  executorAttention?: ComponentProps<
    typeof PartnerNavigationLayout
  >["executorAttention"];
  taskOwnerPagination?: ComponentProps<
    typeof PartnerNavigationLayout
  >["taskOwnerPagination"];
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const activeSettings =
    settingsOpen || location.pathname.startsWith("/settings");
  const [preferences, setPreferences] = useState({
    ...initialPreferences,
    ...navigationPreferences,
  });
  const [fullView, setFullView] = useState(floatingChat);
  const selectOwner = (owner: ChatSceneOwner) =>
    navigate(mainConversationHref(owner), {
      state: withChatPanelOwner(undefined, owner),
    });
  return (
    <PartnerNavigationLayout
      mainConversationActive={location.pathname.startsWith("/chat/main/")}
      renderTitlebar={renderTitlebar}
      sidebarToolbar={sidebarToolbar}
      notificationBell={notificationBell}
      activeChatId={activeChatId}
      chatPanelOwner={
        chatPanelOwnerFromState(location.state) ?? {
          kind: "waker",
          id: selectedPartnerId,
        }
      }
      channels={channels ?? []}
      executorAttention={executorAttention}
      contextSidebarHidden={
        contextSidebarHidden ?? !location.pathname.startsWith("/wakers/")
      }
      onManageEntities={() => undefined}
      onOpenPartnerDetail={() => undefined}
      onNavigateModule={(id) =>
        navigate(
          id === "settings"
            ? "/settings/general"
            : id === "resources"
              ? "/resources"
              : id === "usage"
                ? "/usage"
                : "/wakers",
        )
      }
      onPreferencesChange={setPreferences}
      onSelectPartner={(id) => selectOwner({ kind: "waker", id })}
      onSelectTeam={(id) => selectOwner({ kind: "team", id })}
      preferences={preferences}
      sceneContentFlush={sceneContentFlush}
      selectedPartnerId={selectedPartnerId}
      selectedRailKey={
        teamContext
          ? `team:${teamContext.channelId}`
          : `waker:${selectedPartnerId}`
      }
      settingsOpen={activeSettings}
      settingsSidebar={
        activeSettings
          ? (settingsSidebar ?? (
              <SettingsContextSidebar
                activeSection="general"
                onSelect={() => undefined}
              />
            ))
          : undefined
      }
      moduleSidebar={
        location.pathname === "/resources" ? (
          <ResourcesContextSidebar
            category="plugins"
            onCategoryChange={() => undefined}
          />
        ) : undefined
      }
      teamContext={teamContext}
      taskOwnerPagination={taskOwnerPagination}
      wakers={withoutPartners ? [] : wakers}
    >
      <main>
        主内容
        <output data-testid="navigation-preferences">
          {JSON.stringify(preferences)}
        </output>
        <LocationProbe />
        {!fullView &&
        !activeSettings &&
        (teamContext ||
          location.pathname === "/chat" ||
          location.pathname.startsWith("/chats/")) ? (
          <LayoutChatWorkbench />
        ) : null}
        {floatingChat ? (
          <>
            <button type="button" onClick={() => setFullView(false)}>
              退出完整视图
            </button>
            <FloatingChat
              chatId="chat-project"
              fullView={fullView}
              scopeKey="scope-project"
              snapshot={{
                isRunning: true,
                pendingApprovalCount: 0,
                pendingElicitationCount: 0,
                streamState: "open",
              }}
              title="项目会话"
            >
              <div>同一个聊天</div>
            </FloatingChat>
          </>
        ) : null}
      </main>
    </PartnerNavigationLayout>
  );
}

function renderLayout({
  activeChatId,
  contextSidebarHidden,
  floatingChat,
  initialEntry = "/chat?wakerId=waker-6",
  reactStrictMode = false,
  sceneContentFlush,
  selectedPartnerId,
  settingsOpen,
  settingsSidebar,
  renderTitlebar,
  navigationPreferences,
  sidebarToolbar,
  notificationBell,
  teamContext,
  channels,
  executorAttention,
  taskOwnerPagination,
  withoutPartners,
}: {
  withoutPartners?: boolean;
  activeChatId?: string;
  contextSidebarHidden?: boolean;
  floatingChat?: boolean;
  initialEntry?: string;
  reactStrictMode?: boolean;
  sceneContentFlush?: boolean;
  selectedPartnerId?: string;
  settingsOpen?: boolean;
  settingsSidebar?: ReactNode;
  renderTitlebar?: (navigationToggle: ReactNode) => ReactNode;
  navigationPreferences?: Partial<PartnerNavigationPreferences>;
  sidebarToolbar?: ReactNode;
  notificationBell?: ReactNode;
  teamContext?: { channelId: string; threadId?: string };
  channels?: Parameters<typeof PartnerNavigationLayout>[0]["channels"];
  executorAttention?: ComponentProps<
    typeof PartnerNavigationLayout
  >["executorAttention"];
  taskOwnerPagination?: ComponentProps<
    typeof PartnerNavigationLayout
  >["taskOwnerPagination"];
} = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <WorkspaceProvider>
          <WorkbenchProvider>
            <TestLayout
              activeChatId={activeChatId}
              withoutPartners={withoutPartners}
              contextSidebarHidden={contextSidebarHidden}
              floatingChat={floatingChat}
              sceneContentFlush={sceneContentFlush}
              selectedPartnerId={selectedPartnerId}
              settingsOpen={settingsOpen}
              settingsSidebar={settingsSidebar}
              renderTitlebar={renderTitlebar}
              navigationPreferences={navigationPreferences}
              sidebarToolbar={sidebarToolbar}
              notificationBell={notificationBell}
              teamContext={teamContext}
              channels={channels}
              executorAttention={executorAttention}
              taskOwnerPagination={taskOwnerPagination}
            />
          </WorkbenchProvider>
        </WorkspaceProvider>
      </MemoryRouter>
    </QueryClientProvider>,
    { wrapper: TooltipProvider, reactStrictMode },
  );
}

function observeSearchEnd() {
  let notify: ((visible: boolean) => void) | undefined;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        if (
          !target.closest('[role="dialog"]') ||
          !target.matches('[data-slot="resource-infinite-scroll"]')
        )
          return;
        notify = (isIntersecting) =>
          this.callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          );
      }
      disconnect() {
        notify = undefined;
      }
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  return {
    active: () => Boolean(notify),
    setVisible: (visible: boolean) => act(() => notify?.(visible)),
  };
}

function mockConversationSearch() {
  const base = "http://conversation-search.test";
  const queries = vi.fn();
  const plugins = vi.fn();
  const server = setupServer(
    http.get(`${base}/api/v1/plugins/browse`, ({ request }) => {
      const query = new URL(request.url).searchParams.get("query");
      plugins(query);
      return HttpResponse.json({
        entries:
          query === "Demo"
            ? [
                {
                  name: "Demo Plugin",
                  pluginId: "p",
                  icons: {
                    default: "data:image/png;base64,YQ==",
                    dark: "data:image/png;base64,Yg==",
                  },
                },
                { name: "Demo Catalog", catalogKey: "a/b", category: "coding" },
              ]
            : [],
      });
    }),
    http.get(`${base}/api/v1/search`, ({ request }) => {
      const { searchParams } = new URL(request.url);
      const query = searchParams.get("query");
      queries(query);
      if (query === "Demo")
        return HttpResponse.json({
          skills: [{ id: "s", title: "Demo Skill" }],
          connectors: [{ id: "m", title: "Demo MCP", wakerId: "w1" }],
          workflows: [{ id: "f", title: "Demo Workflow" }],
          tasks: [{ id: "a", title: "Demo Task" }],
          partners: [{ id: "beyond-sidebar", title: "Demo Partner" }],
          work: [{ id: "work1", title: "Demo Work", wakerId: "waker-6" }],
        });
      if (!query)
        return HttpResponse.json({
          chats: [
            "项目会话",
            "团队项目会话",
            "临时会话",
            "会话四",
            "会话五",
            "其他伙伴更早的会话",
          ].map((title, index) => ({
            title,
            id: "chat-" + index,
            updatedAt: 100 - index,
            wakerId: "waker-6",
          })),
        });
      const older = searchParams.get("page") === "1";
      return HttpResponse.json({
        hasMore: query === "服务端深处的会话" && !older,
        chats:
          query === "服务端深处的会话" || query === "项目会话"
            ? [
                {
                  id: older ? "chat-remote-older" : "chat-remote",
                  title: older ? "服务端深处的会话（更早）" : query,
                  wakerId: "waker-6",
                },
              ]
            : [],
      });
    }),
    http.get(`${base}/api/v1/chats`, () =>
      HttpResponse.json({ resources: [] }),
    ),
    http.get(`${base}/api/v1/work-tickets/activity`, () =>
      HttpResponse.json([]),
    ),
  );
  const config = apiClient.getConfig();
  apiClient.setConfig({ baseUrl: base });
  server.listen({ onUnhandledRequest: "error" });
  onTestFinished(() => {
    server.close();
    apiClient.setConfig(config);
  });
  return { queries, plugins, server, base };
}

describe("PartnerNavigationLayout", () => {
  it.each([
    ["waker-6", "/wakers"],
    ["waker-2", "/chat/main/waker/waker-6"],
  ])(
    "主会话打开时从侧栏删除 %s，按当前路由归属恢复导航",
    async (deletedId, destination) => {
      renderLayout({ initialEntry: "/chat/main/waker/waker-6" });
      const user = userEvent.setup();
      const name = deletedId === "waker-6" ? "伙伴 6" : "伙伴 2";
      fireEvent.contextMenu(
        await screen.findByRole("button", { name: new RegExp("^" + name) }),
      );
      await user.click(screen.getByRole("menuitem", { name: "删除伙伴" }));
      const dialog = screen.getByRole("dialog", { name: "删除伙伴" });
      await user.type(within(dialog).getByRole("textbox"), name);
      await user.click(
        within(dialog).getByRole("button", { name: "删除伙伴" }),
      );
      expect(removeWaker).toHaveBeenCalledWith(
        expect.objectContaining({ path: { wakerId: deletedId } }),
        expect.anything(),
      );
      await waitFor(() => expect(dialog).not.toBeInTheDocument());
      await waitFor(() =>
        expect(screen.getByTestId("current-route")).toHaveTextContent(
          destination,
        ),
      );
    },
  );

  it.each([true, false])(
    "伙伴右键将最新合格发言标为未读（主会话有公开发言：%s）",
    async (publicMessage) => {
      const base = "http://workbench-reading.test";
      const main = `${base}/api/v1/main-conversations/waker/waker-1`;
      const latest = `${base}/api/v1/chats/recent-chat`;
      const chats = vi.fn();
      const writes = vi.fn();
      const state = {
        complete: true,
        holdUnread: false,
        throughSequence: 10,
        unreadGeneration: 7,
      };
      const server = setupServer(
        http.get(main + "/reading", () =>
          HttpResponse.json({
            ...state,
            conversationId: "public-conversation",
            latestReadableMessageID: publicMessage
              ? "public-message"
              : undefined,
          }),
        ),
        http.post(main + "/unread", async ({ request }) => {
          writes("main", await request.json());
          return HttpResponse.json({});
        }),
        http.get(`${base}/api/v1/chats`, () => {
          chats();
          return HttpResponse.json({ resources: [{ id: "recent-chat" }] });
        }),
        http.get(latest + "/reading", () =>
          HttpResponse.json({
            ...state,
            chatId: "recent-chat",
            latestReadableMessageID: "chat-message",
          }),
        ),
        http.post(latest + "/unread", async ({ request }) => {
          writes("chat", await request.json());
          return HttpResponse.json({});
        }),
      );
      const config = apiClient.getConfig();
      apiClient.setConfig({ baseUrl: base });
      server.listen({ onUnhandledRequest: "bypass" });
      try {
        renderLayout();
        fireEvent.contextMenu(screen.getByRole("button", { name: "伙伴 1" }));
        await userEvent.click(
          screen.getByRole("menuitem", { name: "标为未读" }),
        );
        await waitFor(() =>
          expect(writes).toHaveBeenCalledExactlyOnceWith(
            publicMessage ? "main" : "chat",
            {
              fromMessageID: publicMessage ? "public-message" : "chat-message",
              observedUnreadGeneration: 7,
            },
          ),
        );
        expect(chats).toHaveBeenCalledTimes(publicMessage ? 0 : 1);
      } finally {
        server.close();
        apiClient.setConfig(config);
      }
    },
  );

  it("伙伴右键菜单可新建分组、移入已有分组、编辑和打开删除确认", async () => {
    navigationGroups.groups = [{ name: "已有分组", wakerIds: ["waker-2"] }];
    navigationGroups.ungrouped = [
      "waker-1",
      "waker-3",
      "waker-4",
      "waker-5",
      "waker-6",
    ];
    renderLayout();
    await screen.findByRole("heading", { name: "已有分组" });
    const user = userEvent.setup();
    const row = screen.getByRole("button", { name: "伙伴 1" });
    row.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(screen.getByRole("menuitem", { name: "标为未读" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "复制伙伴" })).toBeVisible();
    const openMove = async () => {
      screen.getByRole("menuitem", { name: "移动到" }).focus();
      await user.keyboard("{ArrowRight}");
    };
    await openMove();
    await user.click(screen.getByRole("menuitem", { name: "新建分组" }));
    const groupDialog = screen.getByRole("dialog", { name: "新建分组" });
    await user.type(within(groupDialog).getByLabelText("分组名称"), "研究");
    await user.click(within(groupDialog).getByRole("button", { name: "保存" }));
    const heading = await screen.findByRole("heading", { name: "研究" });
    expect(heading.nextElementSibling).toContainElement(row);

    fireEvent.contextMenu(row);
    await openMove();
    await user.click(screen.getByRole("menuitem", { name: "已有分组" }));
    await waitFor(() => expect(heading).not.toBeInTheDocument());
    const existing = screen.getByRole("heading", { name: "已有分组" });
    expect(existing.nextElementSibling).toContainElement(
      screen.getByRole("button", { name: "伙伴 2" }),
    );
    expect(existing.nextElementSibling?.nextElementSibling).toContainElement(
      row,
    );

    fireEvent.contextMenu(row);
    await openMove();
    await user.click(screen.getByRole("menuitem", { name: "未分组" }));
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "已有分组" })
          .previousElementSibling,
      ).toContainElement(row),
    );
    expect(
      navigationGroups.move.mock.calls.map(([request]) => request.body.name),
    ).toEqual(["研究", "已有分组", ""]);

    fireEvent.contextMenu(row);
    await user.click(screen.getByRole("menuitem", { name: "编辑伙伴" }));
    expect(screen.getByRole("dialog", { name: "编辑伙伴" })).toBeVisible();
    await user.keyboard("{Escape}");
    fireEvent.contextMenu(row);
    await user.click(screen.getByRole("menuitem", { name: "删除伙伴" }));
    const deleteDialog = screen.getByRole("dialog", { name: "删除伙伴" });
    expect(
      within(deleteDialog).getByRole("button", { name: "删除伙伴" }),
    ).toBeDisabled();
  });

  it("按 Core 顺序显示同组排序和跨组拖放的落点，重新挂载后保留", async () => {
    navigationGroups.groups = [
      { name: "研究", wakerIds: ["waker-1", "waker-2"] },
      { name: "开发", wakerIds: ["waker-3", "waker-4"] },
    ];
    navigationGroups.ungrouped = ["waker-5", "waker-6"];
    const mounted = renderLayout();
    await screen.findByRole("heading", { name: "研究" });
    const orderedPartners = () =>
      screen
        .getAllByRole("button", { name: /^伙伴 [1-6]/ })
        .map(
          (element) =>
            element.getAttribute("aria-label")?.match(/^伙伴 [1-6]/)?.[0],
        );
    const finishDrag = (source: number, target: number, offset?: number) => {
      const activatorEvent =
        offset === undefined
          ? new KeyboardEvent("keydown")
          : new MouseEvent("mousedown");
      act(() =>
        navigationGroups.finishDrag?.({
          activatorEvent,
          active: {
            id: `waker:waker-${source}`,
            rect: {
              current: {
                translated:
                  offset === undefined ? null : { top: offset, height: 20 },
              },
            },
          },
          over: { id: `waker:waker-${target}`, rect: { top: 0, height: 20 } },
        } as unknown as DragEndEvent),
      );
    };

    expect(navigationGroups.finishDrag).toBeTypeOf("function");
    finishDrag(2, 1);
    await waitFor(() =>
      expect(navigationGroups.place).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { wakerId: "waker-2" },
          body: { targetWakerId: "waker-1", placement: "before" },
        }),
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(orderedPartners()).toEqual([
        "伙伴 5",
        "伙伴 6",
        "伙伴 2",
        "伙伴 1",
        "伙伴 3",
        "伙伴 4",
      ]),
    );
    await waitFor(() =>
      expect(navigationGroups.finishDrag).toBeTypeOf("function"),
    );
    // 拖向下方的目标组，但落点在第一行前半部分，实际插在第一行之前。
    finishDrag(1, 3, -4);
    const expected = [
      "伙伴 5",
      "伙伴 6",
      "伙伴 2",
      "伙伴 1",
      "伙伴 3",
      "伙伴 4",
    ];
    const development = () =>
      screen.getByRole("heading", { name: "开发" }).nextElementSibling;
    await waitFor(() =>
      expect(development()).toContainElement(
        screen.getByRole("button", { name: "伙伴 1" }),
      ),
    );
    expect(navigationGroups.place).toHaveBeenLastCalledWith(
      expect.objectContaining({
        path: { wakerId: "waker-1" },
        body: { targetWakerId: "waker-3", placement: "before" },
      }),
      expect.anything(),
    );
    expect(orderedPartners()).toEqual(expected);
    await waitFor(() =>
      expect(navigationGroups.finishDrag).toBeTypeOf("function"),
    );
    mounted.unmount();
    renderLayout();
    await screen.findByRole("heading", { name: "开发" });
    expect(development()).toContainElement(
      screen.getByRole("button", { name: "伙伴 1" }),
    );
    expect(orderedPartners()).toEqual(expected);
  });

  it("StrictMode 下旧分组导入只执行一次，成功后恢复移动和复制", async () => {
    const groups = [{ name: "已有分组", wakerIds: ["waker-2"] }];
    renderLayout({
      reactStrictMode: true,
      navigationPreferences: {
        wakerGroups: groups,
        railOrder: ["waker:waker-5", "waker:waker-1"],
      },
    });
    expect(
      await screen.findByRole("heading", { name: "已有分组" }),
    ).toBeVisible();
    expect(navigationGroups.import).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { groups, wakerOrder: ["waker-5", "waker-1"] },
      }),
      expect.anything(),
    );
    expect(navigationGroups.import).toHaveBeenCalledTimes(1);
    const savedPreferences = screen.getByTestId("navigation-preferences");
    await waitFor(() =>
      expect(savedPreferences).not.toHaveTextContent("wakerGroups"),
    );
    expect(savedPreferences).not.toHaveTextContent("waker:waker-5");
    fireEvent.contextMenu(screen.getByRole("button", { name: "伙伴 1" }));
    expect(
      screen.getByRole("menuitem", { name: "移动到" }),
    ).not.toHaveAttribute("data-disabled");
    expect(
      screen.getByRole("menuitem", { name: "复制伙伴" }),
    ).not.toHaveAttribute("data-disabled");
  });

  it("导入旧分组失败时可在当前页面重试并恢复分组操作", async () => {
    navigationGroups.import.mockRejectedValueOnce(new Error("import failed"));
    const groups = [{ name: "已有分组", wakerIds: ["waker-1"] }];
    renderLayout({ navigationPreferences: { wakerGroups: groups } });
    const retry = await screen.findByRole("button", { name: "重试" });
    expect(screen.getByTestId("navigation-preferences")).toHaveTextContent(
      "已有分组",
    );
    const user = userEvent.setup();
    fireEvent.contextMenu(screen.getByRole("button", { name: "伙伴 1" }));
    expect(screen.getByRole("menuitem", { name: "移动到" })).toHaveAttribute(
      "data-disabled",
    );
    expect(screen.getByRole("menuitem", { name: "复制伙伴" })).toHaveAttribute(
      "data-disabled",
    );
    await user.keyboard("{Escape}");
    await user.click(retry);
    expect(
      await screen.findByRole("heading", { name: "已有分组" }),
    ).toBeVisible();
    await waitFor(() =>
      expect(
        screen.getByTestId("navigation-preferences"),
      ).not.toHaveTextContent("wakerGroups"),
    );
    expect(navigationGroups.import).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
  });

  it("拖放后立即呈现落点，并在保存失败时恢复 Core 顺序和原行焦点", async () => {
    navigationGroups.groups = [
      { name: "研究", wakerIds: ["waker-1", "waker-2"] },
      { name: "开发", wakerIds: ["waker-3", "waker-4"] },
    ];
    let rejectPlacement: (reason: Error) => void = () => {};
    const request = new Promise<never>((_, reject) => {
      rejectPlacement = reject;
    });
    navigationGroups.place.mockReturnValueOnce(request);
    renderLayout();
    const sourceGroup = await screen.findByRole("heading", { name: "研究" });
    const targetGroup = screen.getByRole("heading", { name: "开发" });
    const source = screen.getByRole("button", { name: "伙伴 1" });
    const target = screen.getByRole("button", { name: "伙伴 3" });
    source.focus();

    act(() =>
      navigationGroups.finishDrag?.({
        activatorEvent: new MouseEvent("mousedown"),
        active: {
          id: "waker:waker-1",
          rect: { current: { translated: { top: -4, height: 20 } } },
        },
        over: { id: "waker:waker-3", rect: { top: 0, height: 20 } },
      } as unknown as DragEndEvent),
    );
    expect(targetGroup.nextElementSibling).toContainElement(source);
    expect(targetGroup.nextElementSibling?.nextElementSibling).toContainElement(
      target,
    );
    expect(source).toHaveFocus();
    expect(sourceGroup.nextElementSibling).toContainElement(
      screen.getByRole("button", { name: "伙伴 2" }),
    );
    expect(navigationGroups.finishDrag).toBeUndefined();
    expect(source).not.toHaveAttribute("aria-roledescription");
    await waitFor(() =>
      expect(navigationGroups.place).toHaveBeenCalledTimes(1),
    );
    await act(async () => rejectPlacement(new Error("write failed")));
    await waitFor(() =>
      expect(sourceGroup.nextElementSibling).toContainElement(source),
    );
    expect(targetGroup.nextElementSibling).toContainElement(target);
    expect(source).toHaveFocus();
    await waitFor(() =>
      expect(navigationGroups.finishDrag).toBeTypeOf("function"),
    );
    expect(source).toHaveAttribute("aria-roledescription", "sortable");
  });

  it("复制通过原伙伴标识请求新伙伴", async () => {
    duplicateWaker.mockResolvedValueOnce({ wakerId: "new-partner" });
    renderLayout();
    fireEvent.contextMenu(screen.getByRole("button", { name: "伙伴 1" }));
    await userEvent
      .setup()
      .click(screen.getByRole("menuitem", { name: "复制伙伴" }));
    await waitFor(() =>
      expect(duplicateWaker).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { wakerId: "waker-1" },
          body: { requestId: expect.any(String) },
        }),
        expect.anything(),
      ),
    );
  });

  it("顶栏左侧依次显示侧栏开关、全局搜索和通知，右侧显示后退和前进", async () => {
    const user = userEvent.setup();
    renderLayout({
      sidebarToolbar: (
        <>
          <button disabled>后退</button>
          <button>前进</button>
        </>
      ),
      notificationBell: <button>通知入口</button>,
    });
    const bell = screen.getByRole("button", { name: "通知入口" });
    const toolbar = bell.closest("[data-app-sidebar-toolbar]") as HTMLElement;
    expect(toolbar).toHaveClass("justify-between");
    expect(toolbar).toHaveAttribute("data-desktop-drag-region");
    const back = screen.getByRole("button", { name: "后退" });
    const forward = screen.getByRole("button", { name: "前进" });
    const toggle = screen.getByRole("button", { name: "收起左侧栏" });
    const search = screen.getByRole("button", { name: "全局搜索" });
    expect(back.parentElement).toBe(toolbar.lastElementChild);
    expect(back.parentElement).toHaveAttribute("data-desktop-no-drag-region");
    expect(forward.parentElement).toBe(back.parentElement);
    expect(toggle.parentElement).toBe(toolbar.firstElementChild);
    expect(toggle.parentElement).toHaveAttribute("data-desktop-no-drag-region");
    expect(bell.parentElement).toBe(toggle.parentElement);
    expect(within(toolbar).getAllByRole("button")).toEqual([
      toggle,
      search,
      bell,
      back,
      forward,
    ]);
    act(() => toggle.focus());
    for (const button of [search, bell, forward]) {
      await user.tab();
      expect(button).toHaveFocus();
    }
    expect(
      screen.getByRole("navigation", { name: "模块导航" }),
    ).not.toContainElement(bell);
  });

  it("模块栏首项显示聊天图标和悬停提示，展开的侧栏提供收起入口", async () => {
    const user = userEvent.setup();
    renderLayout({
      renderTitlebar: () => <header aria-label="内容顶栏">当前内容</header>,
      sidebarToolbar: <button>实体后退</button>,
    });
    const header = screen.getByRole("banner", { name: "内容顶栏" });
    const sidebar = document.querySelector("[data-app-context-sidebar]");
    const rail = screen.getByRole("navigation", { name: "模块导航" });
    const chat = within(rail).getByRole("button", { name: "聊天" });
    expect(rail.parentElement?.firstElementChild).toBe(rail);
    expect(within(rail).getAllByRole("button")[0]).toBe(chat);
    expect(chat.querySelector(".lucide-messages-square")).toBeInTheDocument();
    expect(sidebar).not.toContainElement(header);
    expect(screen.getByRole("region", { name: "场景工作区" })).toContainElement(
      header,
    );
    expect(screen.getByRole("button", { name: "筛选聊天" })).toBeVisible();
    expect(screen.getByRole("button", { name: "实体后退" })).toBeVisible();
    expect(screen.getByRole("button", { name: "收起左侧栏" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    await user.hover(chat);
    expect(await screen.findByRole("tooltip", { name: "聊天" })).toBeVisible();
  });

  it.each([
    ["desktop", "darwin"],
    ["desktop", undefined],
    ["web", undefined],
  ] as const)(
    "%s宿主原生控件%s不改变38px区域顶行",
    (kind, nativeWindowControls) => {
      configurePlatform({
        ...platform(),
        kind,
        chrome: { navigationInset: 72, nativeWindowControls },
      });
      renderLayout();
      expect(document.querySelector("[data-app-workspace-frame]")).toHaveStyle({
        "--shell-sidebar-header-height": "38px",
        "--shell-navigation-leading-inset": "72px",
        "--shell-sidebar-header-inset":
          nativeWindowControls === "darwin"
            ? "max(24px, var(--shell-navigation-leading-inset) / var(--interface-scale, 1) - var(--shell-rail-width))"
            : "12px",
      });
      expect(document.querySelector("[data-scene-chrome-host]")).toHaveClass(
        "h-(--shell-titlebar-height)",
      );
    },
  );

  it("所有模块保留左上toolbar，无sidebar正文时正文跨frame且原Entity保活", async () => {
    const user = userEvent.setup();
    renderLayout({
      navigationPreferences: { globalSidebarCollapsed: false },
      sidebarToolbar: <button>实体后退</button>,
    });
    const toolbarAction = screen.getByRole("button", { name: "实体后退" });
    const entity = document.querySelector("[data-collapsed=false]");
    const main = screen.getByText("主内容");
    await user.click(screen.getByRole("button", { name: "用量统计" }));
    expect(screen.getByRole("button", { name: "实体后退" })).toBe(
      toolbarAction,
    );
    expect(entity).toBeInTheDocument();
    expect(entity).not.toBeVisible();
    expect(entity?.closest("[inert]")).not.toBeNull();
    expect(screen.getByRole("region", { name: "场景工作区" })).toHaveAttribute(
      "data-content-spans-sidebar",
    );
    expect(screen.getByText("主内容")).toBe(main);
    await user.click(screen.getByRole("button", { name: "资源库" }));
    expect(screen.getByRole("button", { name: "实体后退" })).toBe(
      toolbarAction,
    );
    expect(entity).not.toBeVisible();
    await user.click(screen.getByRole("button", { name: "聊天" }));
    expect(document.querySelector("[data-collapsed=false]")).toBe(entity);
    expect(entity).toBeVisible();
  });

  it.each(["/resources", "/usage", "/work-board", "/automatic-tasks"])(
    "非伙伴模块%s隐藏伙伴右下history，原实体列表仍保活",
    (entry) => {
      renderLayout({ initialEntry: entry });
      expect(
        document.querySelector("[data-sidebar-entity-body]"),
      ).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "查看历史会话" })).toBeNull();
    },
  );

  it("侧栏收起时仍能从设置搜索所有资源和自动任务，连续输入只查最终关键词", async () => {
    const { queries, plugins } = mockConversationSearch();
    const user = userEvent.setup();
    renderLayout({
      initialEntry: "/settings/general",
      navigationPreferences: { globalSidebarCollapsed: true },
    });
    await user.keyboard("{Control>}k{/Control}");
    const search = await screen.findByRole("searchbox", { name: "全局搜索" });
    await waitFor(() => expect(queries).toHaveBeenCalledTimes(1));
    expect(plugins).not.toHaveBeenCalled();
    fireEvent.change(search, { target: { value: "De" } });
    fireEvent.change(search, { target: { value: "Demo" } });
    const dialog = within(screen.getByRole("dialog"));
    for (const [name, href] of Object.entries({
      "Demo Skill": "/resources/skills/s",
      "Demo MCP": "/resources/connectors/m?wakerId=w1",
      "Demo Plugin": "/resources/plugins/p",
      "Demo Catalog": "/resources/plugins/catalog/a%2Fb",
      "Demo Workflow": "/workflows/f",
      "Demo Partner": "/chat/main/waker/beyond-sidebar",
      "Demo Task": "/automatic-tasks/a",
    }))
      expect(await dialog.findByRole("link", { name })).toHaveAttribute(
        "href",
        href,
      );
    const pluginRow = dialog.getByRole("link", { name: "Demo Plugin" });
    expect(pluginRow.querySelector("img")).toHaveAttribute(
      "src",
      "data:image/png;base64,YQ==",
    );
    expect(
      dialog
        .getByRole("link", { name: "Demo Catalog" })
        .querySelector("svg.lucide-file-code-corner"),
    ).not.toBeNull();
    expect(dialog.getByRole("link", { name: "Demo Work" })).toHaveAttribute(
      "href",
      mainConversationHref({
        kind: "waker",
        id: "waker-6",
        workChatId: "work1",
      }),
    );
    expect(queries.mock.calls.map(([q]) => q)).toEqual(["", "Demo"]);
    expect(plugins.mock.calls).toEqual([["Demo"]]);
    await user.click(dialog.getByRole("link", { name: "Demo Task" }));
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      "/automatic-tasks/a",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("上次搜索未结束时切词取消旧请求，插件失败仍可用工作区结果并单独重试", async () => {
    const { queries, server, base } = mockConversationSearch();
    const aborted = vi.fn();
    const started = vi.fn();
    let fail = true;
    server.use(
      http.get(`${base}/api/v1/search`, async ({ request }) => {
        if (new URL(request.url).searchParams.get("query") !== "slow") return;
        started();
        await new Promise<void>((resolve) =>
          request.signal.addEventListener(
            "abort",
            () => {
              aborted();
              resolve();
            },
            { once: true },
          ),
        );
        return HttpResponse.json({ tasks: [{ id: "stale", title: "旧任务" }] });
      }),
      http.get(`${base}/api/v1/plugins/browse`, ({ request }) => {
        if (fail && new URL(request.url).searchParams.get("query") === "Demo") {
          fail = false;
          return new HttpResponse(null, { status: 500 });
        }
      }),
    );
    const user = userEvent.setup();
    renderLayout({ initialEntry: "/automatic-tasks" });
    await user.click(screen.getByRole("button", { name: "全局搜索" }));
    const input = screen.getByRole("searchbox");
    fireEvent.change(input, { target: { value: "slow" } });
    await waitFor(() => expect(started).toHaveBeenCalledOnce());
    fireEvent.change(input, { target: { value: "Demo" } });
    expect(
      await screen.findByRole("link", { name: "Demo Task" }),
    ).toBeVisible();
    expect(aborted).toHaveBeenCalledOnce();
    expect(screen.queryByText("旧任务")).toBeNull();
    expect(await screen.findByText("插件结果加载失败")).toHaveAttribute(
      "role",
      "status",
    );
    await user.click(await screen.findByRole("button", { name: "重试" }));
    expect(input).toHaveFocus();
    expect(
      await screen.findByRole("link", { name: "Demo Plugin" }),
    ).toBeVisible();
    expect(screen.queryByText("插件结果加载失败")).toBeNull();
    expect(queries.mock.calls.filter(([q]) => q === "Demo")).toHaveLength(1);
  });

  it("跨模块搜索设置关键词，清除后可直接回车跳转", async () => {
    mockConversationSearch();
    renderLayout({ initialEntry: "/resources" });
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "全局搜索" }));
    const input = screen.getByRole("searchbox");
    await user.type(input, "账号");
    expect(screen.getByRole("link", { name: "智能体与模型" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "消息接入" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "清除搜索" }));
    expect(screen.getByRole("link", { name: "消息接入" })).toBeVisible();
    await user.type(input, "语义检索{Enter}");
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      "/settings/memory",
    );
  });

  it("插件搜索续载失败后保留上一页，手动重试只补失败页", async () => {
    const end = observeSearchEnd();
    const { server, base, queries } = mockConversationSearch();
    const pages: string[] = [];
    server.use(
      http.get(`${base}/api/v1/plugins/browse`, ({ request }) => {
        const page = new URL(request.url).searchParams.get("pageNum") ?? "";
        pages.push(page);
        if (pages.length === 2) return new HttpResponse(null, { status: 500 });
        return HttpResponse.json({
          entries: [{ name: `Plugin ${page}`, pluginId: page }],
          hasMore: page === "1",
        });
      }),
    );
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole("button", { name: "全局搜索" }));
    await user.type(screen.getByRole("searchbox"), "Plugin");
    await screen.findByRole("link", { name: "Plugin 1" });
    await waitFor(() => expect(end.active()).toBe(true));
    end.setVisible(true);
    expect(await screen.findByText("插件结果加载失败")).toBeVisible();
    expect(end.active()).toBe(false);
    expect(screen.getByRole("link", { name: "Plugin 1" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByRole("link", { name: "Plugin 2" })).toBeVisible();
    expect(pages).toEqual(["1", "2", "2"]);
    expect(queries.mock.calls.filter(([q]) => q)).toHaveLength(1);
  });

  it("搜索滚动到底部自动续载历史会话，保留输入焦点并在末页停止", async () => {
    const end = observeSearchEnd();
    const { queries, plugins } = mockConversationSearch();
    const user = userEvent.setup();
    renderLayout();
    const trigger = screen.getByRole("button", { name: "全局搜索" });
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByText("服务端深处的会话")).not.toBeInTheDocument();
    await user.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "全局搜索" });
    const search = within(dialog).getByRole("searchbox", { name: "全局搜索" });
    expect(search).toHaveFocus();
    await user.type(search, "服务端深处的会话");
    expect(await within(dialog).findByText("服务端深处的会话")).toBeVisible();
    expect(
      within(dialog).queryByRole("button", { name: "加载更多" }),
    ).toBeNull();
    await waitFor(() => expect(end.active()).toBe(true));
    end.setVisible(false);
    expect(queries.mock.calls.filter(([q]) => q)).toHaveLength(1);
    end.setVisible(true);
    end.setVisible(true);
    expect(
      await within(dialog).findByRole("link", {
        name: "服务端深处的会话（更早）",
      }),
    ).toBeVisible();
    expect(search).toHaveFocus();
    expect(end.active()).toBe(false);
    expect(queries.mock.calls.filter(([q]) => q)).toHaveLength(2);
    expect(plugins).toHaveBeenCalledTimes(1);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).toHaveAttribute("data-sidebar-search-restored");
    expect(screen.queryByRole("tooltip")).toBeNull();
    await user.tab();
    expect(trigger).not.toHaveAttribute("data-sidebar-search-restored");
    await user.tab({ shift: true });
    expect(trigger).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("searchbox")).toHaveFocus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(trigger).not.toHaveAttribute("data-sidebar-search-restored");
    expect(dialog).not.toBeInTheDocument();
  });

  it("搜索按时间展示最近五条任务会话，分组和数字快捷键可导航", async () => {
    mockConversationSearch();
    history.extraPartnerChat = true;
    history.nextPage = true;
    const user = userEvent.setup();
    renderLayout({
      channels: [{ channel: { id: "team-1", name: "研发团队" } }],
      navigationPreferences: { conversationSidebarView: "conversations" },
    });
    const sidebar = screen.getByRole("region", { name: "会话" });
    await user.click(
      await within(sidebar).findByRole("button", { name: "加载更多" }),
    );
    await within(sidebar).findByRole("link", {
      name: "其他伙伴更早的会话",
    });
    await user.click(screen.getByRole("button", { name: "全局搜索" }));
    const results = within(
      screen.getByRole("region", { name: "全局搜索结果" }),
    );
    const tasks = within(
      await results.findByRole("group", { name: "任务会话" }),
    );
    const rows = tasks.getAllByRole("link");
    expect(rows).toHaveLength(5);
    expect(rows[0]).toHaveAccessibleName("项目会话");
    expect(tasks.getByRole("link", { name: "团队项目会话" })).toBeVisible();
    expect(
      tasks.queryByRole("link", { name: "其他伙伴更早的会话" }),
    ).toBeNull();
    const input = screen.getByRole("searchbox");
    await user.keyboard("{Tab}");
    expect(input).toHaveAttribute(
      "aria-activedescendant",
      results.getByRole("link", { name: "伙伴 1" }).id,
    );
    await user.keyboard("{Shift>}{Tab}{/Shift}");
    expect(input).toHaveAttribute("aria-activedescendant", rows[0]?.id);
    const href = rows[4]?.getAttribute("href");
    await user.keyboard("{Control>}5{/Control}");
    expect(screen.queryByRole("dialog", { name: "全局搜索" })).toBeNull();
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      href ?? "missing",
    );
  });

  it("左侧用两个图标切换列表，关闭搜索后返回当前列表", async () => {
    mockConversationSearch();
    const user = userEvent.setup();
    renderLayout();
    const main = screen.getByText("主内容");
    const route = screen.getByTestId("current-route").textContent;
    const view = screen.getByRole("radiogroup", { name: "左侧栏视图" });
    const modes = within(view).getAllByRole("radio");
    expect(modes).toHaveLength(2);
    for (const mode of modes) {
      expect(mode).toHaveTextContent("");
      expect(mode.querySelector("svg")).not.toBeNull();
    }
    const conversations = within(view).getByRole("radio", { name: "会话" });
    expect(conversations.querySelector("svg.lucide-list-todo")).not.toBeNull();
    await user.click(conversations);
    expect(
      await within(screen.getByRole("region", { name: "会话" })).findByText(
        "项目会话",
      ),
    ).toBeVisible();
    expect(screen.getByText("主内容")).toBe(main);
    expect(screen.getByTestId("current-route")).toHaveTextContent(route ?? "");
    expect(screen.queryByRole("button", { name: "查看历史会话" })).toBeNull();
    const taskSearch = screen.getByRole("button", { name: "全局搜索" });
    await user.click(taskSearch);
    await user.keyboard("{Escape}");
    await waitFor(() => expect(taskSearch).toHaveFocus());
    expect(taskSearch).toHaveAttribute("data-sidebar-search-restored");
    await user.keyboard("{Control>}k{/Control}");
    const search = screen.getByRole("searchbox", { name: "全局搜索" });
    expect(search).toHaveFocus();
    await user.type(search, "项目会话");
    expect(
      await within(
        screen.getByRole("region", { name: "全局搜索结果" }),
      ).findByText("项目会话"),
    ).toBeVisible();
    const dialog = screen.getByRole("dialog", { name: "全局搜索" });
    expect(within(dialog).queryByText("临时会话")).toBeNull();
    await user.click(screen.getByRole("button", { name: "关闭搜索" }));
    await waitFor(() => expect(taskSearch).toHaveFocus());
    expect(taskSearch).not.toHaveAttribute("data-sidebar-search-restored");
    const restoredModes = screen.getByRole("radiogroup", {
      name: "左侧栏视图",
    });
    expect(
      within(restoredModes).getByRole("radio", { name: "会话" }),
    ).toBeChecked();
    await user.click(
      within(restoredModes).getByRole("radio", { name: "伙伴" }),
    );
    expect(screen.getByRole("navigation", { name: "伙伴" })).toBeVisible();
  });

  it("搜索伙伴与团队时使用对应头像，选中结果切换到主体的主会话", async () => {
    mockConversationSearch();
    const user = userEvent.setup();
    renderLayout({
      channels: [
        {
          channel: { id: "team-1", name: "研发团队" },
          members: [{ waker: wakers[0] }],
        },
      ],
    });
    const openSearch = async () => {
      await user.click(screen.getByRole("button", { name: "全局搜索" }));
      return within(screen.getByRole("dialog", { name: "全局搜索" }));
    };
    const partnerSearch = await openSearch();
    expect(partnerSearch.getByRole("searchbox")).toHaveAttribute(
      "placeholder",
      "搜索会话、伙伴、团队、资源、自动任务和设置…",
    );
    await user.type(partnerSearch.getByRole("searchbox"), "伙伴 1");
    const bot = await partnerSearch.findByRole("link", { name: "伙伴 1" });
    expect(bot.querySelector("svg[data-companion-avatar]")).toHaveAttribute(
      "data-shape",
      "nuage",
    );
    expect(bot).toHaveAttribute("href", "/chat/main/waker/waker-1");
    await user.keyboard("{ArrowDown}{Enter}");
    const route = screen.getByTestId("current-route");
    expect(route).toHaveTextContent("/chat/main/waker/waker-1");
    expect(route).toHaveAttribute("data-chat-panel-owner", "waker:waker-1");
    expect(screen.queryByRole("dialog", { name: "全局搜索" })).toBeNull();

    const teamSearch = await openSearch();
    await user.type(teamSearch.getByRole("searchbox"), "研发");
    const team = await teamSearch.findByRole("link", { name: "研发团队" });
    expect(team.querySelector("svg[data-companion-avatar]")).toHaveAttribute(
      "data-shape",
      "nuage",
    );
    await user.click(team);
    expect(route).toHaveTextContent("/chat/main/team/team-1");
    expect(route).toHaveAttribute("data-chat-panel-owner", "team:team-1");
    expect(screen.queryByRole("dialog", { name: "全局搜索" })).toBeNull();
  });

  it("搜索匹配所有主体，展示会话归属并支持键盘打开", async () => {
    mockConversationSearch();
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole("button", { name: "全局搜索" }));
    const dialog = screen.getByRole("dialog", { name: "全局搜索" });
    expect(
      within(dialog).queryByRole("button", { name: "会话范围" }),
    ).toBeNull();
    const search = within(dialog).getByRole("searchbox");
    expect(search).toHaveFocus();
    await user.type(search, "服务端深处的会话");
    const result = await within(dialog).findByRole("link", {
      name: "服务端深处的会话",
    });
    expect(result).toHaveAccessibleDescription("伙伴 6");
    expect(result.querySelector("mark")).toHaveTextContent("服务端深处的会话");
    await user.keyboard("{ArrowDown}");
    expect(search).toHaveFocus();
    expect(search).toHaveAttribute("aria-activedescendant", result.id);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("dialog", { name: "全局搜索" })).toBeNull();
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      result.getAttribute("href") ?? "",
    );
    expect(screen.getByTestId("current-route")).toHaveAttribute(
      "data-chat-panel-owner",
      "waker:waker-6",
    );
  });

  it("收起隐藏左栏并释放正文空间，键盘展开恢复宽度与原导航", async () => {
    mockConversationSearch();
    const user = userEvent.setup();
    renderLayout({
      navigationPreferences: { contextSidebarWidth: 300 },
      sidebarToolbar: <button>实体后退</button>,
      notificationBell: <button>通知入口</button>,
    });
    const frame = document.querySelector("[data-app-workspace-frame]");
    const scene = screen.getByRole("region", { name: "场景工作区" });
    const main = screen.getByText("主内容");
    const rail = screen.getByRole("navigation", { name: "模块导航" });
    const entityList = screen.getByRole("button", { name: "筛选聊天" });
    const toggle = screen.getByRole("button", { name: "收起左侧栏" });
    const bell = screen.getByRole("button", { name: "通知入口" });
    const panelIcon = toggle.querySelector("svg");
    const sceneClass = scene.className;
    expect(frame).not.toHaveClass("transition-[grid-template-columns]");
    expect(toggle.nextElementSibling).toBe(
      screen.getByRole("button", { name: "全局搜索" }),
    );
    expect(toggle.nextElementSibling?.nextElementSibling).toBe(bell);
    await user.click(toggle);
    expect(screen.getByRole("button", { name: "展开左侧栏" })).toBe(toggle);
    expect(toggle.querySelector("svg")).toBe(panelIcon);
    expect(toggle.nextElementSibling).toBe(
      screen.getByRole("button", { name: "全局搜索" }),
    );
    expect(toggle.nextElementSibling?.nextElementSibling).toBe(bell);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveFocus();
    expect(screen.getByRole("button", { name: "实体后退" })).toBeVisible();
    expect(bell).toBeVisible();
    expect(screen.queryByRole("button", { name: "筛选聊天" })).toBeNull();
    expect(entityList.closest("[inert]")).toHaveAttribute(
      "id",
      toggle.getAttribute("aria-controls"),
    );
    expect(scene).toHaveAttribute("data-content-spans-sidebar");
    expect(scene.className).toBe(sceneClass);
    expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "0px" });
    expect(frame).toHaveStyle({ "--shell-sidebar-layout-width": "0px" });
    expect(
      screen.queryByRole("separator", { name: "调整模块侧栏宽度" }),
    ).toBeNull();
    expect(screen.getByText("主内容")).toBe(main);
    expect(screen.getByRole("navigation", { name: "模块导航" })).toBe(rail);
    await user.keyboard("{Enter}");
    expect(screen.getByRole("button", { name: "收起左侧栏" })).toBe(toggle);
    expect(entityList).toBeVisible();
    expect(scene).not.toHaveAttribute("data-content-spans-sidebar");
    expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "301px" });
    expect(frame).toHaveStyle({ "--shell-sidebar-layout-width": "301px" });
    expect(
      screen.getByRole("separator", { name: "调整模块侧栏宽度" }),
    ).toHaveAttribute("aria-valuenow", "300");
    await user.click(screen.getByRole("button", { name: "全局搜索" }));
    expect(screen.getByRole("searchbox", { name: "全局搜索" })).toHaveFocus();
  });

  it("跨模块保持收起状态，有侧栏页面可重新展开", async () => {
    const user = userEvent.setup();
    renderLayout({ navigationPreferences: { globalSidebarCollapsed: true } });
    expect(screen.queryByRole("button", { name: "筛选聊天" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "用量统计" }));
    expect(screen.queryByRole("button", { name: "展开左侧栏" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "资源库" }));
    expect(screen.queryByRole("button", { name: "技能" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(screen.queryByRole("navigation", { name: "设置菜单" })).toBeNull();
    const toggle = screen.getByRole("button", { name: "展开左侧栏" });
    expect(toggle.closest("[data-app-sidebar-toolbar]")).not.toBeNull();
    await user.click(toggle);
    const menu = screen.getByRole("navigation", { name: "设置菜单" });
    expect(menu).toBeVisible();
    const inactive = within(menu).getByRole("button", { name: "通知" });
    const active = within(menu).getByRole("button", { name: "偏好设置" });
    expect(screen.getAllByRole("button", { name: "收起左侧栏" })).toHaveLength(
      1,
    );
    await user.click(screen.getByRole("button", { name: "资源库" }));
    const skill = screen.getByRole("button", { name: "技能" });
    expect(skill).toBeVisible();
    expect(skill.className).toBe(inactive.className);
    expect(skill.closest("nav")?.className).toBe(menu.className);
    expect(screen.getByRole("button", { name: "插件" }).className).toBe(
      active.className,
    );
    expect(screen.getByRole("button", { name: "收起左侧栏" })).toBe(toggle);
  });

  it("拖动到216px即停止，键盘Home/End仍调整正常宽度且不触发收起", () => {
    renderLayout({
      navigationPreferences: {
        contextSidebarWidth: 280,
      },
    });
    const handle = screen.getByRole("separator", { name: "调整模块侧栏宽度" });
    expect(handle).toHaveAttribute("aria-valuemin", "216");
    fireEvent.mouseDown(handle, { clientX: 280 });
    fireEvent.mouseUp(document, { clientX: 88 });
    expect(handle).toHaveAttribute("aria-valuenow", "216");
    expect(screen.getByRole("button", { name: "筛选聊天" })).toBeVisible();
    fireEvent.keyDown(handle, { key: "End" });
    expect(handle).toHaveAttribute("aria-valuenow", "400");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(handle).toHaveAttribute("aria-valuenow", "216");
    fireEvent.doubleClick(handle);
    expect(handle).toHaveAttribute("aria-valuenow", "248");
    expect(screen.getByRole("button", { name: "收起左侧栏" })).toBeVisible();
  });

  it.each([
    ["/wakers/waker-6", "概览"],
    ["/wakers/waker-6/projects/project-1", "项目"],
    ["/wakers/waker-6/memory", "记忆"],
    ["/wakers/waker-6/resources?category=skills", "资源"],
    ["/wakers/waker-6/plugins/plugin-1/skills/skill-1", "资源"],
  ])(
    "详情及子路由%s左栏显示原伙伴功能导航，正文不再挂Dock",
    async (entry, label) => {
      renderLayout({ initialEntry: entry });
      const nav = await screen.findByRole("navigation", {
        name: "当前伙伴功能",
      });
      expect(
        document.querySelector("[data-app-context-sidebar]"),
      ).toContainElement(nav);
      expect(
        screen.getByRole("region", { name: "场景工作区" }),
      ).not.toContainElement(nav);
      expect(within(nav).getByRole("link", { name: label })).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(screen.queryByRole("navigation", { name: "伙伴" })).toBeNull();
      expect(
        document.querySelector("[data-sidebar-entity-body]"),
      ).toBeInTheDocument();
      expect(
        document.querySelector("[data-slot=detail-dock-overlay]"),
      ).toBeNull();
    },
  );

  it("详情导航切换与返回伙伴列表保持原Entity正文实例", async () => {
    const user = userEvent.setup();
    renderLayout({ initialEntry: "/wakers/waker-6" });
    const entity = document.querySelector("[data-sidebar-entity-body]");
    await user.click(await screen.findByRole("link", { name: "项目" }));
    expect(document.querySelector("[data-sidebar-entity-body]")).toBe(entity);
    expect(entity).not.toBeVisible();
    await user.click(
      within(screen.getByRole("navigation", { name: "模块导航" })).getByRole(
        "button",
        { name: "聊天" },
      ),
    );
    expect(document.querySelector("[data-sidebar-entity-body]")).toBe(entity);
    expect(entity).toBeVisible();
    expect(
      screen.queryByRole("navigation", { name: "当前伙伴功能" }),
    ).toBeNull();
  });

  it("伙伴聊天保留原伙伴团队列表，不切换详情导航或插入Dock", () => {
    renderLayout({ initialEntry: "/chat?wakerId=waker-6" });
    expect(screen.getByRole("navigation", { name: "伙伴" })).toBeVisible();
    expect(screen.getByRole("button", { name: "筛选聊天" })).toBeVisible();
    expect(
      screen.queryByRole("navigation", { name: "当前伙伴功能" }),
    ).toBeNull();
    expect(
      document.querySelector("[data-slot=detail-dock-overlay]"),
    ).toBeNull();
  });

  it.each([
    { mode: "waker", name: "伙伴 1", wakerId: "waker-1", teamId: null },
    { mode: "team", name: "研发团队", wakerId: null, teamId: "team-1" },
  ] as const)(
    "$name 通过侧栏右键或键盘菜单打开该身份的新会话",
    async ({ mode, name, wakerId, teamId }) => {
      const user = userEvent.setup();
      renderLayout({
        channels: [{ channel: { id: "team-1", name: "研发团队" } }],
        navigationPreferences: { conversationFilter: mode },
      });
      const rail = screen.getByRole("navigation", {
        name: mode === "team" ? "团队" : "伙伴",
      });
      const row = within(rail).getByRole("button", { name });
      const route = screen.getByTestId("current-route");
      expect(
        within(rail).queryAllByRole("button", { name: "新建会话" }),
      ).toHaveLength(0);

      fireEvent.contextMenu(row);
      expect(route).toHaveTextContent("/chat?wakerId=waker-6");
      await user.click(
        await screen.findByRole("menuitem", { name: "新建会话" }),
      );
      const draftIdentity = () => {
        const url = new URL(route.textContent ?? "", "https://bot.local");
        if (teamId) {
          expect(url.pathname).toMatch(
            new RegExp(`^/chat/main/team/${teamId}/[0-9a-f]{32}$`),
          );
          return url.pathname;
        }
        expect(url.pathname).toBe("/chat");
        expect(url.searchParams.get("wakerId")).toBe(wakerId);
        const draft = url.searchParams.get("draftId");
        expect(draft).toBeTruthy();
        return draft;
      };
      const firstDraft = draftIdentity();

      row.focus();
      await user.keyboard("{Shift>}{F10}{/Shift}");
      expect(
        await screen.findByRole("menuitem", { name: "新建会话" }),
      ).toBeVisible();
      await user.keyboard("{Home}{Enter}");
      expect(draftIdentity()).not.toBe(firstDraft);
    },
  );

  it("完整视图沿用右下角唯一入口，不叠加伙伴history按钮", async () => {
    const user = userEvent.setup();
    renderLayout({ floatingChat: true });

    const launcher = await screen.findByRole("button", {
      name: "工作中，打开对话",
    });
    expect(launcher).toHaveAttribute("data-floating-chat-shell-launcher");
    expect(launcher).toHaveClass("size-control-hit-target");
    expect(launcher.firstElementChild).toHaveClass("h-control-corner-launcher");
    expect(
      screen.queryByRole("button", { name: "打开身份切换器，当前：伙伴 6" }),
    ).toBeNull();
    expect(
      document.querySelectorAll("[data-floating-chat-shell-launcher]"),
    ).toHaveLength(1);

    await user.click(launcher);
    expect(screen.getByRole("region", { name: "悬浮对话" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "查看历史会话" })).toBeNull();
    expect(
      document.querySelectorAll("[data-floating-chat-shell-launcher]"),
    ).toHaveLength(1);

    await user.click(screen.getByRole("button", { name: "退出完整视图" }));
    expect(
      screen.queryByRole("button", { name: "工作中，打开对话" }),
    ).toBeNull();
    expect(screen.getByRole("radio", { name: "会话" })).toBeVisible();
  });

  it("伙伴管理页面隐藏伙伴菜单并让主内容占据单列", () => {
    renderLayout({
      contextSidebarHidden: true,
      initialEntry: "/wakers",
      selectedPartnerId: "",
    });

    expect(
      screen.queryByRole("navigation", { name: "当前伙伴功能" }),
    ).toBeNull();
    expect(screen.getByRole("navigation", { name: "伙伴" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "打开身份切换器" })).toBeNull();
    expect(
      screen.getByRole("region", { name: "场景工作区" }).children[1],
    ).toHaveClass("grid-cols-[minmax(0,1fr)]");
  });

  it("保留左侧会话行的 CLI 模型、状态与打开路由", async () => {
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const list = screen.getByRole("region", { name: "会话" });
    const chat = await within(list).findByRole("link", { name: "项目会话" });
    expect(chat).toHaveAccessibleDescription(/^伙伴 6 · Codex · gpt-5\.6 .+/);
    const row = chat.parentElement;
    if (!row) throw new Error("会话行缺少容器");
    const menu = within(row).getByRole("button", {
      name: "会话“项目会话”操作",
    });
    const time = menu.parentElement?.querySelector("time");
    expect(time).toHaveAttribute("datetime");
    expect(time?.parentElement).toHaveClass(
      "col-start-1",
      "row-start-1",
      "pointer-events-none",
    );
    expect(menu).toHaveClass("col-start-1", "row-start-1");
    const route = screen.getByTestId("current-route").textContent;
    await user.click(menu);
    expect(
      await screen.findByRole("menuitem", { name: "重命名" }),
    ).toBeVisible();
    expect(screen.getByTestId("current-route").textContent).toBe(route);
    await user.keyboard("{Escape}");
    expect(within(chat).getByTitle("gpt-5.6")).toBeInTheDocument();
    expect(chat.querySelector("[data-history-status]")).toBeNull();
    const oldChat = within(list).getByRole("link", { name: "临时会话" });
    expect(oldChat.parentElement?.querySelector("time")).toHaveAttribute(
      "datetime",
    );
    expect(
      // 临时目录和项目甲分属两组，组间按中文名称排序，组内才按时间排序。
      oldChat.compareDocumentPosition(chat) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(oldChat).not.toHaveAttribute("aria-description");
    await user.click(oldChat);
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      "/chats/chat-folder",
    );
  });

  it("原生会话首屏未返回时，伙伴会话仍可直接读取下一页", async () => {
    history.nativeHistory = "pending";
    const user = userEvent.setup();
    history.nextPage = true;
    history.extraPartnerChat = true;
    renderLayout();
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const list = screen.getByRole("region", { name: "会话" });
    const loadMore = await within(list).findByRole("button", {
      name: "加载更多",
    });
    await user.click(loadMore);
    expect(
      await within(list).findByRole("link", { name: "更早的会话" }),
    ).toBeVisible();
    expect(
      await within(list).findByRole("link", { name: "其他伙伴更早的会话" }),
    ).toHaveAttribute("href", "/chats/chat-older-waker-2?wakerId=waker-2");
  });

  it("详情导航位于左侧，场景顶栏和主体保持各自内容边界", async () => {
    renderLayout({ initialEntry: "/wakers/waker-6" });

    const sceneSurface = screen.getByRole("region", { name: "场景工作区" });

    expect(sceneSurface).toContainElement(screen.getByText("主内容"));
    const navigation = await screen.findByRole("navigation", {
      name: "当前伙伴功能",
    });
    expect(sceneSurface).not.toContainElement(navigation);
    expect(
      document.querySelector("[data-app-context-sidebar]"),
    ).toContainElement(navigation);
    expect(
      screen.queryByRole("separator", { name: "调整上下文侧栏宽度" }),
    ).toBeNull();
    expect(sceneSurface).toHaveClass("overflow-hidden");
    expect(document.querySelector(".isolate")).toHaveStyle({
      "--shell-navigation-leading-inset": "8px",
    });
  });

  it("聊天场景的顶栏与正文共用左边界", () => {
    renderLayout({ sceneContentFlush: true });
    const sceneSurface = screen.getByRole("region", { name: "场景工作区" });
    expect(sceneSurface.children[1]).toHaveClass("pl-0");
    expect(sceneSurface.children[1]).not.toHaveClass("pl-4");
  });

  it.each([
    "/workflows/new",
    "/workflows/definition-1",
    "/workflows/definition-1/runs/run-1",
  ])("工作流 %s 不装配空侧栏并选中资源库", (initialEntry) => {
    renderLayout({
      initialEntry,
      selectedPartnerId: "",
    });
    expect(
      document.querySelector("[data-app-context-sidebar]"),
    ).toBeInTheDocument();
    expect(
      document.querySelector("[data-sidebar-entity-body]"),
    ).not.toBeVisible();
    expect(screen.getByRole("region", { name: "场景工作区" })).toHaveAttribute(
      "data-content-spans-sidebar",
    );
    expect(
      screen.queryByRole("separator", { name: "调整模块侧栏宽度" }),
    ).toBeNull();
    expect(screen.getByRole("button", { name: "资源库" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.queryByRole("button", { name: "工作流" })).toBeNull();
    expect(screen.getByRole("navigation", { name: "模块导航" })).toBeVisible();
  });

  it("模块切换只更换模块侧栏，固定模块入口与内容保持挂载", async () => {
    const user = userEvent.setup();
    renderLayout();
    const rail = screen.getByRole("navigation", { name: "模块导航" });
    const main = screen.getByText("主内容");
    await user.click(within(rail).getByRole("button", { name: "资源库" }));
    expect(screen.queryByRole("navigation", { name: "伙伴" })).toBeNull();
    expect(screen.getByRole("button", { name: "技能" })).toBeVisible();
    expect(screen.getByRole("navigation", { name: "模块导航" })).toBe(rail);
    await user.click(within(rail).getByRole("button", { name: "设置" }));
    expect(screen.getByRole("navigation", { name: "设置菜单" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "技能" })).toBeNull();
    expect(screen.getByText("主内容")).toBe(main);
  });

  it.each(["/settings/general", "/resources"])(
    "%s 与伙伴侧栏共用宽度范围并支持拖动",
    (entry) => {
      renderLayout({
        initialEntry: entry,
        navigationPreferences: { contextSidebarWidth: 216 },
      });
      const frame = document.querySelector("[data-app-workspace-frame]");
      expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "217px" });
      const handle = screen.getByRole("separator", {
        name: "调整模块侧栏宽度",
      });
      fireEvent.mouseDown(handle, { clientX: 216 });
      expect(frame).toHaveClass("transition-none");
      fireEvent.mouseUp(document, { clientX: 300 });
      expect(frame).not.toHaveClass("transition-none");
      expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "301px" });
      expect(
        JSON.parse(
          screen.getByTestId("navigation-preferences").textContent || "{}",
        ),
      ).toMatchObject({ contextSidebarWidth: 300 });
      fireEvent.keyDown(handle, { key: "Home" });
      expect(handle).toHaveAttribute("aria-valuenow", "216");
      fireEvent.keyDown(handle, { key: "End" });
      expect(handle).toHaveAttribute("aria-valuenow", "400");
    },
  );

  it("资源库、设置和伙伴之间切换始终沿用最近调整的全局侧栏宽度", async () => {
    const user = userEvent.setup();
    renderLayout({ navigationPreferences: { contextSidebarWidth: 216 } });
    const frame = document.querySelector("[data-app-workspace-frame]");
    await user.click(screen.getByRole("button", { name: "资源库" }));
    expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "217px" });
    const handle = screen.getByRole("separator", { name: "调整模块侧栏宽度" });
    fireEvent.mouseDown(handle, { clientX: 216 });
    fireEvent.mouseUp(document, { clientX: 300 });
    await user.click(screen.getByRole("button", { name: "设置" }));
    expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "301px" });
    fireEvent.keyDown(
      screen.getByRole("separator", { name: "调整模块侧栏宽度" }),
      { key: "ArrowRight" },
    );
    await user.click(screen.getByRole("button", { name: "聊天" }));
    expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "313px" });
    await user.click(screen.getByRole("button", { name: "用量统计" }));
    expect(
      screen.queryByRole("separator", { name: "调整模块侧栏宽度" }),
    ).toBeNull();
    await user.click(screen.getByRole("button", { name: "资源库" }));
    expect(frame).toHaveStyle({ "--shell-sidebar-body-width": "313px" });
  });

  it("详情侧栏支持键盘切换原四个功能，并保持唯一选中入口", async () => {
    const user = userEvent.setup();
    renderLayout({ initialEntry: "/wakers/waker-6" });

    const menu = await screen.findByRole("navigation", {
      name: "当前伙伴功能",
    });
    const overview = within(menu).getByRole("link", { name: "概览" });
    expect(overview).toHaveAttribute("aria-current", "page");

    for (const [label, href] of [
      ["项目", "/wakers/waker-6/projects"],
      ["记忆", "/wakers/waker-6/memory"],
      ["资源", "/wakers/waker-6/resources"],
      ["概览", "/wakers/waker-6"],
    ]) {
      const link = within(menu).getByRole("link", { name: label });
      expect(link).toHaveAttribute("href", href);
      link.focus();
      await user.keyboard("{Enter}");
      expect(link).toHaveAttribute("aria-current", "page");
      expect(
        within(menu)
          .getAllByRole("link")
          .filter((item) => item.getAttribute("aria-current") === "page"),
      ).toEqual([link]);
    }
    expect(screen.getByText("主内容")).toBeVisible();
  });

  it.each([
    ["zh-CN", "未归类", "会话"],
    ["en-US", "Ungrouped", "Conversations"],
  ])(
    "%s 将默认空间合并为一个可折叠分组，保留单独的本地目录",
    async (language, label, historyLabel) => {
      await i18n.changeLanguage(language);
      try {
        const user = userEvent.setup();
        renderLayout();
        await user.click(screen.getByRole("radio", { name: historyLabel }));
        const group = await screen.findByRole("button", { name: label });
        expect(screen.getAllByRole("button", { name: label })).toHaveLength(1);
        expect(screen.getByText("临时会话甲")).toBeVisible();
        expect(screen.getByText("临时会话乙")).toBeVisible();
        expect(screen.getByText("临时会话")).toBeVisible();
        await user.click(group);
        expect(screen.queryByText("临时会话甲")).toBeNull();
        expect(screen.queryByText("临时会话乙")).toBeNull();
        expect(screen.getByText("临时会话")).toBeVisible();
        expect(screen.getByText("项目会话")).toBeVisible();
      } finally {
        await i18n.changeLanguage("zh-CN");
      }
    },
  );

  it("伙伴详情菜单不包含工作台的会话入口", async () => {
    renderLayout({ initialEntry: "/wakers/waker-6" });

    const menu = await screen.findByRole("navigation", {
      name: "当前伙伴功能",
    });
    expect(
      within(menu)
        .getAllByRole("link")
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual(["概览", "项目", "记忆", "资源"]);
    expect(within(menu).queryByText("伙伴 6")).toBeNull();
    expect(within(menu).queryByText("会话")).toBeNull();
    expect(screen.queryByRole("button", { name: "查看历史会话" })).toBeNull();
  });

  it("当前伙伴、其他伙伴和团队的任务共用项目分组，并按原归属打开", async () => {
    history.extraPartnerChat = true;
    const user = userEvent.setup();
    renderLayout({
      channels: [{ channel: { id: "team-1", name: "研发团队" } }],
    });
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const list = screen.getByRole("region", { name: "会话" });
    expect(await within(list).findByText("项目会话")).toBeVisible();
    const other = await within(list).findByRole("link", {
      name: "另一个伙伴的会话",
    });
    expect(other).toHaveAttribute("href", "/chats/chat-other?wakerId=waker-2");
    const teamChat = await within(list).findByRole("link", {
      name: /团队临时会话/,
    });
    expect(teamChat).toBeVisible();
    const unassigned = within(list).getByRole("button", { name: "未归类" });
    expect(other.closest("[data-sidebar-task-group]")).toBe(
      unassigned.closest("[data-sidebar-task-group]"),
    );
    expect(teamChat.closest("[data-sidebar-task-group]")).toBe(
      unassigned.closest("[data-sidebar-task-group]"),
    );
    expect(
      within(list).getAllByRole("button", { name: "未归类" }),
    ).toHaveLength(1);
    expect(
      within(list).getAllByRole("button", { name: "项目甲" }),
    ).toHaveLength(1);
    expect(
      within(list).queryByRole("heading", { name: /伙伴|研发团队/ }),
    ).toBeNull();
    await user.click(other);
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      "/chats/chat-other?wakerId=waker-2",
    );
  });

  it("折叠再展开项目只改变可见行，不重新分组排序已有会话", async () => {
    const user = userEvent.setup();
    renderLayout({
      navigationPreferences: { conversationSidebarView: "conversations" },
    });
    const list = within(screen.getByRole("region", { name: "会话" }));
    await list.findByText("项目会话");
    const project = await list.findByRole("button", { name: "项目甲" });
    const group = vi.spyOn(sidebarGroups, "groupSidebarTasks");
    try {
      await user.click(project);
      expect(list.queryByText("项目会话")).toBeNull();
      await user.click(project);
      expect(await list.findByText("项目会话")).toBeVisible();
      expect(group).not.toHaveBeenCalled();
    } finally {
      group.mockRestore();
    }
  });

  it("没有已登记项目时仍将伙伴和团队在同一本地目录下的任务归在一起", async () => {
    history.noProjects = true;
    history.teamLocalDirectory = true;
    const user = userEvent.setup();
    renderLayout({
      channels: [{ channel: { id: "team-1", name: "研发团队" } }],
    });
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const list = screen.getByRole("region", { name: "会话" });
    expect(
      await within(list).findByRole("link", { name: "项目会话" }),
    ).toBeVisible();
    const heading = within(list).getByRole("button", { name: "临时目录" });
    expect(heading).toHaveAttribute("title", "/tmp/临时目录");
    const local = heading.closest("[data-sidebar-task-group]");
    expect(local).toHaveAttribute(
      "data-sidebar-task-group",
      "directory:/tmp/临时目录",
    );
    expect(
      within(list)
        .getByRole("link", { name: "临时会话" })
        .closest("[data-sidebar-task-group]"),
    ).toBe(local);
    expect(
      within(list).getByRole("link", { name: "团队临时会话" }),
    ).toHaveAttribute("href", "/chat/main/team/team-1/thread-temp");
    expect(
      within(list)
        .getByRole("link", { name: "团队临时会话" })
        .closest("[data-sidebar-task-group]"),
    ).toBe(local);
    const ungrouped = within(list)
      .getByRole("button", { name: "未归类" })
      .closest("[data-sidebar-task-group]");
    expect(
      within(list)
        .getByRole("link", { name: "临时会话甲" })
        .closest("[data-sidebar-task-group]"),
    ).toBe(ungrouped);
    expect(
      within(list)
        .getByRole("link", { name: "临时会话乙" })
        .closest("[data-sidebar-task-group]"),
    ).toBe(ungrouped);
  });

  it("同名的个人和全局项目合并为一个分组", async () => {
    history.extraPartnerChat = true;
    history.sameNamedProject = true;
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const list = screen.getByRole("region", { name: "会话" });
    const first = await within(list).findByRole("link", { name: "项目会话" });
    const second = await within(list).findByRole("link", {
      name: "另一个伙伴的会话",
    });
    expect(
      within(list).getAllByRole("button", { name: "项目甲" }),
    ).toHaveLength(1);
    const group = first.closest("[data-sidebar-task-group]");
    expect(group).toHaveAttribute("data-sidebar-task-group", "project:项目甲");
    expect(second.closest("[data-sidebar-task-group]")).toBe(group);
  });

  it("任务行展示所属伙伴和会话的 CLI，页头先选伙伴再打开普通会话", async () => {
    const base = "http://task-partner-picker.test";
    const listPartners = vi.fn();
    const server = setupServer(
      http.get(`${base}/api/v1/wakers`, ({ request }) => {
        listPartners(new URL(request.url).searchParams.get("pageSize"));
        return HttpResponse.json({
          resources: wakers,
          totalSize: wakers.length,
        });
      }),
    );
    const config = apiClient.getConfig();
    apiClient.setConfig({ baseUrl: base });
    server.listen({ onUnhandledRequest: "bypass" });
    onTestFinished(() => {
      server.close();
      apiClient.setConfig(config);
    });
    const user = userEvent.setup();
    renderLayout({
      initialEntry: "/chats/thread-project?wakerId=waker-6&teamId=team-1",
      activeChatId: "thread-project",
      teamContext: { channelId: "team-1", threadId: "thread-project" },
      channels: [{ channel: { id: "team-1", name: "研发团队" } }],
      navigationPreferences: { conversationFilter: "team" },
    });
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const list = screen.getByRole("region", { name: "会话" });
    const chat = await within(list).findByRole("link", {
      name: /团队项目会话/,
    });
    expect(chat).toHaveAccessibleDescription(/伙伴 6 · Claude · claude-sonnet/);
    expect(chat).toHaveAttribute("aria-current", "page");
    const badge = within(chat).getByTitle("claude-sonnet");
    expect(badge).toHaveAttribute("data-history-runtime", "claude");
    expect(badge.querySelector("svg")).toHaveAttribute("width", "16");
    const newTask = within(list).getByRole("button", { name: "新建任务" });
    const olderChat = within(list).getByRole("link", { name: /团队临时会话/ });
    expect(within(olderChat).queryByTitle("claude-sonnet")).toBeNull();
    expect(listPartners).not.toHaveBeenCalled();
    await user.click(newTask);
    const picker = await screen.findByRole("dialog", { name: "新建任务" });
    expect(listPartners).toHaveBeenCalledExactlyOnceWith("10");
    const native = within(picker).getByRole("button", { name: "原生会话" });
    const partner = await within(picker).findByRole("button", {
      name: "伙伴 1",
    });
    expect(within(picker).queryByText("伙伴")).toBeNull();
    expect(native.nextElementSibling).toBe(partner);
    expect(native.querySelector("svg")).toHaveClass("size-avatar-xs");
    expect(partner.querySelector(".size-avatar-xs")).toBeInTheDocument();
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      /thread-project/,
    );
    await user.click(partner);
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      /^\/chat\?draftId=.+&wakerId=waker-1$/,
    );
  });

  it("切换左栏时沿用两页轨道，离屏页不能交互", async () => {
    const user = userEvent.setup();
    renderLayout();
    const track = document.querySelector("[data-sidebar-page-track]");
    const partners = track?.querySelector('[data-sidebar-page="partners"]');
    const conversations = track?.querySelector(
      '[data-sidebar-page="conversations"]',
    );

    expect(track).toHaveAttribute("data-sidebar-page-track", "partners");
    expect(conversations).toHaveAttribute("inert");
    await user.click(screen.getByRole("radio", { name: "会话" }));

    expect(track).toHaveAttribute("data-sidebar-page-track", "conversations");
    expect(partners).toHaveAttribute("inert");
    expect(conversations).not.toHaveAttribute("inert");
    expect(screen.getByRole("region", { name: "会话" })).toBe(conversations);
  });

  it("搜索后的筛选按钮可切换全部聊天、伙伴和团队，原列表行保持挂载", async () => {
    const user = userEvent.setup();
    renderLayout({
      channels: [{ channel: { id: "team-1", name: "研发团队" } }],
    });
    const filter = screen.getByRole("button", { name: "筛选聊天" });
    const search = screen.getByRole("button", { name: "全局搜索" });
    const title = screen.getByRole("heading", { name: "伙伴" });
    expect(title.nextElementSibling).toBe(filter);
    expect(search).toHaveTextContent(/^$/);
    expect(search.closest("[data-app-sidebar-toolbar]")).toBeTruthy();
    const bot = screen.getByRole("button", { name: "伙伴 1" });
    const channel = screen.getByRole("button", { name: /^研发团队/ });
    expect(bot).toBeVisible();
    expect(channel).toBeVisible();

    await user.click(filter);
    expect(
      screen.getByRole("menuitemradio", { name: "全部聊天" }),
    ).toBeChecked();
    await user.click(screen.getByRole("menuitemradio", { name: "团队" }));
    expect(bot).not.toBeVisible();
    expect(channel).toBeVisible();

    await user.click(filter);
    expect(screen.getByRole("menuitemradio", { name: "团队" })).toBeChecked();
    await user.click(screen.getByRole("menuitemradio", { name: "伙伴" }));
    expect(bot).toBeVisible();
    expect(channel).not.toBeVisible();

    await user.click(filter);
    await user.click(screen.getByRole("menuitemradio", { name: "全部聊天" }));
    expect(bot).toBeVisible();
    expect(channel).toBeVisible();

    await user.click(screen.getByRole("button", { name: "新建" }));
    expect(screen.getByRole("menuitem", { name: "新建伙伴" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "新建团队" })).toBeVisible();
  });

  it.each([
    {
      kind: "input",
      ownerKind: "main_conversation",
      label: "待输入",
      href: "/chat/main/waker/waker-2?request=request-1&requestChat=source-chat",
    },
    {
      kind: "approval",
      ownerKind: "main_conversation",
      label: "待审批",
      href: "/chat/main/waker/waker-2?request=request-1&requestChat=source-chat",
    },
  ] as const)(
    "需要我的 $label 角标打开原请求",
    async ({ kind, ownerKind, label, href }) => {
      const user = userEvent.setup();
      renderLayout({
        executorAttention: new Map([
          [
            "waker-2",
            {
              requestKinds: [kind],
              requests: [
                {
                  kind,
                  ownerKind: "chat",
                  chatId: "ordinary",
                  requestId: "other",
                },
                {
                  kind,
                  ownerKind,
                  wakerId: "waker-2",
                  chatId: "source-chat",
                  requestId: "request-1",
                },
              ],
            },
          ],
        ]),
      });

      expect(
        screen.getByRole("heading", { name: "需要我，1 位伙伴" }),
      ).toBeVisible();
      await user.click(screen.getByRole("button", { name: label }));
      const route = screen.getByTestId("current-route");
      expect(route).toHaveTextContent(href);
      expect(route).toHaveAttribute("data-chat-panel-owner", "waker:waker-2");
    },
  );

  it("Bot 分页时保留已有伙伴，只在列表底部显示行骨架", () => {
    renderLayout({
      taskOwnerPagination: {
        hasMore: true,
        pending: true,
        onLoadMore: vi.fn(),
      },
    });
    const loading = screen.getByRole("status", { name: "正在加载…" });
    const panel = loading.closest("[data-sidebar-page=partners]");
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading.querySelector("[data-entity-row-loading]")).toBeVisible();
    expect(loading.textContent).toBe("");
    expect(panel).toContainElement(
      screen.getByRole("button", { name: "伙伴 1" }),
    );
    expect(screen.getByRole("radio", { name: "会话" })).toBeEnabled();
  });

  it("只在任务列表显示首次加载骨架，保持页头和切换可用", async () => {
    let releaseFirstPage: (() => void) | undefined;
    history.firstPageGate = new Promise<void>((resolve) => {
      releaseFirstPage = resolve;
    });
    onTestFinished(() => releaseFirstPage?.());
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole("radio", { name: "会话" }));

    const panel = screen.getByRole("region", { name: "会话" });
    const loading = within(panel).getByRole("status", { name: "正在载入会话" });
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
    expect(loading.closest("[data-chat-history-list]")).toBeInTheDocument();
    expect(within(panel).getByRole("heading", { name: "任务" })).toBeVisible();
    expect(screen.getByRole("radio", { name: "伙伴" })).toBeEnabled();

    releaseFirstPage?.();
    expect(await within(panel).findByText("项目会话")).toBeVisible();
    expect(loading).not.toBeInTheDocument();
  });

  it("任务页头和已添加的空项目分组保留", async () => {
    const user = userEvent.setup();
    renderLayout({
      navigationPreferences: { sidebarProjectIds: ["project-empty"] },
    });
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const historyPanel = screen.getByRole("region", { name: "会话" });
    expect(historyPanel.querySelector("[data-chat-history-list]")).toHaveClass(
      "overflow-y-auto",
    );
    expect(
      within(historyPanel).getByRole("heading", { name: "任务" }),
    ).toBeVisible();
    expect(
      within(historyPanel).getByRole("button", { name: "新建任务" }),
    ).toBeVisible();
    expect(
      within(historyPanel).getByRole("button", { name: "添加项目" }),
    ).toBeVisible();
    expect(
      within(historyPanel).queryByRole("combobox", { name: "会话范围" }),
    ).toBeNull();
    expect(
      within(historyPanel).queryByRole("button", { name: "伙伴 6，工作中" }),
    ).toBeNull();
    expect(
      within(historyPanel).queryByRole("button", { name: "置顶" }),
    ).toBeNull();
    expect(
      within(historyPanel).queryByRole("link", { name: "对话任务" }),
    ).toBeNull();
    const projectGroup = await screen.findByRole("button", { name: "项目甲" });
    expect(projectGroup).toBeVisible();
    const noProject = screen.getByRole("button", { name: "未归类" });
    expect(
      noProject.querySelector(".lucide-circle-dashed"),
    ).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "空项目" })).toBeVisible();
    expect(screen.getAllByText("项目会话")).toHaveLength(1);
    expect(screen.getByText("临时会话")).toBeVisible();
    expect(screen.getByText("项目会话").closest("li")).toHaveClass("pl-3");
    for (const menuButton of screen.getAllByRole("button", {
      name: "会话“项目会话”操作",
    })) {
      expect(menuButton).toHaveClass("hover:bg-transparent");
    }
    expect(projectGroup.querySelector(".lucide-chevron-down")).toHaveClass(
      "opacity-0",
    );

    await user.click(projectGroup);

    expect(projectGroup).toHaveAttribute("aria-expanded", "false");
    const collapsedChevron = projectGroup.querySelector(
      ".lucide-chevron-right",
    );
    expect(collapsedChevron).toHaveClass(
      "opacity-0",
      "group-hover/group:opacity-100",
      "group-focus-visible/toggle:opacity-100",
    );
    expect(collapsedChevron).not.toHaveClass(
      "group-focus-within/group:opacity-100",
    );
  });

  it("未配置伙伴时仍能搜索并打开原生会话", async () => {
    const base = "http://native-search.test";
    const server = setupServer(
      http.get(`${base}/api/v1/plugins/browse`, () =>
        HttpResponse.json({ entries: [] }),
      ),
      http.get(`${base}/api/v1/search`, ({ request }) => {
        const params = new URL(request.url).searchParams;
        const matches = params.get("query") === "原生";
        return HttpResponse.json({
          chats: matches
            ? [
                {
                  id: "native-2",
                  chatMode: "cli",
                  title: "原生匹配",
                  lastRuntimeId: "cursor",
                },
              ]
            : [],
        });
      }),
    );
    const config = apiClient.getConfig();
    apiClient.setConfig({ baseUrl: base });
    server.listen({ onUnhandledRequest: "error" });
    onTestFinished(() => {
      server.close();
      apiClient.setConfig(config);
    });
    const user = userEvent.setup();
    renderLayout({ withoutPartners: true, selectedPartnerId: "" });
    await user.click(screen.getByRole("button", { name: "全局搜索" }));
    await user.type(
      screen.getByRole("searchbox", { name: "全局搜索" }),
      "原生",
    );
    const match = await screen.findByRole("link", { name: "原生匹配" });
    expect(match).toHaveAttribute("href", "/chats/native-2?chatMode=cli");
    await user.click(match);
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      "/chats/native-2?chatMode=cli",
    );
  });
  it.each([false, true])(
    "任务菜单只提供原生会话入口，进入草稿后再选 CLI，项目内入口 %s",
    async (project) => {
      history.nativeHistory = "api";
      const base = "http://native-tasks.test";
      const listRuntimes = vi.fn();
      const server = setupServer(
        http.get(`${base}/api/v1/chats`, ({ request }) => {
          expect(new URL(request.url).searchParams.get("chatMode")).toBe("cli");
          return HttpResponse.json({
            resources: [
              {
                id: "native-1",
                chatMode: "cli",
                title: "原生项目会话",
                projectId: "project-1",
                lastRuntimeId: "codex",
                activeExecutionId: "native-execution",
                updatedAt: 10,
              },
            ],
          });
        }),
        http.get(`${base}/api/v1/wakers`, () =>
          HttpResponse.json({ resources: [], totalSize: 0 }),
        ),
        http.get(`${base}/api/v1/runtimes`, () => {
          listRuntimes();
          return HttpResponse.json({
            resources: [
              { id: "codex", enabled: true },
              { id: "cursor", enabled: true },
            ],
          });
        }),
      );
      const config = apiClient.getConfig();
      apiClient.setConfig({ baseUrl: base });
      server.listen({ onUnhandledRequest: "bypass" });
      onTestFinished(() => {
        server.close();
        apiClient.setConfig(config);
      });
      const user = userEvent.setup();
      renderLayout({ withoutPartners: true, selectedPartnerId: "" });
      await user.click(screen.getByRole("radio", { name: "会话" }));
      const row = await screen.findByRole("link", { name: /原生项目会话/ });
      expect(row).toHaveAttribute("href", "/chats/native-1?chatMode=cli");
      expect(row.querySelector("[data-history-runtime]")).toBeNull();
      expect(row.querySelector(".size-avatar-sm svg")).toHaveAttribute(
        "width",
        "24",
      );
      expect(row.firstElementChild).toContainElement(
        row.querySelector(".size-avatar-sm svg"),
      );
      expect(row.firstElementChild).toContainElement(
        row.querySelector('[data-history-status="running"]'),
      );
      await user.click(
        screen.getByRole("button", {
          name: project ? "在项目甲中新建任务" : "新建任务",
        }),
      );
      const role = project ? "menuitem" : "button";
      const action = await screen.findByRole(role, { name: "原生会话" });
      expect(screen.queryByRole(role, { name: /Codex|Cursor/ })).toBeNull();
      expect(listRuntimes).not.toHaveBeenCalled();
      await user.click(action);
      const url = new URL(
        screen.getByTestId("current-route").textContent ?? "",
        base,
      );
      expect(url.pathname).toBe("/chat");
      expect(url.searchParams.get("chatMode")).toBe("cli");
      expect(url.searchParams.get("runtimeId")).toBeNull();
      expect(url.searchParams.get("wakerId")).toBeNull();
      expect(url.searchParams.get("projectId")).toBe(
        project ? "project-1" : null,
      );
    },
  );
  it("项目组内新建任务将稳定项目 ID 带入所选伙伴的草稿", async () => {
    const user = userEvent.setup();
    renderLayout();
    await user.click(screen.getByRole("radio", { name: "会话" }));
    await user.click(
      await screen.findByRole("button", { name: "在项目甲中新建任务" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "伙伴 6" }));
    expect(screen.getByTestId("current-route")).toHaveTextContent(
      /\/chat\?draftId=.+&wakerId=waker-6&projectId=project-1/,
    );
  });

  it("进入具体会话后只保留一个会话选中态", async () => {
    const user = userEvent.setup();
    renderLayout({
      activeChatId: "chat-project",
      contextSidebarHidden: true,
      initialEntry: "/chats/chat-project?wakerId=waker-6",
    });

    expect(
      screen.queryByRole("navigation", { name: "当前伙伴功能" }),
    ).toBeNull();

    await user.click(screen.getByRole("radio", { name: "会话" }));

    const projectChatRows = await screen.findAllByRole("link", {
      name: /项目会话/,
    });
    const selected = projectChatRows.filter(
      (link) => link.getAttribute("aria-current") === "page",
    );
    expect(selected).toHaveLength(1);
    expect(selected[0]?.parentElement).toHaveClass("bg-action-quiet-pressed");
    for (const link of projectChatRows) {
      expect(link.parentElement).not.toHaveClass(
        "focus-within:bg-action-quiet-pressed",
      );
    }
  });
});

it.each([
  { waitingElicitation: false, label: "待审批", glyph: "lucide-shield-check" },
  {
    waitingElicitation: true,
    label: "待输入",
    glyph: "lucide-message-circle-question-mark",
  },
])("伙伴历史用图标区分$label", async ({ waitingElicitation, label, glyph }) => {
  history.waitingApproval = true;
  history.waitingElicitation = waitingElicitation;
  const user = userEvent.setup();
  const view = renderLayout();
  try {
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const link = await screen.findByRole("link", { name: /项目会话/ });
    expect(
      within(link).getByRole("img", { name: label }).querySelector("svg"),
    ).toHaveClass(glyph);
    expect(link.querySelector("[data-history-status]")).toBeNull();
  } finally {
    view.unmount();
    history.waitingApproval = false;
    history.waitingElicitation = false;
  }
});

it.each([
  {
    cause: "同一伙伴已提交的活动变化",
    type: "entities.activity.changed",
    resource: { kind: "waker", id: "waker-6" },
  },
  {
    cause: "连接就绪",
    type: "entities.ready",
    resource: { kind: "global" },
  },
])("伙伴历史在$cause后刷新，终态清除运行图标", async ({ type, resource }) => {
  history.executionId = "execution";
  const user = userEvent.setup();
  const view = renderLayout();
  try {
    await user.click(screen.getByRole("radio", { name: "会话" }));
    const link = await screen.findByRole("link", { name: /项目会话/ });
    const status = () =>
      link.querySelector<HTMLElement>("[data-history-status]");
    expect(status()).toHaveAttribute("data-history-status", "running");
    expect(link.firstElementChild).toContainElement(status());
    expect(link.firstElementChild).toContainElement(
      link.querySelector('[data-history-runtime="codex"]'),
    );
    expect(status()?.parentElement).toHaveClass(
      "absolute",
      "-top-0.5",
      "-left-0.5",
    );
    expect(status()).toHaveClass("motion-safe:animate-spin");
    expect(status()).toHaveClass("text-status-info-content");
    expect(status()?.querySelector("circle")).toHaveAttribute("r", "3.5");
    history.executionId = undefined;
    act(() => {
      for (const observer of history.observers)
        observer.onEvent({
          protocolVersion: 1,
          epoch: "core",
          connectionId: "connection",
          deliverySequence: 1,
          topic: "entities",
          type,
          resource,
          eventId: "updated",
          payload: { kind: "chat", id: "chat-project" },
        });
    });
    await waitFor(() => expect(status()).toBeNull());
  } finally {
    view.unmount();
    history.executionId = undefined;
  }
});

it("团队身份行通过侧栏菜单保留编辑和删除入口", async () => {
  renderLayout({
    channels: [{ channel: { id: "team-1", name: "研发团队" } }],
    navigationPreferences: { conversationFilter: "team" },
  });
  fireEvent.contextMenu(
    await screen.findByRole("button", { name: /^研发团队/ }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "编辑团队" }),
  ).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "删除团队" })).toBeVisible();
});
