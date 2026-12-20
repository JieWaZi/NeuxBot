import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type * as SDK from "@/shared/api/generated/sdk.gen";
import "@/shared/i18n";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { AutomaticTaskPage } from "./automatic-task-page";
import { PartnerAutomaticTasks } from "../components/partner-automatic-tasks";
import { AutomaticTaskDetailPage } from "./automatic-task-detail-page";

const { calendar, partner, team, detail, history } = vi.hoisted(() => ({
  calendar: vi.fn(),
  partner: vi.fn(),
  team: vi.fn(),
  detail: vi.fn(),
  history: vi.fn(),
}));

vi.mock("@/shared/api/generated/sdk.gen", async (original) => ({
  ...(await original<typeof SDK>()),
  getAutomaticTaskCalendar: calendar,
  listAutomaticTasks: partner,
  listTeamAutomaticTasks: team,
  getGlobalAutomaticTask: detail,
  listAutomaticRuns: history,
}));
vi.mock("@/modules/chat", () => ({
  RouteWorkbench: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../components/task-form-dialog", () => ({ TaskForm: () => null }));
vi.mock("@/shared/api/use-query-events", () => ({ useQueryEvents: () => {} }));
vi.mock("@/shared/api/run-viewing", () => ({ useRunViewing: () => ({}) }));
vi.mock("@/shared/ui/scene-breadcrumbs", () => ({
  SceneBreadcrumbs: () => null,
}));

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => {
  vi.unstubAllGlobals();
});
beforeEach(() => {
  for (const fn of [calendar, partner, team, history]) {
    fn.mockReset().mockResolvedValue({ data: { resources: [], totalSize: 0 } });
  }
  detail.mockReset().mockResolvedValue({
    data: {
      id: "task-a",
      name: "日报",
      wakerId: "owner",
      trigger: "api",
      enabled: false,
    },
  });
});

function show(content: ReactNode, url = "/automatic-tasks") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <MemoryRouter initialEntries={[url]}>{content}</MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return client;
}

function showDetail(params = "") {
  show(
    <Routes>
      <Route
        path="/automatic-tasks/:taskId"
        element={<AutomaticTaskDetailPage />}
      />
    </Routes>,
    `/automatic-tasks/task-a${params}`,
  );
}

it("没有任务时保留活动、工具栏和可翻页的空日历，页头新建按钮能打开任务表单", async () => {
  const user = userEvent.setup();
  show(<AutomaticTaskPage />);
  await act(async () => vi.dynamicImportSettled());
  expect(await screen.findByRole("button", { name: "下一时段" })).toBeEnabled();
  expect(screen.getByRole("heading", { name: "自动任务" })).toBeVisible();
  const create = screen.getByRole("button", { name: "新建自动任务" });
  expect(create.closest("header")).not.toBeNull();
  expect(screen.getByText("任务活动")).toBeVisible();
  expect(screen.getByLabelText("搜索任务…")).toBeVisible();
  expect(screen.getByRole("button", { name: "筛选" })).toBeEnabled();
  expect(screen.getByRole("group", { name: "选择日期" })).toBeVisible();
  expect(screen.queryByText(/还没有自动任务/)).toBeNull();
  expect(screen.queryByText("没有匹配的任务")).toBeNull();
  expect(screen.queryByText("这段时间没有触发记录或排期")).toBeNull();
  expect(document.querySelector("[data-illustrated]")).toBeNull();
  await user.click(create);
  expect(
    await screen.findByRole("dialog", { name: "新建自动任务" }),
  ).toBeVisible();
});

it.each([
  ["week", 7, "12月21日"],
  ["day", 1, "12月15日"],
] as const)(
  "没有任务时 %s 视图仍显示各天时间格且能前后翻页",
  async (period, columns, next) => {
    const user = userEvent.setup();
    show(
      <AutomaticTaskPage />,
      `/automatic-tasks?date=2026-12-14&period=${period}`,
    );
    const assertGrid = async (date: string) => {
      await screen.findByRole("region", { name: new RegExp(date) });
      const days = screen.getAllByRole("region", { name: /12月\d+日/ });
      expect(days).toHaveLength(columns);
      for (const day of days) {
        expect(day.querySelectorAll(".ui-calc__line")).toHaveLength(24);
        expect(day.querySelector("button")).toBeNull();
      }
      expect(document.querySelector("[data-illustrated]")).toBeNull();
    };
    await assertGrid("12月14日");
    await user.click(screen.getByRole("button", { name: "下一时段" }));
    await assertGrid(next);
    await user.click(screen.getByRole("button", { name: "上一时段" }));
    await assertGrid("12月14日");
  },
);

it.each(["?search=absent", "?status=disabled", "?channelId=team-a"])(
  "筛选无结果时仅提示一行，保留任务活动和日历 %s",
  async (params) => {
    const title = "没有匹配的任务";
    show(<AutomaticTaskPage />, `/automatic-tasks${params}`);
    expect(screen.queryByText(title)).toBeNull();
    expect(await screen.findByText(title)).toHaveAttribute("role", "status");
    expect(document.querySelector("[data-illustrated]")).toBeNull();
    expect(screen.getByText("任务活动")).toBeVisible();
    expect(screen.getByRole("button", { name: "下一时段" })).toBeEnabled();
    expect(screen.queryByText("这段时间没有触发记录或排期")).toBeNull();
    expect(screen.getByRole("button", { name: /^筛选(?: 1)?$/ })).toBeEnabled();
  },
);

it("日历读取失败时保留页头操作与重试，不展示无匹配提示", async () => {
  calendar.mockRejectedValue(new Error("offline"));
  show(<AutomaticTaskPage />);
  await screen.findAllByRole("alert");
  expect(screen.queryByText(/还没有自动任务/)).toBeNull();
  expect(screen.queryByText("没有匹配的任务")).toBeNull();
  expect(screen.getByRole("button", { name: "新建自动任务" })).toBeEnabled();
});

it("已有任务但当前时段无排期时保留日历和日期导航", async () => {
  calendar.mockResolvedValue({
    data: {
      resources: [{ taskId: "task-a", name: "日报", runs: [], planned: [] }],
    },
  });
  show(<AutomaticTaskPage />);
  expect(await screen.findByText("这段时间没有触发记录或排期")).toBeVisible();
  expect(screen.getByRole("group", { name: "选择日期" })).toBeVisible();
  expect(screen.getByText("任务活动")).toBeVisible();
  expect(
    screen.getByRole("button", { name: "新建自动任务" }).closest("header"),
  ).not.toBeNull();
  expect(screen.getByRole("button", { name: "下一时段" })).toBeEnabled();
  expect(screen.queryByText(/还没有自动任务/)).toBeNull();
});

it("所选日期返回空列表，活动窗口仍有运行记录时保留活动入口", async () => {
  calendar
    .mockResolvedValueOnce({ data: { resources: [] } })
    .mockResolvedValueOnce({
      data: {
        resources: [
          { taskId: "daily", name: "日报", runs: [Date.now() - 60_000] },
        ],
      },
    });
  show(<AutomaticTaskPage />, "/automatic-tasks?period=day");
  expect(await screen.findByRole("button", { name: /^日报 · / })).toBeEnabled();
  expect(screen.getByRole("group", { name: "选择日期" })).toBeVisible();
  expect(screen.queryByText(/还没有自动任务/)).toBeNull();
});

it("搜索输入有焦点时收到空列表保留原编辑框", async () => {
  const user = userEvent.setup();
  let complete: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    complete = resolve;
  });
  calendar.mockImplementation(async () => {
    await pending;
    return { data: { resources: [] } };
  });
  show(<AutomaticTaskPage />);
  const input = await screen.findByLabelText("搜索任务…");
  await user.click(input);
  complete?.();
  await screen.findByText("任务活动");
  expect(input).toHaveFocus();
  expect(screen.queryByText(/还没有自动任务/)).toBeNull();
  await user.click(screen.getByRole("heading", { name: "自动任务" }));
  expect(input).toBeVisible();
  expect(screen.getByRole("button", { name: "下一时段" })).toBeEnabled();
});

