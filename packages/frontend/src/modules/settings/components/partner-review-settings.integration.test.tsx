import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  createMemoryRouter,
  RouterProvider,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

import { client } from "@/shared/api/generated/client.gen";
import { getWakerReviewSettingsQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import { subscribeGlobalEvents } from "@/shared/api/global-events";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { SettingsLayout } from "@/shared/ui/settings-layout";
import { SettingsNavigationGuardProvider } from "./settings-draft-guard";
import { MemorySettingsSection } from "./runtime-environments-section";
import "@/shared/i18n";

vi.mock(import("@/shared/api/global-events"), async (load) => ({
  ...(await load()),
  subscribeGlobalEvents: vi.fn(() => () => undefined),
}));

const base = "http://127.0.0.1:8080";
const api = `${base}/api/v1`;
const review = `${api}/review`;
const partners = `${review}/wakers/settings`;
const secondPartner = `${review}/wakers/waker-2`;
const server = setupServer(
  http.get(partners, () => HttpResponse.json({ resources: [], totalSize: 0 })),
  http.get(`${api}/runtimes`, () => HttpResponse.json({ resources: [] })),
  http.get(`${review}/settings`, () =>
    HttpResponse.json({ source: "partner" }),
  ),
);
const initialRows = [
  {
    wakerId: "waker-1",
    name: "第一位",
    avatar: "",
    memoryEnabled: false,
    skillMode: "off",
  },
  {
    wakerId: "waker-2",
    name: "第二位",
    avatar: "",
    memoryEnabled: false,
    skillMode: "off",
  },
];

beforeAll(() => {
  client.setConfig({ baseUrl: base });
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  vi.mocked(subscribeGlobalEvents).mockClear();
  server.resetHandlers();
});
afterAll(() => server.close());

function RoutedSettings() {
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <>
      <MemorySettingsSection />
      <output aria-label="当前设置地址">
        {location.pathname}
        {location.search}
      </output>
      <button type="button" onClick={() => navigate(-1)}>
        浏览器返回
      </button>
    </>
  );
}

