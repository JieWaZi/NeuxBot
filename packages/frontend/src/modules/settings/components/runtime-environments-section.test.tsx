import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import { SettingsLayout } from "@/shared/ui/settings-layout";
import { RuntimeEnvironmentsSection } from "./runtime-environments-section";
import "@/shared/i18n";
import { TooltipProvider } from "@/shared/ui/tooltip";

const {
  list,
  update,
  refresh,
  runtimeRows,
  modelCatalog,
  installationState,
  scene,
} = vi.hoisted(() => ({
  scene: { active: true },
  installationState: {
    current: "idle",
    installed: undefined as boolean | undefined,
  },
  list: vi.fn(),
  update: vi.fn(async () => undefined),
  refresh: vi.fn(async () => undefined),
  runtimeRows: { current: [] as Array<Record<string, unknown>> },
  modelCatalog: vi.fn(),
}));
vi.mock(
  import("@/shared/workspace/app-scene-workspace"),
  async (importOriginal) => ({
    ...(await importOriginal()),
    useRouteSceneActive: () => scene.active,
  }),
);
vi.mock("@/shared/ui/scene-breadcrumbs", () => ({
  SceneBreadcrumbs: () => null,
}));
vi.mock("./ai-accounts-section", () => ({
  AIAccountsSection: ({
    onSelectAccount,
    disabled,
  }: {
    onSelectAccount: (id: string) => Promise<void>;
    disabled: boolean;
  }) => {
    const [error, setError] = useState("");
    return (
      <>
        <button
          disabled={disabled}
          onClick={() =>
            void onSelectAccount("work").catch((reason: Error) =>
              setError(reason.message),
            )
          }
        >
          选择工作账号
        </button>
        {error ? <p role="alert">{error}</p> : null}
      </>
    );
  },
}));
vi.mock("./runtime-installation-controls", () => ({
  runtimeInstallationOptions: (runtimeId: string) => ({
    queryKey: ["installation", runtimeId],
    queryFn: async () => ({
      supported: true,
      state: installationState.current,
      installed: installationState.installed,
    }),
  }),
  RuntimeInstallationControls: () => null,
}));
vi.mock("./runtime-authentication-controls", () => ({
  runtimeAuthenticationOptions: (runtimeId: string) => ({
    queryKey: ["runtime-authentication", runtimeId],
    queryFn: async () => ({ state: "idle" }),
  }),
}));
vi.mock("./partner-review-settings", () => ({
  PartnerReviewSettings: () => null,
}));
vi.mock("./runtime-program-removal", () => ({
  RuntimeProgramRemoval: () => null,
}));
vi.mock("@/shared/api/generated/sdk.gen", () => ({
  getRuntimeModelCatalog: modelCatalog,
}));
vi.mock("@/shared/api/generated/@tanstack/react-query.gen", () => ({
  listRuntimesOptions: () => ({ queryKey: ["runtimes"], queryFn: list }),
  listRuntimesQueryKey: () => ["runtimes"],
  listAiAccountsQueryKey: () => ["accounts"],
  listAiAccountsOptions: () => ({
    queryKey: ["accounts"],
    queryFn: async () => ({
      resources: [
        {
          id: "work",
          name: "工作账号",
          runtimeId: "codex",
          hasCredential: true,
          endpoint: { protocol: "openai-responses" },
        },
        {
          id: "unavailable",
          name: "未登录账号",
          runtimeId: "codex",
          hasCredential: false,
          endpoint: { protocol: "openai-responses" },
        },
      ],
    }),
  }),
  updateRuntimeEnvironmentMutation: () => ({ mutationFn: update }),
  refreshRuntimesMutation: () => ({ mutationFn: refresh }),
  refreshRuntimeMutation: () => ({ mutationFn: refresh }),
  restartRuntimeMutation: () => ({ mutationFn: refresh }),
}));
beforeEach(() => {
  scene.active = true;
  installationState.current = "idle";
  installationState.installed = undefined;
  update.mockReset();
  refresh.mockClear();
  runtimeRows.current = [
    {
      id: "codex",
      name: "Codex",
      installed: true,
      enabled: true,
      isDefault: true,
      binary: "codex",
      state: "ready",
      auth: "ok",
      version: "1.2.3",
      defaultModel: "model-a",
      defaultReasoning: "high",
      defaultPermissionLevel: "auto",
      models: [],
    },
    {
      id: "claude",
      name: "Claude",
      installed: false,
      enabled: false,
      binary: "claude",
      state: "not-installed",
      models: [],
    },
    {
      id: "kimi",
      name: "Kimi",
      installed: true,
      enabled: true,
      binary: "kimi",
      state: "not-ready",
      auth: "missing",
      models: [],
    },
  ];
  list
    .mockReset()
    .mockImplementation(async () => ({ resources: runtimeRows.current }));
  modelCatalog.mockReset().mockImplementation(async ({ path, query }) => ({
    data: {
      runtimeId: path.runtimeId,
      accountId: query.accountId,
      state: "fresh",
      defaultModel: "model-a",
      models: [
        {
          id: "model-a",
          name: "Model A",
          configurationKnown: true,
          permissionLevels: ["default", "auto", "full-access"],
          reasoningOptions: [{ id: "high", name: "High" }],
          fastSupported: true,
        },
        {
          id: "model-b",
          name: "Model B",
          configurationKnown: true,
          permissionLevels: ["default", "auto", "full-access"],
        },
      ],
    },
  }));
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => undefined;
  Element.prototype.releasePointerCapture = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
});
function show(runtimeId?: string) {
  const onOpenRuntime = vi.fn();
  const onBack = vi.fn();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const section = (id?: string) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <SettingsLayout value>
          <RuntimeEnvironmentsSection
            runtimeId={id}
            onOpenRuntime={onOpenRuntime}
            onBack={onBack}
            showSceneChrome={false}
          />
        </SettingsLayout>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const { rerender } = render(section(runtimeId));
  const navigate = (id?: string) => rerender(section(id));
  return { client, onOpenRuntime, onBack, navigate };
}
it("按安装状态分区，展开保留真实状态及详情入口", async () => {
  const user = userEvent.setup();
  runtimeRows.current[0] = { ...runtimeRows.current[0], defaultModel: "" };
  const { onOpenRuntime } = show();
  const installed = await screen.findByRole("region", { name: "已安装" });
  const other = screen.getByRole("region", { name: "可安装" });
  const kimi = within(installed).getByRole("button", {
    name: /Kimi/,
    expanded: false,
  });
  expect(kimi).toHaveTextContent("需要登录");
  expect(
    within(other).getByRole("button", { name: /Claude/, expanded: false }),
  ).toHaveTextContent("未安装");
  expect(
    within(installed).getByRole("button", { name: /Codex/, expanded: true }),
  ).toBeVisible();
  expect(screen.getByRole("switch", { name: "启用 Codex" })).toBeEnabled();
  expect(modelCatalog).not.toHaveBeenCalled();
  await user.click(kimi);
  expect(kimi).toHaveAttribute("aria-expanded", "true");
  expect(within(installed).queryByRole("combobox")).not.toBeInTheDocument();
  expect(modelCatalog).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "打开Kimi" }));
  expect(onOpenRuntime).toHaveBeenCalledWith("kimi");
});

