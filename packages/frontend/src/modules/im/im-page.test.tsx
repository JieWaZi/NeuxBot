import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  MemoryRouter,
  Route,
  Routes,
  useLocation,
  useSearchParams,
} from "react-router-dom";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import type * as SDK from "@/shared/api/generated/sdk.gen";
import "@/shared/i18n";
import { IntegrationBreadcrumbs } from "@/modules/settings";
import { imQueryKeys, useIMConnections } from "./queries";
import { IMPage } from "./im-page";
import { IMConnectionDetailPage } from "./im-connection-detail-page";

const api = vi.hoisted(() => ({
  connections: vi.fn<(options?: unknown) => Promise<{ data: object }>>(),
  remove: vi.fn<(options: unknown) => Promise<{ data: object }>>(async () => ({
    data: {},
  })),
  update: vi.fn<(options: unknown) => Promise<{ data: object }>>(async () => ({
    data: {},
  })),
  bindingUpdate: vi.fn<(options: unknown) => Promise<{ data: object }>>(
    async () => ({ data: {} }),
  ),
  conversations: vi.fn<(options: unknown) => Promise<{ data: object }>>(
    async () => ({ data: { resources: [] } }),
  ),
  selectConversation: vi.fn<(options: unknown) => Promise<{ data: object }>>(
    async () => ({ data: {} }),
  ),
  bindings: vi.fn<(options: unknown) => Promise<{ data: object }>>(
    async () => ({ data: { resources: [], totalSize: 0 } }),
  ),
  project: vi.fn<(options: unknown) => Promise<{ data: object }>>(async () => ({
    data: { id: "project", name: "资讯整理" },
  })),
}));
vi.mock("@/shared/api/generated/sdk.gen", async (original) => ({
  ...(await original<typeof SDK>()),
  listImConnections: api.connections,
  listImBindings: api.bindings,
  getProject: api.project,
  listImConversations: api.conversations,
  selectImConversation: api.selectConversation,
  updateImConnection: api.update,
  updateImBinding: api.bindingUpdate,
  deleteImConnection: api.remove,
  getImConnectionDependencies: async () => ({
    data: { workflows: [], pendingDeliveries: 0, digest: "empty" },
  }),
  createImConnection: async () => ({ data: { id: "new", revision: 1 } }),
  startImLogin: async () => ({
    data: { id: "login", status: "wait", qrContent: "https://example.invalid" },
  }),
  getImLogin: async () => ({
    data: { id: "login", status: "wait", qrContent: "https://example.invalid" },
  }),
  cancelImLogin: async () => ({ data: {} }),
  listWakers: async () => ({
    data: { resources: [{ id: "waker", name: "日常助理" }], totalSize: 1 },
  }),
  listChannels: async () => ({
    data: {
      resources: [
        { channel: { id: "team", name: "研发团队", leadWakerId: "waker" } },
      ],
      totalSize: 1,
    },
  }),
}));
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
});
afterAll(() => {
  Reflect.deleteProperty(Element.prototype, "hasPointerCapture");
});
const clients: QueryClient[] = [];
beforeEach(() => {
  api.connections.mockReset().mockResolvedValue({
    data: {
      resources: [
        {
          id: "connection",
          appId: "bot-account",
          name: "我的微信",
          platform: "weixin",
          enabled: true,
          keepAwake: true,
          state: "connected",
          revision: 3,
          conversationCount: 2,
        },
      ],
    },
  });
  api.remove.mockReset().mockResolvedValue({ data: {} });
  api.update.mockClear();
  api.bindingUpdate.mockReset().mockResolvedValue({ data: {} });
  api.remove.mockClear();
  api.bindings
    .mockReset()
    .mockResolvedValue({ data: { resources: [], totalSize: 0 } });
  api.conversations.mockReset().mockResolvedValue({ data: { resources: [] } });
  api.selectConversation.mockReset().mockResolvedValue({ data: {} });
  api.project
    .mockReset()
    .mockResolvedValue({ data: { id: "project", name: "资讯整理" } });
});
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((client) => client.clear());
});
function show(path = "/im") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(client);
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <LocationProbe />
        <BreadcrumbHarness />
        <Routes>
          <Route path="/im" element={<IMPage />} />
          <Route path="/settings/integrations" element={<IMPage />} />
          <Route
            path="/im/:connectionId"
            element={<IMConnectionDetailPage />}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