function show(
  href = "/settings/memory",
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
  }),
) {
  const router = createMemoryRouter(
    [
      {
        path: "*",
        element: (
          <TooltipProvider>
            <SettingsNavigationGuardProvider>
              <SettingsLayout value>
                <RoutedSettings />
              </SettingsLayout>
            </SettingsNavigationGuardProvider>
          </TooltipProvider>
        ),
      },
    ],
    { initialEntries: [href] },
  );
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

it("loads the partner list once, saves each feature independently and restores the previous tab on back", async () => {
  const rows = structuredClone(initialRows);
  const second = rows[1];
  if (!second) throw new Error("missing partner fixture");
  const requests = vi.fn();
  const list = vi.fn();
  const detailReads = vi.fn();
  server.use(
    http.get(partners, () => {
      list();
      return HttpResponse.json({ resources: rows, totalSize: 2 });
    }),
    http.get(secondPartner, () => {
      detailReads();
      return HttpResponse.json({ ...rows[1], available: true, status: "idle" });
    }),
    http.put(secondPartner, async ({ request }) => {
      const body = (await request.json()) as {
        memoryEnabled: boolean;
        skillMode: string;
      };
      requests(body);
      Object.assign(second, body);
      return HttpResponse.json({ ...body, available: true, status: "idle" });
    }),
  );
  const user = show();
  expect(
    await screen.findByRole("switch", { name: "第二位的自动记忆" }),
  ).not.toBeChecked();
  expect(screen.queryByText("配置伙伴")).toBeNull();
  const address = screen.getByLabelText("当前设置地址");
  expect(address).toHaveTextContent(/^\/settings\/memory$/);
  expect(
    await screen.findByRole("switch", { name: "第一位的自动记忆" }),
  ).not.toBeChecked();
  const memory = screen.getByRole("switch", { name: "第二位的自动记忆" });
  expect(memory).not.toBeChecked();
  await user.click(memory);
  await waitFor(() => expect(memory).toBeChecked());
  expect(requests).toHaveBeenNthCalledWith(1, {
    memoryEnabled: true,
    skillMode: "off",
  });
  await user.click(screen.getByRole("radio", { name: "技能学习" }));
  expect(address.textContent).toBe("/settings/memory?tab=skill");
  const skill = screen.getByRole("switch", { name: "第二位的技能学习" });
  expect(skill).not.toBeChecked();
  expect(
    screen.queryByRole("combobox", { name: "第二位的技能保存方式" }),
  ).toBeNull();
  await user.click(skill);
  const mode = await screen.findByRole("combobox", {
    name: "第二位的技能保存方式",
  });
  expect(mode).toHaveTextContent("先询问");
  expect(mode.closest(".ui-sg-control")).toBe(skill.parentElement);
  expect(mode.parentElement).toHaveClass("ui-ss-select");
  expect(mode.parentElement?.nextElementSibling).toBe(skill);
  expect(mode).not.toHaveClass("w-full");
  await waitFor(() => expect(mode).toBeEnabled());
  await user.click(mode);
  await user.click(screen.getByRole("option", { name: "自动保存" }));
  await waitFor(() => expect(mode).toHaveTextContent("自动保存"));
  expect(requests).toHaveBeenNthCalledWith(2, {
    memoryEnabled: true,
    skillMode: "ask",
  });
  expect(requests).toHaveBeenNthCalledWith(3, {
    memoryEnabled: true,
    skillMode: "automatic",
  });
  expect(detailReads).not.toHaveBeenCalled();
  expect(list).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole("button", { name: "浏览器返回" }));
  expect(
    screen.getByRole("switch", { name: "第二位的自动记忆" }),
  ).toBeChecked();
  expect(address).toHaveTextContent(/^\/settings\/memory$/);
  const partner = screen.getByRole("button", { name: "第二位" });
  expect(partner).toHaveClass("min-h-control-sm", "focus-visible:ring-inset");
  await user.click(partner);
  expect(address.textContent).toBe("/settings/memory?wakerId=waker-2");
  expect(partner).toHaveAttribute("aria-expanded", "true");
  expect(detailReads).not.toHaveBeenCalled();
  await user.click(partner);
  expect(partner).toHaveAttribute("aria-expanded", "false");
  expect(address.textContent).toBe("/settings/memory");
});

it("scrolls a direct link to the matching partner even when its feature is disabled", async () => {
  const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  server.use(
    http.get(partners, () =>
      HttpResponse.json({
        resources: initialRows,
        totalSize: initialRows.length,
      }),
    ),
  );
  try {
    show("/settings/memory?tab=skill&wakerId=waker-2");
    const feature = await screen.findByRole("switch", {
      name: "第二位的技能学习",
    });
    expect(feature).not.toBeChecked();
    await waitFor(() =>
      expect(scroll.mock.contexts).toContain(feature.closest("section")),
    );
    expect(screen.getByRole("radio", { name: "技能学习" })).toBeChecked();
  } finally {
    scroll.mockRestore();
  }
});

