import { createHash, webcrypto } from "node:crypto";
import userEvent from "@testing-library/user-event";
import {
  ChatComposerProviders,
  seedChatComposerResources,
} from "@/test/chat-composer-fixture";
import { WorkspaceProvider } from "@/shared/workspace/workspace-context";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { ApiError } from "@/shared/api/errors";
import type * as SDK from "@/shared/api/generated/sdk.gen";
import {
  getWakerQueryKey,
  listRuntimesQueryKey,
  listWakersQueryKey,
  listWakerConnectorsQueryKey,
  listWakerPluginReferencesQueryKey,
  listWakerSkillsQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type {
  GetMainConversationData,
  GetMainConversationResponse,
  ListWorkTicketActivityData,
} from "@/shared/api/generated/types.gen";
import type * as GlobalEvents from "@/shared/api/global-events";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { nativeModelCatalogQueryKey } from "@/shared/api/runtime-queries";
import type * as SharedPlatform from "@/shared/platform";
import { createCoreUploads } from "@/shared/platform/core-uploads";
import "@/app/workspace-i18n";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { WakerCreatePage } from "@/modules/waker/pages/waker-create-page";
import {
  mainConversationOptions,
  sourceHistoryOptions,
  sourceScopeOptions,
  type ConversationSubject,
  type PublicMessage,
} from "../api/main-conversation";
import * as messageGroups from "../model/main-conversation-message-group";
import { MainConversationPage } from "./main-conversation-page";

type HistoryRequest = Pick<GetMainConversationData, "path" | "query">;
type HistoryPage = Pick<
  GetMainConversationResponse,
  | "messages"
  | "hasMore"
  | "hasNewer"
  | "nextAfterSequence"
  | "nextBeforeSequence"
  | "pendingInputs"
  | "activeWork"
  | "defaultSource"
  | "historyDefaultSourceId"
  | "waitingReplyInputIds"
  | "pendingPartnerMessages"
  | "teamQuestions"
>;

const calls = vi.hoisted(() => ({
  createWaker: vi.fn(),
  startOnboarding: vi.fn(),
  removeMessage: vi.fn(),
  readState: vi.fn(),
  markUnread: vi.fn(),
  fork: vi.fn(),
  send: vi.fn(),
  sendSource: vi.fn(),
  approve: vi.fn(),
  ordinaryApprove: vi.fn(),
  ordinaryAnswer: vi.fn(),
  automaticAttention: vi.fn(),
  activity: vi.fn(),
  ticketActivity: vi.fn(),
  subscribe: vi.fn<typeof GlobalEvents.subscribeGlobalEvents>(),
  answer: vi.fn(),
  source: vi.fn(),
  extra: vi.fn(),
  timeline: vi.fn(),
  history:
    vi.fn<
      (
        request: HistoryRequest,
      ) => Promise<{ data: GetMainConversationResponse }>
    >(),
  resolveFile: vi.fn(),
  selectFiles: vi.fn<typeof SharedPlatform.selectFiles>(),
  stageAttachment: vi.fn<typeof SharedPlatform.stageAttachment>(),
}));
vi.mock("@/shared/api/generated/sdk.gen", async (original) => ({
  ...(await original<typeof SDK>()),
  listWorkTickets: async () => ({ data: [] }),
  listWorkTicketActivity: async (options: ListWorkTicketActivityData) => ({
    data: calls.ticketActivity(options) ?? [],
  }),
  getMainConversation: async (options: HistoryRequest) => {
    if (calls.history.getMockImplementation()) return calls.history(options);
    return {
      data: {
        id: "main",
        ...options.path,
        activeWork: calls.activity() ?? [],
        messages: [
          ...(calls.extra() ?? []),
          {
            id: "u-without-reply",
            sequence: 0,
            role: "user",
            content: "只交办，尚无公开回复",
            sourceChatId: "work-alone",
          },
          {
            id: "m1",
            sequence: 1,
            role: "assistant",
            content: "发现 A",
            sourceChatId: "work-a",
            sourceWakerId: "w",
          },
          {
            id: "m2",
            sequence: 2,
            role: "assistant",
            content: "发现 B",
            sourceChatId: "work-b",
            sourceWakerId: "w",
          },
        ],
        ...calls.timeline(options.query?.beforeSequence),
      },
    };
  },
  getMainConversationSource: calls.source,
  createWaker: calls.createWaker,
  startWakerOnboarding: calls.startOnboarding,
  deleteMainConversationMessage: calls.removeMessage,
  getMainConversationReading: calls.readState,
  markMainConversationUnread: calls.markUnread,
  forkChat: calls.fork,
  sendMainConversationMessage: calls.send,
  sendMainConversationSourceMessage: calls.sendSource,
  resolveMainConversationSourceApproval: calls.approve,
  resolveApproval: calls.ordinaryApprove,
  resolveElicitation: calls.ordinaryAnswer,
  listAutomaticTaskAttention: calls.automaticAttention,
  resolveMainConversationSourceElicitation: calls.answer,
  getWaker: async () => ({ data: { id: "w", name: "伙伴 A" } }),
  getChannel: async () => ({
    data: { channel: { id: "w", leadWakerId: "w" }, members: [] },
  }),
  listProjects: async () => ({
    data: {
      resources: [
        { id: "A", name: "项目 A", available: true },
        { id: "B", name: "项目 B", available: true },
      ],
    },
  }),
}));
vi.mock("@/shared/api/global-events", async (original) => ({
  ...(await original<typeof GlobalEvents>()),
  subscribeGlobalEvents: calls.subscribe,
}));

vi.mock("@/shared/platform", async (original) => ({
  ...(await original<typeof SharedPlatform>()),
  resolveWorkspaceResourceReference: calls.resolveFile,
  selectFiles: calls.selectFiles,
  stageAttachment: calls.stageAttachment,
}));
vi.mock("../components/workspace-file-viewer", () => ({
  WorkspaceFileViewer: ({
    scopeChatId,
    rootPath,
    path,
  }: {
    scopeChatId: string;
    rootPath: string;
    path: string;
  }) => (
    <output>
      {scopeChatId} {rootPath} {path}
    </output>
  ),
}));
const originalScroll = HTMLElement.prototype.scrollTo;
const mainSubscriptions = new Map<
  Parameters<typeof GlobalEvents.subscribeGlobalEvents>[2],
  Parameters<typeof GlobalEvents.subscribeGlobalEvents>[1]
>();
beforeAll(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollTo = vi.fn();
});
afterAll(() => {
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollTo = originalScroll;
});
beforeEach(() => {
  calls.createWaker.mockReset();
  calls.startOnboarding.mockReset();
  calls.removeMessage.mockReset();
  calls.readState.mockReset();
  calls.markUnread.mockReset();
  calls.fork.mockReset();
  calls.extra.mockReset();
  calls.timeline.mockReset();
  calls.history.mockReset();
  calls.source.mockReset();
  calls.send.mockReset();
  calls.sendSource.mockReset();
  calls.approve.mockReset();
  calls.ordinaryApprove.mockReset();
  calls.ordinaryAnswer.mockReset();
  calls.automaticAttention
    .mockReset()
    .mockResolvedValue({ data: { activeChats: [], runs: [] } });
  calls.activity.mockReset();
  calls.ticketActivity.mockReset();
  mainSubscriptions.clear();
  calls.subscribe
    .mockReset()
    .mockImplementation((topic, resource, observer) => {
      if (topic === "main-conversations")
        mainSubscriptions.set(observer, resource);
      return () => mainSubscriptions.delete(observer);
    });
  calls.answer.mockReset();
  calls.selectFiles.mockReset().mockResolvedValue([]);
  calls.stageAttachment.mockReset();
});
function show(
  source?: string,
  search = "",
  kind: ConversationSubject["subjectType"] = "waker",
  createPartner = false,
) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    },
  });
  seedChatComposerResources(client, "w", "伙伴 A");
  const mainHref = `/chat/main/${kind}/w`;
  const router = createMemoryRouter(
    [
      {
        path: "/chat/main/:subjectType/:subjectId/:conversationId?",
        element: <MainConversationPage />,
      },
      { path: "/wakers/new", element: <WakerCreatePage /> },
    ],
    {
      initialEntries: createPartner
        ? ["/wakers/new"]
        : source
          ? [mainHref, mainHref + "?source=" + source]
          : [mainHref + search],
    },
  );
  const result = render(
    <QueryClientProvider client={client}>
      <ChatComposerProviders>
        <WorkspaceProvider>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </WorkspaceProvider>
      </ChatComposerProviders>
    </QueryClientProvider>,
  );
  return {
    ...result,
    client,
    router,
    back: () =>
      act(async () => {
        await router.navigate(-1);
      }),
  };
}
it("在实际工作台的设置页签切换右栏，并保留聊天草稿和入口焦点", async () => {
  const user = userEvent.setup();
  const { router } = show();
  const layout = screen.getByTestId("chat-page-layout");
  vi.spyOn(layout, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 800),
  );
  const editor = await screen.findByRole("textbox", { name: "输入消息" });
  await user.type(editor, "待发送的主会话草稿");
  const toggle = screen.getByRole("button", { name: "展开伙伴设置" });
  await user.click(toggle);
  const tab = await screen.findByRole("tab", { name: "伙伴设置" });
  expect(tab).toHaveAttribute("aria-selected", "true");
  const dismiss = screen.getByRole("button", { name: "收起伙伴设置" });
  const panel = screen.getByRole("tabpanel");
  const host = screen.getByTestId("chat-right-panel-host");
  expect(host).toHaveAttribute("id", toggle.getAttribute("aria-controls"));
  expect(host).toContainElement(panel);
  expect(host).toHaveClass("shrink-0");
  expect(host).not.toHaveClass("absolute");
  expect(host.previousElementSibling?.tagName).toBe("MAIN");
  const answer = await screen.findByText("发现 A");
  const column = answer.closest<HTMLElement>("[data-chat-message-column]");
  expect(host.previousElementSibling).toContainElement(column);
  expect(column).toHaveClass("w-full", "grid-cols-1");
  expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(editor);
  dismiss.focus();
  await user.keyboard("{Escape}");
  const reopen = screen.getByRole("button", { name: "展开伙伴设置" });
  expect(reopen).toHaveAttribute("aria-expanded", "false");
  await user.click(reopen);
  expect(screen.getByRole("tab", { name: "伙伴设置" })).toBe(tab);
  fireEvent.keyDown(panel, { key: "Escape" });
  const restored = screen.getByRole("button", { name: "展开伙伴设置" });
  expect(restored).toHaveAttribute("aria-expanded", "false");
  expect(restored).toHaveFocus();
  expect(editor).toHaveTextContent("待发送的主会话草稿");
  await user.click(restored);
  await act(async () => {
    await router.navigate("/chat/main/waker/w?record=m1");
  });
  expect(screen.queryByRole("tab", { name: "伙伴设置" })).toBeNull();
  expect(host).toHaveAttribute("aria-hidden", "true");
});

it("伙伴高级设置按当前智能体的能力提供引导", async () => {
  const { client } = show();
  vi.spyOn(
    screen.getByTestId("chat-page-layout"),
    "getBoundingClientRect",
  ).mockReturnValue(new DOMRect(0, 0, 1000, 800));
  const wakerKey = getWakerQueryKey(
    withLocalErrorSurface({ path: { wakerId: "w" } }),
  );
  client.setQueryData(listRuntimesQueryKey(), {
    resources: [
      {
        id: "cursor",
        enabled: true,
        capabilities: { streaming_user_messages: false },
      },
      {
        id: "codex",
        enabled: true,
        capabilities: { streaming_user_messages: true },
      },
    ],
  });
  const partner = {
    id: "w",
    name: "伙伴 A",
    busyInputMode: "steer",
    defaultModel: { runtimeId: "cursor" },
  };
  client.setQueryData(wakerKey, partner);
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: "展开伙伴设置" }));
  await user.click(await screen.findByRole("button", { name: "高级" }));
  const panel = within(screen.getByRole("tabpanel"));
  expect(panel.getByText("排队")).toBeVisible();
  expect(panel.queryByRole("combobox", { name: "忙碌时" })).toBeNull();
  expect(panel.queryByText("引导")).toBeNull();

  act(() => {
    client.setQueryData(wakerKey, {
      ...partner,
      defaultModel: { runtimeId: "codex" },
    });
  });
  expect(
    await panel.findByRole("combobox", { name: "忙碌时" }),
  ).toHaveTextContent("引导");
});

function mainConversationChanged(
  sequence: number,
  kind: ConversationSubject["subjectType"] = "waker",
) {
  const resource = { kind, id: "w" };
  const listeners = [...mainSubscriptions].filter(
    ([, subject]) =>
      subject.kind === resource.kind && subject.id === resource.id,
  );
  if (!listeners.length) throw new Error("主会话没有订阅伙伴的公开状态");
  act(() => {
    for (const [listener] of listeners)
      listener.onEvent({
        protocolVersion: 1,
        epoch: "epoch",
        connectionId: "connection",
        deliverySequence: sequence,
        topic: "main-conversations",
        type: "main-conversations.changed",
        resource,
        eventId: String(sequence),
        payload: {},
      });
  });
}

function mainConversationAnswer(
  sequence: number,
  kind: ConversationSubject["subjectType"],
  payload: {
    id: string;
    conversationId: string;
    workChatId: string;
    executionId: string;
    inputMessageId: string;
    content: string;
  },
) {
  act(() => {
    for (const [listener] of mainSubscriptions)
      listener.onEvent({
        protocolVersion: 1,
        epoch: "epoch",
        connectionId: "connection",
        deliverySequence: sequence,
        topic: "main-conversations",
        type: "main-conversations.answer",
        resource: { kind, id: "w" },
        eventId: "",
        transient: true,
        payload,
      });
  });
}

