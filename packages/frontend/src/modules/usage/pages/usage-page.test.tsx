import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";

import type { GetUsageSummaryResponse } from "@/shared/api/generated/types.gen";
import { ApiError } from "@/shared/api/errors";
import { UsagePage } from "./usage-page";

const fixture = vi.hoisted(() => ({
  snapshot: "old",
  empty: false,
  summary:
    vi.fn<(provider: string) => Promise<GetUsageSummaryResponse> | undefined>(),
  groups:
    vi.fn<
      (
        snapshot: string,
        cursor: string,
        signal: AbortSignal,
        groupBy: string,
      ) => Promise<unknown>
    >(),
}));

vi.mock("@/shared/api/use-query-events", () => ({ useQueryEvents: () => {} }));
vi.mock("@/shared/api/runtime-queries", () => ({
  listRuntimesOptions: () => ({
    queryKey: ["runtimes"],
    queryFn: async () => ({
      resources: [
        { id: "qoder", models: [{ id: "dfmodel", name: "DeepSeek-Flash" }] },
        { id: "kimi" },
      ],
    }),
  }),
}));

vi.mock("../api/usage-queries", () => ({
  usageSummaryOptions: ({ provider }: { provider: string }) => ({
    queryKey: ["usage-summary", provider],
    queryFn: async () =>
      fixture.summary(provider) ?? {
        snapshot: fixture.snapshot,
        metrics: fixture.empty
          ? { invocations: 0 }
          : {
              invocations: fixture.snapshot === "old" ? 11 : 22,
              knownTotalWithCacheRead: 200,
            },
      },
  }),
  usageGroupsOptions: (
    { groupBy, provider }: { groupBy: string; provider?: string },
    snapshot: string,
  ) => ({
    queryKey: ["usage-groups", snapshot, groupBy, provider],
    queryFn: ({
      signal,
      pageParam,
    }: {
      signal: AbortSignal;
      pageParam: string;
    }) => fixture.groups(snapshot, pageParam, signal, groupBy),
  }),
}));

const page = (snapshot: string, key: string, nextCursor?: string) => ({
  snapshot,
  metrics: {
    invocations: snapshot === "old" ? 11 : 22,
    knownTotalWithCacheRead: 200,
  },
  groups: [{ key, metrics: { invocations: 1 } }],
  totalGroups: nextCursor ? 2 : 1,
  hasMore: Boolean(nextCursor),
  nextCursor,
});

function deferred<T = unknown>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const novemberRange = `timezone=UTC&from=${Date.parse("2026-11-01")}&to=${Date.parse("2026-11-07")}`;

function openPage(
  search = novemberRange,
  onSearchChange: (search: URLSearchParams) => void = () => {},
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, retryDelay: 0 } },
  }),
) {
  function Page() {
    const [params, setParams] = useState(() => new URLSearchParams(search));
    return (
      <QueryClientProvider client={client}>
        <UsagePage
          search={params}
          onSearchChange={(next) => {
            setParams(next);
            onSearchChange(next);
          }}
          wakerOptions={[{ value: "partner", label: "测试伙伴" }]}
        />
      </QueryClientProvider>
    );
  }
  render(<Page />);
  return async () => {
    fixture.snapshot = "new";
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["usage-summary"],
      });
    });
  };
}

beforeEach(() => {
  fixture.snapshot = "old";
  fixture.empty = false;
  fixture.groups.mockReset();
  fixture.summary.mockReset();
});

it("observes only the visible group queries and reuses the date report for the trend", async () => {
  const client = new QueryClient();
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) =>
    page(snapshot, groupBy === "day" ? "2026-11-01" : "test-model"),
  );
  openPage(novemberRange, undefined, client);
  const observerCounts = () => {
    const counts: Record<string, number> = {};
    for (const query of client
      .getQueryCache()
      .findAll({ queryKey: ["usage-groups"] })) {
      const groupBy = String(query.queryKey[2]);
      const count = query.getObserversCount();
      if (count) counts[groupBy] = (counts[groupBy] ?? 0) + count;
    }
    return counts;
  };

  expect(
    await screen.findByRole("rowheader", { name: "2026-11-01" }),
  ).toBeInTheDocument();
  expect(observerCounts()).toEqual({ day: 1, provider: 1 });

  await userEvent.click(screen.getByRole("radio", { name: "模型" }));
  expect(
    await screen.findByRole("rowheader", { name: "test-model" }),
  ).toBeInTheDocument();
  expect(observerCounts()).toEqual({ day: 1, model: 1, provider: 1 });
});

