import type * as ConnectorModule from "@/modules/connector";
import type * as ProjectModule from "@/modules/project";
import type * as GeneratedSDK from "@/shared/api/generated/sdk.gen";
import type * as GeneratedQueries from "@/shared/api/generated/@tanstack/react-query.gen";
import type * as ChatQueries from "../api/chat-queries";
import type {
  GetWorkflowRunResponse,
  ListChatWorkflowRunsResponse,
  RetryChatWorkflowDeliveryData,
} from "@/shared/api/generated/types.gen";
import type {
  GlobalEventObserver,
  GlobalEventResource,
} from "@/shared/api/global-events";
import { draftWorkspaceStorageKey } from "./use-draft-workspace-selections";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render as renderUI,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  Profiler,
  startTransition,
  StrictMode,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import {
  MemoryRouter,
  Link,
  createMemoryRouter,
  RouterProvider,
  Outlet,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import "@/shared/i18n";
// 工作台仍经由懒加载入口打开画布，测试收集时完成该模块的首次编译。
import "@/modules/workflow/components/run-view";
import { ApiError } from "@/shared/api/errors";
import { listWorkTicketsQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import type { TeamChatContext } from "@/modules/team";
import { TooltipProvider } from "@/shared/ui/tooltip";
import {
  useSceneWorkspace,
  WorkspaceProvider,
} from "@/shared/workspace/workspace-context";
import { AppSceneWorkspaceProvider } from "@/app/scenes/app-scene-workspace-provider";
import { writeChatLastWakerId } from "@/shared/lib/chat-navigation";
import {
  useAppSceneWorkspace,
  AppSceneWorkspaceContextProvider,
} from "@/shared/workspace/app-scene-workspace";
import { ChatQueueProvider } from "../runtime/chat-queue-store";
import { NewChatComposer } from "../components/new-chat-composer";
import { WorkbenchProvider } from "../workbench/workbench-store";
import { ChatEntryPage as SceneChatEntryPage } from "./chat-entry-page";
import {
  ChatPage as SceneChatPage,
  ChatPageContent,
  type ChatWorkspaceEntry,
} from "./chat-page";
import type { GithubComJieWaZiNeuxBotServerServicesExecutionAcceptedExecution as AcceptedExecution } from "@/shared/api/generated/types.gen";
import { TeamChatPageContent as SceneTeamChatPageContent } from "./team-chat-page";
import { observeRenderedState } from "@/test/observe-rendered-state";

const automaticWorkChatId = "c".repeat(32);
const privateWorkChatId = "d".repeat(32);
const hiddenWorkChatIds = [automaticWorkChatId, privateWorkChatId];
const historyReferenceCommits = vi.hoisted(() => vi.fn());
vi.mock(import("@/shared/workspace/file-reference-link"), async (load) => {
  const module = await load();
  return {
    ...module,
    ReferenceLink: (props: ComponentProps<typeof module.ReferenceLink>) =>
      props.reference.kind === "file" &&
      props.reference.path.includes("retained-chat-history-") ? (
        <Profiler id={props.reference.path} onRender={historyReferenceCommits}>
          <module.ReferenceLink {...props} />
        </Profiler>
      ) : (
        <module.ReferenceLink {...props} />
      ),
  };
});
const workspaceWorkflow = vi.hoisted(() => ({
  definitions: [] as {
    id: string;
    title: string;
    currentRevisionId?: string;
  }[],
  summaries: [] as NonNullable<ListChatWorkflowRunsResponse["resources"]>,
  details: new Map<string, GetWorkflowRunResponse>(),
  readGates: new Map<string, Promise<void>>(),
  reads: vi.fn(),
  cancel: vi.fn(async () => undefined),
  retryDelivery:
    vi.fn<(request: RetryChatWorkflowDeliveryData) => Promise<void>>(),
  pendingElicitations: [] as Record<string, unknown>[],
}));

const render = (ui: Parameters<typeof renderUI>[0]) =>
  renderUI(ui, { wrapper: WorkbenchProvider });

// 独立页面测试显式声明所属呈现作用域，与应用 Scene 的挂载身份保持同一契约。
function ChatPage() {
  const { chatId } = useParams();
  return (
    <SceneChatPage
      presentationScopeKey={chatId ? `chat:${chatId}` : "draft:test"}
    />
  );
}
function ChatEntryPage() {
  return <SceneChatEntryPage presentationScopeKey="entry:test" />;
}
type TeamChatFixtureContext = Omit<TeamChatContext, "messageSource">;
function TeamChatPageContent(
  props: Omit<
    ComponentProps<typeof SceneTeamChatPageContent>,
    "teamContext"
  > & {
    teamContext: TeamChatFixtureContext;
  },
) {
  return (
    <SceneTeamChatPageContent
      {...props}
      teamContext={{
        ...props.teamContext,
        messageSource: {
          snapshot: {
            messages: props.teamContext.timeline.flatMap((item) =>
              item.coordinator ? [item.message] : [],
            ),
            latestSequence: 7,
            ready: !props.teamContext.timelineLoading,
          },
          commit: () => undefined,
          reconcile: async () => undefined,
        },
      }}
      presentationScopeKey="team:test"
    />
  );
}

const {
  historyMessageContent,
  historyMessages,
  olderHistoryMessages,
  memberHistoryMessages,
  forkSourceChatId,
  sourceChatAvailable,
  historyMessageSkills,
  historyMessageConnectors,
  chatLastPermissionLevel,
  chatLastRuntimeID,
  chatLastModel,
  accountCIncludesOldModel,
  chatActiveExecutionID,
  chatPendingApprovals,
  runtimeOptions,
  searchWorkspaceFiles,
  chatWorkspaceFiles,
  listChatWorkspaceFiles,
  downloadChatWorkspaceFile,
  deleteChatWorkspaceFile,
  createChat,
  sendMessage,
  resolveApproval,
  wakerSkills,
  wakerPlugins,
  wakerPluginReads,
  wakerSkillsError,
  wakerConnectors,
  wakerConnectorsError,
  createChatDelay,
  chatMessageDelay,
  chatMessageGate,
  chatMessageReads,
  chatDetailReads,
  chatReadingWrites,
  chatDetailGate,
  chatLatestSequence,
  eventObservers,
  wakerResources,
  projectResources,
  recentProjectID,
  recentProjectReads,
  chatListByWaker,
  chatListDelay,
} = vi.hoisted(() => ({
  historyMessageContent: { current: "直接进入也应显示的历史消息" },
  historyMessages: {
    current: undefined as Array<Record<string, unknown>> | undefined,
  },
  olderHistoryMessages: {
    current: [] as Array<Record<string, unknown>>,
  },
  memberHistoryMessages: {
    current: undefined as Array<Record<string, unknown>> | undefined,
  },
  forkSourceChatId: { current: "" },
  sourceChatAvailable: { current: true },
  historyMessageSkills: {
    current: [] as Array<{ id: string; name: string; version: string }>,
  },
  historyMessageConnectors: {
    current: [] as Array<{ id: string; name: string }>,
  },
  chatLastPermissionLevel: { current: "" },
  chatLastRuntimeID: { current: "" },
  chatLastModel: { current: "" },
  accountCIncludesOldModel: { current: false },
  chatActiveExecutionID: { current: "" },
  chatPendingApprovals: {
    current: [] as Array<Record<string, unknown>>,
  },
  runtimeOptions: {
    current: [
      {
        id: "codex",
        name: "Codex",
        enabled: true,
        installed: true,
        state: "ready",
        defaultModel: "gpt-5",
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            permissionLevels: ["default", "auto", "full-access"],
          },
        ],
      },
    ] as Array<Record<string, unknown>>,
  },
  searchWorkspaceFiles: vi.fn(
    async (_root: string, query: string, limit = 200, scopePath?: string) => {
      const lower = query.toLowerCase();
      const files = [
        {
          name: "AGENTS.md",
          path: "/tmp/bot/AGENTS.md",
          relativePath: "AGENTS.md",
        },
        ...(lower.includes("agents")
          ? [
              {
                name: "AGENTS.md",
                path: "/tmp/project/AGENTS.md",
                relativePath: "AGENTS.md",
              },
            ]
          : []),
        {
          name: "readme.md",
          path: "/tmp/bot/readme.md",
          relativePath: "readme.md",
        },
        {
          name: "package.json",
          path: "/tmp/bot/package.json",
          relativePath: "package.json",
        },
        ...(scopePath === "attachments/generated"
          ? [
              {
                name: "report.md",
                path: "/tmp/bot/attachments/generated/report.md",
                relativePath: "attachments/generated/report.md",
              },
            ]
          : []),
      ];
      return files
        .filter(
          (file) =>
            file.path.startsWith(`${_root}/`) &&
            (!scopePath ||
              file.relativePath === scopePath ||
              file.relativePath.startsWith(`${scopePath}/`)) &&
            (!lower ||
              file.name.toLowerCase().includes(lower) ||
              file.relativePath.toLowerCase().includes(lower)),
        )
        .slice(0, limit);
    },
  ),
  chatWorkspaceFiles: {
    current: {
      generated: [
        {
          name: "report.md",
          path: "/tmp/bot/attachments/generated/report.md",
          relativePath: "attachments/generated/report.md",
        },
      ],
      removedPaths: [] as string[],
    },
  },
  listChatWorkspaceFiles: vi.fn(async (_chatId: string, _root: string) => {
    void [_chatId, _root];
    return chatWorkspaceFiles.current;
  }),
  downloadChatWorkspaceFile: vi.fn(
    async (_chatId: string, _root: string, _relativePath: string) => {
      void [_chatId, _root, _relativePath];
      return true;
    },
  ),
  deleteChatWorkspaceFile: vi.fn(
    async (_chatId: string, _root: string, relativePath: string) => {
      void [_chatId, _root];
      chatWorkspaceFiles.current = {
        generated: chatWorkspaceFiles.current.generated.filter(
          (file) => file.relativePath !== relativePath,
        ),
        removedPaths: [
          ...chatWorkspaceFiles.current.removedPaths,
          relativePath,
        ],
      };
      return true;
    },
  ),
  createChat: vi.fn<(options: Record<string, unknown>) => Promise<unknown>>(
    async () => {
      if (createChatDelay.current > 0) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, createChatDelay.current),
        );
      }
      return {
        chat: { id: "chat-1", wakerId: "waker-1" },
        execution: {
          id: "execution-2",
          userMessageId: "message-2",
          status: "running",
        },
      };
    },
  ),
  sendMessage: vi.fn<(options: Record<string, unknown>) => Promise<unknown>>(
    async () => ({
      chat: { id: "chat-1", wakerId: "waker-1" },
      execution: {
        id: "execution-2",
        userMessageId: "message-2",
        status: "pending",
      },
    }),
  ),
  resolveApproval: vi.fn(async () => undefined),
  wakerPlugins: { current: [] as Array<Record<string, unknown>> },
  wakerPluginReads: vi.fn(),
  wakerSkills: { current: [] as Array<Record<string, unknown>> },
  wakerSkillsError: { current: false },
  wakerConnectors: { current: [] as Array<Record<string, unknown>> },
  wakerConnectorsError: { current: false },
  createChatDelay: { current: 0 },
  chatMessageDelay: { current: 50 },
  chatMessageGate: { current: undefined as Promise<void> | undefined },
  chatMessageReads: { current: {} as Record<string, number> },
  chatDetailReads: { current: {} as Record<string, number> },
  chatReadingWrites: vi.fn(),
  chatDetailGate: { current: undefined as Promise<void> | undefined },
  chatLatestSequence: { current: 1 },
  eventObservers: new Map<
    GlobalEventObserver,
    { topic: string; resource: GlobalEventResource }
  >(),
  wakerResources: {
    current: [
      {
        id: "waker-1",
        name: "测试伙伴",
        roleName: "开发伙伴",
      },
    ] as Array<Record<string, unknown>>,
  },
  projectResources: {
    current: [] as Array<Record<string, unknown>>,
  },
  recentProjectID: { current: "" },
  recentProjectReads: vi.fn(),
  chatListByWaker: {
    current: {} as Record<string, Array<Record<string, unknown>>>,
  },
  chatListDelay: { current: 0 },
}));

const skillSuggestions = vi.hoisted(() => ({
  changes: [] as Array<{
    action: string;
    name: string;
    occurredAt: number;
    sequence: number;
    skillId?: string;
    connectorId?: string;
    ownerWakerId?: string;
  }>,
  items: [] as Array<{
    id: string;
    name: string;
    lesson: string;
    action: "create" | "update";
    status: "pending" | "queued" | "running" | "saved" | "ignored" | "failed";
    occurredAt?: number;
    approvalToken?: string;
    sharedPartnerIds?: string[];
    sourceMessageIds?: string[];
    skillId?: string;
    error?: string;
  }>,
  list: vi.fn(),
  resolve: vi.fn(),
}));
const readWorkTickets = vi.hoisted(() =>
  vi.fn<typeof GeneratedSDK.listWorkTickets>(),
);

vi.mock("@/shared/api/generated/sdk.gen", async (importOriginal) => ({
  ...(await importOriginal<typeof GeneratedSDK>()),
  listWorkTickets: readWorkTickets,
  listChatSkillSuggestions: skillSuggestions.list,
  resolveChatSkillSuggestion: skillSuggestions.resolve,
  getChatReading: async ({ path }: { path: { chatId: string } }) => {
    if (path.chatId === privateWorkChatId)
      throw new ApiError("Chat not found", "ChatNotFound", 404);
    return {
      data: {
        chatId: path.chatId,
        complete: true,
        throughSequence: 0,
        unreadGeneration: 0,
        holdUnread: true,
        latestReadableMessageID: `message:${path.chatId}`,
      },
    };
  },
  markChatRead: chatReadingWrites,
  getRuntimeModelCatalog: async ({
    path,
    query,
  }: {
    path: { runtimeId: string };
    query: { accountId: string };
  }) => {
    const runtime = runtimeOptions.current.find(
      (item) => item.id === path.runtimeId,
    );
    const systemModels = (runtime?.models ?? []) as Array<{
      id: string;
      name: string;
    }>;
    const accountModels =
      query.accountId === "C" && accountCIncludesOldModel.current
        ? ["c-model", "b-model"]
        : [`${query.accountId.toLowerCase()}-model`];
    const models =
      query.accountId === "system"
        ? systemModels
        : accountModels.map((id) => ({
            id,
            name: id,
            permissionLevels: ["default", "auto", "full-access"],
          }));
    return {
      data: {
        runtimeId: path.runtimeId,
        accountId: query.accountId,
        state: "fresh",
        defaultModel:
          query.accountId === "system" ? runtime?.defaultModel : models[0]?.id,
        models,
      },
    };
  },
  listChatMessages: async ({
    path,
    query,
  }: {
    path: { chatId: string };
    query?: { beforeSequence?: number };
  }) => {
    const { chatId } = path;
    const hiddenWorkChat = hiddenWorkChatIds.includes(chatId);
    const assistant =
      hiddenWorkChat || ["member-chat", "team-lead-chat"].includes(chatId);
    chatMessageReads.current[chatId] =
      (chatMessageReads.current[chatId] ?? 0) + 1;
    await new Promise((resolve) =>
      window.setTimeout(resolve, chatMessageDelay.current),
    );
    if (chatMessageGate.current) await chatMessageGate.current;
    return {
      data: {
        resources:
          chatId === "empty-member-chat"
            ? []
            : chatId === "chat-1" && historyMessages.current
              ? query?.beforeSequence
                ? olderHistoryMessages.current
                : historyMessages.current
              : chatId === "member-chat" && memberHistoryMessages.current
                ? memberHistoryMessages.current
                : [
                    {
                      id:
                        chatId === "chat-1" ? "message-1" : `message:${chatId}`,
                      role: assistant ? "assistant" : "user",
                      ...(hiddenWorkChat
                        ? { readable: true, createdSequence: 5 }
                        : {}),
                      content:
                        chatId === "chat-1"
                          ? historyMessageContent.current
                          : `历史消息：${chatId}`,
                      displayParts: assistant
                        ? [
                            {
                              id: "member-text",
                              text: `历史消息：${chatId}`,
                              type: "text",
                            },
                          ]
                        : undefined,
                      skills: historyMessageSkills.current,
                      connectors: historyMessageConnectors.current,
                      status: "completed",
                      sequence: 1,
                    },
                  ],
        hasMore:
          chatId === "chat-1" &&
          !query?.beforeSequence &&
          olderHistoryMessages.current.length > 0,
        nextBeforeSequence:
          chatId === "chat-1" &&
          !query?.beforeSequence &&
          olderHistoryMessages.current.length > 0
            ? 3
            : undefined,
        latestSequence: chatLatestSequence.current,
      },
    };
  },
  listWakerPluginReferences: async () => {
    wakerPluginReads();
    return {
      data: wakerPlugins.current.flatMap((detail) => {
        const plugin = detail.plugin as {
          id: string;
          name: string;
          description?: string;
        };
        const relations = detail.installations as Array<{
          wakerId: string;
          enabled: boolean;
          versionId: string;
        }>;
        const versions = detail.versions as Array<{
          id: string;
          version: string;
        }>;
        const relation = relations?.find(
          (item) => item.wakerId === "waker-1" && item.enabled,
        );
        const version = versions?.find(
          (item) => item.id === relation?.versionId,
        );
        return plugin && version
          ? [
              {
                id: plugin.id,
                name: plugin.name,
                description: plugin.description ?? "",
                version: version.version,
                versionId: version.id,
              },
            ]
          : [];
      }),
    };
  },
  listWakerPlugins: async () => {
    wakerPluginReads();
    return {
      data: {
        resources: wakerPlugins.current,
        totalSize: wakerPlugins.current.length,
      },
    };
  },
}));
vi.mock(
  "@/shared/api/generated/@tanstack/react-query.gen",
  async (importOriginal) => {
    const original = await importOriginal<typeof GeneratedQueries>();
    return {
      ...original,
      listWorkflowsOptions: ({
        query,
      }: { query?: { search?: string } } = {}) => ({
        queryKey: ["workflows", query?.search],
        queryFn: async () => ({
          items: workspaceWorkflow.definitions.filter((item) =>
            [item.id, item.title].some((value) =>
              value.includes(query?.search ?? ""),
            ),
          ),
        }),
      }),
      listChatWorkflowRunsOptions: ({
        path,
        query,
      }: {
        path: { chatId: string };
        query: { executionIds: string };
      }) => ({
        queryKey: original.listChatWorkflowRunsQueryKey({ path, query }),
        queryFn: async () => {
          workspaceWorkflow.reads(path.chatId, query.executionIds);
          await workspaceWorkflow.readGates.get(query.executionIds);
          const ids = query.executionIds.split(",");
          return {
            resources: workspaceWorkflow.summaries.filter(
              (run) => run.executionId && ids.includes(run.executionId),
            ),
          };
        },
      }),
      getWorkflowRunOptions: ({
        path,
        query,
      }: {
        path: { id: string; runId: string };
        query?: { offset?: number };
      }) => ({
        queryKey: original.getWorkflowRunQueryKey({ path, query }),
        queryFn: async () =>
          workspaceWorkflow.details.get(`${path.id}/${path.runId}`) ?? {},
      }),
      cancelChatExecutionMutation: () => ({
        mutationFn: workspaceWorkflow.cancel,
      }),
      retryChatWorkflowDeliveryMutation: () => ({
        mutationFn: workspaceWorkflow.retryDelivery,
      }),
      getWakerRecentProjectOptions: ({
        path,
      }: {
        path: { wakerId: string };
      }) => ({
        queryKey: ["recent-project", path.wakerId],
        queryFn: async () => {
          recentProjectReads();
          return { projectId: recentProjectID.current };
        },
      }),
      getChatQueryKey: ({ path }: { path: { chatId: string } }) => [
        "chat",
        path.chatId,
      ],
      getWorkResultOptions: ({
        path,
      }: {
        path: { ownerKind: string; ownerId: string };
      }) => ({
        queryKey: ["work-result", path.ownerKind, path.ownerId],
        queryFn: async () => ({}),
      }),
      listAiAccountsOptions: () => ({
        queryKey: ["accounts"],
        queryFn: async () => ({
          resources: ["A", "B", "C"].map((id) => ({
            id,
            name: `账号 ${id}`,
            runtimeId: "codex",
            authMode: "api-key",
            hasCredential: true,
            endpoint: {
              protocol: "openai-responses",
              baseUrl: "https://api.openai.com/v1",
            },
            selectedModels:
              id === "C" && accountCIncludesOldModel.current
                ? ["c-model", "b-model"]
                : [`${id.toLowerCase()}-model`],
          })),
        }),
      }),
    };
  },
);

vi.mock("@/modules/waker", () => ({
  listWakersOptions: () => ({
    queryKey: ["wakers"],
    queryFn: async () => ({
      resources: wakerResources.current,
    }),
  }),
  WakerDetailLayout: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));

vi.mock("@/modules/project", async (original) => ({
  ...(await original<typeof ProjectModule>()),
  useWorkspaceProjects: () => ({
    projects: projectResources.current,
    isFetching: false,
  }),
}));

vi.mock("@/modules/connector", async (original) => ({
  ...(await original<typeof ConnectorModule>()),
  listWakerConnectorsOptions: () => ({
    queryKey: ["waker-connectors", "waker-1"],
    queryFn: async () => {
      if (wakerConnectorsError.current) {
        throw new Error("connectors unavailable");
      }
      return wakerConnectors.current;
    },
  }),
}));

vi.mock("@/shared/platform", () => ({
  selectDirectory: async () => "/tmp/native-folder",
  isDesktopRuntime: () => false,
  hasPlatformService: () => false,
  stageAttachment: async (file: File) => `/tmp/uploads/staged-${file.name}`,
  discardAttachment: async () => undefined,
  normalizeBrowserURL: (url: string) => url || null,
  resolveFileReferencePath: async (request: {
    path: string;
    baseDirectory: string;
    workspaceRoot: string;
    sourceRoots: string[];
  }) => ({
    status: "resolved",
    canonicalPath: request.path.startsWith("/")
      ? request.path
      : `${request.baseDirectory}/${request.path}`,
    baseDirectory: request.baseDirectory,
    workspaceRoot: request.workspaceRoot,
    sourceRoots: request.sourceRoots,
  }),
  resolveWorkspaceResourceReference: async (
    _chatId: string,
    path: string,
    baseDirectory: string,
  ) => ({
    status: "resolved",
    canonicalPath: path.startsWith("/") ? path : `${baseDirectory}/${path}`,
    baseDirectory,
    workspaceRoot: "/tmp/bot",
    sourceRoots: [],
  }),
  searchWorkspaceFiles: (
    root: string,
    query: string,
    limit?: number,
    scopePath?: string,
  ) => searchWorkspaceFiles(root, query, limit, scopePath),
  listChatWorkspaceFiles: (chatId: string, root: string) =>
    listChatWorkspaceFiles(chatId, root),
  downloadChatWorkspaceFile: (
    chatId: string,
    root: string,
    relativePath: string,
  ) => downloadChatWorkspaceFile(chatId, root, relativePath),
  deleteChatWorkspaceFile: (
    chatId: string,
    root: string,
    relativePath: string,
  ) => deleteChatWorkspaceFile(chatId, root, relativePath),
  subscribeFileDrop: () => () => undefined,
}));

vi.mock("../api/chat-queries", async (importOriginal) => ({
  ...(await importOriginal<typeof ChatQueries>()),
  useChatHistoryVisibility: () => undefined,
  cancelChatExecutionMutation: () => ({
    mutationFn: workspaceWorkflow.cancel,
  }),
  createChatMutation: () => ({ mutationFn: createChat }),
  chatListInfiniteOptions: (wakerId: string) => ({
    queryKey: ["chats", "list", wakerId],
    initialPageParam: undefined,
    queryFn: async () => {
      if (chatListDelay.current > 0) {
        await new Promise((resolve) =>
          window.setTimeout(resolve, chatListDelay.current),
        );
      }
      return {
        resources: chatListByWaker.current[wakerId] ?? [],
        hasMore: false,
      };
    },
    getNextPageParam: () => undefined,
  }),
  chatListKey: (wakerId: string) => ["chats", "list", wakerId],
  chatMessagesKey: (chatId: string) => ["chats", "messages", chatId],
  getChatOptions: ({ path }: { path: { chatId: string } }) => ({
    queryKey: ["chat", path.chatId],
    queryFn: async () => {
      chatDetailReads.current[path.chatId] =
        (chatDetailReads.current[path.chatId] ?? 0) + 1;
      if (chatDetailGate.current) await chatDetailGate.current;
      if (path.chatId === "source-chat" && !sourceChatAvailable.current) {
        throw new Error("source chat missing");
      }
      return {
        chat: {
          id: path.chatId,
          ...(path.chatId === "native-chat"
            ? { chatMode: "cli" }
            : { wakerId: "waker-1" }),
          title: "直接进入的对话",
          hiddenFromWakerHistory: hiddenWorkChatIds.includes(path.chatId),
          forkSourceChatId: forkSourceChatId.current,
          workspaceDirectory: "/tmp/bot",
          additionalWorkingDirectories: ["/tmp/project"],
          activeExecutionId: chatActiveExecutionID.current,
          latestSequence: chatLatestSequence.current,
          lastPermissionLevel: chatLastPermissionLevel.current,
          lastRuntimeId: chatLastRuntimeID.current,
          lastAccountId: path.chatId === "member-chat" ? "B" : "system",
          lastModel:
            path.chatId === "member-chat" ? "b-model" : chatLastModel.current,
          pendingApprovals: chatPendingApprovals.current,
          pendingElicitations: workspaceWorkflow.pendingElicitations,
        },
      };
    },
  }),
  getChatQueryKey: ({ path }: { path: { chatId: string } }) => [
    "chat",
    path.chatId,
  ],
  resolveApprovalMutation: () => ({ mutationFn: resolveApproval }),
  resolveElicitationMutation: () => ({ mutationFn: vi.fn() }),
  listRuntimesOptions: () => ({
    queryKey: ["runtimes"],
    queryFn: async () => ({
      resources: runtimeOptions.current,
    }),
  }),
  listWakerSkillsOptions: () => ({
    queryKey: ["waker-skills", "waker-1"],
    queryFn: async () => {
      if (wakerSkillsError.current) throw new Error("skills unavailable");
      return wakerSkills.current;
    },
  }),
  sendMessageMutation: () => ({ mutationFn: sendMessage }),
}));

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const originalScrollTo = HTMLElement.prototype.scrollTo;

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  HTMLElement.prototype.scrollTo = vi.fn();
  Element.prototype.hasPointerCapture = () => false;
});