describe("公开主会话", () => {
  it.each(["waker", "team"] as const)(
    "只呈现当前%s会话和执行的临时答复，并在持久答复到达时接替",
    async (kind) => {
      const source = kind === "team" ? "member-chat" : "default-chat";
      const input = turnInput("preview-input", 1, source);
      const working = {
        messages: [input],
        defaultSource: { id: "default-chat" },
        activeWork: [
          {
            workChatId: source,
            sourceWakerId: kind === "team" ? "member" : "w",
            executionId: "active-execution",
            inputMessageId: input.id,
          },
        ],
      };
      calls.timeline.mockReturnValue(working);
      show(undefined, "", kind);
      expect(await screen.findByText("正在等待回复")).toBeVisible();
      const preview = async (
        sequence: number,
        executionId: string,
        content: string,
        conversationId = "main",
      ) => {
        mainConversationAnswer(sequence, kind, {
          id: "answer",
          conversationId,
          workChatId: source,
          executionId,
          inputMessageId: input.id,
          content,
        });
        await act(async () => {
          await new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          );
        });
      };
      await preview(1, "other-execution", "另一个回合");
      expect(screen.queryByText("另一个回合")).toBeNull();
      await preview(2, "active-execution", "答复正在生成");
      expect(await screen.findByText("答复正在生成")).toBeVisible();
      expect(screen.queryByText("正在等待回复")).toBeNull();
      expect(
        timelineRow("答复正在生成").querySelector("[data-companion-avatar]"),
      ).toHaveAttribute("data-motion", "thinking");
      await preview(3, "other-execution", "过期执行的答复");
      expect(screen.queryByText("过期执行的答复")).toBeNull();
      expect(screen.getByText("答复正在生成")).toBeVisible();
      await preview(
        4,
        "active-execution",
        "同一主体下另一段会话的答复",
        "other-main",
      );
      expect(screen.queryByText("同一主体下另一段会话的答复")).toBeNull();
      expect(screen.getByText("答复正在生成")).toBeVisible();
      calls.timeline.mockReturnValue({
        ...working,
        messages: [
          input,
          { ...turnReply("完整答复", 2, input.id, source), id: "answer" },
        ],
        activeWork: [],
      });
      mainConversationChanged(5, kind);
      expect(await screen.findByText("完整答复")).toBeVisible();
      expect(screen.queryByText("答复正在生成")).toBeNull();
    },
  );

  it("合并历史行的伙伴和来源订阅，临时答复只更新尾部", async () => {
    const groups = messageGroups.mainConversationMessageGroups;
    const visitHistoryRow = vi.fn();
    const grouping = vi.spyOn(messageGroups, "mainConversationMessageGroups");
    grouping.mockImplementation((...args) => {
      const result = groups(...args);
      const rows = new Proxy(result.rows, {
        get(target, property, receiver) {
          if (typeof property === "string" && /^\d+$/.test(property)) {
            const id = target[Number(property)]?.row.id;
            if (id?.startsWith("history-")) visitHistoryRow(id);
          }
          return Reflect.get(target, property, receiver);
        },
      });
      return { ...result, rows };
    });
    try {
      const historySource = "history-work";
      const historyAuthor = "history-author";
      const subject = { subjectType: "team", subjectId: "w" } as const;
      const input = turnInput("待处理的交办", 101, "current-work");
      const history = Array.from({ length: 100 }, (_, index) => ({
        ...turnReply(
          `history-${index}`,
          index + 1,
          "old-input",
          historySource,
          historyAuthor,
        ),
        content:
          index === 0
            ? "历史正文 [结果](./result.md)"
            : `历史正文 ${index + 1}`,
      }));
      calls.source.mockResolvedValue({
        data: {
          chat: { id: historySource, workspaceDirectory: "/work/history" },
        },
      });
      calls.timeline.mockReturnValue({
        messages: [...history, input],
        activeWork: [
          {
            workChatId: input.sourceChatId,
            sourceWakerId: "current-author",
            executionId: "current-execution",
            inputMessageId: input.id,
          },
        ],
      });
      const { client } = show(undefined, "", "team");
      const firstLink = (await screen.findByText("结果")).closest("a");
      await waitFor(() =>
        expect(firstLink).not.toHaveAttribute("aria-disabled", "true"),
      );
      const profile = client.getQueryCache().find({
        queryKey: getWakerQueryKey({ path: { wakerId: historyAuthor } }),
      });
      const source = client.getQueryCache().find({
        queryKey: sourceScopeOptions(subject, historySource).queryKey,
      });
      visitHistoryRow.mockClear();
      for (let index = 1; index <= 3; index++) {
        const content = `临时答复 ${index}`;
        mainConversationAnswer(index, "team", {
          id: "current-answer",
          conversationId: "main",
          workChatId: input.sourceChatId,
          executionId: "current-execution",
          inputMessageId: input.id,
          content,
        });
        expect(await screen.findByText(content)).toBeVisible();
      }
      expect({
        historyRowVisits: visitHistoryRow.mock.calls.length,
        profileObservers: profile?.getObserversCount(),
        sourceObservers: source?.getObserversCount(),
      }).toEqual({
        historyRowVisits: 0,
        profileObservers: 1,
        sourceObservers: 1,
      });
      expect(screen.getByText("结果").closest("a")).toBe(firstLink);
    } finally {
      grouping.mockRestore();
    }
  });

  it.each(["waker", "team", "default"] as const)(
    "%s 的派发跟随原交办，个人收件行紧跟发件",
    async (view) => {
      const user = userEvent.setup();
      const kind = view === "team" ? "team" : "waker";
      const input = {
        ...turnInput("请让伙伴核对发布说明", 1, "root-work"),
        createdAt: 1_000,
      };
      const assignment = {
        ...turnReply("", 2, input.id, "background-work"),
        id: "worker-assignment",
        role: "assignment",
        createdAt: 1_100,
      };
      const replyTo = view === "default" ? input.id : assignment.id;
      const messages = [
        input,
        ...(view === "default" ? [] : [assignment]),
        { ...turnInput("补充一句", 3, "other-work"), createdAt: 2_000 },
        {
          ...turnReply("发起伙伴的进展", 4, replyTo, "background-work"),
          createdAt: 2_500,
        },
        {
          ...turnReply("发起伙伴的总结", 5, replyTo, "background-work"),
          createdAt: 4_000,
        },
        { ...turnInput("下一项工作", 6, "next-work"), createdAt: 5_000 },
      ];
      serveMainHistory(({ query }) => ({
        messages:
          Boolean(query?.defaultConversation) === (view === "default")
            ? messages
            : [],
      }));
      const child = {
        ticketId: "child",
        parentTicketId: "parent",
        sourceMessageId: input.id,
        title: "请核对发布说明",
        state: "completed",
        createdAt: 1_200,
        replyId: "peer-reply",
        replyAt: 3_000,
        executorWakerId: "receiver",
        workChatId: "child-work",
        workSubjectType: "waker",
        workSubjectId: "receiver",
        received: false,
      };
      calls.ticketActivity.mockImplementation(({ query }) =>
        query?.ticketId === child.ticketId
          ? [
              {
                ...child,
                content: "请核对发布说明",
                replyContent: "伙伴回信原文",
              },
            ]
          : query?.rootMessageId?.includes(input.id)
            ? [
                child,
                {
                  ...child,
                  ticketId: "received",
                  title: "不可插入主会话的受托工作",
                  received: true,
                },
                {
                  ...child,
                  ticketId: "other-child",
                  sourceMessageId: "other-root",
                },
                ...(kind === "waker"
                  ? [
                      {
                        ...child,
                        ticketId: "nested",
                        senderWakerId: "receiver",
                      },
                    ]
                  : []),
              ]
            : [],
      );
      calls.source.mockResolvedValue({
        data: { chat: { id: "child-work", wakerId: "receiver" } },
      });
      const { client, router } = show(
        undefined,
        view === "default" ? "?default=1" : "",
        kind,
      );
      act(() => {
        client.setQueryData(
          listWakersQueryKey({ query: { pageNum: 1, pageSize: 100 } }),
          { resources: [{ id: "receiver", name: "接手伙伴" }] },
        );
      });
      expect(
        await screen.findByRole("link", { name: "打开接手伙伴的会话" }),
      ).toHaveAttribute("href", "/chat/main/waker/receiver");
      expect(
        screen.getAllByText(kind === "waker" ? "发送消息给" : "委派给"),
      ).toHaveLength(1);
      expect(screen.queryByText("请核对发布说明")).not.toBeInTheDocument();
      await user.click(
        screen.getByRole("button", {
          name:
            kind === "waker"
              ? "展开给接手伙伴的消息"
              : "展开与接手伙伴的委派消息",
        }),
      );
      expect(await screen.findByText("请核对发布说明")).toBeVisible();
      expect(screen.queryByText("不可插入主会话的受托工作")).toBeNull();
      const receipt = screen.queryByText(/^收到\s+的消息$/);
      if (kind === "team") {
        expect(receipt).toBeNull();
        expect(screen.getByText("已完成")).toBeVisible();
        return;
      }
      if (!receipt) throw new Error("Missing partner reply");
      const avatar = within(receipt).getByRole("link", {
        name: "打开接手伙伴的主会话",
      });
      expect(avatar).toHaveAttribute("href", "/chat/main/waker/receiver");
      expect(avatar.querySelector("[data-companion-avatar]")).toBeVisible();
      expect(within(receipt).queryByRole("button")).toBeNull();
      expect(
        screen.getByText("发送消息给").compareDocumentPosition(receipt),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(
        receipt.compareDocumentPosition(screen.getByText("补充一句")),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      const originalLocation = router.state.location;
      const name = within(receipt).getByText("接手伙伴");
      const identity = name.closest("[data-avatar-hover]");
      expect(identity).toBe(avatar.closest("[data-avatar-hover]"));
      const sent = screen.getByRole("link", { name: "打开接手伙伴的会话" });
      for (const chip of [sent, identity])
        expect(chip).toHaveClass(
          "h-button-sm",
          "rounded-control",
          "hover:bg-(--companion-hover-surface)",
        );
      expect(name.closest("a")).toBeNull();
      await user.click(name);
      expect(router.state.location).toBe(originalLocation);
      expect(screen.queryByText("伙伴回信原文")).not.toBeInTheDocument();
      await user.click(avatar);
      expect(router.state.location).toMatchObject({
        pathname: "/chat/main/waker/receiver",
        search: "",
      });
    },
  );

  it("个人派工沿用等待头像，委派入口出现后仍由当前伙伴继续等待", async () => {
    const input = turnInput("请接手伙伴核对", 1, "default-work");
    const assignment = {
      ...turnReply("", 2, input.id, "worker"),
      id: "worker-assignment",
      role: "assignment",
    };
    const working = {
      messages: [input, assignment],
      waitingReplyInputIds: [assignment.id],
    };
    calls.timeline.mockReturnValue(working);
    const { client } = show();
    client.setQueryData(
      listWakersQueryKey({ query: { pageNum: 1, pageSize: 100 } }),
      { resources: [{ id: "receiver", name: "接手伙伴" }] },
    );
    const waiting = await screen.findByText("正在等待回复");
    expect(screen.queryByRole("button", { name: "打开会话" })).toBeNull();
    expect(
      waiting
        .closest("[data-chat-message-column]")
        ?.querySelector('[data-message-id="worker-assignment"]'),
    ).toBeNull();
    expect(screen.queryByText("委派给")).toBeNull();
    expect(screen.queryByText("发送消息给")).toBeNull();

    const child = {
      ticketId: "child",
      parentTicketId: "parent",
      sourceMessageId: input.id,
      state: "running",
      executorWakerId: "receiver",
      workChatId: "child-work",
      workSubjectType: "waker",
      workSubjectId: "receiver",
    };
    calls.ticketActivity.mockReturnValue([child]);
    mainConversationChanged(1);
    const link = await screen.findByRole("link", {
      name: "打开接手伙伴的会话",
    });
    expect(link).toHaveAttribute("href", "/chat/main/waker/receiver");
    expect(link.querySelector("[data-companion-avatar]")).toHaveAttribute(
      "data-motion",
      "thinking",
    );
    expect(screen.getByText("正在等待回复")).toBe(waiting);

    const acknowledgment = turnReply(
      "已派出任务，结果会发到这里",
      3,
      input.id,
      input.sourceChatId,
    );
    calls.timeline.mockReturnValue({
      ...working,
      messages: [...working.messages, acknowledgment],
    });
    mainConversationChanged(2);
    await screen.findByText(acknowledgment.content);
    const avatar = timelineRow(acknowledgment.id).querySelector(
      "[data-companion-avatar]",
    );
    expect(avatar).toHaveAttribute("data-activity", "working");
    expect(screen.queryByText("正在等待回复")).toBeNull();

    calls.ticketActivity.mockReturnValue([
      { ...child, state: "completed", replyId: "receipt", replyAt: 5_000 },
    ]);
    mainConversationChanged(3);
    const receipt = await screen.findByText(/^收到\s+的消息$/);
    expect(receipt).toBeVisible();
    expect(avatar).toHaveAttribute("data-activity", "working");

    calls.timeline.mockReturnValue({
      messages: [
        input,
        assignment,
        acknowledgment,
        turnReply("接手伙伴已回件", 4, input.id, "worker"),
      ],
    });
    mainConversationChanged(4);
    const answer = await screen.findByText("接手伙伴已回件");
    expect(answer).toBeVisible();
    expect(screen.getByText(/^收到\s+的消息$/)).toBe(receipt);
    expect(receipt.compareDocumentPosition(answer)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    expect(screen.queryByText("正在等待回复")).toBeNull();
    expect(avatar).toHaveAttribute("data-activity", "idle");
  });

  it.each([
    ["waker", true],
    ["waker", false],
    ["team", true],
  ] as const)(
    "%s 的历史跨伙伴回件跟随原发件（有工单回执 %s）",
    async (kind, hasActivityReply) => {
      const input = turnInput("请 Lumi 介绍自己", 1);
      const assignment = {
        ...turnReply("", 2, input.id, "worker"),
        id: "legacy-assignment",
        role: "assignment",
      };
      const reply = {
        ...turnReply("你好，我是 Lumi。", 3, assignment.id, "receiver-work"),
        id: "legacy-lumi-reply",
        sourceWakerId: "receiver",
        sourceReadOnly: true,
      };
      const nextReply = turnReply(
        "这是同一轮的后续答复。",
        4,
        reply.replyToMessageId,
      );
      calls.timeline.mockReturnValue({
        messages: [input, assignment, reply, nextReply],
      });
      calls.ticketActivity.mockReturnValue([
        {
          ticketId: "legacy-child",
          parentTicketId: "legacy-parent",
          sourceMessageId: input.id,
          executorWakerId: "receiver",
          replyId: hasActivityReply ? reply.id : undefined,
          replyAt: hasActivityReply ? 3_000 : undefined,
        },
      ]);
      const { client } = show(undefined, "", kind);
      client.setQueryData(
        listWakersQueryKey({ query: { pageNum: 1, pageSize: 100 } }),
        { resources: [{ id: "receiver", name: "Lumi" }] },
      );
      client.setQueryData(getWakerQueryKey({ path: { wakerId: "w" } }), {
        id: "w",
        name: "伙伴 A",
        avatar: "bloub:plush:hexagone:curieux:145321",
      });
      client.setQueryData(getWakerQueryKey({ path: { wakerId: "receiver" } }), {
        id: "receiver",
        name: "Lumi",
        avatar: "bloub:balloon:cercle:neutre:145321",
      });
      const text = kind === "waker" ? `Lumi: ${reply.content}` : reply.content;
      await screen.findByText(text);
      const answer = timelineRow(text);
      expect(
        await within(answer).findByText(kind === "waker" ? "伙伴 A" : "Lumi"),
      ).toBeVisible();
      expect(
        within(answer).getByText(text).closest("[data-chat-message-bubble]"),
      ).toBeVisible();
      expect(answer.querySelector("[data-companion-avatar]")).toHaveAttribute(
        "data-material",
        kind === "waker" ? "plush" : "balloon",
      );
      if (kind === "waker") {
        const sent = await screen.findByText("发送消息给");
        const receipt = screen.getByText(/^收到\s+的消息$/);
        expect(receipt).toHaveTextContent("收到 Lumi 的消息");
        expect(sent.compareDocumentPosition(receipt)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
        expect(receipt.compareDocumentPosition(answer)).toBe(
          Node.DOCUMENT_POSITION_FOLLOWING,
        );
        expect(
          within(receipt).getByRole("link", { name: "打开Lumi的主会话" }),
        ).toHaveAttribute("href", "/chat/main/waker/receiver");
      } else {
        expect(screen.queryByText(/^收到\s+的消息$/)).toBeNull();
      }
    },
  );

  it("原发件尚未加载时，历史收件行仍避开连续答复的中间", async () => {
    const first = {
      ...turnReply("历史回件", 1, "old-input", "lumi-work", "lumi"),
      sourceReadOnly: true,
    };
    const next = turnReply("后续答复", 2, "old-input", "lumi-work", "lumi");
    calls.timeline.mockReturnValue({ messages: [first, next] });
    show();

    const answer = await screen.findByText(next.content);
    const receipt = screen.getByText(/^收到\s+的消息$/);
    expect(answer.compareDocumentPosition(receipt)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("团队成员的待回复彼此独立，提问完成后保留发起伙伴和时间线位置", async () => {
    const memberIds = ["lumi", "xiaodou", "nova"];
    const inputs = memberIds.map((id, index) => ({
      ...turnInput(`交给 ${id}`, index + 1, `work-${id}`),
      memberWakerId: id,
      createdAt: 1_000 + index * 1_000,
    }));
    const [lumi, xiaodou] = inputs;
    if (!lumi || !xiaodou) throw new Error("缺少团队交办");
    const activeWork = inputs.map((row) => ({
      workChatId: row.sourceChatId,
      executionId: `execution-${row.memberWakerId}`,
      inputMessageId: row.id,
      sourceWakerId: row.memberWakerId,
      hasPublicReply: false,
    }));
    const finding = {
      ...turnReply("Lumi 已发言", 4, lumi.id, lumi.sourceChatId, "lumi"),
      createdAt: 4_000,
    };
    const question = {
      workChatId: xiaodou.sourceChatId,
      inputMessageId: xiaodou.id,
      sourceWakerId: "xiaodou",
      executionId: "execution-xiaodou",
      elicitationId: "weather-choice",
      requestedAt: 5_000,
      mode: "form",
      message: "今天查哪个城市？",
      requestedSchema: {
        type: "object",
        required: ["city"],
        properties: { city: { type: "string", title: "城市" } },
      },
    };
    const queued = inputs.map((row) => ({
      id: row.id,
      fromMain: true,
      content: row.content,
      workChatId: row.sourceChatId,
      memberWakerId: row.memberWakerId,
    }));
    calls.timeline.mockReturnValue({ messages: inputs, pendingInputs: queued });
    const { client } = show(undefined, "", "team");
    for (const [id, name] of [
      ["lumi", "Lumi"],
      ["xiaodou", "小豆"],
      ["nova", "Nova"],
    ] as const) {
      client.setQueryData(getWakerQueryKey({ path: { wakerId: id } }), {
        id,
        name,
      });
    }
    const waits = () => screen.getAllByText("正在等待回复");
    await waitFor(() => expect(waits()).toHaveLength(3));
    calls.timeline.mockReturnValue({
      messages: inputs,
      pendingInputs: queued.slice(1),
      activeWork: activeWork.slice(0, 1),
    });
    mainConversationChanged(1, "team");
    await waitFor(() =>
      expect(waits()[0]?.closest("[data-role=assistant]")).toContainElement(
        waitActions()[0] ?? null,
      ),
    );
    expect(waits()).toHaveLength(3);
    calls.timeline.mockReturnValue({ messages: inputs, activeWork });
    mainConversationChanged(2, "team");
    await waitFor(() => expect(waitActions()).toHaveLength(3));
    expect(waits()).toHaveLength(3);

    const xiaodouActive = { ...activeWork[1], waitingElicitation: true };
    calls.source.mockImplementation(async ({ path }) => ({
      data: {
        chat: {
          id: path.workChatId,
          activeExecutionId: question.executionId,
          pendingElicitations: [question],
        },
        resources: [],
      },
    }));
    calls.timeline.mockReturnValue({
      messages: [...inputs, finding],
      activeWork: [xiaodouActive, ...activeWork.slice(2)],
      teamQuestions: [question],
    });
    mainConversationChanged(3, "team");
    const field = await screen.findByRole("textbox", { name: "城市" });
    await waitFor(() => expect(field).toBeEnabled());
    const card = field.closest<HTMLElement>("[data-chat-interaction-id]");
    if (!card) throw new Error("缺少结构化问答");
    expect(card.parentElement).toHaveClass(
      "grid",
      "grid-cols-[minmax(0,1fr)_auto]",
    );
    const questionRow = card.closest<HTMLElement>("[data-role=assistant]");
    if (!questionRow) throw new Error("缺少发起伙伴");
    expect(within(questionRow).getByText("小豆")).toBeVisible();
    expect(
      timelineRow(finding.content).compareDocumentPosition(questionRow),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(waits()).toHaveLength(1);
    const waitingRow = waits()[0]?.closest<HTMLElement>(
      "[data-role=assistant]",
    );
    if (!waitingRow) throw new Error("缺少第三位伙伴的等待行");
    const waitingName = within(waitingRow).getByText("Nova");
    expect(waitingName).toBeVisible();
    expect(waitingName).toHaveClass("truncate");
    expect(waitingName).toHaveAttribute("title", "Nova");
    expect(waitingName.parentElement).toHaveClass(
      "grid",
      "grid-cols-[minmax(0,1fr)_max-content]",
      "items-center",
    );
    expect(waitingName.nextElementSibling).toContainElement(
      within(waitingRow).getByRole("status"),
    );

    calls.answer.mockImplementation(async () => {
      calls.timeline.mockReturnValue({
        messages: [
          ...inputs,
          finding,
          {
            ...turnReply(
              "小豆的天气答复",
              5,
              xiaodou.id,
              xiaodou.sourceChatId,
              "xiaodou",
            ),
            createdAt: 6_000,
          },
        ],
        activeWork: activeWork.slice(2),
        teamQuestions: [
          { ...question, result: "accepted", answers: { city: "成都" } },
        ],
      });
      return { data: {} };
    });
    const user = userEvent.setup();
    await user.type(field, "成都{enter}");
    const reply = await within(card).findByText("成都");
    expect(reply.closest("[data-chat-message-bubble]")).toHaveClass(
      "bg-user-message-background",
    );
    const caption = within(card).getByText("已回答：城市");
    expect(caption).toHaveAttribute("title", question.message);
    expect(caption.closest("[data-chat-message-bubble]")).toBeNull();
    expect(reply.closest("[data-chat-message-bubble]")).toHaveTextContent(
      /^成都$/,
    );
    expect(within(card).queryByText(question.message)).toBeNull();
    expect(within(card).queryByText("A")).toBeNull();
    expect(calls.answer).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: expect.objectContaining({
          subjectType: "team",
          workChatId: xiaodou.sourceChatId,
          elicitationId: question.elicitationId,
        }),
      }),
    );
    expect(within(questionRow).getByText("小豆")).toBeVisible();
    expect(
      timelineRow(finding.content).compareDocumentPosition(questionRow),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(
      questionRow.compareDocumentPosition(timelineRow("小豆的天气答复")),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(waits()).toHaveLength(1);
  });

  it("伙伴菜单从对应工作回合分支，并按公开消息标记未读", async () => {
    const user = userEvent.setup();
    const input = turnInput("检查故障", 1, "test-work");
    const result = {
      ...turnReply("已定位故障", 2, input.id, "test-work"),
      forkExecutionId: "source-execution",
      readable: true,
    };
    calls.timeline.mockReturnValue({ messages: [input, result] });
    calls.readState.mockResolvedValue({
      data: {
        complete: true,
        conversationId: "main",
        unreadGeneration: 4,
        throughSequence: 0,
        holdUnread: false,
      },
    });
    calls.markUnread.mockResolvedValue({ data: {} });
    calls.fork.mockResolvedValue({ data: {} });
    show();
    await screen.findByText(result.content);
    const trigger = within(timelineRow(result.id)).getByRole("button", {
      name: "更多操作",
    });
    await user.click(trigger);
    await user.click(
      await screen.findByRole("menuitem", { name: "从此处标为未读" }),
    );
    await waitFor(() => {
      expect(calls.markUnread).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { subjectType: "waker", subjectId: "w" },
          body: { fromMessageID: result.id, observedUnreadGeneration: 4 },
        }),
      );
    });
    await user.click(trigger);
    await user.click(
      await screen.findByRole("menuitem", { name: "从这里分支" }),
    );
    expect(calls.fork).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { chatId: "test-work" },
        body: {
          executionId: "source-execution",
          clientRequestId: expect.any(String),
        },
      }),
    );
  });
  it("伙伴发言的菜单可以删除公开消息，已有交办仍留在主会话", async () => {
    const user = userEvent.setup();
    const input = turnInput("交办原话", 1);
    const result = turnReply("需要移除的结果", 2, input.id);
    calls.timeline.mockReturnValue({ messages: [input, result] });
    calls.removeMessage.mockImplementationOnce(async () => {
      calls.timeline.mockReturnValue({ messages: [input] });
      return { data: { success: true } };
    });
    show();
    await screen.findByText(result.content);
    expect(
      within(timelineRow(result.id)).getByRole("button", { name: "回复" }),
    ).toBeVisible();
    await user.click(
      within(timelineRow(result.id)).getByRole("button", { name: "更多操作" }),
    );
    const menu = screen.getByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: "回复" })).toBeNull();
    expect(
      within(timelineRow(result.id)).getByRole("button", { name: "复制消息" }),
    ).toBeVisible();
    expect(
      within(menu).queryByRole("menuitem", { name: "复制消息" }),
    ).toBeNull();
    await user.click(within(menu).getByRole("menuitem", { name: "删除" }));
    const confirmation = screen.getByRole("dialog", { name: "删除消息？" });
    expect(calls.removeMessage).not.toHaveBeenCalled();
    await user.click(
      within(confirmation).getByRole("button", { name: "删除" }),
    );
    await waitFor(() => expect(screen.queryByText(result.content)).toBeNull());
    expect(screen.getByText(input.content)).toBeInTheDocument();
    expect(calls.removeMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { subjectType: "waker", subjectId: "w", messageId: result.id },
      }),
    );
  });
  it("交办已有公开答复时保留复制和回复，通过消息菜单进入工作记录", async () => {
    calls.extra.mockReturnValue([
      {
        id: "my-message",
        sequence: 4,
        role: "user",
        content: "哈哈哈",
        sourceChatId: "work-alone",
        sourceWakerId: "w",
      },
      turnReply("公开结果", 5, "my-message", "work-alone"),
      turnInput("另一个项目没有公开回复", 6, "other-work"),
    ]);
    show();
    const text = await screen.findByText("哈哈哈");
    const row = text.closest<HTMLElement>("[data-message-id]");
    if (!row) throw Error("缺少用户消息");
    expect(
      within(row).getByRole("button", { name: "回复" }),
    ).toBeInTheDocument();
    const menu = openMessageMenu(row);
    expect(within(row).getByRole("button", { name: "复制消息" })).toBeVisible();
    expect(
      within(menu).queryByRole("menuitem", { name: "打开会话" }),
    ).toBeNull();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(sourceItem(timelineRow("公开结果"))).toBeVisible();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(
      within(
        openMessageMenu(timelineRow("另一个项目没有公开回复")),
      ).queryByRole("menuitem", { name: "打开会话" }),
    ).toBeNull();
  });
  it("冷读旧交办时，复制图标在更多菜单之前，菜单只提供删除", async () => {
    const user = userEvent.setup();
    const workChatId = "silent-work";
    const input = turnInput("请检查临时目录", 1, workChatId);
    calls.timeline.mockReturnValue({ messages: [input] });

    show();
    await screen.findByText(input.content);
    const row = timelineRow(input.id);
    const action = within(row).getByRole("button", {
      name: "更多操作",
    });
    expect(action).toHaveTextContent(/^$/);
    expect(action.querySelector("svg")).toBeInTheDocument();
    const messageColumn = row.querySelector(
      "[data-chat-message-bubble]",
    )?.parentElement;
    const actions = messageColumn?.nextElementSibling;
    expect(messageColumn).toHaveClass("min-w-0", "max-w-[78%]");
    expect(actions).toHaveClass(
      "order-first",
      "opacity-0",
      "group-hover/user-message:opacity-100",
      "group-focus-within/user-message:opacity-100",
      "[@media(hover:none)]:opacity-100",
    );
    expect(actions).toContainElement(action);
    expect(actions).toContainElement(
      within(row).getByRole("button", { name: "回复" }),
    );
    expect(calls.source).not.toHaveBeenCalled();

    const copy = within(row).getByRole("button", { name: "复制消息" });
    within(row).getByRole("button", { name: "回复" }).focus();
    await user.tab();
    expect(copy).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(await navigator.clipboard.readText()).toBe(input.content);
    await user.tab();
    expect(action).toHaveFocus();
    await user.keyboard("{Enter}");
    const menu = within(await screen.findByRole("menu"));
    const items = menu.getAllByRole("menuitem");
    expect(items).toEqual([menu.getByRole("menuitem", { name: "删除" })]);
    expect(calls.source).not.toHaveBeenCalled();
  });
  it("同一来源的工作会话入口只出现在伙伴答复旁", async () => {
    const earlier = turnInput("上次交办", 1);
    const replied = turnReply("上次公开答复", 2, earlier.id);
    const failed = {
      ...turnInput("失败的旧交办", 3),
      sourceWakerId: "w",
      failureCode: "RuntimeQuotaExhausted",
    };
    const latest = turnInput("这次只有交办", 4);
    calls.timeline.mockReturnValue({
      messages: [earlier, replied, failed, latest],
    });
    show();

    await screen.findByText(latest.content);
    for (const input of [earlier, failed, latest]) {
      const menu = openMessageMenu(timelineRow(input.id));
      expect(
        within(menu).queryByRole("menuitem", {
          name: "打开会话",
        }),
      ).toBeNull();
      fireEvent.keyDown(menu, { key: "Escape" });
    }
    expect(sourceItem(timelineRow(replied.id))).toBeVisible();
  });
  it("首次公开发言前失败在输入框显示，打开原工作链接后可以续聊", async () => {
    const user = userEvent.setup();
    const workChatId = "failed-work";
    const input = turnInput("检查执行环境", 1, workChatId);
    calls.timeline.mockReturnValue({ messages: [input] });
    calls.activity.mockReturnValue([
      {
        workChatId,
        sourceWakerId: "w",
        executionId: "first-run",
        inputMessageId: input.id,
        hasPublicReply: false,
      },
    ]);
    const view = show();
    expect(await screen.findByText(input.content)).toBeVisible();
    expect(screen.getByText("正在等待回复")).toBeVisible();
    expect(waitActions()).toHaveLength(1);

    calls.activity.mockReturnValue([]);
    calls.timeline.mockReturnValue({
      messages: [
        { ...input, sourceWakerId: "w", failureCode: "RuntimeQuotaExhausted" },
      ],
    });
    mainConversationChanged(1);
    const reason =
      "当前账号的模型额度已用尽。请等额度恢复，或在模型菜单中切换到仍有额度的账号再试。";
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent(reason);
    expect(error.closest("[data-chat-composer-frame]")).toBeInTheDocument();
    expect(screen.queryByText("正在等待回复")).toBeNull();

    view.unmount();
    const { container, router } = show();
    expect(await screen.findByRole("alert")).toHaveTextContent(reason);
    expect(screen.getAllByText(reason)).toHaveLength(1);
    expect(container.querySelectorAll("[data-message-id]")).toHaveLength(1);
    calls.source.mockResolvedValue({
      data: {
        chat: { ...work, id: workChatId, lastEndedExecutionStatus: "failed" },
        resources: [],
      },
    });
    await act(() =>
      router.navigate(
        `?source=${workChatId}&message=${encodeURIComponent(input.id)}`,
      ),
    );
    const editor = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(editor, "继续这次检查");
    calls.sendSource.mockResolvedValue({ data: { executionId: "next-run" } });
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(calls.sendSource.mock.lastCall?.[0]).toMatchObject({
        path: { ...workPath, workChatId },
        body: { text: "继续这次检查" },
      }),
    );
    expect(calls.send).not.toHaveBeenCalled();
  });
  it("新交办不绑定当前目录，公开结果文件仍按消息的来源目录打开", async () => {
    const user = userEvent.setup();
    calls.send.mockClear().mockResolvedValue({
      data: {
        message: { id: "pub", sourceChatId: "source-a" },
        executionId: "run-pub",
      },
    });
    calls.extra.mockReturnValue([
      {
        id: "pub-file",
        sequence: 3,
        role: "assistant",
        content: "[结果](./report.md)",
        sourceChatId: "source-a",
        sourceWakerId: "w",
      },
    ]);
    calls.source.mockResolvedValue({
      data: {
        chat: { id: "source-a", workspaceDirectory: "/project/a" },
        resources: [],
      },
    });
    calls.resolveFile.mockResolvedValue({
      status: "resolved",
      canonicalPath: "/project/a/report.md",
      workspaceRoot: "/project/a",
      sourceRoots: [],
    });
    show();
    const result = await screen.findByRole("link", { name: "结果" });
    const model = await screen.findByRole("button", {
      name: "选择模型 · GPT-5",
    });
    const add = screen.getByRole("button", { name: "添加附件" });
    const permission = screen.getByRole("button", {
      name: "执行权限：完全访问",
    });
    const sendButton = screen.getByRole("button", { name: "发送消息" });
    expect(add).toBeEnabled();
    expect(permission).toBeEnabled();
    expect(add.closest(".ui-ccc__group")).toContainElement(permission);
    expect(model.closest(".ui-ccc__group--end")).toContainElement(sendButton);
    expect(screen.queryByTestId("composer-workspace-control")).toBeNull();
    expect(screen.queryByRole("button", { name: "连接应用" })).toBeNull();
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      "检查同名文件",
    );
    await waitFor(() => expect(sendButton).toBeEnabled());
    await user.click(sendButton);
    await waitFor(() => expect(calls.send).toHaveBeenCalledOnce());
    const body = calls.send.mock.calls.at(-1)?.[0].body;
    expect(body).toMatchObject({ message: { text: "检查同名文件" } });
    expect(body).not.toHaveProperty("projectId");
    expect(body).not.toHaveProperty("workingDirectory");
    fireEvent.click(result);
    await waitFor(() =>
      expect(calls.resolveFile).toHaveBeenCalledWith(
        "source-a",
        "./report.md",
        "/project/a",
      ),
    );
    expect(await screen.findByText(/source-a \/project\/a/)).toBeVisible();
    calls.extra.mockReset();
  });
  it("公开上传原件与同名项目文件分别按各自真实目录在右侧打开", async () => {
    const user = userEvent.setup();
    const path = "attachments/sent/capture.png";
    const projectRoot = "/project/a";
    const attachmentRoot = "/private/work-a/attachments";
    calls.extra.mockReturnValue([
      {
        id: "uploaded",
        sequence: 3,
        role: "user",
        content: "请核对附件\n\ncapture.png",
        inputContent: "请核对附件",
        attachments: [{ name: "capture.png", path, managed: true }],
        sourceChatId: "work-a",
      },
      {
        id: "project-file",
        sequence: 4,
        role: "assistant",
        content: `另有 [同名项目文件](./${path}) 可以比较。`,
        sourceChatId: "work-a",
        sourceWakerId: "w",
      },
    ]);
    calls.source.mockResolvedValue({
      data: {
        chat: { id: "work-a", workspaceDirectory: projectRoot },
        resources: [],
      },
    });
    calls.resolveFile.mockImplementation(
      async (_chatId, _path, baseDirectory) =>
        baseDirectory === ""
          ? {
              status: "resolved",
              canonicalPath: `${attachmentRoot}/sent/capture.png`,
              workspaceRoot: attachmentRoot,
              sourceRoots: [attachmentRoot],
            }
          : {
              status: "resolved",
              canonicalPath: `${projectRoot}/${path}`,
              workspaceRoot: projectRoot,
              sourceRoots: [attachmentRoot],
            },
    );
    show();
    await user.click(
      await screen.findByRole(
        "button",
        { name: "capture.png" },
        { timeout: 5000 },
      ),
    );
    expect(calls.resolveFile).toHaveBeenCalledWith("work-a", path, "");
    expect(
      await screen.findByText(`work-a ${attachmentRoot} sent/capture.png`),
    ).toBeVisible();
    expect(screen.getByText("请核对附件")).toBeVisible();
    const projectLink = screen.getByRole("link", { name: "同名项目文件" });
    await user.click(projectLink);
    expect(calls.resolveFile).toHaveBeenCalledWith(
      "work-a",
      `./${path}`,
      projectRoot,
    );
    expect(
      await screen.findByText(`work-a ${projectRoot} ${path}`),
    ).toBeVisible();
  });
  it.each(["主会话", "来源记录"])(
    "%s 输入框直接发送选中的图片附件",
    async (view) => {
      const user = userEvent.setup();
      const path = "/tmp/main-conversation-capture.png";
      calls.selectFiles.mockResolvedValue([path]);
      calls.send.mockResolvedValue({ data: { executionId: "new-execution" } });
      calls.sendSource.mockResolvedValue({
        data: { executionId: "source-execution" },
      });
      calls.source.mockResolvedValue({
        data: {
          chat: {
            id: "work-alone",
            workspaceDirectory: "/project/a",
            wakerId: "w",
          },
          resources: [],
        },
      });
      const source = view === "来源记录";
      show(source ? "work-alone" : undefined);
      const attachment = await screen.findByRole("button", {
        name: "添加附件",
      });
      await user.click(attachment);
      await user.click(screen.getByRole("menuitem", { name: "选择文件" }));
      expect(
        await screen.findByText("main-conversation-capture.png"),
      ).toBeVisible();
      const send = screen.getByRole("button", { name: "发送消息" });
      await waitFor(() => expect(send).toBeEnabled());
      await user.click(send);
      const request = source ? calls.sendSource : calls.send;
      await waitFor(() => expect(request).toHaveBeenCalledOnce());
      const body = request.mock.calls[0]?.[0].body;
      expect(source ? body : body.message).toMatchObject({
        attachmentOnly: true,
        attachments: [{ sourcePath: path }],
      });
    },
  );
  it.each([
    { view: "主会话", code: "RuntimeSessionStartFailed", reply: "发现 A" },
    {
      view: "来源记录",
      code: "RuntimeSessionRestoreFailed",
      reply: "来源答复",
    },
    {
      view: "主会话",
      code: "RuntimeSessionPreparationTimeout",
      status: 408,
      reply: "发现 A",
    },
  ])(
    "$view 会话准备失败时可从原样重试返回编辑",
    async ({ view, code, reply, status = 500 }) => {
      const user = userEvent.setup();
      const source = view === "来源记录";
      const path = "/tmp/recover-composer.png";
      calls.selectFiles.mockResolvedValue([path]);
      calls.source.mockImplementation(async ({ path }) => ({
        data: {
          chat: { id: path.workChatId, wakerId: "w" },
          resources: [
            {
              id: "source-answer",
              role: "assistant",
              status: "completed",
              createdSequence: 1,
              displayParts: [{ type: "text", text: "来源答复" }],
            },
          ],
        },
      }));
      const request = source ? calls.sendSource : calls.send;
      const failure = new ApiError("private diagnostic", code, status);
      request
        .mockRejectedValueOnce(failure)
        .mockRejectedValueOnce(failure)
        .mockResolvedValue({ data: { executionId: "updated-attempt" } });
      show(source ? "work-alone" : undefined);
      const row = (await screen.findByText(reply)).closest("[data-message-id]");
      if (!(row instanceof HTMLElement)) throw Error("缺少可回复的消息");
      await user.click(within(row).getByRole("button", { name: "回复" }));
      await user.click(screen.getByRole("button", { name: "添加附件" }));
      await user.click(screen.getByRole("menuitem", { name: "选择文件" }));
      expect(await screen.findByText("recover-composer.png")).toBeVisible();
      const editor = screen.getByRole("textbox", { name: "输入消息" });
      await user.type(editor, "继续核对这张图");
      const send = screen.getByRole("button", { name: "发送消息" });
      await waitFor(() => expect(send).toBeEnabled());
      await user.click(send);

      const edit = await screen.findByRole("button", { name: "返回编辑" });
      await user.click(screen.getByRole("button", { name: "重试原发送" }));
      await waitFor(() => expect(request).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(edit).toBeEnabled());
      const original = request.mock.calls[0]?.[0].body;
      expect(request.mock.calls[1]?.[0].body).toEqual(original);
      await user.click(edit);

      await waitFor(() => expect(editor).toHaveTextContent("继续核对这张图"));
      expect(editor).toHaveAttribute("contenteditable", "true");
      expect(await screen.findByText("recover-composer.png")).toBeVisible();
      expect(screen.getByRole("button", { name: "移除回复" })).toBeVisible();
      expect(screen.queryByRole("button", { name: "重试原发送" })).toBeNull();
      const permission = await screen.findByRole("button", {
        name: "执行权限：默认权限",
      });
      await user.click(permission);
      await user.click(screen.getByRole("option", { name: /完全访问/ }));
      await user.type(editor, "并记录结果");
      await waitFor(() => expect(send).toBeEnabled());
      await user.click(send);

      await waitFor(() => expect(request).toHaveBeenCalledTimes(3));
      const updated = request.mock.calls[2]?.[0].body;
      expect(updated.submissionId).not.toBe(original.submissionId);
      expect(updated.replyToMessageId).toBe(source ? "source-answer" : "m1");
      expect(source ? updated : updated.message).toMatchObject({
        text: expect.stringContaining("并记录结果"),
        permissionLevel: "full-access",
        attachments: [{ sourcePath: path }],
      });
    },
  );
  it("从工作记录的地址读取原交办，呈现该工作本次失败", async () => {
    calls.source.mockResolvedValue({
      data: {
        chat: {
          id: "work-alone",
          wakerId: "w",
          lastEndedExecutionStatus: "failed",
        },
        resources: [
          {
            id: "input",
            role: "user",
            content: "先检查仓库",
            createdSequence: 1,
          },
          {
            id: "failed",
            role: "assistant",
            status: "failed",
            createdSequence: 2,
            errorMessage: "实际工作失败",
            errorMessageSource: "public",
          },
        ],
      },
    });
    const { back } = show("work-alone");
    expect(await screen.findByRole("alert")).toHaveTextContent("实际工作失败");
    expect(calls.source.mock.calls.at(-1)?.[0].path.workChatId).toBe(
      "work-alone",
    );
    await back();
    expect(screen.queryByText("实际工作失败")).toBeNull();
  });
  it("查看来源时不订阅输入资源目录，聚焦编辑器后订阅当前伙伴目录", async () => {
    calls.source.mockResolvedValue({
      data: {
        chat: { id: "work-alone", wakerId: "w" },
        privateContinuation: true,
        resources: [],
      },
    });
    const { client, container } = show("work-alone");
    const editor = await screen.findByRole("textbox", { name: "输入消息" });
    expect(container.querySelectorAll("[data-chat-composer]")).toHaveLength(1);
    const options = { path: { wakerId: "w" } };
    const keys = [
      listWakerPluginReferencesQueryKey(options),
      listWakerSkillsQueryKey(options),
      listWakerConnectorsQueryKey(options),
    ];
    const activeCatalogs = () =>
      keys.filter((queryKey) =>
        client.getQueryCache().find({ queryKey, exact: true })?.isActive(),
      );
    expect(activeCatalogs()).toHaveLength(0);
    act(() => editor.focus());
    await waitFor(() => expect(activeCatalogs()).toHaveLength(keys.length));
  });
  it("在来源工作记录中继续使用聊天输入，沿原工作范围发送", async () => {
    const user = userEvent.setup();
    calls.source.mockResolvedValue({
      data: {
        chat: {
          id: "work-alone",
          wakerId: "w",
          workspaceDirectory: "/project/a",
        },
        resources: [],
      },
    });
    let acknowledge = () => {};
    const receipt = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    calls.sendSource.mockImplementation(async () => {
      await receipt;
      return { data: { execution: { id: "source-run" } } };
    });
    const { back } = show("work-alone");
    const editor = await screen.findByRole("textbox", { name: "输入消息" });
    expect(editor).toHaveAttribute("contenteditable", "true");
    await user.type(editor, "只跟进这次工作");
    const send = screen.getByRole("button", { name: "发送消息" });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    await waitFor(() => expect(calls.sendSource).toHaveBeenCalledTimes(1));
    const request = calls.sendSource.mock.calls[0]?.[0];
    expect(request).toMatchObject({
      path: { subjectType: "waker", subjectId: "w", workChatId: "work-alone" },
      body: {
        text: "只跟进这次工作",
        runtimeId: "codex",
        model: "gpt-5",
        submissionId: expect.any(String),
      },
    });
    expect(request.body).not.toHaveProperty("workingDirectory");
    expect(request.body).not.toHaveProperty("projectId");
    expect(calls.send).not.toHaveBeenCalled();
    await back();
    expect(
      await screen.findByText("只跟进这次工作", { selector: "p" }),
    ).toBeVisible();
    expect(screen.queryByText("正在等待回复")).toBeNull();
    const publicInputId = createHash("sha256")
      .update(JSON.stringify(["user", "main", request.body.submissionId]))
      .digest("hex")
      .slice(0, 32);
    calls.extra.mockReturnValue([
      {
        id: publicInputId,
        sequence: 3,
        role: "user",
        content: "只跟进这次工作",
        sourceChatId: "work-alone",
      },
      {
        id: "answer",
        sequence: 4,
        role: "assistant",
        content: "这是这次工作的答复",
        sourceChatId: "work-alone",
        replyToMessageId: publicInputId,
      },
    ]);
    await act(async () => {
      acknowledge();
    });
    await waitFor(() => expect(screen.queryByText("正在等待回复")).toBeNull());
    expect(
      await screen.findByText("只跟进这次工作", { selector: "p" }),
    ).toBeVisible();
    expect(await screen.findByText("这是这次工作的答复")).toBeVisible();
  });
  it("回复选中的发言，来源查看保留草稿，回执不明重试原请求", async () => {
    calls.source.mockResolvedValue({
      data: {
        chat: {
          id: "work-a",
          wakerId: "w",
          projectName: "项目 A",
          workspaceDirectory: "/work/a",
        },
        resources: [
          { id: "u1", role: "user", content: "第一轮交办", createdSequence: 1 },
          { id: "u2", role: "user", content: "第二轮交办", createdSequence: 2 },
        ],
      },
    });
    calls.send
      .mockRejectedValueOnce(new TypeError("connection lost"))
      .mockResolvedValueOnce({
        data: {
          message: { id: "u", sourceChatId: "work-b" },
          executionId: "run-u",
        },
      });
    const { back } = show();
    const first = (await screen.findByText("发现 A")).closest(
      "[data-message-id]",
    );
    const second = (await screen.findByText("发现 B")).closest(
      "[data-message-id]",
    );
    if (!(first instanceof HTMLElement) || !(second instanceof HTMLElement))
      throw Error("missing public rows");
    const viewport = first.closest<HTMLElement>("[data-chat-scroll-viewport]");
    if (!viewport) throw Error("missing conversation viewport");
    expect(viewport).toHaveClass("[overflow-anchor:none]");
    Object.defineProperties(viewport, {
      scrollHeight: { value: 1200 },
      clientHeight: { value: 300 },
    });
    viewport.scrollTop = 146;
    fireEvent.scroll(viewport);
    fireEvent.click(within(second).getByRole("button", { name: "回复" }));
    await userEvent
      .setup()
      .type(screen.getByRole("textbox", { name: "输入消息" }), "继续查 B");
    fireEvent.click(sourceItem(first));
    expect(await screen.findByText("第一轮交办")).toBeVisible();
    expect(await screen.findByText("第二轮交办")).toBeVisible();
    expect(calls.source.mock.calls.at(-1)?.[0].path.workChatId).toBe("work-a");
    await back();
    expect(screen.getByRole("textbox")).toHaveValue("继续查 B");
    expect(screen.queryByTestId("composer-workspace-control")).toBeNull();
    expect(first.closest("[data-chat-scroll-viewport]")).toBe(viewport);
    expect(viewport.scrollTop).toBe(146);
    const sendButton = screen.getByRole("button", { name: "发送消息" });
    await waitFor(() => expect(sendButton).toBeEnabled());
    await userEvent.setup().click(sendButton);
    await waitFor(() => expect(calls.send).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole("button", { name: "重试原发送" }));
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(2));
    const firstRequest = calls.send.mock.calls[0]?.[0].body;
    expect(firstRequest).toMatchObject({
      replyToMessageId: "m2",
      message: { text: "继续查 B", runtimeId: "codex", model: "gpt-5" },
    });
    expect(firstRequest).not.toHaveProperty("projectId");
    expect(firstRequest.submissionId).toBeTruthy();
    expect(calls.send.mock.calls[1]?.[0].body).toEqual(firstRequest);
  });
});

