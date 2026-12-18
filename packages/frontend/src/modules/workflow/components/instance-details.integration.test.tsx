import type { HumanRequest } from "../model/types";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import type { ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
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
import { client } from "@/shared/api/generated/client.gen";
import {
  getChatQueryKey,
  getWorkflowInstanceQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { useErrorNotices } from "@/shared/api/error-notices";
import { initializeApi } from "@/shared/api/runtime";
import { configurePlatform, platform } from "@/shared/platform";
import { InstanceDetails } from "./instance-details";

const origin = "http://instance-feedback.test";
const endpoint = `${origin}/api/v1/workflows/flow/runs/run/instances/instance`;
const server = setupServer();
const instanceSnapshot = () => ({
  instance: {
    id: "instance",
    kind: "worker",
    chatId: "worker-chat",
    executionId: "execution-current",
    input: [{ data: "执行当前审核" }],
  },
  execution: { id: "execution-current", runtimeId: "codex", model: "model" },
  chat: {
    chat: {
      id: "worker-chat",
      activeExecutionId: "execution-current",
      pendingApprovals: [
        {
          approvalId: "approval-current",
          title: "写入发布文件",
          options: [
            { id: "allow-once", name: "批准这次写入", kind: "allow_once" },
          ],
        },
      ],
      pendingElicitations: [
        {
          elicitationId: "question-current",
          mode: "form",
          message: "填写发布说明",
          requestedSchema: {
            type: "object",
            properties: { note: { type: "string", title: "发布说明" } },
            required: ["note"],
          },
        },
      ],
    },
  },
});
let snapshot = instanceSnapshot();
const approvals: unknown[] = [];
const answers: unknown[] = [];

beforeAll(() => {
  client.setConfig({ baseUrl: origin });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  approvals.length = 0;
  answers.length = 0;
  snapshot = instanceSnapshot();
  server.use(
    http.get(endpoint, () => HttpResponse.json(snapshot)),
    http.put(
      `${origin}/api/v1/chats/worker-chat/approvals/approval-current`,
      async ({ request }) => {
        approvals.push(await request.json());
        snapshot = {
          ...snapshot,
          chat: { chat: { ...snapshot.chat?.chat, pendingApprovals: [] } },
        };
        return HttpResponse.json({ success: true });
      },
    ),
    http.put(
      `${origin}/api/v1/chats/worker-chat/elicitations/question-current`,
      async ({ request }) => {
        answers.push(await request.json());
        snapshot = {
          ...snapshot,
          chat: { chat: { ...snapshot.chat?.chat, pendingElicitations: [] } },
        };
        return HttpResponse.json({ success: true });
      },
    ),
  );
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderInstance(
  human?: HumanRequest,
  request?: ComponentProps<typeof InstanceDetails>["request"],
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <InstanceDetails
          id="flow"
          runId="run"
          instanceId="instance"
          human={human}
          request={request}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return queryClient;
}

it.each(["instance", "worker"] as const)(
  "%s 详情失败只在原位置显示，并沿原查询重试",
  async (kind) => {
    configurePlatform({
      ...platform(),
      getConnection: async () => ({ baseUrl: origin }),
    });
    await initializeApi();
    const worker = kind === "worker";
    let healthy = false;
    server.use(
      http.get(worker ? `${origin}/api/v1/chats/worker-chat` : endpoint, () =>
        healthy
          ? HttpResponse.json(worker ? snapshot.chat : snapshot)
          : HttpResponse.json({ message: "unavailable" }, { status: 500 }),
      ),
    );
    const { result: notices } = renderHook(useErrorNotices);
    const queryClient = renderInstance(
      undefined,
      worker
        ? {
            id: "approval-current",
            chatId: "worker-chat",
            kind: "approval",
            active: true,
            onSettled: () => undefined,
          }
        : undefined,
    );
    expect(await screen.findByRole("alert")).toBeVisible();
    expect(notices.current).toHaveLength(0);
    healthy = true;
    await userEvent.setup().click(screen.getByRole("button", { name: "重试" }));
    expect(
      await screen.findByRole("button", { name: /允许本次/ }),
    ).toBeVisible();
    const queryKey = worker
      ? getChatQueryKey({ path: { chatId: "worker-chat" } })
      : getWorkflowInstanceQueryKey({
          path: { id: "flow", runId: "run", instanceId: "instance" },
        });
    expect(queryClient.getQueryState(queryKey)?.status).toBe("success");
  },
);

it("聊天内的工作流审批读取时显示骨架，响应后展示审批操作", async () => {
  let release = () => {};
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });
  server.use(
    http.get(`${origin}/api/v1/chats/worker-chat`, async () => {
      await ready;
      return HttpResponse.json(snapshot.chat);
    }),
  );
  renderInstance(undefined, {
    id: "approval-current",
    chatId: "worker-chat",
    kind: "approval",
    active: true,
    onSettled: () => undefined,
  });
  try {
    const loading = screen.getByRole("status", { name: "正在读取工作流…" });
    expect(loading).toHaveAttribute("aria-busy", "true");
    expect(loading.querySelector(".agent-grid-spinner")).toBeNull();
    expect(loading.querySelector('[data-slot="skeleton"]')).toBeInTheDocument();
  } finally {
    release();
  }
  expect(await screen.findByRole("button", { name: /允许本次/ })).toBeVisible();
});

it("真实空返回说明没有返回内容，不制造 null 指令和输出块", async () => {
  server.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        instance: {
          id: "instance",
          kind: "functionTask",
          status: "succeeded",
          completedAt: 100,
          input: [],
          output: null,
        },
      }),
    ),
  );
  renderInstance();
  expect(await screen.findByText("无返回内容")).toBeInTheDocument();
  expect(screen.queryByText("指令")).not.toBeInTheDocument();
  expect(screen.queryByText("null")).not.toBeInTheDocument();
});

