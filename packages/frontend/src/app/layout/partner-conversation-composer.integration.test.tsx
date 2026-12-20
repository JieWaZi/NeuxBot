import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { WorkspaceAttentionOpen } from "@neuxbot/platform-contracts/services";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, RouterProvider } from "react-router-dom";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import {
  mainConversationOptions,
  sourceHistoryOptions,
  sourceScopeOptions,
} from "@/modules/chat/api/main-conversation";
import { PublicConversationMessage } from "@/modules/chat/components/main-conversation-message";
import { workspaceFileDragType } from "@/modules/chat/model/workspace-file-drag";
import { ApiError } from "@/shared/api/errors";
import {
  getWakerQueryKey,
  listWakersQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import type * as SDK from "@/shared/api/generated/sdk.gen";
import type {
  GetMainConversationData,
  GetMainConversationResponse,
} from "@/shared/api/generated/types.gen";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import type * as Platform from "@/shared/platform";
import { configurePlatform, platform } from "@/shared/platform/provider";
import { ThemeProvider } from "@/shared/theme/theme-provider";
import { TooltipProvider } from "@/shared/ui/tooltip";
import {
  ChatComposerProviders,
  seedChatComposerResources,
} from "@/test/chat-composer-fixture";
import { mockChatPresentation } from "@/test/chat-presentation-fixture";
import { AppShell } from "./app-shell";

type MainConversationRequest = Pick<GetMainConversationData, "path" | "query">;

const server = vi.hoisted(() => ({
  main: vi.fn<
    (
      request: MainConversationRequest,
    ) => Promise<{ data: GetMainConversationResponse }>
  >(),
  source: vi.fn(),
  ticketActivity: vi.fn(),
  mainReading: vi.fn(),
  markMainRead: vi.fn(),
  files: vi.fn(),
  resolveFile: vi.fn(),
  send: vi.fn(),
  changeHistory: vi.fn(),
  executors: vi.fn(),
  projects: vi.fn(),
  project: vi.fn(),
  createProject: vi.fn(),
  setProjectSelection: vi.fn(),
  pickDirectory: vi.fn(),
  plugins: vi.fn(),
  skills: vi.fn(),
  connectors: vi.fn(),
}));

vi.mock("@/shared/api/generated/sdk.gen", async (original) => ({
  ...(await original<typeof SDK>()),
  listWorkTickets: async () => ({ data: [] }),
  listWorkTicketActivity: server.ticketActivity,
  getMainConversation: server.main,
  getMainConversationSource: server.source,
  getMainConversationReading: server.mainReading,
  markMainConversationRead: server.markMainRead,
  sendMainConversationMessage: server.send,
  changePartnerConversationHistory: server.changeHistory,
  getExecutorAttention: server.executors,
  listMemories: async () => ({ data: { resources: [], totalSize: 0 } }),
  listProjects: server.projects,
  getProject: server.project,
  createProject: server.createProject,
  setPartnerProjectSelection: server.setProjectSelection,
  listAutomaticTasks: async () => ({ data: { resources: [], totalSize: 0 } }),
  listWakerPlugins: server.plugins,
  listWakerSkills: server.skills,
  listWakerConnectors: server.connectors,
}));
vi.mock("@/shared/platform", async (original) => ({
  ...(await original<typeof Platform>()),
  listChatWorkspaceFiles: server.files,
  selectDirectory: server.pickDirectory,
  resolveWorkspaceResourceReference: server.resolveFile,
}));

const subject = { subjectType: "waker", subjectId: "waker-1" } as const;
const mainKey = mainConversationOptions(subject).queryKey;

beforeEach(() => {
  server.main
    .mockReset()
    .mockResolvedValue({ data: { messages: [], activeWork: [] } });
  server.send.mockReset();
  server.changeHistory
    .mockReset()
    .mockResolvedValue({ data: { success: true } });
  server.source.mockReset();
  server.ticketActivity.mockReset().mockResolvedValue({ data: [] });
  server.mainReading.mockReset();
  server.markMainRead.mockReset().mockResolvedValue({ data: {} });
  server.files
    .mockReset()
    .mockResolvedValue({ generated: [], removedPaths: [] });
  server.resolveFile.mockReset().mockResolvedValue({ status: "missing" });
  server.executors.mockReset().mockResolvedValue({ data: { resources: [] } });
  server.projects.mockReset().mockResolvedValue({
    data: { resources: [], totalSize: 0 },
  });
  server.project.mockReset();
  server.createProject.mockReset();
  server.setProjectSelection.mockReset();
  server.pickDirectory.mockReset();
  server.plugins
    .mockReset()
    .mockResolvedValue({ data: { resources: [], totalSize: 0 } });
  server.skills.mockReset().mockResolvedValue({ data: [] });
  server.connectors.mockReset().mockResolvedValue({ data: [] });
  vi.stubGlobal("matchMedia", (media: string) => ({
    media,
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

it("伙伴右栏下钻与概览页签保留原主会话的输入", async () => {
  const user = userEvent.setup();
  const { router } = renderPartner(undefined, false, (client) => {
    const path = { wakerId: subject.subjectId };
    const data = { id: path.wakerId, name: "伙伴一" };
    client.setQueryData(getWakerQueryKey({ path }), data);
    client.setQueryData(
      getWakerQueryKey(withLocalErrorSurface({ path })),
      data,
    );
  });
  await user.type(await activeEditor(), "保留这条草稿");
  await user.click(await screen.findByRole("button", { name: "展开伙伴设置" }));
  const workbench = await screen.findByRole("region", { name: "工作台" });
  await user.click(
    await within(workbench).findByRole("button", { name: "记忆" }),
  );
  expect(
    await within(workbench).findByRole("heading", { name: "记忆" }),
  ).toBeVisible();
  expect(router.state.location.pathname).toBe("/chat/main/waker/waker-1");
  expect(router.state.location.search).toContain("partnerSettings=memory");
  await user.click(within(workbench).getByRole("button", { name: "后退" }));
  await waitFor(() =>
    expect(
      within(workbench).getByRole("button", { name: "记忆" }),
    ).toHaveFocus(),
  );
  await user.click(
    within(workbench).getByRole("link", { name: "打开伙伴概览" }),
  );
  expect(await screen.findByRole("tab", { name: "概览" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await user.click(screen.getByRole("tab", { name: "伙伴一" }));
  expect(await activeEditor()).toHaveValue("保留这条草稿");
  await act(async () => {
    await router.navigate("/wakers/waker-1/memory?search=keyword");
  });
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/chat/main/waker/waker-1"),
  );
  expect(router.state.location.search).toContain("search=keyword");
  expect(await screen.findByRole("heading", { name: "记忆" })).toBeVisible();
});

it("全局项目可以在右栏添加和新建，保留原聊天草稿", async () => {
  const key = "bot.partner-navigation";
  const preference = localStorage.getItem(key);
  onTestFinished(() => {
    if (preference === null) localStorage.removeItem(key);
    else localStorage.setItem(key, preference);
  });
  const user = userEvent.setup();
  const directory = {
    id: "source",
    name: "docs",
    path: "/sample/docs",
    isDefault: true,
    available: true,
    loadInstructions: true,
  };
  const projects = [
    {
      id: "global-1",
      name: "全局文档",
      available: true,
      shared: true,
      sources: [directory],
    },
  ];
  server.projects.mockImplementation(async ({ query } = {}) => {
    const returned = projects.filter(
      ({ id, name }) =>
        (!query?.projectIds || query.projectIds.split(",").includes(id)) &&
        (!query?.search || name.includes(query.search)),
    );
    return { data: { resources: returned, totalSize: returned.length } };
  });
  server.createProject.mockImplementation(async ({ body }) => {
    projects.push({
      id: "personal-1",
      available: true,
      sources: [directory],
      ...body,
    });
    return { data: { projectId: "personal-1" } };
  });
  server.pickDirectory.mockResolvedValue(directory.path);
  const { router } = renderPartner();
  await user.type(await activeEditor(), "保留项目草稿");
  await user.click(screen.getByRole("radio", { name: "会话" }));
  const tasks = within(screen.getByRole("region", { name: "会话" }));
  await user.click(tasks.getByRole("button", { name: "添加项目" }));
  const pane = within(await screen.findByRole("region", { name: "工作台" }));
  expect(await pane.findByRole("heading", { name: "全局项目" })).toBeVisible();
  await user.click(pane.getByRole("button", { name: "添加全局文档" }));
  const added = await tasks.findByRole("button", { name: "全局文档" });
  expect(added).toHaveAttribute("aria-expanded", "true");
  expect(await activeEditor()).toHaveValue("保留项目草稿");
  await user.click(tasks.getByRole("button", { name: "添加项目" }));
  await user.click(await pane.findByRole("button", { name: "新建项目" }));
  expect(await pane.findByRole("heading", { name: "新建项目" })).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  await user.type(pane.getByRole("textbox", { name: /项目名称/ }), "新建归类");
  await user.click(pane.getByRole("button", { name: "选择第一个项目目录" }));
  await user.click(pane.getByRole("button", { name: "创建并添加" }));
  expect(await tasks.findByRole("button", { name: "新建归类" })).toBeVisible();
  expect(server.createProject).toHaveBeenCalledWith(
    expect.objectContaining({
      body: {
        name: "新建归类",
        brief: "",
        shared: false,
        directories: [
          { path: directory.path, isDefault: true, loadInstructions: true },
        ],
      },
    }),
  );
  expect(router.state.location.pathname).toBe("/chat/main/waker/waker-1");
  expect(await activeEditor()).toHaveValue("保留项目草稿");
});

it.each(["空白", "已有会话", "有输入排队"])(
  "高级设置的新对话处理%s状态",
  async (state) => {
    const existing = state === "已有会话";
    const defaultSource = existing ? { id: "previous-source" } : undefined;
    const original: GetMainConversationResponse = {
      id: "main-partner",
      messages: existing
        ? [
            {
              id: "old",
              role: "user",
              content: "分隔线之前的消息",
              sequence: 4,
              createdAt: 1000,
            },
          ]
        : [],
      activeWork: [],
      pendingInputs: state === "有输入排队" ? [{ id: "pending-input" }] : [],
      historyVersion: existing ? 4 : 0,
      historyDefaultSourceId: defaultSource?.id,
      defaultSource,
    };
    server.main.mockResolvedValue({ data: original });
    const { router } = renderPartner(undefined, false, (client) => {
      const path = { wakerId: subject.subjectId };
      client.setQueryData(getWakerQueryKey(withLocalErrorSurface({ path })), {
        id: path.wakerId,
        name: "伙伴一",
      });
      client.setQueryData(mainKey, {
        pages: [original],
        pageParams: [undefined],
      });
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "展开伙伴设置" }),
    );
    fireEvent.click(await screen.findByRole("button", { name: "高级" }));
    const start = await screen.findByRole("button", { name: "开始" });
    if (state === "有输入排队") {
      expect(start).toBeDisabled();
      expect(
        screen.getByText("等当前工作和队列结算后，可重新开始或清理历史。"),
      ).toBeVisible();
      expect(server.changeHistory).not.toHaveBeenCalled();
      return;
    }
    expect(start).toBeEnabled();
    const location = router.state.location;
    fireEvent.click(start);
    const dialog = await screen.findByRole("dialog", {
      name: "与 伙伴一 开始新对话？",
    });
    const cancel = within(dialog).getByRole("button", { name: "取消" });
    expect(cancel).toHaveFocus();
    fireEvent.click(cancel);
    expect(server.changeHistory).not.toHaveBeenCalled();
    await waitFor(() => expect(start).toHaveFocus());
    fireEvent.click(start);
    const confirm = await screen.findByRole("button", { name: "开始新对话" });
    if (existing) {
      server.changeHistory.mockRejectedValueOnce(new Error("离线"));
      fireEvent.click(confirm);
      expect(
        await within(screen.getByRole("dialog")).findByRole("alert"),
      ).toBeVisible();
      expect(router.state.location).toEqual(location);
      server.main.mockResolvedValue({
        data: {
          ...original,
          messages: [
            ...(original.messages ?? []),
            { id: "reset", role: "contextReset", sequence: 5, createdAt: 2000 },
          ],
          historyVersion: 5,
          historyDefaultSourceId: "next-source",
          defaultSource: undefined,
        },
      });
    }
    fireEvent.click(confirm);
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
    expect(server.changeHistory).toHaveBeenCalledWith(
      expect.objectContaining({
        path: subject,
        body: {
          action: "restart",
          historyVersion: original.historyVersion,
          defaultSourceId: defaultSource?.id,
        },
      }),
    );
    expect(router.state.location).toEqual(location);
    expect(await activeEditor()).toBeVisible();
    if (existing) {
      const previous = screen.getByText("分隔线之前的消息");
      const marker = await screen.findByText("已开始新对话");
      expect(previous).toBeVisible();
      expect(
        previous.compareDocumentPosition(marker) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(marker.querySelector("time")).toHaveAttribute(
        "datetime",
        new Date(2000).toISOString(),
      );
    } else {
      expect(screen.queryByText("已开始新对话")).not.toBeInTheDocument();
    }
  },
);

it("伙伴资料、项目选用和新建表单在右栏内操作", async () => {
  const { router } = renderPartner(undefined, false, (client) => {
    const path = { wakerId: subject.subjectId };
    const data = {
      id: path.wakerId,
      name: "伙伴一",
      roleName: "研究员",
      bio: "研究项目",
    };
    client.setQueryData(getWakerQueryKey({ path }), data);
    client.setQueryData(
      getWakerQueryKey(withLocalErrorSurface({ path })),
      data,
    );
  });
  fireEvent.click(await screen.findByRole("button", { name: "展开伙伴设置" }));
  const pane = within(await screen.findByRole("region", { name: "工作台" }));
  expect(
    await pane.findByRole("textbox", { name: "名称" }, { timeout: 12_000 }),
  ).toHaveValue("伙伴一");
  expect(pane.getByRole("textbox", { name: "角色名称" })).toHaveValue("研究员");
  expect(pane.getByRole("textbox", { name: "简介" })).toHaveValue("研究项目");

  const back = () =>
    fireEvent.click(pane.getByRole("button", { name: "后退" }));
  const expectHeaderAction = async (title: string, action: string) => {
    const heading = await pane.findByRole("heading", { name: title });
    const header = heading.closest("header");
    if (!header) throw new Error(`缺少 ${title} 页头`);
    expect(within(header).getByRole("button", { name: action })).toBeVisible();
    expect(pane.getAllByRole("button", { name: action })).toHaveLength(1);
  };
  const expectForm = async (title: string, save: string) => {
    expect(await pane.findByRole("heading", { name: title })).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      (
        await pane.findByRole("button", { name: save }, { timeout: 12_000 })
      ).closest("footer"),
    ).not.toBeNull();
    expect(router.state.location.pathname).toBe("/chat/main/waker/waker-1");
  };
  const openForm = async (action: string, title: string, save: string) => {
    fireEvent.click(pane.getByRole("button", { name: action }));
    await expectForm(title, save);
  };
  const cancelForm = () =>
    fireEvent.click(pane.getByRole("button", { name: "取消" }));
  fireEvent.click(pane.getByRole("button", { name: "记忆" }));
  await expectHeaderAction("记忆", "新建记忆");
  const date = pane.getByRole("button", { name: "选择记忆时间" });
  expect(date).toHaveTextContent(/^$/);
  expect(date.nextElementSibling).toBe(
    pane.getByRole("button", { name: "新建记忆" }),
  );
  expect(
    pane.queryByRole("link", { name: "记忆设置" }),
  ).not.toBeInTheDocument();
  await openForm("新建记忆", "新建记忆", "保存");
  cancelForm();
  await expectHeaderAction("记忆", "新建记忆");
  back();

  let selected = false;
  let personalName = "";
  server.projects.mockImplementation(async ({ query }) => {
    const catalog = [
      {
        id: "shared-project",
        name: "demo",
        shared: true,
        available: true,
        selected,
      },
    ];
    if (personalName) {
      catalog.push({
        id: "personal-project",
        name: personalName,
        shared: false,
        available: true,
        selected: true,
      });
    }
    const resources = catalog.filter(
      (project) =>
        (!query?.selectedOnly || project.selected) &&
        (!query?.search || project.name.includes(query.search)),
    );
    return { data: { resources, totalSize: resources.length } };
  });
  server.setProjectSelection.mockImplementation(async ({ body }) => {
    selected = body.selected;
    return { data: { success: true } };
  });
  fireEvent.click(pane.getByRole("button", { name: "项目" }));
  await expectHeaderAction("项目", "新建项目");
  await expectHeaderAction("项目", "选用已有项目");
  expect(await pane.findByText("这个伙伴还没有选用项目。")).toBeVisible();
  const user = userEvent.setup();
  await user.type(pane.getByRole("searchbox", { name: "搜索项目" }), "demo");
  await user.click(pane.getByRole("button", { name: "选用已有项目" }));
  expect(await pane.findByRole("heading", { name: "选用项目" })).toBeVisible();
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(await pane.findByRole("heading", { name: "全局项目" })).toBeVisible();
  fireEvent.click(pane.getByRole("button", { name: "选用demo" }));
  expect(
    await pane.findByRole("button", { name: "已选用demo" }),
  ).toBeDisabled();
  expect(server.setProjectSelection).toHaveBeenLastCalledWith(
    expect.objectContaining({
      path: { wakerId: "waker-1", projectId: "shared-project" },
      body: { selected: true },
    }),
  );
  back();
  expect(pane.getByRole("searchbox", { name: "搜索项目" })).toHaveValue("demo");
  fireEvent.click(await pane.findByRole("button", { name: "取消选用demo" }));
  await waitFor(() =>
    expect(
      pane.queryByRole("button", { name: "取消选用demo" }),
    ).not.toBeInTheDocument(),
  );
  expect(server.setProjectSelection).toHaveBeenLastCalledWith(
    expect.objectContaining({ body: { selected: false } }),
  );
  server.pickDirectory.mockResolvedValue("/sample/personal");
  server.createProject.mockImplementation(async ({ body }) => {
    personalName = body.name;
    return { data: { projectId: "personal-project" } };
  });
  server.project.mockImplementation(async ({ path }) => ({
    data: { id: path.projectId, name: personalName, available: true },
  }));
  await openForm("新建项目", "新建项目", "创建并选用");
  expect(pane.getByRole("switch", { name: "列入全局项目" })).not.toBeChecked();
  fireEvent.change(pane.getByRole("textbox", { name: /项目名称/ }), {
    target: { value: "我的新项目" },
  });
  fireEvent.click(pane.getByRole("button", { name: "选择第一个项目目录" }));
  expect(await pane.findByText("/sample/personal")).toBeVisible();
  fireEvent.click(pane.getByRole("button", { name: "创建并选用" }));
  await waitFor(() =>
    expect(server.createProject).toHaveBeenCalledWith(
      expect.objectContaining({
        query: { selectionWakerId: "waker-1" },
        body: expect.objectContaining({ name: "我的新项目", shared: false }),
      }),
    ),
  );
  expect(
    await pane.findByRole("heading", { name: "我的新项目" }),
  ).toBeVisible();
  back();
  const projectSearch = pane.getByRole("searchbox", { name: "搜索项目" });
  expect(projectSearch).toHaveValue("demo");
  await user.clear(projectSearch);
  await user.type(projectSearch, "我的新项目");
  expect(projectSearch).toHaveValue("我的新项目");
  await waitFor(() =>
    expect(
      new URLSearchParams(router.state.location.search).get("search"),
    ).toBe("我的新项目"),
  );
  expect(
    await pane.findByRole(
      "button",
      { name: "取消选用我的新项目" },
      { timeout: 6000 },
    ),
  ).toBeVisible();
  back();

  fireEvent.click(pane.getByRole("button", { name: "资源" }));
  await expectHeaderAction("资源", "添加资源");
  const addResource = async (name: string) => {
    const user = userEvent.setup();
    await user.click(pane.getByRole("button", { name: "添加资源" }));
    await user.click(await screen.findByRole("menuitem", { name }));
  };
  await addResource("添加技能");
  await expectForm("添加技能", "扫描并继续");
  fireEvent.click(pane.getByRole("radio", { name: "ZIP" }));
  expect(router.state.location.search).not.toContain("source=zip");
  cancelForm();
  await expectHeaderAction("资源", "添加资源");
  await addResource("添加连接器");
  await expectForm("添加连接器", "保存");
  cancelForm();
  await expectHeaderAction("资源", "添加资源");
  back();

  fireEvent.click(pane.getByRole("button", { name: "自动任务" }));
  await expectHeaderAction("自动任务", "新建自动任务");
  await user.click(pane.getByRole("button", { name: "新建自动任务" }));
  await act(async () => vi.dynamicImportSettled());
  await expectForm("新建自动任务", "保存");
  cancelForm();
  await expectHeaderAction("自动任务", "新建自动任务");
}, 45_000);

it.each([false, true])(
  "伙伴资源一页分组，连接器实际安装状态 %s",
  async (installed) => {
    server.plugins.mockResolvedValue({
      data: {
        resources: [{ plugin: { id: "editor-plugin", name: "编辑插件" } }],
        totalSize: 1,
      },
    });
    server.skills.mockResolvedValue({
      data: [
        {
          skill: {
            id: "writing-skill",
            name: "写作技能",
            source: "zip",
            categories: ["写作", "编辑"],
          },
          enabled: false,
        },
      ],
    });
    server.connectors.mockResolvedValue({
      data: [
        {
          connector: { id: "internal", name: "内置工具", scope: "built_in" },
          enabled: true,
        },
        ...(installed
          ? [{ connector: { id: "calendar", name: "日历 MCP" }, enabled: true }]
          : []),
      ],
    });
    const { router } = renderPartner(undefined, false, (client) => {
      const path = { wakerId: subject.subjectId };
      client.setQueryData(getWakerQueryKey(withLocalErrorSurface({ path })), {
        id: path.wakerId,
        name: "资源伙伴",
      });
    });
    fireEvent.click(
      await screen.findByRole("button", { name: "展开伙伴设置" }),
    );
    const pane = within(await screen.findByRole("region", { name: "工作台" }));
    fireEvent.click(await pane.findByRole("button", { name: "资源" }));

    expect(await pane.findByRole("link", { name: /编辑插件/ })).toBeVisible();
    expect(await pane.findByRole("link", { name: /写作技能/ })).toBeVisible();
    expect(
      pane.queryByText("这个伙伴还没有安装资源。"),
    ).not.toBeInTheDocument();
    expect(pane.getAllByRole("link", { name: /写作技能/ })).toHaveLength(1);
    expect(pane.getByRole("heading", { name: "插件", level: 3 })).toBeVisible();
    expect(pane.getByRole("heading", { name: "技能", level: 3 })).toBeVisible();
    expect(
      pane.getByRole("heading", { name: "编辑插件", level: 4 }),
    ).toBeVisible();
    expect(
      pane.getByRole("heading", { name: "写作技能", level: 4 }),
    ).toBeVisible();
    expect(
      pane.queryByRole("heading", { name: "写作" }),
    ).not.toBeInTheDocument();
    expect(
      pane.queryByRole("button", { name: "插件" }),
    ).not.toBeInTheDocument();
    expect(
      pane.queryByRole("link", { name: /内置工具/ }),
    ).not.toBeInTheDocument();
    if (installed) {
      expect(await pane.findByRole("link", { name: /日历 MCP/ })).toBeVisible();
      expect(
        pane.getByRole("heading", { name: "连接器", level: 3 }),
      ).toBeVisible();
      expect(
        pane.getByRole("heading", { name: "日历 MCP", level: 4 }),
      ).toBeVisible();
    } else {
      expect(
        pane.queryByRole("heading", { name: "连接器" }),
      ).not.toBeInTheDocument();
    }
    expect(router.state.location.search).toBe("?partnerSettings=resources");
  },
);

it("伙伴连接器管理地址保留内置连接器的启停入口", async () => {
  server.connectors.mockResolvedValue({
    data: [
      {
        connector: { id: "internal", name: "内置工具", scope: "built_in" },
        enabled: true,
      },
    ],
  });
  const { router } = renderPartner();
  await act(async () => {
    await router.navigate("/wakers/waker-1/connectors");
  });
  expect(
    await screen.findByRole("link", { name: /查看连接器 内置工具/ }),
  ).toBeVisible();
  expect(screen.getByRole("switch", { name: /停用.*内置工具/ })).toBeChecked();
  expect(router.state.location.pathname).toBe("/wakers/waker-1/connectors");
});

it("伙伴资源读取失败时保留重试，确认全空后显示资源盒，聚焦加号时提示可添加的资源", async () => {
  let finishRead!: (value: { data: [] }) => void;
  const retryRead = new Promise<{ data: [] }>((resolve) => {
    finishRead = resolve;
  });
  server.connectors
    .mockRejectedValueOnce(new Error("unavailable"))
    .mockReturnValueOnce(retryRead);
  renderPartner(undefined, false, (client) => {
    const path = { wakerId: subject.subjectId };
    client.setQueryData(getWakerQueryKey(withLocalErrorSurface({ path })), {
      id: path.wakerId,
      name: "资源伙伴",
    });
  });
  fireEvent.click(await screen.findByRole("button", { name: "展开伙伴设置" }));
  const pane = within(await screen.findByRole("region", { name: "工作台" }));
  fireEvent.click(await pane.findByRole("button", { name: "资源" }));

  const retry = await pane.findByRole("button", { name: "重试" });
  expect(pane.queryByText("这个伙伴还没有安装资源。")).not.toBeInTheDocument();
  fireEvent.click(retry);
  expect(pane.queryByText("这个伙伴还没有安装资源。")).not.toBeInTheDocument();
  await act(async () => finishRead({ data: [] }));

  const empty = await pane.findByText("这个伙伴还没有安装资源。");
  expect(empty).toBeVisible();
  const panel = empty.closest('[data-illustrated="compact"]');
  expect(
    panel?.querySelector('[data-art="installed-resources"]'),
  ).toBeInTheDocument();
  expect(panel?.querySelector(".empty-description")).toBeNull();
  const add = pane.getByRole("button", { name: "添加资源" });
  expect(add).toBeEnabled();
  act(() => add.focus());
  expect(await screen.findByRole("tooltip")).toHaveTextContent(
    "添加技能或连接器",
  );
  expect(pane.queryByRole("heading", { level: 3 })).not.toBeInTheDocument();
});

function conversationMenuItem(row: HTMLElement) {
  fireEvent.keyDown(within(row).getByRole("button", { name: "更多操作" }), {
    key: "Enter",
  });
  return screen.getByRole("menuitem", { name: "打开会话" });
}

it("主会话的伙伴设置与工作记录的摘要切换后保留各自草稿", async () => {
  const user = userEvent.setup();
  const { client } = renderPartner();
  const workChatId = "authorized-work";
  const otherWorkChatId = "other-authorized-work";
  const attachmentPath = "attachments/message/doc.md";
  const source = {
    id: workChatId,
    wakerId: "waker-1",
    workspaceDirectory: "/authorized/work",
  };
  await act(async () => {
    client.setQueryData(mainKey, {
      pages: [
        {
          messages: [
            {
              id: "original-input",
              role: "user",
              sourceChatId: workChatId,
              attachments: [{ name: "第一份文档.md", path: attachmentPath }],
            },
            {
              id: "other-input",
              role: "user",
              sourceChatId: otherWorkChatId,
              attachments: [{ name: "第二份文档.md", path: attachmentPath }],
            },
            {
              id: "announcement",
              role: "assistant",
              content: "已发布处理结果",
              sourceChatId: workChatId,
              sourceWakerId: "waker-1",
            },
          ],
          activeWork: [],
        },
      ],
      pageParams: [undefined],
    });
    client.setQueryData(sourceHistoryOptions(subject, workChatId).queryKey, {
      pages: [
        {
          chat: source,
          resources: [
            {
              id: "input",
              role: "user",
              content: "工作详情",
              attachments: [{ name: "来源文档.md", path: attachmentPath }],
            },
          ],
        },
      ],
      pageParams: [undefined],
    });
  });

  const closeWorkbench = async (button: HTMLElement) => {
    await user.click(button);
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "工作台" })).toBeNull(),
    );
  };
  const mainInput = await activeEditor();
  await user.type(mainInput, "主会话输入草稿");
  const settings = await screen.findByRole("button", { name: "展开伙伴设置" });
  await user.click(settings);
  expect(await screen.findByRole("tab", { name: "伙伴设置" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(server.files).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "添加工作台标签" }));
  await user.click(await screen.findByRole("button", { name: "文件" }));
  const filesTab = await screen.findByRole("tab", { name: "会话文件" });
  expect(filesTab).toHaveAttribute("aria-selected", "true");
  const workbench = await screen.findByRole("region", { name: "工作台" });
  await user.click(
    await within(workbench).findByRole(
      "treeitem",
      { name: "第二份文档.md" },
      { timeout: 4000 },
    ),
  );
  await waitFor(() =>
    expect(server.resolveFile).toHaveBeenCalledWith(
      otherWorkChatId,
      attachmentPath,
      "",
    ),
  );
  await closeWorkbench(screen.getByRole("button", { name: "收起伙伴设置" }));
  await user.click(screen.getByRole("button", { name: "展开伙伴设置" }));
  const reopenedWorkbench = await screen.findByRole("region", {
    name: "工作台",
  });
  const reopenedFilesTab = screen.getByRole("tab", { name: "会话文件" });
  expect(reopenedFilesTab.id).toBe(filesTab.id);
  await user.click(reopenedFilesTab);
  expect(
    await within(reopenedWorkbench).findByRole("treeitem", {
      name: "第二份文档.md",
    }),
  ).toBeVisible();
  await closeWorkbench(screen.getByRole("button", { name: "收起伙伴设置" }));
  expect(await activeEditor()).toBe(mainInput);
  expect(mainInput).toHaveValue("主会话输入草稿");

  const announcement = screen
    .getByText("已发布处理结果")
    .closest("[data-message-id]");
  if (!(announcement instanceof HTMLElement)) throw Error("缺少已公开发言");
  await user.click(conversationMenuItem(announcement));
  expect(await screen.findByText("工作详情")).toBeVisible();
  const sourceInput = await activeEditor();
  await user.type(sourceInput, "来源工作输入草稿");
  const sourceSummary = await screen.findByRole("button", { name: "查看摘要" });
  await user.click(sourceSummary);
  await waitFor(() =>
    expect(server.files).toHaveBeenCalledWith(
      workChatId,
      source.workspaceDirectory,
      expect.any(AbortSignal),
    ),
  );
  await user.keyboard("{Escape}");
  await waitFor(() => expect(sourceSummary).toHaveFocus());
  await user.click(sourceSummary);
  const summary = await screen.findByRole("dialog", { name: "查看摘要" });
  expect(
    within(summary).getByRole("button", { name: "来源文档.md" }),
  ).toBeVisible();
  await user.click(within(summary).getByRole("button", { name: "查看全部" }));
  const sourceWorkbench = await screen.findByRole("region", { name: "工作台" });
  expect(
    await within(sourceWorkbench).findByRole("treeitem", {
      name: "来源文档.md",
    }),
  ).toBeVisible();
  await closeWorkbench(screen.getByTitle("关闭工作台"));
  expect(await activeEditor()).toBe(sourceInput);
  expect(sourceInput).toHaveValue("来源工作输入草稿");
  expect(screen.getByText("工作详情")).toBeVisible();
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function renderPartner(
  workChatId?: string,
  includeSecondPartner = false,
  seedHistory?: (client: QueryClient) => void,
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  seedChatComposerResources(client, "waker-1", "伙伴一");
  if (includeSecondPartner) {
    seedChatComposerResources(client, "waker-2", "伙伴二");
    client.setQueryData(
      listWakersQueryKey({ query: { pageNum: 1, pageSize: 100 } }),
      {
        resources: [
          { id: "waker-1", name: "伙伴一" },
          { id: "waker-2", name: "伙伴二" },
        ],
      },
    );
  }
  client.setQueryData(mainKey, {
    pages: [{ messages: [], activeWork: [] }],
    pageParams: [undefined],
  });
  seedHistory?.(client);
  const router = createMemoryRouter([{ path: "*", element: <AppShell /> }], {
    initialEntries: [
      mainConversationHref({
        kind: subject.subjectType,
        id: subject.subjectId,
        workChatId,
      }),
    ],
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ChatComposerProviders>
        <ThemeProvider>
          <TooltipProvider>
            <RouterProvider router={router} />
          </TooltipProvider>
        </ThemeProvider>
      </ChatComposerProviders>
    </QueryClientProvider>,
  );
  return { client, router, ...view };
}

async function activeEditor() {
  const scene = document.querySelector<HTMLElement>(
    '[data-route-scene-active="true"]',
  );
  if (!scene) throw Error("找不到当前聊天");
  const editor = await within(scene).findByRole("textbox", {
    name: "输入消息",
  });
  expect(editor).toHaveAttribute("contenteditable", "true");
  return editor;
}

it.each(["主会话", "工作记录"])(
  "%s正文网页链接在右侧工作台打开",
  async (view) => {
    const user = userEvent.setup();
    const url = "https://example.com/report?tab=details#summary";
    const linkName = "交付报告";
    const content = `请查看[${linkName}](${url})。`;
    const publicationURL = "https://example.com/report/published";
    const publicationName = "已公开的核验结果";
    const workChatId = view === "工作记录" ? "work-link" : undefined;
    if (workChatId) {
      server.source.mockResolvedValue({
        data: {
          chat: { id: workChatId, wakerId: subject.subjectId },
          resources: [
            {
              id: "work-link-message",
              role: "assistant",
              status: "completed",
              createdSequence: 1,
              displayParts: [{ id: "body", type: "text", text: content }],
            },
            {
              id: "published-run",
              executionId: "published-run",
              role: "assistant",
              status: "completed",
              createdSequence: 2,
              displayParts: [
                { id: "summary", type: "process_commentary", text: "已发布。" },
              ],
            },
          ],
          publishedMessages: [
            {
              id: "published-link",
              executionId: "published-run",
              content: `本轮发言见[${publicationName}](${publicationURL})。`,
            },
          ],
        },
      });
    }
    const { client } = renderPartner(workChatId);
    if (!workChatId) {
      act(() => {
        client.setQueryData(mainKey, {
          pages: [
            {
              messages: [
                { id: "public-link", role: "assistant", content, sequence: 1 },
              ],
              activeWork: [],
            },
          ],
          pageParams: [undefined],
        });
      });
    }
    const openSystem = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      const link = await screen.findByRole("link", { name: linkName });
      const editor = await activeEditor();
      const draft = "打开报告时保留的草稿";
      await user.type(editor, draft);
      await user.click(link);
      expect(openSystem).not.toHaveBeenCalled();
      const workbench = await screen.findByRole("region", { name: "工作台" });
      const browser = within(workbench).getByRole("region", { name: "浏览器" });
      expect(browser).toBeVisible();
      const browserTabId = screen.getByRole("tab", {
        name: "浏览器",
      }).id;
      expect(
        within(workbench).getByRole("textbox", { name: "浏览器地址" }),
      ).toHaveValue(url);
      expect(link).toBeVisible();

      await user.click(
        workChatId
          ? screen.getByTitle("关闭工作台")
          : screen.getByRole("button", { name: "收起伙伴设置" }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("region", { name: "工作台" })).toBeNull(),
      );
      await user.click(
        workChatId
          ? link
          : screen.getByRole("button", { name: "展开伙伴设置" }),
      );
      const reopened = await screen.findByRole("region", { name: "工作台" });
      const reopenedBrowserTab = screen.getByRole("tab", {
        name: "浏览器",
      });
      expect(reopenedBrowserTab.id).toBe(browserTabId);
      if (!workChatId) await user.click(reopenedBrowserTab);
      expect(
        within(reopened).getByRole("textbox", { name: "浏览器地址" }),
      ).toHaveValue(url);
      expect(await activeEditor()).toHaveValue(draft);
      expect(openSystem).not.toHaveBeenCalled();

      if (workChatId) {
        await user.click(screen.getByRole("link", { name: publicationName }));
        expect(
          within(reopened).getByRole("textbox", { name: "浏览器地址" }),
        ).toHaveValue(publicationURL);
        expect(openSystem).not.toHaveBeenCalled();
      }
    } finally {
      openSystem.mockRestore();
    }
  },
);

it("桌面待办导航打开公开主会话的请求但没有已读打开意图", async () => {
  const previous = platform();
  let open: ((target: WorkspaceAttentionOpen) => void) | undefined;
  configurePlatform({
    ...previous,
    host: {
      ...previous.host,
      onWorkspaceAttentionOpen(callback) {
        open = callback;
        return () => {
          open = undefined;
        };
      },
    },
  });
  const view = renderPartner(undefined, true);
  try {
    await waitFor(() => expect(open).toBeTypeOf("function"));
    await act(async () =>
      open?.({
        work: { kind: "main_conversation", id: "public-conversation" },
        operation: "request_opened",
        wakerId: "waker-2",
        chatId: "real-hidden-work",
        requestId: "approval:1",
        unreadGeneration: 10,
      }),
    );
    expect(view.router.state.location).toMatchObject({
      pathname: "/chat/main/waker/waker-2",
      search: "?request=approval%3A1&requestChat=real-hidden-work",
      state: null,
    });
    expect(server.markMainRead).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    configurePlatform(previous);
  }
});

it("定时简报未读不出现在已读主会话的伙伴入口", async () => {
  const report = {
    id: "router-answer",
    sequence: 7,
    role: "assistant",
    content: "这是主会话中的直接回答",
    sourceChatId: "",
    readable: true,
  };
  const conversationId = "already-read-main";
  server.executors.mockResolvedValue({
    data: {
      resources: [
        {
          executorId: subject.subjectId,
          unreadMessageCount: 1,
          chats: [
            {
              work: { kind: "chat", id: "automatic-briefing" },
              chatId: "automatic-briefing",
              title: "定时简报",
              requests: [],
              unreadMessageCount: 1,
              requestKinds: [],
              activity: "idle",
            },
          ],
        },
        {
          executorId: "waker-2",
          unreadMessageCount: 1,
          mainConversationUnreadGeneration: 0,
          chats: [],
        },
      ],
    },
  });
  server.mainReading.mockResolvedValue({
    data: {
      conversationId,
      complete: true,
      throughSequence: 7,
      unreadGeneration: 0,
      holdUnread: false,
      unreadMessageCount: 0,
      latestReadableMessageID: report.id,
    },
  });
  const view = renderPartner(undefined, true);
  await act(async () => {
    view.client.setQueryData(mainKey, {
      pages: [{ id: conversationId, messages: [report], activeWork: [] }],
      pageParams: [undefined],
    });
  });

  expect(await screen.findByText(report.content)).toBeVisible();
  // 第二个伙伴的未读角标出现后，同一批摘要已应用到两个入口。
  await screen.findByRole("button", { name: "伙伴二，1 条未读消息" });
  expect(
    screen.getByRole("button", { name: /^伙伴一(?:，|$)/ }),
  ).toHaveAccessibleName("伙伴一");
});

it("独立聊天未读不计入伙伴角标，冷窗口实际读到公开发言才解除未读保留", async () => {
  const conversationId = "colleague-main";
  const target = { subjectType: "waker", subjectId: "waker-2" };
  const report = {
    id: "new-public-report",
    sequence: 11,
    role: "assistant",
    content: "离开后收到的公开结果",
    readable: true,
  };
  const generation = 8;
  server.executors.mockResolvedValue({
    data: {
      resources: [
        {
          executorId: target.subjectId,
          unreadMessageCount: 2,
          mainConversationUnreadGeneration: generation,
          chats: [
            {
              work: { kind: "chat", id: "independent-chat" },
              chatId: "independent-chat",
              title: "独立聊天",
              requests: [],
              unreadMessageCount: 1,
              requestKinds: [],
              activity: "idle",
            },
          ],
        },
      ],
    },
  });
  server.main.mockImplementation(async ({ path }) => ({
    data:
      path.subjectId === target.subjectId
        ? { id: conversationId, messages: [report] }
        : { messages: [] },
  }));
  server.mainReading.mockResolvedValue({
    data: {
      complete: true,
      conversationId,
      throughSequence: 10,
      unreadGeneration: generation,
      holdUnread: true,
      unreadMessageCount: 1,
      firstUnreadMessageID: report.id,
      latestReadableMessageID: report.id,
    },
  });
  const presentation = mockChatPresentation();
  const view = renderPartner(undefined, true);
  try {
    const partner = await screen.findByRole("button", {
      name: /^伙伴二，.*未读/,
    });
    expect(partner).toHaveAccessibleName("伙伴二，1 条未读消息");
    expect(server.mainReading).not.toHaveBeenCalled();
    await userEvent.click(partner);
    expect(await screen.findByText(report.content)).toBeVisible();
    await waitFor(() =>
      expect(server.mainReading).toHaveBeenCalledWith(
        expect.objectContaining({ path: target }),
      ),
    );
    expect(server.markMainRead).not.toHaveBeenCalled();
    await waitFor(() => {
      presentation.present(report.id);
      expect(server.markMainRead).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          path: target,
          body: {
            intent: "explicit",
            observedUnreadGeneration: generation,
            throughMessageID: report.id,
          },
        }),
      );
    });
  } finally {
    view.unmount();
    presentation.restore();
  }
});

it("切换伙伴时结束旧引用定位，保留两边草稿和当前伙伴的阅读位置", async () => {
  const cursor = 60;
  const reply = {
    id: "pending-reply",
    sourceChatId: "quoted-reply-work",
    role: "user",
    content: "旧会话中的引用",
    sequence: cursor,
    replyToMessageId: "older-original",
    codeReferences: [{ path: "./src/quoted.ts", startLine: 1, endLine: 1 }],
  };
  const other = {
    id: "other-message",
    role: "user",
    content: "新会话仍在阅读的消息",
    sequence: 1,
  };
  let releasePage = () => {};
  const earlierPage = new Promise<void>((resolve) => {
    releasePage = resolve;
  });
  server.main.mockImplementation(async ({ path, query }) => {
    if (path.subjectId === "waker-2") return { data: { messages: [other] } };
    if (query?.beforeSequence === cursor) {
      await earlierPage;
      return {
        data: {
          messages: [
            {
              id: "intermediate",
              role: "assistant",
              content: "定位过程尚未找到原话",
              sequence: 30,
            },
          ],
          hasMore: true,
          nextBeforeSequence: 30,
        },
      };
    }
    if (query?.beforeSequence !== undefined)
      throw new Error("离开的伙伴不应继续翻页");
    return {
      data: { messages: [reply], hasMore: true, nextBeforeSequence: cursor },
    };
  });
  server.source.mockResolvedValue({
    data: {
      chat: { id: reply.sourceChatId, workspaceDirectory: "/work/quoted" },
    },
  });
  const user = userEvent.setup();
  const { client } = renderPartner(undefined, true);
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  try {
    await act(async () => {
      await client.invalidateQueries({ queryKey: mainKey });
    });
    const originalEditor = await activeEditor();
    await user.type(originalEditor, "旧会话的草稿");
    const row = (await screen.findByText(reply.content)).closest<HTMLElement>(
      "[data-message-id]",
    );
    if (!row) throw new Error("缺少带引用的公开发言");
    const rowScope = client.getQueryCache().find({
      queryKey: sourceScopeOptions(subject, reply.sourceChatId).queryKey,
      exact: true,
    });
    expect(rowScope?.getObserversCount()).toBe(1);
    jump.mockClear();
    await user.click(within(row).getByRole("button", { name: /定位原消息/ }));
    await waitFor(() =>
      expect(server.main).toHaveBeenCalledWith(
        expect.objectContaining({
          path: subject,
          query: expect.objectContaining({ beforeSequence: cursor }),
        }),
      ),
    );

    const sidebar = screen.getByRole("navigation", { name: "伙伴" });
    await user.click(within(sidebar).getByRole("button", { name: "伙伴二" }));
    const visible = await screen.findByText(other.content);
    expect(visible).toBeVisible();
    expect(row).not.toBeVisible();
    expect(rowScope?.getObserversCount()).toBe(0);
    const nextEditor = await activeEditor();
    expect(nextEditor).toHaveValue("");
    await user.type(nextEditor, "另一份草稿");
    const viewport = visible.closest<HTMLElement>(
      "[data-chat-scroll-viewport]",
    );
    if (!viewport) throw new Error("缺少当前伙伴的滚动区");
    Object.defineProperties(viewport, {
      scrollHeight: { value: 1200 },
      clientHeight: { value: 300 },
    });
    viewport.scrollTop = 240;
    fireEvent.scroll(viewport);

    await act(async () => releasePage());
    await waitFor(() =>
      expect(client.isFetching({ queryKey: mainKey })).toBe(0),
    );
    expect(viewport.scrollTop).toBe(240);
    expect(nextEditor).toHaveValue("另一份草稿");
    expect(visible).toBeVisible();
    expect(jump).not.toHaveBeenCalled();

    await user.click(within(sidebar).getByRole("button", { name: "伙伴一" }));
    expect(await activeEditor()).toHaveValue("旧会话的草稿");
    expect(row).toBeVisible();
    expect(rowScope?.getObserversCount()).toBeGreaterThan(0);
    expect(screen.queryByText("正在定位原消息…")).toBeNull();
    expect(
      server.main.mock.calls.flatMap(([request]) =>
        request.query?.beforeSequence === undefined
          ? []
          : [[request.path.subjectId, request.query.beforeSequence]],
      ),
    ).toEqual([["waker-1", cursor]]);
    expect(jump).not.toHaveBeenCalled();
  } finally {
    releasePage();
    jump.mockRestore();
  }
});

it("在已缓存伙伴之间切换时不重绘另一个隐藏伙伴的消息", () => {
  const renderMessage = vi.spyOn(PublicConversationMessage, "type");
  const { container, unmount } = renderPartner(undefined, true, (client) => {
    seedChatComposerResources(client, "waker-3", "伙伴三");
    const wakers = [
      { id: "waker-1", name: "伙伴一" },
      { id: "waker-2", name: "伙伴二" },
      { id: "waker-3", name: "伙伴三" },
    ];
    client.setQueryData(
      listWakersQueryKey({ query: { pageNum: 1, pageSize: 100 } }),
      { resources: wakers },
    );
    for (const { id, name } of wakers) {
      const key = mainConversationOptions({
        subjectType: "waker",
        subjectId: id,
      }).queryKey;
      client.setQueryData(key, {
        pages: [
          {
            messages: [
              {
                id: `${id}-cached`,
                role: "user",
                sequence: 1,
                content: `${name}的缓存消息`,
              },
            ],
          },
        ],
        pageParams: [undefined],
      });
    }
  });
  try {
    const sidebar = within(screen.getByRole("navigation", { name: "伙伴" }));
    const select = (name: string) =>
      fireEvent.click(sidebar.getByRole("button", { name }));
    select("伙伴三");
    const background = screen.getByText("伙伴三的缓存消息");
    expect(background).toBeVisible();
    select("伙伴二");
    select("伙伴一");

    renderMessage.mockClear();
    server.main.mockClear();
    select("伙伴二");
    expect(screen.getByText("伙伴二的缓存消息")).toBeVisible();
    expect(container).toContainElement(background);
    expect(background).not.toBeVisible();
    expect(
      renderMessage.mock.calls.map(([props]) => props.subject.subjectId),
    ).not.toContain("waker-3");
    expect(server.main).not.toHaveBeenCalled();
  } finally {
    unmount();
    renderMessage.mockRestore();
  }
});

it("工作记录输入框只接收同一来源工作台拖入的文件", async () => {
  const workChatId = "source-drag";
  const rootPath = "/authorized/work";
  const path = "report.md";
  const canonicalPath = rootPath + "/" + path;
  server.source.mockResolvedValue({
    data: {
      chat: {
        id: workChatId,
        wakerId: subject.subjectId,
        workspaceDirectory: rootPath,
      },
      resources: [],
    },
  });
  server.resolveFile.mockResolvedValue({
    status: "resolved",
    canonicalPath,
    baseDirectory: rootPath,
    workspaceRoot: rootPath,
    sourceRoots: [],
  });
  renderPartner(workChatId);
  const editor = await activeEditor();
  const dropzone = editor.closest("[data-chat-composer-dropzone]");
  if (!dropzone) throw Error("缺少聊天文件拖放区域");
  const drop = (chatId: string) =>
    fireEvent.drop(dropzone, {
      dataTransfer: {
        types: [workspaceFileDragType],
        getData: () => JSON.stringify({ chatId, rootPath, path }),
      },
    });

  drop("other-work-with-the-same-directory");
  expect(server.resolveFile).not.toHaveBeenCalled();
  drop(workChatId);
  await waitFor(() =>
    expect(server.resolveFile).toHaveBeenCalledExactlyOnceWith(
      workChatId,
      path,
      rootPath,
    ),
  );
  await waitFor(() =>
    expect(
      editor.querySelector("[data-chat-composer-code-reference]"),
    ).toHaveAttribute("data-chat-composer-code-reference", canonicalPath),
  );
});

it("工作记录的前一页暂时不可用时保留已打开的来源摘要", async () => {
  const workChatId = "source-paging";
  const rootPath = "/authorized/work";
  const cursor = 15;
  server.source
    .mockResolvedValueOnce({
      data: {
        chat: {
          id: workChatId,
          wakerId: subject.subjectId,
          workspaceDirectory: rootPath,
        },
        resources: [
          {
            id: "source-new",
            role: "user",
            content: "这一页已经读取",
            createdSequence: cursor,
            attachments: [
              {
                name: "分页前已在工作台.md",
                path: "attachments/record/doc.md",
              },
            ],
          },
        ],
        hasMore: true,
        nextBeforeSequence: cursor,
      },
    })
    .mockRejectedValue(new ApiError("前页暂时不可用", "TEMPORARY", 503));
  const user = userEvent.setup();
  const { client } = renderPartner(workChatId);
  expect(await screen.findByText("这一页已经读取")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "查看摘要" }));
  const summary = await screen.findByRole("dialog", { name: "查看摘要" });
  expect(
    within(summary).getByRole("button", { name: "分页前已在工作台.md" }),
  ).toBeVisible();
  expect(server.files).toHaveBeenCalledWith(
    workChatId,
    rootPath,
    expect.any(AbortSignal),
  );

  fireEvent.click(screen.getByRole("button", { name: "加载更早消息" }));
  await waitFor(() =>
    expect(
      client.getQueryState(sourceHistoryOptions(subject, workChatId).queryKey)
        ?.status,
    ).toBe("error"),
  );
  expect(server.source.mock.lastCall?.[0].query).toEqual({
    beforeSequence: cursor,
    limit: 50,
  });
  expect(summary).toBeVisible();
  expect(
    within(summary).getByRole("button", { name: "分页前已在工作台.md" }),
  ).toBeVisible();
});