const workPath = {
  subjectType: "waker",
  subjectId: "w",
  workChatId: "work-alone",
} as const;
const work = {
  id: workPath.workChatId,
  wakerId: "w",
  workspaceDirectory: "/project/a",
};
const approval = {
  approvalId: "native-tool-request",
  title: "",
  kind: "execute",
  options: [
    { kind: "allow_once", id: "allow", name: "Allow" },
    { kind: "reject_once", id: "reject", name: "Reject" },
  ],
};
async function openAssignment() {
  const user = userEvent.setup();
  const { client } = show("work-alone");
  return { user, client };
}

it.each([
  { choice: /^允许本次/, optionId: "allow" },
  { choice: /^拒绝/, optionId: "reject" },
])(
  "在来源消息区处理无标题审批并随权威回执恢复输入：$optionId",
  async ({ choice, optionId }) => {
    const waiting = {
      data: {
        chat: {
          ...work,
          activeExecutionId: "exec",
          pendingApprovals: [approval],
        },
        resources: [],
      },
    };
    calls.source.mockResolvedValue(waiting);
    let acknowledge = () => {};
    const receipt = new Promise<void>((resolve) => {
      acknowledge = resolve;
    });
    calls.approve.mockImplementation(async () => {
      await receipt;
      return { data: {} };
    });
    const { user, client } = await openAssignment();
    const panel = await screen.findByRole("region", { name: "等待工具审批" });
    expect(panel.closest("[data-chat-scroll-viewport]")).not.toBeNull();
    expect(
      screen.getAllByRole("region", { name: "等待工具审批" }),
    ).toHaveLength(1);
    expect(screen.queryByText("正在执行")).toBeNull();
    expect(within(panel).getByText("允许执行此工具操作吗？")).toBeVisible();
    const button = within(panel).getByRole("button", { name: choice });
    await user.click(button);
    expect(calls.approve).toHaveBeenCalledOnce();
    expect(calls.approve.mock.calls[0]?.[0]).toMatchObject({
      path: { ...workPath, approvalId: "native-tool-request" },
      body: { optionId },
    });
    expect(button).toBeDisabled();
    expect(await within(panel).findByText("正在提交")).toBeVisible();
    // 最初一次落库回读仍含请求，此时不能二次操作。
    await act(async () => {
      acknowledge();
    });
    expect(await within(panel).findByText("结果确认中")).toBeVisible();
    expect(button).toBeDisabled();
    calls.source.mockResolvedValue({ data: { chat: work, resources: [] } });
    await act(async () => {
      await client.invalidateQueries({
        queryKey: sourceHistoryOptions(
          { subjectType: "waker", subjectId: "w" },
          workPath.workChatId,
        ).queryKey,
      });
    });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "等待工具审批" })).toBeNull(),
    );
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      "继续检查",
    );
    calls.sendSource.mockResolvedValue({ data: { executionId: "next" } });
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(calls.sendSource).toHaveBeenCalledOnce());
    expect(calls.sendSource.mock.calls[0]?.[0]).toMatchObject({
      path: workPath,
      body: { text: "继续检查" },
    });
    expect(calls.send).not.toHaveBeenCalled();
  },
);

it("来源结构化提问在消息区提交答案，权威工作返回后继续聊天", async () => {
  const question = {
    elicitationId: "native-question",
    message: "需要目标目录",
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { target: { type: "string", title: "目标目录" } },
      required: ["target"],
    },
  };
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...work,
        activeExecutionId: "exec",
        pendingElicitations: [question],
      },
      resources: [
        {
          id: "before-question",
          role: "user",
          content: "先检查目录",
          createdSequence: 2,
        },
        {
          id: question.elicitationId,
          role: "assistant",
          executionId: "exec",
          question,
          createdSequence: 3,
        },
        {
          id: "after-question",
          role: "user",
          content: "后来已追加的消息",
          createdSequence: 4,
        },
      ],
    },
  });
  calls.answer.mockImplementation(async () => {
    calls.source.mockResolvedValue({ data: { chat: work, resources: [] } });
    return { data: {} };
  });
  const { user } = await openAssignment();
  const field = await screen.findByRole("textbox", { name: "目标目录" });
  expect(field.closest("[data-chat-scroll-viewport]")).not.toBeNull();
  expect(screen.getAllByRole("textbox", { name: "目标目录" })).toHaveLength(1);
  expect(screen.getByText("先检查目录").compareDocumentPosition(field)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(
    field.compareDocumentPosition(screen.getByText("后来已追加的消息")),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  await user.type(field, "docs");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(calls.answer).toHaveBeenCalledOnce());
  expect(calls.answer.mock.calls[0]?.[0]).toMatchObject({
    path: { ...workPath, elicitationId: "native-question" },
    body: { content: { target: "docs" }, declined: false },
  });
  await waitFor(() =>
    expect(screen.queryByRole("textbox", { name: "目标目录" })).toBeNull(),
  );
  await user.type(
    screen.getByRole("textbox", { name: "输入消息" }),
    "沿原会话继续",
  );
  calls.sendSource.mockResolvedValue({ data: { executionId: "next" } });
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(calls.sendSource).toHaveBeenCalledOnce());
  expect(calls.sendSource.mock.calls[0]?.[0]).toMatchObject({
    path: workPath,
    body: { text: "沿原会话继续" },
  });
  expect(calls.send).not.toHaveBeenCalled();
});

it("加载提问所在的工作历史页时迁移卡片并保留已输入的答案", async () => {
  const question = {
    elicitationId: "question-on-earlier-page",
    mode: "form",
    requestedSchema: {
      properties: { target: { type: "string", title: "补充目录" } },
    },
  };
  const chat = {
    ...work,
    activeExecutionId: "exec",
    pendingElicitations: [question],
  };
  calls.source.mockImplementation(async ({ query }) => ({
    data:
      query?.beforeSequence === 9
        ? {
            chat,
            resources: [
              {
                id: "older-message",
                role: "user",
                content: "较早的交办",
                createdSequence: 7,
              },
              {
                id: question.elicitationId,
                role: "assistant",
                question,
                createdSequence: 8,
              },
            ],
          }
        : {
            chat,
            hasMore: true,
            nextBeforeSequence: 9,
            resources: [
              {
                id: "newer-message",
                role: "user",
                content: "较新的工作消息",
                createdSequence: 9,
              },
            ],
          },
  }));
  const { user } = await openAssignment();
  const field = await screen.findByRole("textbox", { name: "补充目录" });
  const newer = screen.getByText("较新的工作消息");
  expect(newer.compareDocumentPosition(field)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await user.type(field, "draft/docs");
  expect(field).toHaveValue("draft/docs");
  await user.click(screen.getByRole("button", { name: "加载更早消息" }));
  expect(
    (await screen.findByText("较早的交办")).compareDocumentPosition(field),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(field.compareDocumentPosition(newer)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(screen.getByRole("textbox", { name: "补充目录" })).toBe(field);
  expect(field).toHaveValue("draft/docs");
});

it("来源提问跳过失败留在消息区，重试确认后解锁队列并显示已跳过", async () => {
  const question = (elicitationId: string, title: string) => ({
    elicitationId,
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { target: { type: "string", title } },
      required: ["target"],
    },
  });
  const first = question("first-question", "第一目标目录");
  const second = question("second-question", "第二目标目录");
  const chat = { ...work, activeExecutionId: "exec" };
  calls.source.mockResolvedValue({
    data: {
      chat: { ...chat, pendingElicitations: [first, second] },
      resources: [
        {
          id: first.elicitationId,
          role: "assistant",
          question: first,
          createdSequence: 1,
        },
      ],
    },
  });
  calls.answer
    .mockRejectedValueOnce(
      new ApiError("暂时无法跳过此问题", "Unavailable", 503),
    )
    .mockImplementationOnce(async () => {
      calls.source.mockResolvedValue({
        data: {
          chat: { ...chat, pendingElicitations: [second] },
          resources: [
            {
              id: "settled",
              role: "assistant",
              question: { ...first, result: "declined" },
            },
          ],
        },
      });
      return { data: {} };
    });
  const { user } = await openAssignment();
  const firstField = await screen.findByRole("textbox", {
    name: "第一目标目录",
  });
  const secondField = screen.getByRole("textbox", { name: "第二目标目录" });
  expect(secondField).toBeDisabled();
  const firstCard = firstField.closest<HTMLElement>(
    "[data-chat-interaction-id]",
  );
  if (!firstCard) throw Error("缺少第一条提问");
  const skip = within(firstCard).getByRole("button", { name: "跳过" });
  await user.click(skip);
  const error = await screen.findByText("暂时无法跳过此问题");
  expect(error.closest("[data-chat-scroll-viewport]")).not.toBeNull();
  expect(skip).toBeEnabled();
  expect(secondField).toBeDisabled();
  await user.click(skip);
  await waitFor(() => expect(secondField).toBeEnabled());
  expect(screen.getByText("已跳过")).toBeVisible();
  expect(error).not.toBeInTheDocument();
  expect(calls.answer).toHaveBeenCalledTimes(2);
  for (const [request] of calls.answer.mock.calls) {
    expect(request).toMatchObject({
      path: { ...workPath, elicitationId: "first-question" },
      body: { content: {}, declined: true },
    });
  }
});

it("团队主题事件撤下已打开来源中被撤销成员的待处理请求", async () => {
  const subject = { subjectType: "team", subjectId: "w" } as const;
  const question = {
    elicitationId: "member-question",
    mode: "form",
    requestedSchema: {
      properties: { target: { type: "string", title: "成员待答目录" } },
    },
  };
  const chat = { ...work, activeExecutionId: "exec" };
  const resources = [
    {
      id: "work-input",
      role: "user",
      content: "保留成员原工作记录",
      createdSequence: 1,
    },
  ];
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...chat,
        pendingApprovals: [approval],
        pendingElicitations: [question],
      },
      resources,
    },
  });
  const { client } = show(workPath.workChatId, "", subject.subjectType);
  const otherSource = sourceHistoryOptions(subject, "another-work").queryKey;
  client.setQueryData(otherSource, { pages: [], pageParams: [] });
  const field = await screen.findByRole("textbox", { name: "成员待答目录" });
  const panel = screen.getByRole("region", { name: "等待工具审批" });
  expect(field).toBeVisible();
  expect(panel).toBeVisible();

  calls.source.mockResolvedValue({ data: { chat, resources } });
  mainConversationChanged(1, subject.subjectType);

  await waitFor(() => {
    expect(field).not.toBeInTheDocument();
    expect(panel).not.toBeInTheDocument();
  });
  expect(screen.getByText("保留成员原工作记录")).toBeVisible();
  expect(calls.source.mock.lastCall?.[0]).toMatchObject({
    path: { ...subject, workChatId: workPath.workChatId },
    query: { limit: 50 },
  });
  expect(client.getQueryState(otherSource)?.isInvalidated).toBe(false);
});