it("搜索可按模型名和智能体名过滤，清除筛选后恢复默认展开", async () => {
  const user = userEvent.setup();
  runtimeRows.current[0] = { ...runtimeRows.current[0], defaultModel: "" };
  runtimeRows.current[1] = {
    ...runtimeRows.current[1],
    models: [{ id: "sonnet", name: "Sonnet" }],
  };
  show();
  const input = await screen.findByRole("searchbox", {
    name: "搜索智能体和模型",
  });
  await user.type(input, "sonnet");
  expect(
    screen.getByRole("button", { name: /Claude/, expanded: true }),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "打开Codex" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("radio", { name: "已安装" }));
  await user.click(screen.getByRole("button", { name: "清除筛选" }));
  expect(input).toHaveValue("");
  expect(
    screen.getByRole("button", { name: /Codex/, expanded: true }),
  ).toBeVisible();
  expect(
    screen.getByRole("button", { name: /Claude/, expanded: false }),
  ).toBeVisible();
  expect(modelCatalog).not.toHaveBeenCalled();
});

it("未安装智能体时只展示一处空状态并保留可安装列表与筛选恢复", async () => {
  const user = userEvent.setup();
  runtimeRows.current = runtimeRows.current.filter(
    (runtime) => !runtime.installed,
  );
  show();
  const empty = await screen.findByText("尚未安装智能体。");
  expect(empty.closest('[data-slot="settings-empty"]')).toHaveAttribute(
    "data-kind",
    "agents",
  );
  expect(screen.getByRole("region", { name: "可安装" })).toHaveTextContent(
    "Claude",
  );
  expect(screen.queryByRole("combobox", { name: "默认智能体" })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "已安装" }));
  expect(screen.queryByRole("region", { name: "可安装" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "清除筛选" }));
  expect(screen.getByRole("region", { name: "可安装" })).toHaveTextContent(
    "Claude",
  );
  expect(modelCatalog).not.toHaveBeenCalled();
});