it.each(["主会话", "菜单打开的工作记录"])(
  "%s 按会话类型显示输入区和发送按钮",
  async (view) => {
    const user = userEvent.setup();
    const workChatId = "source-composer-work";
    renderPartner(undefined, false, (client) => {
      if (view === "菜单打开的工作记录") {
        client.setQueryData(mainKey, {
          pages: [
            {
              messages: [
                {
                  id: "source-composer-message",
                  sequence: 1,
                  role: "assistant",
                  content: "工作结果已发布",
                  sourceChatId: workChatId,
                  sourceWakerId: "waker-1",
                },
              ],
              activeWork: [],
            },
          ],
          pageParams: [undefined],
        });
        client.setQueryData(
          sourceHistoryOptions(subject, workChatId).queryKey,
          {
            pages: [
              {
                chat: {
                  id: workChatId,
                  wakerId: "waker-1",
                  workspaceDirectory: "/authorized/source-work",
                  projectName: "本次工作目录",
                },
                resources: [{ id: "u1", role: "user", content: "原始交办" }],
              },
            ],
            pageParams: [undefined],
          },
        );
      }
    });
    if (view === "菜单打开的工作记录") {
      const message = await screen.findByText("工作结果已发布");
      const row = message.closest<HTMLElement>("[data-message-id]");
      if (!row) throw Error("缺少工作结果");
      await user.click(within(row).getByRole("button", { name: "更多操作" }));
      await user.click(
        await screen.findByRole("menuitem", { name: "打开会话" }),
      );
      expect(await screen.findByText("原始交办")).toBeVisible();
    }

    const editor = await activeEditor();
    const composer = editor.closest<HTMLElement>("[data-chat-composer]");
    if (!composer) throw Error("缺少聊天输入区");
    expect(
      composer.querySelector("[data-chat-composer-context-strip]"),
    ).toBeNull();
    const controls = within(composer);
    if (view === "菜单打开的工作记录") {
      const tray = composer.querySelector(".ui-ccc__foot");
      expect(tray).toContainElement(
        controls.getByTestId("composer-workspace-control"),
      );
      expect(tray).toHaveTextContent("本次工作目录");
      expect(tray).toContainElement(
        controls.getByRole("button", { name: "连接应用" }),
      );
      expect(editor.closest("[data-ordinary-input]")).toBeVisible();
      expect(
        controls.getByTestId("composer-permission-control"),
      ).toHaveTextContent(/\S/);
      expect(controls.getByTestId("composer-model-control")).toHaveTextContent(
        "GPT-5",
      );
      return;
    }
    expect(editor.closest("[data-chat-composer-input-body]")).toHaveAttribute(
      "data-composer-compact",
      "true",
    );
    expect(editor.closest("[data-ordinary-input]")).toBeVisible();
    expect(
      composer.querySelector("[data-chat-composer-context-bar]"),
    ).toBeNull();
    expect(controls.queryByRole("button", { name: "连接应用" })).toBeNull();
    const attachment = controls.getByRole("button", { name: "添加附件" });
    const permission = controls.getByRole("button", { name: /^执行权限：/ });
    const model = controls.getByRole("button", { name: /选择模型 · GPT-5/ });
    const send = controls.getByRole("button", { name: "发送消息" });
    expect(attachment.parentElement).toContainElement(permission);
    expect(send.parentElement).toContainElement(model);
    expect(send).toHaveAttribute("data-run-action", "send");
    expect(permission).toHaveTextContent(/\S/);
    expect(model).toHaveTextContent("GPT-5");
  },
);