it("从消息菜单进入工作记录，来源已不可用时可回到原公开发言", async () => {
  calls.source.mockRejectedValue(
    new ApiError("工作会话不存在", "ChatNotFound", 404),
  );
  const { router } = show();
  await screen.findByText("发现 A");
  fireEvent.click(sourceItem(timelineRow("发现 A")));
  expect(new URLSearchParams(router.state.location.search).get("source")).toBe(
    "work-a",
  );
  expect(
    await screen.findByRole("heading", { name: "工作会话已不可用" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("textbox", { name: "输入消息" }),
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("link", { name: "返回主会话" }));
  expect(router.state.location.search).toBe("?message=m1");
  expect(screen.getByText("发现 A")).toBeVisible();
});

it.each([undefined, "report"])(
  "冷开来源只读取工作记录，回到公开页才挂载时间线（只读回件 %s）",
  async (publicationId) => {
    const workChatId = "delegated-work";
    const history = {
      data: {
        chat: { id: workChatId, wakerId: "w" },
        conversationId: publicationId ? undefined : "main",
        privateContinuation: !publicationId,
        resources: [
          { id: "input", role: "user", content: "委派工作的原始正文" },
        ],
      },
    };
    let finish!: () => void;
    const response = new Promise<void>((resolve) => {
      finish = resolve;
    });
    calls.source.mockImplementation(async () => {
      await response;
      return history;
    });
    calls.history.mockResolvedValue({
      data: {
        id: "main",
        messages: [turnInput("原有公开交办", 1)],
      },
    });
    const { container, router } = show(
      undefined,
      `?${new URLSearchParams({
        source: workChatId,
        ...(publicationId ? { publication: publicationId } : {}),
      })}`,
    );
    await waitFor(() => expect(calls.source).toHaveBeenCalledOnce());
    expect(calls.history).not.toHaveBeenCalled();
    expect(calls.ticketActivity).not.toHaveBeenCalled();
    expect(container.querySelector("[data-chat-composer]")).toBeNull();
    expect(
      screen.getByRole("status", { name: "正在加载对话消息" }),
    ).toBeInTheDocument();

    await act(async () => finish());
    expect(await screen.findByText("委派工作的原始正文")).toBeVisible();
    if (publicationId) {
      expect(calls.source.mock.lastCall?.[0].query).toMatchObject({
        publicationId,
      });
      expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
      expect(container.querySelector("[data-chat-composer]")).toBeNull();
    } else {
      expect(
        await screen.findByRole("textbox", { name: "输入消息" }),
      ).toBeVisible();
    }
    expect(calls.history).not.toHaveBeenCalled();
    expect(calls.ticketActivity).not.toHaveBeenCalled();
    expect(screen.queryByText("原有公开交办")).toBeNull();

    await act(() => router.navigate("/chat/main/waker/w"));
    expect(await screen.findByText("原有公开交办")).toBeVisible();
    expect(calls.history).toHaveBeenCalledOnce();
  },
);

it("来源的最近一次核验被拒后收回审批、输入与键盘操作", async () => {
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...work,
        activeExecutionId: "exec",
        pendingApprovals: [approval],
      },
      resources: [],
    },
  });
  const { user, client } = await openAssignment();
  expect(
    await screen.findByRole("region", { name: "等待工具审批" }),
  ).toBeVisible();
  calls.source.mockRejectedValue(
    new ApiError("工作来源已不再授权", "Forbidden", 403),
  );
  await act(async () => {
    await client.invalidateQueries({
      queryKey: sourceHistoryOptions(
        { subjectType: "waker", subjectId: "w" },
        workPath.workChatId,
      ).queryKey,
    });
  });
  await waitFor(() =>
    expect(screen.queryByRole("region", { name: "等待工具审批" })).toBeNull(),
  );
  expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
  await user.keyboard("{Enter}{Escape}");
  expect(calls.approve).not.toHaveBeenCalled();
  expect(calls.answer).not.toHaveBeenCalled();
});

it("公开时间线直接处理原工作的审批，处理后跟随执行直至完成", async () => {
  const user = userEvent.setup();
  const workChatId = "work-needing-approval";
  const activity = {
    executionId: "run-waiting",
    workChatId,
    sourceWakerId: "w",
    inputMessageId: "需要审批的交办",
    hasPublicReply: true,
  };
  const sourceChat = {
    ...work,
    id: workChatId,
    activeExecutionId: activity.executionId,
  };
  calls.activity.mockReturnValue([{ ...activity, waitingApproval: true }]);
  calls.timeline.mockReturnValue({
    messages: [
      turnInput(activity.inputMessageId, 1, workChatId),
      turnReply("等待前的公开发言", 2, activity.inputMessageId, workChatId),
      turnInput("后来的交办", 3, "later-work"),
    ],
  });
  calls.source.mockResolvedValue({
    data: {
      chat: { ...sourceChat, pendingApprovals: [approval] },
      resources: [],
    },
  });
  show();

  const card = await screen.findByRole("region", { name: "等待工具审批" });
  expect(card.closest(".group\\/reply")).toHaveClass("w-full");
  const reply = timelineRow("等待前的公开发言");
  const later = timelineRow("后来的交办");
  const avatar = reply.firstElementChild;
  expect(avatar).toHaveClass("size-avatar-sm");
  expect(reply.compareDocumentPosition(card)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(card.compareDocumentPosition(later)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(screen.getByRole("textbox", { name: "输入消息" })).toBeVisible();
  expect(calls.source.mock.lastCall?.[0].path).toEqual({
    ...workPath,
    workChatId,
  });
  expect(calls.approve).not.toHaveBeenCalled();
  expect(calls.ordinaryApprove).not.toHaveBeenCalled();
  calls.approve.mockImplementation(async () => {
    calls.activity.mockReturnValue([activity]);
    calls.source.mockResolvedValue({
      data: { chat: sourceChat, resources: [] },
    });
    return { data: {} };
  });
  await user.click(within(card).getByRole("button", { name: /^允许本次/ }));
  await waitFor(() => expect(card).not.toBeInTheDocument());
  expect(calls.approve).toHaveBeenCalledOnce();
  expect(calls.approve.mock.lastCall?.[0]).toMatchObject({
    path: { ...workPath, workChatId, approvalId: approval.approvalId },
    body: { optionId: "allow" },
  });

  mainConversationChanged(1);
  await waitFor(() => {
    expect(screen.queryByText("正在等待回复")).toBeNull();
    expect(screen.queryByText("等待审批")).toBeNull();
    expect(screen.queryByRole("region", { name: "等待工具审批" })).toBeNull();
    expect(reply.firstElementChild).toBe(avatar);
    expect(avatar).not.toHaveAccessibleDescription("工作中");
    expect(reply.nextElementSibling).toBe(later);
  });
  calls.activity.mockReturnValue([]);
  calls.timeline.mockReturnValue({
    messages: [turnReply("核验已经完成", 4, "需要审批的交办", workChatId)],
  });
  mainConversationChanged(2);
  expect(await screen.findByText("核验已经完成")).toBeVisible();
  expect(screen.queryByText("正在等待回复")).toBeNull();
  expect(calls.ordinaryApprove).not.toHaveBeenCalled();
});

it("续跑工单的进展和报告共用身份，待审批跟随当前执行的最后一条发言", async () => {
  const root = turnInput("原工单交办", 1);
  const input = turnInput("继续原工单", 2);
  const executionId = "resumed-execution";
  const progress = {
    ...turnReply("续跑进展", 3, input.id),
    forkExecutionId: executionId,
  };
  const report = {
    ...turnReply("续跑报告", 4, root.id),
    forkExecutionId: executionId,
  };
  const another = {
    ...turnReply("原交办下另一轮的报告", 5, root.id),
    forkExecutionId: "another-execution",
  };
  const legacy = turnReply("仅关联续跑交办的历史发言", 6, input.id);
  calls.activity.mockReturnValue([
    {
      workChatId: input.sourceChatId,
      sourceWakerId: "w",
      executionId,
      inputMessageId: input.id,
      hasPublicReply: true,
      waitingApproval: true,
    },
  ]);
  calls.timeline.mockReturnValue({
    messages: [root, input, progress, report, another, legacy],
  });
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...work,
        id: input.sourceChatId,
        activeExecutionId: executionId,
        pendingApprovals: [approval],
      },
      resources: [],
    },
  });
  show();

  const card = await screen.findByRole("region", { name: "等待工具审批" });
  const reportRow = timelineRow(report.id);
  expect(timelineRow(progress.id).firstElementChild).toHaveClass(
    "size-avatar-sm",
  );
  expect(reportRow.querySelector(".size-avatar-sm")).toBeNull();
  expect(timelineRow(another.id).querySelector(".size-avatar-sm")).toBeNull();
  expect(reportRow.compareDocumentPosition(card)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(card.compareDocumentPosition(timelineRow(another.id))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

it.each(["审批", "继续发送"])(
  "来源工作记录%s完成后保留正在读取的历史页",
  async (operation) => {
    const pendingApproval = operation === "审批";
    let settled = false;
    let releaseOlderPage = () => {};
    const olderPage = new Promise<void>((resolve) => {
      releaseOlderPage = resolve;
    });
    let pageSignal: AbortSignal | undefined;
    let headReads = 0;
    calls.source.mockImplementation(async ({ query, signal }) => {
      if (query?.beforeSequence === 9) {
        pageSignal ??= signal;
        await olderPage;
        return {
          data: {
            chat: work,
            resources: [
              {
                id: "older",
                role: "user",
                content: "上翻找到的来源消息",
                createdSequence: 8,
              },
            ],
          },
        };
      }
      headReads++;
      return {
        data: {
          chat:
            pendingApproval && !settled
              ? {
                  ...work,
                  activeExecutionId: "exec",
                  pendingApprovals: [approval],
                }
              : work,
          hasMore: true,
          nextBeforeSequence: 9,
          resources: [
            {
              id: "latest",
              role: "user",
              content: settled ? "最新的权威来源消息" : "最新的来源消息",
              createdSequence: 9,
            },
          ],
        },
      };
    });
    const resolve = pendingApproval ? calls.approve : calls.sendSource;
    resolve.mockImplementation(async () => {
      settled = true;
      return { data: {} };
    });
    const { user, client } = await openAssignment();
    try {
      await screen.findByText("最新的来源消息");
      if (!pendingApproval) {
        await user.type(
          await screen.findByRole("textbox", { name: "输入消息" }),
          "继续检查",
        );
      }
      const initialHeadReads = headReads;
      await user.click(screen.getByRole("button", { name: "加载更早消息" }));
      await waitFor(() => expect(pageSignal).toBeDefined());

      const button = pendingApproval
        ? within(
            screen.getByRole("region", { name: "等待工具审批" }),
          ).getByRole("button", { name: /^允许本次/ })
        : screen.getByRole("button", { name: "发送消息" });
      await user.click(button);
      await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
      expect(pageSignal?.aborted).toBe(false);
      expect(headReads).toBe(initialHeadReads);

      releaseOlderPage();
      expect(await screen.findByText("上翻找到的来源消息")).toBeVisible();
      expect(await screen.findByText("最新的权威来源消息")).toBeVisible();
      await waitFor(() => expect(client.isMutating()).toBe(0));
    } finally {
      releaseOlderPage();
    }
  },
);

it("主会话的并发结构化提问在原交办后展示，回答只提交对应工作的请求", async () => {
  const first = {
    workChatId: "first-work",
    executionId: "first-run",
    inputMessageId: "第一项交办",
    hasPublicReply: false,
  };
  const second = {
    workChatId: "second-work",
    executionId: "second-run",
    inputMessageId: "第二项交办",
    hasPublicReply: false,
  };
  const question = (label: string) => ({
    elicitationId: "same-native-id",
    message: `确认${label}`,
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { target: { type: "string", title: label } },
      required: ["target"],
    },
  });
  const waiting = { waitingElicitation: true, sourceWakerId: "w" };
  calls.activity.mockReturnValue([
    { ...waiting, ...first },
    { ...waiting, ...second },
  ]);
  calls.timeline.mockImplementation((before?: number) =>
    before === 2
      ? { messages: [turnInput(first.inputMessageId, 1, first.workChatId)] }
      : {
          messages: [
            turnInput(second.inputMessageId, 2, second.workChatId),
            turnInput("第三项交办", 3, "non-waiting-work"),
          ],
          hasMore: true,
          nextBeforeSequence: 2,
        },
  );
  const workSnapshots = new Map([
    [first.workChatId, { ...first, label: "第一项目录" }],
    [second.workChatId, { ...second, label: "第二项目录" }],
  ]);
  let answered = false;
  calls.source.mockImplementation(async ({ path: { workChatId } }) => {
    const snapshot = workSnapshots.get(workChatId);
    if (!snapshot) throw new Error("只应读取等待输入的工作");
    return {
      data: {
        chat: {
          ...work,
          id: snapshot.workChatId,
          activeExecutionId: snapshot.executionId,
          pendingElicitations:
            answered && workChatId === first.workChatId
              ? []
              : [question(snapshot.label)],
        },
        resources: [],
      },
    };
  });
  calls.answer.mockImplementation(async () => {
    answered = true;
    calls.activity.mockReturnValue([
      { ...first, sourceWakerId: waiting.sourceWakerId },
      { ...waiting, ...second },
    ]);
    return { data: {} };
  });

  const user = userEvent.setup();
  show();
  const answer = await screen.findByRole("textbox", { name: "第一项目录" });
  const other = await screen.findByRole("textbox", { name: "第二项目录" });
  expect(
    calls.source.mock.calls.map(([options]) => options.path.workChatId).sort(),
  ).toEqual([first.workChatId, second.workChatId]);
  await user.type(answer, "docs");
  await user.click(screen.getByRole("button", { name: "加载更早消息" }));
  await screen.findByText("第一项交办");
  expect(screen.getByRole("textbox", { name: "第一项目录" })).toBe(answer);
  expect(answer).toHaveValue("docs");
  expect(timelineRow("第一项交办").compareDocumentPosition(answer)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(answer.compareDocumentPosition(timelineRow("第二项交办"))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(other.compareDocumentPosition(timelineRow("第三项交办"))).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await user.click(answer);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(calls.answer).toHaveBeenCalledOnce());
  expect(calls.answer.mock.calls[0]?.[0]).toMatchObject({
    path: {
      ...workPath,
      workChatId: first.workChatId,
      elicitationId: "same-native-id",
    },
    body: { content: { target: "docs" }, declined: false },
  });
  await waitFor(() => expect(answer).not.toBeInTheDocument());
  expect(other).toBeVisible();
});

it("创建伙伴后在启动回执到达前打开主会话并显示工作的头像", async () => {
  const chatId = "partner-default";
  const executionId = "setup-execution";
  const notice = {
    ...turnReply("正在设置伙伴", 1, "", chatId),
    forkExecutionId: executionId,
  };
  const question = {
    elicitationId: "first-setup-question",
    message: "选择伙伴的工作方向",
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { role: { type: "string", enum: ["整理资料", "复核日志"] } },
      required: ["role"],
    },
  };
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...work,
        id: chatId,
        activeExecutionId: executionId,
        pendingElicitations: [question],
      },
      resources: [],
    },
  });
  let admit = () => {};
  const admission = new Promise<void>((resolve) => {
    admit = resolve;
  });
  calls.timeline.mockReturnValue({
    messages: [],
    historyDefaultSourceId: chatId,
  });
  calls.createWaker.mockResolvedValue({ data: { wakerId: "w" } });
  calls.startOnboarding.mockImplementation(async () => {
    await admission;
    calls.timeline.mockReturnValue({
      messages: [notice],
      defaultSource: { id: chatId },
      activeWork: [
        {
          workChatId: chatId,
          sourceWakerId: "w",
          executionId,
          waitingElicitation: true,
        },
      ],
    });
    return { data: { wakerId: "w", chatId } };
  });
  const { client, router } = show(undefined, "", "waker", true);
  const user = userEvent.setup();
  try {
    await user.type(screen.getByRole("textbox", { name: "名称" }), "新伙伴");
    await user.click(screen.getByRole("button", { name: "创建伙伴" }));

    await waitFor(
      () => expect(router.state.location.pathname).toBe("/chat/main/waker/w"),
      { timeout: 3000 },
    );
    const preparing = await screen.findByText("正在建立会话", undefined, {
      timeout: 3000,
    });
    expect(
      preparing
        .closest("[data-role=assistant]")
        ?.querySelector("[data-companion-avatar]"),
    ).toHaveAttribute("data-activity", "working");
    expect(calls.startOnboarding).toHaveBeenCalledOnce();
    expect(screen.getByRole("textbox", { name: "输入消息" })).toBeVisible();

    calls.timeline.mockReturnValue({
      messages: [notice],
      historyDefaultSourceId: chatId,
    });
    mainConversationChanged(1);
    expect(await screen.findByText(notice.content)).toBeVisible();
    const avatar = timelineRow(notice.content).querySelector(
      "[data-companion-avatar]",
    );
    expect(avatar).toHaveAttribute("data-activity", "working");
    expect(screen.queryByText("正在建立会话")).toBeNull();

    admit();
    expect(await screen.findByText(question.message)).toBeVisible();
    expect(screen.getByRole("option", { name: "整理资料" })).toBeVisible();
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(
      timelineRow(notice.content).querySelector("[data-companion-avatar]"),
    ).toHaveAttribute("data-activity", "waiting");
    expect(screen.getAllByText(notice.content)).toHaveLength(1);
  } finally {
    admit();
  }
});

it("待建档伙伴的消息卡片可点击开始，失败后在卡片中重试", async () => {
  const chatId = "partner-default";
  const executionId = "setup-execution";
  const question = {
    elicitationId: "setup-interview",
    message: "确认伙伴职责",
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { role: { type: "string", enum: ["复核日志", "整理资料"] } },
      required: ["role"],
    },
  };
  calls.timeline.mockReturnValue({ messages: [] });
  calls.startOnboarding
    .mockResolvedValueOnce({
      data: { wakerId: "w", startError: "智能体暂不可用" },
    })
    .mockImplementationOnce(async () => {
      calls.timeline.mockReturnValue({
        messages: [
          {
            ...turnReply("正在设置伙伴", 1, "", chatId),
            forkExecutionId: executionId,
          },
        ],
        defaultSource: { id: chatId },
        activeWork: [
          {
            workChatId: chatId,
            sourceWakerId: "w",
            executionId,
            waitingElicitation: true,
          },
        ],
      });
      return { data: { wakerId: "w", chatId } };
    });
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...work,
        id: chatId,
        activeExecutionId: executionId,
        pendingElicitations: [question],
      },
      resources: [],
    },
  });
  calls.answer.mockResolvedValue({ data: {} });
  const { client, router } = show();
  client.setQueryData(getWakerQueryKey({ path: { wakerId: "w" } }), {
    id: "w",
    name: "伙伴 A",
    onboardingStatus: "pending",
  });
  const user = userEvent.setup();
  const start = await screen.findByRole("button", { name: "开始" });
  const card = start.closest("[data-chat-message-card]");
  expect(card).toBeVisible();
  expect(card).toHaveTextContent("我们先聊聊你希望我负责什么、怎么工作。");
  const partnerMessage = card?.closest('[data-role="assistant"]');
  expect(partnerMessage).toHaveTextContent("伙伴 A");
  expect(
    partnerMessage?.querySelector("[data-companion-avatar]"),
  ).toHaveAttribute("data-activity", "idle");
  const composer = screen.getByRole("textbox", { name: "输入消息" });
  expect(composer).toBeVisible();
  expect(screen.getByRole("button", { name: "展开伙伴设置" })).toBeVisible();
  expect(
    screen.getByRole("button", { name: "选择模型 · GPT-5" }),
  ).toBeVisible();
  expect(calls.startOnboarding).not.toHaveBeenCalled();

  await user.click(start);
  const error = await screen.findByText("智能体暂不可用");
  const retry = screen.getByRole("button", { name: "开始" });
  expect(error.closest("[data-chat-message-card]")).toContainElement(retry);
  retry.focus();
  await user.keyboard("{Enter}");
  expect(await screen.findByText("正在设置伙伴")).toBeVisible();
  const choice = await screen.findByRole("option", { name: /复核日志/ });
  expect(screen.getByRole("option", { name: /整理资料/ })).toBeVisible();
  expect(screen.queryByRole("button", { name: "开始" })).toBeNull();
  expect(calls.startOnboarding).toHaveBeenCalledTimes(2);
  expect(calls.startOnboarding).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: { wakerId: "w" } }),
  );
  expect(screen.queryByRole("button", { name: "继续" })).toBeNull();
  await user.click(choice);
  await waitFor(() => expect(calls.answer).toHaveBeenCalledOnce());
  expect(calls.answer.mock.calls[0]?.[0]).toMatchObject({
    path: {
      ...workPath,
      workChatId: chatId,
      elicitationId: question.elicitationId,
    },
    body: { content: { role: "复核日志" }, declined: false },
  });
  expect(router.state.location.pathname).toBe("/chat/main/waker/w");
  expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(composer);
});

it("在主会话直接发送首条消息，完成建档后读到原问题的答复", async () => {
  const chatId = "partner-default";
  const executionId = "setup-execution";
  const originalRequest = "请帮我复核日志";
  const question = {
    elicitationId: "setup-interview",
    message: "确认伙伴职责",
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { role: { type: "string", title: "主要职责" } },
      required: ["role"],
    },
  };
  const setupMessage = {
    id: "setup-message",
    sequence: 2,
    role: "assistant",
    content: "正在设置伙伴",
    sourceChatId: chatId,
    sourceWakerId: "w",
    forkExecutionId: executionId,
  };
  let originalId = "";
  let queuedSetup: HistoryPage = {};
  calls.timeline.mockReturnValue({ messages: [] });
  calls.send.mockImplementation(
    async ({ body }: Parameters<typeof SDK.sendMainConversationMessage>[0]) => {
      expect(body.message?.text).toBe(originalRequest);
      originalId = createHash("sha256")
        .update(JSON.stringify(["user", "main", body.submissionId]))
        .digest("hex")
        .slice(0, 32);
      const queuedInput = {
        id: originalId,
        content: originalRequest,
        workChatId: chatId,
        fromMain: true,
      };
      queuedSetup = {
        messages: [
          { ...turnInput(originalId, 1, chatId), content: originalRequest },
        ],
        defaultSource: { id: chatId },
        pendingInputs: [queuedInput],
      };
      calls.timeline.mockReturnValue(queuedSetup);
      return { data: { queuedInput } };
    },
  );
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...work,
        id: chatId,
        activeExecutionId: executionId,
        pendingElicitations: [question],
      },
      resources: [],
    },
  });
  calls.answer.mockImplementation(async () => {
    calls.timeline.mockReturnValue({
      messages: [
        ...(queuedSetup.messages ?? []),
        { ...setupMessage, questions: [{ ...question, result: "accepted" }] },
        {
          ...setupMessage,
          id: "setup-completed",
          sequence: 3,
          content: "伙伴设置成功",
        },
        turnReply("我会检查日志里的错误。", 4, originalId, chatId),
      ],
      defaultSource: { id: chatId },
      activeWork: [],
    });
    return { data: {} };
  });
  const { client, router } = show();
  client.setQueryData(getWakerQueryKey({ path: { wakerId: "w" } }), {
    id: "w",
    name: "伙伴 A",
    onboardingStatus: "pending",
  });
  const user = userEvent.setup();
  const composer = await screen.findByRole("textbox", { name: "输入消息" });
  expect(await screen.findByRole("button", { name: "开始" })).toBeVisible();
  await user.type(composer, originalRequest);
  await user.keyboard("{Enter}");
  const waiting = await screen.findByText("正在等待回复");
  expect(screen.queryByRole("button", { name: "开始" })).toBeNull();
  expect(calls.startOnboarding).not.toHaveBeenCalled();
  expect(timelineRow(originalRequest).compareDocumentPosition(waiting)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await waitFor(() =>
    expect(timelineRow(originalRequest).getAttribute("data-message-id")).toBe(
      originalId,
    ),
  );
  calls.timeline.mockReturnValue({
    ...queuedSetup,
    messages: [...(queuedSetup.messages ?? []), setupMessage],
    activeWork: [
      {
        workChatId: chatId,
        sourceWakerId: "w",
        executionId,
        waitingElicitation: true,
      },
    ],
  });
  mainConversationChanged(1);
  const answer = await screen.findByRole("textbox", { name: "主要职责" });
  expect(answer.closest("[data-chat-elicitation-card]")).toHaveClass(
    "rounded-ss-xs",
  );
  expect(router.state.location.pathname).toBe("/chat/main/waker/w");
  expect(screen.getByText(originalRequest)).toBeVisible();
  expect(
    timelineRow(originalRequest).compareDocumentPosition(
      timelineRow("正在设置伙伴"),
    ),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(timelineRow("正在设置伙伴").compareDocumentPosition(answer)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await user.type(answer, "复核日志");
  await user.keyboard("{Enter}");
  await waitFor(() => expect(calls.answer).toHaveBeenCalledOnce());
  expect(calls.answer.mock.calls[0]?.[0]).toMatchObject({
    path: {
      ...workPath,
      workChatId: chatId,
      elicitationId: question.elicitationId,
    },
    body: { content: { role: "复核日志" }, declined: false },
  });
  expect(await screen.findByText("伙伴设置成功")).toBeVisible();
  expect(screen.queryByText("复核日志")).toBeNull();
  expect(screen.getByText("已回答")).toBeVisible();
  expect(
    screen.getByText("已回答").closest("[data-chat-elicitation-card]"),
  ).toHaveClass("rounded-ss-xs");
  expect(await screen.findByText("我会检查日志里的错误。")).toBeVisible();
  expect(screen.getAllByText(originalRequest)).toHaveLength(1);
  expect(screen.getAllByText(question.message)).toHaveLength(1);
  expect(screen.queryByText("正在等待回复")).toBeNull();
  expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(composer);
});

it("重新打开主会话时按发送时间展示尚未入历史的建档消息和等待状态", async () => {
  calls.timeline.mockReturnValue({
    messages: [
      {
        ...turnReply("正在设置伙伴", 1, "", "original-default"),
        createdAt: 2_000,
      },
    ],
    pendingInputs: [
      {
        id: "original",
        content: "你好",
        fromMain: true,
        workChatId: "original-default",
        createdAt: 1_000,
      },
    ],
  });
  show();
  const waiting = await screen.findByText("正在等待回复");
  expect(timelineRow("你好").compareDocumentPosition(waiting)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(timelineRow("正在设置伙伴").compareDocumentPosition(waiting)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
});

it("主会话历史将多题答复合并成一个用户气泡，隐藏保密答案", async () => {
  const input = turnInput("整理空间", 2, "cleanup-work");
  const question = {
    elicitationId: "cleanup",
    message: "哪些文件需要整理？",
    mode: "form",
    requestedSchema: {
      properties: {
        scope: { type: "string", title: "清理范围", description: "请输入目录" },
        files: {
          type: "array",
          title: "文件类型",
          items: {
            anyOf: [
              { const: "log", title: "日志" },
              { const: "tmp", title: "缓存" },
            ],
          },
        },
        secret: {
          type: "string",
          title: "凭据",
          _meta: { codex: { isSecret: true } },
        },
      },
    },
    result: "accepted",
    answers: {
      scope: "一些临时文件",
      files: ["log", "tmp"],
      secret: "hidden-value",
    },
  };
  calls.timeline.mockReturnValue({
    messages: [{ ...input, questions: [question] }],
  });
  show();
  const answer = await screen.findByText("一些临时文件");
  const bubble = answer.closest("[data-chat-message-bubble]");
  expect(bubble).toHaveClass("bg-user-message-background");
  expect(bubble).toContainElement(screen.getByText("日志、缓存"));
  expect(bubble).toHaveTextContent("清理范围");
  expect(bubble).toHaveTextContent("文件类型");
  expect(screen.queryByText("hidden-value")).toBeNull();
  expect(screen.getByText("已回答 2 个问题")).toHaveAttribute(
    "title",
    question.message,
  );
  expect(screen.queryByText(question.message)).toBeNull();
  expect(screen.queryByText("请输入目录")).toBeNull();
  expect(calls.answer).not.toHaveBeenCalled();
});

it("公开交办的已失效提问在重新加载后仍显示原问题与状态", async () => {
  const input = turnInput("审核待发布内容", 2, "interrupted-work");
  const question = {
    elicitationId: "review-question",
    message: "选择要检查的变更",
    mode: "form",
    requestedSchema: {
      type: "object",
      properties: { target: { type: "string", title: "检查范围" } },
      required: ["target"],
    },
  };
  calls.timeline.mockReturnValue({ messages: [input] });
  calls.activity.mockReturnValue([
    {
      workChatId: input.sourceChatId,
      executionId: "interrupted-run",
      inputMessageId: input.id,
      waitingElicitation: true,
    },
  ]);
  calls.source.mockResolvedValue({
    data: {
      chat: {
        id: input.sourceChatId,
        activeExecutionId: "interrupted-run",
        pendingElicitations: [question],
      },
    },
  });
  const beforeReload = show();
  expect(
    await screen.findByRole("textbox", { name: "检查范围" }),
  ).toBeVisible();
  calls.timeline.mockReturnValue({
    messages: [
      { ...input, questions: [{ ...question, result: "invalidated" }] },
    ],
  });
  mainConversationChanged(1);
  const settled = await screen.findByText("已失效");
  expect(settled).toBeVisible();
  expect(
    timelineRow(input.id).parentElement?.lastElementChild,
  ).toContainElement(settled);
  expect(screen.queryByRole("textbox", { name: "检查范围" })).toBeNull();
  beforeReload.unmount();

  calls.activity.mockReturnValue([]);
  calls.source.mockClear();
  show();
  expect(await screen.findByText(question.message)).toBeVisible();
  expect(screen.getAllByText(question.message)).toHaveLength(1);
  expect(screen.getByText("已失效")).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "检查范围" })).toBeNull();
  expect(calls.source).not.toHaveBeenCalled();
  expect(calls.answer).not.toHaveBeenCalled();
});