function BreadcrumbHarness() {
  const [params] = useSearchParams();
  const query = useIMConnections();
  return (
    <IntegrationBreadcrumbs
      connection={query.data?.resources?.find(
        (item) => item.id === params.get("connection"),
      )}
    />
  );
}
function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="current-path">
      {location.pathname}
      {location.search}
    </output>
  );
}
function disclosure(platform: string) {
  return screen.getByRole("button", {
    name: new RegExp("^" + platform + "(?!连接)"),
  });
}
async function openPlatform(platform = "微信") {
  const toggle = disclosure(platform);
  if (toggle.getAttribute("aria-expanded") === "false")
    await userEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
}
it.each([
  ["weixin", "微信"],
  ["feishu", "飞书"],
  ["wecom", "企业微信"],
])("%s 平台深链在总览预展开，收起时保留筛选条件", async (platform, name) => {
  const user = userEvent.setup();
  show(`/settings/integrations?tab=im&platform=${platform}&keep=value`);
  expect(disclosure(name)).toHaveAttribute("aria-expanded", "true");
  expect(
    screen.queryByRole("button", { name: `${name}连接` }),
  ).not.toBeInTheDocument();
  await user.click(disclosure(name));
  expect(disclosure(name)).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "/settings/integrations?tab=im&keep=value",
  );
  for (const label of ["微信", "飞书", "企业微信"])
    expect(disclosure(label)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "返回消息接入" }),
  ).not.toBeInTheDocument();
});

it("平台单项展开，支持从总览直接管理连接并返回所属平台", async () => {
  show();
  expect(disclosure("飞书")).toHaveAttribute("aria-expanded", "true");
  expect(await screen.findByText("1 个连接")).toBeVisible();
  const weixin = screen.getByRole("button", {
    name: /^微信/,
    expanded: false,
  });
  await userEvent.click(weixin);
  expect(weixin).toHaveAttribute("aria-expanded", "true");
  expect(
    screen.getByRole("button", { name: /^飞书/, expanded: false }),
  ).toBeVisible();
  await userEvent.click(
    screen.getByRole("button", { name: "管理连接 · 我的微信" }),
  );
  expect(
    await screen.findByRole("heading", { name: "我的微信" }),
  ).toBeVisible();
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "platform=weixin",
  );
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "connection=connection",
  );
  await userEvent.click(screen.getByRole("button", { name: "返回消息接入" }));
  expect(disclosure("微信")).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("heading", { name: "消息平台" })).toBeVisible();
});

it("平台总览直接添加机器人，保持现有扫码流程", async () => {
  show();
  expect(disclosure("飞书")).toHaveAttribute("aria-expanded", "true");
  await userEvent.click(screen.getByRole("button", { name: "添加飞书机器人" }));
  expect(await screen.findByTitle("扫码连接")).toBeInTheDocument();
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(screen.getByTestId("current-path")).toHaveTextContent("/im");
});

it("没有连接仍展示全部平台，空平台可展开和添加", async () => {
  api.connections.mockResolvedValue({ data: { resources: [] } });
  show();
  await openPlatform("企业微信");
  await waitFor(() =>
    expect(disclosure("企业微信")).toHaveTextContent("暂无连接"),
  );
  const empty = screen
    .getByText("扫码创建或授权企业微信智能机器人")
    .closest('[data-slot="settings-empty"]');
  expect(empty).toHaveAttribute("data-kind", "connection");
  expect(
    screen.getAllByRole("button", { name: "添加企业微信机器人" }),
  ).toHaveLength(1);
  expect(api.bindings).not.toHaveBeenCalled();
  await userEvent.click(
    screen.getByRole("button", { name: "添加企业微信机器人" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "连接企业微信" }),
  ).toBeInTheDocument();
  expect(await screen.findByTitle("扫码连接")).toBeInTheDocument();
});

