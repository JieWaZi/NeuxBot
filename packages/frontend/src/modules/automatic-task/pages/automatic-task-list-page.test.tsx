import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useNavigate } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

import type * as SDK from "@/shared/api/generated/sdk.gen";
import "@/shared/i18n";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { PartnerAutomaticTasks } from "../components/partner-automatic-tasks";
import { AutomaticTaskListPage } from "./automatic-task-list-page";
import { AutomaticTaskDetailPage } from "./automatic-task-detail-page";

const {
  toggle,
  removeTask,
  listState,
  partnerState,
  runError,
  taskKind,
  listQueries,
  apiState,
  detailReads,
} = vi.hoisted(() => ({
  toggle: vi.fn(),
  removeTask: vi.fn(),
  listState: { deleted: false },
  partnerState: { enabled: true, revision: 1 },
  listQueries: vi.fn(),
  runError: { code: "" },
  taskKind: { value: "workflow" },
  apiState: { available: true },
  detailReads: vi.fn<(kind: "api" | "runtime" | "account") => void>(),
}));
vi.mock("@/shared/api/generated/sdk.gen", async (original) => ({
  ...(await original<typeof SDK>()),
  listAutomaticTasks: async () => ({
    data: {
      resources: [
        {
          id: "partner-task",
          wakerId: "waker-1",
          name: "伙伴日报",
          trigger: "api",
          enabled: partnerState.enabled,
          revision: partnerState.revision,
          lastRun: { state: "completed" },
        },
      ],
      totalSize: 1,
    },
  }),
  listGlobalAutomaticTasks: async (
    options: Parameters<typeof SDK.listGlobalAutomaticTasks>[0],
  ) => {
    listQueries(options?.query);
    return {
      data: {
        resources: listState.deleted
          ? []
          : [
              {
                id: "task-1",
                wakerId: "waker-1",
                executorName: "私人助理",
                name: "每日归档",
                trigger: "api",
                enabled: false,
                revision: 3,
                lastRun: { state: "completed" },
                deletionRunCount: 2,
                deletionChatCount: 1,
              },
            ],
        totalSize: listState.deleted ? 0 : 1,
        counts: { total: 1, enabled: 0, scheduled: 0, api: 1 },
      },
    };
  },
  getApiService: async () => {
    detailReads("api");
    return {
      data: {
        ip: "127.0.0.1",
        port: 8431,
        available: apiState.available,
        enabled: true,
        publicBaseUrl: "http://127.0.0.1:8431/api/v1",
      },
    };
  },
  getGlobalAutomaticTask: async () => ({
    data:
      taskKind.value === "partner"
        ? {
            id: "workflow-task",
            wakerId: "waker-1",
            executorName: "私人助理",
            name: "每日归档",
            trigger: "schedule",
            enabled: true,
            instruction: "整理项目文件",
            runtimeId: "codex",
            accountId: "system",
            model: "gpt-6.1-sol",
            permissionLevel: "default",
            workingDirectory: "/Users/example/Projects/需要完整展示的工作目录",
            schedule: {
              kind: "daily",
              hour: 9,
              minute: 0,
              timezone: "Asia/Shanghai",
            },
          }
        : {
            id: "workflow-task",
            wakerId: "waker-1",
            name: "流程验收",
            executorName: "纯计算验收",
            workflowId: "flow-1",
            workflowRevisionPolicy: "current",
            workflowInputContract: {
              fields: [],
              schema: { type: "object", properties: {} },
              example: {},
              exampleValid: true,
            },
            trigger: "api",
            enabled: false,
          },
  }),
  getWorkflow: async () => ({
    data: { definition: { id: "flow-1", title: "纯计算验收" } },
  }),
  listAutomaticRuns: async () => ({
    data: {
      totalSize: 1,
      resources: [
        {
          id: "occurrence-1",
          taskId: "workflow-task",
          wakerId: "waker-1",
          workflowRunId: "frozen-run",
          configuration: { workflowId: "flow-1" },
          source: "manual",
          state: "completed",
          errorCode: runError.code,
        },
      ],
    },
  }),
  listWakers: async () => ({
    data: {
      resources: [
        { id: "waker-1", name: "私人助理" },
        { id: "waker-2", name: "资料助手" },
      ],
      totalSize: 2,
    },
  }),
  listChannels: async () => ({ data: { resources: [], totalSize: 0 } }),
  listRuntimes: async () => {
    detailReads("runtime");
    return { data: { resources: [] } };
  },
  listAiAccounts: async () => {
    detailReads("account");
    return { data: { resources: [] } };
  },
  listProjects: async () => ({ data: { resources: [] } }),
  previewAutomaticSchedule: async () => ({
    data: { nextRuns: [], runsIn24Hours: 0 },
  }),
  setAutomaticTaskEnabled: toggle,
  deleteAutomaticTask: removeTask,
}));