it("部分排期无法载入时不将日历标为没有任务", async () => {
  calendar.mockResolvedValue({ data: { resources: [], partial: true } });
  show(<AutomaticTaskPage />);
  expect(
    await screen.findByText("排期显示不完整，请缩小时间范围或筛选任务。"),
  ).toBeVisible();
  expect(screen.queryByText(/还没有自动任务/)).toBeNull();
});

it.each([undefined, "team-a"])(
  "伙伴和团队的任务侧栏保留唯一创建入口和搜索 %s",
  async (channelId) => {
    const user = userEvent.setup();
    show(
      <PartnerAutomaticTasks
        wakerId="owner"
        channelId={channelId}
        title="自动任务"
        onBack={vi.fn()}
      />,
    );
    const title = channelId
      ? "这个团队还没有自动任务。"
      : "这个伙伴还没有自动任务。";
    expect(await screen.findByText(title)).toBeVisible();
    const clock = '[data-illustrated="compact"] [data-art="automatic-tasks"]';
    expect(document.querySelector(clock)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "新建自动任务" })).toBeEnabled();
    expect(channelId ? partner : team).not.toHaveBeenCalled();
    const input = screen.getByLabelText("搜索任务…");
    await user.type(input, "日报");
    await user.tab();
    expect(await screen.findByText("没有匹配的任务")).toBeVisible();
    expect(document.querySelector(clock)).toBeNull();
    expect(document.querySelector('[data-art="search"]')).toBeInTheDocument();
    expect(screen.queryByText(/还没有自动任务/)).toBeNull();
    await user.clear(input);
    await user.tab();
    expect(await screen.findByText(title)).toBeVisible();
    expect(document.querySelector(clock)).toBeInTheDocument();
    expect(document.querySelector('[data-art="search"]')).toBeNull();
  },
);