it("首次取数有共享骨架，失败可重试，后台失败保留已加载详情", async () => {
  const user = userEvent.setup();
  server.use(
    http.get(endpoint, () =>
      HttpResponse.json({ message: "暂时不可用" }, { status: 503 }),
    ),
  );
  const queryClient = renderInstance();
  expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  await screen.findByRole("alert");
  server.use(http.get(endpoint, () => HttpResponse.json(snapshot)));
  await user.click(screen.getByRole("button", { name: "重试" }));
  const instruction = await screen.findByText("执行当前审核");
  server.use(
    http.get(endpoint, () =>
      HttpResponse.json({ message: "后台刷新失败" }, { status: 503 }),
    ),
  );
  await act(async () => {
    await queryClient.invalidateQueries();
  });
  await screen.findByRole("alert");
  expect(screen.getByText("执行当前审核")).toBe(instruction);
});

it("当前Execution存在时仍显示并提交原生审批与问答", async () => {
  const user = userEvent.setup();
  renderInstance();
  await user.click(await screen.findByRole("button", { name: /允许本次/ }));
  await waitFor(() => expect(approvals).toEqual([{ optionId: "allow-once" }]));
  await user.type(
    screen.getByRole("textbox", { name: "发布说明" }),
    "可以发布",
  );
  await user.click(screen.getByRole("button", { name: "继续" }));
  await waitFor(() =>
    expect(answers).toEqual([
      { content: { note: "可以发布" }, declined: false },
    ]),
  );
});

it("Chat切到另一Execution后，旧instance不展示新执行交互", async () => {
  snapshot = {
    ...snapshot,
    chat: {
      chat: { ...snapshot.chat?.chat, activeExecutionId: "execution-later" },
    },
  };
  renderInstance();
  await screen.findByText("执行当前审核");
  expect(
    screen.queryByRole("button", { name: /允许本次/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("填写发布说明")).not.toBeInTheDocument();
});

it("结果不确定作为失败证据展示，不再要求人工核对或再次停止", async () => {
  server.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        instance: {
          id: "instance",
          kind: "worker",
          status: "failed",
          completedAt: 100,
          input: [{ data: "整理关注项" }],
          failure: { data: { code: "EFFECT_OUTCOME_UNKNOWN" } },
          options: { skippable: true },
        },
        effect: { id: "effect", status: "unknown", attemptGeneration: 1 },
      }),
    ),
  );
  renderInstance();
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "此次执行未能取得可靠结果，已按失败结束",
  );
  expect(screen.queryByText(/EFFECT_OUTCOME_UNKNOWN/)).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: /核对|停止|跳过/ }),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
});

