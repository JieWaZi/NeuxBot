import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import "@/shared/i18n";
import {
  ChatQueueProvider,
  WorkbenchProvider,
  chatMessagesKey,
} from "@/modules/chat";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { chatWorkspaceHandlers } from "../test/chat-workspace-handlers";
import { selectFiles } from "@/shared/platform";
import type * as Desktop from "@/shared/platform";
import type { ReactNode } from "react";
import { getChatQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import { client } from "@/shared/api/generated/client.gen";
import { record } from "../model/types";
import { PhaseAdjustmentComposer } from "./phase-adjustment-composer";

const origin = "http://workflow-phase.test";
vi.mock("@/shared/api/events", () => ({ subscribeChat: () => () => {} }));
vi.mock("@/shared/api/global-events", () => ({
  registerCoreConnectionRecovery: () => () => {},
  subscribeGlobalEvents: () => () => {},
}));
vi.mock("@/shared/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof Desktop>()),
  selectFiles: vi.fn(async () => ["/tmp/requirements.txt"]),
}));
const server = setupServer();
const renderComposer = (content: ReactNode) =>
  render(
    <MemoryRouter>
      <WorkbenchProvider>
        <ChatQueueProvider>
          <TooltipProvider>{content}</TooltipProvider>
        </ChatQueueProvider>
      </WorkbenchProvider>
    </MemoryRouter>,
  );
beforeEach(() => {
  localStorage.clear();
  server.use(
    http.get(`${origin}/api/v1/runtimes/codex/models`, ({ request }) => {
      const accountId = new URL(request.url).searchParams.get("accountId");
      const modelIds =
        accountId === "phase-account"
          ? ["account-model"]
          : [
              "native",
              "selected-model",
              "actual-model",
              "saved-model",
              "current-model",
            ];
      return HttpResponse.json({
        runtimeId: "codex",
        accountId,
        state: "fresh",
        defaultModel: modelIds[0],
        models: modelIds.map((id) => ({
          id,
          name: id,
          configurationKnown: true,
          permissionLevels: ["default", "auto", "full-access"],
          defaultReasoning: accountId === "phase-account" ? "" : "low",
          reasoningOptions:
            accountId === "phase-account"
              ? []
              : [
                  { id: "low", name: "Low" },
                  { id: "high", name: "High" },
                ],
        })),
      });
    }),
    http.get(`${origin}/api/v1/runtimes`, () =>
      HttpResponse.json({
        resources: [
          {
            id: "codex",
            name: "Codex",
            installed: true,
            enabled: true,
            state: "ready",
            isDefault: true,
            defaultModel: "native",
            defaultPermissionLevel: "default",
            models: [
              "native",
              "selected-model",
              "actual-model",
              "saved-model",
              "current-model",
            ].map((id) => ({
              id,
              name: id,
              permissionLevels: ["default", "auto", "full-access"],
              reasoningOptions: [
                { id: "low", name: "Low" },
                { id: "high", name: "High" },
              ],
            })),
          },
        ],
      }),
    ),
    http.get(`${origin}/api/v1/chats/:chatId`, ({ params }) =>
      HttpResponse.json({
        chat: { id: params.chatId, workspaceDirectory: "/workflow" },
      }),
    ),
    http.get(`${origin}/api/v1/chats/:chatId/messages`, () =>
      HttpResponse.json({ resources: [], latestSequence: 0 }),
    ),
    ...chatWorkspaceHandlers(origin),
  );
});
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollTo = vi.fn();
  client.setConfig({ baseUrl: origin });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(Element.prototype, "hasPointerCapture");
  Reflect.deleteProperty(Element.prototype, "setPointerCapture");
  Reflect.deleteProperty(Element.prototype, "releasePointerCapture");
});