beforeEach(() => {
  toggle.mockReset().mockResolvedValue({ data: {} });
  removeTask.mockReset().mockImplementation(async () => {
    listState.deleted = true;
    return { data: {} };
  });
  listState.deleted = false;
  listQueries.mockReset();
  detailReads.mockClear();
  runError.code = "";
  taskKind.value = "workflow";
  apiState.available = true;
});

function renderWorkflowTask() {
  return render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={["/automatic-tasks/workflow-task"]}>
        <Routes>
          <Route
            path="/automatic-tasks/:taskId"
            element={<AutomaticTaskDetailPage />}
          />
          <Route
            path="/workflows/flow-1/runs/frozen-run"
            element={<h1>已打开固定版本运行</h1>}
          />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("工作流详情保留版本和参数，不展示伙伴专用配置或重复启停状态", async () => {
  renderWorkflowTask();
  expect(
    await screen.findByRole("link", { name: "纯计算验收" }),
  ).toHaveAttribute("href", "/workflows/flow-1");
  expect(screen.getAllByText("已停用")).toHaveLength(1);
  expect(screen.getByText("运行版本")).toBeVisible();
  expect(screen.getByText("工作流输入参数")).toBeVisible();
  for (const label of ["智能体", "账号", "模型", "推理强度", "执行权限"]) {
    expect(screen.queryByText(label)).not.toBeInTheDocument();
  }
  expect(screen.getByRole("button", { name: "编辑任务" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "删除任务" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "立即运行" })).toBeDisabled();
  expect(await screen.findByText("API 已启动")).toBeVisible();
  expect(detailReads).toHaveBeenCalledExactlyOnceWith("api");
});

it("触发配置提供应用级集成指引和任务 ID，不再创建单任务密钥", async () => {
  renderWorkflowTask();
  expect(await screen.findByText("任务 ID")).toBeVisible();
  expect(screen.getByText(/集成 → API/)).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "重新生成密钥" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("任务密钥")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "设置" }),
  ).not.toBeInTheDocument();
  expect(await screen.findByText("API 已启动")).toBeVisible();
  expect(screen.getByText("调用地址")).toBeVisible();
});

it("API 不可用时指向统一集成设置，不再提供任务级服务配置", async () => {
  apiState.available = false;
  renderWorkflowTask();
  expect(
    await screen.findByText(
      "API 不可用，请前往设置 → 集成 → API 检查服务状态。",
    ),
  ).toBeVisible();
  expect(screen.getByText("任务 ID")).toBeVisible();
  expect(screen.getByText("调用地址")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "设置" }),
  ).not.toBeInTheDocument();
});

it("定时伙伴任务保留完整工作范围与实际智能体配置", async () => {
  taskKind.value = "partner";
  renderWorkflowTask();
  await screen.findByRole("heading", { name: "每日归档" });
  expect(screen.getByText("整理项目文件")).toBeVisible();
  expect(
    screen.getByText("/Users/example/Projects/需要完整展示的工作目录"),
  ).toBeVisible();
  expect(screen.getByText("Codex", { selector: "span" })).toBeVisible();
  expect(screen.getByText("gpt-6.1-sol")).toBeVisible();
  expect(screen.getByText("执行权限")).toBeVisible();
  expect(screen.getByText("Asia/Shanghai")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "重新生成密钥" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "立即运行" })).toBeEnabled();
  await waitFor(() =>
    expect(detailReads).toHaveBeenCalledExactlyOnceWith("runtime"),
  );
});