it("智能体搜索无结果使用独立空状态，可清除关键词和筛选", async () => {
  const user = userEvent.setup();
  show();
  const search = await screen.findByRole("searchbox", {
    name: "搜索智能体和模型",
  });
  await user.click(screen.getByRole("radio", { name: "已安装" }));
  await user.type(search, "no-match");
  const result = screen.getByText("没有匹配的智能体。");
  expect(result.closest('[data-slot="settings-empty"]')).toHaveAttribute(
    "data-kind",
    "search",
  );
  await user.click(screen.getByRole("button", { name: "清除筛选" }));
  expect(search).toHaveValue("");
  expect(screen.getByRole("radio", { name: "全部" })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  expect(screen.queryByText("没有匹配的智能体。")).toBeNull();
});

it("旧链接中的智能体不存在时保留返回入口", async () => {
  const { onBack } = show("removed-agent");
  const title = await screen.findByText("未找到此智能体。");
  expect(title.closest('[data-slot="settings-empty"]')).toHaveAttribute(
    "data-kind",
    "agents",
  );
  await userEvent.click(screen.getByRole("button", { name: "返回智能体" }));
  expect(onBack).toHaveBeenCalledOnce();
  expect(modelCatalog).not.toHaveBeenCalled();
});

it("停用当前默认智能体仍保留已保存的默认身份和模型", async () => {
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("switch", { name: "启用 Codex" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { runtimeId: "codex" },
        body: expect.objectContaining({
          enabled: false,
          isDefault: true,
          defaultModel: "model-a",
          defaultReasoning: "high",
        }),
      }),
      expect.anything(),
    ),
  );
  expect(modelCatalog).toHaveBeenCalledOnce();
});

it("程序就绪但认证未知时列表不宣称已连接", async () => {
  runtimeRows.current[0] = { ...runtimeRows.current[0], auth: "unknown" };
  show();
  const row = await screen.findByRole("button", {
    name: /Codex/,
    expanded: true,
  });
  expect(row).toHaveTextContent("可用");
  expect(row).not.toHaveTextContent("已连接");
});

it.each(["system", "work"])(
  "进入设置后按已保存的 %s 账号与模型直接显示受支持的推理和 Fast",
  async (accountId) => {
    runtimeRows.current[0] = {
      ...runtimeRows.current[0],
      defaultAccountId: accountId === "system" ? "" : accountId,
      models: [{ id: "model-a", name: "过期快照" }],
    };
    runtimeRows.current[2] = {
      ...runtimeRows.current[2],
      defaultModel: "another",
      auth: "ok",
      state: "ready",
    };
    const { client } = show();
    expect(await screen.findByRole("combobox", { name: "Fast" })).toBeVisible();
    expect(
      screen.getByRole("combobox", { name: "思考强度" }),
    ).toHaveTextContent("High");
    expect(
      screen.getByRole("combobox", { name: "对话模型" }),
    ).toHaveTextContent("Model A");
    expect(modelCatalog).toHaveBeenCalledOnce();
    expect(modelCatalog).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { runtimeId: "codex" },
        query: { accountId },
      }),
    );
    if (accountId === "system")
      expect(client.getQueryData(["accounts"])).toBeUndefined();
    expect(update).not.toHaveBeenCalled();
  },
);

it.each([
  { enabled: false },
  { installed: false },
  { auth: "missing" },
  { defaultAccountId: "unavailable" },
  { defaultAccountId: "deleted" },
])("不主动读取无效的已保存模型目录 %j", async (changes) => {
  runtimeRows.current[0] = { ...runtimeRows.current[0], ...changes };
  const { client } = show();
  await screen.findByRole("combobox", { name: "对话模型" });
  if ("defaultAccountId" in changes) {
    await waitFor(() =>
      expect(client.getQueryData(["accounts"])).toBeDefined(),
    );
  }
  expect(screen.queryByRole("combobox", { name: "Fast" })).toBeNull();
  expect(modelCatalog).not.toHaveBeenCalled();
});

it.each([undefined, "codex"])(
  "后台设置页面 %s 不启动模型读取，激活后显示已保存的能力",
  async (id) => {
    scene.active = false;
    const { navigate } = show(id);
    await screen.findByRole("combobox", { name: id ? "默认模型" : "对话模型" });
    expect(modelCatalog).not.toHaveBeenCalled();
    scene.active = true;
    navigate(id);
    expect(await screen.findByRole("combobox", { name: "Fast" })).toBeVisible();
    expect(modelCatalog).toHaveBeenCalledOnce();
  },
);