beforeEach(() => {
  const preferences = new Map<string, string>();
  Object.defineProperty(window, "localStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => preferences.get(key) ?? null,
      setItem: (key: string, value: string) => preferences.set(key, value),
      removeItem: (key: string) => preferences.delete(key),
    },
  });

  wakerPlugins.current = [];
  workspaceWorkflow.definitions = [];
  workspaceWorkflow.summaries = [];
  workspaceWorkflow.details.clear();
  workspaceWorkflow.readGates.clear();
  workspaceWorkflow.reads.mockClear();
  workspaceWorkflow.cancel.mockClear();
  workspaceWorkflow.retryDelivery.mockReset().mockResolvedValue(undefined);
  workspaceWorkflow.pendingElicitations = [];
  historyMessageContent.current = "直接进入也应显示的历史消息";
  historyMessages.current = undefined;
  olderHistoryMessages.current = [];
  memberHistoryMessages.current = undefined;
  forkSourceChatId.current = "";
  sourceChatAvailable.current = true;
  historyMessageSkills.current = [];
  historyMessageConnectors.current = [];
  chatLastPermissionLevel.current = "";
  chatLastRuntimeID.current = "";
  chatLastModel.current = "";
  accountCIncludesOldModel.current = false;
  chatActiveExecutionID.current = "";
  chatPendingApprovals.current = [];
  runtimeOptions.current = [
    {
      id: "codex",
      name: "Codex",
      enabled: true,
      installed: true,
      state: "ready",
      defaultModel: "gpt-5",
      defaultPermissionLevel: "full-access",
      models: [
        {
          id: "gpt-5",
          name: "GPT-5",
          permissionLevels: ["default", "auto", "full-access"],
        },
      ],
    },
  ];
  wakerSkills.current = [];
  wakerSkillsError.current = false;
  wakerConnectors.current = [];
  wakerConnectorsError.current = false;
  createChatDelay.current = 0;
  chatMessageDelay.current = 50;
  chatMessageGate.current = undefined;
  chatMessageReads.current = {};
  chatDetailReads.current = {};
  chatDetailGate.current = undefined;
  chatLatestSequence.current = 1;
  eventObservers.clear();
  wakerResources.current = [
    {
      id: "waker-1",
      name: "测试伙伴",
      roleName: "开发伙伴",
    },
  ];
  projectResources.current = [];
  recentProjectID.current = "";
  recentProjectReads.mockClear();
  chatListByWaker.current = {};
  chatListDelay.current = 0;
  searchWorkspaceFiles.mockClear();
  chatWorkspaceFiles.current = {
    generated: [
      {
        name: "report.md",
        path: "/tmp/bot/attachments/generated/report.md",
        relativePath: "attachments/generated/report.md",
      },
    ],
    removedPaths: [],
  };
  listChatWorkspaceFiles.mockClear();
  downloadChatWorkspaceFile.mockClear();
  deleteChatWorkspaceFile.mockClear();
  wakerPluginReads.mockClear();
  // 恢复初始发送实现，丢弃失败用例尚未消费的一次性回执。
  createChat.mockReset();
  sendMessage.mockReset();
  readWorkTickets.mockReset().mockImplementation(async () => ({
    data: [],
    request: new Request("http://127.0.0.1:8080/api/v1/work-tickets"),
    response: new Response(),
  }));
  resolveApproval.mockClear();
  skillSuggestions.items = [];
  skillSuggestions.changes = [];
  skillSuggestions.list.mockReset().mockImplementation(async () => ({
    data: { items: skillSuggestions.items, changes: skillSuggestions.changes },
  }));
  skillSuggestions.resolve.mockReset();
  resolveApproval.mockResolvedValue(undefined);
});

afterAll(() => {
  HTMLElement.prototype.scrollTo = originalScrollTo;
  Reflect.deleteProperty(Element.prototype, "hasPointerCapture");
  vi.unstubAllGlobals();
});

function ResolvedOwnerProbe() {
  const scenes = useAppSceneWorkspace();
  return (
    <output aria-label="已解析伙伴">
      {scenes.snapshot.tabs.find(
        (tab) => tab.id === scenes.snapshot.activeTabId,
      )?.chatOwner?.id ?? "unknown"}
    </output>
  );
}

function renderConnectorPromptDraft({
  routeDraftId = "connector-example",
  intentDraftId = "connector-example",
  routeWakerId = "waker-1",
  intentWakerId = "waker-1",
}: {
  routeDraftId?: string;
  intentDraftId?: string;
  routeWakerId?: string;
  intentWakerId?: string;
} = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ChatQueueProvider>
        <TooltipProvider>
          <MemoryRouter
            initialEntries={[
              {
                pathname: "/chat",
                search: `?draftId=${routeDraftId}&wakerId=${routeWakerId}`,
                state: {
                  chatDraftIntent: {
                    draftId: intentDraftId,
                    wakerId: intentWakerId,
                    text: "帮我使用这个连接器。",
                    connectorId: "connector-browser",
                  },
                },
              },
            ]}
          >
            <Routes>
              <Route element={<ChatLayout />}>
                <Route path="/chat" element={<ChatPage />} />
                <Route path="/chats/:chatId" element={<ChatPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ChatQueueProvider>
    </QueryClientProvider>,
  );
  return { client, view };
}

function renderProfileOptimizationDraft(
  optimizeProfile = true,
  route?: string,
) {
  function Location() {
    const { pathname, search } = useLocation();
    return <output aria-label="对话路由">{pathname + search}</output>;
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ChatQueueProvider>
        <TooltipProvider>
          <MemoryRouter
            initialEntries={[
              route ??
                `/chat?draftId=profile&wakerId=waker-1${optimizeProfile ? "&optimizeProfile=1" : ""}`,
            ]}
          >
            <Routes>
              <Route
                element={
                  <ChatLayout>
                    <Location />
                  </ChatLayout>
                }
              >
                <Route path="/chat" element={<ChatPage />} />
                <Route path="/chats/:chatId" element={<ChatPage />} />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ChatQueueProvider>
    </QueryClientProvider>,
  );
  return { client, view };
}