it("工作流自动任务没有 Chat 时仍能打开实际 Run", async () => {
  const user = userEvent.setup();
  renderWorkflowTask();
  const link = await screen.findByRole("link", { name: "查看运行" });
  expect(link).toHaveAttribute("href", "/workflows/flow-1/runs/frozen-run");
  await user.click(link);
  expect(
    await screen.findByRole("heading", { name: "已打开固定版本运行" }),
  ).toBeVisible();
});

it("工作流运行已缺失时不显示失效入口", async () => {
  runError.code = "WorkflowNotFound";
  renderWorkflowTask();
  await screen.findByRole("row", { name: /立即运行.*已完成/ });
  expect(
    screen.queryByRole("link", { name: "查看运行" }),
  ).not.toBeInTheDocument();
});

function renderList(initialEntry = "/automatic-tasks") {
  function CreateForPartner() {
    const navigate = useNavigate();
    return (
      <>
        <button
          onClick={() => navigate("/automatic-tasks?create=1&wakerId=waker-1")}
        >
          为私人助理创建
        </button>
        <button
          onClick={() => navigate("/automatic-tasks?create=1&wakerId=waker-2")}
        >
          为资料助手创建
        </button>
      </>
    );
  }
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={[initialEntry]}>
        <CreateForPartner />
        <Routes>
          <Route path="/automatic-tasks" element={<AutomaticTaskListPage />} />
          <Route path="/automatic-tasks/:taskId" element={<h1>任务详情</h1>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("自动任务搜索合并连续输入，只读取最终关键词", async () => {
  renderList();
  await screen.findByText("每日归档");
  listQueries.mockClear();
  const input = screen.getByRole("searchbox", { name: /搜索任务/ });
  for (const value of ["每", "每日", "每日归档"])
    fireEvent.change(input, { target: { value } });
  expect(listQueries).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(listQueries).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ query: "每日归档", pageNum: 1 }),
    ),
  );
});

it("全局任务表格显示触发方式与最近结果，点击单元格进入详情", async () => {
  const user = userEvent.setup();
  renderList();
  const table = await screen.findByRole("table", { name: "全部任务" });
  const row = within(table).getByRole("row", { name: /每日归档/ });
  expect(
    within(table).getByRole("columnheader", { name: "最近触发" }),
  ).toBeVisible();
  expect(within(row).getByText("已完成")).toBeVisible();
  await user.click(within(row).getByRole("cell", { name: "API" }));
  expect(
    await screen.findByRole("heading", { name: "任务详情" }),
  ).toBeVisible();
});

it("伙伴设置把启停放在菜单中并隐藏查看任务与最近结果", async () => {
  partnerState.enabled = true;
  partnerState.revision = 1;
  toggle.mockImplementation(async ({ body }) => {
    partnerState.enabled = body.enabled;
    partnerState.revision += 1;
    return { data: {} };
  });
  const user = userEvent.setup();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider>
          <PartnerAutomaticTasks
            wakerId="waker-1"
            title="自动任务"
            onBack={() => undefined}
          />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const list = await screen.findByRole("list", { name: "自动任务" });
  expect(within(list).getByText("伙伴日报")).toBeVisible();
  expect(within(list).queryByRole("switch")).not.toBeInTheDocument();
  expect(within(list).queryByText("最近触发")).not.toBeInTheDocument();
  expect(within(list).queryByText("已完成")).not.toBeInTheDocument();

  const actions = within(list).getByRole("button", { name: "伙伴日报的操作" });
  await user.click(actions);
  expect(screen.getByRole("menuitem", { name: "编辑任务" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "立即运行" })).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "删除任务" })).toBeVisible();
  expect(
    screen.queryByRole("menuitem", { name: "查看任务" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("menuitem", { name: "暂停任务" }));

  const path = { wakerId: "waker-1", taskId: "partner-task" };
  expect(toggle).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({ path, body: { enabled: false, revision: 1 } }),
  );
  await user.click(actions);
  await user.click(await screen.findByRole("menuitem", { name: "开启任务" }));
  expect(toggle).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ path, body: { enabled: true, revision: 2 } }),
  );
});