it("读取连接期间平台和添加操作立即可用，进入后展示加载骨架", async () => {
  api.connections.mockImplementation(() => new Promise(() => {}));
  show();
  expect(disclosure("飞书")).toBeEnabled();
  await openPlatform();
  expect(screen.getByRole("button", { name: "添加微信机器人" })).toBeEnabled();
  expect(screen.getByRole("status", { name: "正在读取…" })).toHaveAttribute(
    "aria-busy",
    "true",
  );
  expect(screen.queryByText("暂无连接")).not.toBeInTheDocument();
});

it("连接读取结束后保留添加按钮和键盘焦点", async () => {
  let resolve: (result: { data: object }) => void = () => undefined;
  api.connections.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  show();
  const add = screen.getByRole("button", { name: "添加飞书机器人" });
  add.focus();
  expect(add).toHaveFocus();
  await act(async () => resolve({ data: { resources: [] } }));
  await waitFor(() => expect(disclosure("飞书")).toHaveTextContent("暂无连接"));
  expect(screen.getByRole("button", { name: "添加飞书机器人" })).toBe(add);
  expect(add).toHaveFocus();
});

it("连接读取失败保留平台，重试后才展示真实空状态", async () => {
  api.connections.mockRejectedValue(new Error("连接读取失败"));
  show();
  await screen.findByRole("alert");
  await openPlatform();
  expect(screen.getByRole("button", { name: "添加微信机器人" })).toBeEnabled();
  expect(screen.queryByText("暂无连接")).not.toBeInTheDocument();
  api.connections.mockResolvedValue({ data: { resources: [] } });
  await userEvent.click(screen.getByRole("button", { name: "重试读取" }));
  await waitFor(() => expect(disclosure("微信")).toHaveTextContent("暂无连接"));
  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
});

it("同平台连接按行展示，进入其他平台不会混入这些连接", async () => {
  api.connections.mockResolvedValue({
    data: {
      resources: [
        {
          id: "first",
          name: "研发机器人",
          appId: "cli_first",
          platform: "feishu",
          revision: 2,
        },
        {
          id: "second",
          name: "客服机器人",
          appId: "cli_second",
          platform: "feishu",
          revision: 4,
        },
      ],
    },
  });
  show();
  await openPlatform();
  expect(
    (await screen.findByText("研发机器人")).closest("[inert]"),
  ).not.toBeNull();
  await openPlatform("飞书");
  expect(
    await screen.findByRole("button", { name: "管理连接 · 研发机器人" }),
  ).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "管理连接 · 客服机器人" }),
  ).toBeEnabled();
  expect(screen.getByText("cli_first")).toBeInTheDocument();
  expect(screen.getByText("cli_second")).toBeInTheDocument();
});

it("待接入聊天在原卡片配置后才能授权，取消不批准聊天", async () => {
  api.bindings.mockResolvedValue({
    data: {
      resources: [
        {
          id: "pending",
          connectionId: "connection",
          name: "待接入私聊",
          kind: "direct",
          state: "pending",
        },
      ],
      totalSize: 1,
    },
  });
  show();
  await openPlatform();
  expect(await screen.findByText("待授权")).toBeInTheDocument();
  await userEvent.click(
    screen.getByRole("button", { name: "管理连接 · 我的微信" }),
  );
  const edit = await screen.findByRole("button", { name: "编辑待接入私聊" });
  await userEvent.click(edit);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  const card = within(screen.getByRole("article", { name: "待接入私聊" }));
  expect(card.getByRole("button", { name: "授权" })).toBeDisabled();
  await userEvent.click(card.getByRole("radio", { name: "团队" }));
  await userEvent.click(card.getByRole("combobox", { name: "执行目标" }));
  await userEvent.click(
    await screen.findByRole("option", { name: "研发团队" }),
  );
  expect(card.getByRole("button", { name: "授权" })).toBeEnabled();
  expect(api.bindingUpdate).not.toHaveBeenCalled();
  await userEvent.click(card.getByRole("button", { name: "取消" }));
  expect(api.bindingUpdate).not.toHaveBeenCalled();
  await waitFor(() => expect(edit).toHaveFocus());
});