describe("ChatPage", () => {
  it("零伙伴也能在原生会话中切换 CLI，并携带指定项目首发", async () => {
    wakerResources.current = [];
    projectResources.current = [
      {
        id: "project-1",
        name: "测试项目",
        available: true,
        sources: [{ path: "/tmp/project", available: true }],
      },
    ];
    runtimeOptions.current[0] = {
      ...runtimeOptions.current[0],
      defaultPermissionLevel: "auto",
      defaultAccountId: "B",
      defaultModel: "b-model",
    };
    runtimeOptions.current.unshift({
      id: "cursor",
      name: "Cursor",
      enabled: true,
      isDefault: true,
      defaultPermissionLevel: "default",
      defaultModel: "cursor-model",
      models: [{ id: "cursor-model", name: "Cursor Model" }],
    });
    chatLastRuntimeID.current = "codex";
    createChat.mockResolvedValueOnce({
      chat: {
        id: "native-chat",
        chatMode: "cli",
        lastRuntimeId: "codex",
        latestSequence: 1,
      },
      execution: {
        id: "execution-2",
        userMessageId: "message-2",
        status: "running",
      },
    });
    const { client, view } = renderProfileOptimizationDraft(
      false,
      "/chat?draftId=cli&chatMode=cli&projectId=project-1",
    );
    const user = userEvent.setup();
    try {
      const editor = await screen.findByRole("textbox", { name: "输入消息" });
      expect(await screen.findByText("测试项目")).toBeInTheDocument();
      expect(screen.queryByText("连接应用")).not.toBeInTheDocument();
      const control = screen.getByTestId("composer-model-control");
      await waitFor(() => expect(control).toHaveAccessibleName(/Cursor Model/));
      await user.click(control);
      await user.click(screen.getByRole("button", { name: "Codex" }));
      await user.click(await screen.findByRole("radio", { name: "b-model" }));
      await user.keyboard("{Escape}");
      expect(control).toHaveAccessibleName(/b-model/);
      expect(createChat).not.toHaveBeenCalled();
      await user.type(editor, "检查项目");
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
      const body = createChat.mock.calls[0]?.[0]?.body;
      expect(body).toMatchObject({
        chatMode: "cli",
        runtimeId: "codex",
        permissionLevel: "auto",
        accountId: "B",
        model: "b-model",
        projectId: "project-1",
        workingDirectory: "",
        text: "检查项目",
        skillIds: [],
        pluginIds: [],
        connectorIds: [],
      });
      expect(body).not.toHaveProperty("wakerId");
      expect(body).not.toHaveProperty("teamId");
      await waitFor(
        () =>
          expect(screen.getByLabelText("对话路由")).toHaveTextContent(
            "/chats/native-chat?chatMode=cli",
          ),
        { timeout: 5000 },
      );
      expect(recentProjectReads).not.toHaveBeenCalled();
      expect(wakerPluginReads).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  });
  it.each(["", "/tmp/native-folder"])(
    "原生会话不继承伙伴最近项目，允许使用默认空间或单目录 %s",
    async (workingDirectory) => {
      recentProjectID.current = "other-project";
      window.localStorage.setItem(
        draftWorkspaceStorageKey,
        JSON.stringify({
          "waker-1": { type: "folder", path: "/tmp/partner" },
        }),
      );
      createChat.mockResolvedValueOnce({
        chat: {
          id: "native-chat",
          chatMode: "cli",
          lastRuntimeId: "codex",
          latestSequence: 1,
        },
        execution: {
          id: "native-execution",
          userMessageId: "native-message",
          status: "running",
        },
      });
      const { client, view } = renderProfileOptimizationDraft(
        false,
        "/chat?draftId=cli-folder&chatMode=cli",
      );
      const user = userEvent.setup();
      try {
        const editor = await screen.findByRole("textbox", { name: "输入消息" });
        const workspace = screen.getByTestId("composer-workspace-control");
        expect(workspace).not.toHaveTextContent("partner");
        if (workingDirectory) {
          await user.click(workspace);
          await user.click(screen.getByText("本地目录"));
          expect(workspace).toHaveTextContent("native-folder");
        }
        await user.type(editor, "测试");
        await user.click(screen.getByRole("button", { name: "发送消息" }));
        await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
        const body = createChat.mock.calls[0]?.[0]?.body;
        expect(body).toMatchObject({
          chatMode: "cli",
          runtimeId: "codex",
          projectId: "",
          workingDirectory,
        });
        expect(body).not.toHaveProperty("wakerId");
        expect(recentProjectReads).not.toHaveBeenCalled();
      } finally {
        view.unmount();
        client.clear();
      }
    },
  );

  it("重开原生会话忽略 URL 中的伙伴提示和首位伙伴默认值", async () => {
    chatLastRuntimeID.current = "codex";
    const { client, view } = renderProfileOptimizationDraft(
      false,
      "/chats/native-chat?chatMode=cli&wakerId=waker-1",
    );
    const user = userEvent.setup();
    try {
      await screen.findByText("历史消息：native-chat");
      const editor = await screen.findByRole("textbox", { name: "输入消息" });
      await user.type(editor, "继续");
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
        path: { chatId: "native-chat" },
        body: { runtimeId: "codex", text: "继续" },
      });
      expect(wakerPluginReads).not.toHaveBeenCalled();
      expect(readWorkTickets).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      client.clear();
    }
  });

  it("伙伴首发通过 # 仅提交保存过的工作流定义，选择可单独发送", async () => {
    workspaceWorkflow.definitions = [
      { id: "review", title: "代码评审", currentRevisionId: "revision-1" },
      { id: "draft", title: "草稿工作流" },
    ];
    const { client, view } = renderProfileOptimizationDraft(false);
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    expect(
      screen.queryByRole("button", { name: "使用工作流" }),
    ).not.toBeInTheDocument();
    expect(input).toHaveAccessibleDescription("# 引用 MCP 和工作流");
    expect(input.querySelector(".is-editor-empty")).toHaveAttribute(
      "data-placeholder",
      expect.stringContaining("# 引用 MCP 和工作流"),
    );
    await user.type(input, "#草稿");
    expect(await screen.findByText("没有匹配的资源")).toBeVisible();
    await user.clear(input);
    await user.type(input, "#代码");
    await user.click(await screen.findByRole("option", { name: "代码评审" }));
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    expect(createChat.mock.calls[0]?.[0]).toMatchObject({
      body: { workflowId: "review", text: "", permissionLevel: "full-access" },
    });
    expect(createChat.mock.calls[0]?.[0]).not.toMatchObject({
      body: { workflowRevisionId: expect.anything() },
    });
    view.unmount();
    client.clear();
  });

  it("伙伴首发被拒后恢复工作流草稿，移除引用后可以正常发送", async () => {
    workspaceWorkflow.definitions = [
      { id: "review", title: "代码评审", currentRevisionId: "revision-1" },
    ];
    createChat.mockRejectedValueOnce(
      new ApiError("版本已失效", "WorkflowStateConflict", 409),
    );
    const { client, view } = renderProfileOptimizationDraft(false);
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "评审变更 #代码");
    await user.click(await screen.findByRole("option", { name: "代码评审" }));
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    await waitFor(() => {
      expect(input).toHaveTextContent("代码评审");
      expect(input).toHaveValue("评审变更 ");
    });
    await user.click(input);
    const reference = input.querySelector(
      '[data-chat-composer-reference-type="workflow"]',
    );
    if (!reference) throw new Error("missing workflow reference");
    const caret = document.createRange();
    caret.setStartAfter(reference);
    caret.collapse(true);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(caret);
    fireEvent(document, new Event("selectionchange"));
    await user.keyboard("{Backspace}");
    expect(input).not.toHaveTextContent("代码评审");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledTimes(2));
    expect(createChat.mock.calls[1]?.[0]).toMatchObject({
      body: { text: "评审变更 ", workflowId: undefined },
    });
    view.unmount();
    client.clear();
  });

  it("同名工作流历史使用各自的精确运行与版本，并复用右侧工作台标签", async () => {
    historyMessages.current = [
      {
        id: "input-10",
        role: "user",
        content: "执行第十次",
        executionId: "exec-10",
        sequence: 1,
        createdAt: 10,
      },
      {
        id: "reply-10",
        role: "assistant",
        content: "第十次结果",
        displayParts: [{ type: "text", text: "第十次结果" }],
        executionId: "exec-10",
        sequence: 2,
        createdAt: 11,
        status: "completed",
      },
      {
        id: "input-11",
        role: "user",
        content: "再执行一次",
        executionId: "exec-11",
        sequence: 3,
        createdAt: 20,
      },
      {
        id: "reply-11",
        role: "assistant",
        content: "第十一次结果",
        displayParts: [{ type: "text", text: "第十一次结果" }],
        executionId: "exec-11",
        sequence: 4,
        createdAt: 21,
        status: "completed",
        runMetrics: { startedAt: 20, durationMs: 1 },
      },
    ];
    chatLatestSequence.current = 4;
    workspaceWorkflow.summaries = [
      {
        id: "run-10",
        definitionId: "review",
        revisionId: "revision-1",
        name: "代码评审",
        status: "failed",
        executionId: "exec-10",
        inputMessageId: "input-10",
        createdAt: 10,
      },
      {
        id: "run-11",
        definitionId: "review",
        revisionId: "revision-2",
        name: "代码评审",
        status: "running",
        executionId: "exec-11",
        inputMessageId: "input-11",
        createdAt: 20,
      },
    ];
    for (const [id, revisionId, status, label] of [
      ["run-10", "revision-1", "failed", "第十次冻结执行路径"],
      ["run-11", "revision-2", "running", "第十一次冻结执行路径"],
    ] as const) {
      workspaceWorkflow.details.set(`review/${id}`, {
        run: { id, revisionId, status },
        manifest: {
          sdk: "bot.workflow",
          title: label,
          description: "",
          controls: [],
          phases: [{ id: "review", title: "评审", detail: "" }],
          scripts: [],
          nodes: [
            {
              id: "confirm",
              phaseId: "review",
              kind: "worker",
              label,
              inputs: [],
              execution: { resolve: { kind: "waker", wakerId: "waker-1" } },
            },
          ],
          edges: [],
        },
      });
    }
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/chats/chat-1"]}>
              <Routes>
                <Route element={<ChatLayout workspaceOpen />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const first = await screen.findByRole(
      "button",
      { name: "代码评审 · 失败" },
      { timeout: 5000 },
    );
    const second = screen.getByRole("button", { name: "代码评审 · 执行中" });
    expect(first).toHaveTextContent(/^代码评审\s*失败$/);
    expect(second).toHaveTextContent(/^代码评审\s*执行中$/);
    expect(workspaceWorkflow.reads).toHaveBeenCalledWith(
      "chat-1",
      "exec-10,exec-11",
    );
    expect(
      screen.getByText("执行第十次").compareDocumentPosition(first) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      first.compareDocumentPosition(screen.getByText("第十次结果")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "代码评审 · 失败" }));
    expect(
      await screen.findByRole(
        "button",
        { name: "选择 第十次冻结执行路径" },
        { timeout: 10_000 },
      ),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "代码评审 · 执行中" }));
    expect(
      await screen.findByRole(
        "button",
        { name: "选择 第十一次冻结执行路径" },
        { timeout: 10_000 },
      ),
    ).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "代码评审 · 失败" }));
    expect(
      await screen.findByRole("button", { name: "选择 第十次冻结执行路径" }),
    ).toBeVisible();
    const tabs = screen.getAllByRole("tab", { name: "代码评审" });
    expect(tabs).toHaveLength(2);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    workspaceWorkflow.summaries = workspaceWorkflow.summaries.map((run) =>
      run.id === "run-11"
        ? {
            ...run,
            status: "succeeded",
            completedAt: 22,
            deliveryError: "MessageAttachmentStorageError",
          }
        : { ...run, deliveryError: "MessageAttachmentStorageError" },
    );
    const publishWorkflowChange = (sequence: number, eventId: string) => {
      for (const [observer, { topic, resource }] of eventObservers) {
        if (
          topic !== "workflow" ||
          resource.kind !== "chat" ||
          resource.id !== "chat-1"
        )
          continue;
        observer.onEvent({
          protocolVersion: 1,
          epoch: "test",
          connectionId: "test",
          deliverySequence: sequence,
          eventId,
          topic,
          resource,
          type: "workflow.changed",
          payload: {},
        });
      }
    };
    act(() => publishWorkflowChange(1, "completed-run-11"));
    const completed = await screen.findByRole("button", {
      name: "代码评审 · 已完成",
    });
    expect(completed).toBeVisible();
    expect(completed).toHaveTextContent(/^代码评审\s*已完成$/);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    const readsBeforeRetry = workspaceWorkflow.reads.mock.calls.length;
    let retrySequence = 1;
    workspaceWorkflow.retryDelivery.mockImplementation(
      async ({ path, body }) => {
        if (path.runId === "run-10" && !body.summary) {
          workspaceWorkflow.summaries = workspaceWorkflow.summaries.map(
            (run) =>
              run.id === path.runId
                ? { ...run, deliveryError: undefined }
                : run,
          );
          publishWorkflowChange(++retrySequence, "retried-attachments-run-10");
        }
        if (path.runId === "run-11" && body.summary) {
          workspaceWorkflow.summaries = workspaceWorkflow.summaries.map(
            (run) =>
              run.id === path.runId ? { ...run, summaryFinishedAt: 23 } : run,
          );
          publishWorkflowChange(++retrySequence, "retried-summary-run-11");
        }
      },
    );
    const [firstAttachmentRetry] = screen.getAllByRole("button", {
      name: "补交附件",
    });
    if (!firstAttachmentRetry) throw new Error("missing attachment retry");
    act(() => {
      fireEvent.click(firstAttachmentRetry);
      fireEvent.click(screen.getByRole("button", { name: "补写总结" }));
    });
    await waitFor(
      () => {
        expect(workspaceWorkflow.retryDelivery).toHaveBeenCalledTimes(2);
        expect(
          screen.queryByRole("button", { name: "补写总结" }),
        ).not.toBeInTheDocument();
      },
      { timeout: 5000 },
    );
    expect(workspaceWorkflow.retryDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { chatId: "chat-1", runId: "run-11" },
        body: { summary: true },
      }),
      expect.anything(),
    );
    expect(workspaceWorkflow.retryDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { chatId: "chat-1", runId: "run-10" },
        body: { summary: false },
      }),
      expect.anything(),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
    expect(workspaceWorkflow.reads).toHaveBeenCalledTimes(readsBeforeRetry + 1);
    expect(screen.getByRole("button", { name: "补交附件" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "代码评审 · 已完成" }),
    ).toBeVisible();
    view.unmount();
    client.clear();
  }, 30_000);

  it.each(["读取成功", "读取中", "读取失败", "确认已启动"])(
    "运行记录%s时，提问旁按实际状态提供停止操作",
    async (readState) => {
      historyMessages.current = [
        {
          id: "workflow-input",
          role: "user",
          content: "执行评审",
          executionId: "workflow-execution",
          workflow: {
            id: "review",
            name: "代码评审",
            revisionId: "revision-1",
          },
          sequence: 1,
        },
        {
          id: "workflow-reply",
          role: "assistant",
          status: "running",
          executionId: "workflow-execution",
          sequence: 2,
        },
      ];
      chatLatestSequence.current = 2;
      chatActiveExecutionID.current = "workflow-execution";
      workspaceWorkflow.pendingElicitations = [
        {
          elicitationId: "need-baseline",
          message: "和哪个分支比较？",
          mode: "form",
          requestedSchema: {
            type: "object",
            properties: { branch: { type: "string", title: "比较分支" } },
            required: ["branch"],
          },
        },
      ];
      let finishRead!: () => void;
      let failRead!: (reason: Error) => void;
      if (readState === "确认已启动") {
        workspaceWorkflow.summaries = [
          {
            id: "accepted-review",
            definitionId: "review",
            executionId: "workflow-execution",
            name: "代码评审",
            status: "running",
          },
        ];
      }
      if (readState === "读取中" || readState === "读取失败") {
        workspaceWorkflow.readGates.set(
          "workflow-execution",
          new Promise<void>((resolve, reject) => {
            finishRead = resolve;
            failRead = reject;
          }),
        );
      }
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const view = render(
        <QueryClientProvider client={client}>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter initialEntries={["/chats/chat-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );
      expect(await screen.findByText("和哪个分支比较？")).toBeVisible();
      if (readState === "读取中") {
        expect(
          await screen.findByRole("status", {
            name: "正在读取工作流运行记录…",
          }),
        ).toHaveAttribute("aria-busy", "true");
      }
      if (readState === "读取失败") {
        await waitFor(() =>
          expect(workspaceWorkflow.reads).toHaveBeenCalledWith(
            "chat-1",
            "workflow-execution",
          ),
        );
        await act(async () =>
          failRead(new Error("run history is unavailable")),
        );
        expect(
          await screen.findByText("无法读取工作流运行记录。"),
        ).toBeVisible();
        expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
      }
      if (readState === "确认已启动") {
        expect(
          await screen.findByRole("button", { name: "代码评审 · 执行中" }),
        ).toBeVisible();
        expect(
          screen.queryByRole("button", { name: /取消本次调用|停止本轮/ }),
        ).toBeNull();
      } else {
        const action = readState === "读取成功" ? "取消本次调用" : "停止本轮";
        const trigger = await screen.findByRole("button", { name: action });
        await userEvent.click(trigger);
        expect(workspaceWorkflow.cancel).not.toHaveBeenCalled();
        const dialog = await screen.findByRole("dialog");
        await userEvent.click(
          within(dialog).getByRole("button", { name: "取消" }),
        );
        expect(workspaceWorkflow.cancel).not.toHaveBeenCalled();
        await waitFor(() => expect(trigger).toHaveFocus());
        await userEvent.click(trigger);
        let finishCancel = () => {};
        const cancelGate = new Promise<undefined>((resolve) => {
          finishCancel = () => resolve(undefined);
        });
        workspaceWorkflow.cancel.mockImplementationOnce(() => cancelGate);
        const confirmation = await screen.findByRole("dialog");
        const confirm = within(confirmation).getByRole("button", {
          name: action,
        });
        try {
          await userEvent.click(confirm);
          await waitFor(() => {
            expect(confirm).toHaveAttribute("aria-busy", "true");
            expect(workspaceWorkflow.cancel).toHaveBeenCalledWith(
              expect.objectContaining({
                path: { chatId: "chat-1" },
                query: { executionId: "workflow-execution" },
              }),
              expect.anything(),
            );
          });
          await userEvent.keyboard("{Escape}");
          expect(confirmation).toBeVisible();
        } finally {
          finishCancel();
        }
        await waitFor(() => expect(confirmation).not.toBeInTheDocument());
      }
      if (readState === "读取失败") {
        workspaceWorkflow.readGates.delete("workflow-execution");
        await userEvent.click(screen.getByRole("button", { name: "重试" }));
        await waitFor(() =>
          expect(screen.queryByText("无法读取工作流运行记录。")).toBeNull(),
        );
      }
      if (readState === "读取中") await act(async () => finishRead());
      view.unmount();
      client.clear();
    },
  );

  it.each(["加载更早消息", "收到新的执行", "读取新增消息的运行记录失败"])(
    "%s时保留正在输入的工作流问题",
    async (change) => {
      let resolveGate!: () => void;
      let rejectGate!: (reason: Error) => void;
      const gate = new Promise<void>((resolve, reject) => {
        resolveGate = resolve;
        rejectGate = reject;
      });
      const human = {
        id: "workflow-question",
        status: "waiting" as const,
        snapshotDigest: "frozen",
        prompt: "补充归档备注",
        options: { kind: "text" as const },
      };
      historyMessages.current = [
        {
          id: "current-input",
          role: "user",
          content: "开始归档",
          executionId: "current",
          sequence: 3,
          status: "completed",
        },
        {
          id: "current-output",
          role: "assistant",
          executionId: "current",
          sequence: 4,
          status: "running",
        },
      ];
      chatLatestSequence.current = 4;
      chatActiveExecutionID.current = "current";
      workspaceWorkflow.summaries = [
        {
          id: "archive-run",
          definitionId: "archive",
          name: "归档",
          executionId: "current",
          inputMessageId: "current-input",
          status: "running",
          activeRequests: [
            {
              kind: "human",
              definitionId: "archive",
              runId: "archive-run",
              requestId: "workflow-question",
              human,
            },
          ],
        },
      ];
      const earlier = change === "加载更早消息";
      const extra = {
        id: "additional-input",
        role: "user",
        content: "另一轮消息",
        executionId: "extra",
        sequence: earlier ? 1 : 5,
        status: "completed",
      };
      if (earlier) olderHistoryMessages.current = [extra];
      workspaceWorkflow.readGates.set("current,extra", gate);
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const view = render(
        <QueryClientProvider client={client}>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter initialEntries={["/chats/chat-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );
      const user = userEvent.setup();
      const question = await screen.findByPlaceholderText(
        "填写你的回答…",
        {},
        { timeout: 5000 },
      );
      await user.type(question, "请留存第 2 版");
      if (earlier) {
        await user.click(screen.getByRole("button", { name: "加载更早消息" }));
      } else {
        await waitFor(() =>
          expect(
            [...eventObservers.keys()].some((observer) => observer.after === 4),
          ).toBe(true),
        );
        act(() => {
          for (const [observer, { topic, resource }] of eventObservers) {
            if (topic !== "chat" || resource.id !== "chat-1") continue;
            observer.onEvent({
              protocolVersion: 1,
              epoch: "test",
              connectionId: "test",
              deliverySequence: 1,
              eventId: "new-turn",
              topic,
              resource,
              type: "chat.event",
              payload: {
                sequence: 5,
                type: "message.user_created",
                message: extra,
              },
            });
          }
        });
      }
      expect(await screen.findByText("另一轮消息")).toBeVisible();
      await waitFor(() =>
        expect(workspaceWorkflow.reads).toHaveBeenCalledWith(
          "chat-1",
          "current,extra",
        ),
      );
      expect(screen.getByPlaceholderText("填写你的回答…")).toBe(question);
      expect(question).toHaveValue("请留存第 2 版");
      if (change === "读取新增消息的运行记录失败") {
        await act(async () => rejectGate(new Error("batch unavailable")));
        expect(
          await screen.findByText("工作流运行记录未能刷新。"),
        ).toBeVisible();
        expect(screen.getByPlaceholderText("填写你的回答…")).toBe(question);
        expect(question).toHaveValue("请留存第 2 版");
        workspaceWorkflow.readGates.delete("current,extra");
        workspaceWorkflow.summaries = [];
        await user.click(screen.getByRole("button", { name: "重试" }));
      } else {
        workspaceWorkflow.summaries = [];
        await act(async () => resolveGate());
      }
      await waitFor(() => expect(question).not.toBeInTheDocument());
      view.unmount();
      client.clear();
    },
  );

  it("伙伴档案优化在输入框显示标签并只向首发提交修改意图，接纳后进入普通对话", async () => {
    const { client, view } = renderProfileOptimizationDraft();
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() =>
      expect(
        input.querySelector('[data-chat-composer-reference="optimizeProfile"]'),
      ).toHaveTextContent("档案优化"),
    );
    expect(
      screen.queryByText("告诉伙伴你想怎样修改档案。"),
    ).not.toBeInTheDocument();
    expect(createChat).not.toHaveBeenCalled();
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      "只保留代码审查职责",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    expect(createChat.mock.calls[0]?.[0]).toMatchObject({
      body: {
        wakerId: "waker-1",
        text: "只保留代码审查职责",
        optimizeProfile: true,
      },
    });
    await waitFor(() =>
      expect(screen.getByLabelText("对话路由")).toHaveTextContent(
        /^\/chats\/chat-1\?wakerId=waker-1$/,
      ),
    );
    expect(
      document.querySelector(
        '[data-chat-composer-reference="optimizeProfile"]',
      ),
    ).not.toBeInTheDocument();
    view.unmount();
    client.clear();
  });

  it("伙伴档案优化标签可以删除，删除后按普通首发发送", async () => {
    const { client, view } = renderProfileOptimizationDraft();
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() => expect(input).toHaveTextContent("档案优化"));
    await user.clear(input);
    await waitFor(() => expect(input).not.toHaveTextContent("档案优化"));
    expect(screen.getByLabelText("对话路由")).not.toHaveTextContent(
      "optimizeProfile",
    );
    await user.type(input, "继续普通任务");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    expect(createChat.mock.calls[0]?.[0]).toMatchObject({
      body: { text: "继续普通任务" },
    });
    expect(createChat.mock.calls[0]?.[0]).not.toMatchObject({
      body: { optimizeProfile: true },
    });
    view.unmount();
    client.clear();
  });

  it("普通新对话没有伙伴档案优化标签或页面说明", async () => {
    const { client, view } = renderProfileOptimizationDraft(false);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    expect(
      input.querySelector('[data-chat-composer-reference="optimizeProfile"]'),
    ).toBeNull();
    expect(
      screen.queryByText("告诉伙伴你想怎样修改档案。"),
    ).not.toBeInTheDocument();
    expect(createChat).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it("普通对话直接发送首条输入，并在回执不明后用恢复的草稿重试同一请求", async () => {
    createChat.mockRejectedValueOnce(new TypeError("network interrupted"));
    const { client, view } = renderProfileOptimizationDraft(false);
    const user = userEvent.setup();
    const editor = await screen.findByRole("textbox", { name: "输入消息" });
    expect(screen.queryByRole("button", { name: "交办" })).toBeNull();
    const sendButton = screen.getByRole("button", { name: "发送消息" });
    await user.type(editor, "持续核对本周发布");
    await user.click(sendButton);
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    const original = createChat.mock.calls[0]?.[0];
    expect(original).toMatchObject({
      body: { text: "持续核对本周发布" },
    });
    expect(original?.body).not.toHaveProperty("startWork");
    await waitFor(() => expect(editor).toHaveValue("持续核对本周发布"));
    await user.click(sendButton);
    await waitFor(() => expect(createChat).toHaveBeenCalledTimes(2));
    expect(createChat.mock.calls[1]?.[0]?.body).toEqual(original?.body);
    view.unmount();
    client.clear();
  });

  it.each([{}, { attachmentOnly: true }, { codeReferenceOnly: true }])(
    "普通会话在时间线保留回报和原交办引用 %j",
    async (inputKind) => {
      const messageId = "a".repeat(32);
      const ordinaryId = "b".repeat(32);
      const reportId = "f".repeat(32);
      const report = "已经核对三条交付";
      const content = inputKind.attachmentOnly
        ? "请查看附件。"
        : inputKind.codeReferenceOnly
          ? "请查看引用的代码片段。"
          : "核对交付记录";
      const input = inputKind.attachmentOnly
        ? {
            ...inputKind,
            attachments: [
              {
                type: "file",
                name: "交付记录.md",
                path: "attachments/sent/交付记录.md",
              },
            ],
          }
        : inputKind.codeReferenceOnly
          ? {
              ...inputKind,
              codeReferences: [
                {
                  path: "records.md",
                  startLine: 1,
                  endLine: 1,
                  content: "记录",
                },
              ],
            }
          : inputKind;
      historyMessages.current = [
        {
          id: messageId,
          role: "user",
          content,
          createdSequence: 1,
          ...input,
        },
        ...(inputKind.attachmentOnly || inputKind.codeReferenceOnly
          ? [
              {
                id: ordinaryId,
                role: "user",
                content: "普通附件或引用",
                createdSequence: 2,
                ...input,
              },
            ]
          : []),
        {
          id: reportId,
          executionId: "reported-execution",
          role: "assistant",
          status: "completed",
          createdSequence: 3,
          displayParts: [{ id: "report", type: "text", text: report }],
        },
      ];
      const messageIds = historyMessages.current.map(({ id }) => id);
      readWorkTickets.mockResolvedValue({
        data: [
          {
            messageId,
            ticket: {
              id: messageId,
              workChatId: "chat-1",
              status: "waiting",
              summary: report,
              updatedAt: 1795650000,
            },
          },
        ],
        request: new Request("http://127.0.0.1:8080/api/v1/work-tickets"),
        response: new Response(),
      });
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );
      const user = userEvent.setup();
      const reported = await screen.findByText(report);
      expect(reported.closest("[data-message-id]")).toHaveAttribute(
        "data-message-id",
        reportId,
      );
      await waitFor(() =>
        expect(readWorkTickets).toHaveBeenCalledWith(
          expect.objectContaining({
            query: {
              originKind: "chat",
              originId: "chat-1",
              messageId: messageIds,
            },
          }),
        ),
      );
      const submitted = document.querySelector<HTMLElement>(
        `[data-message-id="${messageId}"]`,
      );
      if (!submitted) throw Error("缺少原交办消息");
      expect(
        within(submitted).queryByRole("button", { name: "查看工作记录" }),
      ).toBeNull();
      expect(screen.queryByText("等待输入")).toBeNull();
      const other = document.querySelector<HTMLElement>(
        `[data-message-id="${ordinaryId}"]`,
      );
      if (other)
        expect(
          within(other).queryByRole("button", { name: "回复" }),
        ).toBeNull();
      await user.click(
        await within(submitted).findByRole("button", { name: "回复" }),
      );
      expect(screen.getByText(`回复：${content}`)).toBeVisible();
      const editor = screen.getByRole("textbox", { name: "输入消息" });
      await user.type(editor, "也核对今天的记录");
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
        path: { chatId: "chat-1" },
        body: { replyToMessageId: messageId, text: "也核对今天的记录" },
      });
      expect(sendMessage.mock.calls[0]?.[0]?.body).not.toHaveProperty(
        "startWork",
      );
    },
  );

  it("普通会话读取引用关联失败时保留消息，并可就地重试", async () => {
    const messageId = "a".repeat(32);
    const query = {
      originKind: "chat",
      originId: "chat-1",
      messageId: [messageId],
    };
    historyMessages.current = [
      {
        id: messageId,
        role: "user",
        content: "核对交付记录",
        createdSequence: 1,
      },
    ];
    readWorkTickets
      .mockResolvedValueOnce({
        data: [
          {
            messageId,
            ticket: { id: messageId, status: "waiting", workChatId: "chat-1" },
          },
        ],
        request: new Request("http://127.0.0.1:8080/api/v1/work-tickets"),
        response: new Response(),
      })
      .mockRejectedValueOnce(
        new ApiError("工单服务暂不可用", "ServiceUnavailable", 503),
      );
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const original = await screen.findByText("核对交付记录");
    await waitFor(() => expect(readWorkTickets).toHaveBeenCalledOnce());
    await act(() =>
      client.refetchQueries({ queryKey: listWorkTicketsQueryKey({ query }) }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("工单服务暂不可用");
    expect(original).toBeVisible();
    expect(screen.queryByRole("button", { name: "查看工作记录" })).toBeNull();
    await userEvent.click(within(alert).getByRole("button", { name: "重试" }));
    await waitFor(() => expect(alert).not.toBeInTheDocument());
    expect(readWorkTickets).toHaveBeenCalledTimes(3);
  });

  it("伙伴档案优化首发明确拒绝后恢复标签和正文，允许移除标签后重新发送", async () => {
    createChat.mockRejectedValueOnce(
      new ApiError("模型拒绝", "RuntimeModelSelectionFailed", 500),
    );
    const { client, view } = renderProfileOptimizationDraft();
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() => expect(input).toHaveTextContent("档案优化"));
    await user.type(input, "只保留代码审查职责");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    await waitFor(() => {
      expect(input).toHaveTextContent("档案优化");
      expect(input).toHaveValue("只保留代码审查职责");
    });
    expect(
      screen.queryByRole("button", { name: "重试原发送" }),
    ).not.toBeInTheDocument();
    await user.clear(input);
    await user.type(input, "普通任务");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledTimes(2));
    expect(createChat.mock.calls[1]?.[0]).not.toMatchObject({
      body: { optimizeProfile: true },
    });
    view.unmount();
    client.clear();
  });

  it("伙伴档案优化首发回执未知时恢复标签并仅重试原冻结请求", async () => {
    createChat.mockRejectedValueOnce(new TypeError("network interrupted"));
    const { client, view } = renderProfileOptimizationDraft();
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() => expect(input).toHaveTextContent("档案优化"));
    await user.type(input, "只保留代码审查职责");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    const retry = await screen.findByRole("button", { name: "重试原发送" });
    await waitFor(() => {
      expect(input).toHaveTextContent("档案优化");
      expect(input).toHaveValue("只保留代码审查职责");
    });
    expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
    const original = createChat.mock.calls[0]?.[0];
    expect(original).toMatchObject({ body: { optimizeProfile: true } });
    await user.click(retry);
    await waitFor(() => expect(createChat).toHaveBeenCalledTimes(2));
    expect(createChat.mock.calls[1]?.[0]?.body).toEqual(original?.body);
    await waitFor(() =>
      expect(screen.getByLabelText("对话路由")).toHaveTextContent(
        /^\/chats\/chat-1\?wakerId=waker-1$/,
      ),
    );
    view.unmount();
    client.clear();
  });

  it("伙伴档案优化发送中暂时清空标签仍保留原意图并阻止第二次首发", async () => {
    let finish: (value: AcceptedExecution) => void = () => {};
    createChat.mockImplementationOnce(
      () =>
        new Promise<AcceptedExecution>((resolve) => {
          finish = resolve;
        }),
    );
    const { client, view } = renderProfileOptimizationDraft();
    const user = userEvent.setup();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() => expect(input).toHaveTextContent("档案优化"));
    await user.type(input, "只保留代码审查职责");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    expect(screen.getByLabelText("对话路由")).toHaveTextContent(
      "optimizeProfile=1",
    );
    expect(
      input.querySelector('[data-chat-composer-reference="optimizeProfile"]'),
    ).toBeNull();
    await user.type(input, "不要重复创建");
    await user.keyboard("{Enter}");
    expect(screen.getByLabelText("对话路由")).toHaveTextContent(
      "optimizeProfile=1",
    );
    expect(createChat).toHaveBeenCalledOnce();
    expect(createChat.mock.calls[0]?.[0]).toMatchObject({
      body: { text: "只保留代码审查职责", optimizeProfile: true },
    });
    await act(async () =>
      finish({
        chat: { id: "chat-1", wakerId: "waker-1" },
        execution: { id: "execution-2", status: "running" },
      }),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("对话路由")).toHaveTextContent(
        /^\/chats\/chat-1\?wakerId=waker-1$/,
      ),
    );
    view.unmount();
    client.clear();
  });

  it.each(["lead", "member", "replay", "network", "restore"] as const)(
    "团队引用通过原发送入口并保留所属页签，场景=%s",
    async (mode) => {
      const leadReport = "成员提交的发布报告";
      const memberText = "成员对话中的答复";
      memberHistoryMessages.current = [
        {
          id: "member-reply-target",
          role: "assistant",
          createdSequence: 3,
          status: "completed",
          displayParts: [{ type: "text", text: memberText }],
        },
      ];
      const members: TeamChatFixtureContext["members"] = [
        {
          id: "waker-1",
          name: "团队负责人",
          chatId: "team-lead-chat",
          isLead: true,
          model: "gpt-5",
          permissionLevel: "auto",
          reasoning: "",
          runtimeId: "codex",
        },
        {
          id: "waker-2",
          name: "执行成员",
          chatId: "member-chat",
          isLead: false,
          model: "gpt-5",
          permissionLevel: "auto",
          reasoning: "",
          runtimeId: "codex",
        },
      ];
      wakerResources.current = members.map(({ id, name }) => ({ id, name }));
      const onSendMessage = vi.fn<TeamChatFixtureContext["onSendMessage"]>(
        async () => ({
          execution: { id: "team-quote-execution", status: "running" },
        }),
      );
      let rejectSend: (error: Error) => void = () => {};
      const failInOtherTab =
        mode === "replay" || mode === "network" || mode === "restore";
      if (failInOtherTab) {
        onSendMessage.mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              rejectSend = reject;
            }),
        );
      }
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <WorkspaceProvider>
            <ChatQueueProvider>
              <TooltipProvider delayDuration={0}>
                <MemoryRouter initialEntries={["/team"]}>
                  <Routes>
                    <Route element={<ChatLayout rightPanel="workspace" />}>
                      <Route
                        path="/team"
                        element={
                          <>
                            <TeamMemberTabControls
                              leadControl
                              members={[
                                {
                                  chatId: "member-chat",
                                  name: "执行成员",
                                  wakerId: "waker-2",
                                },
                              ]}
                            />
                            <TeamChatPageContent
                              chatId="team-lead-chat"
                              teamContext={{
                                channelId: "team-1",
                                leadProcessing: false,
                                leadWakerId: "waker-1",
                                members,
                                name: "研发团队",
                                timeline: [
                                  {
                                    chatId: "team-lead-chat",
                                    coordinator: true,
                                    wakerId: "waker-2",
                                    message: {
                                      id: "report-target",
                                      role: "user",
                                      actor: "team_member",
                                      content: leadReport,
                                      displayParts: [
                                        {
                                          id: "report-body",
                                          type: "text",
                                          text: leadReport,
                                        },
                                      ],
                                      createdSequence: 5,
                                      sourceChatId: "member-chat",
                                      sourceWakerId: "waker-2",
                                    },
                                  },
                                ],
                                hasEarlierTimelineMessages: false,
                                isLoadingEarlierTimelineMessages: false,
                                onLoadEarlierTimelineMessages: vi.fn(),
                                onCreateThread: vi.fn(),
                                onSendMessage,
                                onStopWork: vi.fn(),
                                onThreadCreated: vi.fn(),
                                onUpdateMemberConfigs: vi.fn(),
                                renderTaskBoard: () => null,
                                threadId: "thread-1",
                                workState: "idle",
                                workProgress: {
                                  phase: "idle",
                                  review: 0,
                                  terminal: 0,
                                  total: 0,
                                },
                              }}
                            />
                          </>
                        }
                      />
                    </Route>
                  </Routes>
                </MemoryRouter>
              </TooltipProvider>
            </ChatQueueProvider>
          </WorkspaceProvider>
        </QueryClientProvider>,
      );

      const openMember = () =>
        user.click(
          screen.getByRole("button", { name: "测试打开执行成员会话" }),
        );
      const openLead = () =>
        user.click(screen.getByRole("button", { name: "测试打开主聊" }));
      const input = () => screen.getByRole("textbox", { name: "输入消息" });
      if (mode === "member") {
        await openMember();
        await screen.findByText(memberText);
      } else {
        await user.click(
          await screen.findByRole("button", { name: "展开 执行成员 的消息" }),
        );
        await screen.findByText(leadReport);
        await user.type(input(), "@执行");
        await user.click(
          await screen.findByRole("option", { name: /执行成员/ }),
        );
        expect(
          input().querySelector("[data-chat-composer-member]"),
        ).not.toBeNull();
      }
      await user.click(await screen.findByRole("button", { name: "回复" }));
      expect(screen.getByRole("button", { name: "移除回复" })).toBeVisible();
      expect(input().querySelector("[data-chat-composer-member]")).toBeNull();
      await user.type(input(), "引用团队消息");
      if (mode === "lead") {
        await openMember();
        expect(screen.queryByRole("button", { name: "移除回复" })).toBeNull();
        await openLead();
        expect(screen.getByRole("button", { name: "移除回复" })).toBeVisible();
        expect(input()).toHaveValue("引用团队消息");
      }
      await user.click(screen.getByRole("button", { name: "发送消息" }));

      if (mode === "member") {
        await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
        expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
          path: { chatId: "member-chat" },
          body: {
            replyToMessageId: "member-reply-target",
            text: "引用团队消息",
          },
        });
        expect(onSendMessage).not.toHaveBeenCalled();
        return;
      }

      await waitFor(() => expect(onSendMessage).toHaveBeenCalledOnce());
      const first = onSendMessage.mock.calls[0]?.[0];
      expect(first).toMatchObject({
        replyToMessageId: "report-target",
        text: "引用团队消息",
      });
      expect(first?.mentionWakerId).toBeUndefined();
      expect(sendMessage).not.toHaveBeenCalled();
      if (failInOtherTab) {
        if (mode !== "restore") await user.type(input(), "主聊的新草稿");
        await openMember();
        await act(async () =>
          rejectSend(
            mode === "network"
              ? new ApiError("连接中断", "NETWORK")
              : new ApiError("原消息不可用", "ChatReplyTargetUnavailable", 404),
          ),
        );
        expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
        await openLead();
        if (mode === "restore") {
          expect(
            screen.getByRole("button", { name: "移除回复" }),
          ).toBeVisible();
          await waitFor(() => expect(input()).toHaveValue("引用团队消息"));
          expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
          await user.click(
            screen.getByRole("button", { name: "关闭错误提示" }),
          );
          return;
        }
        expect(input()).toHaveValue("主聊的新草稿");
        await user.click(await screen.findByRole("button", { name: "重试" }));
        await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(2));
        const retried = onSendMessage.mock.calls[1]?.[0];
        if (mode === "replay") {
          expect(retried?.submissionId).toEqual(expect.any(String));
          expect(retried?.submissionId).not.toBe(first?.submissionId);
          expect(retried).toEqual({
            ...first,
            submissionId: retried?.submissionId,
          });
        } else expect(retried).toEqual(first);
        expect(input()).toHaveValue("主聊的新草稿");
        await waitFor(() =>
          expect(screen.queryByRole("button", { name: "重试" })).toBeNull(),
        );
      }
    },
  );

  it.each([
    {
      route: "/chat?draftId=bound&wakerId=waker-1",
      selected: "bound-model",
      reasoning: "high",
    },
    {
      route: "/chats/chat-1?wakerId=waker-1",
      selected: "historical-model",
      reasoning: undefined,
    },
  ])(
    "仅在普通新聊天使用伙伴绑定模型 $route",
    async ({ route, selected, reasoning }) => {
      wakerResources.current = [
        {
          id: "waker-1",
          name: "测试伙伴",
          defaultModel: {
            runtimeId: "codex",
            accountId: "system",
            model: "bound-model",
            reasoning: "high",
          },
        },
      ];
      runtimeOptions.current = [
        {
          id: "codex",
          name: "Codex",
          enabled: true,
          installed: true,
          state: "ready",
          defaultModel: "gpt-5",
          models: [
            { id: "gpt-5", name: "GPT-5" },
            { id: "historical-model", name: "Historical Model" },
            {
              id: "bound-model",
              name: "Bound Model",
              reasoningOptions: [
                { id: "low", name: "Low" },
                { id: "high", name: "High" },
              ],
            },
          ],
        },
      ];
      chatLastRuntimeID.current = "codex";
      chatLastModel.current = "historical-model";
      const user = userEvent.setup();
      const client = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={client}>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={[route]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chat" element={<ChatPage />} />
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );
      const control = await screen.findByTestId("composer-model-control");
      await waitFor(() =>
        expect(control).toHaveAccessibleName(
          selected === "bound-model" ? /Bound Model/ : /Historical Model/,
        ),
      );
      if (reasoning) {
        await waitFor(() => expect(control).toHaveAccessibleName(/高/));
        await user.click(control);
        await user.click(screen.getByRole("radio", { name: "GPT-5" }));
        expect(control).toHaveAccessibleName(/GPT-5/);
      }
    },
  );

  it("失效的绑定账号可以切回原生登录并选用其他模型", async () => {
    wakerResources.current = [
      {
        id: "waker-1",
        name: "测试伙伴",
        defaultModel: {
          runtimeId: "fixture-runtime",
          accountId: "removed-account",
          model: "old-model",
        },
      },
    ];
    runtimeOptions.current = [
      {
        id: "fixture-runtime",
        name: "Fixture Agent",
        enabled: true,
        installed: true,
        state: "ready",
        defaultModel: "new-model",
        models: [{ id: "new-model", name: "Available Model" }],
      },
    ];
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter
              initialEntries={["/chat?draftId=recover&wakerId=waker-1"]}
            >
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chat" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(/伙伴绑定的模型配置不可用/)).toBeVisible();
    const control = screen.getByTestId("composer-model-control");
    await user.click(control);
    await user.click(screen.getByRole("combobox", { name: "账号" }));
    await user.click(await screen.findByRole("option", { name: "内置账号" }));
    await user.click(
      await screen.findByRole("radio", { name: "Available Model" }),
    );
    expect(control).toHaveAccessibleName(/Available Model/);
    expect(
      screen.queryByText(/伙伴绑定的模型配置不可用/),
    ).not.toBeInTheDocument();
  });

  it("根欢迎入口把既有最近伙伴解析贡献给主顶栏，不按伙伴列表首项猜owner", async () => {
    wakerResources.current = [
      { id: "first-other", name: "另一个伙伴" },
      { id: "waker-2", name: "真实最近伙伴" },
    ];
    writeChatLastWakerId("waker-2");
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <WorkspaceProvider>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter initialEntries={["/"]}>
                <AppSceneWorkspaceProvider
                  location={{ pathname: "/", search: "" }}
                  navigate={() => {}}
                >
                  <ResolvedOwnerProbe />
                  <Routes>
                    <Route element={<ChatLayout />}>
                      <Route path="/" element={<ChatEntryPage />} />
                    </Route>
                  </Routes>
                </AppSceneWorkspaceProvider>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </WorkspaceProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByRole("status", { name: "已解析伙伴" }),
      ).toHaveTextContent("waker-2"),
    );
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it("插件示例只填独立草稿输入，不创建会话或发送消息", async () => {
    wakerPlugins.current = [
      {
        plugin: { id: "plugin-office", name: "办公插件" },
        ready: true,
        versions: [{ id: "pv1", version: "1.0.0" }],
        installations: [
          { wakerId: "waker-1", versionId: "pv1", enabled: true },
        ],
      },
    ];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter
              initialEntries={[
                {
                  pathname: "/chat",
                  search: "?draftId=plugin-example&wakerId=waker-1",
                  state: {
                    chatDraftIntent: {
                      draftId: "plugin-example",
                      wakerId: "waker-1",
                      text: "检查插件示例中的仓库变更",
                      pluginId: "plugin-office",
                    },
                  },
                },
              ]}
            >
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chat" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() =>
      expect(input).toHaveTextContent("检查插件示例中的仓库变更"),
    );
    await waitFor(() =>
      expect(
        document.querySelector('[data-chat-composer-plugin="plugin-office"]'),
      ).toBeInTheDocument(),
    );
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it("技能示例填入独立草稿并选中真实已启用技能，不自动创建会话或发送", async () => {
    wakerSkills.current = [
      {
        enabled: true,
        skill: {
          id: "skill-review",
          name: "代码审查",
          description: "检查真实改动",
        },
        currentVersion: { version: "1.4.0" },
      },
    ];
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter
              initialEntries={[
                {
                  pathname: "/chat",
                  search: "?draftId=skill-example&wakerId=waker-1",
                  state: {
                    chatDraftIntent: {
                      draftId: "skill-example",
                      wakerId: "waker-1",
                      text: "帮我使用这个技能。",
                      skillId: "skill-review",
                    },
                  },
                },
              ]}
            >
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chat" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() => expect(input).toHaveTextContent("帮我使用这个技能。"));
    await waitFor(() =>
      expect(
        document.querySelector('[data-chat-composer-skill="skill-review"]'),
      ).toBeInTheDocument(),
    );
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it("连接应用按草稿切换同 ID 的插件与连接器，显式发送才提交所选引用", async () => {
    const id = "connector-browser";
    wakerPlugins.current = [
      {
        plugin: { id, name: "办公插件" },
        versions: [{ id: "pv1", version: "1.0.0" }],
        installations: [
          { wakerId: "waker-1", versionId: "pv1", enabled: true },
        ],
      },
    ];
    wakerConnectors.current = [
      { enabled: true, connector: { id, name: "浏览器工具" } },
      { enabled: false, connector: { id: "off", name: "已停用" } },
      {
        enabled: true,
        connector: {
          id: "internal",
          name: "团队协作",
          activationPolicy: "team_context",
        },
      },
    ];
    const user = userEvent.setup();
    const { client, view } = renderConnectorPromptDraft();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    const apps = await screen.findByRole("button", { name: "连接应用" });
    await waitFor(() => expect(input).toHaveTextContent("浏览器工具"));
    expect(apps.closest(".ui-ccc__foot")).not.toBeNull();
    await user.click(apps);
    const connector = await screen.findByRole("menuitemcheckbox", {
      name: "浏览器工具",
    });
    expect(connector).toBeChecked();
    expect(screen.getAllByRole("menuitemcheckbox")).toHaveLength(2);
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "办公插件" }),
    );
    await waitFor(() => expect(input).toHaveTextContent("办公插件"));
    await user.click(screen.getByRole("button", { name: "添加附件" }));
    expect(
      screen.getByRole("menuitemcheckbox", { name: "办公插件" }),
    ).toBeChecked();
    await user.click(
      screen.getByRole("menuitemcheckbox", { name: "浏览器工具" }),
    );
    await waitFor(() => expect(input).not.toHaveTextContent("浏览器工具"));
    expect(input).toHaveTextContent("帮我使用这个连接器。");
    expect(input).toHaveTextContent("办公插件");
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    expect(createChat.mock.calls[0]?.[0]).toMatchObject({
      body: { pluginIds: [id], connectorIds: [] },
    });
    view.unmount();
    client.clear();
  });

  it("连接器示例只填独立草稿并选中真实已启用连接器，发送由用户显式触发", async () => {
    wakerConnectors.current = [
      {
        enabled: true,
        connector: {
          id: "connector-browser",
          name: "浏览器工具",
          activationPolicy: "per_execution",
        },
      },
    ];
    const user = userEvent.setup();
    const { client, view } = renderConnectorPromptDraft();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() =>
      expect(
        input.querySelector(
          '[data-chat-composer-connector="connector-browser"]',
        ),
      ).toBeInTheDocument(),
    );
    expect(input).toHaveTextContent("帮我使用这个连接器。");
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled(),
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(createChat).toHaveBeenCalledOnce());
    expect(createChat.mock.calls[0]?.[0]).toMatchObject({
      body: {
        text: " 帮我使用这个连接器。",
        connectorIds: ["connector-browser"],
        pluginIds: [],
        skillIds: [],
      },
    });
    view.unmount();
    client.clear();
  });

  it("连接器示例等待真实候选后补单个引用，查询刷新不重复或覆盖用户草稿", async () => {
    const user = userEvent.setup();
    const { client, view } = renderConnectorPromptDraft();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() =>
      expect(
        client.getQueryState(["waker-connectors", "waker-1"])?.status,
      ).toBe("success"),
    );
    expect(input.querySelector("[data-chat-composer-connector]")).toBeNull();
    await user.type(input, " 保留用户补充");
    const options = [
      {
        enabled: true,
        connector: {
          id: "connector-browser",
          name: "浏览器工具",
          activationPolicy: "per_execution",
        },
      },
    ];
    act(() => client.setQueryData(["waker-connectors", "waker-1"], options));
    await waitFor(() =>
      expect(
        input.querySelectorAll(
          '[data-chat-composer-connector="connector-browser"]',
        ),
      ).toHaveLength(1),
    );
    expect(input).toHaveTextContent("帮我使用这个连接器。");
    expect(input).toHaveTextContent("保留用户补充");
    act(() =>
      client.setQueryData(["waker-connectors", "waker-1"], [...options]),
    );
    expect(
      input.querySelectorAll("[data-chat-composer-connector]"),
    ).toHaveLength(1);
    expect(input.textContent?.match(/帮我使用这个连接器。/g)).toHaveLength(1);
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it.each([
    { enabled: false, activationPolicy: "per_execution" },
    { enabled: true, activationPolicy: "team_context" },
    { enabled: true, activationPolicy: "workflow_context" },
  ])("连接器示例不自动启用或引用不可选择的连接器 %o", async (eligibility) => {
    wakerConnectors.current = [
      {
        enabled: eligibility.enabled,
        connector: {
          id: "connector-browser",
          name: "不可选择的工具",
          activationPolicy: eligibility.activationPolicy,
        },
      },
    ];
    const { client, view } = renderConnectorPromptDraft();
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() =>
      expect(
        client.getQueryState(["waker-connectors", "waker-1"])?.status,
      ).toBe("success"),
    );
    expect(input).toHaveTextContent("帮我使用这个连接器。");
    expect(input.querySelector("[data-chat-composer-connector]")).toBeNull();
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it.each([
    { routeDraftId: "other-draft" },
    { intentWakerId: "other-partner" },
  ])("连接器示例不消费其他草稿或伙伴的输入 %o", async (route) => {
    wakerConnectors.current = [
      {
        enabled: true,
        connector: { id: "connector-browser", name: "浏览器工具" },
      },
    ];
    const { client, view } = renderConnectorPromptDraft(route);
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() =>
      expect(
        client.getQueryState(["waker-connectors", "waker-1"])?.status,
      ).toBe("success"),
    );
    expect(input).not.toHaveTextContent("帮我使用这个连接器。");
    expect(input.querySelector("[data-chat-composer-connector]")).toBeNull();
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it("新聊天空态保留输入框，不展示中央大头像、问候和推荐提示", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter
              initialEntries={["/chat?draftId=suggestions&wakerId=waker-1"]}
            >
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chat" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("textbox", { name: "输入消息" });
    await waitFor(() => expect(client.getQueryData(["wakers"])).toBeDefined());
    expect(
      screen.queryByRole("heading", { name: "今天想一起完成什么？" }),
    ).toBeNull();
    expect(view.container.querySelector(".size-avatar-docked")).toBeNull();
    for (const prompt of [
      "阅读当前项目，给我一个可执行的实现计划",
      "检查当前改动，优先指出真实风险",
      "分析项目现状并建议最值得做的下一步",
    ])
      expect(
        screen.queryByRole("button", { name: prompt }),
      ).not.toBeInTheDocument();
    expect(createChat).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
    view.unmount();
    client.clear();
  });

  it("隐藏 Scene 暂停伙伴与插件候选读取，恢复可见后才加载", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const content = (active: boolean) => (
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter>
                <ChatPageContent
                  presentationScopeKey="draft:hidden"
                  entry={{
                    active,
                    directoryLabel: "",
                    scopeKey: "draft:hidden",
                    wakerId: "waker-1",
                    prepareSubmission: vi.fn(),
                    onAccepted: vi.fn(),
                    onRefresh: vi.fn(),
                  }}
                />
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </WorkspaceProvider>
      </QueryClientProvider>
    );
    const view = render(content(false));
    expect(queryClient.getQueryData(["wakers"])).toBeUndefined();
    expect(
      queryClient
        .getQueryCache()
        .find({ queryKey: ["wakers"] })
        ?.getObserversCount(),
    ).toBe(0);
    expect(wakerPluginReads).not.toHaveBeenCalled();
    view.rerender(content(true));
    await waitFor(() =>
      expect(queryClient.getQueryData(["wakers"])).toBeDefined(),
    );
    await waitFor(() => expect(wakerPluginReads).toHaveBeenCalledTimes(1));
    view.unmount();
    queryClient.clear();
  });
  it("切换到新会话后旧会话完成响应不再写入当前 Scene", async () => {
    const user = userEvent.setup();
    let resolveSend!: (result: AcceptedExecution) => void;
    const sendA = vi.fn(
      () =>
        new Promise<AcceptedExecution>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const acceptedA = vi.fn();
    const acceptedB = vi.fn();
    const sendB = vi.fn(async () => ({
      chat: { id: "chat-b", wakerId: "waker-1" },
      execution: { id: "execution-b", status: "pending" as const },
    }));
    const entry = (
      scopeKey: string,
      onSend: (
        message: Parameters<ChatWorkspaceEntry["prepareSubmission"]>[0],
      ) => Promise<AcceptedExecution>,
      onAccepted: ChatWorkspaceEntry["onAccepted"],
    ) => ({
      active: true,
      directoryLabel: "",
      onAccepted,
      onRefresh: vi.fn(),
      prepareSubmission: (
        message: Parameters<ChatWorkspaceEntry["prepareSubmission"]>[0],
      ) => ({ accept: () => onSend(message) }),
      scopeKey,
      wakerId: "waker-1",
    });
    function Harness() {
      const [activeTabId, updateActiveTab] = useState("draft:A");
      const workspaceValue = (routeSceneId: string) => ({
        dispatch: vi.fn(),
        routeSceneId,
        snapshot: { activeTabId, tabs: [] },
        syncWorkspace: vi.fn(),
      });
      return (
        <>
          <button
            type="button"
            onClick={() =>
              updateActiveTab((current) =>
                current === "draft:A" ? "draft:B" : "draft:A",
              )
            }
          >
            切换会话
          </button>
          <AppSceneWorkspaceContextProvider value={workspaceValue("draft:A")}>
            <div data-testid="chat-a">
              <ChatPageContent
                presentationScopeKey="draft:A"
                entry={entry("draft:A", sendA, acceptedA)}
              />
            </div>
          </AppSceneWorkspaceContextProvider>
          <AppSceneWorkspaceContextProvider value={workspaceValue("draft:B")}>
            <div data-testid="chat-b">
              <ChatPageContent
                presentationScopeKey="draft:B"
                entry={entry("draft:B", sendB, acceptedB)}
              />
            </div>
          </AppSceneWorkspaceContextProvider>
        </>
      );
    }

    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <WorkspaceProvider>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter initialEntries={["/chat"]}>
                <Harness />
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </WorkspaceProvider>
      </QueryClientProvider>,
    );

    const input = within(screen.getByTestId("chat-a")).getByRole("textbox", {
      name: "输入消息",
    });
    const sendButton = within(screen.getByTestId("chat-a")).getByRole(
      "button",
      { name: "发送消息" },
    );
    await user.type(input, "A 的消息");
    await waitFor(() => expect(sendButton).not.toBeDisabled());
    await user.click(sendButton);
    await waitFor(() => expect(sendA).toHaveBeenCalledTimes(1));
    expect(acceptedA).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "切换会话" }));
    const inputB = within(screen.getByTestId("chat-b")).getByRole("textbox", {
      name: "输入消息",
    });
    await user.type(inputB, "B 的消息");
    await user.click(
      within(screen.getByTestId("chat-b")).getByRole("button", {
        name: "发送消息",
      }),
    );
    await waitFor(() => expect(acceptedB).toHaveBeenCalledTimes(1));
    await act(async () => {
      resolveSend({
        chat: { id: "chat-a", wakerId: "waker-1" },
        execution: { id: "execution-a", status: "pending" },
      });
    });

    expect(acceptedA).not.toHaveBeenCalled();
    expect(screen.getByTestId("chat-b")).toBeVisible();
    expect(screen.getByTestId("chat-b")).toHaveTextContent("B 的消息");
    expect(screen.getByTestId("chat-b")).not.toHaveTextContent("A 的消息");

    await user.click(screen.getByRole("button", { name: "切换会话" }));
    await waitFor(() => expect(acceptedA).toHaveBeenCalledTimes(1));
  });

  it("父工作区中的成员聊天独立保存和发送所选账号", async () => {
    accountCIncludesOldModel.current = true;
    chatLastRuntimeID.current = "codex";
    window.localStorage.setItem("bot.account.chat:chat-1", "A");
    window.localStorage.setItem("bot.account.chat:member-chat", "B");
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter initialEntries={["/chats/chat-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route
                      path="/chats/:chatId"
                      element={
                        <>
                          <TeamMemberTabControls
                            scopeKey="chat:chat-1"
                            members={[
                              {
                                chatId: "member-chat",
                                name: "成员",
                                wakerId: "waker-1",
                              },
                            ]}
                          />
                          <ChatPage />
                        </>
                      }
                    />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </WorkspaceProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("composer-model-control")).toHaveAccessibleName(
        /账号 A/,
      ),
    );
    await user.click(screen.getByRole("button", { name: "测试打开成员会话" }));
    await screen.findByText("历史消息：member-chat");
    await waitFor(() =>
      expect(screen.getByTestId("composer-model-control")).toHaveAccessibleName(
        /账号 B/,
      ),
    );
    expect(screen.getByTestId("composer-model-control")).toHaveAccessibleName(
      /b-model/,
    );
    await user.click(screen.getByTestId("composer-model-control"));
    await user.click(screen.getByRole("combobox", { name: "账号" }));
    await user.click(screen.getByRole("option", { name: "账号 C" }));
    await user.click(await screen.findByRole("radio", { name: "c-model" }));
    expect(
      screen.getByRole("dialog", { name: "在当前聊天中继续" }),
    ).toBeVisible();
    expect(screen.getByLabelText("携带最近对话轮数")).toHaveValue(5);
    await user.click(screen.getByRole("radio", { name: "自动总结" }));
    expect(
      screen.getByRole("combobox", { name: "总结模型" }),
    ).toHaveTextContent("b-model");
    await user.clear(screen.getByLabelText("总结不可用时携带的最近轮数"));
    await user.type(screen.getByLabelText("总结不可用时携带的最近轮数"), "3");
    await user.click(screen.getByRole("button", { name: "确认切换并继续" }));
    expect(screen.getByRole("radio", { name: "c-model" })).toBeChecked();
    expect(screen.getByTestId("composer-model-control")).toHaveAccessibleName(
      /c-model/,
    );
    expect(window.localStorage.getItem("bot.account.chat:member-chat")).toBe(
      "C",
    );
    expect(window.localStorage.getItem("bot.account.chat:chat-1")).toBe("A");
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      "成员消息",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { chatId: "member-chat" },
          body: expect.objectContaining({
            accountId: "C",
            model: "c-model",
            startNewSession: true,
            historyTurns: 3,
            historyMode: "summary",
            summaryModel: "b-model",
          }),
        }),
        expect.anything(),
      ),
    );
  });

  it("团队时间线到达即显示，不等待负责人 Chat 请求或 SSE 连接，并持续响应后续快照", async () => {
    chatMessageDelay.current = 5_000;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const context: TeamChatFixtureContext = {
      channelId: "team-1",
      threadId: "thread-1",
      name: "研发团队",
      leadWakerId: "waker-1",
      leadProcessing: false,
      members: [
        {
          id: "waker-1",
          chatId: "team-lead-chat",
          name: "团队负责人",
          isLead: true,
          runtimeId: "codex",
          model: "gpt-5",
          permissionLevel: "auto",
          reasoning: "",
        },
      ],
      timeline: [],
      timelineLoading: true,
      threadDetailLoading: false,
      hasEarlierTimelineMessages: false,
      isLoadingEarlierTimelineMessages: false,
      onLoadEarlierTimelineMessages: vi.fn(),
      onCreateThread: vi.fn(),
      onSendMessage: vi.fn(),
      onStopWork: vi.fn(),
      onThreadCreated: vi.fn(),
      onUpdateMemberConfigs: vi.fn(),
      renderTaskBoard: () => null,
      workState: "idle",
      workProgress: { phase: "idle", review: 0, terminal: 0, total: 0 },
    };
    const view = (teamContext: TeamChatFixtureContext, chatId?: string) => (
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <WorkspaceProvider>
            <ChatQueueProvider>
              <TooltipProvider>
                <MemoryRouter initialEntries={["/team"]}>
                  <Routes>
                    <Route element={<ChatLayout />}>
                      <Route
                        path="/team"
                        element={
                          <TeamChatPageContent
                            chatId={chatId}
                            teamContext={teamContext}
                          />
                        }
                      />
                    </Route>
                  </Routes>
                </MemoryRouter>
              </TooltipProvider>
            </ChatQueueProvider>
          </WorkspaceProvider>
        </QueryClientProvider>
      </StrictMode>
    );
    const { rerender } = render(
      view({ ...context, members: [], threadDetailLoading: true }),
    );
    const input = screen.getByRole("textbox", { name: "输入消息" });
    expect(input).toBeVisible();
    expect(screen.getByLabelText("正在加载对话消息")).toBeVisible();
    expect(
      input.closest("[data-chat-composer-input-body]"),
    ).not.toHaveAttribute("data-composer-compact");
    const permission = screen.getByTestId("composer-permission-control");
    rerender(view(context, "team-lead-chat"));
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(input);
    expect(screen.getByTestId("composer-permission-control")).toBe(permission);
    const onRetry = vi.fn();
    rerender(
      view(
        {
          ...context,
          timelineLoading: false,
          loadError: { message: "团队历史读取失败", onRetry },
        },
        "team-lead-chat",
      ),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("团队历史读取失败");
    expect(within(alert).getByRole("button", { name: "重试" })).toBeEnabled();
    await waitFor(() => expect(permission).toBeEnabled());
    expect(permission.closest(".ui-ccc__tools")).toContainElement(
      screen.getByTestId("composer-model-control"),
    );
    fireEvent.click(
      within(alert).getByRole("button", { name: "关闭错误提示" }),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("composer-permission-control")).toBe(permission);
    const loaded: TeamChatFixtureContext = {
      ...context,
      timelineLoading: false,
      timeline: [
        {
          coordinator: true,
          chatId: "team-lead-chat",
          message: {
            id: "timeline-user",
            role: "user",
            content: "连接之前的历史",
          },
        },
      ],
    };
    rerender(view(loaded, "team-lead-chat"));
    expect(await screen.findByText("连接之前的历史")).toBeVisible();
    expect(
      queryClient.getQueryState(["chats", "messages", "team-lead-chat"])
        ?.status,
    ).toBe("pending");
    rerender(
      view(
        {
          ...loaded,
          timeline: [
            {
              coordinator: true,
              chatId: "team-lead-chat",
              message: {
                id: "timeline-user",
                role: "user",
                content: "无需重新连接的更新",
                revision: 2,
              },
            },
          ],
        },
        "team-lead-chat",
      ),
    );
    expect(await screen.findByText("无需重新连接的更新")).toBeVisible();
    expect(screen.queryByLabelText("正在加载对话消息")).not.toBeInTheDocument();
  });

  it("伙伴入口解析后不触发生命周期 flushSync，也不再插入整页加载", async () => {
    chatListByWaker.current = {
      "waker-1": [{ id: "chat-1", wakerId: "waker-1" }],
    };
    const error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const router = createMemoryRouter(
      [
        {
          element: <ChatLayout />,
          children: [
            { path: "/chat", element: <ChatEntryPage /> },
            { path: "/chats/:chatId", element: <ChatPage /> },
          ],
        },
      ],
      { initialEntries: ["/chat?wakerId=waker-1"] },
    );
    const { container, unmount } = render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider>
              <RouterProvider router={router} />
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>
      </StrictMode>,
    );
    const initialFallback = container.querySelector(
      "[data-chat-loading-tabstrip]",
    );
    const states = observeRenderedState(container, () =>
      container.querySelector("[data-chat-loading-tabstrip]"),
    );
    try {
      expect(
        await screen.findByText("直接进入也应显示的历史消息"),
      ).toBeVisible();
      expect(error.mock.calls.flat().join(" ")).not.toContain("flushSync");
      expect(router.state.location.pathname).toBe("/chats/chat-1");
      expect(
        states.samples.filter((state) => state && state !== initialFallback),
      ).toEqual([]);
    } finally {
      states.disconnect();
      unmount();
      router.dispose();
      error.mockRestore();
    }
  });
  it("团队聚合消息隐藏空态，点击工作成员头像载入该成员完整 Chat 历史", async () => {
    const user = userEvent.setup();
    const stopTeam = vi.fn(async () => {});
    memberHistoryMessages.current = [
      {
        id: "member-input",
        role: "user",
        actor: "team_lead",
        content: "请联网收集今日新闻",
        createdAt: 900,
      },
      {
        id: "message:member-chat",
        role: "assistant",
        executionId: "member-run",
        createdAt: 950,
        updatedAt: 2000,
        status: "completed",
        displayParts: [
          { id: "member-text", type: "text", text: "历史消息：member-chat" },
        ],
      },
      {
        id: "member-execution",
        role: "assistant",
        executionId: "member-execution",
        status: "running",
        createdAt: 2100,
      },
    ];
    wakerResources.current = [
      { id: "waker-1", name: "团队负责人" },
      { id: "waker-2", name: "执行成员" },
      { id: "waker-3", name: "空闲成员" },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={["/team"]}>
                <Routes>
                  <Route element={<ChatLayout rightPanel="workspace" />}>
                    <Route
                      path="/team"
                      element={
                        <>
                          <TeamMemberTabControls
                            members={[
                              {
                                chatId: "member-chat",
                                name: "执行成员",
                                wakerId: "waker-2",
                              },
                              {
                                chatId: "empty-member-chat",
                                name: "空闲成员",
                                wakerId: "waker-3",
                              },
                            ]}
                          />
                          <Link to="?message=coordinator-summary">
                            测试查看团队结果
                          </Link>
                          <TeamChatPageContent
                            chatId="team-lead-chat"
                            teamContext={{
                              channelId: "team-1",
                              leadProcessing: false,
                              leadWakerId: "waker-1",
                              members: [
                                {
                                  chatId: "team-lead-chat",
                                  id: "waker-1",
                                  isLead: true,
                                  model: "gpt-5",
                                  name: "团队负责人",
                                  permissionLevel: "auto",
                                  reasoning: "",
                                  runtimeId: "codex",
                                },
                                {
                                  activeExecutionId: "member-execution",
                                  activeTaskSubject: "汇总科技动态",
                                  chatId: "member-chat",
                                  id: "waker-2",
                                  isLead: false,
                                  model: "gpt-5",
                                  name: "执行成员",
                                  permissionLevel: "auto",
                                  reasoning: "",
                                  runtimeId: "codex",
                                  taskStatus: "in_progress",
                                },
                                {
                                  chatId: "empty-member-chat",
                                  id: "waker-3",
                                  isLead: false,
                                  model: "gpt-5",
                                  name: "空闲成员",
                                  permissionLevel: "auto",
                                  reasoning: "",
                                  runtimeId: "codex",
                                },
                              ],
                              name: "研发团队",
                              delegations: [
                                {
                                  id: "delegate-task",
                                  senderWakerId: "waker-1",
                                  assigneeWakerId: "waker-2",
                                  createdAt: 1000,
                                  executionId: "member-run",
                                  queuedAt: 800,
                                  sentAt: 150,
                                },
                                {
                                  id: "delegate-task-again",
                                  senderWakerId: "waker-1",
                                  assigneeWakerId: "waker-2",
                                  createdAt: 1100,
                                  executionId: "member-run",
                                  queuedAt: 850,
                                  sentAt: 160,
                                },
                                {
                                  id: "delegate-other-partner",
                                  senderWakerId: "waker-1",
                                  assigneeWakerId: "waker-3",
                                  createdAt: 1200,
                                  sentAt: 170,
                                },
                              ],
                              timeline: [
                                {
                                  chatId: "team-lead-chat",
                                  coordinator: true,
                                  message: {
                                    actor: "team_member",
                                    content: "成员结构化报告",
                                    displayParts: [
                                      {
                                        id: "text-1",
                                        text: "成员结构化报告",
                                        type: "text",
                                      },
                                    ],
                                    id: "aggregate-message",
                                    role: "user",
                                    sourceChatId: "member-chat",
                                  },
                                  wakerId: "waker-2",
                                },
                                {
                                  chatId: "team-lead-chat",
                                  coordinator: true,
                                  directDelivered: true,
                                  message: {
                                    actor: "team_member",
                                    content: "成员直接答复",
                                    displayParts: [
                                      {
                                        id: "direct-text",
                                        text: "成员直接答复",
                                        type: "text",
                                      },
                                    ],
                                    id: "direct-member-answer",
                                    createdAt: 1,
                                    role: "user",
                                    sourceChatId: "member-chat",
                                  },
                                  wakerId: "waker-2",
                                },
                                {
                                  chatId: "team-lead-chat",
                                  coordinator: false,
                                  message: {
                                    content: "负责人专属任务完整结果",
                                    displayParts: [
                                      {
                                        id: "text-2",
                                        text: "负责人专属任务完整结果",
                                        type: "text",
                                      },
                                    ],
                                    id: "lead-member-result",
                                    role: "assistant",
                                    status: "completed",
                                  },
                                  wakerId: "waker-1",
                                },
                                {
                                  chatId: "team-lead-chat",
                                  coordinator: true,
                                  message: {
                                    content: "负责人最终汇总",
                                    displayParts: [
                                      {
                                        id: "text-3",
                                        text: "负责人最终汇总",
                                        type: "text",
                                      },
                                    ],
                                    id: "coordinator-summary",
                                    createdAt: 100,
                                    updatedAt: 2000,
                                    role: "assistant",
                                    status: "completed",
                                  },
                                  wakerId: "waker-1",
                                },
                                {
                                  chatId: "member-chat",
                                  coordinator: false,
                                  message: {
                                    actor: "team_lead",
                                    content: "负责人补充说明",
                                    displayParts: [
                                      {
                                        id: "text-follow-up",
                                        text: "负责人补充说明",
                                        type: "text",
                                      },
                                    ],
                                    id: "lead-follow-up",
                                    role: "user",
                                    status: "completed",
                                  },
                                  wakerId: "waker-1",
                                },
                                {
                                  chatId: "member-chat",
                                  coordinator: false,
                                  message: {
                                    displayParts: [
                                      {
                                        id: "text-4",
                                        text: "成员失败详情",
                                        type: "text",
                                      },
                                    ],
                                    errorMessage: "真正错误细节",
                                    id: "member-failed-result",
                                    role: "assistant",
                                    status: "failed",
                                  },
                                  wakerId: "waker-2",
                                },
                                {
                                  chatId: "team-lead-chat",
                                  coordinator: false,
                                  message: {
                                    displayParts: [
                                      {
                                        id: "text-5",
                                        text: "负责人失败详情",
                                        type: "text",
                                      },
                                    ],
                                    id: "lead-failed-result",
                                    role: "assistant",
                                    status: "failed",
                                  },
                                  wakerId: "waker-1",
                                },
                                {
                                  chatId: "member-chat",
                                  coordinator: false,
                                  message: {
                                    displayParts: [
                                      {
                                        id: "text-6",
                                        text: "成员取消详情",
                                        type: "text",
                                      },
                                    ],
                                    id: "member-canceled-result",
                                    role: "assistant",
                                    status: "canceled",
                                  },
                                  wakerId: "waker-2",
                                },
                                {
                                  chatId: "team-lead-chat",
                                  coordinator: false,
                                  message: {
                                    displayParts: [
                                      {
                                        id: "text-7",
                                        text: "负责人取消详情",
                                        type: "text",
                                      },
                                    ],
                                    id: "lead-canceled-result",
                                    role: "assistant",
                                    status: "canceled",
                                  },
                                  wakerId: "waker-1",
                                },
                              ],
                              hasEarlierTimelineMessages: false,
                              isLoadingEarlierTimelineMessages: false,
                              onLoadEarlierTimelineMessages: vi.fn(),
                              onCreateThread: vi.fn(),
                              onSendMessage: vi.fn(),
                              onStopWork: stopTeam,
                              onThreadCreated: vi.fn(),
                              onUpdateMemberConfigs: vi.fn(),
                              renderTaskBoard: () => <div>任务板详情</div>,
                              threadId: "thread-1",
                              workState: "running",
                              workProgress: {
                                activeMemberName: "执行成员",
                                activeTaskSubject: "汇总科技动态",
                                phase: "executing",
                                review: 0,
                                terminal: 0,
                                total: 1,
                              },
                            }}
                          />
                        </>
                      }
                    />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </WorkspaceProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("负责人最终汇总")).toBeVisible();
    const teamStatus = screen
      .getByText("团队仍在执行")
      .closest<HTMLElement>('[role="status"]');
    if (!teamStatus) throw new Error("缺少团队运行状态");
    expect(teamStatus).toBeVisible();
    expect(
      screen.queryByText("执行成员正在处理“汇总科技动态”"),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "停止执行" }));
    expect(stopTeam).toHaveBeenCalledOnce();
    expect(workspaceWorkflow.cancel).not.toHaveBeenCalled();
    expect(screen.queryByText("成员结构化报告")).not.toBeInTheDocument();
    expect(screen.getByText(/收到来自.*的消息/)).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "展开 执行成员 的消息" }),
    );
    expect(screen.getByText("成员结构化报告")).toBeVisible();
    expect(screen.getByText("成员结构化报告").closest(".ui-ansc")).toBeNull();
    expect(screen.getByText("成员直接答复")).toBeVisible();
    for (const [content, author] of [
      ["负责人最终汇总", "团队负责人"],
      ["成员直接答复", "执行成员"],
    ] as const) {
      const row = screen
        .getByText(content)
        .closest<HTMLElement>("[data-message-id]");
      expect(
        row?.querySelector("[data-companion-avatar], [data-chat-message-card]"),
      ).toBeNull();
      expect(row).not.toHaveClass("grid");
      expect(row).toHaveTextContent(author);
      expect(row?.querySelector(".ui-ansc__answer")).toHaveTextContent(content);
      expect(row?.querySelectorAll("time")).toHaveLength(1);
      expect(row?.querySelector("time")?.closest("footer")).not.toBeNull();
    }
    expect(screen.getAllByText("委派给")).toHaveLength(1);
    const delegationRow = screen.getByText("委派给").parentElement;
    if (!delegationRow) throw new Error("missing delegation row");
    expect(within(delegationRow).getAllByRole("button")).toHaveLength(2);
    expect(
      within(delegationRow).getByRole("button", { name: "打开执行成员的会话" }),
    ).toBeVisible();
    expect(
      within(delegationRow).getByRole("button", { name: "打开空闲成员的会话" }),
    ).toBeVisible();
    expect(delegationRow.querySelectorAll("time")).toHaveLength(0);
    expect(
      screen
        .getByText("委派给")
        .compareDocumentPosition(screen.getByText("负责人最终汇总")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText("成员报告")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "全部成员" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("负责人专属任务完整结果"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("成员失败详情")).not.toBeInTheDocument();
    expect(screen.queryByText("负责人失败详情")).not.toBeInTheDocument();
    expect(screen.queryByText("成员取消详情")).not.toBeInTheDocument();
    expect(screen.queryByText("负责人取消详情")).not.toBeInTheDocument();
    expect(screen.queryByText("负责人补充说明")).not.toBeInTheDocument();
    expect(screen.queryByText("把目标交给团队负责人")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("navigation", { name: "团队成员会话" }),
    ).not.toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "负责人未发送草稿");
    const workingMember = within(teamStatus).getByRole("button", {
      name: "打开 执行成员 的对话",
    });
    expect(
      workingMember.querySelector("svg[data-companion-avatar]"),
    ).toBeInTheDocument();
    await user.hover(workingMember);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "执行成员正在处理“汇总科技动态”",
    );
    await user.unhover(workingMember);
    expect(
      within(teamStatus).queryByRole("button", {
        name: "打开 空闲成员 的对话",
      }),
    ).not.toBeInTheDocument();
    await user.click(workingMember);
    expect(await screen.findByText("历史消息：member-chat")).toBeVisible();
    await user.click(await screen.findByRole("button", { name: "停止执行" }));
    await waitFor(() =>
      expect(workspaceWorkflow.cancel).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { chatId: "member-chat" },
          query: { executionId: "member-execution" },
        }),
        expect.anything(),
      ),
    );
    expect(stopTeam).toHaveBeenCalledOnce();
    const memberInput = screen.getByRole("textbox", { name: "输入消息" });
    expect(memberInput).not.toBe(input);
    expect(memberInput).toHaveTextContent("");
    await user.click(
      screen.getByRole("button", { name: "测试打开空闲成员会话" }),
    );
    await waitFor(() =>
      expect(screen.queryByText("完整成员结果")).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "今天想一起完成什么？" }),
    ).toBeNull();
    expect(screen.queryByText("完整成员结果")).not.toBeInTheDocument();
    await user.click(screen.getByRole("link", { name: "测试查看团队结果" }));
    expect(await screen.findByText("负责人最终汇总")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "打开执行成员的会话" }),
    );
    expect(await screen.findByText("收到委派，来自")).toBeVisible();
    expect(
      screen
        .getByText("收到委派，来自")
        .compareDocumentPosition(screen.getByText("请联网收集今日新闻")) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.getByText("历史消息：member-chat")).toBeVisible();
    await user.click(
      screen.getByRole("button", { name: "打开团队负责人的会话" }),
    );
    expect(await screen.findByText("负责人最终汇总")).toBeVisible();
  });

  it.each([
    { scene: "成员", savedModel: "gpt-5", selected: false, transfer: false },
    { scene: "成员", savedModel: "", selected: false, transfer: false },
    { scene: "成员", savedModel: "gpt-5", selected: true, transfer: false },
    { scene: "主聊", savedModel: "gpt-5", selected: true, transfer: false },
    {
      scene: "主聊",
      savedModel: "gpt-5",
      selected: true,
      transfer: false,
      rejectSend: "恢复负责人草稿",
    },
    {
      scene: "主聊",
      savedModel: "gpt-5",
      selected: false,
      transfer: false,
      rejectSend: "恢复负责人普通草稿",
    },
    {
      scene: "成员",
      savedModel: "gpt-5",
      selected: true,
      transfer: false,
      rejectSend: "恢复切回的成员草稿",
    },
    {
      scene: "成员",
      savedModel: "gpt-5",
      selected: true,
      transfer: false,
      rejectSend: "保留成员新草稿",
    },
    {
      scene: "成员",
      savedModel: "gpt-5",
      selected: true,
      transfer: false,
      rejectSend: "响应丢失不回填",
    },
    {
      scene: "成员",
      savedModel: "gpt-5",
      selected: true,
      transfer: false,
      rejectSend: "原请求仍在结算不回填",
    },
    {
      scene: "成员",
      savedModel: "gpt-5",
      selected: true,
      transfer: "附件移交",
    },
    {
      scene: "成员",
      savedModel: "gpt-5",
      selected: true,
      transfer: "已有文字",
    },
    {
      scene: "成员",
      savedModel: "gpt-5",
      selected: true,
      transfer: "已有附件",
    },
  ])(
    "团队$scene保留预期发送入口（模型 $savedModel，工作流 $selected，移交 $transfer，拒绝 $rejectSend）",
    async ({ scene, savedModel, selected, transfer, rejectSend }) => {
      const memberScene = scene === "成员";
      const occupied = transfer === "已有文字" || transfer === "已有附件";
      if (selected)
        workspaceWorkflow.definitions = [
          { id: "review", title: "代码评审", currentRevisionId: "revision-1" },
        ];
      chatLastPermissionLevel.current = "full-access";
      let rejectSubmission!: (reason: Error) => void;
      const delayedRejection = new Promise<AcceptedExecution>((_, reject) => {
        rejectSubmission = reject;
      });
      if (memberScene && rejectSend) {
        sendMessage.mockReturnValueOnce(delayedRejection);
      } else if (memberScene && !occupied) {
        sendMessage.mockResolvedValueOnce({
          chat: {
            id: "member-chat",
            wakerId: "waker-2",
            latestSequence: 4,
            activeExecutionId: "member-execution",
          },
          execution: {
            id: "member-execution",
            userMessageId: "message-2",
            status: "running",
          },
        });
      }
      wakerResources.current = [
        { id: "waker-1", name: "团队负责人" },
        { id: "waker-2", name: "执行成员" },
      ];
      const rejection =
        rejectSend === "恢复负责人草稿"
          ? new ApiError("运行时不支持该权限", "RuntimePolicyUnsupported", 500)
          : rejectSend === "恢复切回的成员草稿"
            ? new ApiError("运行时配置无效", "RuntimeConfigurationInvalid", 500)
            : selected
              ? new ApiError("工作流不可用", "WorkflowNotFound", 404)
              : new ApiError("团队对话不可用", "ChannelThreadNotFound", 404);
      let rejectedSubmissionId: string | undefined;
      const onSendMessage = vi.fn<TeamChatFixtureContext["onSendMessage"]>(
        async (request) => {
          if (
            rejectedSubmissionId &&
            request.submissionId === rejectedSubmissionId
          )
            throw rejection;
          return { execution: { id: "channel-execution", status: "running" } };
        },
      );
      if (!memberScene && rejectSend) {
        onSendMessage.mockImplementationOnce((request) => {
          rejectedSubmissionId = request.submissionId;
          return delayedRejection;
        });
      }
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <WorkspaceProvider>
            <ChatQueueProvider>
              <TooltipProvider delayDuration={0}>
                <MemoryRouter initialEntries={["/team"]}>
                  <Routes>
                    <Route element={<ChatLayout rightPanel="workspace" />}>
                      <Route
                        path="/team"
                        element={
                          <>
                            <TeamMemberTabControls
                              leadControl={Boolean(transfer || rejectSend)}
                              members={[
                                {
                                  chatId: "member-chat",
                                  name: "执行成员",
                                  wakerId: "waker-2",
                                },
                              ]}
                            />
                            <TeamChatPageContent
                              chatId="team-lead-chat"
                              teamContext={{
                                channelId: "team-1",
                                leadActiveExecutionId: memberScene
                                  ? undefined
                                  : "lead-active",
                                leadProcessing: false,
                                leadWakerId: "waker-1",
                                members: [
                                  {
                                    chatId: "team-lead-chat",
                                    id: "waker-1",
                                    isLead: true,
                                    model: "gpt-5",
                                    name: "团队负责人",
                                    permissionLevel: "auto",
                                    reasoning: "",
                                    runtimeId: "codex",
                                  },
                                  {
                                    chatId: "member-chat",
                                    id: "waker-2",
                                    isLead: false,
                                    accountId: "system",
                                    model: savedModel,
                                    name: "执行成员",
                                    permissionLevel: "auto",
                                    reasoning: "",
                                    runtimeId: "codex",
                                  },
                                ],
                                name: "研发团队",
                                timeline: [],
                                hasEarlierTimelineMessages: false,
                                isLoadingEarlierTimelineMessages: false,
                                onLoadEarlierTimelineMessages: vi.fn(),
                                onCreateThread: vi.fn(),
                                onSendMessage,
                                onStopWork: vi.fn(),
                                onThreadCreated: vi.fn(),
                                onUpdateMemberConfigs: vi.fn(),
                                renderTaskBoard: () => <div>任务板详情</div>,
                                threadId: "thread-1",
                                workState: "idle",
                                workProgress: {
                                  phase: "idle",
                                  review: 0,
                                  terminal: 0,
                                  total: 0,
                                },
                              }}
                            />
                          </>
                        }
                      />
                    </Route>
                  </Routes>
                </MemoryRouter>
              </TooltipProvider>
            </ChatQueueProvider>
          </WorkspaceProvider>
        </QueryClientProvider>,
      );

      const byInput = () => screen.getByRole("textbox", { name: "输入消息" });
      const openLead = () =>
        user.click(screen.getByRole("button", { name: "测试打开主聊" }));
      const openMember = () =>
        user.click(
          screen.getByRole("button", { name: "测试打开执行成员会话" }),
        );
      const addAttachment = async (filename: string) => {
        fireEvent.paste(byInput(), {
          clipboardData: {
            files: [new File(["评审文件"], filename, { type: "text/plain" })],
          },
        });
        expect(await screen.findByText(filename)).toBeVisible();
      };
      if (occupied) {
        await openMember();
        await screen.findByText("历史消息：member-chat");
        if (transfer === "已有文字") await user.type(byInput(), "成员独立草稿");
        else await addAttachment("member.txt");
        await openLead();
      }
      if (memberScene && !transfer) {
        fireEvent.click(
          await screen.findByRole("button", {
            name: "测试打开执行成员会话",
          }),
        );
        await screen.findByText("历史消息：member-chat");
        expect(
          screen.getByRole("button", { name: "执行权限：自动审批" }),
        ).toBeVisible();
        expect(chatMessageReads.current["member-chat"]).toBe(1);
      }
      const input = byInput();
      if (transfer) {
        await user.type(input, "@执行");
        await user.click(
          await screen.findByRole("option", { name: /执行成员/ }),
        );
      }
      if (selected) {
        expect(
          screen.queryByRole("button", { name: "使用工作流" }),
        ).not.toBeInTheDocument();
        await user.type(input, "#代码");
        await user.click(
          await screen.findByRole("option", { name: "代码评审" }),
        );
      }
      const message = memberScene ? "和成员直接聊聊" : "排队评审当前分支";
      await user.type(input, message);
      if (rejectSend) await addAttachment("rejected.txt");
      if (transfer) {
        await addAttachment("lead.txt");
        if (occupied) {
          expect(
            screen.getByText("成员对话有未发送的草稿。处理后再移交这份草稿。"),
          ).toBeVisible();
          expect(
            screen.queryByRole("button", { name: "带草稿打开成员对话" }),
          ).not.toBeInTheDocument();
          await openMember();
          if (transfer === "已有文字")
            expect(byInput()).toHaveTextContent("成员独立草稿");
          else expect(await screen.findByText("member.txt")).toBeVisible();
          expect(byInput()).not.toHaveTextContent(message);
          expect(screen.queryByText("lead.txt")).not.toBeInTheDocument();
          expect(sendMessage).not.toHaveBeenCalled();
          expect(onSendMessage).not.toHaveBeenCalled();
          await openLead();
          expect(byInput()).toHaveTextContent(message);
          expect(await screen.findByText("lead.txt")).toBeVisible();
          return;
        }
        await user.click(
          await screen.findByRole("button", { name: "带草稿打开成员对话" }),
        );
        await screen.findByText("历史消息：member-chat");
        await waitFor(() => expect(screen.getByText("lead.txt")).toBeVisible());
        expect(byInput()).not.toHaveTextContent("@执行成员");
        await openLead();
        expect(byInput()).not.toHaveTextContent(message);
        expect(screen.queryByText("lead.txt")).not.toBeInTheDocument();
        await openMember();
        expect(await screen.findByText("lead.txt")).toBeVisible();
      }
      const memberDetailReadsBeforeSend =
        chatDetailReads.current["member-chat"];
      await user.click(
        screen.getByRole("button", {
          name: memberScene ? "发送消息" : "加入发送队列",
        }),
      );

      if (rejectSend) {
        const send = memberScene ? sendMessage : onSendMessage;
        await waitFor(() => expect(send).toHaveBeenCalledOnce());
        await waitFor(() => expect(byInput()).not.toHaveTextContent(message));
        await (memberScene ? openLead() : openMember());
        const otherDraft = "另一个页签的草稿";
        await user.type(byInput(), otherDraft);
        if (memberScene) {
          await openMember();
          if (rejectSend === "保留成员新草稿")
            await user.type(byInput(), "成员的新草稿");
        }
        await act(async () =>
          rejectSubmission(
            rejectSend === "响应丢失不回填"
              ? new ApiError("连接中断", "NETWORK")
              : rejectSend === "原请求仍在结算不回填"
                ? new ApiError(
                    "创建请求仍在进行",
                    "CreateRequestInProgress",
                    409,
                  )
                : rejection,
          ),
        );
        if (!memberScene) {
          expect(byInput()).toHaveTextContent(otherDraft);
          await openLead();
        }
        if (
          rejectSend === "恢复负责人草稿" ||
          rejectSend === "恢复负责人普通草稿" ||
          rejectSend === "恢复切回的成员草稿"
        ) {
          expect(byInput()).toHaveTextContent(message);
          if (selected) expect(byInput()).toHaveTextContent("代码评审");
          expect(await screen.findByText("rejected.txt")).toBeVisible();
          if (!memberScene) {
            await user.click(
              screen.getByRole("button", { name: "加入发送队列" }),
            );
            await waitFor(() => expect(onSendMessage).toHaveBeenCalledTimes(2));
            const first = onSendMessage.mock.calls[0]?.[0];
            const retried = onSendMessage.mock.calls[1]?.[0];
            expect(first?.submissionId).toEqual(expect.any(String));
            expect(retried?.submissionId).toEqual(expect.any(String));
            expect(retried?.submissionId).not.toBe(first?.submissionId);
            expect(retried).toEqual({
              ...first,
              submissionId: retried?.submissionId,
            });
            await waitFor(() =>
              expect(byInput()).not.toHaveTextContent(message),
            );
          }
        } else {
          expect(byInput()).toHaveTextContent(
            rejectSend === "保留成员新草稿" ? "成员的新草稿" : /^$/,
          );
          expect(byInput()).not.toHaveTextContent(message);
          expect(byInput()).not.toHaveTextContent("代码评审");
          expect(screen.queryByText("rejected.txt")).not.toBeInTheDocument();
          expect(send).toHaveBeenCalledOnce();
        }
        return;
      }

      if (!memberScene) {
        await waitFor(() => expect(onSendMessage).toHaveBeenCalledOnce());
        expect(onSendMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            text: message,
            workflowId: "review",
          }),
        );
        expect(sendMessage).not.toHaveBeenCalled();
        return;
      }
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      await act(async () => {
        await new Promise((resolve) => window.setTimeout(resolve, 100));
      });
      expect(screen.getByText("和成员直接聊聊")).toBeVisible();
      expect(chatMessageReads.current["member-chat"]).toBe(1);
      expect(sendMessage.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          path: { chatId: "member-chat" },
          body: expect.objectContaining({
            text: message,
            model: savedModel,
            reasoning: "",
            accountId: "system",
            ...(selected ? { workflowId: "review" } : {}),
            ...(transfer
              ? {
                  attachments: [{ sourcePath: "/tmp/uploads/staged-lead.txt" }],
                }
              : {}),
          }),
        }),
      );
      expect(onSendMessage).not.toHaveBeenCalled();
      expect(chatDetailReads.current["member-chat"]).toBe(
        transfer ? memberDetailReadsBeforeSend : 1,
      );
    },
  );

  it.each(["managed", "folder"] as const)(
    "新团队对话在 %s 工作范围内首次发送冻结成员配置",
    async (workspaceType) => {
      window.localStorage.setItem(
        draftWorkspaceStorageKey,
        JSON.stringify({
          "team:team-1":
            workspaceType === "managed"
              ? { type: "managed" }
              : { type: "folder", path: "/tmp/team-remembered" },
          "waker-1": { type: "folder", path: "/tmp/partner-only" },
        }),
      );
      wakerResources.current = [
        { id: "waker-1", name: "团队负责人" },
        { id: "waker-2", name: "执行成员" },
      ];
      projectResources.current = [
        {
          id: "project-1",
          name: "测试项目",
          available: true,
          sources: [{ path: "/tmp/project", available: true }],
        },
      ];
      recentProjectID.current = "project-1";
      runtimeOptions.current = [
        {
          id: "codex",
          name: "Codex",
          enabled: true,
          installed: true,
          state: "ready",
          defaultModel: "gpt-5",
          defaultReasoning: "medium",
          models: [
            {
              id: "gpt-5",
              name: "GPT-5",
              permissionLevels: ["default", "auto", "full-access"],
              reasoningOptions: [{ id: "medium", name: "Medium" }],
            },
          ],
        },
        {
          id: "claude",
          name: "Claude",
          enabled: true,
          installed: true,
          state: "ready",
          defaultModel: "sonnet",
          defaultReasoning: "high",
          models: [
            {
              id: "sonnet",
              name: "Sonnet",
              permissionLevels: ["default", "auto", "full-access"],
              reasoningOptions: [{ id: "high", name: "High" }],
            },
            {
              id: "native-sonnet",
              name: "Native Sonnet",
              permissionLevels: ["default", "auto", "full-access"],
              reasoningOptions: [
                { id: "low", name: "Low" },
                { id: "high", name: "High" },
              ],
            },
          ],
        },
      ];
      let resolveCreateThread:
        | ((
            value: Awaited<ReturnType<TeamChatContext["onCreateThread"]>>,
          ) => void)
        | undefined;
      const onCreateThread = vi.fn<TeamChatContext["onCreateThread"]>(
        () =>
          new Promise((resolve) => {
            resolveCreateThread = resolve;
          }),
      );
      const createdThread = {
        leadExecution: {
          id: "lead-execution",
          status: "running",
          userMessageId: "user-message",
        },
        members: [
          {
            chatId: "lead-chat",
            isLead: true,
            model: "gpt-5",
            permissionLevel: "auto",
            reasoning: "medium",
            runtimeId: "codex",
            wakerId: "waker-1",
          },
        ],
        thread: {
          id: "thread-1",
          leadChatId: "lead-chat",
          leadWakerId: "waker-1",
          title: "新的团队对话",
        },
      } satisfies Awaited<ReturnType<TeamChatContext["onCreateThread"]>>;
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <WorkspaceProvider>
            <ChatQueueProvider>
              <TooltipProvider delayDuration={0}>
                <MemoryRouter initialEntries={["/team?draftId=draft-1"]}>
                  <Routes>
                    <Route element={<ChatLayout rightPanel="workspace" />}>
                      <Route
                        path="/team"
                        element={
                          <>
                            <TeamMemberTabControls
                              scopeKey="team:team-1:draft:draft-1"
                              members={[
                                {
                                  name: "执行成员",
                                  wakerId: "waker-2",
                                },
                              ]}
                            />
                            <TeamChatPageContent
                              teamContext={{
                                channelId: "team-1",
                                leadProcessing: false,
                                leadWakerId: "waker-1",
                                members: [
                                  {
                                    id: "waker-1",
                                    isLead: true,
                                    model: "gpt-5",
                                    name: "团队负责人",
                                    permissionLevel: "auto",
                                    reasoning: "medium",
                                    runtimeId: "codex",
                                  },
                                  {
                                    id: "waker-2",
                                    isLead: false,
                                    model: "gpt-5",
                                    name: "执行成员",
                                    permissionLevel: "auto",
                                    reasoning: "medium",
                                    runtimeId: "codex",
                                  },
                                ],
                                name: "研发团队",
                                timeline: [],
                                threadDetailLoading: true,
                                hasEarlierTimelineMessages: false,
                                isLoadingEarlierTimelineMessages: false,
                                onLoadEarlierTimelineMessages: vi.fn(),
                                onCreateThread,
                                onSendMessage: vi.fn(),
                                onStopWork: vi.fn(),
                                onThreadCreated: vi.fn(),
                                onUpdateMemberConfigs: vi.fn(),
                                renderTaskBoard: () => <div>任务板详情</div>,
                                workState: "idle",
                                workProgress: {
                                  phase: "idle",
                                  review: 0,
                                  terminal: 0,
                                  total: 0,
                                },
                              }}
                            />
                          </>
                        }
                      />
                    </Route>
                  </Routes>
                </MemoryRouter>
              </TooltipProvider>
            </ChatQueueProvider>
          </WorkspaceProvider>
        </QueryClientProvider>,
      );

      await user.click(
        await screen.findByRole("button", {
          name: "测试打开执行成员会话",
        }),
      );
      const runtimeButton = await screen.findByTestId("composer-model-control");
      await user.click(runtimeButton);
      await user.click(screen.getByRole("button", { name: "Claude" }));
      await user.click(
        await screen.findByRole("radio", { name: "Native Sonnet" }),
      );
      expect(screen.getByRole("combobox", { name: "选择强度" })).toBeVisible();
      await user.click(screen.getByRole("combobox", { name: "选择强度" }));
      await user.click(screen.getByRole("option", { name: "低" }));
      await user.keyboard("{Escape}");
      await user.click(
        screen.getByRole("button", { name: "执行权限：自动审批" }),
      );
      await user.click(screen.getByRole("option", { name: /完全访问/ }));
      await user.click(screen.getByRole("tab", { name: "团队负责人" }));
      await user.type(
        screen.getByRole("textbox", { name: "输入消息" }),
        "开始工作",
      );
      await user.click(screen.getByRole("button", { name: "发送消息" }));

      await waitFor(() => expect(onCreateThread).toHaveBeenCalledTimes(1));
      expect(screen.getByText("开始工作")).toBeVisible();
      expect(
        document.querySelector(
          '[data-chat-scroll-viewport] [data-role="assistant"] [role="status"]',
        ),
      ).toHaveTextContent(/正在建立会话|正在等待回复/);
      expect(
        document.querySelector('[data-chat-primary-action="stop"]'),
      ).toBeVisible();
      expect(screen.getByRole("tab", { name: "团队负责人" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      expect(
        screen.queryByText("把目标交给团队负责人"),
      ).not.toBeInTheDocument();
      expect(
        document.querySelector('[role="status"][aria-busy="true"]'),
      ).not.toBeInTheDocument();
      expect(onCreateThread.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          workingDirectory:
            workspaceType === "managed" ? "" : "/tmp/team-remembered",
          projectId: undefined,
          memberConfigs: expect.arrayContaining([
            expect.objectContaining({
              model: "native-sonnet",
              permissionLevel: "full-access",
              reasoning: "low",
              runtimeId: "claude",
              wakerId: "waker-2",
            }),
          ]),
        }),
      );
      await act(async () => resolveCreateThread?.(createdThread));
    },
  );

  it.each([
    {
      label: "记住的本地目录",
      selection: { type: "folder", path: "/tmp/remembered" },
      expected: { workingDirectory: "/tmp/remembered", projectId: "" },
    },
    {
      label: "记住的项目",
      selection: { type: "project", projectId: "remembered-project" },
      expected: { workingDirectory: "", projectId: "remembered-project" },
    },
    {
      label: "从本地目录切回默认",
      selection: { type: "folder", path: "/tmp/remembered" },
      resetToDefault: true,
      expected: { workingDirectory: "", projectId: "" },
    },
    {
      label: "从项目切回默认",
      selection: { type: "project", projectId: "remembered-project" },
      resetToDefault: true,
      expected: { workingDirectory: "", projectId: "" },
    },
  ])(
    "新对话首次发送使用所选工作范围（$label）",
    async ({ selection, resetToDefault, expected }) => {
      projectResources.current = [
        {
          id: "remembered-project",
          name: "记住的项目",
          available: true,
          sources: [{ path: "/tmp/project", available: true }],
        },
      ];
      recentProjectID.current = "remembered-project";
      window.localStorage.setItem(
        draftWorkspaceStorageKey,
        JSON.stringify({ "waker-1": selection }),
      );
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter
                initialEntries={["/chat?draftId=remembered&wakerId=waker-1"]}
              >
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chat" element={<ChatPage />} />
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );
      await screen.findByRole("textbox", { name: "输入消息" });
      if (resetToDefault) {
        const workspace = screen.getByTestId("composer-workspace-control");
        await waitFor(() =>
          expect(workspace).toHaveTextContent(
            selection.type === "folder" ? "remembered" : "记住的项目",
          ),
        );
        await user.click(workspace);
        await user.click(screen.getByRole("option", { name: "默认" }));
        expect(workspace).toHaveTextContent("默认");
      }
      await user.type(
        screen.getByRole("textbox", { name: "输入消息" }),
        "继续工作",
      );
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled(),
      );
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(createChat).toHaveBeenCalledTimes(1));
      expect(createChat.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({ body: expect.objectContaining(expected) }),
      );
    },
  );

  it.each([undefined, 2, 10])(
    "已有对话发送接纳复用权威快照，不立即重读详情与历史（已有终态序号：%s）",
    async (terminalSequence) => {
      sendMessage.mockResolvedValueOnce({
        chat: {
          id: "chat-1",
          wakerId: "waker-1",
          latestSequence: 2,
          activeExecutionId: "execution-2",
        },
        execution: {
          id: "execution-2",
          userMessageId: "message-2",
          status: "running",
        },
      });
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider>
              <MemoryRouter initialEntries={["/chats/chat-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );

      await screen.findByText("直接进入也应显示的历史消息");
      expect(chatMessageReads.current["chat-1"]).toBe(1);
      await user.type(
        screen.getByRole("textbox", { name: "输入消息" }),
        "继续工作",
      );
      if (terminalSequence) {
        queryClient.setQueryData(["chat", "chat-1"], {
          chat: {
            id: "chat-1",
            wakerId: "waker-1",
            latestSequence: terminalSequence,
            activeExecutionId: "",
            lastEndedExecutionId: "execution-2",
            lastEndedExecutionStatus: "completed",
          },
        });
      }
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByText("继续工作")).toBeVisible());
      expect(chatMessageReads.current["chat-1"]).toBe(1);
      expect(chatDetailReads.current["chat-1"]).toBe(1);
      expect(recentProjectReads).not.toHaveBeenCalled();
      expect(queryClient.getQueryData(["chat", "chat-1"])).toMatchObject({
        chat: {
          latestSequence: terminalSequence ?? 2,
          activeExecutionId: terminalSequence ? "" : "execution-2",
        },
      });
    },
  );

  it("打开运行中的聊天只读取原消息窗口并精确停止该回合", async () => {
    chatActiveExecutionID.current = "execution-2";
    historyMessages.current = [
      {
        id: "execution-2",
        executionId: "execution-2",
        role: "assistant",
        status: "running",
        displayParts: [{ type: "text", text: "正在回答" }],
      },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/chats/chat-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryData(["chats", "messages", "chat-1"]),
      ).toBeDefined(),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "停止执行" }),
    );
    await waitFor(() =>
      expect(workspaceWorkflow.cancel).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { chatId: "chat-1" },
          query: { executionId: "execution-2" },
        }),
        expect.anything(),
      ),
    );
    view.unmount();
    queryClient.clear();
  });

  it("连续持久事件直接更新历史缓存，发送到终态不新增分叉或插件读取", async () => {
    sendMessage.mockResolvedValueOnce({
      chat: {
        id: "chat-1",
        wakerId: "waker-1",
        latestSequence: 4,
        activeExecutionId: "execution-2",
      },
      execution: {
        id: "execution-2",
        userMessageId: "message-2",
        status: "running",
      },
    });
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/chats/chat-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    await screen.findByText("直接进入也应显示的历史消息");
    await waitFor(() => expect(wakerPluginReads).toHaveBeenCalledTimes(1));
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      "继续工作",
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    for (const field of [
      "startNewSession",
      "historyTurns",
      "historyMode",
      "summaryModel",
      "summaryReasoning",
    ]) {
      expect(sendMessage.mock.calls[0]?.[0]?.body).not.toHaveProperty(field);
    }
    await waitFor(() =>
      expect(
        [...eventObservers.keys()].some((observer) => observer.after === 1),
      ).toBe(true),
    );
    const emit = (
      sequence: number,
      type: string,
      message?: Record<string, unknown>,
      transient = false,
    ) => {
      for (const [observer, subscription] of [...eventObservers]) {
        if (
          subscription.topic !== "chat" ||
          subscription.resource.id !== "chat-1"
        )
          continue;
        observer.onEvent({
          protocolVersion: 1,
          epoch: "epoch",
          connectionId: "connection",
          deliverySequence: sequence,
          topic: "chat",
          type: "chat.event",
          resource: { kind: "chat", id: "chat-1" },
          eventId: `event-${sequence}`,
          transient,
          payload: { sequence, type, message, transient },
        });
      }
    };
    const assistant = {
      id: "execution-2",
      executionId: "execution-2",
      role: "assistant",
      status: "running",
      content: "执行中的回答",
      displayParts: [{ type: "text", text: "执行中的回答" }],
    };
    act(() => {
      emit(2, "message.user_created", {
        id: "message-2",
        role: "user",
        executionId: "execution-2",
        content: "继续工作",
        status: "completed",
        sequence: 2,
        revision: 2,
      });
      emit(3, "execution.created", assistant);
      emit(4, "execution.started", assistant);
      emit(5, "assistant.message", assistant);
      emit(0, "runtime.event", assistant, true);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
    });
    expect(chatDetailReads.current["chat-1"]).toBe(1);
    expect(chatMessageReads.current["chat-1"]).toBe(1);
    expect(wakerPluginReads).toHaveBeenCalledTimes(1);
    chatLatestSequence.current = 6;
    historyMessages.current = [
      {
        id: "message-1",
        role: "user",
        content: "直接进入也应显示的历史消息",
        status: "completed",
        sequence: 1,
      },
      {
        id: "message-2",
        role: "user",
        content: "继续工作",
        status: "completed",
        sequence: 2,
      },
      {
        ...assistant,
        content: "最终持久回答",
        displayParts: [{ type: "text", text: "最终持久回答" }],
        status: "completed",
        revision: 6,
      },
    ];
    act(() =>
      emit(6, "execution.completed", {
        ...assistant,
        content: "最终持久回答",
        displayParts: [{ type: "text", text: "最终持久回答" }],
        status: "completed",
        revision: 6,
      }),
    );
    await waitFor(() => expect(chatDetailReads.current["chat-1"]).toBe(2));
    expect(wakerPluginReads).toHaveBeenCalledTimes(1);
    expect(chatMessageReads.current["chat-1"]).toBe(1);
    expect(chatDetailReads.current["chat-1"]).toBe(2);
    await waitFor(() =>
      expect(
        queryClient.getQueryData(["chats", "messages", "chat-1"]),
      ).toMatchObject({
        pages: [
          {
            latestSequence: 6,
            resources: expect.arrayContaining([
              expect.objectContaining({
                id: "execution-2",
                status: "completed",
                revision: 6,
              }),
            ]),
          },
        ],
      }),
    );
    expect(queryClient.getQueryData(["chat", "chat-1"])).toMatchObject({
      chat: { latestSequence: 6, activeExecutionId: "" },
    });
    view.unmount();
    queryClient.clear();
  });

  it.each(["/chat?draftId=draft-1&wakerId=waker-1", "/chat?wakerId=waker-1"])(
    "首条消息创建对话后保持消息区稳定且不闪回加载状态（入口：%s）",
    async (entry) => {
      const commits: Array<{
        message: boolean;
        establishing: boolean;
        loading: boolean;
        waitStatus: Element | null;
      }> = [];
      const root: { current?: HTMLElement } = {};
      chatActiveExecutionID.current = "execution-2";
      chatLatestSequence.current = 3;
      historyMessages.current = [
        {
          id: "message-2",
          role: "user",
          content: "修复首条消息闪屏",
          status: "completed",
          sequence: 2,
        },
        {
          id: "execution-2",
          executionId: "execution-2",
          role: "assistant",
          status: "running",
          revision: 3,
        },
      ];
      projectResources.current = [
        {
          id: "project-1",
          name: "测试项目",
          available: true,
          sources: [
            {
              path: "/tmp/project",
              available: true,
            },
          ],
        },
      ];
      recentProjectID.current = "project-1";
      createChatDelay.current = 100;
      chatMessageDelay.current = 250;
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const { container } = render(
        <Profiler
          id="first-chat-handoff"
          onRender={() => {
            if (!root.current) return;
            commits.push({
              message:
                root.current
                  .querySelector("[data-chat-scroll-viewport]")
                  ?.textContent?.includes("修复首条消息闪屏") ?? false,
              establishing:
                root.current
                  .querySelector("[data-chat-scroll-viewport]")
                  ?.textContent?.includes("正在建立会话") ?? false,
              loading: Boolean(
                root.current.querySelector('[role="status"][aria-busy="true"]'),
              ),
              waitStatus: root.current.querySelector(
                '[data-chat-scroll-viewport] [data-role="assistant"] [role="status"]',
              ),
            });
          }}
        >
          <QueryClientProvider client={queryClient}>
            <ChatQueueProvider>
              <TooltipProvider delayDuration={0}>
                <MemoryRouter initialEntries={[entry]}>
                  <Routes>
                    <Route element={<ChatLayout />}>
                      <Route element={<ChatEntryPage />}>
                        <Route path="/chat" element={<></>} />
                        <Route path="/chats/:chatId" element={<></>} />
                      </Route>
                    </Route>
                  </Routes>
                </MemoryRouter>
              </TooltipProvider>
            </ChatQueueProvider>
          </QueryClientProvider>
        </Profiler>,
      );
      root.current = container;

      expect(
        await screen.findByRole("textbox", { name: "输入消息" }),
      ).toBeVisible();
      const input = screen.getByRole("textbox", { name: "输入消息" });
      const initialPermission = await screen.findByTestId(
        "composer-permission-control",
      );
      expect(container.querySelector(".ui-ccc__tools")).toContainElement(
        initialPermission,
      );
      const tray = container.querySelector(".ui-ccc__foot");
      const field = input.closest(".ui-ccc__field");
      const workspace = screen.getByTestId("composer-workspace-control");
      expect(tray).toContainElement(workspace);
      expect(tray).toContainElement(
        screen.getByRole("button", { name: "连接应用" }),
      );
      const contextTray = tray?.closest("[data-chat-composer-tray]");
      expect(contextTray).toHaveClass("mx-3");
      expect(contextTray?.nextElementSibling).toBe(
        input.closest("[data-chat-composer-surface]"),
      );
      expect(field).toHaveAttribute("data-ordinary-input");
      expect(field).not.toHaveAttribute("data-composer-compact");
      expect(initialPermission).toHaveTextContent(/\S/);
      expect(
        screen.getByTestId("composer-model-control").querySelector("span"),
      ).toHaveTextContent(/\S/);
      await user.type(input, "修复首条消息闪屏");
      const states = observeRenderedState(container, () => ({
        composerPreserved:
          container.querySelector('[role="textbox"][aria-label="输入消息"]') ===
          input,
        message:
          container
            .querySelector("[data-chat-scroll-viewport]")
            ?.textContent?.includes("修复首条消息闪屏") ?? false,
        loading: Boolean(
          container.querySelector('[role="status"][aria-busy="true"]'),
        ),
        primaryAction:
          container
            .querySelector("[data-chat-primary-action]")
            ?.getAttribute("data-chat-primary-action") ?? null,
        working: Boolean(
          container.querySelector(
            '[data-chat-scroll-viewport] [data-role="assistant"] [role="status"]',
          ),
        ),
      }));
      await user.click(screen.getByRole("button", { name: "发送消息" }));

      await waitFor(() =>
        expect(screen.getByText("修复首条消息闪屏")).toBeVisible(),
      );
      expect(
        screen
          .getByText("修复首条消息闪屏")
          .closest("[data-ordinary-conversation] .ui-th-user__bubble"),
      ).toBeTruthy();
      expect(container.querySelector(".ui-ccc")).toBeTruthy();
      expect(
        container.querySelector(
          '[data-chat-scroll-viewport] [data-role="assistant"] [role="status"]',
        ),
      ).toHaveTextContent(/正在建立会话|正在等待回复/);
      expect(
        screen.queryByRole("heading", { name: "今天想一起完成什么？" }),
      ).not.toBeInTheDocument();
      await waitFor(() =>
        expect(queryClient.getQueryData(["chat", "chat-1"])).toBeTruthy(),
      );
      await waitFor(() =>
        expect(
          screen.queryByText("正在建立会话", {
            selector: '*:not([aria-hidden="true"])',
          }),
        ).not.toBeInTheDocument(),
      );
      const acceptedPermission = screen.getByTestId(
        "composer-permission-control",
      );
      const acceptedModel = screen.getByTestId("composer-model-control");
      expect(
        container.querySelector("[data-chat-composer-context-strip]"),
      ).toBeNull();
      expect(container.querySelector(".ui-ccc__foot")).toBe(tray);
      expect(tray).toContainElement(
        screen.getByTestId("composer-workspace-control"),
      );
      expect(tray).toContainElement(
        screen.getByRole("button", { name: "连接应用" }),
      );
      expect(input.closest(".ui-ccc__field")).toBe(field);
      expect(field).not.toHaveAttribute("data-composer-compact");
      expect(input.closest(".ui-ccc")).not.toHaveAttribute("data-tray", "off");
      expect(input.closest("[data-ordinary-column]")).toHaveClass(
        "max-w-chat-thread",
      );
      expect(acceptedPermission).toBe(initialPermission);
      expect(
        acceptedPermission.querySelector(".ui-ccc__approval-icon svg"),
      ).toBeTruthy();
      expect(
        acceptedModel.querySelector(".ui-ccc__model-name"),
      ).toHaveTextContent(/\S/);
      expect(acceptedModel.closest(".ui-ccc__tools")).toContainElement(
        acceptedPermission,
      );
      expect(createChat.mock.calls[0]?.[0]).toEqual(
        expect.objectContaining({
          body: expect.objectContaining({
            clientRequestId: expect.any(String),
            text: "修复首条消息闪屏",
          }),
        }),
      );
      expect(screen.getByText("修复首条消息闪屏")).toBeVisible();
      await waitFor(() =>
        expect(
          container.querySelector(
            '[data-chat-scroll-viewport] [data-role="assistant"] [role="status"]',
          ),
        ).toHaveTextContent("正在等待回复"),
      );
      expect(
        container.querySelector('[role="status"][aria-busy="true"]'),
      ).not.toBeInTheDocument();
      await waitFor(() =>
        expect(
          queryClient.getQueryData(["chats", "messages", "chat-1"]),
        ).toBeTruthy(),
      );
      states.disconnect();
      const firstMessage = states.samples.findIndex((state) => state.message);
      expect(firstMessage).toBeGreaterThanOrEqual(0);
      expect(
        states.samples
          .slice(firstMessage)
          .filter((state) => !state.message || state.loading),
      ).toEqual([]);
      const firstVisibleCommit = commits.findIndex((state) => state.message);
      expect(firstVisibleCommit).toBeGreaterThanOrEqual(0);
      expect(commits[firstVisibleCommit]?.establishing).toBe(true);
      expect(
        commits
          .slice(firstVisibleCommit)
          .filter((state) => !state.message || state.loading),
      ).toEqual([]);
      const waitStatus = commits[firstVisibleCommit]?.waitStatus;
      expect(waitStatus).toBeTruthy();
      expect(
        commits
          .slice(firstVisibleCommit)
          .every((state) => state.waitStatus === waitStatus),
      ).toBe(true);
      const firstStop = states.samples.findIndex(
        (state) => state.primaryAction === "stop",
      );
      expect(firstStop).toBeGreaterThanOrEqual(0);
      expect(
        states.samples.slice(firstStop).filter((state) => !state.working),
      ).toEqual([]);
      expect({
        composerReplaced: states.samples.some(
          (state) => !state.composerPreserved,
        ),
        sendReappeared: states.samples
          .slice(firstStop)
          .some((state) => state.primaryAction === "send"),
      }).toEqual({ composerReplaced: false, sendReappeared: false });
    },
  );

  it("首发历史快照已终态时对账较旧接纳详情且不重读消息", async () => {
    let releaseDetail = () => {};
    chatDetailGate.current = new Promise<void>((resolve) => {
      releaseDetail = resolve;
    });
    createChat.mockResolvedValueOnce({
      chat: {
        id: "chat-1",
        wakerId: "waker-1",
        title: "接纳时旧标题",
        latestSequence: 4,
        activeExecutionId: "execution-2",
      },
      execution: {
        id: "execution-2",
        userMessageId: "message-2",
        status: "running",
      },
    });
    chatLatestSequence.current = 8;
    historyMessages.current = [
      { id: "message-2", role: "user", content: "首发很快完成", sequence: 2 },
      {
        id: "execution-2",
        executionId: "execution-2",
        role: "assistant",
        status: "completed",
        revision: 8,
        displayParts: [{ type: "text", text: "首发结果已完成" }],
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter
              initialEntries={["/chat?draftId=fast-first&wakerId=waker-1"]}
            >
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route element={<ChatEntryPage />}>
                    <Route path="/chat" element={<></>} />
                    <Route path="/chats/:chatId" element={<></>} />
                  </Route>
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    try {
      await screen.findByRole("textbox", { name: "输入消息" });
      await user.type(
        screen.getByRole("textbox", { name: "输入消息" }),
        "首发很快完成",
      );
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await screen.findByText("首发结果已完成");
      expect(
        screen.queryByRole("button", { name: "停止执行" }),
      ).not.toBeInTheDocument();
      await waitFor(() =>
        expect(queryClient.getQueryState(["chat", "chat-1"])?.fetchStatus).toBe(
          "fetching",
        ),
      );
      expect(queryClient.getQueryData(["chat", "chat-1"])).toMatchObject({
        chat: { activeExecutionId: "execution-2" },
      });
    } finally {
      releaseDetail();
    }
    await waitFor(() =>
      expect(queryClient.getQueryData(["chat", "chat-1"])).toMatchObject({
        chat: {
          latestSequence: 8,
          activeExecutionId: "",
          title: "直接进入的对话",
        },
      }),
    );
    expect(chatMessageReads.current["chat-1"]).toBe(1);
    expect(chatDetailReads.current["chat-1"]).toBe(1);
  });

  it("从资源页返回已打开聊天时保留五十条历史和链接呈现", async () => {
    const chatPath = "/chats/chat-1?wakerId=waker-1";
    historyMessages.current = Array.from({ length: 50 }, (_, index) => {
      const text = `缓存历史 ${index}\n\n[历史文件 ${index}](./retained-chat-history-${index}.md)`;
      const role = index % 2 === 0 ? "user" : "assistant";
      return {
        id: `history-${index}`,
        role,
        status: "completed",
        content: text,
        displayParts:
          role === "assistant"
            ? [{ id: `history-text-${index}`, type: "text", text }]
            : undefined,
        createdSequence: index + 1,
      };
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    const dispatch = vi.fn();
    const syncWorkspace = vi.fn();
    function ChatOutlet() {
      const [chatRightPanel, setChatRightPanel] =
        useState<ComponentProps<typeof ChatLayout>["rightPanel"]>();
      return <Outlet context={{ chatRightPanel, setChatRightPanel }} />;
    }
    function Workspace() {
      const navigate = useNavigate();
      const openChat = useLocation().pathname === "/chats/chat-1";
      return (
        <>
          <button onClick={() => navigate("/resources")}>打开资源库</button>
          <button onClick={() => navigate(-1)}>返回聊天</button>
          <AppSceneWorkspaceContextProvider
            value={{
              dispatch,
              routeSceneId: "retained-chat",
              snapshot: {
                activeTabId: openChat ? "retained-chat" : "resources",
                tabs: [],
              },
              syncWorkspace,
            }}
          >
            <div hidden={!openChat} inert={!openChat}>
              <Routes location={chatPath}>
                <Route element={<ChatOutlet />}>
                  <Route path="/chats/:chatId" element={<ChatEntryPage />} />
                </Route>
              </Routes>
            </div>
          </AppSceneWorkspaceContextProvider>
        </>
      );
    }
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={[chatPath]}>
              <Workspace />
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const readLinks = () =>
      Array.from(
        document.querySelectorAll("[data-file-path*='retained-chat-history-']"),
      );
    await waitFor(() => expect(readLinks()).toHaveLength(50), {
      timeout: 5000,
    });
    const links = readLinks();
    expect(historyReferenceCommits).toHaveBeenCalled();
    const input = screen.getByRole("textbox", { name: "输入消息" });
    const container = input.closest("[data-chat-layout]");
    const history = container?.querySelector("[data-chat-scroll-viewport]");
    expect(history).toBeInTheDocument();
    fireEvent.click(screen.getByText("打开资源库"));
    expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
    let release!: () => void;
    chatMessageGate.current = new Promise<void>((resolve) => {
      release = resolve;
    });
    historyReferenceCommits.mockClear();
    try {
      fireEvent.click(screen.getByText("返回聊天"));
      expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(input);
      expect(container?.querySelector("[data-chat-scroll-viewport]")).toBe(
        history,
      );
      expect(readLinks()).toEqual(links);
      const phases = historyReferenceCommits.mock.calls.map(
        ([, phase]) => phase,
      );
      expect(phases).not.toContain("mount");
      expect(phases.length).toBeLessThanOrEqual(links.length);
    } finally {
      await act(async () => release());
    }
  });

  it("切换到已有缓存消息的对话时不闪回全屏加载", async () => {
    chatMessageDelay.current = 500;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(["chats", "messages", "chat-2"], {
      pages: [
        {
          resources: [
            {
              id: "message-2",
              role: "user",
              content: "缓存中的历史消息",
              status: "completed",
              sequence: 1,
            },
          ],
          hasMore: false,
          latestSequence: 1,
        },
      ],
      pageParams: [undefined],
    });
    queryClient.setQueryData(["chat", "chat-2"], {
      chat: {
        id: "chat-2",
        wakerId: "waker-1",
        title: "缓存对话",
        workspaceDirectory: "/tmp/bot",
        activeExecutionId: "",
        pendingApprovals: [],
      },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-2?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(await screen.findByText("缓存中的历史消息")).toBeVisible();
    expect(
      document.querySelector('[role="status"][aria-busy="true"]'),
    ).not.toBeInTheDocument();
  });

  it.each([false, true])(
    "切换普通 Chat 的提交帧不展示上一 Chat 的消息（目标已缓存：%s）",
    async (cached) => {
      chatMessageDelay.current = 5;
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, staleTime: Infinity } },
      });
      for (const id of ["chat-1", "chat-2"]) {
        if (id === "chat-2" && !cached) continue;
        queryClient.setQueryData(["chat", id], {
          chat: { id, wakerId: "waker-1", activeExecutionId: "" },
        });
        queryClient.setQueryData(["chats", "messages", id], {
          pages: [
            {
              resources: [
                {
                  id: `message:${id}`,
                  role: "user",
                  content:
                    id === "chat-1" ? "第一会话的私有消息" : "第二会话的消息",
                  status: "completed",
                  sequence: 1,
                },
              ],
              latestSequence: 1,
              hasMore: false,
            },
          ],
          pageParams: [undefined],
        });
      }
      const root: { current?: HTMLElement } = {};
      let switched = false;
      const commits: Array<{
        viewport: Element | null;
        text: string;
        loading: boolean;
        skeleton: boolean;
      }> = [];
      function Harness() {
        const [id, setID] = useState("chat-1");
        return (
          <div data-target-chat={id}>
            <button onClick={() => setID("chat-2")}>切换到第二会话</button>
            <ChatPageContent
              chatId={id}
              presentationScopeKey="chat-switch:test"
            />
          </div>
        );
      }
      const view = render(
        <Profiler
          id="switch-chat"
          onRender={() => {
            if (
              !root.current ||
              !switched ||
              !root.current.querySelector('[data-target-chat="chat-2"]')
            )
              return;
            const viewport = root.current.querySelector(
              "[data-chat-scroll-viewport]",
            );
            const loading = viewport?.querySelector(
              '[role="status"][aria-busy="true"]',
            );
            commits.push({
              viewport,
              text: viewport?.textContent ?? "",
              loading: Boolean(loading),
              skeleton: Boolean(
                loading?.querySelector('[data-slot="skeleton"]'),
              ),
            });
          }}
        >
          <QueryClientProvider client={queryClient}>
            <ChatQueueProvider>
              <TooltipProvider>
                <MemoryRouter>
                  <Harness />
                </MemoryRouter>
              </TooltipProvider>
            </ChatQueueProvider>
          </QueryClientProvider>
        </Profiler>,
      );
      root.current = view.container;
      await screen.findByText("第一会话的私有消息");
      const viewport = view.container.querySelector(
        "[data-chat-scroll-viewport]",
      );
      expect(viewport).toBeInTheDocument();
      switched = true;
      fireEvent.click(screen.getByRole("button", { name: "切换到第二会话" }));
      await screen.findByText(cached ? "第二会话的消息" : "历史消息：chat-2");
      expect(commits.length).toBeGreaterThan(0);
      expect(commits.some((state) => state.loading)).toBe(!cached);
      expect(commits.every((state) => state.viewport === viewport)).toBe(true);
      expect(commits.some((state) => state.skeleton)).toBe(false);
      expect(
        commits.filter((state) => state.text.includes("第一会话的私有消息")),
      ).toEqual([]);
    },
  );

  it("目标会话的提问可以在历史加载期间显示", async () => {
    let release!: () => void;
    chatMessageGate.current = new Promise<void>((resolve) => {
      release = resolve;
    });
    workspaceWorkflow.pendingElicitations = [
      {
        elicitationId: "question-before-history",
        message: "要读取哪个目录？",
        mode: "form",
        requestedSchema: {
          type: "object",
          properties: { directory: { type: "string", title: "目录" } },
        },
      },
    ];
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={["/chats/chat-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const question = await screen.findByText("要读取哪个目录？");
    expect(question).toBeVisible();
    expect(
      container.querySelector('[role="status"][aria-busy="true"]'),
    ).toBeVisible();
    await act(async () => release());
    await waitFor(() =>
      expect(
        container.querySelector('[role="status"][aria-busy="true"]'),
      ).not.toBeInTheDocument(),
    );
    expect(screen.getByText("要读取哪个目录？")).toBe(question);
  });

  it("路由过渡期间不展示 deferred Chat 的旧消息", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(["chats", "messages", "chat-1"], {
      pages: [
        {
          resources: [
            {
              id: "message-1",
              role: "user",
              content: "旧会话消息",
              status: "completed",
              sequence: 1,
            },
          ],
          hasMore: false,
          latestSequence: 1,
        },
      ],
      pageParams: [undefined],
    });

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-2?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route
                    path="/chats/:chatId"
                    element={
                      <ChatPageContent
                        chatId="chat-1"
                        presentationScopeKey="chat:chat-1"
                        routeTransitioning
                      />
                    }
                  />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByText("旧会话消息")).not.toBeInTheDocument();
    expect(
      container.querySelector('[role="status"][aria-busy="true"]'),
    ).toBeVisible();
  });

  it("queries timeline items for the loaded message window and reveals older suggestions when paging", async () => {
    const user = userEvent.setup();
    historyMessages.current = [
      {
        id: "new-message",
        role: "user",
        status: "completed",
        content: "最新消息",
        createdAt: 200,
        createdSequence: 3,
      },
    ];
    olderHistoryMessages.current = [
      {
        id: "old-message",
        role: "user",
        status: "completed",
        content: "更早的消息",
        createdAt: 10,
        createdSequence: 1,
      },
    ];
    const suggestions = [
      {
        id: "old-suggestion",
        name: "较早的建议",
        lesson: "较早学到的方法",
        action: "create" as const,
        status: "pending" as const,
        occurredAt: 25,
      },
      {
        id: "new-receipt",
        name: "稍后发布的技能",
        lesson: "稍后发布的方法",
        action: "create" as const,
        status: "saved" as const,
        skillId: "published",
        occurredAt: 250,
      },
    ];
    skillSuggestions.list.mockImplementation(
      async ({ query }: { query?: { fromTime?: number } }) => ({
        data: {
          items: suggestions.filter(
            (item) => item.occurredAt >= (query?.fromTime ?? 0),
          ),
        },
      }),
    );
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("link", { name: "稍后发布的技能" }),
    ).toBeVisible();
    expect(screen.queryByText("较早的建议")).toBeNull();
    expect(skillSuggestions.list).toHaveBeenCalledWith(
      expect.objectContaining({ query: { fromSequence: 3, fromTime: 200 } }),
    );
    await user.click(screen.getByRole("button", { name: "加载更早消息" }));
    expect(await screen.findByText("较早的建议")).toBeVisible();
    expect(screen.getByRole("link", { name: "稍后发布的技能" })).toBeVisible();
    expect(skillSuggestions.list).toHaveBeenCalledTimes(2);
  });

  it("previews a skill suggestion separately and retries publication without blocking the draft", async () => {
    const user = userEvent.setup();
    historyMessages.current = [
      {
        id: "history-1",
        role: "user",
        status: "completed",
        content: "用于学习的消息",
        createdAt: 5,
        sequence: 1,
      },
      {
        id: "history-2",
        role: "user",
        status: "completed",
        content: "技能生成后发的消息",
        createdAt: 40,
        sequence: 2,
      },
    ];
    const suggestion = {
      id: "suggestion-1",
      name: "检查变更",
      lesson: "先检查影响范围，再提交。",
      action: "create" as const,
      status: "pending" as const,
      occurredAt: 10,
      sourceMessageIds: ["message:chat-1"],
    };
    skillSuggestions.items = [suggestion];
    skillSuggestions.resolve
      .mockImplementationOnce(async () => {
        const item = {
          ...suggestion,
          status: "failed" as const,
          error: "generationFailed",
        };
        skillSuggestions.items = [item];
        return { data: item };
      })
      .mockImplementationOnce(async () => {
        const item = {
          ...suggestion,
          status: "queued" as const,
        };
        skillSuggestions.items = [item];
        return { data: item };
      });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const save = await screen.findByRole("button", { name: "保存为技能" });
    expect(screen.getByText("先检查影响范围，再提交。")).toBeVisible();
    expect(screen.getByRole("link", { name: "来源消息 1" })).toHaveAttribute(
      "href",
      "/chats/chat-1?wakerId=waker-1&message=message%3Achat-1",
    );
    expect(skillSuggestions.resolve).not.toHaveBeenCalled();
    const input = screen.getByRole("textbox");
    await user.type(input, "继续聊天");
    expect(input).toHaveTextContent("继续聊天");

    await user.click(save);
    expect(await screen.findByText("暂时无法生成技能，请重试。")).toBeVisible();
    expect(screen.getByRole("button", { name: "忽略" })).toBeEnabled();
    const readsBeforeRetry = skillSuggestions.list.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "重试保存" }));
    expect(await screen.findByText("正在保存技能")).toBeVisible();
    expect(screen.queryByText("先检查影响范围，再提交。")).toBeNull();
    await waitFor(() =>
      expect(skillSuggestions.list.mock.calls.length).toBeGreaterThan(
        readsBeforeRetry,
      ),
    );

    skillSuggestions.items = [
      { ...suggestion, status: "saved", skillId: "skill-1", occurredAt: 20 },
      {
        ...suggestion,
        id: "suggestion-2",
        name: "发布清单",
        lesson: "先确认版本，再发布。",
        action: "update",
        status: "saved",
        skillId: "skill-2",
        occurredAt: 30,
      },
      {
        ...suggestion,
        id: "suggestion-3",
        name: "已跳过建议",
        status: "ignored",
      },
    ];
    skillSuggestions.changes = [
      {
        action: "create",
        name: "直接创建",
        occurredAt: 15,
        sequence: 3,
        skillId: "direct",
      },
      {
        action: "revise",
        name: "直接编辑",
        occurredAt: 22,
        sequence: 4,
        skillId: "direct",
      },
      {
        action: "delete",
        name: "已删除的技能",
        occurredAt: 35,
        sequence: 5,
        skillId: "direct",
      },
      {
        action: "create",
        name: "测试 MCP",
        occurredAt: 24,
        sequence: 6,
        connectorId: "local-mcp",
        ownerWakerId: "waker-1",
      },
      {
        action: "update",
        name: "共享 MCP",
        occurredAt: 26,
        sequence: 7,
        connectorId: "shared-mcp",
      },
      {
        action: "delete",
        name: "已删除的 MCP",
        occurredAt: 36,
        sequence: 8,
        connectorId: "gone-mcp",
      },
    ];
    wakerSkills.current = [
      { enabled: true, skill: { id: "skill-1", categories: ["编程", "写作"] } },
      { enabled: true, skill: { id: "direct", categories: ["写作"] } },
    ];
    wakerConnectors.current = [
      { enabled: false, connector: { id: "local-mcp", categories: [] } },
      { enabled: true, connector: { id: "shared-mcp", categories: ["网络"] } },
    ];
    act(() => {
      for (const [observer, { topic, resource }] of eventObservers) {
        if (topic === "resources" && resource.kind === "global") {
          for (const [kind, id] of [
            ["skill", "skill-1"],
            ["connector", "shared-mcp"],
          ] as const) {
            observer.onEvent({
              protocolVersion: 1,
              epoch: "test",
              connectionId: "test",
              deliverySequence: 1,
              eventId: `created-${kind}`,
              topic,
              resource: { kind, id },
              type: "resources.changed",
              payload: {},
            });
          }
        }
        if (
          topic !== "resources" ||
          resource.kind !== "waker" ||
          resource.id !== "waker-1"
        )
          continue;
        observer.onEvent({
          protocolVersion: 1,
          epoch: "test",
          connectionId: "test",
          deliverySequence: 1,
          eventId: "saved-skill-1",
          topic,
          resource,
          type: "partner.review.suggestions.changed",
          payload: { chatId: "chat-1" },
        });
      }
    });
    const created = await screen.findByRole("link", { name: "检查变更" });
    expect(created).toHaveAttribute("href", "/resources/skills/skill-1");
    await waitFor(() =>
      expect(created.querySelector("svg")).toHaveClass(
        "lucide-file-code-corner",
      ),
    );
    expect(created.parentElement).toHaveClass("justify-center");
    expect(created.parentElement).toHaveTextContent("生成了技能");
    const revised = screen.getByRole("link", { name: "发布清单" });
    expect(revised).toHaveAttribute("href", "/resources/skills/skill-2");
    expect(revised.querySelector("svg")).toHaveClass("lucide-blocks");
    expect(revised.parentElement).toHaveClass("justify-center");
    expect(revised.parentElement).toHaveTextContent("更新了技能");
    const directCreate = screen.getByText("直接创建");
    expect(screen.queryByRole("link", { name: "直接创建" })).toBeNull();
    expect(directCreate.parentElement).toHaveTextContent("创建了技能");
    const directRevise = screen.getByText("直接编辑");
    expect(directRevise.parentElement).toHaveTextContent("更新了技能");
    expect(screen.queryByRole("link", { name: "直接编辑" })).toBeNull();
    const privateMcp = screen.getByRole("link", { name: "测试 MCP" });
    expect(privateMcp).toHaveAttribute(
      "href",
      "/resources/connectors/local-mcp?wakerId=waker-1",
    );
    expect(privateMcp.parentElement).toHaveClass("justify-center");
    expect(privateMcp.parentElement).toHaveTextContent("添加了连接器");
    expect(privateMcp.querySelector("svg")).toHaveClass("lucide-blocks");
    const sharedMcp = screen.getByRole("link", { name: "共享 MCP" });
    expect(sharedMcp).toHaveAttribute(
      "href",
      "/resources/connectors/shared-mcp",
    );
    expect(sharedMcp.parentElement).toHaveTextContent("更新了连接器");
    await waitFor(() =>
      expect(sharedMcp.querySelector("svg")).toHaveClass("lucide-network"),
    );
    expect(screen.getByText("已删除的 MCP").parentElement).toHaveTextContent(
      "删除了连接器",
    );
    expect(screen.queryByRole("link", { name: "已删除的 MCP" })).toBeNull();
    const directDelete = screen.getByText("已删除的技能");
    expect(directDelete.parentElement).toHaveTextContent("删除了技能");
    expect(screen.queryByRole("link", { name: "已删除的技能" })).toBeNull();
    const earlier = screen.getByText("用于学习的消息");
    const later = screen.getByText("技能生成后发的消息");
    expect(
      earlier.compareDocumentPosition(created) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      created.compareDocumentPosition(revised) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      created.compareDocumentPosition(directRevise) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      directRevise.compareDocumentPosition(revised) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      revised.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: "来源消息 1" })).toBeNull();
    expect(screen.queryByText("已跳过建议")).toBeNull();
    expect(input).toHaveTextContent("继续聊天");
    expect(skillSuggestions.resolve).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        body: { action: "save" },
        path: { chatId: "chat-1", suggestionId: "suggestion-1" },
      }),
    );
  });

  it("sends the approval from the shared-skill card the user saw", async () => {
    const user = userEvent.setup();
    const suggestion = {
      id: "suggestion-1",
      name: "checklist",
      lesson: "先检查影响范围。",
      action: "update" as const,
      status: "pending" as const,
      occurredAt: 10,
      approvalToken: "a".repeat(64),
      sharedPartnerIds: ["waker-1", "other"],
    };
    const refreshed = {
      ...suggestion,
      approvalToken: "b".repeat(64),
      sharedPartnerIds: [...suggestion.sharedPartnerIds, "third"],
    };
    skillSuggestions.items = [suggestion];
    skillSuggestions.resolve.mockImplementationOnce(async () => {
      skillSuggestions.items = [refreshed];
      return { data: refreshed };
    });
    skillSuggestions.resolve.mockResolvedValueOnce({ data: refreshed });
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const update = await screen.findByRole("button", { name: "更新技能" });
    await user.click(update);
    expect(skillSuggestions.resolve).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        body: { action: "save", approvalToken: suggestion.approvalToken },
      }),
    );
    expect(await screen.findByText(/other.*third/)).toBeVisible();
    expect(
      await screen.findByText(
        "技能版本或影响的伙伴已变化，请查看建议后重新确认。",
      ),
    ).toBeVisible();
    await waitFor(() => expect(update).toBeEnabled());
    await user.click(update);
    expect(skillSuggestions.resolve).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        body: { action: "save", approvalToken: refreshed.approvalToken },
      }),
    );
  });

  it("执行等待工具授权时保留可操作的审批卡", async () => {
    const user = userEvent.setup();
    chatActiveExecutionID.current = "execution-1";
    chatPendingApprovals.current = [
      {
        approvalId: "approval-1",
        toolCallId: "tool-1",
        title: "允许执行命令吗？",
        kind: "command",
        options: [
          { id: "reject-once", name: "Reject once", kind: "reject_once" },
          { id: "allow-once", name: "Allow once", kind: "allow_once" },
        ],
      },
    ];
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false } },
          })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const allow = await screen.findByRole("button", { name: /允许本次/ });
    const card = allow.closest("[data-chat-approval-card]");
    expect(card?.closest("[data-chat-scroll-viewport]")).toBeTruthy();
    expect(card?.closest("[data-chat-composer], .ui-ccc")).toBeNull();
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBeVisible();
    expect(card).toBeVisible();
    expect(card).toHaveTextContent("等待审批");
    expect(card).toHaveTextContent("允许执行命令吗？");
    expect(allow).toBeEnabled();
    expect(screen.getByRole("button", { name: /拒绝/ })).toBeEnabled();
    await user.click(allow);
    await waitFor(() => expect(resolveApproval).toHaveBeenCalledOnce());
    expect(await screen.findByText("结果确认中")).toBeVisible();
    expect(allow).toBeDisabled();
  });

  it("审批提交失败后允许重试，成功后才进入结果确认中", async () => {
    chatActiveExecutionID.current = "execution-1";
    chatPendingApprovals.current = [
      {
        approvalId: "approval-1",
        toolCallId: "tool-1",
        title: "允许执行命令吗？",
        kind: "command",
        options: [
          { id: "reject-once", name: "Reject once", kind: "reject_once" },
          { id: "allow-once", name: "Allow once", kind: "allow_once" },
        ],
      },
    ];
    resolveApproval.mockRejectedValueOnce(new Error("network"));
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false } },
          })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const allow = await screen.findByRole("button", { name: /允许本次/ });
    await user.click(allow);
    await waitFor(() => expect(resolveApproval).toHaveBeenCalledOnce());
    expect(screen.queryByText("结果确认中")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /允许本次/ })).toBeEnabled();

    await user.click(screen.getByRole("button", { name: /允许本次/ }));
    await waitFor(() => expect(resolveApproval).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("结果确认中")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /允许本次/ })).toBeDisabled();
  });

  it("目录权限候选不改写已保存的默认完全访问", async () => {
    runtimeOptions.current = [
      {
        id: "codex",
        name: "Codex",
        enabled: true,
        installed: true,
        state: "ready",
        defaultModel: "gpt-5",
        defaultPermissionLevel: "full-access",
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            permissionLevels: ["default", "auto"],
          },
        ],
      },
    ];
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false } },
          })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("模型目录未列出已选权限，运行时将由智能体确认。"),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "执行权限：完全访问" }),
    ).toBeEnabled();
    await user.type(screen.getByRole("textbox", { name: "输入消息" }), "继续");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({ permissionLevel: "full-access" }),
      }),
    );
  });

  it("历史显式权限未被目录列出时保持选择并尝试发送", async () => {
    chatLastPermissionLevel.current = "full-access";
    runtimeOptions.current = [
      {
        id: "codex",
        name: "Codex",
        enabled: true,
        installed: true,
        state: "ready",
        defaultModel: "gpt-5",
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            permissionLevels: ["default", "auto"],
          },
        ],
      },
    ];
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false } },
          })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("模型目录未列出已选权限，运行时将由智能体确认。"),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "执行权限：完全访问" }),
    ).toBeEnabled();
    await user.type(screen.getByRole("textbox", { name: "输入消息" }), "继续");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
      body: { permissionLevel: "full-access" },
    });
  });

  it("智能体探测失败且目录为空时保留默认配置并尝试发送", async () => {
    runtimeOptions.current = [
      {
        id: "codex",
        name: "Codex",
        enabled: true,
        installed: true,
        state: "unavailable",
        defaultModel: "gpt-5",
        defaultPermissionLevel: "full-access",
        defaultReasoning: "high",
        models: [],
      },
    ];
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: { queries: { retry: false } },
          })
        }
      >
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    await screen.findByRole("button", { name: "执行权限：完全访问" });
    expect(
      screen.getByRole("button", { name: "执行权限：完全访问" }),
    ).toBeDisabled();
    await user.type(screen.getByRole("textbox", { name: "输入消息" }), "继续");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
    expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
      body: {
        runtimeId: "codex",
        model: "gpt-5",
        reasoning: "high",
        permissionLevel: "full-access",
      },
    });
  });

  it("按 ACP 模型展示专属 Thinking，并在切换模型时显示继承", async () => {
    runtimeOptions.current = [
      {
        id: "codex",
        name: "Codex",
        enabled: true,
        installed: true,
        state: "ready",
        defaultModel: "gpt-fixture",
        defaultReasoning: "medium",
        defaultFast: true,
        models: [
          {
            id: "gpt-fast",
            name: "GPT Fast",
            permissionLevels: ["default", "auto", "full-access"],
            defaultReasoning: "low",
            reasoningOptions: [
              { id: "low", name: "Low" },
              { id: "medium", name: "Medium" },
            ],
          },
          {
            id: "gpt-fixture",
            name: "GPT Fixture",
            fastSupported: true,
            permissionLevels: ["default", "auto", "full-access"],
            reasoningOptions: [
              { id: "default", name: "Default" },
              { id: "medium", name: "Medium" },
              { id: "high", name: "High" },
            ],
          },
        ],
        reasoningOptions: [
          { id: "medium", name: "Medium" },
          { id: "high", name: "High" },
        ],
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>
      </StrictMode>,
    );

    await user.click(await screen.findByTestId("composer-model-control"));
    await user.click(screen.getByRole("radio", { name: "GPT Fast" }));
    await user.click(screen.getByRole("combobox", { name: "选择强度" }));
    expect(screen.getByRole("option", { name: "默认" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByRole("option", { name: "高" }),
    ).not.toBeInTheDocument();
    await user.keyboard("{Escape}");

    await user.click(screen.getByRole("radio", { name: "GPT Fixture" }));
    const fast = screen.getByRole("button", { name: "Fast", pressed: false });
    await user.click(fast);
    expect(fast).toHaveAttribute("aria-pressed", "true");
    await user.click(fast);
    await user.click(screen.getByRole("combobox", { name: "选择强度" }));
    expect(screen.getByRole("option", { name: "默认" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(
      screen.queryByRole("option", { name: "Default" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "低" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("option", { name: "高" }));
    expect(screen.getByTestId("composer-model-control")).toHaveAccessibleName(
      /高/,
    );
    expect(document.querySelector(".composer-effort-effect")).toHaveAttribute(
      "data-active",
    );
    await user.click(screen.getByRole("combobox", { name: "选择强度" }));
    await user.click(screen.getByRole("option", { name: "中" }));
    expect(
      document.querySelector(".composer-effort-effect"),
    ).not.toHaveAttribute("data-active");
    await user.click(screen.getByRole("combobox", { name: "选择强度" }));
    await user.click(screen.getByRole("option", { name: "默认" }));
    await user.keyboard("{Escape}");

    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "检查模型配置");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          model: "gpt-fixture",
          reasoning: "default",
          fast: false,
        }),
      }),
    );
  });

  it("仅为多档模型显示上下文窗口并发送原生档位标识", async () => {
    chatLastRuntimeID.current = "cursor";
    runtimeOptions.current = [
      {
        id: "cursor",
        name: "Cursor",
        enabled: true,
        installed: true,
        state: "ready",
        defaultModel: "gpt-5.6-sol",
        models: [
          {
            id: "gpt-5.6-sol",
            name: "GPT-5.6 Sol",
            permissionLevels: ["default", "auto", "full-access"],
            reasoningOptions: [{ id: "medium", name: "Medium" }],
            defaultContextWindow: "272k",
            contextWindowOptions: [
              { id: "272k", tokens: 272_000 },
              { id: "1m", tokens: 1_000_000 },
            ],
          },
          {
            id: "fixed",
            name: "Fixed Window",
            permissionLevels: ["default", "auto", "full-access"],
            contextWindowTokens: 200_000,
          },
        ],
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>
      </StrictMode>,
    );

    await user.click(await screen.findByTestId("composer-model-control"));
    const windowSelector = () =>
      screen.getByRole("combobox", { name: "上下文窗口" });
    expect(windowSelector()).toHaveTextContent("272K");
    expect(
      screen.queryByRole("combobox", { name: "选择强度" }),
    ).not.toBeInTheDocument();
    await user.click(windowSelector());
    await user.click(screen.getByRole("option", { name: "1M" }));

    await user.click(screen.getByRole("radio", { name: "Fixed Window" }));
    expect(
      screen.queryByRole("combobox", { name: "上下文窗口" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: "GPT-5.6 Sol" }));
    expect(windowSelector()).toHaveTextContent("272K");

    await user.click(windowSelector());
    await user.click(screen.getByRole("option", { name: "1M" }));
    await user.keyboard("{Escape}");
    await user.type(screen.getByRole("textbox", { name: "输入消息" }), "继续");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          model: "gpt-5.6-sol",
          contextWindow: "1m",
        }),
      }),
    );
  });

  it("历史 Runtime 被禁用时提示手动切换且不自动改用全局默认", async () => {
    chatLastRuntimeID.current = "codex";
    runtimeOptions.current = [
      {
        id: "codex",
        name: "Codex",
        enabled: false,
        installed: true,
        state: "ready",
        defaultModel: "gpt-5",
        models: [
          {
            id: "gpt-5",
            name: "GPT-5",
            permissionLevels: ["default", "auto", "full-access"],
          },
        ],
      },
      {
        id: "claude",
        name: "Claude",
        enabled: true,
        isDefault: true,
        installed: true,
        state: "ready",
        defaultModel: "sonnet",
        models: [
          {
            id: "sonnet",
            name: "Sonnet",
            permissionLevels: ["default", "auto", "full-access"],
          },
        ],
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("当前对话的智能体已停用，请选择其他智能体"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /codex/i })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /codex/i }));
    await user.click(screen.getByRole("button", { name: "Claude" }));
    await user.click(screen.getByRole("radio", { name: "Sonnet" }));
    await user.click(screen.getByRole("button", { name: "确认切换并继续" }));

    await waitFor(() =>
      expect(
        screen.queryByText("当前对话的智能体已停用，请选择其他智能体"),
      ).not.toBeInTheDocument(),
    );
    await user.keyboard("{Escape}");
    expect(screen.getByTestId("composer-model-control")).toHaveAccessibleName(
      /Sonnet/,
    );
  });

  it("聊天与工作台作为同级窗格共享内容高度", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const layout = await screen.findByTestId("chat-page-layout");
    expect(layout).toHaveClass("flex", "min-h-0", "overflow-hidden");
    expect(screen.getByRole("main")).toHaveClass("flex-1");
  });

  it("工作区使用可调整的右侧栏宽度", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout workspaceOpen />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const layout = await screen.findByTestId("chat-page-layout");
    expect(layout.style.getPropertyValue("--chat-right-panel-width")).toBe(
      "400px",
    );
    expect(screen.getByTestId("chat-right-panel-host")).toBeInTheDocument();
  });

  it("会话文件发现并展示伙伴生成的文件", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout workspaceOpen />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole("button", { name: "查看摘要" }));
    await user.click(await screen.findByRole("button", { name: "查看全部" }));
    await act(async () => {
      await vi.dynamicImportSettled();
    });

    expect(screen.queryByRole("radio", { name: "会话文件" })).toBeNull();

    expect(
      await screen.findByRole("tab", { name: "会话文件" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(
      await within(screen.getByRole("tabpanel")).findByText(
        "report.md",
        {},
        { timeout: 5_000 },
      ),
    ).toBeVisible();
    expect(listChatWorkspaceFiles).toHaveBeenCalledWith("chat-1", "/tmp/bot");
    await user.click(
      screen.getByRole("button", { name: "report.md 的文件操作" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "下载文件" }));
    expect(downloadChatWorkspaceFile).toHaveBeenCalledWith(
      "chat-1",
      "",
      "attachments/generated/report.md",
    );
    await user.click(
      screen.getByRole("button", { name: "report.md 的文件操作" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "删除文件" }));
    await user.click(screen.getByRole("button", { name: "删除文件" }));
    expect(deleteChatWorkspaceFile).toHaveBeenCalledWith(
      "chat-1",
      "",
      "attachments/generated/report.md",
    );
    await waitFor(() =>
      expect(screen.queryByText("report.md")).not.toBeInTheDocument(),
    );
  });

  it("插件候选失效刷新后仍将用户显式选择交给 Core 校验", async () => {
    wakerPlugins.current = [
      {
        plugin: { id: "plugin-office", name: "办公插件" },
        ready: true,
        versions: [{ id: "pv1", version: "1.0.0" }],
        installations: [
          { wakerId: "waker-1", versionId: "pv1", enabled: true },
        ],
      },
    ];
    const user = userEvent.setup();
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={client}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "/办公");
    await screen.findByRole("option", { name: /办公插件/ });
    await user.keyboard("{ArrowDown}{Enter}");
    expect(
      document.querySelector('[data-chat-composer-plugin="plugin-office"]'),
    ).toBeInTheDocument();
    wakerPlugins.current = [];
    await act(async () => {
      await client.invalidateQueries({
        predicate: (query) =>
          (query.queryKey[0] as { _id?: string })?._id ===
          "listWakerPluginReferences",
      });
    });
    await user.type(input, "整理文档");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
      body: { pluginIds: ["plugin-office"] },
    });
  });

  it("只把输入框本轮选择的已启用技能发送为 skillIds", async () => {
    wakerSkills.current = [
      {
        enabled: true,
        skill: {
          id: "skill-review",
          name: "代码审查",
          description: "检查真实改动",
        },
      },
      {
        enabled: false,
        skill: { id: "skill-disabled", name: "未启用技能" },
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "/代码");
    expect(
      await screen.findByRole("option", { name: /代码审查/ }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /未启用技能/ }),
    ).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    expect(
      document.querySelector('[data-chat-composer-skill="skill-review"]'),
    ).toHaveTextContent("代码审查");
    expect(input).toHaveValue("");
    await user.type(input, "检查这次改动");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          text: "检查这次改动",
          skillIds: ["skill-review"],
        }),
      }),
    );
    expect(
      document.querySelector('[data-chat-composer-skill="skill-review"]'),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("link", { name: "查看技能 代码审查" }),
    ).toHaveAttribute("href", "/resources/skills/skill-review");
  });

  it("只在输入开头或空格后响应引用触发符", async () => {
    wakerSkills.current = [
      {
        enabled: true,
        skill: {
          id: "skill-review",
          name: "代码审查",
          description: "检查真实改动",
        },
      },
    ];
    wakerConnectors.current = [
      {
        enabled: true,
        connector: {
          id: "connector-browser",
          name: "浏览器自动化",
          description: "控制 Chrome",
        },
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(
      input,
      "curl https://chatgpt.com/ user@example.com issue#123",
    );
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(searchWorkspaceFiles).not.toHaveBeenCalled();

    await user.type(input, " /");
    expect(
      await screen.findByRole("option", { name: /代码审查/ }),
    ).toBeInTheDocument();
  });

  it("通过 # 引用已启用 MCP 连接器并使用独立颜色标签", async () => {
    wakerConnectors.current = [
      {
        enabled: true,
        connector: {
          id: "connector-browser",
          name: "浏览器自动化",
          description: "控制 Chrome",
        },
      },
      {
        enabled: false,
        connector: {
          id: "connector-disabled",
          name: "未启用连接器",
          description: "不可引用",
        },
      },
      {
        enabled: true,
        connector: {
          activationPolicy: "team_context",
          id: "builtin-collaboration",
          name: "团队协作",
          description: "仅由团队执行上下文自动挂载",
        },
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    expect(input.querySelector("[data-placeholder]")).toHaveAttribute(
      "data-placeholder",
      "输入消息…（@ 引用文件，/ 调用 Skill，# 引用 MCP 和工作流，Enter 发送）",
    );
    vi.spyOn(input, "getBoundingClientRect").mockReturnValue({
      x: 120,
      y: 500,
      width: 360,
      height: 80,
      top: 500,
      right: 480,
      bottom: 580,
      left: 120,
      toJSON: () => ({}),
    });
    await user.type(input, "#浏览");
    expect(
      await screen.findByRole("option", { name: /浏览器自动化/ }),
    ).toBeInTheDocument();
    expect(screen.getByRole("listbox")).toHaveStyle({
      top: "auto",
      bottom: `${window.innerHeight - 500 + 8}px`,
    });
    expect(
      screen.queryByRole("option", { name: /未启用连接器/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: /团队协作/ }),
    ).not.toBeInTheDocument();
    await user.keyboard("{ArrowDown}{Enter}");
    const tag = document.querySelector(
      '[data-chat-composer-connector="connector-browser"]',
    );
    expect(tag).toHaveTextContent("浏览器自动化");
    expect(tag).toHaveClass("bg-success/12", "text-success");

    await user.type(input, "检查页面");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          text: "检查页面",
          connectorIds: ["connector-browser"],
        }),
      }),
    );
    expect(
      await screen.findByRole("link", {
        name: "查看连接器 浏览器自动化",
      }),
    ).toHaveAttribute(
      "href",
      "/resources/connectors/connector-browser?wakerId=waker-1",
    );
  });

  it("已有对话的 @ 文件搜索使用真实工作目录和冻结项目根", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "@AGENTS");
    expect(
      await screen.findAllByRole("option", { name: /AGENTS\.md/ }),
    ).not.toHaveLength(0);
    await user.click(
      screen.getByRole("option", { name: /\/tmp\/project\/AGENTS\.md/ }),
    );
    await waitFor(() => {
      const references = document.querySelectorAll(
        '[data-chat-composer-code-reference="/tmp/project/AGENTS.md"]',
      );
      expect(references).toHaveLength(1);
      expect(input).toContainElement(references[0] as HTMLElement);
    });
    expect(input).toHaveValue("");
    expect(searchWorkspaceFiles).toHaveBeenCalledWith(
      "/tmp/bot",
      "AGENTS",
      20,
      undefined,
    );
    expect(searchWorkspaceFiles).toHaveBeenCalledWith(
      "/tmp/project",
      "AGENTS",
      20,
      "",
    );
  });

  it("文件选择器支持上下键切换并用 Enter 选择当前项", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const scrollIntoView = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "@");
    expect(await screen.findAllByRole("option")).toHaveLength(3);
    scrollIntoView.mockClear();
    await user.keyboard("{ArrowDown}");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
    expect(screen.getAllByRole("option")[1]).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        document
          .querySelector("[data-chat-composer-code-reference]")
          ?.getAttribute("data-chat-composer-code-reference"),
      ).toBe("/tmp/bot/package.json"),
    );
    scrollIntoView.mockRestore();
  });

  it.each(["empty", "text", "quote", "skill", "attachment"] as const)(
    "引用回复的拒绝回执恢复原草稿或保留下一份草稿，新草稿类型=%s",
    async (nextDraft) => {
      const messageId = "a".repeat(32);
      historyMessages.current = [
        {
          id: messageId,
          role: "user",
          content: "需要回复的原消息",
          createdSequence: 1,
        },
        {
          id: "b".repeat(32),
          role: "user",
          content: "下一条引用的原消息",
          createdSequence: 2,
        },
      ];
      wakerSkills.current = [
        { enabled: true, skill: { id: "skill-review", name: "代码审查" } },
      ];
      let rejectSend: (error: ApiError) => void = () => {};
      sendMessage
        .mockImplementationOnce(
          () =>
            new Promise((_, reject) => {
              rejectSend = reject;
            }),
        )
        .mockResolvedValueOnce({
          chat: { id: "chat-1" },
          execution: { id: "reply-execution", userMessageId: "sent-reply" },
        });
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );

      const input = await screen.findByRole("textbox", { name: "输入消息" });
      const pasteFile = async (name: string) => {
        fireEvent.paste(input, {
          clipboardData: {
            files: [new File(["image"], name, { type: "image/png" })],
          },
        });
        await waitFor(() => expect(screen.getByText(name)).toBeInTheDocument());
      };
      const [originalReply, nextReply] = await screen.findAllByRole("button", {
        name: "回复",
      });
      if (!originalReply || !nextReply) throw new Error("缺少消息回复操作");
      await user.click(originalReply);
      await user.type(input, "原回复正文");
      if (nextDraft === "empty") await pasteFile("原回复附件.png");
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      expect(sendMessage.mock.calls[0]?.[0]).toMatchObject({
        path: { chatId: "chat-1" },
        body: { text: "原回复正文", replyToMessageId: messageId },
      });
      expect(screen.queryByRole("button", { name: "移除回复" })).toBeNull();
      if (nextDraft === "text") await user.type(input, "下一条未发送的草稿");
      if (nextDraft === "quote") await user.click(nextReply);
      if (nextDraft === "attachment") await pasteFile("下一条未发送的附件.png");
      if (nextDraft === "skill") {
        await user.type(input, "/代码");
        await screen.findByRole("option", { name: /代码审查/ });
        await user.keyboard("{ArrowDown}{Enter}");
      }
      const expectNextDraft = () => {
        if (nextDraft === "text")
          expect(input).toHaveValue("下一条未发送的草稿");
        if (nextDraft === "quote") {
          expect(
            screen.getByRole("button", { name: "移除回复" }),
          ).toBeVisible();
          expect(screen.getByText("回复：下一条引用的原消息")).toBeVisible();
        } else {
          expect(screen.queryByRole("button", { name: "移除回复" })).toBeNull();
        }
        if (nextDraft === "skill") {
          expect(
            input.querySelector('[data-chat-composer-skill="skill-review"]'),
          ).toHaveTextContent("代码审查");
        }
        if (nextDraft === "attachment") {
          expect(
            screen.getByText("下一条未发送的附件.png"),
          ).toBeInTheDocument();
        }
      };
      expectNextDraft();

      await act(async () => {
        rejectSend(
          new ApiError("原消息不可用", "ChatReplyTargetUnavailable", 404),
        );
      });
      if (nextDraft !== "empty") {
        const retry = await screen.findByRole("button", { name: "重试" });
        expectNextDraft();
        await user.click(retry);
        await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(2));
        const first = sendMessage.mock.calls[0]?.[0];
        const retried = sendMessage.mock.calls[1]?.[0];
        expect(retried?.path).toEqual(first?.path);
        expect(retried?.body).toEqual(first?.body);
        expectNextDraft();
        expect(document.querySelector("[data-chat-queued-message]")).toBeNull();
      } else {
        expect(
          await screen.findByRole("button", { name: "移除回复" }),
        ).toBeVisible();
        expect(input).toHaveValue("原回复正文");
        await waitFor(() =>
          expect(screen.getByText("原回复附件.png")).toBeInTheDocument(),
        );
      }
    },
  );

  it.each([
    { mode: "draft", text: "" },
    { mode: "existing", text: "" },
    { mode: "board", text: "" },
    { mode: "existing", text: "查看这张示意图" },
  ] as const)(
    "按实际输入标记纯附件消息，入口=$mode 正文=$text",
    async ({ mode, text }) => {
      const paths = {
        draft: "/chat?wakerId=waker-1",
        existing: "/chats/chat-1?wakerId=waker-1",
        board: "/board-test",
      };
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={[paths[mode]]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chat" element={<ChatPage />} />
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                    <Route
                      path="/board-test"
                      element={
                        <NewChatComposer
                          scopeKey="board:test-attachment"
                          partner={{ id: "waker-1", name: "测试伙伴" }}
                          active
                          renderPartnerPicker={() => null}
                        />
                      }
                    />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );

      const input = await screen.findByRole("textbox", { name: "输入消息" });
      fireEvent.paste(input, {
        clipboardData: {
          files: [new File(["image"], "示意图.png", { type: "image/png" })],
        },
      });
      await waitFor(() =>
        expect(screen.getByText("示意图.png")).toBeInTheDocument(),
      );
      if (text) await user.type(input, text);
      const sendButton = screen.getByRole("button", { name: "发送消息" });
      await waitFor(() => expect(sendButton).toBeEnabled());
      await user.click(sendButton);

      const send = mode === "existing" ? sendMessage : createChat;
      await waitFor(() => expect(send).toHaveBeenCalledOnce());
      const body = send.mock.calls[0]?.[0].body;
      expect(body).toMatchObject({
        text: text || "请查看附件。",
        attachments: [{ sourcePath: "/tmp/uploads/staged-示意图.png" }],
      });
      if (text) expect(body).not.toHaveProperty("attachmentOnly");
      else expect(body).toHaveProperty("attachmentOnly", true);
    },
  );

  it.each([true, false])(
    "普通 Chat 的回复入口遵守当前建档身份：%s",
    async (onboarding) => {
      wakerResources.current = onboarding
        ? [
            {
              id: "waker-1",
              onboardingStatus: "pending",
              onboardingChatId: "chat-1",
            },
          ]
        : [{ id: "another-waker", name: "列表中的其他伙伴" }];
      historyMessages.current = [
        {
          id: "a".repeat(32),
          role: "user",
          content: "可引用的历史文字",
          createdSequence: 1,
        },
      ];
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );

      expect(await screen.findByText("可引用的历史文字")).toBeVisible();
      if (onboarding) {
        expect(screen.queryByRole("button", { name: "回复" })).toBeNull();
      } else {
        expect(
          await screen.findByRole("button", { name: "回复" }),
        ).toBeVisible();
      }
    },
  );

  it("按输入顺序保留文件、正文和技能引用，并将文件引用与附件分开提交", async () => {
    wakerSkills.current = [
      {
        enabled: true,
        skill: {
          id: "skill-review",
          name: "代码审查",
          description: "检查真实改动",
        },
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "@readme");
    await screen.findByRole("option", { name: /readme\.md/ });
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        document.querySelector("[data-chat-composer-code-reference]"),
      ).toHaveTextContent("readme.md"),
    );

    await user.type(input, "xx ");
    await user.type(input, "/代码");
    await screen.findByRole("option", { name: /代码审查/ });
    await user.keyboard("{Enter}");

    expect(input.textContent).toBe("/tmp/bot/readme.mdxx 代码审查");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(sendMessage.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        body: expect.objectContaining({
          text: "xx ",
          attachments: [],
          codeReferences: [
            {
              path: "/tmp/bot/readme.md",
              startLine: 0,
              endLine: 0,
              content: "",
            },
          ],
          skillIds: ["skill-review"],
        }),
      }),
    );
  });

  it.each([
    { attachment: false, typed: false },
    { attachment: true, typed: false },
    { attachment: true, typed: true },
  ])(
    "代码引用提示保留正文来源，附件=$attachment 显式正文=$typed",
    async ({ attachment, typed }) => {
      const user = userEvent.setup();
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <ChatQueueProvider>
            <TooltipProvider delayDuration={0}>
              <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
                <Routes>
                  <Route element={<ChatLayout />}>
                    <Route path="/chats/:chatId" element={<ChatPage />} />
                  </Route>
                </Routes>
              </MemoryRouter>
            </TooltipProvider>
          </ChatQueueProvider>
        </QueryClientProvider>,
      );

      const input = await screen.findByRole("textbox", { name: "输入消息" });
      await user.type(input, "@readme");
      await screen.findByRole("option", { name: /readme\.md/ });
      await user.keyboard("{Enter}");
      await waitFor(() =>
        expect(
          document.querySelector("[data-chat-composer-code-reference]"),
        ).toHaveTextContent("readme.md"),
      );
      if (attachment) {
        fireEvent.paste(input, {
          clipboardData: {
            files: [new File(["image"], "引用图.png", { type: "image/png" })],
          },
        });
        expect(await screen.findByText("引用图.png")).toBeInTheDocument();
      }
      const prompt = "请查看引用的代码片段。";
      if (typed) await user.type(input, prompt);
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(sendMessage).toHaveBeenCalledOnce());
      const body = sendMessage.mock.calls[0]?.[0].body;
      expect(body).toMatchObject({
        text: prompt,
        codeReferences: [{ path: "/tmp/bot/readme.md" }],
        attachments: attachment
          ? [{ sourcePath: "/tmp/uploads/staged-引用图.png" }]
          : [],
      });
      expect(body).not.toHaveProperty("attachmentOnly");
      if (typed) expect(body).not.toHaveProperty("codeReferenceOnly");
      else expect(body).toHaveProperty("codeReferenceOnly", true);
    },
  );

  it("输入框开头按 Backspace 会移除最近添加的整文件代码引用", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "@readme");
    expect(
      await screen.findByRole("option", { name: /readme\.md/ }),
    ).toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() =>
      expect(
        document.querySelector("[data-chat-composer-code-reference]"),
      ).toHaveTextContent("readme.md"),
    );

    await user.click(input);
    await user.keyboard("{Backspace}");
    expect(
      document.querySelector("[data-chat-composer-code-reference]"),
    ).not.toBeInTheDocument();
    expect(input).toHaveValue("");

    await user.type(input, "继续");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    const request = sendMessage.mock.calls[0]?.[0] as
      | { body?: { attachments?: unknown[]; codeReferences?: unknown[] } }
      | undefined;
    expect(request?.body?.attachments ?? []).toEqual([]);
    expect(request?.body?.codeReferences ?? []).toEqual([]);
  });

  it("技能查询失败时在可见选择器中展示错误而不是空状态", async () => {
    wakerSkillsError.current = true;
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    await screen.findByRole("textbox", { name: "输入消息" });
    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "/");

    expect(await screen.findByText("技能暂时无法载入")).toBeInTheDocument();
    expect(
      screen.queryByText("当前伙伴没有已启用技能"),
    ).not.toBeInTheDocument();
  });

  it("发送被后端拒绝后恢复本轮选择的技能", async () => {
    wakerSkills.current = [
      {
        enabled: true,
        skill: {
          id: "skill-review",
          name: "代码审查",
          description: "检查真实改动",
        },
      },
    ];
    sendMessage.mockRejectedValueOnce(new Error("request rejected"));
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "/代码");
    await user.keyboard("{ArrowDown}{Enter}");
    await user.type(input, "检查这次改动");
    await user.click(screen.getByRole("button", { name: "发送消息" }));

    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    expect(
      document.querySelector('[data-chat-composer-skill="skill-review"]'),
    ).toHaveTextContent("代码审查");
    expect(input).toHaveValue("检查这次改动");
    expect(
      document.querySelector("[data-chat-activity-status]"),
    ).not.toBeInTheDocument();
  });

  it("输入框开头按 Backspace 会移除最近选择的技能", async () => {
    wakerSkills.current = [
      {
        enabled: true,
        skill: {
          id: "skill-review",
          name: "代码审查",
          description: "检查真实改动",
        },
      },
    ];
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const input = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(input, "/代码");
    await user.keyboard("{ArrowDown}{Enter}");
    expect(
      document.querySelector('[data-chat-composer-skill="skill-review"]'),
    ).toBeInTheDocument();

    await user.click(input);
    await user.keyboard("{Backspace}");
    expect(
      document.querySelector('[data-chat-composer-skill="skill-review"]'),
    ).not.toBeInTheDocument();

    await user.type(input, "继续");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(sendMessage).toHaveBeenCalledTimes(1));
    const request = sendMessage.mock.calls[0]?.[0] as
      { body?: { skillIds?: string[] } } | undefined;
    expect(request?.body?.skillIds ?? []).toEqual([]);
  });

  it("历史用户消息展示可点击的本轮技能", async () => {
    historyMessageSkills.current = [
      { id: "skill-review", name: "代码审查", version: "1.4.0" },
    ];
    wakerSkills.current = [
      {
        enabled: false,
        skill: { id: "skill-review", name: "代码审查" },
      },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByRole("link", { name: "查看技能 代码审查" }),
    ).toHaveAttribute("href", "/resources/skills/skill-review");
    expect(screen.queryByText("v1.4.0")).not.toBeInTheDocument();
  });

  it("已卸载技能在历史消息中保留快照但不再跳转", async () => {
    historyMessageSkills.current = [
      { id: "skill-removed", name: "已卸载技能", version: "1.0.0" },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByTitle("该技能已卸载，仅保留发送时的名称和版本"),
    ).toHaveTextContent("已卸载技能");
    expect(
      screen.queryByRole("link", { name: "查看技能 已卸载技能" }),
    ).not.toBeInTheDocument();
  });

  it("会话页不再渲染内部伙伴栏", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const mainPanel = screen.getByRole("main");
    expect(mainPanel.parentElement).toHaveClass("flex");
    expect(mainPanel).not.toHaveClass("ml-(--shell-gap)");
    expect(
      document.querySelector("[data-chat-context]"),
    ).not.toBeInTheDocument();
  });

  it("直接进入会话即可显示历史", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("直接进入也应显示的历史消息"),
    ).toBeInTheDocument();
    expect(
      document.querySelector("[data-fork-history-boundary]"),
    ).not.toBeInTheDocument();
  });

  it("分支会话在继承历史末尾显示分割线，不占用顶部来源栏", async () => {
    forkSourceChatId.current = "source-chat";
    historyMessages.current = [
      {
        id: "inherited-user",
        role: "user",
        content: "继承提问",
        inherited: true,
        status: "completed",
        sequence: 1,
      },
      {
        id: "inherited-assistant",
        role: "assistant",
        content: "继承回复",
        displayParts: [
          { id: "inherited-text", type: "text", text: "继承回复" },
        ],
        inherited: true,
        status: "completed",
        sequence: 2,
      },
      {
        id: "new-user",
        role: "user",
        content: "分支的新提问",
        status: "completed",
        sequence: 3,
      },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const inherited = await screen.findByText("继承回复");
    const sourceLink = screen.getByRole("link", { name: "返回来源会话" });
    const boundary = sourceLink.closest("[data-fork-history-boundary]");
    if (!boundary) throw new Error("分支历史分割线未显示");
    const newMessage = await screen.findByText("分支的新提问");
    expect(sourceLink).toHaveAttribute(
      "href",
      "/chats/source-chat?wakerId=waker-1",
    );
    expect(sourceLink).toHaveClass("text-accent");
    expect(
      inherited.compareDocumentPosition(boundary) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      boundary.compareDocumentPosition(newMessage) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByText("此会话是分支 · 返回来源会话")).toBeNull();
    await userEvent.click(sourceLink);
    expect(
      await screen.findByText("历史消息：source-chat", {}, { timeout: 5000 }),
    ).toBeInTheDocument();
  });

  it("来源会话已删除时点击分割线不会打开失效页面", async () => {
    forkSourceChatId.current = "source-chat";
    sourceChatAvailable.current = false;
    historyMessages.current = [
      {
        id: "inherited-assistant",
        role: "assistant",
        content: "继承回复",
        displayParts: [
          { id: "inherited-text", type: "text", text: "继承回复" },
        ],
        inherited: true,
        status: "completed",
        sequence: 1,
      },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    await userEvent.click(
      await screen.findByRole("link", { name: "返回来源会话" }),
    );
    expect(
      await screen.findByText("来源会话已删除或暂时不可用"),
    ).toBeInTheDocument();
    expect(screen.getByText("继承回复")).toBeInTheDocument();
    expect(screen.queryByText("历史消息：source-chat")).toBeNull();
  });

  it("进入已预取的运行中对话时按顺序展示消息和独立工具段", async () => {
    chatActiveExecutionID.current = "execution-1";
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      },
    });
    queryClient.setQueryData(["chats", "messages", "chat-1"], {
      pages: [
        {
          resources: [
            {
              id: "assistant-1",
              role: "assistant",
              executionId: "execution-1",
              status: "running",
              sequence: 2,
              displayParts: [
                { type: "process_commentary", text: "检查目标地址" },
                {
                  type: "tool",
                  toolCallId: "tool-read",
                  toolCategory: "file_read",
                  toolAction: "read_file",
                  toolStatus: "completed",
                },
                { type: "reasoning", text: "随后验证输出" },
                {
                  type: "tool",
                  toolCallId: "tool-1",
                  toolCategory: "command",
                  toolAction: "execute_command",
                  toolLabel: "curl https://chatgpt.com/",
                  toolStatus: "running",
                },
              ],
            },
          ],
          hasMore: false,
          latestSequence: 2,
        },
      ],
      pageParams: [undefined],
    });

    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    const commentary = await screen.findByText("检查目标地址");
    const reasoning = await screen.findByText("随后验证输出");
    const read = screen.getByText("读取了文件");
    const command = screen.getByText("正在执行命令");
    expect(read.closest("li")).not.toHaveAttribute("data-active", "true");
    expect(command.closest("li")).toHaveAttribute("data-active", "true");
    expect(screen.queryByText("飞速运转")).not.toBeInTheDocument();
    expect(
      document.querySelector(".agent-grid-spinner"),
    ).not.toBeInTheDocument();
    expect(commentary.closest("[data-thinking-preview]")).toBeVisible();
    expect(reasoning.closest("[data-thinking-preview]")).toBeVisible();
    expect(
      commentary.compareDocumentPosition(read) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      read.compareDocumentPosition(reasoning) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      reasoning.compareDocumentPosition(command) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("IDE 缩进代码保留在用户消息列内并允许横向滚动", async () => {
    historyMessageContent.current =
      "    # 需要在重建完成后删除这个文件\n    File.unlink('/tmp/zdns_node_rebuild.flag')";
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(container.querySelector("pre")).not.toBeNull());
    const markdown = container.querySelector('[data-chat-markdown="user"]');
    const bubble = markdown?.closest(".bg-user-message-background");
    expect(bubble?.parentElement).toHaveClass("min-w-0", "max-w-[80%]");
    expect(bubble).toHaveClass("min-w-0", "max-w-full");
    expect(markdown).toHaveClass(
      "[&_pre]:max-w-full",
      "[&_pre]:overflow-x-auto",
    );
    const code = markdown?.querySelector("pre code");
    expect(code).toHaveTextContent(
      "File.unlink('/tmp/zdns_node_rebuild.flag')",
    );
    expect(code?.closest("[data-code-block-content]")).toHaveClass(
      "max-w-full",
      "overflow-x-auto",
    );
  });

  it("同一伙伴切换会话时立即加载目标消息并建立独立输入区", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider delayDuration={0}>
            <MemoryRouter initialEntries={["/chats/chat-1?wakerId=waker-1"]}>
              <Routes>
                <Route
                  element={
                    <ChatLayout>
                      <TransitionChatButton />
                    </ChatLayout>
                  }
                >
                  <Route path="/chats/:chatId" element={<ChatPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText("直接进入也应显示的历史消息"),
    ).toBeInTheDocument();
    const input = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(input, "尚未发送的草稿");
    let releaseMessages!: () => void;
    chatMessageGate.current = new Promise<void>((resolve) => {
      releaseMessages = resolve;
    });

    fireEvent.click(screen.getByRole("button", { name: "切换到第二个会话" }));

    expect(
      screen.queryByText("直接进入也应显示的历史消息"),
    ).not.toBeInTheDocument();
    const loading = screen.getByRole("status", { name: "正在加载对话消息" });
    const viewport = loading.closest("[data-chat-scroll-viewport]");
    expect(viewport).toBeInTheDocument();
    expect(loading).toBeVisible();
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading.querySelector(".animate-pulse")).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBeVisible();
    const permission = screen.getByTestId("composer-permission-control");
    expect(permission).toBeEnabled();
    expect(permission.closest(".ui-ccc__tools")).toContainElement(
      screen.getByTestId("composer-model-control"),
    );
    await waitFor(() => {
      const rows = loading.querySelectorAll('[data-slot="skeleton"]');
      expect(rows).toHaveLength(4);
      for (const row of rows) expect(row).toBeVisible();
    });
    await act(async () => releaseMessages());
    const targetMessage = await screen.findByText("历史消息：chat-2");
    expect(targetMessage.closest("[data-chat-scroll-viewport]")).toBe(viewport);
    expect(loading).not.toBeInTheDocument();
    expect(screen.getByTestId("composer-permission-control")).toBe(permission);
    const targetInput = screen.getByRole("textbox", { name: "输入消息" });
    expect(targetInput).not.toBe(input);
    expect(targetInput).toHaveTextContent("");
  });
});