it.each(["annotation", "message"] as const)(
  "阶段调整可中断迟迟未回执的 %s，原身份可重试且迟到批注不会继续发送",
  async (stalled) => {
    const annotations: string[] = [];
    const messages: string[] = [];
    const accepted = vi.fn();
    let pendingSignal: AbortSignal | undefined;
    const deadline = new AbortController();
    const nativeTimeout = AbortSignal.timeout.bind(AbortSignal);
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((ms) =>
        ms === 120_000 && !deadline.signal.aborted
          ? deadline.signal
          : nativeTimeout(ms),
      );
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    server.use(
      http.post(
        `${origin}/api/v1/workflows/flow/annotations`,
        async ({ request }) => {
          const body = (await request.json()) as { requestId: string };
          annotations.push(body.requestId);
          if (stalled === "annotation" && annotations.length === 1) {
            pendingSignal = request.signal;
            await pending;
          }
          return HttpResponse.json({ id: "annotation" });
        },
      ),
      http.post(
        `${origin}/api/v1/workflows/flow/creation/messages`,
        async ({ request }) => {
          const body = (await request.json()) as { requestId: string };
          messages.push(body.requestId);
          const first = stalled === "message" && messages.length === 1;
          if (first) {
            pendingSignal = request.signal;
            await pending;
          }
          return HttpResponse.json({
            id: first ? "late-session" : "retried-session",
            chatId: "chat-1",
            chat: { id: "chat-1" },
            acceptedExecutionId: "execution-1",
          });
        },
      ),
    );
    const client = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    const view = renderComposer(
      <QueryClientProvider client={client}>
        <PhaseAdjustmentComposer
          id="flow"
          revisionId="revision-1"
          phase={{ detail: "", id: "prepare", title: "准备会议" }}
          ordinal={1}
          onAccepted={accepted}
        />
      </QueryClientProvider>,
    );
    try {
      const user = userEvent.setup();
      await user.type(screen.getByRole("textbox"), "补充发言人");
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(pendingSignal).toBeDefined());
      if (stalled === "annotation") {
        act(() =>
          deadline.abort(new DOMException("Deadline expired", "TimeoutError")),
        );
      } else {
        await user.click(screen.getByRole("button", { name: "停止执行" }));
      }
      const send = await screen.findByRole("button", { name: "发送消息" });
      await waitFor(() => expect(send).toBeEnabled());
      expect(pendingSignal?.aborted).toBe(true);
      await user.click(send);
      await waitFor(() =>
        expect(accepted).toHaveBeenCalledWith("retried-session"),
      );
      await act(async () => release());
      expect(annotations).toHaveLength(2);
      expect(annotations[1]).toBe(annotations[0]);
      expect(messages).toHaveLength(stalled === "message" ? 2 : 1);
      expect(new Set(messages).size).toBe(1);
      expect(accepted).toHaveBeenCalledTimes(1);
    } finally {
      release();
      view.unmount();
      client.clear();
      timeout.mockRestore();
    }
  },
);

it("阶段完整 Composer 的模型、思考、权限与附件选择实际进入创作请求", async () => {
  const user = userEvent.setup();
  const sends: unknown[] = [];
  const accepted = vi.fn();
  server.use(
    http.post(`${origin}/api/v1/workflows/flow/annotations`, () =>
      HttpResponse.json({ id: "annotation" }),
    ),
    http.post(
      `${origin}/api/v1/workflows/flow/creation/messages`,
      async ({ request }) => {
        sends.push(await request.json());
        return HttpResponse.json({
          id: "session-1",
          chatId: "chat-1",
          chat: { id: "chat-1", latestSequence: 1 },
          acceptedExecutionId: "execution-1",
        });
      },
    ),
  );
  renderComposer(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <PhaseAdjustmentComposer
        id="flow"
        revisionId="version-3"
        phase={{ detail: "", id: "prepare", title: "准备会议" }}
        ordinal={1}
        defaults={{ runtimeId: "codex", permissionLevel: "default" }}
        onAccepted={accepted}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(screen.getByTestId("composer-model-control")).toHaveTextContent(
      "native",
    ),
  );
  expect(screen.getByTestId("composer-workspace-control")).toHaveTextContent(
    "默认",
  );
  await user.click(screen.getByTestId("composer-model-control"));
  await user.click(
    await screen.findByRole("radio", { name: "selected-model" }),
  );
  await user.click(await screen.findByRole("combobox", { name: "选择强度" }));
  await user.click(await screen.findByRole("option", { name: "高" }));
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "执行权限：默认权限" }));
  await user.click(screen.getByRole("menuitemradio", { name: /完全访问/ }));
  await user.click(screen.getByRole("button", { name: "添加附件" }));
  await screen.findByText("requirements.txt");
  expect(selectFiles).toHaveBeenCalled();
  await user.type(
    screen.getByRole("textbox", { name: /输入消息/ }),
    "按附件补全阶段",
  );
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(accepted).toHaveBeenCalledWith("session-1"));
  expect(sends).toEqual([
    expect.objectContaining({
      defaults: {
        runtimeId: "codex",
        accountId: "system",
        model: "selected-model",
        reasoning: "high",
        permissionLevel: "full-access",
      },
      attachments: [{ sourcePath: "/tmp/requirements.txt" }],
      content: "调整阶段「准备会议」：按附件补全阶段",
    }),
  ]);
});