it("主会话与加号打开的普通草稿使用聊天编辑器，各自保留未发正文", async () => {
  const { router } = renderPartner();
  const user = userEvent.setup();
  const main = await activeEditor();
  await user.type(main, "主会话尚未发出");
  await user.click(screen.getByRole("button", { name: "新建会话" }));
  const draftLocation = router.state.location;
  expect(draftLocation.pathname).toBe("/chat");
  expect(new URLSearchParams(draftLocation.search).get("draftId")).toBeTruthy();
  const draft = await activeEditor();
  expect(draft).toHaveValue("");
  await user.type(draft, "普通对话尚未发出");
  await user.click(screen.getByRole("tab", { name: "伙伴一" }));
  expect(await activeEditor()).toHaveValue("主会话尚未发出");
  await user.click(screen.getByRole("button", { name: "新建会话" }));
  await waitFor(() =>
    expect(router.state.location.search).toBe(draftLocation.search),
  );
  expect(await activeEditor()).toHaveValue("普通对话尚未发出");
});

it("主会话显示首条回复前的等待头像，固定页签保持伙伴身份", async () => {
  const user = userEvent.setup();
  let accept = () => {};
  const accepted = new Promise<void>((resolve) => {
    accept = resolve;
  });
  const input = {
    id: "u1",
    conversationId: "main-waker-1",
    sequence: 1,
    role: "user",
    content: "请核对结果",
    sourceChatId: "work-1",
  };
  const conversation = {
    id: input.conversationId,
    subjectType: "waker",
    subjectId: subject.subjectId,
  };
  const finding = {
    id: "a1",
    sequence: 2,
    role: "assistant",
    content: "发现兼容性检查失败，请先暂停合并。",
    sourceChatId: "work-1",
    sourceWakerId: subject.subjectId,
    replyToMessageId: input.id,
  };
  const active = {
    workChatId: input.sourceChatId,
    executionId: "run-1",
    sourceWakerId: subject.subjectId,
    inputMessageId: input.id,
    hasPublicReply: false,
  };
  const activeWork = [active];
  server.send.mockImplementation(async () => {
    await accepted;
    return {
      data: {
        executionId: "run-1",
        message: input,
      },
    };
  });
  server.main.mockResolvedValue({
    data: { ...conversation, messages: [], activeWork: [] },
  });
  const { client } = renderPartner();
  const pinned = await screen.findByRole("tab", { name: "伙伴一" });
  expect(pinned).toHaveAccessibleDescription("主会话");
  await user.type(await activeEditor(), "请核对结果");
  const send = screen.getByRole("button", { name: "发送消息" });
  await waitFor(() => expect(send).toBeEnabled());
  await user.click(send);
  await waitFor(() => expect(server.send).toHaveBeenCalledOnce());
  expect(server.send).toHaveBeenCalledWith(
    expect.objectContaining({
      body: expect.objectContaining({
        message: expect.objectContaining({ permissionLevel: "full-access" }),
      }),
    }),
  );
  expect(await screen.findByText("正在等待回复")).toBeVisible();
  expect(screen.queryByRole("button", { name: "打开会话" })).toBeNull();
  expect(pinned.querySelector("[data-native-attention]")).toBeNull();
  expect(pinned).not.toHaveTextContent("伙伴一");
  expect(pinned).toHaveAccessibleDescription("主会话");
  server.main.mockResolvedValue({
    data: { ...conversation, messages: [input], activeWork },
  });
  await act(async () => {
    accept();
  });
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(client.getQueryData(mainKey)).toMatchObject({
    pages: [{ activeWork }],
  });
  expect(screen.getByText("正在等待回复")).toBeVisible();
  const waitRow = screen
    .getByText("正在等待回复")
    .closest<HTMLElement>("[data-role=assistant]");
  if (!waitRow) throw Error("缺少等待行");
  expect(
    await within(waitRow).findByRole("button", { name: "更多操作" }),
  ).toBeVisible();
  expect(pinned).not.toHaveTextContent("伙伴一");
  expect(pinned).toHaveAccessibleDescription("主会话");
  server.main.mockResolvedValue({
    data: {
      ...conversation,
      messages: [input, finding],
      activeWork: [{ ...active, hasPublicReply: true }],
    },
  });
  await act(async () => {
    await client.invalidateQueries({ queryKey: mainKey });
  });
  const first = await screen.findByText(finding.content);
  expect(first).toBeVisible();
  expect(screen.queryByText("正在等待回复")).toBeNull();
  expect(screen.queryByText("已核对结果")).toBeNull();

  server.main.mockResolvedValue({
    data: {
      ...conversation,
      messages: [
        input,
        finding,
        {
          ...finding,
          id: "a2",
          sequence: 3,
          content: "已核对结果",
        },
      ],
      activeWork: [],
    },
  });
  await act(async () => {
    await client.invalidateQueries({ queryKey: mainKey });
  });
  const second = await screen.findByText("已核对结果");
  expect(second).toBeVisible();
  expect(screen.getAllByText(finding.content)).toHaveLength(1);
  expect(first.compareDocumentPosition(second)).toBe(
    Node.DOCUMENT_POSITION_FOLLOWING,
  );
  await waitFor(() => expect(screen.queryByText("正在等待回复")).toBeNull());
  expect(pinned).toHaveAccessibleDescription("主会话");
});