it("locates a linked partner outside the first page and retries only that partner", async () => {
  const profile = { id: "waker-120", name: "第 120 位", avatar: "" };
  const endpoint = `${review}/wakers/${profile.id}`;
  let failed = true;
  let available = true;
  server.use(
    http.get(partners, () =>
      HttpResponse.json({ resources: initialRows, totalSize: 120 }),
    ),
    http.get(`${api}/wakers/${profile.id}`, () => HttpResponse.json(profile)),
    http.get(endpoint, () =>
      HttpResponse.json({
        available,
        status: failed ? "failed" : "idle",
        memoryEnabled: true,
        skillMode: "automatic",
      }),
    ),
    http.post(`${endpoint}/retry`, () => {
      failed = false;
      return HttpResponse.json({});
    }),
  );
  const user = show(
    "/settings/agents?detail=partner-review&tab=skill&wakerId=waker-120",
  );
  expect(screen.queryByText("配置伙伴")).toBeNull();
  expect(screen.getByRole("heading", { name: "自动整理" })).toBeVisible();
  expect(screen.getByRole("heading", { name: "记忆语义检索" })).toBeVisible();
  expect(screen.getByRole("radio", { name: "技能学习" })).toBeChecked();
  expect(
    await screen.findByRole("switch", { name: "第 120 位的技能学习" }),
  ).toBeChecked();
  expect(
    screen.getByRole("combobox", { name: "第 120 位的技能保存方式" }),
  ).toHaveTextContent("自动保存");
  const notice = await screen.findByRole("alert");
  expect(notice).toHaveTextContent("有对话处理失败，可以重试。");
  await user.click(screen.getByRole("button", { name: "重试复盘" }));
  await waitFor(() => expect(notice).not.toBeInTheDocument());

  const subscription = vi
    .mocked(subscribeGlobalEvents)
    .mock.calls.find(
      ([topic, resource]) => topic === "entities" && resource.id === profile.id,
    );
  if (!subscription) throw new Error("missing partner entity subscription");
  const [topic, resource, observer] = subscription;
  available = false;
  act(() => {
    observer.onEvent({
      protocolVersion: 1,
      epoch: "test",
      connectionId: "test",
      deliverySequence: 1,
      eventId: "default-model-updated",
      topic,
      resource,
      type: "entities.changed",
      payload: resource,
    });
  });
  expect(await screen.findByRole("alert")).toBeInTheDocument();

  await user.click(screen.getByRole("button", { name: "第 120 位" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByLabelText("当前设置地址")).not.toHaveTextContent(
    "wakerId=",
  );
});

it("loads and filters server pages without per-row diagnostic requests", async () => {
  const load = vi.fn();
  const all = Array.from({ length: 58 }, (_, index) => ({
    wakerId: String(index + 1),
    name: index === 57 ? "尾页测试伙伴" : `伙伴 ${index + 1}`,
    memoryEnabled: false,
    skillMode: "off",
  }));
  let release = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get(partners, async ({ request }) => {
      const params = new URL(request.url).searchParams;
      const page = Number(params.get("pageNum"));
      const size = Number(params.get("pageSize"));
      const q = params.get("query") || "";
      load(page, size, q);
      await gate;
      const found = all.filter(({ name }) => name.includes(q));
      return HttpResponse.json({
        resources: found.slice((page - 1) * size, page * size),
        totalSize: found.length,
      });
    }),
  );
  const user = show();
  await screen.findByRole("combobox", { name: "整理频率" });
  expect(
    await screen.findByRole("status", { name: "正在载入配置…" }),
  ).toBeVisible();
  expect(screen.queryByText("暂无伙伴")).toBeNull();
  release();
  expect(
    await screen.findByRole("switch", { name: "伙伴 1的自动记忆" }),
  ).not.toBeChecked();
  expect(
    screen.getByRole("switch", { name: "伙伴 50的自动记忆" }),
  ).toBeVisible();
  expect(screen.queryByText("配置伙伴")).toBeNull();
  expect(
    screen.queryByRole("switch", { name: "尾页测试伙伴的自动记忆" }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: "下一页" }));
  expect(
    await screen.findByRole("switch", { name: "尾页测试伙伴的自动记忆" }),
  ).toBeVisible();
  expect(load).toHaveBeenCalledWith(2, 50, "");
  const search = screen.getByRole("searchbox", { name: "搜索伙伴" });
  await user.click(search);
  await user.paste("尾页");
  expect(
    await screen.findByRole("switch", { name: "尾页测试伙伴的自动记忆" }),
  ).toBeVisible();
  expect(load).toHaveBeenCalledWith(1, 50, "尾页");
  expect(screen.queryByRole("button", { name: "下一页" })).toBeNull();
  await user.paste("无匹配");
  const matches = await screen.findByText("没有匹配的伙伴。");
  expect(matches.closest('[data-slot="settings-empty"]')).toHaveAttribute(
    "data-kind",
    "search",
  );
  expect(screen.queryByText("暂无伙伴")).toBeNull();
  expect(search).toHaveFocus();
});