it("阶段账号切换沿用聊天的上下文确认并真实提交，不覆盖主聊天账号偏好", async () => {
  const user = userEvent.setup();
  const sends: unknown[] = [];
  const accepted = vi.fn();
  localStorage.setItem("bot.account.chat:chat-1", "system");
  server.use(
    http.get(`${origin}/api/v1/ai-accounts`, () =>
      HttpResponse.json({
        resources: [
          {
            id: "phase-account",
            runtimeId: "codex",
            name: "阶段账号",
            authMode: "api-key",
            hasCredential: true,
            endpoint: {
              protocol: "openai-responses",
              baseUrl: "https://example.test/v1",
            },
            selectedModels: ["account-model"],
          },
        ],
      }),
    ),
    http.get(`${origin}/api/v1/ai-accounts/phase-account/thinking`, () =>
      HttpResponse.json({ available: false, options: [] }),
    ),
    http.get(`${origin}/api/v1/chats/chat-1`, () =>
      HttpResponse.json({
        chat: {
          id: "chat-1",
          lastRuntimeId: "codex",
          lastAccountId: "system",
          lastModel: "native",
        },
      }),
    ),
    http.get(`${origin}/api/v1/chats/chat-1/messages`, () =>
      HttpResponse.json({
        resources: [
          {
            id: "previous-user",
            role: "user",
            content: "已有创作需求",
            revision: 1,
          },
        ],
        latestSequence: 1,
      }),
    ),
    http.post(`${origin}/api/v1/workflows/flow/annotations`, () =>
      HttpResponse.json({ id: "annotation" }),
    ),
    http.post(
      `${origin}/api/v1/workflows/flow/creation/messages`,
      async ({ request }) => {
        sends.push(await request.json());
        return HttpResponse.json({
          id: "session-1",
          chatId: "chat-1",
          chat: { id: "chat-1", latestSequence: 1 },
          acceptedExecutionId: "execution-1",
        });
      },
    ),
  );
  renderComposer(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <PhaseAdjustmentComposer
        id="flow"
        revisionId="version-3"
        phase={{ detail: "", id: "prepare", title: "准备会议" }}
        ordinal={1}
        session={{ id: "session-1", chatId: "chat-1" }}
        defaults={{ runtimeId: "codex", accountId: "system" }}
        onAccepted={accepted}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(screen.getByTestId("composer-model-control")).toHaveTextContent(
      "native",
    ),
  );
  await user.click(screen.getByTestId("composer-model-control"));
  await user.click(screen.getByRole("combobox", { name: "账号" }));
  await user.click(screen.getByRole("option", { name: "阶段账号" }));
  await user.click(await screen.findByRole("radio", { name: "account-model" }));
  expect(
    await screen.findByRole("dialog", { name: "在当前聊天中继续" }),
  ).toBeVisible();
  await user.click(screen.getByRole("button", { name: "确认切换并继续" }));
  await waitFor(() =>
    expect(screen.getByTestId("composer-model-control")).toHaveTextContent(
      "account-model",
    ),
  );
  await user.keyboard("{Escape}");
  await user.type(
    screen.getByRole("textbox", { name: /输入消息/ }),
    "切换账号调整",
  );
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(accepted).toHaveBeenCalledWith("session-1"));
  expect(sends).toEqual([
    expect.objectContaining({
      sessionId: "session-1",
      defaults: expect.objectContaining({
        accountId: "phase-account",
        model: "account-model",
      }),
      startNewSession: true,
      historyMode: "recent",
      historyTurns: 5,
    }),
  ]);
  expect(localStorage.getItem("bot.account.chat:chat-1")).toBe("system");
  expect(screen.queryByText("已有创作需求")).not.toBeInTheDocument();
});