it("已打开列表接收伙伴创建链接后打开表单，关闭后可以为另一伙伴重新打开", async () => {
  const user = userEvent.setup();
  renderList();
  await screen.findByRole("row", { name: /每日归档/ });
  await user.click(screen.getByRole("button", { name: "为私人助理创建" }));
  const first = await screen.findByRole("dialog", { name: "新建自动任务" });
  await waitFor(() =>
    expect(
      within(first).getByRole("combobox", { name: "执行者" }),
    ).toHaveTextContent("私人助理"),
  );
  await user.click(within(first).getByRole("button", { name: "取消" }));
  await waitFor(() =>
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
  );
  await user.click(screen.getByRole("button", { name: "为资料助手创建" }));
  const second = await screen.findByRole("dialog", { name: "新建自动任务" });
  await waitFor(() =>
    expect(
      within(second).getByRole("combobox", { name: "执行者" }),
    ).toHaveTextContent("资料助手"),
  );
});

it("启停开关操作留在列表；聚焦行后用 Enter 进入详情", async () => {
  const user = userEvent.setup();
  renderList();
  const row = await screen.findByRole("row", { name: /每日归档/ });
  await user.click(screen.getByRole("switch", { name: "启停 每日归档" }));
  await waitFor(() => expect(toggle).toHaveBeenCalledTimes(1));
  expect(toggle.mock.calls[0]?.[0]).toMatchObject({
    path: { wakerId: "waker-1", taskId: "task-1" },
    body: { enabled: true, revision: 3 },
  });
  expect(
    screen.queryByRole("heading", { name: "任务详情" }),
  ).not.toBeInTheDocument();
  row.focus();
  await user.keyboard("{Enter}");
  expect(
    await screen.findByRole("heading", { name: "任务详情" }),
  ).toBeVisible();
});

it("行尾菜单始终可用，编辑关闭后焦点回到菜单，删除需要确认", async () => {
  const user = userEvent.setup();
  renderList();
  const menuButton = await screen.findByRole("button", {
    name: "每日归档的操作",
  });
  const row = await screen.findByRole("row", { name: /每日归档/ });
  expect(menuButton).toBeVisible();
  await user.hover(row);
  expect(within(row).getAllByRole("button")).toEqual([menuButton]);

  await user.click(menuButton);
  const menu = screen.getByRole("menu");
  expect(within(menu).getAllByRole("menuitem")).toHaveLength(2);
  await user.click(within(menu).getByRole("menuitem", { name: "编辑任务" }));
  const edit = await screen.findByRole("dialog", { name: "编辑任务" });
  expect(await within(edit).findByDisplayValue("每日归档")).toBeVisible();
  await user.click(within(edit).getByRole("button", { name: "取消" }));
  await waitFor(() => expect(menuButton).toHaveFocus());

  await user.click(menuButton);
  await user.click(screen.getByRole("menuitem", { name: "删除任务" }));
  const confirmation = await screen.findByRole("dialog", {
    name: "删除自动任务",
  });
  expect(confirmation).toHaveAccessibleDescription(
    /2 条运行记录与 1 个关联会话/,
  );
  expect(removeTask).not.toHaveBeenCalled();
  await user.click(
    within(confirmation).getByRole("button", { name: "删除任务" }),
  );
  await waitFor(() =>
    expect(removeTask).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: { taskId: "task-1", wakerId: "waker-1" },
      }),
    ),
  );
  expect(await screen.findByText("还没有自动任务")).toBeVisible();
});