it("工作看板深链只定位指定来源中同名的待回答请求", async () => {
  const first = turnInput("并发的第一条交办", 1, "first-request-work");
  const picked = turnInput("看板选中的交办", 2, "picked-request-work");
  const requestId = "reused-native-request-id";
  const label = "看板应定位的输入";
  const publicPage = {
    messages: [first, picked],
    activeWork: [first, picked].map((row) => ({
      workChatId: row.sourceChatId,
      executionId: row.sourceChatId + "-execution",
      inputMessageId: row.id,
      waitingElicitation: true,
    })),
  };
  serveMainHistory(({ query }) =>
    query?.defaultConversation ? { messages: [] } : publicPage,
  );
  calls.source.mockImplementation(async ({ path: { workChatId } }) => ({
    data: {
      chat: {
        id: workChatId,
        activeExecutionId: workChatId + "-execution",
        pendingElicitations: [
          {
            elicitationId: requestId,
            message: "请补充工作范围",
            mode: "form",
            requestedSchema: {
              type: "object",
              properties: {
                answer: {
                  type: "string",
                  title:
                    workChatId === picked.sourceChatId ? label : "另一份输入",
                },
              },
              required: ["answer"],
            },
          },
        ],
      },
    },
  }));
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    show(
      undefined,
      "?request=" + requestId + "&requestChat=" + picked.sourceChatId,
    );
    await waitFor(() =>
      expect(
        calls.source.mock.calls.map(([options]) => options.path.workChatId),
      ).toEqual(
        expect.arrayContaining([first.sourceChatId, picked.sourceChatId]),
      ),
    );
    const other = await screen.findByRole("textbox", { name: "另一份输入" });
    const answer = await screen.findByRole("textbox", { name: label });
    const card = answer.closest("[data-chat-interaction-id]");
    const staleCard = other.closest("[data-chat-interaction-id]");
    await waitFor(() => expect(jump.mock.contexts).toContain(card));
    expect(jump.mock.contexts).not.toContain(staleCard);
    expect(calls.answer).not.toHaveBeenCalled();
  } finally {
    jump.mockRestore();
  }
});

it("工作看板的私有待答定位到默认会话的原交办和确切来源", async () => {
  const publicInput = turnInput("公开的主会话输入", 20, "public-work");
  const other = turnInput("默认会话另一项工作", 10, "other-private-work");
  const picked = turnInput("默认会话较早的原交办", 1, "picked-private-work");
  const requestId = "same-default-question";
  const activeWork = [other, picked].map((row) => ({
    workChatId: row.sourceChatId,
    executionId: row.sourceChatId + "-execution",
    inputMessageId: row.id,
    defaultConversation: true,
    waitingElicitation: true,
  }));
  serveMainHistory(({ query }) =>
    query?.defaultConversation
      ? query.beforeSequence === other.sequence
        ? { messages: [picked], activeWork }
        : {
            messages: [other],
            activeWork,
            hasMore: true,
            nextBeforeSequence: other.sequence,
          }
      : { messages: [publicInput] },
  );
  calls.source.mockImplementation(async ({ path: { workChatId } }) => ({
    data: {
      chat: {
        id: workChatId,
        activeExecutionId: workChatId + "-execution",
        pendingElicitations: [
          {
            elicitationId: requestId,
            message: "请补充条件",
            mode: "form",
            requestedSchema: {
              type: "object",
              properties: {
                answer: {
                  type: "string",
                  title:
                    workChatId === picked.sourceChatId
                      ? "本次请求的输入"
                      : "另一项请求的输入",
                },
              },
              required: ["answer"],
            },
          },
        ],
      },
    },
  }));
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    const { router } = show();
    await screen.findByText(publicInput.content);
    expect(
      calls.history.mock.calls.every(
        ([{ query }]) => !query?.defaultConversation,
      ),
    ).toBe(true);
    expect(calls.source).not.toHaveBeenCalled();

    await act(async () => {
      await router.navigate(
        "?request=" + requestId + "&requestChat=" + picked.sourceChatId,
      );
    });
    const record = within(
      await screen.findByRole("region", { name: "默认会话" }),
    );
    const pickedRow = (await record.findByText(picked.content)).closest(
      "[data-message-id]",
    );
    const answer = await record.findByRole("textbox", {
      name: "本次请求的输入",
    });
    const otherAnswer = await record.findByRole("textbox", {
      name: "另一项请求的输入",
    });
    const card = answer.closest("[data-chat-interaction-id]");
    await waitFor(() => expect(jump.mock.contexts).toContain(card));
    expect(jump.mock.contexts).not.toContain(
      otherAnswer.closest("[data-chat-interaction-id]"),
    );
    expect(pickedRow?.nextElementSibling).toContainElement(answer);
    expect(screen.getByText(publicInput.content)).not.toBeVisible();
  } finally {
    jump.mockRestore();
  }
});

it("主会话只在工作快照成功核验后呈现可操作卡片，并可在原处重试", async () => {
  const activity = {
    workChatId: work.id,
    sourceWakerId: work.wakerId,
    executionId: "current-run",
    inputMessageId: "u-without-reply",
    hasPublicReply: false,
    waitingApproval: true,
  };
  calls.activity.mockReturnValue([activity]);
  calls.source
    .mockRejectedValueOnce(new ApiError("工作读取失败", "Internal", 500))
    .mockResolvedValueOnce({
      data: {
        chat: {
          ...work,
          activeExecutionId: "old-run",
          pendingApprovals: [approval],
        },
      },
    })
    .mockResolvedValue({
      data: {
        chat: {
          ...work,
          activeExecutionId: activity.executionId,
          pendingApprovals: [approval],
        },
      },
    });
  const user = userEvent.setup();
  const { client } = show();
  const failed = await screen.findByRole("alert");
  expect(screen.queryByRole("region", { name: "等待工具审批" })).toBeNull();
  await user.click(within(failed).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(failed).not.toBeInTheDocument());
  expect(screen.queryByText("等待审批")).toBeNull();
  expect(screen.queryByRole("region", { name: "等待工具审批" })).toBeNull();
  const firstRead = calls.source.mock.calls[0]?.[0];
  expect(firstRead).toMatchObject({ path: workPath, query: { limit: 1 } });
  await act(async () => {
    await client.invalidateQueries({
      queryKey: sourceScopeOptions(workPath, work.id).queryKey,
    });
  });
  expect(
    await screen.findByRole("region", { name: "等待工具审批" }),
  ).toBeVisible();
  expect(calls.approve).not.toHaveBeenCalled();
});

const turnInput = (id: string, sequence: number, sourceChatId = "work-a") => ({
  id,
  sequence,
  role: "user",
  content: id,
  sourceChatId,
});

const turnReply = (
  id: string,
  sequence: number,
  replyToMessageId?: string,
  sourceChatId = "work-a",
  sourceWakerId = "w",
) => ({
  id,
  sequence,
  role: "assistant",
  content: id,
  sourceChatId,
  sourceWakerId,
  replyToMessageId,
});

it("Cursor 默认来源仍在工作时，追加输入显示排队并在接纳后接替等待头像", async () => {
  const source = "default-chat";
  const started = turnInput("清理临时文件", 1, source);
  const progress = {
    ...turnReply("正在清理", 2, started.id, source),
    forkExecutionId: "cleanup",
  };
  const next = turnInput("查看收件箱", 3, source);
  const active = {
    workChatId: source,
    sourceWakerId: "w",
    runtimeId: "cursor",
    executionId: "cleanup",
    inputMessageId: started.id,
    hasPublicReply: true,
  };
  const pending = {
    messages: [started, progress],
    defaultSource: { id: source, lastRuntimeId: "cursor" },
    pendingInputs: [
      {
        id: next.id,
        content: next.content,
        workChatId: source,
        fromMain: true,
      },
    ],
    activeWork: [active],
  };
  calls.timeline.mockReturnValue(pending);
  show();
  const queue = await screen.findByRole("region", { name: "1 条待发送消息" });
  expect(within(queue).getByText(next.content)).toBeVisible();
  expect(within(queue).getByText("排队中")).toBeVisible();
  expect(within(queue).queryByRole("button", { name: "引导" })).toBeNull();
  expect(screen.getAllByText(next.content)).toHaveLength(1);
  expect(screen.queryByText("正在等待回复")).toBeNull();
  const avatar = timelineRow(progress.id).querySelector(
    "[data-companion-avatar]",
  );
  expect(avatar).toHaveAttribute("data-activity", "working");

  calls.timeline.mockReturnValue({ ...pending, activeWork: [] });
  mainConversationChanged(1);
  await waitFor(() => expect(avatar).toHaveAttribute("data-activity", "idle"));
  expect(within(queue).getByText("排队中")).toBeVisible();
  expect(screen.queryByText("正在等待回复")).toBeNull();

  calls.timeline.mockReturnValue({
    ...pending,
    messages: [...pending.messages, next],
    pendingInputs: [],
    activeWork: [
      {
        ...active,
        executionId: "inbox",
        inputMessageId: next.id,
        hasPublicReply: false,
      },
    ],
  });
  mainConversationChanged(2);
  expect(await screen.findByText("正在等待回复")).toBeVisible();
  expect(screen.queryByText("排队中")).toBeNull();
  expect(queue).not.toBeInTheDocument();
  expect(timelineRow(next.id)).toBeVisible();
});

it.each(["codex", "cursor"])(
  "%s 在上一条发送回执到达前按 CLI 策略发送下一条",
  async (runtimeId) => {
    const workChatId = "default-chat";
    const defaultSource = { id: workChatId, lastRuntimeId: "cursor" };
    const pendingInputs: NonNullable<HistoryPage["pendingInputs"]> = [];
    calls.timeline.mockImplementation(() => ({
      messages: [],
      defaultSource,
      pendingInputs: [...pendingInputs],
    }));
    let releaseFirst = () => {};
    const firstReceipt = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const first = "第一条消息";
    const second = "第二条消息";
    calls.send.mockImplementation(
      async ({
        body,
      }: Parameters<typeof SDK.sendMainConversationMessage>[0]) => {
        expect(body.message?.runtimeId).toBe(runtimeId);
        const content = body.message?.text ?? "";
        if (content === first) await firstReceipt;
        const id = createHash("sha256")
          .update(JSON.stringify(["user", "main", body.submissionId]))
          .digest("hex")
          .slice(0, 32);
        const queuedInput = { id, content, workChatId, fromMain: true };
        pendingInputs.push(queuedInput);
        return { data: { queuedInput } };
      },
    );
    const { client } = show();
    if (runtimeId === "cursor") {
      const model = {
        id: "auto",
        name: "Auto",
        permissionLevels: ["default", "auto", "full-access"],
      };
      client.setQueryData(listRuntimesQueryKey(), {
        resources: [
          {
            id: runtimeId,
            enabled: true,
            installed: true,
            state: "ready",
            defaultModel: model.id,
            models: [model],
          },
        ],
      });
      client.setQueryData(
        nativeModelCatalogQueryKey({ runtimeId, accountId: "system" }),
        {
          runtimeId,
          accountId: "system",
          state: "fresh",
          defaultModel: model.id,
          models: [model],
        },
      );
    }
    const user = userEvent.setup();
    const composer = await screen.findByRole("textbox", { name: "输入消息" });
    try {
      await user.type(composer, first);
      await user.keyboard("{Enter}");
      await waitFor(() => expect(calls.send).toHaveBeenCalledOnce());
      expect(timelineRow(first)).toBeVisible();
      await user.type(composer, second);
      await user.keyboard("{Enter}");
      if (runtimeId === "cursor") {
        const queue = await screen.findByRole("region", {
          name: "1 条待发送消息",
        });
        expect(within(queue).getByText(second)).toBeVisible();
        expect(calls.send).toHaveBeenCalledOnce();
      } else {
        await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(2));
        await screen.findByText(second);
        expect(timelineRow(second)).toBeVisible();
        expect(
          screen.queryByRole("region", { name: /条待发送消息/ }),
        ).toBeNull();
      }
    } finally {
      await act(async () => releaseFirst());
    }
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(2));
  },
);

it("主会话连续发送按原发送时间显示，排队与派发交接只显示一条等待提示", async () => {
  const first = { ...turnInput("在安排他处理下", 2), createdAt: 1_000 };
  const second = {
    ...turnInput("科技新闻", 1, "work-b"),
    createdAt: 2_000,
  };
  const queued = ({ id, content, createdAt }: typeof first) => ({
    id,
    content,
    createdAt,
    fromMain: true,
  });
  const active = ({ id, sourceChatId }: typeof first) => ({
    workChatId: sourceChatId,
    sourceWakerId: "w",
    executionId: id,
    inputMessageId: id,
    hasPublicReply: false,
  });
  calls.timeline.mockReturnValue({
    messages: [],
    pendingInputs: [queued(first), queued(second)],
  });
  show();
  await screen.findByText(second.content);
  const firstBubble = timelineRow(first.content);
  const secondBubble = timelineRow(second.content);
  const expectSendOrder = () => {
    expect(timelineRow(first.content)).toBe(firstBubble);
    expect(timelineRow(second.content)).toBe(secondBubble);
    expect(firstBubble.compareDocumentPosition(secondBubble)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  };
  expectSendOrder();
  expect(screen.getAllByText("正在等待回复")).toHaveLength(1);

  calls.timeline.mockReturnValue({
    messages: [second],
    pendingInputs: [queued(first)],
    activeWork: [active(second)],
  });
  mainConversationChanged(1);
  const waiting = await waitFor(
    () => {
      const [button] = waitActions();
      if (!button) throw Error("缺少等待操作");
      return button;
    },
    { timeout: 3000 },
  );
  expect(waiting.closest("[data-role=assistant]")?.previousElementSibling).toBe(
    secondBubble,
  );
  expectSendOrder();
  expect(screen.getAllByText("正在等待回复")).toHaveLength(1);

  const reply = {
    ...turnReply("已重新安排处理", 3, first.id),
    createdAt: 3_000,
  };
  calls.timeline.mockReturnValue({
    messages: [second, first, reply],
    activeWork: [active(second)],
  });
  mainConversationChanged(2);
  expect(await screen.findByText(reply.content)).toBeVisible();
  expectSendOrder();
  expect(screen.getAllByText("正在等待回复")).toHaveLength(1);
  expect(
    screen.getByText("正在等待回复").closest("[data-role=assistant]")
      ?.previousElementSibling,
  ).toBe(timelineRow(reply.content));
});

function timelineRow(id: string, selector?: string) {
  const row = screen
    .getByText(id, { selector })
    .closest<HTMLElement>("[data-message-id]");
  if (!row) throw new Error(`未找到主会话消息 ${id}`);
  return row;
}

function sourceItem(row: HTMLElement) {
  return within(openMessageMenu(row)).getByRole("menuitem", {
    name: "打开会话",
  });
}

function waitActions() {
  return screen.getAllByText("正在等待回复").flatMap((item) => {
    const row = item.closest<HTMLElement>("[data-role=assistant]");
    return row
      ? within(row).queryAllByRole("button", { name: "更多操作" })
      : [];
  });
}

function openMessageMenu(row: HTMLElement) {
  fireEvent.keyDown(within(row).getByRole("button", { name: "更多操作" }), {
    key: "Enter",
  });
  return screen.getByRole("menu");
}

function serveMainHistory(
  read: (query: HistoryRequest) => HistoryPage | Promise<HistoryPage>,
) {
  calls.history.mockImplementation(async (request) => ({
    data: {
      id: `main-${request.path.subjectId}`,
      ...request.path,
      activeWork: [],
      ...(await read(request)),
    },
  }));
}

it("主会话显示首条、跨天和超过十五分钟的时间分隔，早页接上后按实际相邻消息判断", async () => {
  const previous = {
    ...turnInput("昨天的交办", 1),
    createdAt: new Date(2026, 10, 26, 23, 54).getTime(),
  };
  const first = {
    ...turnReply("今天的第一条回复", 2, previous.id),
    createdAt: new Date(2026, 10, 27, 0, 2).getTime(),
  };
  const withinGap = {
    ...turnReply("刚好间隔十五分钟", 3, previous.id),
    createdAt: new Date(2026, 10, 27, 0, 17).getTime(),
  };
  const afterGap = {
    ...turnReply("超过十五分钟后回复", 4, previous.id),
    createdAt: new Date(2026, 10, 27, 0, 33).getTime(),
  };
  serveMainHistory(({ query }) =>
    query?.beforeSequence === first.sequence
      ? { messages: [previous] }
      : {
          messages: [first, withinGap, afterGap],
          hasMore: true,
          nextBeforeSequence: first.sequence,
        },
  );
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 27, 12));
  try {
    show();
    const firstTime = await screen.findByText("今天 00:02", {
      selector: "time",
    });
    expect(firstTime.nextElementSibling).toBe(timelineRow(first.id));
    expect(screen.queryByText("今天 00:17")).toBeNull();
    expect(timelineRow(withinGap.id).previousElementSibling).toBe(
      timelineRow(first.id),
    );
    const laterTime = screen.getByText("今天 00:33", { selector: "time" });
    expect(laterTime.nextElementSibling).toBe(timelineRow(afterGap.id));
    expect(
      await within(timelineRow(first.id)).findByText("伙伴 A"),
    ).toBeVisible();
    expect(within(timelineRow(afterGap.id)).queryByText("伙伴 A")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
    const previousTime = await screen.findByText("昨天 23:54", {
      selector: "time",
    });
    expect(previousTime.nextElementSibling).toBe(timelineRow(previous.id));
    expect(firstTime.previousElementSibling).toBe(timelineRow(previous.id));
  } finally {
    vi.useRealTimers();
  }
});

it("上滚提前加载旧页，插入后在原位置继续读同一条消息", async () => {
  const older = turnInput("19:58 的旧消息", 1);
  const reading = turnInput("20:10 正在读的消息", 2);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const requestedEarlier = vi.fn();
  serveMainHistory(async ({ query }) => {
    if (query?.beforeSequence === reading.sequence) {
      requestedEarlier();
      await pending;
      return { messages: [older] };
    }
    return {
      messages: [reading],
      hasMore: true,
      nextBeforeSequence: reading.sequence,
    };
  });
  show();
  await screen.findByText(reading.content);
  const row = timelineRow(reading.content);
  const viewport = row.closest<HTMLDivElement>("[data-chat-scroll-viewport]");
  if (!viewport) throw new Error("缺少主会话滚动区");
  const prependHeight = () =>
    viewport.querySelector(`[data-message-id="${older.id}"]`) ? 400 : 0;
  Object.defineProperties(viewport, {
    clientHeight: { configurable: true, value: 400 },
    scrollHeight: { configurable: true, get: () => 1_000 + prependHeight() },
  });
  viewport.getBoundingClientRect = () => new DOMRect(0, 0, 600, 400);
  row.getBoundingClientRect = () =>
    new DOMRect(0, 320 + prependHeight() - viewport.scrollTop, 600, 60);
  viewport.scrollTop = 500;
  fireEvent.scroll(viewport);
  expect(requestedEarlier).not.toHaveBeenCalled();
  viewport.scrollTop = 300;
  fireEvent.scroll(viewport);
  await waitFor(() => expect(requestedEarlier).toHaveBeenCalledOnce());
  expect(
    screen.getByRole("button", { name: "正在加载更早消息" }),
  ).toBeDisabled();
  expect(row.getBoundingClientRect().top).toBe(20);
  await act(async () => release());
  await screen.findByText(older.content);
  expect(timelineRow(reading.content)).toBe(row);
  expect(row.getBoundingClientRect().top).toBe(20);
  expect(viewport.scrollTop).toBe(700);
});

it("较早的发送失败随历史加载，按提交时间显示并标记失败", async () => {
  const previous = { ...turnInput("上午交办", 1), createdAt: 1_000 };
  const latest = { ...turnInput("会话", 2), createdAt: 3_000 };
  const failed = {
    id: "failed-greeting",
    content: "你好呀",
    createdAt: 2_000,
    failureCode: "RuntimeModelSelectionFailed",
  };
  serveMainHistory(({ query }) =>
    query?.beforeSequence === latest.sequence
      ? { messages: [previous] }
      : {
          messages: [latest],
          pendingInputs: [failed],
          hasMore: true,
          nextBeforeSequence: latest.sequence,
        },
  );
  const { container } = show();
  await screen.findByText(latest.content);
  expect(screen.queryByText(failed.content)).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
  await screen.findByText(failed.content);
  expect(
    [...container.querySelectorAll("[data-message-id]")].map((node) =>
      node.getAttribute("data-message-id"),
    ),
  ).toEqual([previous.id, failed.id, latest.id]);
  expect(
    within(timelineRow(failed.content)).getByText("发送失败"),
  ).toBeVisible();
  expect(screen.queryByRole("alert")).toBeNull();
});

