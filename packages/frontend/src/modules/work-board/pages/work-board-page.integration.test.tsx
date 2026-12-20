import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { useEffect, type ReactNode } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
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
import { ChatQueueProvider, WorkbenchProvider } from "@/modules/chat";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { client } from "@/shared/api/generated/client.gen";
import { WorkBoardIntro } from "../components/work-board-intro";
import { WorkBoardPage } from "./work-board-page";
import type { GlobalEventObserver } from "@/shared/api/global-events";
// 业务集成测试保留真实头像外壳与名称；形象绘制及异步资源生命周期由 companion 专属测试验证。
vi.mock("@/shared/companion/companion-avatar", () => ({
  CompanionAvatar: () => null,
}));
const eventObservers = vi.hoisted(() => new Map<GlobalEventObserver, string>());
const readyEpoch = vi.hoisted(() => ({
  current: undefined as string | undefined,
}));
vi.mock("@/shared/api/global-events", () => ({
  registerCoreConnectionRecovery: () => () => {},
  getReadyEventEpoch: () => readyEpoch.current,
  subscribeGlobalEvents: (
    topic: string,
    _resource: unknown,
    observer: GlobalEventObserver,
  ) => {
    eventObservers.set(observer, topic);
    return () => eventObservers.delete(observer);
  },
}));
function publishWorkBoardChange(type = "changed", epoch = "epoch") {
  const topic = "work-board";
  act(() => {
    for (const [observer, subscribedTopic] of eventObservers)
      if (subscribedTopic === topic)
        observer.onEvent({
          protocolVersion: 1,
          epoch,
          connectionId: "connection",
          deliverySequence: 1,
          topic,
          type: `${topic}.${type}`,
          resource: { kind: "global" },
          eventId: "event",
          payload: {},
        });
  });
}

const origin = "http://work-board.test";
function boardResponse(value: Record<string, unknown>) {
  if ("attentionCount" in value) {
    const {
      actionWorkCount,
      attentionCount,
      resultCount,
      attention,
      results,
      ...counts
    } = value;
    return HttpResponse.json({
      complete: true,
      epoch: "epoch",
      activityThrough: "2026-12-15",
      activityDays: {},
      recentPreview: [],
      runningPreview: [],
      workCount: 1,
      runningCount: 0,
      endedCount: 1,
      waitingWorkCount: actionWorkCount ?? 0,
      pendingRequestCount: attentionCount,
      awaitingViewWorkCount: resultCount,
      actionPreview: attention,
      awaitingViewPreview: results,
      ...counts,
    });
  }
  if ("resources" in value && !("totalSize" in value))
    return HttpResponse.json({
      totalSize: value.hasMore
        ? 21
        : Array.isArray(value.resources)
          ? value.resources.length
          : 0,
      complete: true,
      epoch: "epoch",
      ...value,
    });
  return HttpResponse.json({ complete: true, epoch: "epoch", ...value });
}
beforeEach(() => {
  readyEpoch.current = undefined;
  client.setConfig({ baseUrl: origin });
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  );
});
const server = setupServer(
  http.get(`${origin}/api/v1/usage/summary`, () => HttpResponse.json({})),
  http.get(`${origin}/api/v1/projects`, () =>
    HttpResponse.json({ resources: [], totalSize: 0 }),
  ),
  http.get(`${origin}/api/v1/wakers/:id/recent-project`, () =>
    HttpResponse.json({}),
  ),
  http.get(`${origin}/api/v1/wakers/:id/skills`, () => HttpResponse.json([])),
  http.get(`${origin}/api/v1/wakers/:id/connectors`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${origin}/api/v1/wakers/:id/plugin-references`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${origin}/api/v1/runtimes`, () =>
    HttpResponse.json({ resources: [] }),
  ),
  http.get(`${origin}/api/v1/wakers`, () =>
    boardResponse({ resources: [], totalSize: 0 }),
  ),
  http.get(`${origin}/api/v1/channels`, () =>
    boardResponse({ resources: [], totalSize: 0 }),
  ),
);
beforeAll(() => {
  client.setConfig({ baseUrl: origin });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
});
const entry = {
  ownerKind: "chat",
  ownerId: "a".repeat(32),
  chatId: "a".repeat(32),
  wakerId: "b".repeat(32),
  title: "整理资料",
  executorName: "资料伙伴",
  source: "automatic",
  activity: "idle",
  lastStatus: "completed",
  updatedAt: 1000,
  approvalCount: 0,
  inputCount: 0,
  reviewCount: 0,
  awaitingView: true,
  unreadMessageCount: 1,
  firstUnreadMessageID: "c".repeat(32),
};

function mount(
  initial = "/work-board",
  controls?: ReactNode,
  content: ReactNode = <WorkBoardPage />,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initial]}>
        <ChatQueueProvider>
          <WorkbenchProvider>
            {controls}
            {content}
          </WorkbenchProvider>
        </ChatQueueProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

it("连续输入仅提交一次列表路由和一次搜索请求", async () => {
  const visits = vi.fn();
  const reads = vi.fn();
  function Locations() {
    const location = useLocation();
    useEffect(() => {
      visits(location.search);
    }, [location]);
    return null;
  }
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({ attentionCount: 0 }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      reads(new URL(request.url).searchParams.get("query"));
      return boardResponse({ resources: [], hasMore: false });
    }),
  );
  mount("/work-board?tab=all", <Locations />);
  await waitFor(() => expect(reads).toHaveBeenCalledWith(""));
  visits.mockClear();
  reads.mockClear();
  await userEvent
    .setup()
    .type(screen.getByRole("searchbox", { name: "搜索任务标题" }), "abcdef");
  await waitFor(() => expect(reads.mock.calls).toEqual([["abcdef"]]));
  expect(visits.mock.calls).toEqual([["?tab=all&query=abcdef"]]);
});