it.each([undefined, "codex"])(
  "从 %s 切换页面时保留保存锁，避免基于旧快照重复写入",
  async (from) => {
    const user = userEvent.setup();
    let finish!: () => void;
    const saving = new Promise<void>((resolve) => {
      finish = resolve;
    });
    update.mockImplementationOnce(async () => {
      await saving;
      runtimeRows.current = runtimeRows.current.map((item) =>
        item.id === "codex" ? { ...item, enabled: false } : item,
      );
      return undefined;
    });
    const { navigate } = show(from);
    const to = from ? undefined : "codex";
    await user.click(
      await screen.findByRole("switch", {
        name: from ? "启用智能体" : "启用 Codex",
      }),
    );
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    navigate(to);
    const toggle = await screen.findByRole("switch", {
      name: to ? "启用智能体" : "启用 Codex",
    });
    expect(toggle).toBeDisabled();
    expect(
      screen.getByRole("combobox", { name: to ? "默认模型" : "对话模型" }),
    ).toBeDisabled();
    await user.click(toggle);
    expect(update).toHaveBeenCalledOnce();
    finish();
    await waitFor(() => {
      expect(toggle).toBeEnabled();
      expect(toggle).not.toBeChecked();
    });
  },
);

it("默认模型说明展示本机已有的模型，未打开菜单时不额外读取账号或目录", async () => {
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    defaultModel: "",
    models: [
      { id: "a", name: "Alpha" },
      { id: "b", name: "Beta" },
      { id: "c", name: "Gamma" },
    ],
  };
  const { client } = show();
  const title = await screen.findByText("跟随智能体时，会用哪个模型？");
  const inset = title.closest('[data-slot="settings-inset"]');
  expect(inset).toHaveTextContent("Codex 在当前账号下的默认模型");
  const preview = inset?.querySelector(".ui-mw");
  expect(preview).toHaveAttribute("aria-hidden", "true");
  expect(preview).not.toHaveAttribute("data-still");
  expect(preview).toHaveTextContent("Alpha");
  expect(preview).toHaveTextContent("Beta");
  expect(preview?.querySelector("[data-active]")).toHaveTextContent(
    "跟随智能体",
  );
  expect(modelCatalog).not.toHaveBeenCalled();
  expect(client.getQueryData(["accounts"])).toBeUndefined();
  expect(update).not.toHaveBeenCalled();
});

it("新对话按智能体、账号、模型排列，继承模型时不展示额外参数", async () => {
  const user = userEvent.setup();
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    defaultModel: "",
    defaultReasoning: "",
  };
  show();
  await screen.findByRole("heading", { name: "新对话默认设置" });
  const selects = screen.getAllByRole("combobox");
  expect(selects).toHaveLength(3);
  expect(selects[0]).toHaveAccessibleName("默认智能体");
  expect(selects[1]).toHaveAccessibleName("Codex 默认账号");
  expect(selects[2]).toHaveAccessibleName("对话模型");
  expect(selects[2]).toHaveTextContent("跟随智能体");
  const preview = document.querySelector(".ui-mw");
  expect(preview).toHaveAttribute("data-still");
  expect(preview).toHaveTextContent("Codex");
  expect(preview).toHaveTextContent("内置账号");
  expect(modelCatalog).not.toHaveBeenCalled();
  await user.click(screen.getByRole("combobox", { name: "对话模型" }));
  await user.click(await screen.findByRole("option", { name: "Model B" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { runtimeId: "codex" },
        body: expect.objectContaining({
          isDefault: true,
          defaultModel: "model-b",
          defaultReasoning: "",
          defaultFast: undefined,
        }),
      }),
      expect.anything(),
    ),
  );
  expect(modelCatalog).toHaveBeenCalledOnce();
});
it("从已确认的账号读取模型，按具体模型能力展开或隐藏新对话参数", async () => {
  const user = userEvent.setup();
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    defaultModel: "",
    defaultReasoning: "",
    models: [{ id: "private", name: "原账号专属模型" }],
  };
  const confirm = (patch: Record<string, unknown>) => {
    update.mockImplementationOnce(async () => {
      runtimeRows.current = runtimeRows.current.map((runtime) =>
        runtime.id === "codex" ? { ...runtime, ...patch } : runtime,
      );
      return undefined;
    });
  };
  show();
  await user.click(
    await screen.findByRole("combobox", { name: "Codex 默认账号" }),
  );
  confirm({ defaultAccountId: "work" });
  await user.click(await screen.findByRole("option", { name: "工作账号" }));
  await waitFor(() =>
    expect(
      screen.getByRole("combobox", { name: "Codex 默认账号" }),
    ).toHaveTextContent("工作账号"),
  );
  expect(modelCatalog).not.toHaveBeenCalled();
  expect(document.querySelector(".ui-mw")).toHaveTextContent("工作账号");
  expect(document.querySelector(".ui-mw")).not.toHaveTextContent(
    "原账号专属模型",
  );
  await user.click(screen.getByRole("combobox", { name: "对话模型" }));
  const model = await screen.findByRole("option", { name: "Model A" });
  expect(document.querySelector(".ui-mw")).toHaveTextContent("Model A");
  expect(document.querySelector(".ui-mw")).not.toHaveTextContent(
    "原账号专属模型",
  );
  expect(modelCatalog).toHaveBeenCalledWith(
    expect.objectContaining({
      path: { runtimeId: "codex" },
      query: { accountId: "work" },
    }),
  );
  expect(screen.queryByRole("combobox", { name: "思考强度" })).toBeNull();
  confirm({ defaultModel: "model-a" });
  await user.click(model);
  expect(
    await screen.findByRole("combobox", { name: "思考强度" }),
  ).toBeVisible();
  expect(document.querySelector(".ui-mw")).toBeNull();
  expect(screen.getByRole("combobox", { name: "Fast" })).toBeVisible();
  await user.click(screen.getByRole("combobox", { name: "对话模型" }));
  confirm({ defaultModel: "model-b" });
  await user.click(await screen.findByRole("option", { name: "Model B" }));
  await waitFor(() =>
    expect(screen.queryByRole("combobox", { name: "Fast" })).toBeNull(),
  );
  expect(screen.queryByRole("combobox", { name: "思考强度" })).toBeNull();
});