it.each(["functionTask", "action"])(
  "%s步骤仅展示业务输入，隐藏代码与动作协议",
  async (kind) => {
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          instance: {
            id: "instance",
            kind,
            completedAt: 1,
            input:
              kind === "action"
                ? [
                    { data: "private-action-id" },
                    {
                      data: {
                        input: { project: "客户项目" },
                        code: "private-code",
                        language: "python",
                        phase: "private-phase",
                      },
                    },
                  ]
                : [
                    {
                      data: {
                        input: { project: "客户项目" },
                        code: "private-code",
                        language: "python",
                        phase: "private-phase",
                      },
                    },
                  ],
            output:
              kind === "action"
                ? {
                    data: { summary: "检查完成" },
                    durationMs: 123,
                    process: { pid: 999 },
                  }
                : { summary: "检查完成" },
          },
        }),
      ),
    );
    renderInstance();
    const input = await screen.findByText(/"project": "客户项目"/);
    expect(JSON.parse(input.textContent ?? "")).toEqual({
      project: "客户项目",
    });
    const output = screen.getByText(/"summary": "检查完成"/);
    expect(JSON.parse(output.textContent ?? "")).toEqual({
      summary: "检查完成",
    });
    expect(input.closest("pre")).toHaveClass("max-h-80", "overflow-auto");
    expect(output.closest("pre")).toHaveClass("max-h-80", "overflow-auto");
    expect(
      screen.queryByText(
        /private-code|private-action-id|private-phase|durationMs/,
      ),
    ).not.toBeInTheDocument();
  },
);

it("用户决策只展示完整问题和业务回答", async () => {
  server.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        instance: {
          id: "instance",
          kind: "askUser",
          completedAt: 1,
          input: [
            { data: "请选择分析方案" },
            {
              data: { choices: [], snapshotDigest: "private-question-digest" },
            },
          ],
          output: {
            questionId: "private-question-id",
            status: "answered",
            source: "user",
            value: "方案甲",
          },
        },
      }),
    ),
  );
  renderInstance();
  expect(await screen.findByText("请选择分析方案")).toBeInTheDocument();
  expect(screen.getByText('"方案甲"')).toBeInTheDocument();
  expect(
    screen.queryByText(/private-question|questionId|source/),
  ).not.toBeInTheDocument();
});

vi.mock("@/shared/api/use-query-events", () => ({ useQueryEvents: () => {} }));

it.each([false, true])(
  "完成的候选回答展示冻结标签并保留未知自定义值（多选=%s）",
  async (multi) => {
    const value = multi ? ["beta", "custom"] : "beta";
    server.use(
      http.get(endpoint, () =>
        HttpResponse.json({
          instance: {
            id: "instance",
            kind: "askUser",
            completedAt: 1,
            output: {
              questionId: "question",
              status: "answered",
              source: "user",
              value,
            },
          },
        }),
      ),
    );
    renderInstance({
      id: "question",
      instanceId: "instance",
      options: {
        kind: multi ? "multiselect" : "select",
        choices: [
          { value: "alpha", label: "方案甲" },
          { value: "beta", label: "方案乙" },
        ],
      },
    });
    const output = await screen.findByText(/"方案乙"/);
    expect(JSON.parse(output.textContent ?? "")).toEqual(
      multi ? ["方案乙", "custom"] : "方案乙",
    );
    expect(screen.queryByText("beta")).not.toBeInTheDocument();
    expect(value).toEqual(multi ? ["beta", "custom"] : "beta");
  },
);

it("精简尝试历史仍展示独立对话与失败证据", async () => {
  server.use(
    http.get(endpoint, () =>
      HttpResponse.json({
        instance: {
          id: "instance",
          kind: "worker",
          status: "succeeded",
          completedAt: 100,
          input: [],
          output: "已完成",
        },
        attempts: [
          {
            id: "first",
            attemptGeneration: 1,
            status: "failed",
            chatId: "first-chat",
            failure: {
              kind: "json",
              data: {
                code: "WORKER_FAILED",
                message: "第一轮失败证据",
                messageSource: "public",
              },
            },
          },
          {
            id: "second",
            attemptGeneration: 2,
            status: "succeeded",
            chatId: "second-chat",
          },
        ],
      }),
    ),
  );
  renderInstance();
  const user = userEvent.setup();
  await user.click(await screen.findByText(/第 1 次尝试/));
  await user.click(screen.getByText(/第 2 次尝试/));
  expect(screen.getByText("第一轮失败证据")).toBeInTheDocument();
  expect(
    screen.getAllByRole("link").map((link) => link.getAttribute("href")),
  ).toEqual(["/chats/first-chat", "/chats/second-chat"]);
});