function earlierCursors() {
  return calls.history.mock.calls
    .map(([request]) => request.query?.beforeSequence)
    .filter((cursor) => cursor !== undefined);
}

it("主会话上翻历史时保留伙伴答复，隐藏派工的独立失败行", async () => {
  const input = turnInput("请分别整理两项资料", 1, "default-chat");
  const assignment = {
    ...turnReply("", 2, input.id, "worker-chat"),
    id: "legacy-failed-dispatch",
    role: "assignment",
    failureCode: "RuntimeWatchdogToolLoop",
  };
  const reply = turnReply("资料整理未能完成。", 3, input.id, "default-chat");
  serveMainHistory(({ query }) =>
    query?.beforeSequence === reply.sequence
      ? { messages: [input, assignment] }
      : {
          messages: [reply],
          hasMore: true,
          nextBeforeSequence: reply.sequence,
        },
  );
  const { container } = show();
  await screen.findByText(reply.content);
  await userEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
  await screen.findByText(input.content);
  expect(screen.getByText(reply.content)).toBeVisible();
  expect(screen.queryByText("执行失败")).toBeNull();
  expect(
    container.querySelector(`[data-message-id="${assignment.id}"]`),
  ).toBeNull();
});

it("主会话深链接直接读取原消息窗口，双向翻页并在重叠时合并缺口", async () => {
  const original = turnInput("要直接定位的早期交办", 13);
  const earlier = turnReply("定位窗口之前的消息", 6);
  const later = turnReply("两个窗口之间的消息", 61);
  const latest = turnReply("最近窗口的权威消息", 120);
  const overlap = { ...latest, content: "定位分页中的重叠副本" };
  serveMainHistory(({ query }) => {
    if (query?.aroundMessageId === original.id)
      return {
        messages: [original],
        hasMore: true,
        nextBeforeSequence: 13,
        hasNewer: true,
        nextAfterSequence: 13,
      };
    if (query?.beforeSequence === 13) return { messages: [earlier] };
    if (query?.afterSequence === 13)
      return { messages: [later, overlap], hasNewer: false };
    if (query?.beforeSequence || query?.afterSequence)
      throw new Error("不应读取未请求的消息窗口");
    return { messages: [latest], hasMore: true, nextBeforeSequence: 120 };
  });
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    const user = userEvent.setup();
    const { container } = show(
      undefined,
      `?message=${encodeURIComponent(original.id)}`,
    );
    await screen.findByText(original.content);
    await waitFor(() =>
      expect(jump.mock.contexts).toContain(timelineRow(original.content)),
    );
    expect(earlierCursors()).toEqual([]);
    expect(
      calls.history.mock.calls.filter(
        ([request]) => request.query?.aroundMessageId,
      ),
    ).toHaveLength(1);
    expect(screen.getByText(latest.content)).toBeVisible();

    await user.click(screen.getByRole("button", { name: "加载更早消息" }));
    expect(await screen.findByText(earlier.content)).toBeVisible();
    expect(earlierCursors()).toEqual([13]);
    await user.click(screen.getByRole("button", { name: "加载其间消息" }));
    expect(await screen.findByText(later.content)).toBeVisible();
    expect(screen.queryByText(overlap.content)).toBeNull();
    expect(screen.queryByRole("button", { name: "加载其间消息" })).toBeNull();
    mainConversationChanged(2);
    await waitFor(() =>
      expect(
        calls.history.mock.calls.filter(
          ([request]) => request.query?.aroundMessageId === original.id,
        ),
      ).toHaveLength(2),
    );
    await screen.findByText(original.content);
    expect(screen.getByText(later.content)).toBeVisible();
    expect(
      [...container.querySelectorAll("[data-message-id]")].map((node) =>
        node.getAttribute("data-message-id"),
      ),
    ).toEqual([earlier.id, original.id, later.id, latest.id]);
  } finally {
    jump.mockRestore();
  }
});

it("跨窗引用的定位读取失败可以就地重试，空窗定位明确原话不可用", async () => {
  const missingId = "missing-public-message";
  const reply = {
    ...turnInput("引用早期已删除消息的用户发言", 120),
    replyToMessageId: missingId,
  };
  let attempts = 0;
  serveMainHistory(({ query }) => {
    if (query?.aroundMessageId === missingId) {
      if (attempts++ === 0) throw new ApiError("定位暂时失败", "Internal", 500);
      return { messages: [], hasMore: false, hasNewer: false };
    }
    if (query?.beforeSequence) throw new Error("支持定位的 Core 不应逐页扫描");
    return { messages: [reply], hasMore: true, nextBeforeSequence: 120 };
  });
  const user = userEvent.setup();
  show();
  await screen.findByText(reply.content);
  expect(attempts).toBe(0);
  await user.click(messageQuote(reply.id));
  const row = within(timelineRow(reply.id));
  await user.click(await row.findByRole("button", { name: "重试" }));
  expect(await row.findByText("原消息不可用")).toBeVisible();
  expect(attempts).toBe(2);
  expect(earlierCursors()).toEqual([]);
});

it("较早的派工定位到上下文窗外的原交办，无需逐页向早读取", async () => {
  const input = turnInput("派工所关联的早期原交办", 20);
  const assignment = {
    ...turnReply("相隔较远的派工", 110, input.id),
    role: "assignment" as const,
  };
  const latest = turnReply("最近一批消息", 300);
  serveMainHistory(({ query }) => {
    if (query?.aroundMessageId === assignment.id)
      return { messages: [assignment], hasNewer: true, nextAfterSequence: 110 };
    if (query?.aroundMessageId === input.id)
      return { messages: [input], hasNewer: true, nextAfterSequence: 20 };
    if (query?.beforeSequence) throw new Error("不应逐页读取派工前面的历史");
    return { messages: [latest], hasMore: true, nextBeforeSequence: 300 };
  });
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    show(undefined, `?message=${encodeURIComponent(assignment.id)}`);
    expect(await screen.findByText(input.content)).toBeVisible();
    await waitFor(() =>
      expect(jump.mock.contexts).toContain(timelineRow(input.content)),
    );
    expect(earlierCursors()).toEqual([]);
    expect(
      calls.history.mock.calls.flatMap(
        ([{ query }]) => query?.aroundMessageId ?? [],
      ),
    ).toEqual([assignment.id, input.id]);
  } finally {
    jump.mockRestore();
  }
});

it("定位窗口被拒绝时撤下原会话内容", async () => {
  const latest = turnReply("曾显示的最近一条消息", 120);
  serveMainHistory(({ query }) => {
    if (query?.aroundMessageId)
      throw new ApiError("会话已不可访问", "Forbidden", 403);
    return { messages: [latest], hasMore: true, nextBeforeSequence: 120 };
  });
  const { router } = show();
  expect(await screen.findByText(latest.content)).toBeVisible();
  await act(async () => {
    await router.navigate("?message=old-message");
  });
  expect(await screen.findByText("会话已不可访问")).toBeVisible();
  expect(screen.queryByText(latest.content)).toBeNull();
  expect(earlierCursors()).toEqual([]);
});

it("早期公开正文记录可在独立定位窗口中直接打开", async () => {
  const record = {
    ...turnReply("早期公开正文记录", 10),
    sourceChatId: undefined,
  };
  const latest = turnReply("最近窗口仍独立持有", 200);
  serveMainHistory(({ query }) => {
    if (query?.aroundMessageId === record.id)
      return { messages: [record], hasNewer: true, nextAfterSequence: 10 };
    if (query?.beforeSequence) throw new Error("记录应直接读取定位窗口");
    return { messages: [latest], hasMore: true, nextBeforeSequence: 200 };
  });
  show(undefined, `?record=${encodeURIComponent(record.id)}`);
  const panel = await screen.findByRole("region", { name: "工作会话" });
  expect(await within(panel).findByText(record.content)).toBeVisible();
  expect(earlierCursors()).toEqual([]);
});

function messageQuote(reply: string) {
  return within(timelineRow(reply)).getByRole("button", {
    name: /定位原消息/,
  });
}

function conversationViewport(message: string) {
  const viewport = timelineRow(message).closest<HTMLElement>(
    "[data-chat-scroll-viewport]",
  );
  if (!viewport) throw new Error("缺少主会话消息滚动区");
  Object.defineProperties(viewport, {
    scrollHeight: { configurable: true, value: 1200 },
    clientHeight: { configurable: true, value: 300 },
  });
  return viewport;
}

it("已删除的默认会话记录显示资源插画，并可返回主会话", async () => {
  const question = turnInput("仍可查看的公开消息", 1, "");
  serveMainHistory(({ query }) =>
    query?.aroundMessageId
      ? { messages: [], hasMore: false, hasNewer: false }
      : { messages: [question], hasMore: false },
  );
  const { router } = show(undefined, "?record=removed&default=1");
  const missing = await screen.findByRole("region", {
    name: "工作会话已不可用",
  });
  expect(missing.querySelector("img")).toHaveAttribute(
    "src",
    expect.stringContaining("resource-unavailable.webp"),
  );
  await userEvent.click(
    within(missing).getByRole("link", { name: "返回主会话" }),
  );
  expect(router.state.location.search).toBe("");
  expect(await screen.findByText(question.content)).toBeVisible();
});

it("消息菜单定位默认会话旧页，途经两个输入区时保留各自的草稿", async () => {
  const original = turnReply("上轮公开的交付问题", 1, undefined, "");
  const request = {
    ...turnInput("请对照上轮的问题", 2, ""),
    replyToMessageId: original.id,
  };
  const reply = turnReply("请提供项目名称", 3, request.id, "");
  serveMainHistory(({ query }) =>
    query?.beforeSequence === reply.sequence
      ? { messages: [original, request], hasMore: false }
      : {
          messages: [reply],
          hasMore: true,
          nextBeforeSequence: reply.sequence,
        },
  );
  const user = userEvent.setup();
  const { router, back } = show();
  await screen.findByText(reply.content);
  const more = within(timelineRow(reply.id)).getByRole("button", {
    name: "更多操作",
  });

  const editor = screen.getByRole("textbox", { name: "输入消息" });
  await user.type(editor, "沿用这份草稿");
  more.focus();
  await user.keyboard("{Enter}{Enter}");
  expect(new URLSearchParams(router.state.location.search).get("record")).toBe(
    reply.id,
  );
  expect(screen.queryByRole("dialog")).toBeNull();
  const record = within(
    await screen.findByRole("region", { name: "默认会话" }),
  );
  const defaultRequest = await record.findByText(request.content, {
    selector: "p",
  });
  expect(defaultRequest).toBeVisible();
  expect(defaultRequest.closest(".ui-th-user__bubble")).toHaveClass(
    "bg-user-message-background",
    "text-user-message-content",
  );
  expect(record.getByText(reply.content)).toBeVisible();
  const defaultEditor = record.getByRole("textbox", { name: "输入消息" });
  expect(
    defaultEditor.closest(".ui-ccc")?.querySelector(".ui-ccc__foot"),
  ).toBeVisible();
  expect(defaultEditor).not.toBe(editor);
  expect(defaultEditor).not.toHaveTextContent("沿用这份草稿");
  await user.type(defaultEditor, "默认会话草稿");

  await user.click(record.getByRole("button", { name: /定位原消息/ }));
  expect(
    await record.findByText(original.content, { selector: "p" }),
  ).toBeVisible();
  expect(new URLSearchParams(router.state.location.search).get("record")).toBe(
    reply.id,
  );
  await back();
  expect(screen.queryByRole("region", { name: "默认会话" })).toBeNull();
  expect(editor).toHaveTextContent("沿用这份草稿");
  fireEvent.click(sourceItem(timelineRow(reply.id, "p")));
  expect(await screen.findByRole("region", { name: "默认会话" })).toBeVisible();
  expect(defaultEditor).toHaveTextContent("默认会话草稿");
  expect(earlierCursors()).toEqual([reply.sequence]);
  expect(calls.source).not.toHaveBeenCalled();
});

it("默认会话在原交办后保持接纳后的等待，并就地处理来源审批", async () => {
  const opener = turnInput("已有默认交谈", 1, "");
  const answer = turnReply("打开默认会话的答复", 2, opener.id, "");
  const input = turnInput("仅在默认会话里派出的交办", 3, "private-work");
  const workActivity = {
    workChatId: input.sourceChatId,
    inputMessageId: input.id,
    executionId: "private-execution",
    sourceWakerId: "w",
    hasPublicReply: false,
  };
  let waitingApproval = false;
  serveMainHistory(({ query }) => ({
    messages: query?.defaultConversation
      ? [opener, answer, input]
      : [opener, answer],
    activeWork: query?.defaultConversation
      ? [{ ...workActivity, waitingApproval }]
      : [],
  }));
  const sourceChat = {
    ...work,
    id: input.sourceChatId,
    activeExecutionId: workActivity.executionId,
  };
  calls.source.mockResolvedValue({
    data: {
      chat: { ...sourceChat, pendingApprovals: [approval] },
      resources: [],
    },
  });
  show(undefined, `?record=${encodeURIComponent(answer.id)}`);
  const record = within(
    await screen.findByRole("region", { name: "默认会话" }),
  );
  const waiting = await record.findByText("正在等待回复");
  const inputRow = timelineRow(input.id);
  expect(inputRow.compareDocumentPosition(waiting)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(calls.source).not.toHaveBeenCalled();

  waitingApproval = true;
  mainConversationChanged(1);
  const request = await record.findByRole("region", { name: "等待工具审批" });
  expect(inputRow.compareDocumentPosition(request)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  expect(record.queryByText("正在等待回复")).toBeNull();
  calls.approve.mockImplementation(async () => {
    waitingApproval = false;
    return { data: {} };
  });
  await userEvent.click(
    within(request).getByRole("button", { name: /^允许本次/ }),
  );
  await waitFor(() => expect(request).not.toBeInTheDocument());
  expect(calls.approve.mock.lastCall?.[0]).toMatchObject({
    path: {
      ...workPath,
      workChatId: input.sourceChatId,
      approvalId: approval.approvalId,
    },
    body: { optionId: "allow" },
  });
  expect(calls.ordinaryApprove).not.toHaveBeenCalled();
});

it("伙伴答复菜单打开固定默认 Chat", async () => {
  const defaultSource = { id: "default-chat" };
  const reply = turnReply(
    "固定默认 Chat 的答复",
    2,
    undefined,
    defaultSource.id,
  );
  serveMainHistory(() => ({ messages: [reply], defaultSource }));
  calls.source.mockResolvedValue({
    data: {
      chat: { ...work, id: defaultSource.id },
      executionTraceAvailable: true,
      privateContinuation: true,
      resources: [
        {
          id: "private-message",
          executionId: "private-execution",
          role: "assistant",
          status: "completed",
          displayParts: [
            {
              id: "step",
              type: "reasoning",
              text: "第一行\n第二行\n第三行\n第四行",
            },
            { id: "answer", type: "text", text: "默认会话的完整回复" },
          ],
          createdSequence: 1,
        },
      ],
    },
  });
  const { router, back } = show();
  const publicCard = (await screen.findByText(reply.content)).closest(
    "[data-chat-message-card]",
  );
  expect(publicCard).toHaveClass("bg-message-card-background");

  fireEvent.click(sourceItem(timelineRow(reply.id)));
  expect(new URLSearchParams(router.state.location.search).get("source")).toBe(
    defaultSource.id,
  );
  await waitFor(() =>
    expect(calls.source).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { ...workPath, workChatId: defaultSource.id },
      }),
    ),
  );
  const answer = await screen.findByText("默认会话的完整回复");
  const view = answer.closest<HTMLElement>("[data-ordinary-conversation]");
  if (!view) throw new Error("默认会话没有使用普通会话布局");
  expect(answer.closest(".ui-ansc")).toBeVisible();
  expect(
    view.querySelector('[data-thinking-preview="head"]'),
  ).toHaveTextContent("第四行");
  expect(
    within(view).getByRole("button", { name: "查看执行轨迹" }),
  ).toBeVisible();
  await waitFor(() => expect(view.querySelector(".ui-ccc")).toBeVisible());
  expect(
    view.querySelector(".ui-ccc")?.closest("[data-ordinary-column].ui-th"),
  ).toHaveClass("max-w-chat-thread");
  await back();
  expect(
    (await screen.findByText(reply.content)).closest(
      "[data-chat-message-card]",
    ),
  ).toHaveClass("bg-message-card-background");
  expect(answer).not.toBeInTheDocument();
});

it("默认 Chat 的待办入口打开原始会话与审批", async () => {
  const defaultSource = { id: "default-chat" };
  serveMainHistory(({ query }) => ({
    messages: [],
    defaultSource,
    activeWork: query?.defaultConversation
      ? [
          {
            workChatId: defaultSource.id,
            executionId: "private-execution",
            defaultConversation: true,
            defaultSource: true,
            waitingApproval: true,
          },
        ]
      : [],
  }));
  calls.source.mockResolvedValue({
    data: {
      chat: {
        ...work,
        id: defaultSource.id,
        activeExecutionId: "private-execution",
        pendingApprovals: [approval],
        waitingApproval: true,
      },
      resources: [],
    },
  });

  show(
    undefined,
    `?request=${approval.approvalId}&requestChat=${defaultSource.id}`,
  );
  await waitFor(() =>
    expect(calls.source).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { ...workPath, workChatId: defaultSource.id },
      }),
    ),
  );
  expect(
    await screen.findByRole("region", { name: "等待工具审批" }),
  ).toBeVisible();
});

it("默认会话合并同一伙伴的回复，并在历史回信正文中署名", async () => {
  const opener = turnInput("打开默认聊天", 1, "");
  const answer = turnReply("默认聊天答复", 2, opener.id, "");
  const input = turnInput("默认会话中的新交办", 3, "private-work");
  const progress = turnReply("我来处理这次交办", 4, input.id, "private-work");
  const result = turnReply("这是这次交办的结果", 5, input.id, "private-work");
  const receipt = {
    ...turnReply(
      "我是 Lumi，收到你的消息了。",
      6,
      input.id,
      "lumi-work",
      "lumi",
    ),
    id: "legacy-default-lumi-reply",
    sourceReadOnly: true,
  };
  serveMainHistory(({ query }) => ({
    messages: query?.defaultConversation
      ? [opener, answer, input, progress, result, receipt]
      : [opener, answer, progress, result],
  }));
  const { client } = show(
    undefined,
    `?record=${encodeURIComponent(answer.id)}`,
  );
  client.setQueryData(getWakerQueryKey({ path: { wakerId: "lumi" } }), {
    id: "lumi",
    name: "Lumi",
  });
  const record = within(
    await screen.findByRole("region", { name: "默认会话" }),
  );
  const first = (await record.findByText(progress.content)).closest(
    "[data-message-id]",
  );
  const last = record.getByText(result.content).closest("[data-message-id]");
  expect(first?.nextElementSibling).toBe(last);
  expect(first?.querySelector(".ui-ansc")).toBeVisible();
  expect(last?.querySelector(".ui-ansc")).toBeVisible();
  expect(first?.querySelector("[data-avatar-hover]")).toBeNull();
  expect(last?.querySelector("[data-avatar-hover]")).toBeNull();
  const body = await record.findByText(`Lumi: ${receipt.content}`);
  const reply = body.closest<HTMLElement>("[data-message-id]");
  if (!reply) throw new Error("缺少伙伴回信");
  expect(body.closest("[data-chat-message-bubble]")).toBeVisible();
  expect(await within(reply).findByText("伙伴 A")).toBeVisible();
  expect(
    record.getByRole("link", { name: "打开Lumi的主会话" }),
  ).toHaveAttribute("href", "/chat/main/waker/lumi");
});

it("团队默认记录定位早页，并保留负责人变更前后的问答", async () => {
  const newerInput = turnInput("新问答的输入", 130, "");
  const latest = turnReply("更新的一条回复", 150, newerInput.id, "");
  const other = turnReply("另一项工作的结果", 140, undefined, "other-work");
  const olderOwnerInput = turnInput("旧负责人接收的输入", 144, "");
  const olderOwner = turnReply(
    "旧负责人的一条回复",
    145,
    olderOwnerInput.id,
    "",
    "old",
  );
  const request = turnInput("旧交办实际文本", 40, "");
  const reply = turnReply("该交办的直答", 80, request.id, "");
  const pages = new Map<number | undefined, HistoryPage>([
    [
      undefined,
      {
        messages: [newerInput, other, olderOwnerInput, olderOwner, latest],
        nextBeforeSequence: 130,
        hasMore: true,
      },
    ],
    [130, { messages: [reply], nextBeforeSequence: 80, hasMore: true }],
    [80, { messages: [request], hasMore: false }],
  ]);
  serveMainHistory(({ query }) => {
    const page = pages.get(query?.beforeSequence);
    if (!page) throw Error("读取了无关历史页");
    return query && "defaultConversation" in query
      ? {
          ...page,
          messages: page.messages?.filter(({ id }) => id !== other.id),
        }
      : page;
  });
  show(undefined, `?record=${encodeURIComponent(reply.id)}`, "team");
  const expectedCursors = [130, 130, 80];
  await waitFor(() => expect(earlierCursors()).toEqual(expectedCursors), {
    timeout: 5000,
  });
  const record = within(screen.getByRole("region", { name: "默认会话" }));
  expect(await record.findByText(request.content)).toBeVisible();
  expect(record.getByText(reply.content)).toBeVisible();
  expect(record.getByText(latest.content)).toBeVisible();
  expect(record.getByText(newerInput.content)).toBeVisible();
  expect(record.queryByText(other.content)).toBeNull();
  expect(record.getByText(olderOwner.content)).toBeVisible();
  expect(record.getByText(olderOwnerInput.content)).toBeVisible();
  expect(earlierCursors()).toEqual(expectedCursors);
  expect(calls.source).not.toHaveBeenCalled();
});

it("默认会话发送只公开伙伴答复，显式点回复才带引用", async () => {
  const input = turnInput("公开原话", 1, "");
  const response = turnReply("默认会话的入口", 2, input.id, "");
  const publicRows = [input, response];
  const defaultRows: PublicMessage[] = [...publicRows];
  let queued:
    | {
        input: PublicMessage;
        answer: ReturnType<typeof turnReply>;
        pending: NonNullable<
          GetMainConversationResponse["pendingInputs"]
        >[number];
      }
    | undefined;
  let nextSequence = 3;
  serveMainHistory(({ query }) => ({
    messages:
      query && "defaultConversation" in query
        ? [...defaultRows]
        : [...publicRows],
    pendingInputs:
      query && "defaultConversation" in query && queued ? [queued.pending] : [],
  }));
  calls.send.mockImplementation(
    async ({ body }: Parameters<typeof SDK.sendMainConversationMessage>[0]) => {
      expect(
        body && "defaultConversation" in body && body.defaultConversation,
      ).toBe(true);
      const content = body?.message?.text;
      const submissionId = body?.submissionId;
      if (!content || !submissionId) throw Error("缺少默认会话输入");
      const id = createHash("sha256")
        .update(JSON.stringify(["user", "main-w", submissionId]))
        .digest("hex")
        .slice(0, 32);
      const row = {
        ...turnInput(id, nextSequence++, ""),
        content,
        replyToMessageId: body.replyToMessageId,
      };
      const answer = turnReply(
        `伙伴答复 ${nextSequence}`,
        nextSequence++,
        id,
        "",
      );
      if (row.sequence === 3) {
        queued = {
          input: row,
          answer,
          pending: {
            id,
            content,
            workChatId: "",
            sourceMessageId: "",
            createdAt: Date.now(),
          },
        };
        return { data: { queuedInput: queued.pending } };
      }
      defaultRows.push(row, answer);
      publicRows.push(answer);
      return { data: { message: row } };
    },
  );

  const user = userEvent.setup();
  const { back, client } = show();
  await screen.findByText(response.content);
  const publicViewport = conversationViewport(response.content);
  await user.click(
    within(timelineRow(response.id)).getByRole("button", { name: "更多操作" }),
  );
  await user.click(await screen.findByRole("menuitem", { name: "打开会话" }));
  const record = within(
    await screen.findByRole("region", { name: "默认会话" }),
  );
  expect(
    await record.findByText(response.content, { selector: "p" }),
  ).toBeVisible();
  const editor = record.getByRole("textbox", { name: "输入消息" });
  const subject = { subjectType: "waker", subjectId: "w" } as const;
  for (const [index, content] of [
    "第一句仅默认会话可见",
    "第二句仍是普通发送",
  ].entries()) {
    await user.type(editor, content);
    await user.click(record.getByRole("button", { name: "发送消息" }));
    await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(index + 1));
    expect(
      calls.send.mock.calls[index]?.[0].body.replyToMessageId,
    ).toBeUndefined();
    expect(calls.send.mock.calls[index]?.[0].body.message.text).toBe(content);
    await waitFor(() => expect(client.isMutating()).toBe(0));
    if (queued) {
      expect(await record.findByText(content, { selector: "p" })).toBeVisible();
      expect(
        client.getQueryData(mainConversationOptions(subject).queryKey)?.pages[0]
          ?.pendingInputs,
      ).toEqual([]);
      const answer = queued.answer;
      defaultRows.push(queued.input, answer);
      publicRows.push(answer);
      queued = undefined;
      mainConversationChanged(1);
      expect(
        await record.findByText(answer.content, { selector: "p" }),
      ).toBeVisible();
    }
    expect(
      client
        .getQueryData(mainConversationOptions(subject, true).queryKey)
        ?.pages[0]?.messages?.some((row) => row.content === content),
    ).toBe(true);
    expect(await record.findByText(content, { selector: "p" })).toBeVisible();
  }
  expect(record.queryAllByRole("button", { name: /定位原消息/ })).toHaveLength(
    0,
  );
  const selected = (
    await record.findByText(response.content)
  ).closest<HTMLElement>("[data-message-id]");
  if (!selected) throw new Error("缺少普通会话的消息行");
  await user.click(within(selected).getByRole("button", { name: "回复" }));
  await user.type(editor, "仅此句手动引用");
  await user.click(record.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(3));
  expect(calls.send.mock.lastCall?.[0].body.replyToMessageId).toBe(response.id);
  expect(
    await record.findByRole("button", { name: /定位原消息/ }),
  ).toBeVisible();
  await waitFor(() => expect(client.isMutating()).toBe(0));

  await back();
  const main = within(publicViewport);
  expect(await main.findByText("伙伴答复 8")).toBeVisible();
  for (const content of [
    "第一句仅默认会话可见",
    "第二句仍是普通发送",
    "仅此句手动引用",
  ])
    expect(main.queryByText(content)).toBeNull();
});

