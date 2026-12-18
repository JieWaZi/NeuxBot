import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TaskFormDialog } from "./task-dialogs";
import { KnowledgeMaintenanceScheduleDialog } from "./knowledge-maintenance-schedule-dialog";
import { ApiError } from "@/shared/api/errors";
import type * as AutomaticTaskSDK from "@/shared/api/generated/sdk.gen";
import "@/shared/i18n";

const { create, update, selectDirectory, listProjects } = vi.hoisted(() => ({
  create: vi.fn(),
  update: vi.fn(),
  selectDirectory: vi.fn(),
  listProjects: vi.fn(),
}));
vi.mock("@/shared/platform", () => ({ selectDirectory }));
vi.mock("@/shared/api/generated/sdk.gen", async (original) => ({
  ...(await original<typeof AutomaticTaskSDK>()),
  createAutomaticTask: create,
  updateAutomaticTask: update,
  listWakers: async () => ({
    data: {
      resources: [
        { id: "waker-1", name: "私人助理" },
        { id: "waker-2", name: "资料助手" },
      ],
      totalSize: 2,
    },
  }),
  listChannels: async () => ({
    data: {
      resources: [
        {
          channel: { id: "team-1", name: "资料团队", leadWakerId: "waker-2" },
          members: [
            {
              waker: { id: "waker-1", name: "私人助理" },
              runtimeId: "codex",
              accountId: "system",
              model: "model-1",
              reasoning: "high",
              permissionLevel: "default",
            },
            {
              waker: { id: "waker-2", name: "资料助手" },
              runtimeId: "codex",
              accountId: "system",
              model: "model-1",
              reasoning: "high",
              permissionLevel: "full-access",
            },
          ],
        },
      ],
      totalSize: 1,
    },
  }),
  listRuntimes: async () => ({
    data: {
      resources: [
        {
          id: "codex",
          name: "Codex",
          baseRuntimeId: "codex",
          installed: true,
          enabled: true,
          state: "ready",
          isDefault: true,
          defaultModel: "model-1",
          defaultReasoning: "high",
          models: [
            {
              id: "model-1",
              name: "模型一",
              permissionLevels: ["default", "auto", "full-access"],
              reasoningOptions: [
                { id: "low", name: "Low" },
                { id: "high", name: "High" },
              ],
            },
          ],
        },
        {
          id: "claude",
          name: "Claude",
          baseRuntimeId: "claude",
          installed: true,
          enabled: true,
          state: "ready",
        },
      ],
    },
  }),
  getRuntimeModelCatalog: async (options?: {
    query?: { accountId?: string };
  }) => ({
    data: {
      runtimeId: "codex",
      accountId: options?.query?.accountId || "system",
      state: "fresh",
      defaultModel: "model-1",
      models: [
        {
          id: "model-1",
          name: "模型一",
          permissionLevels: ["default", "auto", "full-access"],
          reasoningOptions: [
            { id: "low", name: "Low" },
            { id: "high", name: "High" },
          ],
        },
      ],
    },
  }),
  listAiAccounts: async () => ({
    data: {
      resources: [
        {
          id: "managed",
          name: "测试账号",
          runtimeId: "codex",
          enabled: true,
          hasCredential: true,
          authMode: "api-key",
          endpoint: { protocol: "openai-responses" },
          selectedModels: ["model-1"],
        },
      ],
    },
  }),
  listProjects,
  listAutomaticEventSources: async () => ({
    data: {
      resources: [
        {
          id: "github_pull_requests",
          mode: "poll",
          fields: ["repository", "kinds", "excludeDrafts"],
          kinds: ["pull_opened", "pull_reviewed"],
        },
      ],
    },
  }),
  previewAutomaticSchedule: async () => ({
    data: { nextRuns: [Date.now() + 60000], runsIn24Hours: 1 },
  }),
}));