it("switches usage details with the shared shell segmented control", async () => {
  const user = userEvent.setup();
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) =>
    page(
      snapshot,
      groupBy === "model"
        ? "test-model"
        : groupBy === "waker"
          ? "partner"
          : "2026-11-01",
    ),
  );
  const navigate = vi.fn<(search: URLSearchParams) => void>();
  openPage(`${novemberRange}&source=workflow`, navigate);

  const dimensions = screen.getByRole("radiogroup", { name: "统计维度" });
  expect(dimensions).toHaveClass("segmented-control-shell");
  const options = within(dimensions);
  const date = options.getByRole("radio", { name: "日期", checked: true });
  expect(
    await screen.findByRole("rowheader", { name: "2026-11-01" }),
  ).toBeInTheDocument();
  const table = screen.getByRole("table");
  const trend = screen.getByRole("group", { name: "用量趋势" });

  date.focus();
  await user.keyboard("{ArrowRight}");
  expect(
    options.getByRole("radio", { name: "模型", checked: true }),
  ).toHaveFocus();
  expect(
    await screen.findByRole("rowheader", { name: "test-model" }),
  ).toBeInTheDocument();
  expect(navigate.mock.lastCall?.[0].get("groupBy")).toBe("model");
  expect(screen.getByRole("table")).toBe(table);
  expect(screen.getByRole("group", { name: "用量趋势" })).toBe(trend);

  await user.click(options.getByRole("radio", { name: "伙伴" }));
  expect(
    options.getByRole("radio", { name: "伙伴", checked: true }),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("rowheader", { name: "测试伙伴" }),
  ).toBeInTheDocument();
  expect(navigate.mock.lastCall?.[0].get("groupBy")).toBe("waker");
  expect(navigate.mock.lastCall?.[0].get("source")).toBe("workflow");
  expect(screen.getByRole("table")).toBe(table);
  expect(screen.getByRole("group", { name: "用量趋势" })).toBe(trend);
});

it("shows zero counters and a zero trend when the selected range has no invocations", async () => {
  fixture.empty = true;
  fixture.groups.mockImplementation(async (snapshot) => ({
    ...page(snapshot, ""),
    groups: [],
  }));
  openPage(`${novemberRange}&provider=grok&groupBy=model`);
  expect(await screen.findByText("0 次调用")).toBeInTheDocument();
  await screen.findByText("这个范围没有已记录的调用。");
  expect(
    screen.getByRole("table").querySelector('[data-art="usage"]'),
  ).toBeInTheDocument();
  expect(
    screen.getByText("缓存写入", { selector: "dt" }).parentElement,
  ).toHaveTextContent("0");
  expect(
    screen.getByText("推理输出").parentElement?.querySelector("dd"),
  ).toHaveTextContent(/^0$/);
  const trend = screen.getByRole("group", { name: "用量趋势" });
  expect(
    within(trend).getByRole("button", { name: "11月1日 · 0 Token" }),
  ).toBeInTheDocument();
});

it("keeps an incomplete usage snapshot distinct from confirmed empty data", async () => {
  fixture.summary.mockResolvedValue({
    snapshot: "incomplete",
    metrics: { invocations: 0 },
    coverage: { reasons: ["native_projection_incomplete"] },
  });
  fixture.groups.mockResolvedValue({
    snapshot: "incomplete",
    groups: [],
    totalGroups: 0,
  });
  openPage();
  await screen.findByText(/部分回合暂时无法读取/);
  await waitFor(() =>
    expect(screen.queryByRole("status", { name: "用量明细" })).toBeNull(),
  );
  expect(
    screen.getByRole("table").querySelector('[data-art="usage"]'),
  ).toBeNull();
  expect(screen.queryByText("没有调用记录")).toBeNull();
  expect(screen.queryByText("这个范围没有已记录的调用。")).toBeNull();
});