it("任务列表只提供创建入口，API 服务统一在集成设置中管理", async () => {
  renderList();
  await screen.findByRole("row", { name: /每日归档/ });
  expect(screen.getByRole("button", { name: "新建自动任务" })).toBeEnabled();
  expect(
    screen.queryByRole("button", { name: "设置" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("dialog", { name: "API 服务设置" }),
  ).not.toBeInTheDocument();
});

vi.mock("@/shared/api/global-events", () => ({
  registerCoreConnectionRecovery: () => () => {},
  subscribeGlobalEvents: () => () => {},
}));

it("统计卡片与字段同步，组合筛选并重置页码，保留搜索和执行者", async () => {
  const user = userEvent.setup();
  renderList("/automatic-tasks?executorKind=team&search=归档&page=3");
  const overview = screen.getByRole("region", { name: "运行概览" });
  const card = (name: string) => within(overview).getByRole("button", { name });
  await screen.findByRole("row", { name: /每日归档/ });
  expect(card("任务总数")).toHaveAttribute("aria-pressed", "true");
  await user.click(card("已启用"));
  await waitFor(() =>
    expect(listQueries).toHaveBeenLastCalledWith(
      expect.objectContaining({
        enabled: true,
        executorKind: "team",
        query: "归档",
        pageNum: 1,
      }),
    ),
  );
  expect(card("已启用")).toHaveAttribute("aria-pressed", "true");
  expect(card("任务总数")).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("combobox", { name: "启停状态" })).toHaveTextContent(
    "已启用",
  );

  await user.click(card("定时任务"));
  await waitFor(() =>
    expect(listQueries).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, trigger: "schedule" }),
    ),
  );
  expect(card("定时任务")).toHaveAttribute("aria-pressed", "true");
  await user.click(card("API"));
  await waitFor(() =>
    expect(listQueries).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, trigger: "api" }),
    ),
  );
  expect(card("定时任务")).toHaveAttribute("aria-pressed", "false");
  expect(screen.getByRole("combobox", { name: "触发方式" })).toHaveTextContent(
    "API",
  );
  await user.click(card("API"));
  expect(card("API")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("combobox", { name: "触发方式" })).toHaveTextContent(
    "API",
  );
  expect(card("已启用")).toHaveAttribute("aria-pressed", "true");

  await user.click(card("定时任务"));
  await user.click(card("任务总数"));
  await waitFor(() => {
    expect(listQueries.mock.lastCall?.[0].enabled).toBeUndefined();
    expect(listQueries.mock.lastCall?.[0].trigger).toBeUndefined();
  });
  expect(listQueries.mock.lastCall?.[0]).toMatchObject({
    executorKind: "team",
    query: "归档",
    pageNum: 1,
  });
  expect(card("任务总数")).toHaveAttribute("aria-pressed", "true");
});

it("统计卡片从 URL 恢复筛选，键盘再次激活已选卡片保持状态和触发方式", async () => {
  const user = userEvent.setup();
  renderList("/automatic-tasks?trigger=api&status=enabled");
  const overview = screen.getByRole("region", { name: "运行概览" });
  const enabledCard = within(overview).getByRole("button", { name: "已启用" });
  const apiCard = within(overview).getByRole("button", { name: "API" });
  await screen.findByRole("row", { name: /每日归档/ });
  expect(enabledCard).toHaveAttribute("aria-pressed", "true");
  expect(apiCard).toHaveAttribute("aria-pressed", "true");
  enabledCard.focus();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(listQueries.mock.lastCall?.[0].enabled).toBe(true),
  );
  expect(enabledCard).toHaveAttribute("aria-pressed", "true");
  expect(apiCard).toHaveAttribute("aria-pressed", "true");
  expect(listQueries.mock.lastCall?.[0].trigger).toBe("api");
  apiCard.focus();
  await user.keyboard(" ");
  expect(apiCard).toHaveAttribute("aria-pressed", "true");
  expect(listQueries.mock.lastCall?.[0].trigger).toBe("api");
});