beforeEach(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom 的 RAF 时间原点与 Vitest 全局 performance 不同，滚轮动画需同一时钟。
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) =>
    window.clearTimeout(id),
  );
  create.mockReset().mockResolvedValue({ data: { taskId: "task-1" } });
  update.mockReset().mockResolvedValue({ data: { taskId: "task-1" } });
  selectDirectory.mockReset().mockResolvedValue("/workspace/authorized");
  listProjects
    .mockReset()
    .mockResolvedValue({ data: { resources: [], totalSize: 0 } });
});

afterEach(() => vi.unstubAllGlobals());

it("自动任务可以选择全局目录第 101 个项目", async () => {
  const user = userEvent.setup();
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: `project-${index + 1}`,
    name: `工作区项目 ${index + 1}`,
    available: true,
  }));
  listProjects.mockImplementation(async ({ query }) => {
    const { pageNum, pageSize } = query;
    return {
      data: {
        resources: rows.slice((pageNum - 1) * pageSize, pageNum * pageSize),
        pageNum,
        pageSize,
        totalSize: rows.length,
      },
    };
  });
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  fireEvent.change(await screen.findByLabelText("任务名称"), {
    target: { value: "第 101 个项目交办" },
  });
  fireEvent.change(screen.getByLabelText("执行指令"), {
    target: { value: "汇总进度" },
  });
  await user.click(screen.getByRole("radio", { name: "API" }));
  const projectPicker = screen.getByRole("combobox", { name: "伙伴项目" });
  fireEvent.keyDown(projectPicker, { key: "ArrowDown" });
  const lastProject = await screen.findByRole("option", {
    name: "工作区项目 101",
  });
  fireEvent.keyDown(lastProject, { key: "Enter" });
  expect(screen.getByRole("combobox", { name: "伙伴项目" })).toHaveTextContent(
    "工作区项目 101",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ projectId: "project-101" }),
      }),
    ),
  );
});

it("新建和编辑共用紧凑调度控件，展开下次运行才显示说明", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  expect(screen.queryByRole("radio", { name: "事件" })).not.toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "定时" })).toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "运行频率" })).toHaveTextContent(
    "每天",
  );
  expect(screen.getByRole("combobox", { name: "时区" })).toHaveTextContent(
    "Asia/Shanghai",
  );
  expect(screen.queryByText("调度类型")).not.toBeInTheDocument();
  expect(screen.queryByText(/应用需要保持运行/)).not.toBeInTheDocument();
  await user.click(await screen.findByRole("button", { name: /下次运行/ }));
  expect(screen.getByText(/应用需要保持运行/)).toBeVisible();
  await user.click(screen.getByRole("radio", { name: "伙伴" }));
  expect(screen.getByRole("combobox", { name: "执行者" })).toHaveTextContent(
    "私人助理",
  );
  await user.click(screen.getByRole("radio", { name: "API" }));
  expect(
    screen.queryByRole("combobox", { name: "运行频率" }),
  ).not.toBeInTheDocument();
});

it("知识库周期入口预填每周维护计划且保存前不创建任务", async () => {
  const user = userEvent.setup();
  const closed = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <KnowledgeMaintenanceScheduleDialog
        open
        onOpenChange={closed}
        libraryId="kb-selected"
        libraryName="华为知识库"
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  expect(await screen.findByLabelText("任务名称")).toHaveValue(
    "华为知识库 · 定期整理",
  );
  expect(create).not.toHaveBeenCalled();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    path: { wakerId: "7387cbf3f0d842c58d89e274f298216a" },
    body: {
      trigger: "schedule",
      enabled: true,
      knowledge: { knowledgeBaseId: "kb-selected", operation: "maintain" },
      schedule: {
        kind: "weekly",
        timezone: "Asia/Shanghai",
        weekday: 1,
        hour: 9,
        minute: 0,
      },
    },
  });
  expect(closed).toHaveBeenCalledWith(false);
});