function TransitionChatButton() {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      onClick={() => {
        startTransition(() => {
          void navigate("/chats/chat-2?wakerId=waker-1");
        });
      }}
    >
      切换到第二个会话
    </button>
  );
}

function TeamMemberTabControls({
  members,
  leadControl,
  scopeKey = "team:team-1:thread-1",
}: {
  members: Array<{ chatId?: string; name: string; wakerId: string }>;
  leadControl?: boolean;
  scopeKey?: string;
}) {
  const workspaceScopeKey = scopeKey;
  const workspace = useSceneWorkspace(workspaceScopeKey);
  return (
    <>
      {leadControl ? (
        <button
          type="button"
          onClick={() => {
            const lead = workspace.snapshot.tabs.find(
              (tab) => tab.kind === "chat",
            );
            if (lead)
              workspace.dispatch({ type: "select-tab", tabId: lead.id });
          }}
        >
          测试打开主聊
        </button>
      ) : null}
      {members.map((member) => (
        <button
          key={member.wakerId}
          type="button"
          aria-label={`测试打开${member.name}会话`}
          onClick={() =>
            workspace.dispatch({
              type: "open-member",
              member: {
                chatId: member.chatId,
                label: member.name,
                wakerId: member.wakerId,
              },
            })
          }
        />
      ))}
    </>
  );
}