it("键盘切换表格、列表和看板，保留筛选、页码与游标并暂停隐藏表格读取", async () => {
  const summaries = vi.fn();
  const lists = vi.fn();
  let results = 0;
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () => {
      summaries();
      return boardResponse({
        attentionCount: 0,
        resultCount: results,
        attention: [],
        results: [],
      });
    }),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      lists(Object.fromEntries(new URL(request.url).searchParams));
      return boardResponse({
        resources: [entry],
        totalSize: 60,
        hasMore: true,
        nextCursor: "next-page",
      });
    }),
  );
  function CurrentRoute() {
    return <output aria-label="页签路由">{useLocation().search}</output>;
  }
  const queryClient = mount(
    "/work-board?tab=all&source=automatic&query=归档&states=completed&page=2&cursor=kept&pageSize=20&from=2026-10-01&to=2026-10-12",
    <CurrentRoute />,
  );
  const user = userEvent.setup();
  const table = await screen.findByRole("table", { name: "工作记录" });
  await within(table).findByText("整理资料");
  const activity = screen.getByRole("heading", { name: "任务活动" });
  const views = within(screen.getByRole("radiogroup", { name: "任务视图" }));
  const tableView = views.getByRole("radio", { name: "表格", checked: true });
  const listQuery = queryClient
    .getQueryCache()
    .find({ queryKey: ["work-board", "list"], exact: false });
  expect(listQuery?.getObserversCount()).toBe(1);
  const before = lists.mock.calls.length;
  tableView.focus();
  await user.keyboard("{ArrowLeft}");
  expect(
    views.getByRole("radio", { name: "列表", checked: true }),
  ).toHaveFocus();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(
    new URLSearchParams(
      screen.getByLabelText("页签路由").textContent ?? "",
    ).get("layout"),
  ).toBe("list");
  await user.keyboard("{ArrowLeft}");
  expect(
    views.getByRole("radio", { name: "看板", checked: true }),
  ).toHaveFocus();
  const route = new URLSearchParams(
    screen.getByLabelText("页签路由").textContent ?? "",
  );
  expect(route.has("layout")).toBe(false);
  expect(Object.fromEntries(route)).toMatchObject({
    tab: "current",
    source: "automatic",
    query: "归档",
    states: "completed",
    page: "2",
    cursor: "kept",
    pageSize: "20",
    from: "2026-10-01",
    to: "2026-10-12",
  });
  expect(listQuery?.getObserversCount()).toBe(0);
  const previousSummaries = summaries.mock.calls.length;
  results = 4;
  publishWorkBoardChange();
  await waitFor(
    () =>
      expect(summaries.mock.calls.length).toBeGreaterThan(previousSummaries),
    { timeout: 7000 },
  );
  await waitFor(() =>
    expect(
      within(screen.getByRole("region", { name: "待查看" })).getByRole(
        "heading",
      ),
    ).toHaveTextContent("4"),
  );
  expect(lists).toHaveBeenCalledTimes(before);
  await user.keyboard("{ArrowRight}{ArrowRight}");
  expect(
    views.getByRole("radio", { name: "表格", checked: true }),
  ).toHaveFocus();
  await within(
    await screen.findByRole("table", { name: "工作记录" }),
  ).findByText("整理资料");
  expect(listQuery?.getObserversCount()).toBe(1);
  expect(screen.getByRole("heading", { name: "任务活动" })).toBe(activity);
  await waitFor(() => expect(lists.mock.calls.length).toBeGreaterThan(before), {
    timeout: 7000,
  });
  expect(lists.mock.lastCall?.[0]).toMatchObject({
    source: "automatic",
    query: "归档",
    states: "completed",
    cursor: "kept",
    limit: "20",
  });
  expect(screen.getByRole("button", { name: "第 2 页" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  expect(screen.getByRole("combobox", { name: "来源" })).toHaveTextContent(
    "自动任务",
  );
  expect(screen.getByRole("searchbox", { name: "搜索任务标题" })).toHaveValue(
    "归档",
  );
  expect(
    screen.queryByRole("region", { name: "待处理" }),
  ).not.toBeInTheDocument();
});

it.each([
  {
    kind: "waker",
    wakerId: "partner-a",
    channelId: undefined,
    id: "partner-a",
  },
  { kind: "team", wakerId: undefined, channelId: "team-a", id: "team-a" },
])(
  "待查看的公开发言直达 $kind 主会话的原消息",
  async ({ kind, wakerId, channelId, id }) => {
    const reading = vi.fn();
    server.use(
      http.get(`${origin}/api/v1/work-board/summary`, () =>
        boardResponse({
          attentionCount: 0,
          resultCount: 1,
          results: [
            {
              ...entry,
              ownerKind: "main_conversation",
              chatId: undefined,
              wakerId,
              channelId,
              title: "公开的交付结果",
            },
          ],
        }),
      ),
      http.post(`${origin}/api/v1/main-conversations/:kind/:id/reading`, () => {
        reading();
        return HttpResponse.json({});
      }),
    );
    mount();
    const link = await screen.findByRole("link", { name: /^公开的交付结果/ });
    expect(link).toHaveAttribute(
      "href",
      `/chat/main/${kind}/${id}?message=${entry.firstUnreadMessageID}`,
    );
    await userEvent.click(link);
    expect(reading).not.toHaveBeenCalled();
  },
);

it.each([
  { channelId: undefined, owner: "waker/answering-partner" },
  { channelId: "answering-team", owner: "team/answering-team" },
])(
  "需要处理的主会话提问直达 $owner 和对应的工作来源",
  async ({ channelId, owner }) => {
    server.use(
      http.get(`${origin}/api/v1/work-board/summary`, () =>
        boardResponse({
          attentionCount: 1,
          resultCount: 0,
          attention: [
            {
              id: "attention",
              ownerKind: "main_conversation",
              ownerId: "public-conversation",
              chatId: "hidden-work-chat",
              requestId: "pending:question",
              channelId,
              wakerId: "answering-partner",
              kind: "input",
              title: "请补充公开任务范围",
            },
          ],
        }),
      ),
    );
    mount();
    const link = await screen.findByRole("link", {
      name: /^请补充公开任务范围/,
    });
    expect(link).toHaveAttribute(
      "href",
      `/chat/main/${owner}?request=pending%3Aquestion&requestChat=hidden-work-chat`,
    );
  },
);

it("原生会话在待处理与待查看列表中使用 CLI 名称并保留请求和消息定位", async () => {
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 1,
        resultCount: 1,
        attention: [
          {
            id: "cli-request",
            ownerKind: "chat",
            chatId: "cli-chat",
            requestId: "cli-question",
            runtimeId: "cursor",
            source: "chat",
            kind: "input",
            title: "补充原生会话范围",
          },
        ],
        results: [
          {
            ...entry,
            title: "原生任务完成",
            wakerId: undefined,
            executorName: undefined,
            runtimeId: "codex",
            source: "chat",
          },
        ],
      }),
    ),
  );
  mount();
  const request = await screen.findByRole(
    "link",
    {
      name: /^补充原生会话范围/,
    },
    { timeout: 5000 },
  );
  expect(request).toHaveTextContent("Cursor");
  expect(request).toHaveAttribute(
    "href",
    "/chats/cli-chat?chatMode=cli&request=cli-question",
  );
  const result = await screen.findByRole("link", { name: /^原生任务完成/ });
  expect(result).toHaveTextContent("Codex");
  expect(result).toHaveAttribute(
    "href",
    `/chats/${entry.chatId}?chatMode=cli&message=${entry.firstUnreadMessageID}`,
  );
});

it("表格标题筛选不影响收件箱计数，展示结果链接不提前提交已读", async () => {
  const summaries = vi.fn();
  const lists = vi.fn();
  const viewed = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () => {
      summaries();
      return boardResponse({
        attentionCount: 7,
        resultCount: 9,
        attention: [],
        results: [entry],
      });
    }),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      lists(params.get("query"), params.get("mode"));
      return boardResponse({
        resources: [entry],
        attention: [],
        hasMore: false,
      });
    }),
    http.post(`${origin}/api/v1/chats/:id/reading`, () => {
      viewed();
      return boardResponse({ success: true });
    }),
  );
  mount();
  const user = userEvent.setup();
  const action = screen.getByRole("region", { name: "待处理" });
  await waitFor(() =>
    expect(within(action).getByRole("heading")).toHaveTextContent("7"),
  );
  const results = screen.getByRole("region", { name: "待查看" });
  const result = await within(results).findByRole("link", {
    name: /^整理资料/,
  });
  expect(within(results).getByRole("heading")).toHaveTextContent("9");
  expect(result).toHaveAttribute(
    "href",
    `/chats/${entry.chatId}?wakerId=${entry.wakerId}&message=${entry.firstUnreadMessageID}`,
  );
  expect(
    screen.getByRole("radio", { name: "看板", checked: true }),
  ).toBeVisible();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(lists).not.toHaveBeenCalled();
  await user.click(screen.getByRole("radio", { name: "表格" }));
  await screen.findByRole("table");
  expect(
    screen.queryByRole("region", { name: "待处理" }),
  ).not.toBeInTheDocument();
  await user.type(
    screen.getByRole("searchbox", { name: "搜索任务标题" }),
    "归档",
  );
  await waitFor(() => expect(lists).toHaveBeenLastCalledWith("归档", "all"));
  expect(summaries).toHaveBeenCalledTimes(1);
  expect(viewed).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
  publishWorkBoardChange();
  await waitFor(() => expect(summaries).toHaveBeenCalledTimes(2));
  expect(lists.mock.calls.every(([, mode]) => mode === "all")).toBe(true);
  await user.click(screen.getByRole("radio", { name: "看板" }));
  expect(
    within(screen.getByRole("region", { name: "待处理" })).getByRole("heading"),
  ).toHaveTextContent("7");
});