it("周期 Wiki 维护只保存当前库授权并禁止切换执行目标和目录", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
        initialConfiguration={{
          name: "华为知识库 · 定期整理",
          instruction: "核查并维护现有 Wiki，保留来源和有效内容。",
          knowledge: {
            backend: "local",
            connectionId: "local",
            knowledgeBaseId: "kb-huawei",
            operation: "maintain",
          },
          schedule: {
            kind: "weekly",
            timezone: "Asia/Shanghai",
            weekday: 1,
            hour: 9,
            minute: 0,
          },
        }}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  expect(await screen.findByLabelText("任务名称")).toHaveValue(
    "华为知识库 · 定期整理",
  );
  expect(screen.queryByRole("radio", { name: "团队" })).not.toBeInTheDocument();
  expect(
    screen.queryByRole("radio", { name: "工作流" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "本地目录" }),
  ).not.toBeInTheDocument();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    path: { wakerId: "waker-1" },
    body: {
      targetKind: "waker",
      knowledge: {
        backend: "local",
        connectionId: "local",
        knowledgeBaseId: "kb-huawei",
        operation: "maintain",
      },
      schedule: {
        kind: "weekly",
        timezone: "Asia/Shanghai",
        weekday: 1,
        hour: 9,
        minute: 0,
      },
      projectId: "",
      workingDirectory: "",
      workspaceReadOnly: true,
    },
  });
});

it("编辑已有 Wiki 维护计划保留原库授权而不退化为普通聊天任务", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
        task={{
          id: "task-maintenance",
          revision: 2,
          wakerId: "waker-1",
          name: "维护计划",
          instruction: "维护现有知识",
          runtimeId: "codex",
          trigger: "schedule",
          schedule: { kind: "weekly", weekday: 1, hour: 9, minute: 0 },
          knowledge: {
            backend: "local",
            connectionId: "local",
            knowledgeBaseId: "kb-original",
            operation: "maintain",
          },
        }}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0]?.[0].body.knowledge).toEqual({
    backend: "local",
    connectionId: "local",
    knowledgeBaseId: "kb-original",
    operation: "maintain",
  });
});

it("新建 API 任务冻结智能体、模型、账号和授权目录，并提供集成 Key 指引", async () => {
  const user = userEvent.setup();
  const saved = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={saved}
      />
    </QueryClientProvider>,
  );
  const shell = screen.getByRole("dialog", { name: "新建自动任务" });
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  expect(screen.getByRole("dialog", { name: "新建自动任务" })).toBe(shell);
  await user.type(await screen.findByLabelText("任务名称"), "每日归档");
  await user.type(screen.getByLabelText("执行指令"), "整理项目资料");
  await user.click(screen.getByRole("radio", { name: "API" }));
  await user.click(screen.getByRole("radio", { name: "本地目录" }));
  await user.click(screen.getByRole("button", { name: "本地目录" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "本地目录" })).toHaveTextContent(
      "/workspace/authorized",
    ),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    path: { wakerId: "waker-1" },
    body: {
      name: "每日归档",
      instruction: "整理项目资料",
      trigger: "api",
      runtimeId: "codex",
      model: "model-1",
      reasoning: "high",
      accountId: "system",
      permissionLevel: "default",
      enabled: true,
      projectId: "",
      workingDirectory: "/workspace/authorized",
    },
  });
  await waitFor(() =>
    expect(saved).toHaveBeenCalledWith({
      taskId: "task-1",
    }),
  );
});