it.each([
  { channelId: undefined, remaining: 20 },
  { channelId: "team-a", remaining: 0 },
])(
  "侧栏刷新后从 21 条减至 $remaining 条时返回有效页",
  async ({ channelId, remaining }) => {
    const user = userEvent.setup();
    const list = channelId ? team : partner;
    let totalSize = 21;
    list.mockImplementation(({ query: { pageNum, pageSize } }) => {
      const offset = (pageNum - 1) * pageSize;
      const resources = Array.from(
        { length: Math.min(pageSize, totalSize - offset) },
        (_, index) => ({
          id: String(offset + index + 1),
          name: `任务 ${offset + index + 1}`,
          wakerId: "owner",
          trigger: "api",
        }),
      );
      return { data: { resources, totalSize } };
    });
    const client = show(
      <PartnerAutomaticTasks
        wakerId="owner"
        channelId={channelId}
        title="自动任务"
        onBack={vi.fn()}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "下一页" }));
    expect(await screen.findByText("任务 21")).toBeVisible();
    totalSize = remaining;
    await act(async () => client.invalidateQueries());
    await waitFor(() =>
      expect(list).toHaveBeenLastCalledWith(
        expect.objectContaining({
          query: expect.objectContaining({ pageNum: 1 }),
        }),
      ),
    );
    expect(
      await screen.findByText(
        remaining ? "任务 20" : "这个团队还没有自动任务。",
      ),
    ).toBeVisible();
    expect(screen.queryByText("没有匹配的任务")).toBeNull();
    expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
  },
);

it("侧栏读取失败时保留重试，恢复后才展示空状态", async () => {
  partner.mockRejectedValueOnce(new Error("offline"));
  show(
    <PartnerAutomaticTasks wakerId="owner" title="自动任务" onBack={vi.fn()} />,
  );
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText(/还没有自动任务/)).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("这个伙伴还没有自动任务。")).toBeVisible();
});

it("首次运行前仅显示历史提示，已停用任务仍不可运行", async () => {
  showDetail();
  expect(await screen.findByText("还没有运行记录")).toHaveAttribute(
    "role",
    "status",
  );
  expect(document.querySelector("[data-illustrated]")).toBeNull();
  expect(screen.getByRole("button", { name: "立即运行" })).toBeDisabled();
});

it("运行历史有记录时保留原列表及漏跑摘要", async () => {
  detail.mockResolvedValue({
    data: {
      id: "task-a",
      wakerId: "owner",
      name: "日报",
      enabled: false,
      trigger: "schedule",
      missedCount: 2,
    },
  });
  history.mockResolvedValue({
    data: {
      resources: [
        {
          id: "run-a",
          source: "schedule",
          state: "succeeded",
          createdAt: 1700000000000,
        },
      ],
      totalSize: 1,
    },
  });
  showDetail();
  expect(await screen.findByRole("list", { name: "运行历史" })).toBeVisible();
  expect(screen.getByText("错过 2 次")).toBeVisible();
  expect(screen.queryByText("还没有运行记录")).toBeNull();
});

it("运行历史读取失败不冒充空历史，重试后保留当前页码语义", async () => {
  history.mockRejectedValueOnce(new Error("offline"));
  showDetail("?historyPage=2");
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("此页没有运行记录")).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(await screen.findByText("此页没有运行记录")).toBeVisible();
  expect(screen.queryByText("还没有运行记录")).toBeNull();
  await waitFor(() =>
    expect(history).toHaveBeenLastCalledWith(
      expect.objectContaining({ query: { pageNum: 2, pageSize: 5 } }),
    ),
  );
});
