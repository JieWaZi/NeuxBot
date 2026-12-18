import type * as ChatEvents from "@/shared/api/events";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import type { ConversationSubject } from "../../api/main-conversation";
import type { BotChatMessage } from "../../runtime/chat-projection";
import { ChatMessageList } from "../../components/chat-thread";
import { ChatMessageProjection } from "../../components/chat-message-nodes";
import { PublicConversationMessage } from "../../components/main-conversation-message";
import { MainConversationWait } from "../../components/main-conversation-wait";
import { OrdinaryConversation } from "../ordinary-conversation";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type * as GlobalEvents from "@/shared/api/global-events";
import type { subscribeChat } from "@/shared/api/events";
import type { GetChatExecutionTraceResponse } from "@/shared/api/generated/types.gen";
import { initializeApi } from "@/shared/api/runtime";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { ExecutionTraceButton, ExecutionTraceProvider } from "./index";

const { listen, stop, teamListen, teamStop } = vi.hoisted(() => ({
  listen: vi.fn<typeof subscribeChat>(),
  stop: vi.fn(),
  teamListen: vi.fn<typeof GlobalEvents.subscribeGlobalEvents>(),
  teamStop: vi.fn(),
}));
vi.mock("@/shared/api/events", async (importOriginal) => ({
  ...(await importOriginal<typeof ChatEvents>()),
  subscribeChat: listen,
}));
vi.mock("@/shared/api/global-events", async (importOriginal) => ({
  ...(await importOriginal<typeof GlobalEvents>()),
  subscribeGlobalEvents: teamListen,
}));
const api = setupServer();
const endpoint =
  "http://127.0.0.1:8080/api/v1/chats/:chatId/executions/:executionId/trace";
beforeAll(() => api.listen({ onUnhandledRequest: "error" }));
beforeEach(async () => {
  await initializeApi();
  listen.mockReturnValue(stop);
  teamListen.mockReturnValue(teamStop);
});
afterEach(() => {
  cleanup();
  api.resetHandlers();
  vi.clearAllMocks();
});
afterAll(() => api.close());

function mount(teamId?: string, defaultSubject?: ConversationSubject) {
  const client = new QueryClient();
  const view = (id: string) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ExecutionTraceProvider scopeId={id} teamId={teamId}>
          <ExecutionTraceButton
            chatId="chat"
            executionId="first"
            conversationId={defaultSubject ? "b".repeat(32) : undefined}
            defaultSubject={defaultSubject}
          />
          <ExecutionTraceButton
            chatId="work"
            executionId="second"
            conversationId="team"
          />
          <ExecutionTraceButton chatId="" executionId="unavailable" />
        </ExecutionTraceProvider>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const ui = render(view("initial"));
  const [first, second] = screen.getAllByRole("button", {
    name: "查看执行轨迹",
  });
  if (!first || !second) throw new Error("缺少轨迹入口");
  return { first, second, switchScope: () => ui.rerender(view("next")) };
}

const trace = {
  executionId: "first",
  revision: 9,
  status: "canceled",
  coverage: "partial",
  startedAt: 1000,
  endedAt: 3000,
  spans: [
    {
      id: "tool1",
      parentId: "runtime",
      kind: "tool",
      title: "Read file",
      startedAt: 1100,
      endedAt: 2900,
      status: "failed",
      summary: "未找到文件",
    },
    {
      id: "tool2",
      parentId: "runtime",
      kind: "tool",
      title: "Read file",
      startedAt: 1500,
      endedAt: 1800,
      status: "completed",
    },
    {
      id: "runtime",
      kind: "runtime",
      title: "Run",
      startedAt: 1000,
      endedAt: 3000,
      status: "canceled",
    },
    {
      id: "question",
      parentId: "tool1",
      kind: "question",
      title: "Question",
      startedAt: 1210,
      endedAt: 1800,
      status: "interrupted",
    },
  ],
} satisfies GetChatExecutionTraceResponse;