it("shows six primary agents and selects another agent from the overflow menu", async () => {
  const user = userEvent.setup();
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) =>
    groupBy === "provider"
      ? { ...page(snapshot, ""), groups: [] }
      : page(snapshot, "2026-11-01"),
  );
  const navigate = vi.fn<(search: URLSearchParams) => void>();
  openPage(`${novemberRange}&source=workflow&provider=qoder`, navigate);
  expect(
    screen.getByRole("combobox", { name: "筛选调用来源" }),
  ).toHaveTextContent("工作流");
  const agents = screen.getByRole("radiogroup", { name: "筛选智能体" });
  expect(
    within(agents)
      .getAllByRole("radio")
      .map((radio) => radio.getAttribute("aria-label")),
  ).toEqual([
    "全部智能体",
    "Claude",
    "Codex",
    "Cursor",
    "Grok Build",
    "OpenCode",
    "Pi",
  ]);
  const more = screen.getByRole("button", { name: /其他智能体.*Qoder/ });
  const track = agents.closest(".segmented-control-shell");
  expect(track).toContainElement(more);
  expect(
    within(agents).queryByRole("button", { name: /其他智能体/ }),
  ).toBeNull();
  more.focus();
  await user.keyboard("{Enter}");
  expect(
    await screen.findByRole("menuitemradio", { name: "Qoder", checked: true }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("menuitemradio", { name: "Kimi" }));
  const search = navigate.mock.calls[0]?.[0];
  expect(search?.get("provider")).toBe("kimi");
  expect(search?.get("source")).toBe("workflow");
  expect(search?.get("from")).toBe(String(Date.parse("2026-11-01")));
});

it("supports the native session filter and treats an old source link as all sources", async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  fixture.groups.mockImplementation(async (snapshot) =>
    page(snapshot, "2026-11-01"),
  );
  openPage(`${novemberRange}&source=knowledge_generation`, navigate);
  const source = screen.getByRole("combobox", { name: "筛选调用来源" });
  expect(source).toHaveTextContent("全部来源");
  source.focus();
  await user.keyboard("{Enter}");
  const options = within(await screen.findByRole("listbox")).getAllByRole(
    "option",
  );
  expect(options.map((option) => option.textContent)).toEqual([
    "全部来源",
    "伙伴聊天",
    "原生会话",
    "团队",
    "工作流",
    "自动任务",
  ]);
  await user.click(screen.getByRole("option", { name: "原生会话" }));
  expect(navigate.mock.lastCall?.[0].get("source")).toBe("cli");
  expect(source).toHaveTextContent("原生会话");
});

it("shows searchable partner options with static avatars in a wider popover", async () => {
  const user = userEvent.setup();
  const navigate = vi.fn();
  fixture.groups.mockImplementation(async (snapshot) =>
    page(snapshot, "2026-11-01"),
  );
  openPage(novemberRange, navigate);

  await user.click(screen.getByRole("button", { name: "全部伙伴" }));
  const popover = screen.getByRole("dialog");
  expect(popover).toHaveClass("w-64", "max-w-[calc(100vw-32px)]");
  const search = within(popover).getByRole("searchbox", { name: "搜索伙伴" });
  await user.type(search, "测试");
  const label = within(popover).getByText("测试伙伴");
  expect(
    label.closest("label")?.querySelector("[data-companion-avatar]"),
  ).toBeInTheDocument();
  expect(
    within(popover).queryByRole("button", { name: "与 测试伙伴 互动" }),
  ).not.toBeInTheDocument();
  await user.click(label);
  expect(
    within(popover).getByRole("checkbox", { name: "测试伙伴" }),
  ).toBeChecked();
  expect(navigate.mock.lastCall?.[0].getAll("waker")).toEqual(["partner"]);
});