it("更换默认智能体后使用其保存的账号和模型，不复制上一智能体的参数", async () => {
  const user = userEvent.setup();
  runtimeRows.current[2] = {
    ...runtimeRows.current[2],
    auth: "ok",
    state: "ready",
    defaultModel: "kimi-default",
    defaultPermissionLevel: "default",
  };
  show();
  update.mockImplementationOnce(async () => {
    runtimeRows.current = runtimeRows.current.map((item) => ({
      ...item,
      isDefault: item.id === "kimi",
    }));
    return undefined;
  });
  await user.click(await screen.findByRole("combobox", { name: "默认智能体" }));
  await user.click(screen.getByRole("option", { name: "Kimi" }));
  expect(
    await screen.findByRole("combobox", { name: "Kimi 默认账号" }),
  ).toBeVisible();
  expect(screen.getByRole("combobox", { name: "对话模型" })).toHaveTextContent(
    "kimi-default",
  );
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      path: { runtimeId: "kimi" },
      body: expect.objectContaining({
        isDefault: true,
        defaultAccountId: "",
        defaultModel: "kimi-default",
        defaultReasoning: "",
        defaultPermissionLevel: "default",
      }),
    }),
    expect.anything(),
  );
  expect(modelCatalog).toHaveBeenCalledTimes(2);
  expect(modelCatalog).toHaveBeenLastCalledWith(
    expect.objectContaining({ path: { runtimeId: "kimi" } }),
  );
});

it("列表切换账号沿用权限与启用状态，清空原账号模型相关默认值", async () => {
  const user = userEvent.setup();
  runtimeRows.current[0] = { ...runtimeRows.current[0], defaultFast: true };
  show();
  await user.click(
    await screen.findByRole("combobox", { name: "Codex 默认账号" }),
  );
  expect(
    await screen.findByRole("option", { name: "未登录账号" }),
  ).toHaveAttribute("aria-disabled", "true");
  await user.click(screen.getByRole("option", { name: "工作账号" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { runtimeId: "codex" },
        body: expect.objectContaining({
          defaultAccountId: "work",
          defaultModel: "",
          defaultReasoning: "",
          defaultFast: undefined,
          enabled: true,
          defaultPermissionLevel: "auto",
          isDefault: true,
        }),
      }),
      expect.anything(),
    ),
  );
});