it("编辑保留启停、执行配置和编辑版本，保存失败时保留草稿以便重试", async () => {
  update.mockRejectedValueOnce(
    new ApiError("配置已变化", "AutomaticTaskRevisionConflict", 409),
  );
  const user = userEvent.setup();
  const saved = vi.fn();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={saved}
        task={{
          id: "task-1",
          name: "旧名称",
          instruction: "已有指令",
          trigger: "api",
          revision: 7,
          runtimeId: "codex",
          accountId: "system",
          model: "model-1",
          reasoning: "high",
          fast: false,
          permissionLevel: "auto",
          workingDirectory: "/workspace/authorized",
          enabled: false,
        }}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  await user.clear(screen.getByLabelText("任务名称"));
  await user.type(await screen.findByLabelText("任务名称"), "新名称");
  await user.click(screen.getByRole("button", { name: "使用会话临时目录" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("配置已变化");
  expect(screen.getByLabelText("任务名称")).toHaveValue("新名称");
  expect(saved).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(saved).toHaveBeenCalledWith({ taskId: "task-1" }));
  expect(update.mock.calls[1]?.[0]).toMatchObject({
    path: { wakerId: "waker-1", taskId: "task-1" },
    body: {
      revision: 7,
      name: "新名称",
      enabled: false,
      permissionLevel: "auto",
      instruction: "已有指令",
      model: "model-1",
      reasoning: "high",
      fast: false,
      workingDirectory: "",
    },
  });
});

it("从统一面板选择默认模型、推理和权限，并保存同一份执行配置", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
        task={{
          id: "task-1",
          name: "资料整理",
          instruction: "整理项目资料",
          trigger: "api",
          revision: 3,
          runtimeId: "codex",
          accountId: "system",
          model: "model-1",
          reasoning: "high",
          permissionLevel: "default",
          workingDirectory: "/workspace/authorized",
          enabled: false,
        }}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  expect(screen.getByLabelText("执行指令")).toHaveAttribute("rows", "3");
  expect(screen.queryByTestId("composer-runtime-control")).toBeNull();
  const model = await screen.findByRole("button", { name: /^模型一/ });
  await user.click(model);
  expect(screen.queryByRole("slider")).toBeNull();
  await user.click(screen.getByRole("radio", { name: "默认模型" }));
  await user.click(screen.getByRole("combobox", { name: "选择强度" }));
  await user.click(screen.getByRole("option", { name: "高" }));
  await user.keyboard("{Escape}");
  await user.click(screen.getByTestId("composer-permission-control"));
  await user.click(screen.getByRole("option", { name: /^完全访问/ }));
  expect(screen.getByLabelText("执行指令")).toHaveValue("整理项目资料");
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0]?.[0]).toMatchObject({
    body: {
      model: "",
      reasoning: "high",
      permissionLevel: "full-access",
      instruction: "整理项目资料",
    },
  });
});