it("distinguishes failed partner requests from empty partner and agent lists", async () => {
  server.use(
    http.get(partners, () => HttpResponse.json({}, { status: 503 }), {
      once: true,
    }),
    http.get(`${api}/ai-accounts`, () => HttpResponse.json({ resources: [] })),
  );
  const user = show();
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("暂无伙伴")).toBeNull();
  await user.click(screen.getByRole("button", { name: "重试" }));
  const empty = await screen.findByText("暂无伙伴");
  expect(empty.closest('[data-slot="settings-empty"]')).toHaveAttribute(
    "data-kind",
    "partners",
  );
  expect(screen.queryByText("没有匹配的伙伴。")).toBeNull();
  await user.click(screen.getByRole("combobox", { name: "使用的智能体" }));
  await user.click(screen.getByRole("option", { name: "指定智能体" }));
  const agents = await screen.findByText("当前没有可用于临时复盘的智能体。");
  expect(agents.closest('[data-slot="settings-empty"]')).toHaveAttribute(
    "data-kind",
    "agents",
  );
  expect(screen.getByRole("button", { name: "保存" })).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.queryByText("当前没有可用于临时复盘的智能体。")).toBeNull();
});

it("corrects a saved page after the partner list shrinks below it", async () => {
  server.use(
    http.get(partners, ({ request }) => {
      const page = Number(new URL(request.url).searchParams.get("pageNum"));
      return HttpResponse.json({
        resources: page === 1 ? initialRows : [],
        totalSize: initialRows.length,
      });
    }),
  );
  show("/settings/memory?tab=memory&page=2");
  expect(
    await screen.findByRole("switch", { name: "第一位的自动记忆" }),
  ).toBeVisible();
  expect(screen.getByLabelText("当前设置地址").textContent).toBe(
    "/settings/memory?tab=memory",
  );
});

it("plays the decorative review flow in view and pauses it offscreen", async () => {
  const bounds = vi
    .spyOn(HTMLElement.prototype, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(0, 0, 440, 120));
  try {
    show();
    const flow = (await screen.findByText("×20")).closest(".settings-review");
    expect(flow?.closest('[aria-hidden="true"]')).toBeInTheDocument();
    await waitFor(() => expect(flow).toHaveAttribute("data-visible", "true"));
    bounds.mockReturnValue(new DOMRect(0, -200, 440, 120));
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(flow).toHaveAttribute("data-visible", "false"));
    bounds.mockReturnValue(new DOMRect(0, 0, 440, 120));
    window.dispatchEvent(new Event("resize"));
    await waitFor(() => expect(flow).toHaveAttribute("data-visible", "true"));
  } finally {
    bounds.mockRestore();
  }
});

it("saves only the review frequency and displays the confirmed value", async () => {
  const save = vi.fn();
  server.use(
    http.put(`${review}/settings`, async ({ request }) => {
      const body = await request.json();
      save(body);
      return HttpResponse.json({ source: "partner", everyTurns: 10 });
    }),
  );
  const user = show();
  const interval = await screen.findByRole("combobox", { name: "整理频率" });
  expect(interval).toHaveTextContent("每 20 轮");
  expect(screen.getByText("各伙伴使用自己的智能体和模型")).toBeVisible();
  expect(screen.getByText(/每 20 轮对话/)).toBeVisible();
  expect(
    screen.getByText("×20").closest('[aria-hidden="true"]'),
  ).toBeInTheDocument();
  await user.click(interval);
  for (const turns of [5, 10, 20, 30, 50]) {
    expect(
      screen.getByRole("option", { name: `每 ${turns} 轮` }),
    ).toBeVisible();
  }
  await user.click(screen.getByRole("option", { name: "每 10 轮" }));
  await waitFor(() => expect(interval).toHaveTextContent("每 10 轮"));
  expect(screen.getByText(/每 10 轮对话/)).toBeVisible();
  expect(screen.getByText("×10")).toBeVisible();
  expect(screen.queryByText("×20")).toBeNull();
  expect(save).toHaveBeenCalledExactlyOnceWith({ everyTurns: 10 });
  expect(
    screen.getByRole("combobox", { name: "使用的智能体" }),
  ).toHaveTextContent("跟随伙伴");
});