it("收件箱卡片复用执行者头像和精确链接，名称与待审核状态各显示一次", async () => {
  const requestId = "approval-request";
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 1,
        resultCount: 2,
        attention: [
          {
            id: "approval",
            kind: "approval",
            ownerKind: "chat",
            ownerId: entry.chatId,
            chatId: entry.chatId,
            wakerId: entry.wakerId,
            requestId,
            title: "资料伙伴",
            workTitle: "资料伙伴",
            actorName: "资料伙伴",
          },
        ],
        results: [
          { ...entry, title: "资料伙伴" },
          { ...entry, ownerId: "unnamed", title: "其他工作", executorName: "" },
        ],
      }),
    ),
    http.get(`${origin}/api/v1/wakers`, () =>
      boardResponse({
        resources: [
          { id: entry.wakerId, name: "资料伙伴", avatar: "/companion" },
        ],
        totalSize: 1,
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, () =>
      boardResponse({ resources: [], totalSize: 0 }),
    ),
  );
  mount();
  const list = await screen.findByRole("region", { name: "待处理" });
  await within(list).findByText("资料伙伴");
  const action = within(list);
  const card = action.getByRole("link", { name: /^资料伙伴/ });
  expect(card).toHaveAttribute(
    "href",
    `/chats/${entry.chatId}?wakerId=${entry.wakerId}&request=${requestId}`,
  );
  expect(within(card).getByText("资料伙伴")).toBeVisible();
  expect(within(card).getByLabelText("资料伙伴")).toBeInTheDocument();
  expect(within(card).getByText("待审核")).toBeVisible();
  expect(action.queryByRole("button")).toBeNull();

  const results = within(screen.getByRole("region", { name: "待查看" }));
  expect(results.getByRole("link", { name: /^资料伙伴/ })).toHaveAttribute(
    "href",
    `/chats/${entry.chatId}?wakerId=${entry.wakerId}&message=${entry.firstUnreadMessageID}`,
  );
  expect(results.getAllByText("资料伙伴")).toHaveLength(1);
  expect(results.getAllByLabelText("资料伙伴").length).toBeGreaterThan(0);
  expect(results.queryByText("执行者信息暂不可用")).toBeNull();
});

it("来源筛选只约束工作记录，上方全局待办与统计保持不变", async () => {
  const scopes = vi.fn();
  const lists = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, ({ request }) => {
      scopes(new URL(request.url).searchParams.get("source"));
      return boardResponse({
        workCount: 12,
        actionWorkCount: 1,
        attentionCount: 1,
        resultCount: 0,
        attention: [
          {
            id: "global-input",
            kind: "input",
            ownerKind: "chat",
            ownerId: "global-chat",
            title: "全局待补充信息",
            actorName: "私人助理",
          },
        ],
        results: [],
      });
    }),
    http.get(`${origin}/api/v1/work-board`, async ({ request }) => {
      const query = new URL(request.url).searchParams;
      lists(query.get("source"), query.get("cursor"));
      // 请求开始不代表响应已渲染，保留真实的异步间隔验证按钮就绪状态。
      await delay(50);
      return boardResponse({
        totalSize: 21,
        resources: [entry],
        attention: [],
        hasMore: !query.has("cursor"),
        nextCursor: "next",
      });
    }),
  );
  mount();
  const user = userEvent.setup();
  await screen.findByText("全局待补充信息");
  await user.click(screen.getByRole("radio", { name: "表格" }));
  fireEvent.keyDown(screen.getByRole("combobox", { name: "来源" }), {
    key: "ArrowDown",
  });
  await user.click(await screen.findByRole("option", { name: "自动任务" }));
  await waitFor(() =>
    expect(lists).toHaveBeenLastCalledWith("automatic", null),
  );
  expect(scopes).toHaveBeenCalledTimes(1);
  expect(scopes).toHaveBeenLastCalledWith(null);
  await user.click(screen.getByRole("radio", { name: "看板" }));
  expect(screen.getByText("全局待补充信息")).toBeInTheDocument();
  expect(
    within(screen.getByRole("region", { name: "待处理" })).getByRole("heading"),
  ).toHaveTextContent("1");
  await user.click(screen.getByRole("radio", { name: "表格" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "下一页" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() =>
    expect(lists).toHaveBeenLastCalledWith("automatic", "next"),
  );
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "上一页" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "上一页" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "第 1 页" })).toHaveAttribute(
      "aria-current",
      "page",
    ),
  );
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
  expect(screen.getByRole("combobox", { name: "来源" })).toHaveTextContent(
    "自动任务",
  );
});

it("需要操作使用统一任务状态下拉框，按待审核类型筛选并可切回普通状态", async () => {
  const queries = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        workCount: 3,
        attentionCount: 3,
        attention: [],
        results: [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      queries(Object.fromEntries(params));
      const kinds = (params.get("states") || "approval,input").split(",");
      const attention =
        params.get("mode") === "action"
          ? ["approval", "input"]
              .filter((kind) => kinds.includes(kind))
              .map((kind) => ({
                id: kind,
                kind,
                title: `待办-${kind}`,
                workTitle: "审批工作",
                ownerKind: "chat",
                ownerId: "chat",
                createdAt: 1,
              }))
          : [];
      return boardResponse({
        resources: [],
        attention,
        totalSize: attention.length,
        hasMore: false,
      });
    }),
  );
  mount("/work-board?mode=action&source=automatic");
  const user = userEvent.setup();
  expect(
    screen.getByRole("radio", { name: "表格", checked: true }),
  ).toBeVisible();
  const records = screen.getByRole("region", { name: "工作记录" });
  await within(records).findByText("待办-approval");
  expect(
    screen.queryByRole("button", { name: "需要操作 · 恢复默认" }),
  ).not.toBeInTheDocument();
  await user.click(
    within(records).getByRole("button", { name: "任务状态 (2)" }),
  );
  expect(screen.getByRole("checkbox", { name: "待审核" })).toBeChecked();
  await user.click(screen.getByRole("checkbox", { name: "待补充" }));
  expect(screen.queryByRole("checkbox", { name: "待验收" })).toBeNull();
  await waitFor(() =>
    expect(queries).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "action",
        states: "approval",
        source: "automatic",
      }),
    ),
  );
  await waitFor(() =>
    expect(within(records).queryByText("待办-input")).not.toBeInTheDocument(),
  );
  expect(within(records).getByText("待办-approval")).toBeVisible();
  await user.click(screen.getByRole("checkbox", { name: "已完成" }));
  await waitFor(() =>
    expect(queries).toHaveBeenCalledWith(
      expect.objectContaining({
        mode: "all",
        states: "completed",
        source: "automatic",
      }),
    ),
  );
  expect(screen.getByRole("checkbox", { name: "待审核" })).not.toBeChecked();
  expect(screen.getByRole("checkbox", { name: "已完成" })).toBeChecked();
});