it.each(["消息历史", "会话摘要"])(
  "阶段输入按%s中的原执行终态解锁，新执行结束后可继续发送",
  async (terminalSource) => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    server.use(
      http.get(`${origin}/api/v1/chats/chat-1`, () =>
        HttpResponse.json({
          chat: { id: "chat-1", activeExecutionId: "running-execution" },
        }),
      ),
    );
    renderComposer(
      <QueryClientProvider client={queryClient}>
        <PhaseAdjustmentComposer
          id="flow"
          revisionId="version-3"
          phase={{ detail: "", id: "prepare", title: "准备会议" }}
          ordinal={1}
          session={{ id: "session-1", chatId: "chat-1" }}
          defaults={{ runtimeId: "codex" }}
          onAccepted={() => {}}
        />
      </QueryClientProvider>,
    );
    await waitFor(() =>
      expect(screen.getByTestId("composer-model-control")).toHaveTextContent(
        "native",
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /输入消息/ })).toHaveAttribute(
        "contenteditable",
        "false",
      ),
    );
    act(() => {
      queryClient.setQueryData(chatMessagesKey("chat-1"), {
        pages: [
          {
            latestSequence: 2,
            resources: [
              {
                id: "answer",
                role: "assistant",
                executionId: "running-execution",
                createdSequence: 1,
                status: terminalSource === "消息历史" ? "completed" : "running",
                revision: 2,
              },
            ],
          },
        ],
        pageParams: [undefined],
      });
      if (terminalSource === "会话摘要") {
        queryClient.setQueryData(
          getChatQueryKey({ path: { chatId: "chat-1" } }),
          {
            chat: {
              id: "chat-1",
              lastEndedExecutionId: "running-execution",
              lastEndedExecutionStatus: "completed",
              latestSequence: 3,
            },
          },
        );
      }
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /输入消息/ })).toHaveAttribute(
        "contenteditable",
        "true",
      ),
    );
    act(() => {
      queryClient.setQueryData(
        getChatQueryKey({ path: { chatId: "chat-1" } }),
        {
          chat: {
            id: "chat-1",
            activeExecutionId: "next-execution",
            lastEndedExecutionId: "running-execution",
            lastEndedExecutionStatus: "completed",
            latestSequence: 4,
          },
        },
      );
    });
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: /输入消息/ })).toHaveAttribute(
        "contenteditable",
        "false",
      ),
    );
    act(() => {
      queryClient.setQueryData(
        getChatQueryKey({ path: { chatId: "chat-1" } }),
        {
          chat: {
            id: "chat-1",
            lastEndedExecutionId: "next-execution",
            lastEndedExecutionStatus: "completed",
            latestSequence: 5,
          },
        },
      );
    });
    const input = screen.getByRole("textbox", { name: /输入消息/ });
    await waitFor(() =>
      expect(input).toHaveAttribute("contenteditable", "true"),
    );
    await user.type(input, "追加阶段要求");
    expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
  },
);