it("详情改变默认模型即时保存且保留启用配置", async () => {
  const user = userEvent.setup();
  show("codex");
  const model = await screen.findByRole("combobox", { name: "默认模型" });
  // 后台目录即使暂时不返回，也不应延长已确认默认值写入的禁用时间。
  modelCatalog.mockImplementation(() => new Promise(() => {}));
  await user.click(model);
  await user.click(await screen.findByRole("option", { name: "Model B" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { runtimeId: "codex" },
        body: expect.objectContaining({
          enabled: true,
          defaultModel: "model-b",
          defaultReasoning: "",
        }),
      }),
      expect.anything(),
    ),
  );
  await waitFor(() => expect(model).not.toBeDisabled());
});
it("切换详情账号清除旧账号模型默认值", async () => {
  const user = userEvent.setup();
  show("codex");
  await user.click(await screen.findByRole("button", { name: "选择工作账号" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          defaultAccountId: "work",
          defaultModel: "",
          defaultReasoning: "",
        }),
      }),
      expect.anything(),
    ),
  );
});

it.each(["账号", "版本"])(
  "切换详情%s失败仅在对应行展示一次错误",
  async (type) => {
    const user = userEvent.setup();
    runtimeRows.current[0] = {
      ...runtimeRows.current[0],
      resolvedBinary: "/cli/old/codex",
      installations: [
        { path: "/cli/old/codex", version: "1.2.3", available: true },
        { path: "/cli/new/codex", version: "2.0.0", available: true },
      ],
    };
    update.mockRejectedValueOnce(new Error("保存失败"));
    show("codex");
    if (type === "账号") {
      await user.click(
        await screen.findByRole("button", { name: "选择工作账号" }),
      );
    } else {
      await user.click(await screen.findByRole("combobox", { name: "版本" }));
      await user.click(await screen.findByRole("option", { name: /2.0.0/ }));
    }
    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败");
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "启用智能体" })).toBeEnabled(),
    );
    expect(screen.getAllByText("保存失败")).toHaveLength(1);
  },
);

it("详情使用共享悬停返回操作回到智能体列表", async () => {
  const { onBack } = show("codex");
  await userEvent.click(
    await screen.findByRole("button", { name: "返回智能体" }),
  );
  expect(onBack).toHaveBeenCalledOnce();
});

it("保存账号后回读失败时禁止用旧配置覆盖，重试后沿用新账号", async () => {
  const user = userEvent.setup();
  const { navigate } = show();
  await user.click(
    await screen.findByRole("combobox", { name: "Codex 默认账号" }),
  );
  list.mockRejectedValueOnce(new Error("回读失败"));
  await user.click(await screen.findByRole("option", { name: "工作账号" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("回读失败");
  expect(screen.getByRole("switch", { name: "启用 Codex" })).toBeDisabled();
  navigate("codex");
  const toggle = await screen.findByRole("switch", { name: "启用智能体" });
  expect(toggle).toBeDisabled();
  await user.click(toggle);
  expect(update).toHaveBeenCalledOnce();
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    defaultAccountId: "work",
    defaultModel: "",
  };
  await user.click(screen.getByRole("button", { name: "重试" }));
  await waitFor(() => expect(toggle).toBeEnabled());
  await user.click(toggle);
  await waitFor(() =>
    expect(update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          defaultAccountId: "work",
          defaultModel: "",
          enabled: false,
        }),
      }),
      expect.anything(),
    ),
  );
});

it("后台读取失败保留已有智能体并允许重试", async () => {
  const { client } = show();
  await screen.findByRole("button", { name: "打开Codex" });
  list.mockRejectedValue(new Error("连接失败"));
  await client.invalidateQueries({ queryKey: ["runtimes"] });
  expect(await screen.findByRole("alert")).toHaveTextContent("连接失败");
  expect(screen.getByRole("button", { name: "打开Codex" })).toBeVisible();
  expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
});

it("Fast 缺省保留继承选项，选择关闭后保存显式值", async () => {
  modelCatalog.mockResolvedValue({
    data: {
      runtimeId: "codex",
      accountId: "system",
      state: "fresh",
      defaultModel: "model-a",
      models: [
        {
          id: "model-a",
          name: "Model A",
          configurationKnown: true,
          permissionLevels: ["auto"],
          fastSupported: true,
          defaultFast: true,
        },
      ],
    },
  });
  const user = userEvent.setup();
  show("codex");
  const fast = await screen.findByRole("combobox", { name: "Fast" });
  expect(fast).toHaveTextContent("默认");
  await user.click(fast);
  await user.click(await screen.findByRole("option", { name: "关闭" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({ defaultFast: false }),
      }),
      expect.anything(),
    ),
  );
});
it("详情首次请求失败仅显示读取错误和重试，不声称智能体不存在", async () => {
  list.mockRejectedValue(new Error("连接失败"));
  show("codex");
  expect(await screen.findByRole("alert")).toHaveTextContent("连接失败");
  expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
  expect(screen.queryByText("未找到此智能体。")).not.toBeInTheDocument();
});