it("默认会话的附件和代码引用沿用已授权的原工作范围", async () => {
  const first = turnInput("默认会话的原公开输入", 1, "");
  const answer = turnReply("打开这段默认会话", 2, first.id, "");
  const workChatId = "default-worker";
  const workspaceDirectory = "/project/default";
  const filePath = "attachments/sent/received.md";
  const codePath = "src/record.ts";
  const input = {
    ...turnInput("默认会话的工作交办", 3, workChatId),
    attachments: [{ name: "received.md", path: filePath, managed: true }],
    codeReferences: [{ path: codePath, startLine: 2, endLine: 3 }],
  };
  serveMainHistory(({ query }) => ({
    messages:
      query && "defaultConversation" in query
        ? [first, answer, input]
        : [first, answer],
  }));
  calls.source.mockResolvedValue({
    data: { chat: { id: workChatId, workspaceDirectory } },
  });
  calls.resolveFile.mockImplementation(async (_id, path, baseDirectory) => {
    const root = baseDirectory || "/managed/attachments";
    return {
      status: "resolved",
      canonicalPath: `${root}/${path}`,
      workspaceRoot: root,
      sourceRoots: [root],
    };
  });
  const user = userEvent.setup();
  show(undefined, `?record=${encodeURIComponent(answer.id)}`);
  const record = within(
    await screen.findByRole("region", { name: "默认会话" }),
  );
  await user.click(await record.findByRole("button", { name: "received.md" }));
  expect(calls.resolveFile).toHaveBeenCalledWith(workChatId, filePath, "");
  await user.click(record.getByRole("button", { name: /record\.ts/ }));
  expect(calls.resolveFile).toHaveBeenCalledWith(
    workChatId,
    codePath,
    workspaceDirectory,
  );
});

it.each([false, true])("工作会话深链定位原执行，冷打开=%s", async (cold) => {
  const workChatId = "shared-old-work";
  const executionId = "earlier-execution";
  const publication = {
    ...turnReply("较早执行发布的结果", 1, undefined, workChatId),
    forkExecutionId: executionId,
  };
  calls.timeline.mockReturnValue({ messages: cold ? [] : [publication] });
  calls.source.mockImplementation(async ({ path, query }) => {
    expect(path.workChatId).toBe(workChatId);
    return {
      data: {
        chat: { id: workChatId, wakerId: "w" },
        ...(query?.beforeSequence === 50
          ? {
              publishedMessages: [
                {
                  id: publication.id,
                  executionId,
                  content: publication.content,
                },
              ],
              resources: [
                {
                  id: executionId,
                  role: "assistant",
                  status: "completed",
                  executionId,
                  fork: { available: true },
                  readable: true,
                  displayParts: [
                    {
                      id: "earlier-text",
                      type: "text",
                      text: "较早执行的原生答复",
                    },
                  ],
                  createdSequence: 10,
                },
              ],
              hasMore: false,
            }
          : {
              forkLatestExecutionId: "newer-execution",
              resources: [
                {
                  id: "newer-work-input",
                  role: "user",
                  content: "同来源的另外一次交办",
                  createdSequence: 50,
                },
              ],
              hasMore: true,
              nextBeforeSequence: 50,
            }),
      },
    };
  });
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    const { router } = show(
      undefined,
      cold
        ? `?source=${workChatId}&message=${encodeURIComponent(publication.id)}`
        : "",
    );
    if (!cold) {
      await screen.findByText(publication.content);
      await userEvent.click(
        within(timelineRow(publication.id)).getByRole("button", {
          name: "更多操作",
        }),
      );
      await userEvent.click(
        await screen.findByRole("menuitem", { name: "打开会话" }),
      );
    }
    expect(
      new URLSearchParams(router.state.location.search).get("source"),
    ).toBe(workChatId);
    expect(
      new URLSearchParams(router.state.location.search).get("message"),
    ).toBe(publication.id);
    await waitFor(() =>
      expect(
        calls.source.mock.calls.some(
          ([options]) => options.query?.beforeSequence === 50,
        ),
      ).toBe(true),
    );
    const answer = await screen.findByText("较早执行的原生答复");
    const answerRow = answer.closest<HTMLElement>("[data-message-id]");
    if (!answerRow) throw new Error("缺少原执行消息");
    await waitFor(() => expect(jump.mock.contexts).toContain(answerRow));
    const row = within(answerRow);
    expect(
      row.queryByRole("button", { name: "阅读操作" }),
    ).not.toBeInTheDocument();
    calls.fork.mockResolvedValue({ data: {} });
    await userEvent.click(row.getByRole("button", { name: "分支到新聊天" }));
    expect(calls.fork).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: { chatId: workChatId },
        body: { executionId, clientRequestId: expect.any(String) },
      }),
    );
  } finally {
    jump.mockRestore();
  }
});

it("同一伙伴的两条简报打开完整的普通会话，续聊只出现在这里", async () => {
  const user = userEvent.setup();
  const workChatId = "partner-default-chat";
  const smallTalk = turnReply("在呢", 1, undefined, workChatId);
  const news = turnReply("新闻查好了", 2, undefined, workChatId);
  calls.timeline.mockReturnValue({ messages: [smallTalk, news] });
  calls.source.mockResolvedValue({
    data: {
      chat: { id: workChatId, wakerId: "w" },
      privateContinuation: true,
      resources: [
        { id: "hello", role: "user", content: "你好", createdSequence: 1 },
        {
          id: "answer-hello",
          executionId: "answer-hello",
          role: "assistant",
          status: "completed",
          displayParts: [{ type: "text", text: "你好，今天想聊什么？" }],
          createdSequence: 2,
        },
        {
          id: "check-news",
          role: "user",
          content: "查一下今天的新闻",
          createdSequence: 3,
        },
        {
          id: "answer-news",
          executionId: "answer-news",
          role: "assistant",
          status: "completed",
          displayParts: [{ type: "text", text: "今天的新闻完整内容。" }],
          createdSequence: 4,
        },
      ],
      publishedMessages: [
        {
          id: smallTalk.id,
          executionId: "answer-hello",
          content: smallTalk.content,
        },
        { id: news.id, executionId: "answer-news", content: news.content },
      ],
    },
  });
  let finishSend = () => {};
  const received = new Promise<void>((resolve) => {
    finishSend = resolve;
  });
  calls.sendSource.mockImplementation(async () => {
    await received;
    return { data: { execution: { id: "answer-followup" } } };
  });
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  const { back, router } = show();
  try {
    for (const report of [smallTalk, news]) {
      await screen.findByText(report.content);
      await user.click(
        within(timelineRow(report.id)).getByRole("button", {
          name: "更多操作",
        }),
      );
      await user.click(
        await screen.findByRole("menuitem", { name: "打开会话" }),
      );
      const params = new URLSearchParams(router.state.location.search);
      expect(params.get("source")).toBe(workChatId);
      expect(params.get("message")).toBe(report.id);
      const completeGreeting = await screen.findByText("你好，今天想聊什么？");
      const completeNews = screen.getByText("今天的新闻完整内容。");
      expect(completeGreeting).toBeVisible();
      expect(completeNews).toBeVisible();
      const target = report === smallTalk ? completeGreeting : completeNews;
      await waitFor(() =>
        expect(jump.mock.contexts).toContain(
          target.closest("[data-message-id]"),
        ),
      );
      expect(screen.getByText(report.content)).not.toBeVisible();
      if (report === smallTalk) await back();
    }
    const editor = await screen.findByRole("textbox", { name: "输入消息" });
    const followUp = "只在普通会话追问";
    await user.type(editor, followUp);
    const send = screen.getByRole("button", { name: "发送消息" });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    await waitFor(() => expect(calls.sendSource).toHaveBeenCalledOnce());
    expect(calls.sendSource.mock.calls[0]?.[0]).toMatchObject({
      path: { subjectType: "waker", subjectId: "w", workChatId },
      body: { text: followUp },
    });
    await back();
    expect(await screen.findByText(news.content)).toBeVisible();
    expect(screen.queryByText(followUp)).toBeNull();
    expect(calls.send).not.toHaveBeenCalled();
  } finally {
    await act(async () => finishSend());
    jump.mockRestore();
  }
});

it("回投报告显示原会话来源并打开公开记录", async () => {
  const report = {
    ...turnReply("原交办已结案", 1, undefined, ""),
    originalWork: {
      chatId: "deleted-chat",
      ticketId: "original-ticket",
      title: "发布前检查",
    },
  };
  calls.timeline.mockReturnValue({ messages: [report] });
  const { router } = show();
  await screen.findByText(report.content);
  const row = within(timelineRow(report.id));
  const origin = "来自已删除的会话「发布前检查」";
  expect(row.getByText(origin)).toBeVisible();
  fireEvent.click(sourceItem(timelineRow(report.id)));
  const target = new URLSearchParams(router.state.location.search);
  expect(target.get("record")).toBe(report.id);
  expect(target.get("source")).toBeNull();
  const record = within(
    await screen.findByRole("region", { name: "工作会话" }),
  );
  expect(record.getByText(report.content)).toBeVisible();
  expect(record.getByText(origin)).toBeVisible();
  expect(record.queryByRole("link")).toBeNull();
  expect(calls.source).not.toHaveBeenCalled();
});

it.each(["收件头像", "正文菜单"] as const)(
  "%s分别进入发送者主会话或只读工作记录",
  async (entry) => {
    const workChatId = "receiver-work";
    const executionId = "receiver-execution";
    const report = {
      ...turnReply("接手人提交了结果。", 1, undefined, workChatId),
      sourceWakerId: "receiver",
      sourceReadOnly: true,
    };
    calls.timeline.mockReturnValue({ messages: [report] });
    calls.source.mockImplementation(async ({ path, query }) => {
      expect(path).toEqual({
        subjectType: "waker",
        subjectId: "w",
        workChatId,
      });
      expect(query?.publicationId).toBe(report.id);
      return {
        data: {
          chat: { id: workChatId, wakerId: "receiver" },
          forkLatestExecutionId: executionId,
          resources: [
            {
              id: "handoff-input",
              role: "user",
              content: "已授权的交接说明。",
            },
            {
              id: executionId,
              executionId,
              role: "assistant",
              status: "completed",
              fork: { available: true },
              content: "接手执行的原生结果。",
            },
          ],
          publishedMessages: [
            { id: report.id, executionId, content: report.content },
          ],
        },
      };
    });
    const { client, router } = show();
    client.setQueryData(getWakerQueryKey({ path: { wakerId: "receiver" } }), {
      id: "receiver",
      name: "Lumi",
    });
    const visibleReport = `Lumi: ${report.content}`;
    await screen.findByText(visibleReport);
    if (entry === "收件头像") {
      await userEvent.click(
        await screen.findByRole("link", { name: "打开Lumi的主会话" }),
      );
      expect(router.state.location).toMatchObject({
        pathname: "/chat/main/waker/receiver",
        search: "",
      });
      expect(calls.source).not.toHaveBeenCalled();
      return;
    }
    fireEvent.click(sourceItem(timelineRow(visibleReport)));
    const target = new URLSearchParams(router.state.location.search);
    expect(target.get("source")).toBe(workChatId);
    expect(target.get("publication")).toBe(report.id);
    expect(await screen.findByText("已授权的交接说明。")).toBeVisible();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "回复" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "分支到新聊天" }),
    ).not.toBeInTheDocument();
    expect(calls.source).toHaveBeenCalledTimes(1);
  },
);

it.each(["用户", "伙伴"])(
  "%s使用键盘激活最新页的引用会按游标逐页定位公开原话",
  async (author) => {
    const original =
      author === "伙伴"
        ? turnInput("更早的公开交办", 10)
        : turnReply("更早的公开原话", 10);
    const reply =
      author === "伙伴"
        ? {
            ...turnReply("引用原话的公开答复", 120, original.id),
            quoteReply: true,
          }
        : {
            ...turnInput("收到原话后的追问", 120),
            replyToMessageId: original.id,
          };
    const pages = new Map<number | undefined, HistoryPage>([
      [
        undefined,
        { messages: [reply], hasMore: true, nextBeforeSequence: 120 },
      ],
      [
        120,
        {
          messages: [turnReply("中间页的公开消息", 60)],
          hasMore: true,
          nextBeforeSequence: 60,
        },
      ],
      [60, { messages: [original], hasMore: true, nextBeforeSequence: 10 }],
    ]);
    serveMainHistory(({ query }) => {
      const page = pages.get(query?.beforeSequence);
      if (!page) throw new Error("定位不应越过原话所在页");
      return page;
    });
    const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    try {
      const user = userEvent.setup();
      const { container } = show();
      await screen.findByText(reply.content);
      await screen.findByRole("textbox", { name: "输入消息" });
      expect(calls.history).toHaveBeenCalledOnce();
      expect(screen.queryByText(original.content)).toBeNull();
      const quote = messageQuote(reply.id);
      const key = vi.fn();
      const click = vi.fn();
      quote.addEventListener("keydown", key);
      quote.addEventListener("click", click);
      quote.focus();
      expect(quote).toHaveFocus();
      await user.keyboard("{Enter}");
      expect(key).toHaveBeenCalled();
      expect(click).toHaveBeenCalled();
      await waitFor(() => expect(earlierCursors()).toEqual([120, 60]));
      await screen.findByText(original.content, { selector: "p" });
      await waitFor(() =>
        expect(jump.mock.contexts).toContain(timelineRow(original.id, "p")),
      );
      expect(
        timelineRow(original.id, "p").querySelector(
          "[data-chat-message-bubble]",
        ),
      ).toHaveFocus();
      const bubble = timelineRow(reply.id).querySelector(
        "[data-chat-message-bubble]",
      );
      expect(bubble).toContainElement(messageQuote(reply.id));
      expect(messageQuote(reply.id)).toHaveTextContent(original.content);
      expect(
        calls.history.mock.calls.map(([request]) => [
          request.path.subjectType,
          request.path.subjectId,
          request.query?.beforeSequence,
          request.query?.aroundMessageId,
        ]),
      ).toEqual([
        ["waker", "w", undefined, undefined],
        ["waker", "w", undefined, original.id],
        ["waker", "w", 120, undefined],
        ["waker", "w", 60, undefined],
      ]);
      expect(container.querySelectorAll("[data-message-id]")).toHaveLength(3);
      expect(calls.send).not.toHaveBeenCalled();
      expect(calls.source).not.toHaveBeenCalled();
    } finally {
      jump.mockRestore();
    }
  },
);

it("定位跨页引用时仍能接收后台新发言", async () => {
  const original = turnReply("等待定位的公开原话", 10);
  const earlier = turnReply("上页末尾的发言", 60);
  const previous = turnReply("原来在最新页的发言", 120);
  const reply = {
    ...turnInput("引用后等待新的发言", 121),
    replyToMessageId: original.id,
  };
  const newest = turnReply("后台刚发布的发言", 122);
  let messages = [original, earlier, previous, reply];
  let releaseFirstPage = () => {};
  const firstPage = new Promise<void>((resolve) => {
    releaseFirstPage = resolve;
  });
  serveMainHistory(async ({ query }) => {
    const cursor = query?.beforeSequence;
    if (cursor === 120) await firstPage;
    const eligible = messages.filter(
      ({ sequence }) => cursor === undefined || sequence < cursor,
    );
    const page = eligible.slice(-2);
    return {
      messages: page,
      hasMore: eligible.length > page.length,
      nextBeforeSequence: page[0]?.sequence,
    };
  });

  const jump = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(function (this: HTMLElement) {
      if (this.dataset.messageId === original.id)
        vi.spyOn(this, "getBoundingClientRect").mockReturnValue(
          new DOMRect(0, 220, 500, 60),
        );
    });
  try {
    const user = userEvent.setup();
    const { container } = show();
    await screen.findByText(reply.content);
    const viewport = conversationViewport(reply.id);
    vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 100, 640, 300),
    );
    await user.click(messageQuote(reply.id));
    await waitFor(() => expect(earlierCursors()).toContain(120));
    messages = [...messages, newest];
    mainConversationChanged(1);
    await act(async () => releaseFirstPage());

    expect(await screen.findByText(newest.content)).toBeVisible();
    await screen.findByText(original.content, { selector: "p" });
    const target = timelineRow(original.id, "p");
    await waitFor(() => expect(jump.mock.contexts).toContain(target));
    const visible = viewport.getBoundingClientRect();
    const bounds = target.getBoundingClientRect();
    expect(bounds.bottom).toBeGreaterThan(visible.top);
    expect(bounds.top).toBeLessThan(visible.bottom);
    expect(
      Array.from(container.querySelectorAll("[data-message-id]"), (row) =>
        row.getAttribute("data-message-id"),
      ),
    ).toEqual([original.id, earlier.id, previous.id, reply.id, newest.id]);
  } finally {
    releaseFirstPage();
    jump.mockRestore();
  }
});

it("后台正在刷新最新页时，点击引用仍能定位原话", async () => {
  const original = turnReply("等待新游标处的公开原话", 60);
  const previous = turnReply("刷新前最新页的开头", 120);
  const reply = {
    ...turnInput("刷新期间点击此引用", 121),
    replyToMessageId: original.id,
  };
  const newest = turnReply("刷新完成后看到的发言", 122);
  let changed = false;
  let releaseRefresh = () => {};
  const refresh = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });
  serveMainHistory(async ({ query }) => {
    if (query?.beforeSequence === 120) return { messages: [original] };
    if (query?.beforeSequence === 121)
      return { messages: [original, previous] };
    if (query?.beforeSequence !== undefined)
      throw new Error("意外的上一页游标");
    if (!changed)
      return {
        messages: [previous, reply],
        hasMore: true,
        nextBeforeSequence: 120,
      };
    await refresh;
    return {
      messages: [reply, newest],
      hasMore: true,
      nextBeforeSequence: 121,
    };
  });

  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    const user = userEvent.setup();
    show();
    await screen.findByText(reply.content);
    changed = true;
    mainConversationChanged(1);
    await waitFor(() => expect(calls.history).toHaveBeenCalledTimes(2));
    await user.click(messageQuote(reply.id));
    expect(screen.queryByText(newest.content)).toBeNull();
    expect(earlierCursors()).toEqual([]);

    await act(async () => releaseRefresh());
    expect(await screen.findByText(newest.content)).toBeVisible();
    await screen.findByText(original.content, { selector: "p" });
    await waitFor(() =>
      expect(jump.mock.contexts).toContain(timelineRow(original.id, "p")),
    );
    expect(earlierCursors()).toHaveLength(1);
    expect(screen.getByText(previous.content)).toBeVisible();
  } finally {
    releaseRefresh();
    jump.mockRestore();
  }
});

it("打开长会话但未点击引用时，后台发言只刷新首屏", async () => {
  const previous = turnReply("刷新前首屏最早的发言", 120);
  const reply = {
    ...turnInput("暂时不点击这条引用", 121),
    replyToMessageId: "older-message",
  };
  const newest = turnReply("首屏新收到的发言", 122);
  let head = [previous, reply];
  serveMainHistory(({ query }) => {
    if (query?.beforeSequence !== undefined)
      throw new Error("普通刷新不应读取历史页");
    return {
      messages: head,
      hasMore: true,
      nextBeforeSequence: head[0]?.sequence,
    };
  });

  const { container } = show();
  expect(await screen.findByText(previous.content)).toBeVisible();
  head = [reply, newest];
  mainConversationChanged(1);
  expect(await screen.findByText(newest.content)).toBeVisible();
  expect(screen.getByText(reply.content)).toBeVisible();
  expect(screen.queryByText(previous.content)).toBeNull();
  expect(container.querySelectorAll("[data-message-id]")).toHaveLength(2);
  expect(earlierCursors()).toEqual([]);
});

it("滚离已经定位的原话后，后台发言不会把视口拉回原话", async () => {
  const original = turnReply("用户已经读过的原话", 10);
  const middle = turnReply("手动滚动后正在看的发言", 60);
  const reply = {
    ...turnInput("由这个引用定位原话", 120),
    replyToMessageId: original.id,
  };
  const previous = turnReply("原来最新的发言", 121);
  const newest = turnReply("用户滚走后收到的新发言", 122);
  let messages = [original, middle, reply, previous];
  serveMainHistory(({ query }) => {
    const cursor = query?.beforeSequence;
    const eligible = messages.filter(
      ({ sequence }) => cursor === undefined || sequence < cursor,
    );
    const page = eligible.slice(-2);
    return {
      messages: page,
      hasMore: eligible.length > page.length,
      nextBeforeSequence: page[0]?.sequence,
    };
  });

  const user = userEvent.setup();
  show();
  await screen.findByText(reply.content);
  const viewport = conversationViewport(reply.id);
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 640, 300),
  );
  const scroll = vi
    .spyOn(viewport, "scrollTo")
    .mockImplementation((options?: ScrollToOptions | number, y?: number) => {
      const top = typeof options === "number" ? y : options?.top;
      if (top !== undefined) viewport.scrollTop = top;
    });
  const jump = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(() => {
      viewport.scrollTop = 160;
    });
  try {
    await user.click(messageQuote(reply.id));
    await screen.findByText(original.content, { selector: "p" });
    const target = timelineRow(original.id, "p");
    await waitFor(() => expect(jump.mock.contexts).toContain(target));
    vi.spyOn(target, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, 260 - viewport.scrollTop, 500, 40),
    );
    fireEvent.scroll(viewport);
    viewport.scrollTop = 420;
    fireEvent.scroll(viewport);
    expect(target.getBoundingClientRect().bottom).toBeLessThan(0);

    messages = [...messages, newest];
    mainConversationChanged(1);
    expect(await screen.findByText(newest.content)).toBeVisible();
    expect(screen.getByText(middle.content)).toBeVisible();
    expect(viewport.scrollTop).toBe(420);
    expect(jump).toHaveBeenCalledOnce();
    expect(earlierCursors()).toEqual([120, 121]);
  } finally {
    scroll.mockRestore();
    jump.mockRestore();
  }
});

it("取消跨页引用定位后可以用键盘重新定位同一条原话", async () => {
  const original = turnReply("主动重新定位的公开原话", 10);
  const middle = turnReply("取消时仍在请求的页面", 60);
  const reply = {
    ...turnInput("准备取消定位的引用", 120),
    replyToMessageId: original.id,
  };
  let releasePage = () => {};
  const page = new Promise<void>((resolve) => {
    releasePage = resolve;
  });
  serveMainHistory(async ({ query }) => {
    if (query?.beforeSequence === undefined)
      return { messages: [reply], hasMore: true, nextBeforeSequence: 120 };
    if (query.beforeSequence === 60) return { messages: [original] };
    await page;
    return { messages: [middle], hasMore: true, nextBeforeSequence: 60 };
  });

  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    const user = userEvent.setup();
    const { client } = show();
    await screen.findByText(reply.content);
    await user.click(messageQuote(reply.id));
    await waitFor(() => expect(earlierCursors()).toEqual([120]));
    const row = within(timelineRow(reply.id));
    await user.click(await row.findByRole("button", { name: "取消" }));
    await act(async () => releasePage());
    const queryKey = mainConversationOptions({
      subjectType: "waker",
      subjectId: "w",
    }).queryKey;
    await waitFor(() => expect(client.isFetching({ queryKey })).toBe(0));
    expect(row.queryByText("正在定位原消息…")).toBeNull();
    expect(earlierCursors()).toEqual([120]);
    expect(jump).not.toHaveBeenCalled();

    messageQuote(reply.id).focus();
    await user.keyboard("{Enter}");
    await screen.findByText(original.content, { selector: "p" });
    await waitFor(() =>
      expect(
        timelineRow(original.id, "p").querySelector(
          "[data-chat-message-bubble]",
        ),
      ).toHaveFocus(),
    );
    expect(earlierCursors().at(-1)).toBe(60);
  } finally {
    releasePage();
    jump.mockRestore();
  }
});