function ChatLayout({
  children,
  rightPanel,
  workspaceOpen = false,
}: {
  children?: ReactNode;
  rightPanel?: "workspace";
  workspaceOpen?: boolean;
}) {
  return (
    <>
      {children}
      <Outlet
        context={{
          chatRightPanel:
            rightPanel ?? (workspaceOpen ? "workspace" : undefined),
          setChatRightPanel: () => undefined,
        }}
      />
    </>
  );
}

vi.mock("@/shared/api/global-events", () => ({
  registerCoreConnectionRecovery: () => () => {},
  getReadyEventEpoch: () => undefined,
  updateGlobalEventCursor: () => {},
  subscribeGlobalEvents: (
    topic: string,
    resource: GlobalEventResource,
    observer: GlobalEventObserver,
  ) => {
    eventObservers.set(observer, { topic, resource });
    return () => eventObservers.delete(observer);
  },
}));

it("团队页面工作台中的独立侧聊自动接入共享阅读器，并以真实 Chat 归属登记", async () => {
  const chatId = "a".repeat(32);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ChatQueueProvider>
        <TooltipProvider>
          <MemoryRouter
            initialEntries={[
              `/teams/team-1/threads/${"b".repeat(32)}?wakerId=waker-1`,
            ]}
          >
            <Routes>
              <Route element={<ChatLayout />}>
                <Route
                  path="*"
                  element={
                    <ChatPageContent
                      chatId={chatId}
                      presentationScopeKey={`chat:${chatId}`}
                      embedded
                    />
                  }
                />
              </Route>
            </Routes>
          </MemoryRouter>
        </TooltipProvider>
      </ChatQueueProvider>
    </QueryClientProvider>,
  );
  await screen.findByText(`历史消息：${chatId}`);
  const tray = view.container.querySelector(".ui-ccc__foot");
  expect(tray).toContainElement(
    screen.getByTestId("composer-workspace-control"),
  );
  expect(tray).toContainElement(
    screen.getByRole("button", { name: "连接应用" }),
  );
  await waitFor(() =>
    expect([...eventObservers.values()]).toContainEqual({
      topic: "reading",
      resource: { kind: "chat", id: chatId },
    }),
  );
  view.unmount();
  queryClient.clear();
});