it("keeps the prior snapshot and page depth until the replacement is ready", async () => {
  const newFirst = deferred();
  const newSecond = deferred();
  fixture.groups.mockImplementation(async (snapshot, cursor, _, groupBy) => {
    if (groupBy === "provider") return { ...page(snapshot, ""), groups: [] };
    if (snapshot === "old")
      return cursor
        ? page("old", "2026-11-02")
        : page("old", "2026-11-01", "old cursor");
    return cursor ? newSecond.promise : newFirst.promise;
  });
  const refresh = openPage();
  const header = within(screen.getByRole("banner"));
  expect(header.getByRole("button", { name: "日期范围" })).toBeInTheDocument();
  expect(header.getByRole("button", { name: "全部伙伴" })).toBeInTheDocument();
  expect(
    header.queryByRole("combobox", { name: "时区" }),
  ).not.toBeInTheDocument();
  expect(await screen.findByText("2026-11-01")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "加载更多" }));
  expect(await screen.findByText("2026-11-02")).toBeInTheDocument();

  await refresh();
  await waitFor(() =>
    expect(fixture.groups).toHaveBeenCalledWith(
      "new",
      "",
      expect.any(AbortSignal),
      "day",
    ),
  );
  expect(screen.getByText("2026-11-02")).toBeInTheDocument();
  expect(screen.getByText("11 次调用")).toBeInTheDocument();
  expect(screen.queryByText("22 次调用")).not.toBeInTheDocument();

  newFirst.resolve(page("new", "2026-11-03", "new cursor"));
  await waitFor(() =>
    expect(fixture.groups).toHaveBeenCalledWith(
      "new",
      "new cursor",
      expect.any(AbortSignal),
      "day",
    ),
  );
  expect(screen.getByText("2026-11-02")).toBeInTheDocument();
  expect(screen.queryByText("2026-11-03")).not.toBeInTheDocument();
  expect(fixture.groups).not.toHaveBeenCalledWith(
    "new",
    "old cursor",
    expect.any(AbortSignal),
    "day",
  );

  newSecond.resolve(page("new", "2026-11-04"));
  expect(await screen.findByText("2026-11-04")).toBeInTheDocument();
  expect(screen.getByText("2026-11-03")).toBeInTheDocument();
  expect(screen.getByText("22 次调用")).toBeInTheDocument();
  expect(screen.queryByText("2026-11-01")).not.toBeInTheDocument();
});

it("retains the published overview and rows when replacement groups fail", async () => {
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) => {
    if (groupBy === "provider") return { ...page(snapshot, ""), groups: [] };
    if (snapshot === "old") return page("old", "2026-11-05");
    throw new Error("group unavailable");
  });
  const refresh = openPage();
  expect(await screen.findByText("2026-11-05")).toBeInTheDocument();

  await refresh();
  expect(await screen.findByRole("alert")).toBeInTheDocument();
  expect(screen.getByText("2026-11-05")).toBeInTheDocument();
  expect(screen.getByText("11 次调用")).toBeInTheDocument();
  expect(screen.queryByText("22 次调用")).not.toBeInTheDocument();
});