it("原卡片授权与撤销会刷新平台列表的授权状态", async () => {
  let state = "pending";
  api.bindings.mockImplementation(async () => ({
    data: {
      resources: [
        {
          id: "binding",
          connectionId: "connection",
          name: "工作聊天",
          channelId: "team",
          state,
        },
      ],
      totalSize: 1,
    },
  }));
  api.bindingUpdate
    .mockImplementationOnce(async () => {
      state = "approved";
      return { data: {} };
    })
    .mockImplementationOnce(async () => {
      state = "rejected";
      return { data: {} };
    });
  show("/settings/integrations?tab=im&platform=weixin");
  const user = userEvent.setup();
  expect(await screen.findByText("待授权")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "管理连接 · 我的微信" }));
  await user.click(await screen.findByRole("button", { name: "授权" }));
  expect(await screen.findByText("已授权")).toBeVisible();
  await user.click(screen.getByRole("link", { name: "消息接入" }));
  await waitFor(() =>
    expect(screen.queryByText("待授权")).not.toBeInTheDocument(),
  );

  await user.click(screen.getByRole("button", { name: "管理连接 · 我的微信" }));
  await user.click(await screen.findByRole("button", { name: "撤销授权" }));
  await user.click(screen.getByRole("button", { name: "确认撤销" }));
  expect(await screen.findByText("已撤销")).toBeVisible();
  await user.click(screen.getByRole("link", { name: "消息接入" }));
  expect(await screen.findByText("待授权")).toBeVisible();
});

it("行上新对话入口打开单层确认，取消不改变聊天指针", async () => {
  api.bindings.mockResolvedValue({
    data: {
      resources: [
        {
          id: "binding",
          connectionId: "connection",
          name: "工作聊天",
          state: "approved",
          wakerId: "waker",
        },
      ],
      totalSize: 1,
    },
  });
  show("/im/connection");
  const create = await screen.findByRole("button", { name: "新建对话" });
  await waitFor(() => expect(create).toBeEnabled());
  expect(api.bindings).toHaveBeenCalledTimes(1);
  await userEvent.click(create);
  const dialog = await screen.findByRole("dialog", { name: "新建对话" });
  expect(screen.getAllByRole("dialog")).toHaveLength(1);
  expect(api.bindings).toHaveBeenCalledTimes(1);
  expect(api.selectConversation).not.toHaveBeenCalled();
  await userEvent.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(api.selectConversation).not.toHaveBeenCalled();
  await waitFor(() => expect(create).toHaveFocus());
});

it("平台总览先读连接，进入平台后才读取授权状态", async () => {
  const client = show();
  await waitFor(() =>
    expect(client.getQueryData(imQueryKeys.connections)).toBeDefined(),
  );
  expect(api.bindings).not.toHaveBeenCalled();
  await openPlatform();
  await waitFor(() => expect(api.bindings).toHaveBeenCalledOnce());
});