it("旧交付链接打开表格，保留来源、日期和标题筛选并从第一页开始", async () => {
  const queries = vi.fn();
  const summaryQueries = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, ({ request }) => {
      summaryQueries(Object.fromEntries(new URL(request.url).searchParams));
      return boardResponse({
        workCount: 12,
        runningCount: 3,
        endedCount: 5,
        actionWorkCount: 2,
        attentionCount: 4,
        resultCount: 1,
        attention: [],
        results: [],
      });
    }),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      const filters = new URL(request.url).searchParams;
      queries(Object.fromEntries(filters));
      return boardResponse({
        resources: [entry],
        attention: [],
        hasMore: true,
        nextCursor: "anchor",
      });
    }),
  );
  mount(
    "/work-board?view=deliveries&page=2&cursor=old&source=automatic&query=归档&from=2026-10-01&to=2026-10-12",
  );
  const user = userEvent.setup();
  await within(
    await screen.findByRole("table", { name: "工作记录" }),
  ).findByText("整理资料");
  expect(summaryQueries).toHaveBeenLastCalledWith({});
  expect(
    screen.getByRole("radio", { name: "表格", checked: true }),
  ).toBeVisible();
  expect(screen.getByRole("heading", { name: "任务收件箱" })).toBeVisible();
  expect(screen.queryByRole("radio", { name: "最近交付" })).toBeNull();
  expect(queries.mock.lastCall?.[0]).toMatchObject({
    source: "automatic",
    query: "归档",
  });
  expect(queries.mock.lastCall?.[0].states).toBeUndefined();
  expect(queries.mock.lastCall?.[0].cursor).toBeUndefined();
  expect(queries.mock.lastCall?.[0]).toMatchObject({
    page: "1",
    from: String(new Date(2026, 9, 1).getTime()),
    to: String(new Date(2026, 9, 13).getTime() - 1),
  });
  expect(await screen.findByRole("table", { name: "工作记录" })).toBeVisible();
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() => expect(queries.mock.lastCall?.[0].cursor).toBe("anchor"));
  await user.click(screen.getByRole("button", { name: "任务状态" }));
  await user.click(screen.getByRole("checkbox", { name: "执行中" }));
  await user.click(screen.getByRole("checkbox", { name: "失败" }));
  await waitFor(() =>
    expect(queries.mock.lastCall?.[0].states).toBe("running,failed"),
  );
  expect(screen.getByRole("checkbox", { name: "执行中" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "失败" })).toBeChecked();
});

it("零数据概览展示0，关注区和筛选无匹配使用不同空状态，清除筛选可恢复", async () => {
  const lists = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        workCount: 0,
        runningCount: 0,
        endedCount: 0,
        actionWorkCount: 0,
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      lists(new URL(request.url).searchParams.get("query"));
      return boardResponse({
        resources: [],
        attention: [],
        hasMore: false,
      });
    }),
  );
  mount("/work-board?query=missing");
  const user = userEvent.setup();
  const searchEmpty = await screen.findByText("没有匹配的工作");
  expect(
    searchEmpty
      .closest('[role="status"]')
      ?.querySelector('[data-art="search"]'),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "看板" }));
  expect(await screen.findByText("没有待处理事项")).toBeInTheDocument();
  expect(
    within(screen.getByRole("region", { name: "待处理" })).getByRole("heading"),
  ).toHaveTextContent("0");
  expect(
    within(screen.getByRole("region", { name: "待查看" })).getByRole("heading"),
  ).toHaveTextContent("0");
  expect(screen.getByText("没有待查看结果")).toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "表格" }));
  await user.click(
    within(screen.getByRole("region", { name: "工作记录" })).getByRole(
      "button",
      { name: "清除筛选" },
    ),
  );
  await screen.findByText("还没有近期工作记录");
  expect(
    screen.getByRole("table").querySelector('[data-art="history"]'),
  ).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
  expect(
    screen.getByRole("columnheader", { name: "任务" }),
  ).toBeInTheDocument();
  await waitFor(() => expect(lists).toHaveBeenLastCalledWith(""));
});

it.each(["/work-board", "/work-board?mode=awaiting_view"])(
  "%s 同时展示待处理空态和待查看失败结果",
  async (route) => {
    server.use(
      http.get(`${origin}/api/v1/work-board/summary`, () =>
        boardResponse({
          attentionCount: 0,
          resultCount: 1,
          attention: [],
          results: [{ ...entry, lastStatus: "failed" }],
        }),
      ),
      http.get(`${origin}/api/v1/work-board`, () =>
        boardResponse({ resources: [], attention: [], hasMore: false }),
      ),
    );
    mount(route);
    await userEvent.setup().click(screen.getByRole("radio", { name: "看板" }));
    expect(await screen.findByText("没有待处理事项")).toBeInTheDocument();
    const region = screen.getByRole("region", { name: "待查看" });
    expect(within(region).getByText("失败")).toBeInTheDocument();
    expect(
      within(region).getByRole("link", { name: /^整理资料/ }),
    ).toHaveAttribute(
      "href",
      `/chats/${entry.chatId}?wakerId=${entry.wakerId}&message=${entry.firstUnreadMessageID}`,
    );
  },
);

it("分页使用当前筛选的真实总数，切换每页条数回到首屏并保留范围", async () => {
  const requests = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      requests(Object.fromEntries(new URL(request.url).searchParams));
      return boardResponse({
        resources: [entry],
        attention: [],
        totalSize: 37,
        hasMore: true,
        nextCursor: "next",
      });
    }),
  );
  mount("/work-board?source=automatic");
  const user = userEvent.setup();
  await screen.findByText("共 37 项");
  expect(requests.mock.lastCall?.[0].limit).toBe("10");
  await user.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() => expect(requests.mock.lastCall?.[0].cursor).toBe("next"));
  await user.click(screen.getByRole("button", { name: "每页条数" }));
  await user.click(screen.getByRole("menuitemradio", { name: "20 条/页" }));
  await waitFor(() =>
    expect(requests.mock.lastCall?.[0]).toMatchObject({
      limit: "20",
      source: "automatic",
    }),
  );
  expect(requests.mock.lastCall?.[0].cursor).toBeUndefined();
  expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "第 1 页" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

it("完整的待办表格为空才显示插画，未同步和刷新失败时保留状态提示", async () => {
  let status = "recovering";
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({ attentionCount: 0 }),
    ),
    http.get(`${origin}/api/v1/work-board`, () =>
      status === "error"
        ? HttpResponse.json({}, { status: 503 })
        : boardResponse({
            totalSize: 0,
            attention: [],
            complete: status === "ready",
            incompleteReason:
              status === "recovering" ? "recovering" : undefined,
          }),
    ),
  );
  const client = mount("/work-board?mode=action");
  const illustration = () =>
    screen.getByRole("table").querySelector('[data-art="inbox"]');
  await screen.findByText("正在恢复会话阅读记录，未读数会自动更新。");
  expect(illustration()).toBeNull();
  status = "ready";
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["work-board", "list"] });
  });
  await screen.findByText("没有待处理事项");
  expect(illustration()).toBeInTheDocument();
  status = "error";
  await act(async () => {
    await client.invalidateQueries({ queryKey: ["work-board", "list"] });
  });
  await screen.findByRole("alert");
  expect(illustration()).toBeNull();
  expect(screen.queryByText("没有待处理事项")).not.toBeInTheDocument();
});