it("按需弹窗展示真实阶段与工具，使用墙钟时间，键盘先关详情再关弹窗并恢复焦点", async () => {
  const user = userEvent.setup();
  const requests: string[] = [];
  api.use(
    http.get(endpoint, ({ request }) => {
      requests.push(request.url);
      return HttpResponse.json(trace);
    }),
  );
  const { first } = mount();
  expect(requests).toHaveLength(0);
  expect(screen.getAllByRole("button")).toHaveLength(2);
  first.focus();
  await user.keyboard("{Enter}");
  const modal = await screen.findByRole("dialog", { name: "执行轨迹" });
  const tree = await within(modal).findByRole("treegrid");
  expect(screen.queryByRole("complementary")).toBeNull();
  expect(requests).toEqual([
    "http://127.0.0.1:8080/api/v1/chats/chat/executions/first/trace",
  ]);
  expect(listen).not.toHaveBeenCalled();
  expect(screen.queryByText(/Token|模型调用|\$/)).toBeNull();
  expect(screen.getByText("部分记录")).toBeInTheDocument();
  const row = within(tree).getByRole("row", {
    name: /本轮执行.*已取消.*2.0s/,
  });
  expect(within(tree).getAllByRole("row", { name: /读取文件/ })).toHaveLength(
    2,
  );
  const failed = within(tree).getByRole("row", {
    name: /读取文件.*失败.*1.8s/,
  });
  expect(failed).toHaveAttribute("data-state", "failed");
  expect(
    within(tree).getByRole("row", { name: /等待回答.*已中断/ }),
  ).toBeVisible();
  row.focus();
  await user.keyboard("{ArrowDown}{Enter}");
  const details = screen.getByRole("region", { name: /读取文件.*详情/ });
  expect(details).toHaveTextContent("+100ms");
  expect(
    within(details).queryByRole("tab", {
      name: /Request|Response|请求|响应|输入|输出|重试/,
    }),
  ).toBeNull();
  await user.click(within(details).getByRole("tab", { name: "失败" }));
  expect(details).toHaveTextContent("未找到文件");
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("region")).toBeNull();
  expect(modal).toBeVisible();
  expect(failed).toHaveFocus();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(first).toHaveFocus());
});

it("工具行按原生页签查看输入输出，脚本和链接按文本展示，失败摘要与输出共存", async () => {
  const input = { path: "notes.txt", text: "<img src=x onerror=alert(1)>" };
  const output =
    "<script>alert(1)</script>\n<a href='https://example.org/'>link</a>";
  api.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        ...trace,
        spans: trace.spans.map((step) =>
          step.id === "tool1"
            ? {
                ...step,
                toolInput: JSON.stringify(input),
                toolOutput: output,
              }
            : step,
        ),
      }),
    ),
  );
  const user = userEvent.setup();
  await user.click(mount().first);
  const row = await screen.findByRole("row", { name: /读取文件.*失败/ });
  expect(screen.queryByText(/notes.txt/)).toBeNull();
  await user.click(row);
  const details = screen.getByRole("region", { name: /读取文件.*详情/ });
  const tabs = within(details);
  expect(tabs.getByRole("tab", { name: "输入", selected: true })).toBeVisible();
  expect(tabs.getByLabelText("输入", { selector: "pre" }).textContent).toBe(
    JSON.stringify(input, null, 2),
  );
  expect(details.querySelector("img")).toBeNull();
  await user.click(tabs.getByRole("button", { name: "复制输入" }));
  expect(await navigator.clipboard.readText()).toBe(
    JSON.stringify(input, null, 2),
  );
  await user.click(tabs.getByRole("tab", { name: "输出" }));
  expect(tabs.getByLabelText("输出", { selector: "pre" }).textContent).toBe(
    output,
  );
  expect(tabs.getByRole("tabpanel")).toHaveTextContent("未找到文件");
  expect(details.querySelector("script, a")).toBeNull();
  await user.keyboard("{ArrowRight}");
  expect(tabs.getByRole("tab", { name: "耗时", selected: true })).toHaveFocus();
  expect(tabs.getByRole("tabpanel")).toHaveTextContent("+100ms");
});