it.each([
  [automaticWorkChatId, true],
  [privateWorkChatId, false],
] as const)(
  "隐藏 Chat %s 的阅读操作由 Core 权威资格决定（%s）",
  async (chatId, publicWork) => {
    chatReadingWrites.mockClear();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <ChatQueueProvider>
          <TooltipProvider>
            <MemoryRouter initialEntries={[`/chats/${chatId}?wakerId=waker-1`]}>
              <Routes>
                <Route element={<ChatLayout />}>
                  <Route path="/chats/:chatId" element={<ChatEntryPage />} />
                </Route>
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </ChatQueueProvider>
      </QueryClientProvider>,
    );
    try {
      await screen.findByText(`历史消息：${chatId}`);
      if (publicWork) {
        const user = userEvent.setup();
        await user.click(
          await screen.findByRole("button", { name: "阅读操作" }),
        );
        await user.click(screen.getByRole("menuitem", { name: "标为已读" }));
        await waitFor(() =>
          expect(chatReadingWrites).toHaveBeenCalledWith(
            expect.objectContaining({
              path: { chatId },
              body: {
                intent: "explicit",
                observedUnreadGeneration: 0,
                throughMessageID: `message:${chatId}`,
              },
            }),
          ),
        );
      } else {
        await waitFor(() =>
          expect(
            queryClient.getQueryState(["chat-reading", chatId]),
          ).toMatchObject({ status: "success", data: null }),
        );
        expect(screen.queryByRole("button", { name: "阅读操作" })).toBeNull();
        expect(chatReadingWrites).not.toHaveBeenCalled();
      }
    } finally {
      view.unmount();
      queryClient.clear();
    }
  },
);