it("主会话工作状态在侧栏显示，固定页签仍只显示伙伴身份", async () => {
  server.executors.mockResolvedValue({
    data: {
      resources: [
        {
          executorId: "waker-1",
          runningChatCount: 1,
          mainConversationRunning: true,
        },
      ],
    },
  });
  renderPartner();
  expect(
    await screen.findByRole("button", { name: "伙伴一，工作中" }),
  ).toBeVisible();
  const tab = screen.getByRole("tab", { name: "伙伴一" });
  expect(tab).not.toHaveTextContent("伙伴一");
  expect(tab).toHaveAccessibleDescription("主会话");
  expect(screen.queryByText("正在等待回复")).toBeNull();
});

it("顶栏后退保留主会话草稿，前进返回先前通过菜单打开的工作", async () => {
  const user = userEvent.setup();
  server.source.mockResolvedValue({
    data: {
      chat: {
        id: "work-b",
        activeExecutionId: "run-b",
        pendingApprovals: [{ approvalId: "approval-b", kind: "execute" }],
      },
    },
  });
  const { client, router } = renderPartner();
  const publicRow = {
    id: "published",
    role: "assistant",
    content: "公开发言",
    sequence: 1,
    sourceChatId: "work-a",
    sourceWakerId: "waker-1",
  };
  const publicHistory = {
    messages: [publicRow],
    activeWork: [
      {
        workChatId: "work-b",
        executionId: "run-b",
        sourceWakerId: "waker-1",
        inputMessageId: "older-work-b-input",
        hasPublicReply: false,
        waitingApproval: true,
      },
    ],
  };
  server.main.mockResolvedValue({ data: publicHistory });
  await act(async () => {
    client.setQueryData(mainKey, {
      pages: [publicHistory],
      pageParams: [undefined],
    });
    for (const id of ["work-a", "work-b"]) {
      client.setQueryData(sourceHistoryOptions(subject, id).queryKey, {
        pages: [
          {
            chat: { id, wakerId: "waker-1", title: `任务 ${id}` },
            resources: [
              {
                id: "input-" + id,
                role: "user",
                content: "工作 " + id,
                createdSequence: 1,
              },
            ],
          },
        ],
        pageParams: [undefined],
      });
    }
  });
  const mainInput = await activeEditor();
  await user.type(mainInput, "还没发的公开交办");
  const publicMessage = (await screen.findByText("公开发言")).closest(
    "[data-message-id]",
  );
  if (!(publicMessage instanceof HTMLElement)) throw Error("缺少公开消息");
  const viewport = publicMessage.closest<HTMLElement>(
    "[data-chat-scroll-viewport]",
  );
  if (!viewport) throw Error("缺少主会话滚动区");
  viewport.scrollTop = 165;
  await user.click(conversationMenuItem(publicMessage));
  expect(router.state.location.search).toBe("?source=work-a&message=published");
  expect(await screen.findByText("工作 work-a")).toBeVisible();
  const firstTab = await screen.findByRole("tab", { name: "任务 work-a" });
  expect(firstTab).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: "伙伴一" })).toHaveAttribute(
    "aria-selected",
    "false",
  );
  expect(screen.queryByRole("button", { name: "返回主会话" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "工作记录" })).toBeNull();
  const back = screen.getByRole("button", { name: "后退" });
  const forward = screen.getByRole("button", { name: "前进" });
  expect(back).toBeEnabled();
  await user.click(back);
  expect(await activeEditor()).toHaveTextContent("还没发的公开交办");
  expect(viewport.scrollTop).toBe(165);
  await user.click(forward);
  expect(await screen.findByText("工作 work-a")).toBeVisible();
  expect(screen.getAllByRole("tab", { name: "任务 work-a" })).toEqual([
    firstTab,
  ]);
  expect(router.state.location.search).toBe("?source=work-a&message=published");
  await user.click(back);
  const waitingRow = (
    await screen.findByRole("region", { name: "等待工具审批" })
  ).closest<HTMLElement>("[data-role=assistant]");
  if (!waitingRow) throw Error("缺少等待审批的来源行");
  const tab = screen.getByRole("tab", { name: "伙伴一" });
  expect(tab).not.toHaveTextContent("伙伴一");
  expect(tab).toHaveAccessibleDescription("主会话");
  await user.click(conversationMenuItem(waitingRow));
  expect(await screen.findByText("工作 work-b")).toBeVisible();
  expect(
    await screen.findByRole("tab", { name: "任务 work-b" }),
  ).toHaveAttribute("aria-selected", "true");
  expect(firstTab).toHaveAttribute("aria-selected", "false");
  expect(forward).toBeDisabled();
  await user.click(back);
  await user.click(forward);
  expect(await screen.findByText("工作 work-b")).toBeVisible();
  expect(router.state.location.pathname).toBe("/chat/main/waker/waker-1");
  const pinned = screen.getByRole("tab", { name: "伙伴一" });
  await user.click(pinned);
  await waitFor(() => expect(router.state.location.search).toBe(""));
  expect(await activeEditor()).toHaveTextContent("还没发的公开交办");
  const homeLocation = router.state.location.key;
  await user.click(pinned);
  expect(router.state.location.key).toBe(homeLocation);
  await user.click(back);
  expect(await screen.findByText("工作 work-b")).toBeVisible();
});