it("定时表单在一次性与定期之间切换，并将运行时间保存为小时和分钟", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
        task={{
          id: "task-1",
          name: "每日归档",
          instruction: "整理项目资料",
          trigger: "schedule",
          revision: 3,
          runtimeId: "codex",
          accountId: "system",
          model: "model-1",
          reasoning: "high",
          permissionLevel: "default",
          workingDirectory: "/workspace/authorized",
          enabled: true,
          schedule: {
            kind: "daily",
            hour: 9,
            minute: 0,
            dayOfMonth: 0,
          },
        }}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");

  expect(screen.getByRole("combobox", { name: "时区" })).toHaveTextContent(
    "Asia/Shanghai",
  );
  expect(screen.queryByText("调度类型")).not.toBeInTheDocument();
  await user.click(screen.getByRole("combobox", { name: "运行频率" }));
  await user.click(screen.getByRole("option", { name: "每月" }));
  expect(screen.getByRole("spinbutton", { name: "每月日期" })).toHaveValue(1);
  await user.click(screen.getByRole("combobox", { name: "运行频率" }));
  await user.click(screen.getByRole("option", { name: "自定义 Cron" }));
  expect(screen.getByRole("textbox", { name: "Cron 表达式" })).toHaveValue(
    "0 9 * * *",
  );
  await user.click(screen.getByRole("combobox", { name: "运行频率" }));
  await user.click(screen.getByRole("option", { name: "一次性" }));
  expect(screen.getByRole("button", { name: "运行日期" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "运行时间" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  await user.click(screen.getByRole("combobox", { name: "运行频率" }));
  await user.click(screen.getByRole("option", { name: "每天" }));
  expect(screen.getByRole("button", { name: "运行时间" })).toHaveTextContent(
    "09:00",
  );
  await user.click(screen.getByRole("button", { name: "运行时间" }));
  screen.getByRole("spinbutton", { name: "小时" }).focus();
  await user.keyboard("13");
  await waitFor(
    () =>
      expect(screen.getByRole("spinbutton", { name: "小时" })).toHaveAttribute(
        "aria-valuenow",
        "13",
      ),
    { timeout: 5000 },
  );
  screen.getByRole("spinbutton", { name: "分钟" }).focus();
  await user.keyboard("45");
  await waitFor(
    () =>
      expect(screen.getByRole("spinbutton", { name: "分钟" })).toHaveAttribute(
        "aria-valuenow",
        "45",
      ),
    { timeout: 5000 },
  );
  await user.click(screen.getByRole("button", { name: "完成" }));
  expect(screen.getByRole("button", { name: "运行时间" })).toHaveTextContent(
    "13:45",
  );
  expect(screen.getByRole("combobox", { name: "时区" })).toHaveAttribute(
    "aria-required",
    "false",
  );
  await user.click(screen.getByRole("combobox", { name: "时区" }));
  await user.type(
    screen.getByRole("searchbox", { name: "搜索时区…" }),
    "tokyo",
  );
  await user.keyboard("{ArrowDown}{Enter}");
  expect(screen.getByRole("combobox", { name: "时区" })).toHaveTextContent(
    "Asia/Tokyo",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0]?.[0]).toMatchObject({
    body: {
      revision: 3,
      trigger: "schedule",
      schedule: {
        kind: "daily",
        hour: 13,
        minute: 45,
        timezone: "Asia/Tokyo",
      },
    },
  });
});

it("全局新建选择团队；默认继承成员设置且不创建覆盖", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog open onOpenChange={vi.fn()} onSaved={vi.fn()} />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  await user.type(await screen.findByLabelText("任务名称"), "团队归档");
  await user.click(screen.getByRole("radio", { name: "团队" }));
  await waitFor(() =>
    expect(screen.getByRole("combobox", { name: "执行者" })).toBeEnabled(),
  );
  screen.getByRole("combobox", { name: "执行者" }).focus();
  await user.keyboard("{ArrowDown}");
  await screen.findByRole("option", { name: /资料团队/ });
  await user.keyboard("{Enter}");
  expect(
    await screen.findByText(
      "默认沿用团队设置；自定义成员配置只用于这个自动任务。",
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("combobox", { name: "智能体" }),
  ).not.toBeInTheDocument();
  expect(screen.getByTestId("composer-model-control")).toBeVisible();
  expect(screen.getByRole("button", { name: "配置成员" })).toHaveTextContent(
    "资料助手",
  );
  expect(screen.getByText("完全访问")).toBeVisible();
  await user.type(screen.getByLabelText("执行指令"), "整理团队资料");
  await user.click(screen.getByRole("radio", { name: "API" }));
  await user.click(screen.getByRole("radio", { name: "本地目录" }));
  await user.click(screen.getByRole("button", { name: "本地目录" }));
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    path: { wakerId: "waker-2" },
    body: {
      channelId: "team-1",
      memberConfigs: [],
      executorWakerId: "",
      runtimeId: "",
      model: "",
      reasoning: "",
      accountId: "system",
      permissionLevel: "default",
      workingDirectory: "/workspace/authorized",
    },
  });
});