it("keeps the trend and runtime shares on the same snapshot as model statistics", async () => {
  const newModels = deferred();
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) => {
    if (groupBy === "provider")
      return {
        ...page(snapshot, ""),
        groups: [
          { key: "opencode", metrics: { totalWithCacheRead: 0 } },
          {
            key: "codex",
            metrics: { knownTotalWithCacheRead: snapshot === "old" ? 150 : 50 },
          },
          { key: "cursor", metrics: { invocations: 1 } },
        ],
      };
    if (groupBy === "day")
      return {
        ...page(snapshot, "2026-11-01"),
        groups: [
          {
            key: "2026-11-01",
            metrics: { totalWithCacheRead: snapshot === "old" ? 123 : 456 },
          },
        ],
      };
    if (snapshot === "new") return newModels.promise;
    return {
      ...page(snapshot, "dfmodel"),
      groups: [
        { key: "dfmodel", provider: "qoder", metrics: { invocations: 1 } },
      ],
    };
  });
  const refresh = openPage(`${novemberRange}&groupBy=model`);
  expect(
    await screen.findByRole("row", { name: /DeepSeek-Flash qoder/ }),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("group", { name: "用量趋势" }),
  ).toBeInTheDocument();
  const oldDay = { name: "11月1日 · 123 Token" };
  const newDay = { name: "11月1日 · 456 Token" };
  expect(screen.getByRole("button", oldDay)).toBeInTheDocument();
  expect(await screen.findByText("占已记录 Token 的 75%")).toBeInTheDocument();
  expect(screen.getByText("占已记录 Token 的 0%")).toBeInTheDocument();
  const providerList = screen.getByRole("list", { name: "智能体用量" });
  const [first, second, third] = within(providerList).getAllByRole("listitem");
  expect(first).toHaveTextContent(/Codex.*75%.*150/);
  expect(second).toHaveTextContent(/OpenCode.*0%.*0/);
  expect(third).toHaveTextContent("未知");
  expect(third).not.toHaveTextContent("%");

  await refresh();
  expect(screen.getByRole("button", oldDay)).toBeInTheDocument();
  expect(screen.getByText("占已记录 Token 的 75%")).toBeInTheDocument();
  expect(screen.queryByText("占已记录 Token 的 25%")).not.toBeInTheDocument();
  expect(screen.queryByRole("button", newDay)).not.toBeInTheDocument();

  newModels.resolve(page("new", "new model"));
  expect(await screen.findByText("new model")).toBeInTheDocument();
  expect(await screen.findByRole("button", newDay)).toBeInTheDocument();
  expect(await screen.findByText("占已记录 Token 的 25%")).toBeInTheDocument();
  expect(screen.queryByRole("button", oldDay)).not.toBeInTheDocument();
});

it("keeps the overview and chart visible when switching dimensions during a refresh", async () => {
  const user = userEvent.setup();
  const newDay = deferred();
  const newModels = deferred();
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) => {
    if (groupBy === "model") return newModels.promise;
    return snapshot === "old" ? page("old", "2026-11-01") : newDay.promise;
  });
  const refresh = openPage(`${novemberRange}&provider=codex`);
  expect(
    await screen.findByRole("rowheader", { name: "2026-11-01" }),
  ).toBeInTheDocument();
  const trend = screen.getByRole("group", { name: "用量趋势" });

  await refresh();
  expect(screen.getByText("11 次调用")).toBeInTheDocument();
  const dimensions = screen.getByRole("radiogroup", { name: "统计维度" });
  await user.click(within(dimensions).getByRole("radio", { name: "模型" }));

  expect(screen.getByRole("status", { name: "用量明细" })).toBeInTheDocument();
  expect(screen.queryByRole("rowheader", { name: "2026-11-01" })).toBeNull();
  expect(screen.getByText("11 次调用")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "用量趋势" })).toBe(trend);

  newModels.resolve(page("new", "test-model"));
  newDay.resolve(page("new", "2026-11-01"));
  expect(
    await screen.findByRole("rowheader", { name: "test-model" }),
  ).toBeInTheDocument();
  expect(screen.getByText("22 次调用")).toBeInTheDocument();
});