it("阶段要求绑定基准版本与稳定阶段，发送失败后保留输入并以同一身份重试", async () => {
  const user = userEvent.setup();
  const annotations: unknown[] = [];
  const sends: unknown[] = [];
  const accepted = vi.fn();
  const defaults = { runtimeId: "codex", model: "saved-model" };
  server.use(
    http.post(
      `${origin}/api/v1/workflows/flow/annotations`,
      async ({ request }) => {
        annotations.push(await request.json());
        return HttpResponse.json({ id: "annotation-1" });
      },
    ),
    http.post(
      `${origin}/api/v1/workflows/flow/creation/messages`,
      async ({ request }) => {
        sends.push(await request.json());
        return sends.length === 1
          ? HttpResponse.json({ message: "暂时无法发送" }, { status: 500 })
          : HttpResponse.json({
              id: "session-1",
              chatId: "chat-1",
              chat: { id: "chat-1", latestSequence: 1 },
              acceptedExecutionId: "execution-1",
            });
      },
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const chatKey = getChatQueryKey({ path: { chatId: "chat-1" } });
  queryClient.setQueryData(chatKey, { chat: { id: "chat-1" } });
  renderComposer(
    <QueryClientProvider client={queryClient}>
      <PhaseAdjustmentComposer
        id="flow"
        revisionId="version-3"
        phase={{ detail: "", id: "prepare", title: "准备会议" }}
        ordinal={2}
        session={{ id: "session-1", chatId: "chat-1", defaults }}
        defaults={defaults}
        onAccepted={accepted}
      />
    </QueryClientProvider>,
  );
  expect(screen.getByRole("button", { name: "发送消息" })).toBeDisabled();
  await user.type(
    screen.getByRole("textbox", { name: /输入消息/ }),
    "为材料清单增加负责人",
  );
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  await screen.findByRole("alert");
  expect(screen.getByRole("textbox")).toHaveValue("为材料清单增加负责人");
  expect(accepted).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(accepted).toHaveBeenCalledWith("session-1"));
  expect(annotations[0]).toMatchObject({
    baseRevisionId: "version-3",
    nodeId: "prepare",
    text: "为材料清单增加负责人",
  });
  expect(annotations[1]).toEqual(annotations[0]);
  expect(sends[1]).toEqual(sends[0]);
  expect(sends[0]).toMatchObject({ sessionId: "session-1", defaults });
  expect(record(sends[0])?.content).toEqual(
    "调整阶段「准备会议」：为材料清单增加负责人",
  );
  expect(screen.getByRole("textbox")).toHaveValue("");
});

it.each(["http", "network"] as const)(
  "阶段发送已接纳后，详情查询 %s 失败不恢复输入或阻止会话切换",
  async (failure) => {
    const user = userEvent.setup();
    const accepted = vi.fn();
    const sends = vi.fn(() =>
      HttpResponse.json({
        id: "accepted-session",
        chatId: "accepted-chat",
        chat: { id: "accepted-chat", latestSequence: 1 },
        acceptedExecutionId: "accepted-execution",
        execution: { id: "accepted-execution", status: "running" },
      }),
    );
    server.use(
      http.post(`${origin}/api/v1/workflows/flow/annotations`, () =>
        HttpResponse.json({ id: "annotation" }),
      ),
      http.post(`${origin}/api/v1/workflows/flow/creation/messages`, sends),
      http.get(`${origin}/api/v1/chats/accepted-chat`, () =>
        failure === "network"
          ? HttpResponse.error()
          : HttpResponse.json({ message: "详情暂不可用" }, { status: 500 }),
      ),
    );
    renderComposer(
      <QueryClientProvider
        client={
          new QueryClient({
            defaultOptions: {
              mutations: { retry: false },
              queries: { retry: false },
            },
          })
        }
      >
        <PhaseAdjustmentComposer
          id="flow"
          revisionId="version-3"
          phase={{ detail: "", id: "prepare", title: "准备会议" }}
          ordinal={1}
          defaults={{ runtimeId: "codex" }}
          onAccepted={accepted}
        />
      </QueryClientProvider>,
    );
    const input = screen.getByRole("textbox", { name: /输入消息/ });
    await user.type(input, "为材料清单增加负责人");
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(accepted).toHaveBeenCalledWith("accepted-session"),
    );
    expect(accepted).toHaveBeenCalledTimes(1);
    expect(sends).toHaveBeenCalledTimes(1);
    expect(input).toHaveValue("");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  },
);

it("阶段调整沿用聊天默认配置并使用当前模型新建会话", async () => {
  const user = userEvent.setup();
  const sends: unknown[] = [];
  const accepted = vi.fn();
  server.use(
    http.post(`${origin}/api/v1/workflows/flow/annotations`, () =>
      HttpResponse.json({ id: "annotation-1" }),
    ),
    http.post(
      `${origin}/api/v1/workflows/flow/creation/messages`,
      async ({ request }) => {
        sends.push(await request.json());
        return HttpResponse.json({
          id: "new-session",
          chatId: "new-chat",
          chat: { id: "new-chat", latestSequence: 1 },
          acceptedExecutionId: "new-execution",
        });
      },
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } },
  });
  const content = (defaults?: { runtimeId: string; model: string }) => (
    <QueryClientProvider client={queryClient}>
      <PhaseAdjustmentComposer
        id="flow"
        revisionId="version-3"
        phase={{ detail: "", id: "prepare", title: "准备会议" }}
        ordinal={2}
        defaults={defaults}
        onAccepted={accepted}
      />
    </QueryClientProvider>
  );
  const view = renderComposer(content());
  await user.type(screen.getByRole("textbox"), "补充材料负责人");
  const defaults = { runtimeId: "codex", model: "current-model" };
  view.rerender(
    <MemoryRouter>
      <WorkbenchProvider>
        <ChatQueueProvider>
          <TooltipProvider>{content(defaults)}</TooltipProvider>
        </ChatQueueProvider>
      </WorkbenchProvider>
    </MemoryRouter>,
  );
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(accepted).toHaveBeenCalledWith("new-session"));
  expect(sends).toHaveLength(1);
  expect(record(sends[0])?.sessionId).toBeUndefined();
  expect(record(sends[0])?.defaults).toMatchObject(defaults);
});