it("详情启用和权限集中在名称右侧，不再重复用途和程序配置", async () => {
  show("codex");
  const header = (
    await screen.findByRole("heading", { name: "Codex" })
  ).closest("header");
  if (!header) throw new Error("缺少详情身份头");
  expect(
    within(header).getByRole("switch", { name: "启用智能体" }),
  ).toBeVisible();
  expect(
    within(header).getByRole("button", { name: "默认权限" }),
  ).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "用途" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "配置" }),
  ).not.toBeInTheDocument();
});
it("重新检测操作位于搜索框右侧且没有重复底部操作行", async () => {
  show();
  await screen.findByRole("button", { name: "打开Codex" });
  const check = screen.getByRole("button", { name: "重新检测" });
  const search = screen.getByRole("searchbox", { name: "搜索智能体和模型" });
  expect(check).toHaveTextContent("重新检测");
  expect(check.querySelector("svg")).toHaveClass("lucide-rotate-cw");
  expect(
    search.compareDocumentPosition(check) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(screen.getAllByRole("button", { name: "重新检测" })).toHaveLength(1);
});
it("确认模型目录为空时保留当前值和刷新，重读后可再次选择", async () => {
  const user = userEvent.setup();
  modelCatalog.mockResolvedValueOnce({
    data: {
      runtimeId: "codex",
      accountId: "system",
      state: "fresh",
      models: [],
    },
  });
  show("codex");
  const empty = await screen.findByText("当前账号暂无可用模型。");
  expect(empty.closest('[data-slot="settings-empty"]')).toHaveAttribute(
    "data-kind",
    "models",
  );
  const picker = screen.getByRole("combobox", { name: "默认模型" });
  expect(picker).toHaveTextContent("model-a");
  expect(picker).toBeDisabled();
  await user.click(screen.getByRole("button", { name: "刷新模型" }));
  await waitFor(() => expect(picker).toBeEnabled());
  expect(picker).toHaveTextContent("Model A");
  expect(screen.queryByText("当前账号暂无可用模型。")).toBeNull();
  expect(modelCatalog).toHaveBeenCalledTimes(2);
  expect(update).not.toHaveBeenCalled();
});

it("Claude 已保存模型不在目录时保留提示和改选操作，不显示空目录", async () => {
  const user = userEvent.setup();
  runtimeRows.current = [
    {
      ...runtimeRows.current[0],
      id: "claude",
      name: "Claude",
      defaultModel: "missing-model",
    },
  ];
  show("claude");
  const notice = await screen.findByText("当前模型不在目录中，请选择其他模型");
  expect(notice).toHaveAttribute("role", "status");
  expect(notice.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  expect(document.querySelector('[data-kind="models"]')).toBeNull();
  const picker = screen.getByRole("combobox", { name: "默认模型" });
  expect(picker).toHaveTextContent("missing-model");
  await user.click(picker);
  await user.click(await screen.findByRole("option", { name: "Model A" }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { runtimeId: "claude" },
        body: expect.objectContaining({ defaultModel: "model-a" }),
      }),
      expect.anything(),
    ),
  );
});

it("模型目录不可用使用翻译文案，不显示原生诊断代码", async () => {
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    diagnostics: [
      {
        code: "ACP_OPTIONS_UNAVAILABLE",
        level: "warning",
        message: "catalog_unavailable",
      },
    ],
  };
  modelCatalog.mockResolvedValue({
    data: {
      runtimeId: "codex",
      accountId: "system",
      state: "unavailable",
      errorCode: "catalog_unavailable",
      models: [],
    },
  });
  show("codex");
  expect(await screen.findByText("无法读取模型目录")).toBeVisible();
  expect(document.querySelector('[data-kind="models"]')).toBeNull();
  expect(screen.queryByText("catalog_unavailable")).not.toBeInTheDocument();
  expect(screen.queryByText("agents.diagnostics")).not.toBeInTheDocument();
});

it("安装进行中禁用配置，详情不再重复重新检测", async () => {
  installationState.current = "installing";
  show("codex");
  await waitFor(() =>
    expect(screen.getByRole("switch", { name: "启用智能体" })).toBeDisabled(),
  );
  expect(screen.getByRole("button", { name: "默认权限" })).toBeDisabled();
  expect(
    screen.queryByRole("button", { name: "重新检测" }),
  ).not.toBeInTheDocument();
  expect(
    await screen.findByRole("combobox", { name: "默认模型" }),
  ).toBeDisabled();
});