it.each([0, 100])(
  "键盘定位已加载的原话，不因程序性滚动加载旧页（其间 %i 条）",
  async (between) => {
    const original = turnReply("当前页的公开原话", 60);
    const reply = {
      ...turnInput("当前页里的引用", 61 + between),
      replyToMessageId: original.id,
    };
    serveMainHistory(() => ({
      messages: [
        original,
        ...Array.from({ length: between }, (_, index) =>
          turnReply(`中间发言 ${index}`, 61 + index),
        ),
        reply,
      ],
      hasMore: true,
      nextBeforeSequence: 60,
    }));
    const user = userEvent.setup();
    show();
    await screen.findByText(reply.content);
    const viewport = conversationViewport(reply.id);
    viewport.scrollTop = 240;
    fireEvent.scroll(viewport);
    const target = timelineRow(original.id, "p");
    expect(target.classList.contains("[content-visibility:auto]")).toBe(
      between > 0,
    );
    const jump = vi
      .spyOn(HTMLElement.prototype, "scrollIntoView")
      .mockImplementation(() => {
        viewport.scrollTop = 12;
      });
    try {
      messageQuote(reply.id).focus();
      await user.keyboard("{Enter}");
      await waitFor(() => expect(jump.mock.contexts).toContain(target));
      const bubble = target.querySelector("[data-chat-message-bubble]");
      expect(bubble).toHaveFocus();
      if (!between) expect(bubble).toHaveAttribute("data-chat-message-located");
      fireEvent.scroll(viewport);
      await act(async () => vi.dynamicImportSettled());
      expect(earlierCursors()).toEqual([]);
    } finally {
      jump.mockRestore();
    }
  },
);

it.each([
  ["用户", "原消息已删除"],
  ["用户", "会话授权撤回"],
  ["伙伴", "原消息已删除"],
])("%s定位引用时处理%s", async (author, reason) => {
  const other = turnReply("同一会话里可访问的较早消息", 30);
  const reply =
    author === "伙伴"
      ? {
          ...turnReply("引用不存在的公开消息", 60, "missing-message"),
          quoteReply: true,
        }
      : {
          ...turnInput("引用不存在的公开消息", 60),
          replyToMessageId: "missing-message",
        };
  serveMainHistory(({ query }) => {
    if (query?.beforeSequence === undefined)
      return { messages: [reply], hasMore: true, nextBeforeSequence: 60 };
    if (reason === "会话授权撤回")
      throw new ApiError("不可访问", "Forbidden", 403);
    return { messages: [other], hasMore: false };
  });

  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    const user = userEvent.setup();
    show();
    await screen.findByText(reply.content);
    await user.click(messageQuote(reply.id));
    if (reason === "会话授权撤回") {
      expect(await screen.findByText("不可访问")).toBeVisible();
      expect(screen.queryByText(reply.content)).toBeNull();
    } else {
      const row = within(timelineRow(reply.id));
      expect(await row.findByText("原消息不可用")).toBeVisible();
      expect(row.queryByRole("button", { name: "重试" })).toBeNull();
    }
    expect(earlierCursors()).toEqual([60]);
    expect(jump).not.toHaveBeenCalled();
  } finally {
    jump.mockRestore();
  }
});

it("跨页引用遇到分页错误时保留上下文，在引用旁从失败游标重试", async () => {
  const original = turnReply("重试后可定位的原话", 1);
  const middle = turnReply("重试时已载入的中间页", 60);
  const reply = {
    ...turnInput("等待重试的引用", 120),
    replyToMessageId: original.id,
  };
  let fail = true;
  serveMainHistory(({ query }) => {
    if (query?.beforeSequence === undefined)
      return { messages: [reply], hasMore: true, nextBeforeSequence: 120 };
    if (query.beforeSequence === 120)
      return { messages: [middle], hasMore: true, nextBeforeSequence: 60 };
    if (fail) {
      fail = false;
      throw new ApiError("分页读取失败", "Internal", 500);
    }
    return { messages: [original], hasMore: false };
  });

  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    const user = userEvent.setup();
    show();
    await screen.findByText(reply.content);
    const editor = screen.getByRole("textbox", { name: "输入消息" });
    await user.type(editor, "留在输入框里的草稿");
    await user.click(messageQuote(reply.id));
    const row = within(timelineRow(reply.id));
    const retry = await row.findByRole("button", { name: "重试" });
    expect(screen.getByText(middle.content)).toBeVisible();
    expect(editor).toHaveTextContent("留在输入框里的草稿");
    expect(earlierCursors()).toEqual([120, 60]);
    expect(jump).not.toHaveBeenCalled();

    await user.click(retry);
    await screen.findByText(original.content, { selector: "p" });
    await waitFor(() =>
      expect(jump.mock.contexts).toContain(timelineRow(original.id, "p")),
    );
    expect(earlierCursors()).toEqual([120, 60, 60]);
    expect(
      calls.history.mock.calls.filter(
        ([request]) =>
          request.query?.beforeSequence === undefined &&
          request.query?.aroundMessageId === undefined,
      ),
    ).toHaveLength(1);
    expect(row.queryByRole("button", { name: "重试" })).toBeNull();
    expect(editor).toHaveTextContent("留在输入框里的草稿");
  } finally {
    jump.mockRestore();
  }
});

it("首条公开发言和委派续跑保留思考头像，工作结束后在原位恢复静态", async () => {
  const active = {
    workChatId: "work-a",
    sourceWakerId: "w",
    executionId: "source-execution-id",
    inputMessageId: "本次交办",
    hasPublicReply: false,
  };
  const other = {
    workChatId: "work-b",
    sourceWakerId: "w",
    executionId: "other-execution-id",
    inputMessageId: "并发工作的本次交办",
    hasPublicReply: false,
    waitingApproval: true,
  };
  const history = [
    turnInput("之前的交办", 1),
    {
      ...turnReply("之前的结果", 2, "之前的交办"),
      forkExecutionId: "previous-execution",
    },
    turnInput("并发工作的上次交办", 3, "work-b"),
    turnReply("并发工作的上次结果", 4, "并发工作的上次交办", "work-b"),
    turnInput(other.inputMessageId, 5, other.workChatId),
    turnInput(active.inputMessageId, 6),
  ];
  const first = {
    ...turnReply("委派前的公开进展", 7, active.inputMessageId),
    forkExecutionId: active.executionId,
  };
  const second = {
    ...turnReply("委派续跑的最终结论", 8, active.inputMessageId),
    forkExecutionId: "delegation-resumed-execution",
  };
  const sourceText = "来源工作的实际过程";
  calls.activity.mockReturnValue([other, active]);
  calls.timeline.mockReturnValue({ messages: history });
  calls.source.mockImplementation(async ({ path: { workChatId } }) => ({
    data: {
      chat: {
        ...work,
        id: workChatId,
        ...(workChatId === other.workChatId
          ? {
              activeExecutionId: other.executionId,
              pendingApprovals: [approval],
            }
          : {}),
      },
      resources:
        workChatId === active.workChatId
          ? [
              {
                id: "work-input",
                role: "user",
                content: sourceText,
                createdSequence: 1,
              },
            ]
          : [],
    },
  }));
  const { back } = show();
  const sourceAction = { name: "打开会话" };
  await screen.findByRole("region", {
    name: "等待工具审批",
  });
  expect(screen.getAllByText("正在等待回复")).toHaveLength(1);
  expect(
    timelineRow("之前的结果").querySelector(".size-avatar-sm"),
  ).toBeVisible();
  expect(
    timelineRow("并发工作的上次结果").querySelector(".size-avatar-sm"),
  ).toBeVisible();
  const waitingRow = screen
    .getByText("正在等待回复")
    .closest<HTMLElement>("[data-role=assistant]");
  if (!waitingRow) throw new Error("缺少首条回复前的等待行");
  expect(waitingRow.previousElementSibling).toBe(
    timelineRow(active.inputMessageId),
  );
  fireEvent.click(sourceItem(waitingRow));
  await waitFor(() =>
    expect(calls.source.mock.lastCall?.[0].path).toEqual({
      ...workPath,
      workChatId: active.workChatId,
    }),
  );
  await back();
  const currentApproval = await screen.findByRole("region", {
    name: "等待工具审批",
  });

  calls.activity.mockReturnValue([other, { ...active, hasPublicReply: true }]);
  calls.timeline.mockReturnValue({ messages: [...history, first] });
  mainConversationChanged(1);
  expect(await screen.findByText(first.content)).toBeVisible();
  expect(screen.queryByText("正在等待回复")).toBeNull();
  const firstRow = timelineRow(first.id);
  const head = within(firstRow);
  const partnerName = "伙伴 A";
  const workingAvatar = head.getByRole("img", { name: "伙伴 A" });
  const avatar = workingAvatar.querySelector("[data-companion-avatar]");
  expect(workingAvatar).toBeVisible();
  expect(workingAvatar).toHaveAccessibleDescription("工作中");
  expect(avatar).toHaveAttribute("data-activity", "working");
  expect(avatar).toHaveAttribute("data-motion", "thinking");
  expect(
    timelineRow("之前的结果").querySelector("[data-companion-avatar]"),
  ).toHaveAttribute("data-activity", "idle");
  const name = await head.findByText(partnerName);
  expect(name).toBeVisible();
  expect(firstRow.nextElementSibling).toBeNull();
  expect(currentApproval).toBeVisible();
  fireEvent.click(sourceItem(firstRow));
  expect(await screen.findByText(sourceText)).toBeVisible();
  await back();
  const resumedApproval = await screen.findByRole("region", {
    name: "等待工具审批",
  });

  calls.activity.mockReturnValue([
    other,
    { ...active, executionId: second.forkExecutionId, hasPublicReply: true },
  ]);
  calls.timeline.mockReturnValue({ messages: [...history, first, second] });
  mainConversationChanged(2);
  expect(await screen.findByText(second.content)).toBeVisible();
  expect(timelineRow(first.id)).toBe(firstRow);
  expect(firstRow.firstElementChild).toBe(workingAvatar);
  expect(avatar).toHaveAttribute("data-activity", "working");
  expect(head.getByText(partnerName)).toBe(name);
  expect(head.getByRole("button", { name: "回复" })).toBeInTheDocument();
  const secondRow = timelineRow(second.id);
  const tail = within(secondRow);
  expect(secondRow.querySelector(".size-avatar-sm")).toBeNull();
  expect(tail.queryByText(partnerName)).toBeNull();
  expect(tail.queryByRole("button", { name: /定位原消息/ })).toBeNull();
  expect(tail.getByRole("button", { name: "回复" })).toBeInTheDocument();
  expect(tail.getByRole("button", { name: "更多操作" })).toBeInTheDocument();
  expect(secondRow).not.toHaveClass("-mt-1");
  expect(secondRow.parentElement).toHaveClass("gap-2");
  expect(firstRow.previousElementSibling).toBe(
    timelineRow(active.inputMessageId),
  );
  expect(firstRow.nextElementSibling).toBe(secondRow);
  expect(secondRow.nextElementSibling).toBeNull();

  calls.activity.mockReturnValue([other]);
  mainConversationChanged(3);
  await waitFor(() => expect(avatar).toHaveAttribute("data-activity", "idle"));
  expect(avatar).toHaveAttribute("data-motion", "idle");
  expect(timelineRow(first.id)).toBe(firstRow);
  expect(firstRow.firstElementChild).toBe(workingAvatar);
  expect(workingAvatar.querySelector("[data-companion-avatar]")).toBe(avatar);
  expect(workingAvatar).not.toHaveAccessibleDescription("工作中");
  expect(head.getByText(partnerName)).toBe(name);
  expect(secondRow.nextElementSibling).toBeNull();
  expect(screen.getByRole("region", { name: "等待工具审批" })).toBe(
    resumedApproval,
  );
  expect(
    timelineRow(other.inputMessageId).compareDocumentPosition(resumedApproval),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(
    resumedApproval.compareDocumentPosition(timelineRow(active.inputMessageId)),
  ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(secondRow.querySelector(".size-avatar-sm")).toBeNull();
  expect(tail.queryByText(partnerName)).toBeNull();

  const next = turnInput("同一工作的下一轮交办", 9);
  calls.activity.mockReturnValue([
    other,
    { ...active, executionId: "next-execution", inputMessageId: next.id },
  ]);
  calls.timeline.mockReturnValue({
    messages: [...history, first, second, next],
  });
  mainConversationChanged(4);
  expect(await screen.findByText(next.content)).toBeVisible();
  expect(screen.getAllByText("正在等待回复")).toHaveLength(1);
  expect(firstRow.firstElementChild).toBe(workingAvatar);
  expect(head.getByText(partnerName)).toBeVisible();
  expect(avatar).toHaveAttribute("data-activity", "idle");
  const menu = openMessageMenu(secondRow);
  expect(within(menu).getByRole("menuitem", sourceAction)).toBeVisible();
});

it("已发布答复的工作在本页没有发言时不占用独立的活动行", async () => {
  const input = turnInput("旧页中的交办", 1);
  const first = turnReply("旧页中的公开进展", 2, input.id);
  const later = turnInput("另一项工作的最新交办", 9, "work-c");
  calls.activity.mockReturnValue([
    {
      workChatId: "work-a",
      sourceWakerId: "w",
      executionId: "older-execution",
      inputMessageId: input.id,
      hasPublicReply: true,
    },
  ]);
  calls.timeline.mockImplementation((before?: number) =>
    before === later.sequence
      ? { messages: [input, first] }
      : {
          messages: [later],
          hasMore: true,
          nextBeforeSequence: later.sequence,
        },
  );
  show();
  expect(await screen.findByText(later.content)).toBeVisible();
  const sourceAction = { name: "打开会话" };
  expect(screen.queryByRole("button", sourceAction)).toBeNull();
  expect(timelineRow(later.id).nextElementSibling).toBeNull();
  expect(screen.queryByText(first.content)).toBeNull();
  expect(screen.queryByText(input.content)).toBeNull();
  expect(screen.queryByText("正在等待回复")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
  expect(await screen.findByText(first.content)).toBeVisible();
  const head = within(timelineRow(first.id));
  const activeAvatar = timelineRow(first.id).firstElementChild;
  if (!activeAvatar) throw Error("缺少头像");
  expect(activeAvatar).toBeVisible();
  expect(activeAvatar.querySelector("[data-companion-avatar]")).toHaveAttribute(
    "data-activity",
    "idle",
  );
  expect(await head.findByText("伙伴 A")).toBeVisible();
  expect(timelineRow(later.id).nextElementSibling).toBeNull();
});

it("个人主会话翻页后按用户消息合并头像，保留每条答复的菜单", async () => {
  calls.timeline.mockImplementation((before?: number) =>
    before === 4
      ? {
          messages: [
            turnInput("较早交办", 1),
            turnReply("来源不明确的旧消息", 2),
            turnReply("上一页的同轮进展", 3, "较早交办"),
          ],
        }
      : {
          messages: [
            turnReply("当前页的同轮进展", 4, "较早交办"),
            turnReply(
              "另一位伙伴的消息",
              5,
              "较早交办",
              "work-a",
              "other-waker",
            ),
            turnReply("本轮最终消息", 6, "较早交办"),
            turnInput("另一次交办", 7),
            turnReply("另一次交办的答复", 8, "另一次交办"),
          ],
          hasMore: true,
          nextBeforeSequence: 4,
        },
  );
  show();
  await screen.findByText("当前页的同轮进展");
  const current = timelineRow("当前页的同轮进展");
  expect(current.firstElementChild).toHaveClass("size-avatar-sm");
  await userEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
  await screen.findByText("上一页的同轮进展");
  expect(timelineRow("当前页的同轮进展")).toBe(current);
  for (const id of [
    "当前页的同轮进展",
    "上一页的同轮进展",
    "另一位伙伴的消息",
    "本轮最终消息",
  ]) {
    expect(timelineRow(id).querySelector(".size-avatar-sm")).toBeNull();
    expect(
      within(timelineRow(id)).getByRole("button", { name: "更多操作" }),
    ).toBeVisible();
  }
  for (const id of ["来源不明确的旧消息", "另一次交办的答复"]) {
    expect(timelineRow(id).firstElementChild).toHaveClass("size-avatar-sm");
  }
});

it("另一窗口回答后，主会话能在待答数量相同时换成下一道题", async () => {
  calls.activity.mockReturnValue([
    {
      workChatId: work.id,
      executionId: "same-run",
      inputMessageId: "u-without-reply",
      hasPublicReply: false,
      waitingElicitation: true,
      sourceWakerId: "w",
    },
  ]);
  let question = "第一个问题";
  calls.source.mockImplementation(async () => ({
    data: {
      chat: {
        ...work,
        activeExecutionId: "same-run",
        pendingElicitations: [
          {
            elicitationId: question,
            message: question,
            mode: "form",
            requestedSchema: {
              type: "object",
              properties: { answer: { type: "string", title: question } },
              required: ["answer"],
            },
          },
        ],
      },
    },
  }));
  show();
  expect(
    await screen.findByRole("textbox", { name: "第一个问题" }),
  ).toBeVisible();
  question = "第二个问题";
  const listener = calls.subscribe.mock.calls.find(
    ([topic]) => topic === "main-conversations",
  )?.[2];
  if (!listener) throw Error("缺少主会话订阅");
  act(() =>
    listener.onEvent({
      protocolVersion: 1,
      epoch: "epoch",
      connectionId: "conn",
      deliverySequence: 1,
      topic: "main-conversations",
      type: "main-conversations.changed",
      resource: { kind: "waker", id: "w" },
      eventId: "replacement",
      payload: {},
    }),
  );
  expect(
    await screen.findByRole("textbox", { name: "第二个问题" }),
  ).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "第一个问题" })).toBeNull();
  expect(calls.answer).not.toHaveBeenCalled();
});

it.each(["before-request", "awaiting-receipt"] as const)(
  "主会话按截止时的提交阶段处理原草稿 %s",
  async (phase) => {
    const text = "冻结的原输入";
    let rejectRequest!: (reason: unknown) => void;
    const request = new Promise<never>((_resolve, reject) => {
      rejectRequest = reject;
    });
    calls.send.mockReturnValueOnce(request).mockResolvedValue({
      data: { executionId: "confirmed" },
    });
    let releasePreview!: (digest: ArrayBuffer) => void;
    const preview = new Promise<ArrayBuffer>((resolve) => {
      releasePreview = resolve;
    });
    const deadline = new AbortController();
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) =>
        ms === 30_000 && !deadline.signal.aborted
          ? deadline.signal
          : nativeTimeout(ms),
      );
    const digest =
      phase === "before-request"
        ? vi.spyOn(crypto.subtle, "digest").mockReturnValue(preview)
        : undefined;
    show();
    try {
      const user = userEvent.setup();
      const editor = await screen.findByRole("textbox", { name: "输入消息" });
      await user.type(editor, text);
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      if (digest) {
        await waitFor(() => expect(digest).toHaveBeenCalled());
        expect(calls.send).not.toHaveBeenCalled();
      } else {
        await waitFor(() => expect(calls.send).toHaveBeenCalledOnce());
      }
      act(() =>
        deadline.abort(new DOMException("Deadline expired", "TimeoutError")),
      );
      if (digest) {
        await waitFor(() => expect(editor).toHaveTextContent(text));
        await act(async () => releasePreview(new ArrayBuffer(32)));
        expect(calls.send).not.toHaveBeenCalled();
        expect(screen.queryByRole("button", { name: "重试原发送" })).toBeNull();
      } else {
        const original = calls.send.mock.calls[0]?.[0].body;
        const retry = await screen.findByRole("button", { name: "重试原发送" });
        expect(screen.queryByRole("button", { name: "返回编辑" })).toBeNull();
        await user.click(retry);
        await waitFor(() => expect(calls.send).toHaveBeenCalledTimes(2));
        expect(calls.send.mock.calls[1]?.[0].body).toEqual(original);
      }
    } finally {
      await act(async () => releasePreview(new ArrayBuffer(32)));
      if (calls.send.mock.calls.length) {
        await act(async () => {
          rejectRequest(new ApiError("迟到的拒绝", "BadRequest", 400));
          await request.catch(() => {});
        });
      }
      digest?.mockRestore();
      timeout.mockRestore();
    }
  },
);

it("Core 粘贴上传超时后主会话可发送原文字，忽略迟到附件", async () => {
  const deadline = new AbortController();
  const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockImplementation((ms) =>
      ms === 30_000 && !deadline.signal.aborted
        ? deadline.signal
        : nativeTimeout(ms),
    );
  let release!: (response: Response) => void;
  const response = new Promise<Response>((resolve) => {
    release = resolve;
  });
  let sawSignal: AbortSignal | undefined;
  const originalFetch = globalThis.fetch;
  const fetch = vi
    .spyOn(globalThis, "fetch")
    .mockImplementation((input, init) => {
      if (!String(input).includes("upload-fixture.test/api/v1/uploads"))
        return originalFetch(input, init);
      sawSignal = init?.signal ?? undefined;
      return response;
    });
  const uploads = createCoreUploads(async () => ({
    baseUrl: "http://upload-fixture.test",
  }));
  calls.stageAttachment.mockImplementation((file) =>
    uploads.stage_attachment({ name: file.name, bytes: new Uint8Array([1]) }),
  );
  calls.send.mockResolvedValue({ data: { executionId: "new-execution" } });
  show();
  try {
    const user = userEvent.setup();
    const editor = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(editor, "继续聊天");
    const send = screen.getByRole("button", { name: "发送消息" });
    expect(send).toBeEnabled();
    fireEvent.paste(editor, {
      clipboardData: {
        types: ["Files"],
        files: [new File(["a"], "late.png", { type: "image/png" })],
        items: [],
        getData: () => "",
      },
    });
    await waitFor(() => expect(sawSignal).toBe(deadline.signal));
    expect(send).toBeDisabled();
    act(() =>
      deadline.abort(new DOMException("Deadline expired", "TimeoutError")),
    );
    await waitFor(() => expect(send).toBeEnabled());
    await act(async () =>
      release(Response.json({ sourcePath: "upload:late" })),
    );
    expect(screen.queryByText("late.png")).not.toBeInTheDocument();
    await user.click(send);
    await waitFor(() => expect(calls.send).toHaveBeenCalledOnce());
    const message = calls.send.mock.lastCall?.[0].body.message;
    expect(message).toMatchObject({ text: "继续聊天" });
    expect(message.attachments).toEqual([]);
  } finally {
    timeout.mockRestore();
    fetch.mockRestore();
  }
});

it("固定团队主会话保留公开消息样式并使用紧凑的普通聊天输入框", async () => {
  calls.timeline.mockReturnValue({
    messages: [{ ...turnReply("独立成员答复", 1), traceExecutionId: "task" }],
  });
  const { router, container } = show(undefined, "/" + "a".repeat(32), "team");
  const answer = await screen.findByText("独立成员答复");
  expect(answer.closest("[data-ordinary-conversation] .ui-ansc")).toBeTruthy();
  expect(answer.closest("[data-main-conversation]")).toBeNull();
  expect(screen.getByRole("button", { name: "查看执行轨迹" })).toBeVisible();
  const tray = container.querySelector(".ui-ccc__foot");
  expect(tray).toContainElement(
    screen.getByTestId("composer-workspace-control"),
  );
  expect(tray).toContainElement(
    screen.getByRole("button", { name: "连接应用" }),
  );
  await act(async () => {
    await router.navigate("/chat/main/team/w");
  });
  expect(
    (await screen.findByText("独立成员答复")).closest(
      "[data-main-conversation] [data-chat-message-card]",
    ),
  ).toHaveClass("bg-message-card-background");
  expect(container.querySelector("[data-ordinary-conversation]")).toBeNull();
  const composer = container.querySelector(".ui-ccc");
  expect(composer?.querySelector("[data-ordinary-input]")).toHaveAttribute(
    "data-composer-compact",
    "true",
  );
  expect(composer?.querySelector(".ui-ccc__foot")).toBeNull();
  expect(screen.getByRole("button", { name: "发送消息" })).toHaveAttribute(
    "data-run-action",
    "send",
  );
});