it("详情保留历史团队路由及当前对话指针，同时隐藏全部变更操作", async () => {
  const externalChatId = "external-chat-id";
  const binding = {
    id: "binding",
    connectionId: "connection",
    name: externalChatId,
    externalChatId,
    kind: "direct",
    state: "approved",
    activeLinkId: "old",
    channelId: "current-team",
  };
  api.bindings.mockResolvedValue({
    data: {
      resources: [binding],
      totalSize: 1,
    },
  });
  api.conversations.mockResolvedValue({
    data: {
      resources: [
        {
          id: "old",
          chatId: "chat",
          title: "实际对话",
          turnCount: 3,
          createdAt: 1791450000000,
        },
        {
          id: "another",
          chatId: "another-chat",
          threadId: "historical-thread",
          channelId: "historical-team",
          title: "历史对话",
          turnCount: 1,
        },
      ],
    },
  });
  const client = show("/im/connection");
  expect(await screen.findByText("实际对话")).toBeInTheDocument();
  const current = screen.getByText("实际对话").closest("li");
  if (!current) throw new Error("对话应显示在记录行中");
  expect(within(current).getByRole("status")).toHaveTextContent("当前对话");
  expect(within(current).getByText(/3 轮/)).toBeInTheDocument();
  expect(current).not.toHaveTextContent(externalChatId);
  expect(
    within(current).getByRole("link", { name: "查看执行过程" }),
  ).toHaveAttribute("href", "/chats/chat");
  const historical = screen.getByText("历史对话").closest("li");
  if (!historical) throw new Error("历史对话应显示在记录行中");
  expect(
    within(historical).getByRole("link", { name: "查看执行过程" }),
  ).toHaveAttribute("href", "/teams/historical-team/threads/historical-thread");
  api.bindings.mockResolvedValue({
    data: {
      resources: [{ ...binding, activeLinkId: "another" }],
      totalSize: 1,
    },
  });
  await act(async () => {
    await client.invalidateQueries({
      queryKey: imQueryKeys.bindings("connection"),
    });
  });
  expect(await within(historical).findByRole("status")).toHaveTextContent(
    "当前对话",
  );
  expect(within(current).queryByRole("status")).not.toBeInTheDocument();
  expect(api.conversations).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(api.bindingUpdate).not.toHaveBeenCalled();
  expect(api.selectConversation).not.toHaveBeenCalled();
});

it("只读详情请求失败保留分区并提供重试，不伪装成空记录", async () => {
  api.conversations.mockRejectedValue(new Error("会话读取失败"));
  api.bindings.mockResolvedValue({
    data: {
      resources: [
        {
          id: "binding",
          connectionId: "connection",
          name: "当前聊天",
          state: "approved",
        },
      ],
      totalSize: 1,
    },
  });
  show("/im/connection");
  await screen.findByRole("alert");
  expect(screen.queryByText("尚无实际对话")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "对话记录" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "重试读取" })).toBeEnabled();
  expect(api.selectConversation).not.toHaveBeenCalled();
});

vi.mock("@/shared/api/global-events", () => ({
  registerCoreConnectionRecovery: () => () => {},
  subscribeGlobalEvents: () => () => {},
}));

it("企业微信平台入口直接打开扫码弹窗，详情使用 Bot ID 标识", async () => {
  api.connections.mockResolvedValue({
    data: {
      resources: [
        {
          id: "connection",
          name: "研发企微",
          platform: "wecom",
          appId: "aibot_example",
          enabled: true,
          revision: 1,
        },
      ],
    },
  });
  const user = userEvent.setup();
  show();
  await openPlatform("企业微信");
  await user.click(
    await screen.findByRole("button", { name: "管理连接 · 研发企微" }),
  );
  expect(await screen.findByText("Bot ID")).toBeInTheDocument();
  expect(screen.getByText("aibot_example")).toBeInTheDocument();
  expect(screen.queryByText("应用 ID")).not.toBeInTheDocument();
  await user.click(screen.getByRole("link", { name: "消息接入" }));
  expect(
    screen.getByText("扫码创建或授权企业微信智能机器人"),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "添加企业微信机器人" }));
  expect(
    await screen.findByRole("dialog", { name: "连接企业微信" }),
  ).toBeInTheDocument();
  expect(await screen.findByTitle("扫码连接")).toBeInTheDocument();
});

it("旧连接深链用真实平台归一 URL，保留聊天授权定位", async () => {
  show("/im?connection=connection&binding=chat-one&keep=value");
  expect(
    await screen.findByRole("heading", { name: "我的微信" }),
  ).toBeVisible();
  await waitFor(() =>
    expect(screen.getByTestId("current-path")).toHaveTextContent(
      "platform=weixin",
    ),
  );
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "binding=chat-one",
  );
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "connection=connection",
  );
  expect(screen.getByTestId("current-path")).toHaveTextContent("keep=value");
});