it("总数字段缺失时显示读取失败，不能把已有记录误报为共0项", async () => {
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      HttpResponse.json({
        workCount: 1,
        runningCount: 0,
        endedCount: 1,
        actionWorkCount: 0,
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, () =>
      HttpResponse.json({
        resources: [entry],
        attention: [],
        hasMore: true,
        nextCursor: "next",
      }),
    ),
  );
  mount("/work-board?tab=all");
  await screen.findAllByText("读取失败");
  expect(screen.queryByText("共 0 项")).not.toBeInTheDocument();
});

it("完整页码可以直接跳到第3页，返回首屏或相邻页仍保留来源和条数", async () => {
  const requests = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      const query = new URL(request.url).searchParams;
      requests(Object.fromEntries(query));
      return boardResponse({
        resources: [
          {
            ...entry,
            title: `工作第${query.get("page") || (query.has("cursor") ? "2" : "1")}页`,
          },
        ],
        attention: [],
        totalSize: 23,
        hasMore: query.get("page") !== "3",
        nextCursor: "next",
      });
    }),
  );
  mount("/work-board?source=automatic");
  const user = userEvent.setup();
  await screen.findByText("共 23 项");
  expect(screen.getByRole("button", { name: "第 2 页" })).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "第 3 页" }));
  await waitFor(() =>
    expect(requests.mock.lastCall?.[0]).toMatchObject({
      page: "3",
      source: "automatic",
      limit: "10",
    }),
  );
  expect(requests.mock.lastCall?.[0].cursor).toBeUndefined();
  await screen.findByText("工作第3页");
  await user.click(screen.getByRole("button", { name: "第 1 页" }));
  await screen.findByText("工作第1页");
  expect(screen.getByRole("button", { name: "第 1 页" })).toHaveAttribute(
    "aria-current",
    "page",
  );
});

it("切换待查看模式后仍能清除保留的日期筛选", async () => {
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, () =>
      boardResponse({ resources: [], attention: [], hasMore: false }),
    ),
  );
  mount("/work-board?mode=awaiting_view&from=2026-10-01&to=2026-10-12");
  expect(
    screen.getByRole("radio", { name: "表格", checked: true }),
  ).toBeVisible();
  const records = screen.getByRole("region", { name: "工作记录" });
  await userEvent
    .setup()
    .click(within(records).getByRole("button", { name: "清除筛选" }));
  await waitFor(() =>
    expect(
      within(records).queryByRole("button", { name: "清除筛选" }),
    ).not.toBeInTheDocument(),
  );
});

it("执行者仅筛选工作记录，清除后恢复全部执行者", async () => {
  const requests = vi.fn();
  const summaries = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, ({ request }) => {
      summaries(Object.fromEntries(new URL(request.url).searchParams));
      return boardResponse({
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      });
    }),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      requests(new URL(request.url).searchParams.get("executorId"));
      return boardResponse({ resources: [], attention: [], hasMore: false });
    }),
    http.get(`${origin}/api/v1/work-board/executors`, () =>
      HttpResponse.json({
        resources: [{ id: "b".repeat(32), name: "资料伙伴", kind: "waker" }],
      }),
    ),
  );
  mount("/work-board?tab=all");
  const user = userEvent.setup();
  const records = screen.getByRole("region", { name: "工作记录" });
  expect(
    within(records).queryByRole("button", { name: "清除筛选" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "全部执行者" }));
  expect(
    within(screen.getByRole("dialog")).queryByRole("button", {
      name: "全部执行者",
    }),
  ).not.toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: "资料伙伴" }));
  await waitFor(() =>
    expect(requests).toHaveBeenLastCalledWith("b".repeat(32)),
  );
  expect(summaries).toHaveBeenCalledTimes(1);
  expect(summaries).toHaveBeenLastCalledWith({});
  const clear = within(records).getByRole("button", { name: "清除筛选" });
  await user.click(clear);
  expect(requests).toHaveBeenCalledWith(null);
  expect(
    screen.getByRole("button", { name: "全部执行者" }),
  ).toBeInTheDocument();
  expect(
    within(records).queryByRole("button", { name: "清除筛选" }),
  ).not.toBeInTheDocument();
});

it("数字跳页后由资源变化刷新当前页，保留筛选和页码", async () => {
  const requests = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      requests(Object.fromEntries(new URL(request.url).searchParams));
      return boardResponse({
        resources: [entry],
        attention: [],
        totalSize: 23,
        hasMore: false,
      });
    }),
  );
  mount("/work-board?page=3&source=automatic");
  await within(screen.getByRole("table")).findByText("整理资料");
  const initialRequests = requests.mock.calls.length;
  publishWorkBoardChange();
  await waitFor(
    () => expect(requests.mock.calls.length).toBeGreaterThan(initialRequests),
    { timeout: 7000 },
  );
  expect(requests.mock.lastCall?.[0]).toMatchObject({
    page: "3",
    source: "automatic",
  });
});

it.each([
  { page: 2, total: 10, target: "1" },
  { page: 3, total: 11, target: "2" },
])(
  "总数缩减到$total后将第$page页与旧游标一起纠正",
  async ({ page, total, target }) => {
    let reduced = false;
    const requests = vi.fn();
    server.use(
      http.get(`${origin}/api/v1/work-board/summary`, () =>
        boardResponse({
          attentionCount: 0,
          resultCount: 0,
          attention: [],
          results: [],
        }),
      ),
      http.get(`${origin}/api/v1/work-board`, ({ request }) => {
        const query = new URL(request.url).searchParams;
        requests(Object.fromEntries(query));
        const corrected =
          reduced && query.get("page") === target && !query.has("cursor");
        return boardResponse({
          awaitingView: reduced
            ? corrected
              ? [{ ...entry, title: "仍未查看的结果" }]
              : []
            : [entry],
          attention: [],
          totalSize: reduced ? total : (page - 1) * 10 + 1,
          hasMore: false,
        });
      }),
    );
    mount(
      `/work-board?mode=awaiting_view&page=${page}&cursor=old-anchor&source=automatic`,
    );
    const table = within(screen.getByRole("table"));
    await table.findByText("整理资料");
    reduced = true;
    publishWorkBoardChange();
    await table.findByText("仍未查看的结果", {}, { timeout: 7000 });
    expect(requests.mock.lastCall?.[0]).toMatchObject({
      page: target,
      mode: "awaiting_view",
      source: "automatic",
      limit: "10",
    });
    expect(requests.mock.lastCall?.[0].cursor).toBeUndefined();
    expect(
      screen.getByRole("button", { name: `第 ${target} 页` }),
    ).toHaveAttribute("aria-current", "page");
  },
);

it("另一窗口确认阅读后，成果事件同步看板统计和当前列表", async () => {
  let viewed = false;
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        workCount: viewed ? 2 : 1,
        attentionCount: 0,
        resultCount: viewed ? 0 : 1,
        attention: [],
        results: viewed ? [] : [entry],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, () =>
      boardResponse({
        resources: [{ ...entry, title: viewed ? "已阅读的工作" : "整理资料" }],
        totalSize: 1,
        hasMore: false,
      }),
    ),
  );
  mount();
  const user = userEvent.setup();
  const results = within(screen.getByRole("region", { name: "待查看" }));
  await waitFor(() =>
    expect(results.getByRole("heading")).toHaveTextContent("1"),
  );
  await user.click(screen.getByRole("radio", { name: "表格" }));
  await within(screen.getByRole("table")).findByText("整理资料");
  viewed = true;
  publishWorkBoardChange();
  expect(await screen.findByText("已阅读的工作")).toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "看板" }));
  expect(await screen.findByText("没有待查看结果")).toBeInTheDocument();
});