it("仅显示当前工具可用的字段，切换到非工具阶段不保留正文", async () => {
  const longResult = "A".repeat(20_050) + "末尾";
  api.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        ...trace,
        spans: trace.spans.map((step) => ({
          ...step,
          toolInput: step.id === "tool1" ? "raw-input" : undefined,
          toolOutput:
            step.id === "tool2"
              ? longResult
              : step.kind !== "tool"
                ? "unexpected"
                : undefined,
        })),
      }),
    ),
  );
  const user = userEvent.setup();
  await user.click(mount().first);
  await user.click(
    await screen.findByRole("row", { name: /读取文件.*已完成/ }),
  );
  expect(screen.queryByRole("tab", { name: "输入" })).toBeNull();
  expect(
    screen.getByRole("tab", { name: "输出", selected: true }),
  ).toBeVisible();
  expect(screen.getByRole("tabpanel")).not.toHaveTextContent("末尾");
  await user.click(screen.getByRole("button", { name: /显示全部/ }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent("末尾");
  await user.click(screen.getByRole("row", { name: /读取文件.*失败/ }));
  expect(screen.queryByRole("tab", { name: "输出" })).toBeNull();
  expect(screen.getByRole("tabpanel")).toHaveTextContent("raw-input");
  await user.click(screen.getByRole("row", { name: /运行.*已取消/ }));
  expect(screen.getAllByRole("tab")).toHaveLength(1);
  expect(screen.getByRole("tab", { name: "耗时" })).toBeVisible();
  expect(screen.queryByText(/raw-input|unexpected|末尾/)).toBeNull();
});

it("按工具或失败筛选，支持搜索、排序和时间区间筛选", async () => {
  api.use(http.get(endpoint, () => HttpResponse.json(trace)));
  const user = userEvent.setup();
  await user.click(mount().first);
  const grid = await screen.findByRole("treegrid");
  const rows = () => within(grid).getAllByRole("row").slice(1);
  expect(rows()).toHaveLength(4);
  await user.click(screen.getByRole("radio", { name: /工具/ }));
  expect(rows()).toHaveLength(2);
  await user.click(screen.getByRole("button", { name: "耗时" }));
  expect(rows()[0]).toHaveAccessibleName(/1.8s/);
  await user.click(screen.getByRole("button", { name: "耗时" }));
  expect(rows()[0]).toHaveAccessibleName(/300ms/);
  await user.click(screen.getByRole("radio", { name: /失败/ }));
  expect(rows()).toHaveLength(1);
  const search = screen.getByRole("searchbox");
  await user.type(search, "不存在");
  expect(screen.getByText("没有匹配的步骤")).toBeVisible();
  await user.keyboard("{Escape}");
  expect(search).toHaveValue("");
  const strip = screen.getByRole("group", { name: /时间线/ });
  strip.focus();
  await user.keyboard("{ArrowRight}");
  expect(strip).toHaveAttribute("data-brush");
  await user.keyboard("{Escape}");
  expect(strip).not.toHaveAttribute("data-brush");
  expect(screen.getByRole("dialog")).toBeVisible();
});

it("核对团队来源参数，失败可重试，切换轮次和会话不残留上一轮内容", async () => {
  const requests: string[] = [];
  api.use(
    http.get(endpoint, ({ request }) => {
      requests.push(request.url);
      if (requests.length === 1) return HttpResponse.json(trace);
      if (requests.length === 2)
        return HttpResponse.json({ message: "error" }, { status: 500 });
      return HttpResponse.json({
        ...trace,
        executionId: "second",
        coverage: "none",
        spans: [],
      });
    }),
  );
  const { first, second, switchScope } = mount();
  fireEvent.click(first);
  await screen.findByRole("treegrid");
  await userEvent.keyboard("{Escape}");
  await waitFor(() => expect(first).toHaveFocus());
  fireEvent.click(second);
  expect(screen.queryByRole("treegrid")).toBeNull();
  await screen.findByRole("alert");
  expect(requests[1]).toBe(
    "http://127.0.0.1:8080/api/v1/chats/work/executions/second/trace?conversationId=team",
  );
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  await screen.findByText("本轮没有轨迹记录");
  switchScope();
  expect(screen.queryByRole("dialog")).toBeNull();
});