it("阶段输入沿用聊天键盘交互：Shift+Enter 换行，普通 Enter 发送且不重复提交表单", async () => {
  const user = userEvent.setup();
  const annotations: unknown[] = [];
  const sends: unknown[] = [];
  server.use(
    http.post(
      `${origin}/api/v1/workflows/flow/annotations`,
      async ({ request }) => {
        annotations.push(await request.json());
        return HttpResponse.json({ id: "annotation-1" });
      },
    ),
    http.post(
      `${origin}/api/v1/workflows/flow/creation/messages`,
      async ({ request }) => {
        sends.push(await request.json());
        return HttpResponse.json({
          id: "session-1",
          chatId: "chat-1",
          chat: { id: "chat-1", latestSequence: 1 },
          acceptedExecutionId: "execution-1",
        });
      },
    ),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  renderComposer(
    <QueryClientProvider client={queryClient}>
      <PhaseAdjustmentComposer
        id="flow"
        revisionId="version-3"
        phase={{ detail: "", id: "prepare", title: "准备会议" }}
        ordinal={1}
        defaults={{ runtimeId: "codex" }}
        onAccepted={() => {}}
      />
    </QueryClientProvider>,
  );
  const input = screen.getByRole("textbox", { name: /输入消息/ });
  await user.type(input, "检查前置条件");
  await user.keyboard("{Shift>}{Enter}{/Shift}补充恢复步骤");
  expect(sends).toEqual([]);
  await user.keyboard("{Enter}");
  await waitFor(() => expect(sends).toHaveLength(1));
  expect(annotations).toHaveLength(1);
  expect(record(annotations[0])?.text).toBe("检查前置条件\n补充恢复步骤");
  expect(record(sends[0])?.content).toBe(
    "调整阶段「准备会议」：检查前置条件\n补充恢复步骤",
  );
  await waitFor(() => expect(input).toHaveValue(""));
});

it("阶段输入复用聊天的中文输入法保护，确认候选字的 Enter 不触发批注或发送", async () => {
  const user = userEvent.setup();
  const annotations = vi.fn();
  const sends = vi.fn();
  server.use(
    http.post(`${origin}/api/v1/workflows/flow/annotations`, () => {
      annotations();
      return HttpResponse.json({ id: "annotation-1" });
    }),
    http.post(`${origin}/api/v1/workflows/flow/creation/messages`, () => {
      sends();
      return HttpResponse.json({
        id: "session-1",
        chatId: "chat-1",
        chat: { id: "chat-1", latestSequence: 1 },
        acceptedExecutionId: "execution-1",
      });
    }),
  );
  renderComposer(
    <QueryClientProvider
      client={
        new QueryClient({
          defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
          },
        })
      }
    >
      <PhaseAdjustmentComposer
        id="flow"
        revisionId="version-3"
        phase={{ detail: "", id: "prepare", title: "准备会议" }}
        ordinal={1}
        defaults={{ runtimeId: "codex" }}
        onAccepted={() => {}}
      />
    </QueryClientProvider>,
  );
  const input = screen.getByRole("textbox", { name: /输入消息/ });
  await user.type(input, "补充条件");
  fireEvent.compositionStart(input);
  fireEvent.keyDown(input, { key: "Enter", isComposing: true, keyCode: 229 });
  fireEvent.compositionEnd(input);
  fireEvent.keyDown(input, { key: "Enter" });
  expect(annotations).not.toHaveBeenCalled();
  expect(sends).not.toHaveBeenCalled();
  await waitFor(() => expect(input).toHaveValue("补充条件"));
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(sends).toHaveBeenCalledTimes(1));
  expect(annotations).toHaveBeenCalledTimes(1);
});