function pendingItem(id: string, title: string) {
  return {
    id,
    title,
    kind: "input",
    ownerKind: "chat",
    ownerId: id,
    chatId: id,
    wakerId: entry.wakerId,
    requestId: `input-${id}`,
  };
}

it("待处理列表等待在途深页，再用一次有界头部读取对账并沿新游标继续", async () => {
  const reads: string[] = [];
  let releasePage = () => {};
  const delayedPage = new Promise<void>((resolve) => {
    releasePage = resolve;
  });
  const pages = {
    head: { row: pendingItem("1", "原关注首屏"), nextCursor: "next" },
    next: { row: pendingItem("2", "第二页旧关注"), nextCursor: "third" },
    third: { row: pendingItem("3", "在途旧关注"), nextCursor: "old-tail" },
    "old-tail": { row: pendingItem("4", "无须重读的旧页"), nextCursor: "" },
    fresh: {
      row: pendingItem("1", "已更新的关注头部"),
      nextCursor: "fresh-tail",
    },
    "fresh-tail": { row: pendingItem("5", "从新游标加载"), nextCursor: "" },
  };
  let changed = false;
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({ attentionCount: 200, resultCount: 0, attention: [] }),
    ),
    http.get(`${origin}/api/v1/work-board`, async ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.get("mode") !== "action")
        return boardResponse({ resources: [] });
      const cursor = params.get("cursor");
      const page =
        pages[(cursor ?? (changed ? "fresh" : "head")) as keyof typeof pages];
      reads.push(`${cursor ?? "head"}:${params.get("limit")}`);
      if (cursor === "third") await delayedPage;
      return boardResponse({
        totalSize: 200,
        attention: [page.row],
        nextCursor: page.nextCursor,
      });
    }),
  );
  mount();
  try {
    const focus = await screen.findByRole("region", { name: "待处理" });
    await userEvent.click(
      await within(focus).findByRole("button", { name: "更多" }),
    );
    await within(focus).findByText("原关注首屏");
    fireEvent.scroll(focus);
    await within(focus).findByText("第二页旧关注");
    fireEvent.scroll(focus);
    await waitFor(() => expect(reads).toContain("third:50"));
    focus.scrollTop = 72;
    changed = true;
    publishWorkBoardChange();
    await act(() => delay(300));
    expect(reads.map((item) => item.split(":")[0])).toEqual([
      "head",
      "next",
      "third",
    ]);
    releasePage();
    await within(focus).findByText("已更新的关注头部");
    expect(reads.map((item) => item.split(":")[0])).toEqual([
      "head",
      "next",
      "third",
      "head",
    ]);
    expect(reads.at(-1)).toBe("head:100");
    expect(focus.scrollTop).toBe(72);
    fireEvent.scroll(focus);
    await within(focus).findByText("从新游标加载");
    expect(reads.at(-1)).toBe("fresh-tail:50");
    expect(within(focus).queryByText("在途旧关注")).toBeNull();
  } finally {
    releasePage();
  }
});

it("待处理列表重连拒绝旧 epoch，临时不完整保留旧窗口并自动补读", async () => {
  const modes: string[] = [];
  let reconnecting = false;
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 200,
        resultCount: 0,
        attention: [],
        epoch: reconnecting ? "next-epoch" : "epoch",
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.get("mode") !== "action")
        return boardResponse({
          resources: [],
          epoch: reconnecting ? "next-epoch" : "epoch",
        });
      const cursor = params.get("cursor");
      if (!reconnecting)
        return boardResponse({
          totalSize: 200,
          attention: [
            pendingItem(
              cursor ? "tail" : "head",
              cursor ? "保留的旧尾页" : "保留的旧头部",
            ),
          ],
          nextCursor: cursor ? undefined : "tail",
        });
      const index = modes.length;
      modes.push(cursor ?? "head");
      return boardResponse({
        totalSize: 200,
        epoch: index === 0 ? "epoch" : "next-epoch",
        complete: index !== 1,
        incompleteReason: index === 1 ? "recovering" : undefined,
        attention: [
          pendingItem(
            "head",
            index === 0
              ? "过期响应"
              : index === 1
                ? "临时不完整响应"
                : "新进程有效头部",
          ),
        ],
      });
    }),
  );
  mount();
  const focus = await screen.findByRole("region", { name: "待处理" });
  await userEvent.click(
    await within(focus).findByRole("button", { name: "更多" }),
  );
  await within(focus).findByText("保留的旧头部");
  fireEvent.scroll(focus);
  await within(focus).findByText("保留的旧尾页");
  reconnecting = true;
  readyEpoch.current = "next-epoch";
  publishWorkBoardChange("ready", readyEpoch.current);
  await waitFor(() => expect(modes).toEqual(["head", "head"]), {
    timeout: 2500,
  });
  expect(within(focus).getByText("保留的旧尾页")).toBeVisible();
  expect(within(focus).queryByText("过期响应")).toBeNull();
  expect(within(focus).queryByText("临时不完整响应")).toBeNull();
  await within(focus).findByText("新进程有效头部", {}, { timeout: 3500 });
  expect(modes).toEqual(["head", "head", "head"]);
});

it("待处理栏后台读取失败时保留旧页，握手后重新对账", async () => {
  const reads: Array<string | null> = [];
  let recovering = false;
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({ attentionCount: 150, resultCount: 0, attention: [] }),
    ),
    http.get(`${origin}/api/v1/work-board`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.get("mode") !== "action")
        return boardResponse({ resources: [] });
      const cursor = params.get("cursor");
      reads.push(cursor);
      if (recovering) return new HttpResponse(null, { status: 503 });
      return boardResponse({
        totalSize: 150,
        attention: [
          pendingItem(
            cursor ? "tail" : "head",
            cursor ? "原关注尾页" : "原关注头部",
          ),
        ],
        nextCursor: cursor ? undefined : "tail",
      });
    }),
  );
  mount();
  const focus = await screen.findByRole("region", { name: "待处理" });
  await userEvent.click(
    await within(focus).findByRole("button", { name: "更多" }),
  );
  await within(focus).findByText("原关注头部");
  fireEvent.scroll(focus);
  await within(focus).findByText("原关注尾页");
  recovering = true;
  publishWorkBoardChange();
  await within(focus).findByRole("alert");
  expect(within(focus).getByText("原关注尾页")).toBeVisible();
  await act(() => delay(100));
  expect(reads).toEqual([null, "tail", null]);
  recovering = false;
  publishWorkBoardChange("ready");
  await waitFor(() => expect(reads).toEqual([null, "tail", null, null]));
  await waitFor(() =>
    expect(within(focus).queryByText("原关注尾页")).toBeNull(),
  );
});