it("keeps the confirmed cadence in the illustration when a change fails", async () => {
  server.use(
    http.get(`${review}/settings`, () =>
      HttpResponse.json({ source: "partner", everyTurns: 30 }),
    ),
    http.put(`${review}/settings`, () =>
      HttpResponse.json({ message: "保存失败" }, { status: 400 }),
    ),
  );
  const user = show();
  await user.click(await screen.findByRole("combobox", { name: "整理频率" }));
  await user.click(screen.getByRole("option", { name: "每 5 轮" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.getByText(/每 30 轮对话/)).toBeVisible();
  expect(screen.getByText("×30")).toBeVisible();
  expect(screen.queryByText("×5")).toBeNull();
});

it("opens semantic search inline from its URL and collapses it on cancel", async () => {
  server.use(
    http.get(`${api}/memory/settings`, () =>
      HttpResponse.json({ baseUrl: "", model: "", apiKeyConfigured: false }),
    ),
    http.get(`${api}/memory/status`, () =>
      HttpResponse.json({ configured: false }),
    ),
  );
  const user = show("/settings/agents?semanticSearch=1");
  expect(
    await screen.findByRole("textbox", { name: "服务地址" }),
  ).toBeVisible();
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.queryByRole("textbox", { name: "服务地址" })).toBeNull();
  expect(screen.getByLabelText("当前设置地址")).toHaveTextContent(
    /^\/settings\/agents$/,
  );
});

it("语义检索清除已保存密钥时提示风险，撤销后恢复普通操作和原草稿状态", async () => {
  server.use(
    http.get(`${api}/memory/settings`, () =>
      HttpResponse.json({
        baseUrl: "https://example.test/v1",
        model: "example-model",
        apiKeyConfigured: true,
      }),
    ),
    http.get(`${api}/memory/status`, () =>
      HttpResponse.json({ configured: true }),
    ),
  );
  const user = show("/settings/memory?semanticSearch=1");
  const clear = await screen.findByRole("button", { name: "清除" });
  expect(clear).toHaveAttribute("data-variant", "destructive");
  await user.click(clear);
  const undo = screen.getByRole("button", { name: "撤销清除" });
  expect(undo).toHaveAttribute("data-variant", "secondary");
  expect(undo).toHaveFocus();
  expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
  await user.click(undo);
  expect(screen.getByRole("button", { name: "清除" })).toHaveFocus();
  expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
});

it("语义检索收起或取消前保护未保存的修改，确认放弃才卸载", async () => {
  server.use(
    http.get(`${api}/memory/settings`, () =>
      HttpResponse.json({ baseUrl: "", model: "", apiKeyConfigured: false }),
    ),
    http.get(`${api}/memory/status`, () =>
      HttpResponse.json({ configured: false }),
    ),
  );
  const user = show("/settings/memory?semanticSearch=1");
  const field = await screen.findByLabelText("模型");
  await user.type(field, "draft");
  await user.click(screen.getByRole("button", { name: "记忆语义检索" }));
  await user.click(await screen.findByRole("button", { name: "继续编辑" }));
  expect(field).toHaveValue("draft");
  await user.click(screen.getByRole("button", { name: "取消" }));
  await user.click(await screen.findByRole("button", { name: "放弃更改" }));
  await waitFor(() => expect(field).not.toBeInTheDocument());
  expect(screen.getByLabelText("当前设置地址")).toHaveTextContent(
    /^\/settings\/memory$/,
  );
});

it("keeps the semantic search form mounted while its save is pending", async () => {
  let complete!: () => void;
  const gate = new Promise<void>((resolve) => {
    complete = resolve;
  });
  const config = { baseUrl: "", model: "", apiKeyConfigured: false };
  server.use(
    http.get(`${api}/memory/settings`, () => HttpResponse.json(config)),
    http.get(`${api}/memory/status`, () =>
      HttpResponse.json({ configured: false }),
    ),
    http.put(`${api}/memory/settings`, async () => {
      await gate;
      return HttpResponse.json({ ...config, model: "example-model" });
    }),
  );
  const user = show("/settings/memory?semanticSearch=1");
  const field = await screen.findByLabelText("模型");
  await user.type(field, "example-model");
  await user.click(screen.getByRole("button", { name: "保存设置" }));
  try {
    const collapse = screen.getByRole("button", { name: "记忆语义检索" });
    expect(collapse).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    await user.click(collapse);
    expect(field).toBeInTheDocument();
  } finally {
    complete();
  }
  await waitFor(() => expect(field).not.toBeInTheDocument());
});

it("uses the shared runtime catalog to select and save a dedicated Codex configuration", async () => {
  let saved: unknown;
  server.use(
    http.get(`${api}/runtimes`, () =>
      HttpResponse.json({
        resources: [
          {
            id: "codex",
            name: "Codex",
            enabled: true,
            installed: true,
            state: "ready",
            defaultAccountId: "system",
            defaultModel: "gpt-6.2-sol",
          },
          {
            id: "claude",
            name: "Claude",
            enabled: true,
            installed: true,
            state: "ready",
            defaultAccountId: "system",
            defaultModel: "sonnet",
          },
        ],
      }),
    ),
    http.get(`${api}/ai-accounts`, () => HttpResponse.json({ resources: [] })),
    http.get(`${api}/runtimes/claude/models`, () =>
      HttpResponse.json({
        state: "fresh",
        defaultModel: "sonnet",
        models: [{ id: "sonnet", name: "Claude Sonnet" }],
      }),
    ),
    http.get(`${api}/runtimes/codex/models`, () =>
      HttpResponse.json({
        state: "fresh",
        defaultModel: "gpt-6.2-sol",
        models: [{ id: "gpt-6.2-sol", name: "GPT-6.2 Sol" }],
      }),
    ),
    http.put(`${review}/settings`, async ({ request }) => {
      saved = await request.json();
      return HttpResponse.json({
        source: "global",
        runtimeId: "codex",
        accountId: "system",
        model: "gpt-6.2-sol",
      });
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
  });
  const cachedKeys = initialRows.map(({ wakerId }) =>
    getWakerReviewSettingsQueryKey({ path: { wakerId } }),
  );
  for (const key of cachedKeys)
    queryClient.setQueryData(key, { source: "partner" });
  const user = show(undefined, queryClient);
  await user.click(
    await screen.findByRole("combobox", { name: "使用的智能体" }),
  );
  await user.click(screen.getByRole("option", { name: "指定智能体" }));
  expect(screen.getByText("各伙伴使用自己的智能体和模型")).toBeVisible();
  await user.click(screen.getByRole("combobox", { name: "智能体" }));
  expect(await screen.findByRole("option", { name: "Claude" })).toBeVisible();
  await user.click(screen.getByRole("option", { name: "Codex" }));
  const save = screen.getByRole("button", { name: "保存" });
  await waitFor(() => expect(save).toBeEnabled());
  await user.click(save);

  await waitFor(() =>
    expect(saved).toEqual({
      source: "global",
      runtimeId: "codex",
      accountId: "system",
      model: "gpt-6.2-sol",
    }),
  );
  const source = screen.getByRole("combobox", { name: "使用的智能体" });
  const configure = await screen.findByRole("button", { name: "配置" });
  expect(screen.getByText("所有伙伴使用指定的智能体和模型")).toBeVisible();
  expect(source).not.toHaveClass("w-full");
  expect(configure.parentElement).toBe(source.parentElement?.parentElement);
  expect(source.parentElement).toHaveClass("ui-ss-select");
  expect(screen.queryByText("复盘 CLI")).toBeNull();
  for (const key of cachedKeys) {
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
  }
});