it("编辑团队任务可切换成员自定义配置并分别恢复团队设置", async () => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
        task={{
          id: "task-1",
          wakerId: "waker-2",
          channelId: "team-1",
          name: "团队归档",
          instruction: "整理资料",
          trigger: "api",
          enabled: false,
          revision: 4,
          workingDirectory: "/workspace/authorized",
          memberConfigs: [
            {
              wakerId: "waker-1",
              runtimeId: "codex",
              accountId: "system",
              model: "",
              reasoning: "",
              permissionLevel: "auto",
            },
          ],
        }}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  await waitFor(
    () => expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
    { timeout: 5000 },
  );
  // 默认显示负责人，编辑另一位成员不会改变负责人配置。
  await user.click(screen.getByRole("button", { name: "配置成员" }));
  await user.click(
    await screen.findByRole("menuitemradio", { name: /私人助理/ }),
  );
  expect(screen.getByTestId("composer-model-control")).toHaveTextContent(
    "默认模型",
  );
  expect(screen.getByRole("button", { name: /自动审批/ })).toBeVisible();
  await user.click(screen.getByTestId("composer-model-control"));
  await user.click(await screen.findByRole("radio", { name: "模型一" }));
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "配置成员" }));
  await user.click(
    await screen.findByRole("menuitemradio", { name: /资料助手/ }),
  );
  expect(screen.getByTestId("composer-model-control")).toHaveTextContent(
    "模型一",
  );
  expect(screen.getByRole("button", { name: /完全访问/ })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "配置成员" }));
  await user.click(
    await screen.findByRole("menuitemradio", { name: /私人助理/ }),
  );
  expect(screen.getByTestId("composer-model-control")).toHaveTextContent(
    "模型一",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0]?.[0]).toMatchObject({
    body: {
      memberConfigs: [
        {
          wakerId: "waker-1",
          runtimeId: "codex",
          accountId: "system",
          model: "model-1",
          reasoning: "",
          permissionLevel: "auto",
        },
      ],
    },
  });
  // 保存回调不关闭此测试弹窗，继续验证恢复继承后清空覆盖。
  await user.click(screen.getByRole("button", { name: "配置成员" }));
  await user.click(
    await screen.findByRole("menuitem", { name: "沿用团队设置" }),
  );
  expect(screen.getByRole("button", { name: /默认权限/ })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1]?.[0]).toMatchObject({
    body: { memberConfigs: [] },
  });
});

it.each(["project", "directory"])(
  "%s 未选择工作范围时允许保存并交给会话临时目录",
  async (scope) => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TaskFormDialog
          open
          wakerId="waker-1"
          onOpenChange={vi.fn()}
          onSaved={vi.fn()}
        />
      </QueryClientProvider>,
    );
    await vi.dynamicImportSettled();
    await screen.findByLabelText("任务名称");
    await user.type(await screen.findByLabelText("任务名称"), "临时目录任务");
    await user.type(screen.getByLabelText("执行指令"), "整理会话资料");
    await user.click(screen.getByRole("radio", { name: "API" }));
    if (scope === "directory") {
      await user.click(screen.getByRole("radio", { name: "本地目录" }));
    }
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
    );
    expect(
      screen.getByLabelText(scope === "project" ? "伙伴项目" : "本地目录"),
    ).not.toHaveAttribute("aria-required", "true");
    await user.click(screen.getByRole("button", { name: "保存" }));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const body = create.mock.calls[0]?.[0].body;
    expect(body.projectId || "").toBe("");
    expect(body.workingDirectory || "").toBe("");
  },
);

it.each(
  [true, false].flatMap((fast) =>
    ["runtime", "account", "model"].map((kind) => ({ fast, kind })),
  ),
)("修改 $kind 清除已保存 Fast=$fast", async ({ fast, kind }) => {
  const user = userEvent.setup();
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TaskFormDialog
        open
        wakerId="waker-1"
        onOpenChange={vi.fn()}
        onSaved={vi.fn()}
        task={{
          id: "task-1",
          name: "既有任务",
          instruction: "继续",
          trigger: "api",
          revision: 1,
          runtimeId: "codex",
          accountId: "system",
          model: "model-1",
          fast,
          permissionLevel: "default",
          enabled: true,
        }}
      />
    </QueryClientProvider>,
  );
  await vi.dynamicImportSettled();
  await screen.findByLabelText("任务名称");
  await user.click(await screen.findByTestId("composer-model-control"));
  if (kind === "runtime") {
    await user.click(screen.getByRole("button", { name: /Claude/ }));
  } else if (kind === "account") {
    await user.click(screen.getByRole("combobox", { name: "账号" }));
    await user.click(screen.getByRole("option", { name: "测试账号" }));
  }
  await user.click(screen.getByRole("radio", { name: "默认模型" }));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "保存" })).toBeEnabled(),
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
  expect(update.mock.calls[0]?.[0].body).toMatchObject({
    runtimeId: kind === "runtime" ? "claude" : "codex",
    accountId: kind === "account" ? "managed" : "system",
    model: "",
  });
  expect(update.mock.calls[0]?.[0].body.fast).toBeUndefined();
});