it("重启使用单图标且仍按真实智能体提交", async () => {
  show("codex");
  const restart = await screen.findByRole("button", { name: "重启Codex" });
  expect(restart.textContent).toBe("");
  expect(restart.querySelector("svg")).toHaveClass("lucide-power");
  expect(restart).not.toHaveClass("border");
  await userEvent.click(restart);
  await waitFor(() =>
    expect(refresh).toHaveBeenCalledWith(
      expect.objectContaining({ path: { runtimeId: "codex" } }),
      expect.anything(),
    ),
  );
});

it("程序快照确认已删除时不沿用旧列表的连接状态和可编辑模型", async () => {
  installationState.installed = false;
  show("codex");
  await waitFor(() =>
    expect(
      screen.queryByRole("combobox", { name: "默认模型" }),
    ).not.toBeInTheDocument(),
  );
  expect(await screen.findByRole("heading", { name: "登录" })).toBeVisible();
  expect(
    screen
      .getByText("安装 Codex 后即可配置账号。")
      .closest('[data-slot="settings-empty"]'),
  ).toHaveAttribute("data-kind", "account");
  expect(screen.queryByText("已连接")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "重启Codex" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "默认权限" })).toBeDisabled();
});

it("Pi 空模型目录提供配置提示而非重试提示", async () => {
  runtimeRows.current = [
    {
      id: "pi",
      baseRuntimeId: "pi",
      name: "Pi",
      installed: true,
      enabled: true,
      state: "ready",
      auth: "unknown",
      models: [],
    },
  ];
  modelCatalog.mockResolvedValue({
    data: { runtimeId: "pi", accountId: "system", state: "fresh", models: [] },
  });
  show("pi");
  expect(
    await screen.findByText("尚无可用模型，请配置账号或模型"),
  ).toBeVisible();
});

it("多个本机版本可在版本行切换并保留默认设置", async () => {
  const user = userEvent.setup();
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    resolvedBinary: "/cli/old/codex",
    installations: [
      { path: "/cli/old/codex", version: "1.2.3", available: true },
      { path: "/cli/new/codex", version: "2.0.0", available: true },
    ],
  };
  show("codex");
  await user.click(await screen.findByRole("combobox", { name: "版本" }));
  await user.click(await screen.findByRole("option", { name: /2.0.0/ }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.objectContaining({
          installationPath: "/cli/new/codex",
          defaultModel: "model-a",
          defaultReasoning: "high",
        }),
      }),
      expect.anything(),
    ),
  );
});

it("同版本的多个路径只展示当前选中的入口", async () => {
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    resolvedBinary: "/bin/codex",
    installations: [
      {
        path: "/packages/codex.js",
        version: "codex-cli v1.2.3",
        available: true,
      },
      { path: "/bin/codex", version: "1.2.3", available: true },
    ],
  };
  show("codex");
  expect(await screen.findByTitle("/bin/codex")).toHaveTextContent("1.2.3");
  expect(screen.queryByText("/bin/codex")).not.toBeInTheDocument();
  expect(screen.queryByTitle("/packages/codex.js")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("combobox", { name: "版本" }),
  ).not.toBeInTheDocument();
  expect(update).not.toHaveBeenCalled();
});

it("不同版本仍可切换，版本未知的安装保留各自路径", async () => {
  const user = userEvent.setup();
  runtimeRows.current[0] = {
    ...runtimeRows.current[0],
    resolvedBinary: "/bin/codex",
    installations: [
      {
        path: "/packages/codex.js",
        version: "codex-cli v1.2.3",
        available: true,
      },
      { path: "/bin/codex", version: "1.2.3", available: true },
      { path: "/older/codex", version: "1.2.3-alpha.1", available: true },
      { path: "/unknown-one/codex", available: true },
      { path: "/unknown-two/codex", version: "unknown", available: true },
    ],
  };
  show("codex");
  await user.click(await screen.findByRole("combobox", { name: "版本" }));

  expect(
    await screen.findByRole("option", { name: /\/bin\/codex$/ }),
  ).toBeVisible();
  expect(
    screen.queryByRole("option", { name: /packages/ }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("option", { name: /1.2.3-alpha.1/ })).toBeVisible();
  expect(screen.getByRole("option", { name: /unknown-one/ })).toBeVisible();
  expect(screen.getByRole("option", { name: /unknown-two/ })).toBeVisible();
});