it("待处理列表深处浏览保留窗口和滚动，头部请求在途也等返回后再替换", async () => {
  let releaseHead = () => {};
  const delayedHead = new Promise<void>((resolve) => {
    releaseHead = resolve;
  });
  let attentionCount = 110;
  let headReads = 0;
  let changed = false;
  const row = (index: number, title = `关注项 ${index}`) =>
    pendingItem(String(index).padStart(32, "0"), title);
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({ attentionCount, resultCount: 0, attention: [] }),
    ),
    http.get(`${origin}/api/v1/work-board`, async ({ request }) => {
      const params = new URL(request.url).searchParams;
      if (params.get("mode") !== "action")
        return boardResponse({ resources: [] });
      const cursor = params.get("cursor");
      if (changed && !cursor) {
        if (++headReads === 1) await delayedHead;
        return boardResponse({
          totalSize: attentionCount,
          attention: [row(1, "新关注头部")],
        });
      }
      const start =
        cursor === "page4"
          ? 106
          : cursor === "page3"
            ? 101
            : cursor === "page2"
              ? 51
              : 1;
      return boardResponse({
        totalSize: attentionCount,
        attention: Array.from({ length: start >= 101 ? 5 : 50 }, (_, i) =>
          row(start + i),
        ),
        nextCursor:
          start === 1
            ? "page2"
            : start === 51
              ? "page3"
              : start === 101
                ? "page4"
                : undefined,
      });
    }),
  );
  mount();
  try {
    const focus = await screen.findByRole("region", { name: "待处理" });
    await userEvent.click(
      await within(focus).findByRole("button", { name: "更多" }),
    );
    await within(focus).findByText("关注项 50");
    fireEvent.scroll(focus);
    await within(focus).findByText("关注项 100");
    fireEvent.scroll(focus);
    const beyondHead = (await within(focus).findByText("关注项 101")).closest(
      "li",
    );
    if (!beyondHead) throw new Error("Missing deep work board entry");
    vi.spyOn(beyondHead, "getBoundingClientRect").mockImplementation(
      () => new DOMRect(0, focus.scrollTop > 0 ? -1 : 100, 100, 24),
    );
    changed = true;
    publishWorkBoardChange();
    await waitFor(() => expect(headReads).toBe(1));
    focus.scrollTop = 800;
    // 模拟滚动位置先变化，原生 scroll 通知在响应之后才送达。
    releaseHead();
    await waitFor(() => expect(focus).toHaveAttribute("aria-busy", "false"));
    expect(within(focus).getByText("关注项 101")).toBeVisible();
    expect(focus.scrollTop).toBe(800);
    fireEvent.scroll(focus);
    await within(focus).findByText("关注项 110");

    attentionCount = 111;
    publishWorkBoardChange();
    await waitFor(
      () => expect(within(focus).getByRole("heading")).toHaveTextContent("111"),
      { timeout: 7000 },
    );
    await act(() => delay(300));
    expect(headReads).toBe(1);
    expect(within(focus).getByText("关注项 101")).toBeVisible();

    focus.scrollTop = 0;
    fireEvent.scroll(focus);
    await within(focus).findByText("新关注头部");
    expect(headReads).toBe(2);
  } finally {
    releaseHead();
  }
});

it("收件箱可一键读完所有待查看结果并保留待处理请求", async () => {
  const target = {
    work: { kind: "main_conversation", id: "a".repeat(32) },
    throughMessageID: "latest-public-report",
    observedUnreadGeneration: 2,
  };
  let unread = true;
  const markViewed = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 1,
        resultCount: unread ? 1 : 0,
        attention: [{ id: "request", kind: "approval", title: "仍需审批" }],
        results: unread ? [entry] : [],
      }),
    ),
    http.get(`${origin}/api/v1/work-board/view-targets`, ({ request }) => {
      expect(new URL(request.url).search).toBe("");
      return HttpResponse.json({
        targets: [target],
        targetCount: 1,
        epoch: "epoch",
      });
    }),
    http.post(
      `${origin}/api/v1/work-board/mark-viewed`,
      async ({ request }) => {
        markViewed(await request.json());
        unread = false;
        return HttpResponse.json({
          applied: 1,
          skippedConflict: 0,
          skippedDeleted: 0,
        });
      },
    ),
  );
  mount("/work-board?tab=current&source=workflow");
  const results = within(screen.getByRole("region", { name: "待查看" }));
  await userEvent.click(
    await results.findByRole("button", { name: "全部已读" }),
  );
  await waitFor(() =>
    expect(markViewed).toHaveBeenCalledWith({ targets: [target] }),
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  publishWorkBoardChange();
  await waitFor(() =>
    expect(
      results.queryByRole("button", { name: "全部已读" }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByText("仍需审批")).toBeInTheDocument();
});

it("批量确认冻结当前筛选和阅读边界，部分失败后重试相同批次", async () => {
  const filters: string[] = [];
  const submitted: unknown[][] = [];
  const target = (index: number) => ({
    work: { kind: "chat", id: `chat-${index}` },
    chatId: `chat-${index}`,
    throughMessageID: `message-${index}`,
    observedUnreadGeneration: 2,
  });
  let available = Array.from({ length: 129 }, (_, index) => target(index));
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({
        attentionCount: 1,
        resultCount: 129,
        attention: [{ id: "request", kind: "approval", title: "仍需审批" }],
        results: [entry],
      }),
    ),
    http.get(`${origin}/api/v1/work-board`, () =>
      boardResponse({ totalSize: 1, resources: [entry] }),
    ),
    http.get(`${origin}/api/v1/work-board/view-targets`, ({ request }) => {
      filters.push(new URL(request.url).searchParams.get("source") ?? "");
      return HttpResponse.json({
        targets: available,
        targetCount: available.length,
        epoch: "epoch",
      });
    }),
    http.post(
      `${origin}/api/v1/work-board/mark-viewed`,
      async ({ request }) => {
        const data = (await request.json()) as { targets: unknown[] };
        submitted.push(data.targets);
        if (submitted.length === 2)
          return new HttpResponse(null, { status: 503 });
        return HttpResponse.json({
          applied: submitted.length === 1 ? 127 : 0,
          skippedConflict: 1,
          skippedDeleted: 0,
        });
      },
    ),
  );
  mount("/work-board?source=automatic");
  const user = userEvent.setup();
  await user.click(
    await screen.findByRole("button", { name: "全部标为已查看" }),
  );
  const dialog = await screen.findByRole("dialog");
  expect(dialog).toHaveTextContent("129");
  available = [target(200)];
  expect(submitted).toHaveLength(0);
  await user.click(
    within(dialog).getByRole("button", { name: "全部标为已查看" }),
  );
  await within(dialog).findByRole("alert");
  expect(dialog).toHaveTextContent("剩余 1 项");
  await user.click(within(dialog).getByRole("button", { name: "重试" }));
  await waitFor(() => expect(dialog).toHaveTextContent("剩余 0 项"));
  expect(submitted.map((batch) => batch.length)).toEqual([128, 1, 1]);
  expect(submitted[2]).toEqual([target(128)]);
  expect(filters).toEqual(["automatic"]);
  expect(dialog).toHaveTextContent("状态变化 2 项");
  await user.click(within(dialog).getByText("关闭"));
  await user.click(screen.getByRole("radio", { name: "看板" }));
  expect(screen.getByText("仍需审批")).toBeInTheDocument();
});