it("updates the same overview, chart and table when switching agents", async () => {
  const user = userEvent.setup();
  const codexSummary = deferred<GetUsageSummaryResponse>();
  const codexGroups = deferred();
  fixture.summary.mockImplementation((provider) =>
    provider === "codex" ? codexSummary.promise : undefined,
  );
  fixture.groups.mockImplementation(async (snapshot) =>
    snapshot === "old" ? page("old", "2026-11-01") : codexGroups.promise,
  );
  openPage(`${novemberRange}&provider=claude`);
  expect(
    await screen.findByRole("rowheader", { name: "2026-11-01" }),
  ).toBeInTheDocument();
  const overview = screen.getByText("11 次调用").parentElement?.parentElement;
  const chart = screen.getByRole("group", { name: "用量趋势" });
  const svg = chart.querySelector("svg");
  const table = screen.getByRole("table");
  const header = table.querySelector("thead");
  const body = table.querySelector("tbody");

  const filters = screen.getByRole("radiogroup", { name: "筛选智能体" });
  await user.click(within(filters).getByRole("radio", { name: "Codex" }));
  expect(screen.getByRole("status", { name: "用量统计" })).toBe(overview);
  const chartStatus = screen.getByRole("status", { name: "用量趋势" });
  const breakdown = screen.getByRole("status", { name: "用量明细" });
  expect(screen.getByRole("group", { name: "用量趋势" })).toBe(chart);
  expect(chart.querySelector("svg")).toBe(svg);
  expect(screen.getByRole("table")).toBe(table);
  expect(table.querySelector("thead")).toBe(header);
  expect(table.querySelector("tbody")).toBe(body);
  expect(screen.queryByText("11 次调用")).toBeNull();
  expect(screen.queryByRole("rowheader", { name: "2026-11-01" })).toBeNull();

  await act(async () => {
    codexSummary.resolve({ snapshot: "new", metrics: { invocations: 22 } });
  });
  expect(await screen.findByText("22 次调用")).toBeInTheDocument();
  expect(screen.getByRole("status", { name: "用量趋势" })).toBe(chartStatus);
  expect(screen.getByRole("status", { name: "用量明细" })).toBe(breakdown);

  codexGroups.resolve(page("new", "2026-11-02"));
  expect(
    await screen.findByRole("rowheader", { name: "2026-11-02" }),
  ).toBeInTheDocument();
  expect(overview).toContainElement(screen.getByText("总 Token"));
  expect(screen.getByRole("group", { name: "用量趋势" })).toBe(chart);
  expect(chart.querySelector("svg")).toBe(svg);
  expect(screen.getByRole("table")).toBe(table);
  expect(table.querySelector("thead")).toBe(header);
  expect(table.querySelector("tbody")).toBe(body);

  await user.click(within(filters).getByRole("radio", { name: "Claude" }));
  expect(
    await screen.findByRole("rowheader", { name: "2026-11-01" }),
  ).toBeInTheDocument();
  expect(screen.getByText("11 次调用")).toBeInTheDocument();
  expect(screen.getByRole("group", { name: "用量趋势" })).toBe(chart);
  expect(chart.querySelector("svg")).toBe(svg);
  expect(screen.getByRole("table")).toBe(table);
});

it("keeps the selected agent's data when an earlier agent finishes loading late", async () => {
  const user = userEvent.setup();
  const codexSummary = deferred<GetUsageSummaryResponse>();
  fixture.summary.mockImplementation((provider) => {
    if (provider === "codex") return codexSummary.promise;
    if (provider === "cursor")
      return Promise.resolve({
        snapshot: "cursor",
        metrics: { invocations: 0 },
      });
  });
  fixture.groups.mockImplementation(async (snapshot) =>
    snapshot === "cursor"
      ? { ...page(snapshot, ""), groups: [] }
      : page(snapshot, "2026-11-01"),
  );
  openPage(`${novemberRange}&provider=claude`);
  expect(
    await screen.findByRole("rowheader", { name: "2026-11-01" }),
  ).toBeInTheDocument();
  const chart = screen.getByRole("group", { name: "用量趋势" });
  const table = screen.getByRole("table");
  const filters = screen.getByRole("radiogroup", { name: "筛选智能体" });

  await user.click(within(filters).getByRole("radio", { name: "Codex" }));
  await user.click(within(filters).getByRole("radio", { name: "Cursor" }));
  expect(await screen.findByText("0 次调用")).toBeInTheDocument();
  expect(
    await screen.findByText("这个范围没有已记录的调用。"),
  ).toBeInTheDocument();

  await act(async () => {
    codexSummary.resolve({ snapshot: "codex", metrics: { invocations: 99 } });
  });
  expect(
    within(filters).getByRole("radio", { name: "Cursor", checked: true }),
  ).toBeInTheDocument();
  expect(screen.getByText("0 次调用")).toBeInTheDocument();
  expect(screen.queryByText("99 次调用")).not.toBeInTheDocument();
  expect(screen.queryByRole("rowheader", { name: "2026-11-01" })).toBeNull();
  expect(screen.getByRole("group", { name: "用量趋势" })).toBe(chart);
  expect(screen.getByRole("table")).toBe(table);
});