const waiting = {
  ...trace,
  status: "waiting",
  endedAt: undefined,
  startedAt: Date.now(),
  spans: [
    {
      id: "approval",
      kind: "approval",
      status: "waiting",
      title: "Approval",
      startedAt: Date.now(),
    },
  ],
} satisfies GetChatExecutionTraceResponse;
it("仅在新持久版本到达时更新，终态释放订阅，原生用量只显示一次", async () => {
  let calls = 0;
  api.use(
    http.get(endpoint, () =>
      HttpResponse.json(
        ++calls === 1
          ? waiting
          : {
              ...trace,
              revision: 10,
              status: "completed",
              tokenUsage: { totalWithCacheRead: 1234 },
            },
      ),
    ),
  );
  fireEvent.click(mount().first);
  await screen.findByRole("row", { name: /等待审批.*等待回应/ });
  const listener = listen.mock.calls[0]?.[1];
  expect(listener?.after).toBe(9);
  act(() => {
    listener?.onEvent({ sequence: 9 });
    listener?.onEvent({ sequence: 10, transient: true });
    listener?.onEvent({ sequence: 11, message: { executionId: "other" } });
  });
  await new Promise((r) => setTimeout(r, 260));
  expect(calls).toBe(1);
  act(() => listener?.onEvent({ sequence: 10 }));
  await screen.findByText("1,234");
  expect(screen.getAllByText("Token")).toHaveLength(1);
  expect(calls).toBe(2);
  await waitFor(() => expect(stop).toHaveBeenCalledTimes(1));
});

it("详情打开时更新同一工具输出，重连核验撤权后清空输入输出与旧快照", async () => {
  let calls = 0;
  api.use(
    http.get(endpoint, () => {
      if (++calls > 2)
        return HttpResponse.json({ code: "ChatNotFound" }, { status: 404 });
      return HttpResponse.json({
        ...waiting,
        revision: 8 + calls,
        spans: [
          {
            id: "tool",
            title: "Read file",
            kind: "tool",
            startedAt: waiting.startedAt,
            status: calls === 1 ? "running" : "completed",
            endedAt: calls === 1 ? undefined : waiting.startedAt + 50,
            toolInput: "before-read",
            toolOutput: calls === 1 ? undefined : "after-read",
          },
        ],
      });
    }),
  );
  fireEvent.click(mount().first);
  fireEvent.click(await screen.findByRole("row", { name: /读取文件/ }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent("before-read");
  expect(screen.queryByRole("tab", { name: "输出" })).toBeNull();
  act(() => listen.mock.calls[0]?.[1].onEvent({ sequence: 10 }));
  fireEvent.click(await screen.findByRole("tab", { name: "输出" }));
  expect(screen.getByRole("tabpanel")).toHaveTextContent("after-read");
  await act(async () => {
    await listen.mock.calls[0]?.[1].reconcileCursor(
      new AbortController().signal,
    );
  });
  await screen.findByText("执行轨迹不可用");
  expect(screen.queryByRole("treegrid")).toBeNull();
  expect(screen.queryByText(/after-read|before-read/)).toBeNull();
});

it("父执行结束后，团队回件仍按原公开主体更新同一弹窗", async () => {
  let calls = 0;
  const child = {
    id: "member",
    kind: "subagent",
    title: "小林",
    status: "completed",
    startedAt: 1900,
    endedAt: 3500,
  } as const;
  const childStep = {
    id: "member:runtime",
    parentId: child.id,
    kind: "runtime",
    startedAt: 2000,
    endedAt: 3500,
    status: "completed",
  } as const;
  const childTool = {
    id: "member:tool",
    parentId: childStep.id,
    kind: "tool",
    title: "Search",
    startedAt: 2100,
    endedAt: 2200,
    status: "completed",
  } as const;
  api.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        ...trace,
        executionId: "second",
        endedAt: 3500,
        spans:
          ++calls === 1
            ? trace.spans
            : [...trace.spans, childTool, childStep, child],
      }),
    ),
  );
  const { second, switchScope } = mount("owner");
  fireEvent.click(second);
  await screen.findByRole("treegrid");
  expect(listen).not.toHaveBeenCalled();
  expect(teamListen).toHaveBeenCalledWith(
    "main-conversations",
    { kind: "team", id: "owner" },
    expect.anything(),
  );
  act(() =>
    teamListen.mock.calls[0]?.[2].onEvent({
      protocolVersion: 1,
      epoch: "e",
      connectionId: "c",
      deliverySequence: 1,
      topic: "main-conversations",
      resource: { kind: "team", id: "owner" },
      type: "main-conversations.changed",
      eventId: "event",
      payload: {},
    }),
  );
  await screen.findByRole("row", { name: /小林.*成员执行.*已完成/ });
  expect(
    screen.getByRole("row", { name: /搜索.*工具调用.*小林.*已完成.*100ms/ }),
  ).toBeVisible();
  expect(calls).toBe(2);
  switchScope();
  expect(teamStop).toHaveBeenCalledTimes(1);
});