it("跨伙伴委派头像打开收件方主会话，返回时保留发件草稿", async () => {
  const user = userEvent.setup();
  const input = {
    id: "original",
    role: "user",
    sequence: 1,
    content: "请其他伙伴核对结果",
  };
  const workChatId = "delegated-work";
  const title = "核对调研结果";
  const recipient = { subjectType: "waker", subjectId: "waker-2" } as const;
  server.ticketActivity.mockImplementation(async ({ query }) => ({
    data: query.rootMessageId
      ? [
          {
            ticketId: "child-ticket",
            parentTicketId: "original-ticket",
            sourceMessageId: input.id,
            senderWakerId: subject.subjectId,
            executorWakerId: recipient.subjectId,
            workSubjectType: recipient.subjectType,
            workSubjectId: recipient.subjectId,
            workChatId,
            state: "running",
            title,
          },
        ]
      : [],
  }));
  const { router } = renderPartner(undefined, true, (client) => {
    const page = { messages: [input], activeWork: [] };
    server.main.mockResolvedValue({ data: page });
    client.setQueryData(mainKey, { pages: [page], pageParams: [undefined] });
  });
  await user.type(await activeEditor(), "发起方未发送的草稿");
  await user.click(
    await screen.findByRole("link", { name: "打开伙伴二的会话" }),
  );
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/chat/main/waker/waker-2"),
  );
  expect(router.state.location.search).not.toContain(workChatId);
  expect(screen.queryByRole("tab", { name: title })).not.toBeInTheDocument();
  await act(async () => {
    await router.navigate(-1);
  });
  expect(router.state.location.pathname).toBe("/chat/main/waker/waker-1");
  expect(await activeEditor()).toHaveTextContent("发起方未发送的草稿");
});