it("loads replacement groups together and publishes only after the visible chart and shares can update", async () => {
  const newDays = deferred();
  const newProviders = deferred();
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) => {
    if (groupBy === "provider")
      return snapshot === "old"
        ? {
            ...page(snapshot, ""),
            groups: [
              { key: "codex", metrics: { knownTotalWithCacheRead: 150 } },
            ],
          }
        : newProviders.promise;
    if (groupBy === "day")
      return snapshot === "old"
        ? {
            ...page(snapshot, ""),
            groups: [
              { key: "2026-11-01", metrics: { totalWithCacheRead: 123 } },
            ],
          }
        : newDays.promise;
    return page(snapshot, `${snapshot}-model`);
  });
  const refresh = openPage(`${novemberRange}&groupBy=model`);
  expect(
    await screen.findByRole("rowheader", { name: "old-model" }),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "11月1日 · 123 Token" }),
  ).toBeInTheDocument();
  expect(await screen.findByText("占已记录 Token 的 75%")).toBeInTheDocument();

  const refreshButton = screen.getByRole("button", { name: "刷新用量" });
  const refreshIcon = refreshButton.querySelector("svg");

  await refresh();
  await waitFor(() =>
    expect(refreshButton).toHaveAttribute("aria-busy", "true"),
  );
  expect(refreshButton.querySelector("svg")).toBe(refreshIcon);
  await waitFor(() =>
    expect(fixture.groups).toHaveBeenCalledWith(
      "new",
      "",
      expect.any(AbortSignal),
      "provider",
    ),
  );
  expect(fixture.groups).toHaveBeenCalledWith(
    "new",
    "",
    expect.any(AbortSignal),
    "day",
  );
  expect(
    screen.getByRole("rowheader", { name: "old-model" }),
  ).toBeInTheDocument();
  expect(screen.getByText("11 次调用")).toBeInTheDocument();
  expect(
    screen.queryByRole("status", { name: "用量趋势" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("status", { name: "智能体用量" }),
  ).not.toBeInTheDocument();

  await act(async () =>
    newDays.resolve({
      ...page("new", ""),
      groups: [{ key: "2026-11-01", metrics: { totalWithCacheRead: 456 } }],
    }),
  );
  expect(
    screen.getByRole("button", { name: "11月1日 · 123 Token" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("rowheader", { name: "old-model" }),
  ).toBeInTheDocument();
  await act(async () =>
    newProviders.resolve({
      ...page("new", ""),
      groups: [{ key: "codex", metrics: { knownTotalWithCacheRead: 50 } }],
    }),
  );
  expect(
    await screen.findByRole("rowheader", { name: "new-model" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "11月1日 · 456 Token" }),
  ).toBeInTheDocument();
  expect(screen.getByText("占已记录 Token 的 25%")).toBeInTheDocument();
  expect(screen.getByText("22 次调用")).toBeInTheDocument();
  expect(refreshButton).not.toHaveAttribute("aria-busy");
  expect(refreshButton.querySelector("svg")).toBe(refreshIcon);
});

it("retains the first visible snapshot when a refresh races its still-pending provider list", async () => {
  const oldProviders = deferred();
  const newProviders = deferred();
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) => {
    if (groupBy === "provider")
      return snapshot === "old" ? oldProviders.promise : newProviders.promise;
    if (groupBy === "day")
      return {
        ...page(snapshot, ""),
        groups: [
          {
            key: "2026-11-01",
            metrics: { totalWithCacheRead: snapshot === "old" ? 123 : 456 },
          },
        ],
      };
    return page(snapshot, `${snapshot}-model`);
  });
  const refresh = openPage(`${novemberRange}&groupBy=model`);
  expect(
    await screen.findByRole("rowheader", { name: "old-model" }),
  ).toBeInTheDocument();
  expect(
    await screen.findByRole("button", { name: "11月1日 · 123 Token" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("status", { name: "智能体用量" }),
  ).toBeInTheDocument();
  await refresh();
  await waitFor(() =>
    expect(fixture.groups).toHaveBeenCalledWith(
      "new",
      "",
      expect.any(AbortSignal),
      "provider",
    ),
  );
  expect(
    screen.getByRole("rowheader", { name: "old-model" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "11月1日 · 123 Token" }),
  ).toBeInTheDocument();
  expect(screen.getByText("11 次调用")).toBeInTheDocument();
  await act(async () =>
    newProviders.resolve({
      ...page("new", ""),
      groups: [{ key: "codex", metrics: { knownTotalWithCacheRead: 50 } }],
    }),
  );
  expect(
    await screen.findByRole("rowheader", { name: "new-model" }),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "11月1日 · 456 Token" }),
  ).toBeInTheDocument();
  await act(async () =>
    oldProviders.resolve({
      ...page("old", ""),
      groups: [{ key: "codex", metrics: { knownTotalWithCacheRead: 150 } }],
    }),
  );
  expect(screen.getByText("占已记录 Token 的 25%")).toBeInTheDocument();
  expect(screen.queryByText("占已记录 Token 的 75%")).not.toBeInTheDocument();
});