function footerTrace() {
  const trigger = screen.getByRole("button", { name: "查看执行轨迹" });
  expect(trigger.closest("footer .ui-mac__bar")).toBeTruthy();
  expect(trigger.closest(".ui-thinkc")).toBeNull();
  expect(trigger).toHaveClass("ui-mac__btn--trace");
  expect(trigger.closest("footer")).toHaveClass(
    "opacity-0",
    "group-hover/message-actions:opacity-100",
    "group-has-[:focus-visible]/message-actions:opacity-100",
    "has-[[data-state=open]]:opacity-100",
    "[@media(hover:none)]:opacity-100",
  );
  return trigger;
}

function ordinaryPage() {
  const client = new QueryClient();
  return (message: BotChatMessage) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <OrdinaryConversation enabled chatId="chat">
          <ChatMessageList
            name="伙伴"
            views={new ChatMessageProjection().update([
              {
                id: "input",
                role: "user",
                content: "提问",
                executionId: "first",
              },
              {
                id: "answer",
                role: "assistant",
                executionId: "first",
                ...message,
              },
            ])}
          />
        </OrdinaryConversation>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const runningMessage = {
  status: "running",
  createdAt: Date.now() - 5_520_000,
  displayParts: [
    {
      type: "tool",
      id: "read",
      toolAction: "read_file",
      toolStatus: "running",
    },
  ],
} satisfies BotChatMessage;

it("等待首个过程前不展示轨迹，继承、乐观和缺少执行标识的消息无入口", () => {
  const page = ordinaryPage();
  const view = render(page({ status: "pending" }));
  expect(screen.queryByRole("button", { name: "查看执行轨迹" })).toBeNull();
  view.rerender(
    page({
      status: "running",
      readable: true,
      createdAt: runningMessage.createdAt,
      displayParts: [{ type: "text", text: "部分回答" }],
    }),
  );
  expect(screen.queryByRole("button", { name: "查看执行轨迹" })).toBeNull();
  expect(
    view.container.querySelector('[data-role="assistant"] time'),
  ).toBeNull();
  for (const status of ["completed", "failed", "canceled"] as const) {
    view.rerender(page({ status }));
    expect(footerTrace().closest("[data-role]")).toHaveAttribute(
      "data-role",
      "assistant",
    );
  }
  view.rerender(
    page({
      status: "completed",
      displayParts: [{ type: "text", text: "答案" }],
    }),
  );
  const trigger = footerTrace();
  const actions = trigger.closest<HTMLElement>(".ui-mac__bar");
  if (!actions) throw new Error("缺少消息操作栏");
  expect(
    within(actions).getByRole("button", { name: "复制" }),
  ).toBeInTheDocument();
  for (const fields of [
    { inherited: true },
    { optimistic: true },
    { executionId: undefined },
  ]) {
    view.rerender(page({ ...runningMessage, ...fields }));
    expect(screen.queryByRole("button", { name: "查看执行轨迹" })).toBeNull();
    view.rerender(page({ status: "completed", ...fields }));
    expect(screen.queryByRole("button", { name: "查看执行轨迹" })).toBeNull();
  }
});

it("团队等待和预览时隐藏轨迹，正式答复后可打开并恢复焦点", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  client.setQueryData(
    getWakerOptions({ path: { wakerId: "member" } }).queryKey,
    { id: "member", name: "成员" },
  );
  api.use(http.get(endpoint, () => HttpResponse.json(trace)));
  const subject = {
    subjectType: "team",
    subjectId: "members",
    conversationId: "team",
  } as const;
  const page = (state: "waiting" | "preview" | "message") => (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <OrdinaryConversation enabled teamId="members" conversationId="team">
            {state === "waiting" ? (
              <MainConversationWait
                subject={subject}
                openSource={vi.fn()}
                work={{
                  workChatId: "work",
                  executionId: "first",
                  sourceWakerId: "member",
                }}
              />
            ) : (
              <PublicConversationMessage
                key={state}
                subject={subject}
                active
                openFile={vi.fn()}
                preview={state === "preview"}
                row={{
                  id: "answer",
                  role: "assistant",
                  content: "团队结果",
                  sourceChatId: "work",
                  traceExecutionId: "first",
                }}
              />
            )}
          </OrdinaryConversation>
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(page("waiting"));
  expect(screen.queryByRole("button", { name: "查看执行轨迹" })).toBeNull();
  view.rerender(page("preview"));
  expect(screen.queryByRole("button", { name: "查看执行轨迹" })).toBeNull();
  expect(screen.queryByRole("button", { name: "复制消息" })).toBeNull();
  view.rerender(page("message"));
  const trigger = footerTrace();
  trigger.focus();
  await userEvent.keyboard("{Enter}");
  await screen.findByRole("treegrid");
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "关闭" }),
  );
  await waitFor(() => expect(footerTrace()).toHaveFocus());
  expect(footerTrace().closest(".ui-mac__bar")).toContainElement(
    screen.getByRole("button", { name: "复制消息" }),
  );
});