it("看板输入区发送伙伴首条消息失败后保留草稿，以同一请求重试并打开接纳的对话", async () => {
  const bodies: unknown[] = [];
  const wakerId = "f".repeat(32);
  const chatId = "e".repeat(32);
  const read = vi.fn();
  const partnerSearches: string[] = [];
  let releaseFirstResponse = () => {};
  const firstResponse = new Promise<void>((resolve) => {
    releaseFirstResponse = resolve;
  });
  let model = "sonnet";
  const partner = () => ({
    id: wakerId,
    name: "设计伙伴",
    defaultModel: {
      runtimeId: "claude",
      accountId: "configured",
      model,
      reasoning: "low",
    },
  });
  server.use(
    http.get(`${origin}/api/v1/wakers`, ({ request }) => {
      const search = new URL(request.url).searchParams.get("query") ?? "";
      partnerSearches.push(search);
      return boardResponse({
        resources: search
          ? [partner()]
          : [{ id: entry.wakerId, name: "默认伙伴", isDefault: true }],
        totalSize: search ? 1 : 101,
      });
    }),
    http.get(`${origin}/api/v1/wakers/:wakerId`, ({ params }) =>
      HttpResponse.json(
        params.wakerId === wakerId
          ? partner()
          : { id: entry.wakerId, name: "默认伙伴", isDefault: true },
      ),
    ),
    http.get(`${origin}/api/v1/runtimes`, () =>
      HttpResponse.json({
        resources: [
          { id: "codex", enabled: true, isDefault: true },
          {
            id: "claude",
            enabled: true,
            defaultPermissionLevel: "auto",
            models: [
              {
                id: "sonnet",
                permissionLevels: ["default", "auto", "full-access"],
              },
              {
                id: "opus",
                permissionLevels: ["default", "auto", "full-access"],
              },
            ],
          },
        ],
      }),
    ),
    http.get(`${origin}/api/v1/work-board/summary`, () =>
      boardResponse({ attentionCount: 0, resultCount: 0 }),
    ),
    http.get(`${origin}/api/v1/work-board`, () =>
      boardResponse({ resources: [] }),
    ),
    http.get(`${origin}/api/v1/ai-accounts`, () => {
      read();
      return HttpResponse.json({ resources: [] });
    }),
    http.get(`${origin}/api/v1/runtimes/:runtimeId/models`, () => {
      read();
      return HttpResponse.json({ models: [] });
    }),
    http.post(`${origin}/api/v1/chats`, async ({ request }) => {
      bodies.push(await request.json());
      if (bodies.length === 1) {
        await firstResponse;
        return new HttpResponse(null, { status: 503 });
      }
      if (bodies.length === 2) return new HttpResponse(null, { status: 400 });
      return HttpResponse.json({
        chat: { id: chatId, wakerId, latestSequence: 1 },
      });
    }),
  );
  function CurrentRoute() {
    const { pathname, search } = useLocation();
    return <output aria-label="当前路由">{pathname + search}</output>;
  }
  // 当前看板默认展示统计概览，单独挂载输入区验证首发与重试。
  const queryClient = mount(
    "/work-board",
    <CurrentRoute />,
    <WorkBoardIntro active />,
  );
  const user = userEvent.setup();
  const form = within(
    screen.getByRole("region", { name: /^和\s*伙伴\s*一起创造$/ }),
  );
  const input = form.getByRole("textbox");
  expect(input).toHaveAttribute("contenteditable", "true");
  expect(form.getByRole("button", { name: "添加附件" })).toBeInTheDocument();
  expect(form.getByRole("button", { name: "发送消息" })).toBeDisabled();
  const picker = form.getByRole("button", { name: "选择伙伴" });
  const cliPicker = form.getByTestId("composer-model-control");
  expect(cliPicker.parentElement).toContainElement(picker);
  expect(picker.compareDocumentPosition(cliPicker)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await waitFor(() => expect(picker).toBeEnabled());
  expect(partnerSearches).toEqual([""]);
  fireEvent.keyDown(picker, { key: "ArrowDown" });
  await user.type(
    await screen.findByRole("searchbox", { name: "搜索伙伴" }),
    "设计伙伴",
  );
  await user.click(await screen.findByRole("button", { name: "设计伙伴" }));
  expect(form.getByTestId("composer-permission-control")).toHaveTextContent(
    "完全访问",
  );
  // 该账号的模型不在本机账号快照里，仍允许显式收紧权限。
  const permission = form.getByTestId("composer-permission-control");
  await user.click(permission);
  await user.click(await screen.findByRole("option", { name: /^默认权限/ }));
  expect(permission).toHaveTextContent("默认权限");
  await user.click(permission);
  await user.click(await screen.findByRole("option", { name: /^完全访问/ }));
  await user.type(input, "整理设计稿");
  const send = await form.findByRole("button", { name: "发送消息" });
  await waitFor(() => expect(send).toBeEnabled());
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(bodies).toHaveLength(0);
  await user.click(await form.findByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(bodies).toHaveLength(1));
  expect(form.getByRole("button", { name: "发送消息" })).toBeDisabled();
  expect(form.queryByRole("button", { name: "停止执行" })).toBeNull();
  expect(picker).toBeDisabled();
  releaseFirstResponse();
  await form.findByRole("button", { name: "重试原发送" });
  await waitFor(() => expect(input).toHaveTextContent("整理设计稿"));
  expect(picker).toBeDisabled();
  expect(cliPicker).toBeDisabled();
  const lockedPermission = form.queryByTestId("composer-permission-control");
  if (lockedPermission) expect(lockedPermission).toBeDisabled();
  expect(form.getByRole("button", { name: "发送消息" })).toBeDisabled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(bodies).toHaveLength(1);
  model = "opus";
  await act(() =>
    queryClient.invalidateQueries({
      queryKey: getWakerOptions({ path: { wakerId } }).queryKey,
    }),
  );
  await user.click(await form.findByRole("button", { name: "重试原发送" }));
  await waitFor(() => expect(bodies).toHaveLength(2));
  await waitFor(() =>
    expect(form.getByRole("button", { name: "重试原发送" })).toBeEnabled(),
  );
  await user.click(form.getByRole("button", { name: "重试原发送" }));
  await waitFor(() =>
    expect(screen.getByLabelText("当前路由")).toHaveTextContent(
      `/chats/${chatId}?wakerId=${wakerId}`,
    ),
  );
  expect(bodies).toHaveLength(3);
  expect(bodies[0]).toMatchObject({
    clientRequestId: expect.any(String),
    wakerId,
    runtimeId: "claude",
    accountId: "configured",
    model: "sonnet",
    reasoning: "low",
    permissionLevel: "full-access",
    text: "整理设计稿",
  });
  expect(bodies[1]).toEqual(bodies[0]);
  expect(bodies[2]).toEqual(bodies[0]);
  expect(read).not.toHaveBeenCalled();
});

it("快速返回的首次摘要不闪现骨架，慢请求才展示占位且不提前显示空状态", async () => {
  let finish!: () => void;
  const pending = new Promise<void>((resolve) => {
    finish = resolve;
  });
  server.use(
    http.get(`${origin}/api/v1/work-board/summary`, async () => {
      await pending;
      return boardResponse({
        attentionCount: 0,
        resultCount: 0,
        attention: [],
        results: [],
      });
    }),
  );
  mount();
  const panels = [
    screen.getByRole("region", { name: "待处理" }),
    screen.getByRole("region", { name: "执行中" }),
    screen.getByRole("region", { name: "待查看" }),
  ];
  for (const panel of panels) {
    expect(panel).toHaveAttribute("aria-busy", "true");
    expect(
      within(panel).getByRole("status").firstElementChild,
    ).not.toBeVisible();
  }
  expect(screen.queryByText("没有待处理事项")).toBeNull();
  await waitFor(() => {
    for (const panel of panels)
      expect(within(panel).getByRole("status").firstElementChild).toBeVisible();
  });
  await act(async () => finish());
  await screen.findByText("没有待处理事项");
  expect(screen.getByText("没有待查看结果")).toBeVisible();
  for (const panel of panels)
    expect(panel).toHaveAttribute("aria-busy", "false");
});