it.each([undefined, "default-chat"])(
  "直答菜单以独立页签打开默认会话（来源 %s）",
  async (workChatId) => {
    const user = userEvent.setup();
    const question = {
      id: "direct-input",
      role: "user",
      sequence: 1,
      content: "这次的交付有哪些？",
    };
    const answer = {
      id: "direct-answer",
      role: "assistant",
      sequence: 2,
      replyToMessageId: question.id,
      sourceChatId: workChatId,
      sourceWakerId: subject.subjectId,
      content: "共有三项交付。",
    };
    const { router } = renderPartner(undefined, false, (client) => {
      const page = {
        messages: [question, answer],
        activeWork: [],
        defaultSource: workChatId ? { id: workChatId } : undefined,
      };
      server.main.mockResolvedValue({ data: page });
      const history = { pages: [page], pageParams: [undefined] };
      client.setQueryData(mainKey, history);
      client.setQueryData(
        mainConversationOptions(subject, true).queryKey,
        history,
      );
      if (workChatId)
        client.setQueryData(
          sourceHistoryOptions(subject, workChatId).queryKey,
          {
            pages: [
              {
                chat: { id: workChatId, wakerId: subject.subjectId },
                resources: [
                  {
                    id: "source-input",
                    role: "user",
                    content: question.content,
                    createdSequence: 1,
                  },
                ],
              },
            ],
            pageParams: [undefined],
          },
        );
    });
    const editor = await activeEditor();
    await user.type(editor, "还没发的下一件事");
    const reply = (
      await screen.findByText(answer.content)
    ).closest<HTMLElement>("[data-message-id]");
    if (!reply) throw Error("缺少直答");
    const viewport = reply.closest<HTMLElement>("[data-chat-scroll-viewport]");
    if (!viewport) throw Error("缺少主会话滚动区");
    viewport.scrollTop = 165;
    await user.click(conversationMenuItem(reply));
    const url = workChatId
      ? `?source=${workChatId}&message=${answer.id}&default=1`
      : `?record=${answer.id}&default=1`;
    expect(router.state.location.search).toBe(url);
    const defaultTab = screen.getByRole("tab", { name: "默认会话" });
    const pinned = screen.getByRole("tab", { name: "伙伴一" });
    expect(defaultTab).toHaveAttribute("aria-selected", "true");
    expect(pinned).toHaveAttribute("aria-selected", "false");
    if (!workChatId) {
      const record = screen.getByRole("region", { name: "默认会话" });
      expect(within(record).getByText(question.content)).toBeVisible();
      expect(within(record).getByText(answer.content)).toBeVisible();
      expect(server.source).not.toHaveBeenCalled();
    }
    const defaultEditor = await activeEditor();
    expect(defaultEditor).not.toBe(editor);
    const defaultScene = defaultEditor.closest<HTMLElement>(
      "[data-route-scene-id]",
    );
    if (!defaultScene) throw Error("缺少默认会话页面");
    expect(
      await within(defaultScene).findByText(question.content),
    ).toBeVisible();
    await user.type(defaultEditor, "默认会话草稿");
    expect(screen.queryByRole("dialog")).toBeNull();

    await user.click(screen.getByRole("button", { name: "后退" }));
    expect(router.state.location.search).toBe("");
    expect(await activeEditor()).toHaveTextContent("还没发的下一件事");
    expect(viewport.scrollTop).toBe(165);
    expect(defaultTab).toHaveAttribute("aria-selected", "false");
    await user.click(screen.getByRole("button", { name: "前进" }));
    expect(router.state.location.search).toBe(url);
    expect(defaultTab).toHaveAttribute("aria-selected", "true");

    await user.click(pinned);
    expect(await activeEditor()).toHaveTextContent("还没发的下一件事");
    await user.click(conversationMenuItem(reply));
    expect(router.state.location.search).toBe(url);
    expect(screen.getAllByRole("tab", { name: "默认会话" })).toHaveLength(1);
    expect(defaultTab).toHaveAttribute("aria-selected", "true");
    expect(await activeEditor()).toHaveTextContent("默认会话草稿");
    await user.click(screen.getByRole("button", { name: "关闭 默认会话" }));
    expect(defaultTab).not.toBeInTheDocument();
    expect(await activeEditor()).toHaveTextContent("还没发的下一件事");
  },
);