it("团队回答默认不读取明细，展开只列出摘要，轨迹弹窗独立打开", async () => {
  const read = vi.fn();
  api.use(
    http.get(endpoint, ({ request }) => {
      read(new URL(request.url).searchParams.get("conversationId"));
      return HttpResponse.json(trace);
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TooltipProvider>
        <OrdinaryConversation enabled teamId="members" conversationId="team">
          <MemoryRouter>
            <PublicConversationMessage
              active
              openFile={vi.fn()}
              subject={{
                subjectType: "team",
                subjectId: "members",
                conversationId: "team",
              }}
              row={{
                id: "answer",
                role: "assistant",
                sequence: 1,
                content: "团队结果",
                sourceChatId: "work",
                traceExecutionId: "first",
              }}
              onDelete={vi.fn()}
            />
          </MemoryRouter>
        </OrdinaryConversation>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const toggle = screen.getByRole("button", {
    name: "工作过程",
    expanded: false,
  });
  const traceButton = footerTrace();
  expect(traceButton.closest(".ui-mac__bar")).toContainElement(
    screen.getByRole("button", { name: "更多操作" }),
  );
  expect(read).not.toHaveBeenCalled();
  fireEvent.click(toggle);
  expect(await screen.findByText("读取了文件")).toBeVisible();
  expect(screen.getByText("读取文件失败")).toBeVisible();
  expect(screen.queryByText(/× \d/)).toBeNull();
  expect(read).toHaveBeenCalledWith("team");
  expect(screen.queryByText("未找到文件")).toBeNull();
  fireEvent.click(toggle);
  fireEvent.click(footerTrace());
  expect(
    await screen.findByRole("heading", { name: "执行轨迹" }),
  ).toBeVisible();
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});