it("旧连接深链首次读取保留顶栏父级路径和详情骨架，不闪平台总览", async () => {
  api.connections.mockImplementation(() => new Promise(() => {}));
  show("/im?connection=connection&binding=one");
  expect(screen.getByText("连接详情", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "消息接入" })).toHaveAttribute(
    "href",
  );
  expect(screen.getByRole("status", { name: "正在读取…" })).toHaveAttribute(
    "aria-busy",
    "true",
  );
  expect(
    screen.queryByRole("heading", { name: "消息平台" }),
  ).not.toBeInTheDocument();
  await userEvent.click(screen.getByRole("link", { name: "消息接入" }));
  expect(screen.getByRole("heading", { name: "消息平台" })).toBeVisible();
});
it("旧连接深链读取失败保留顶栏父级路径，错误可重试", async () => {
  api.connections.mockRejectedValue(new Error("连接读取失败"));
  show("/im?connection=connection");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByText("连接详情", { exact: true })).toBeVisible();
  expect(screen.getByRole("link", { name: "消息接入" })).toHaveAttribute(
    "href",
  );
  expect(
    screen.queryByRole("heading", { name: "消息平台" }),
  ).not.toBeInTheDocument();
  api.connections.mockResolvedValue({
    data: {
      resources: [{ id: "connection", platform: "feishu", name: "飞书机器人" }],
    },
  });
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(
    await screen.findByRole("heading", { name: "飞书机器人" }),
  ).toBeVisible();
});

it("管理连接直接进入连接详情，查看与页内编辑不创建 Dialog", async () => {
  const user = userEvent.setup();
  show();
  await openPlatform();
  const row = await screen.findByRole("button", {
    name: "管理连接 · 我的微信",
  });
  expect(
    screen.queryByRole("button", { name: "编辑我的微信连接" }),
  ).not.toBeInTheDocument();
  await user.click(row);
  expect(
    await screen.findByRole("heading", { name: "我的微信" }),
  ).toBeVisible();
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "connection=connection",
  );
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "编辑" }));
  expect(screen.getByRole("textbox", { name: "名称" })).toHaveValue("我的微信");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.clear(screen.getByRole("textbox", { name: "名称" }));
  await user.type(screen.getByRole("textbox", { name: "名称" }), "工作微信");
  api.update.mockImplementation(async () => {
    const connection = {
      id: "connection",
      appId: "bot-account",
      name: "工作微信",
      platform: "weixin",
      enabled: true,
      keepAwake: true,
      state: "connected",
      revision: 4,
    };
    api.connections.mockResolvedValue({ data: { resources: [connection] } });
    return { data: connection };
  });
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(
    await screen.findByRole("heading", { name: "工作微信" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("textbox", { name: "名称" }),
  ).not.toBeInTheDocument();
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "connection=connection",
  );
  await user.click(screen.getByRole("link", { name: "消息接入" }));
  expect(disclosure("微信")).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByTestId("current-path")).not.toHaveTextContent(
    "connection=",
  );
});
it("旧连接授权深链直接进入连接详情，只读进入不自动登录且取消编辑仍保留详情", async () => {
  const user = userEvent.setup();
  show("/im?connection=connection&binding=chat-one&platform=weixin");
  expect(
    await screen.findByRole("heading", { name: "我的微信" }),
  ).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "编辑" }));
  await user.clear(screen.getByRole("textbox", { name: "名称" }));
  await user.type(screen.getByRole("textbox", { name: "名称" }), "未保存名称");
  await user.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole("heading", { name: "我的微信" })).toBeVisible();
  expect(
    screen.queryByRole("textbox", { name: "名称" }),
  ).not.toBeInTheDocument();
  expect(api.update).not.toHaveBeenCalled();
  expect(screen.getByTestId("current-path")).toHaveTextContent(
    "binding=chat-one",
  );
});