it("keeps the all-agent provider section through zero data and hides it only for an explicit single-agent filter", async () => {
  const user = userEvent.setup();
  const emptySummary = deferred<GetUsageSummaryResponse>();
  fixture.summary.mockImplementation((provider) =>
    provider === "claude" ? emptySummary.promise : undefined,
  );
  fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) =>
    snapshot !== "old"
      ? { ...page(snapshot, ""), groups: [] }
      : groupBy === "provider"
        ? {
            ...page(snapshot, ""),
            groups: [
              { key: "codex", metrics: { knownTotalWithCacheRead: 150 } },
            ],
          }
        : page(snapshot, "2026-11-01"),
  );
  const refresh = openPage();
  expect(await screen.findByText("占已记录 Token 的 75%")).toBeInTheDocument();
  const list = screen.getByRole("list", { name: "智能体用量" });
  const section = list.closest("section");
  const report = screen
    .getByRole("heading", { name: "用量明细" })
    .closest("section");
  fixture.empty = true;
  await refresh();
  expect(await screen.findByText("0 次调用")).toBeInTheDocument();
  expect(screen.getByRole("list", { name: "智能体用量" })).toBe(list);
  expect(list).toHaveTextContent("没有调用记录");
  expect(section).not.toHaveAttribute("hidden");
  expect(section?.nextElementSibling).toBe(report);

  await user.click(
    within(screen.getByRole("radiogroup", { name: "筛选智能体" })).getByRole(
      "radio",
      { name: "Claude" },
    ),
  );
  expect(section).toBeInTheDocument();
  expect(section).toHaveAttribute("hidden");
  expect(
    screen.queryByRole("list", { name: "智能体用量" }),
  ).not.toBeInTheDocument();
  await act(async () =>
    emptySummary.resolve({ snapshot: "empty", metrics: { invocations: 0 } }),
  );
  expect(await screen.findByText("0 次调用")).toBeInTheDocument();
  expect(section).toContainElement(list);
  expect(section).toHaveAttribute("hidden");
  expect(section?.nextElementSibling).toBe(report);
  expect(fixture.groups).not.toHaveBeenCalledWith(
    "empty",
    "",
    expect.any(AbortSignal),
    "provider",
  );
});

it.each(["day", "provider"])(
  "renews a snapshot when the %s query expires, without treating the error as zero usage",
  async (expiredGroup) => {
    fixture.groups.mockImplementation(async (snapshot, _, __, groupBy) => {
      if (snapshot === "old" && groupBy === expiredGroup) {
        fixture.snapshot = "new";
        throw new ApiError("snapshot expired", "UsageSnapshotExpired", 409);
      }
      return groupBy === "provider"
        ? { ...page(snapshot, ""), groups: [] }
        : page(
            snapshot,
            `${snapshot === "new" ? "replacement" : "initial"}-${groupBy}`,
          );
    });
    openPage(`${novemberRange}&groupBy=model`);
    expect(
      await screen.findByRole("rowheader", { name: "replacement-model" }),
    ).toBeInTheDocument();
    expect(screen.getByText("22 次调用")).toBeInTheDocument();
    expect(screen.queryByText("0 次调用")).not.toBeInTheDocument();
  },
);
