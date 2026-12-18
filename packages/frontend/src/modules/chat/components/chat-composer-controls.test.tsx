import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { usesNativeModelCatalog } from "@/shared/api/runtime-queries";
import "@/shared/i18n";

vi.mock("@/shared/platform", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isDesktopRuntime: () => true,
}));
import { TooltipProvider } from "@/shared/ui/tooltip";
import {
  useChatComposerControls,
  type ChatExecutionSelectionPatch,
} from "./chat-composer-controls";
import { ExecutionPicker } from "@/shared/ui/execution-picker";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";
import { ChatComposer } from "../ordinary-conversation/controls/composer";

vi.mock("@/shared/api/generated/@tanstack/react-query.gen", () => ({
  listAiAccountsOptions: () => ({
    queryKey: ["accounts"],
    queryFn: async () => ({
      resources: [
        {
          id: "anthropic-account",
          runtimeId: "claude",
          name: "Anthropic 账号",
          selectedModels: ["anthropic-model"],
          endpoint: {
            protocol: "anthropic-messages",
            baseUrl: "https://api.anthropic.com",
          },
        },
        {
          id: "deepseek-account",
          runtimeId: "codex",
          name: "DeepSeek",
          selectedModels: ["deepseek-flash"],
          endpoint: {
            protocol: "openai-responses",
            baseUrl: "https://api.deepseek.com",
          },
        },
        {
          id: "gpt-subscription",
          runtimeId: "codex",
          name: "ChatGPT 订阅",
          authMode: "subscription",
          endpoint: {
            protocol: "openai-responses",
            baseUrl: "https://api.openai.com/v1",
          },
        },
      ],
    }),
  }),
}));

vi.mock("@/shared/hooks/use-execution-selection", () => ({
  useExecutionSelection: ({
    runtime,
  }: {
    runtime?: (typeof runtimes)[number];
  }) => ({
    models: runtime?.models ?? [],
    defaultModel: runtime?.defaultModel,
    catalogState: "fresh",
    catalogPending: false,
  }),
}));

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
});
afterAll(() => {
  Reflect.deleteProperty(Element.prototype, "hasPointerCapture");
});

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: false } },
});

function renderControls(
  onChange: (patch: ChatExecutionSelectionPatch) => void,
  availableRuntimes = runtimes,
  activeChatId?: string,
  simplified = false,
  projectScope?: "team",
) {
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <Controls
            activeChatId={activeChatId}
            onChange={onChange}
            availableRuntimes={availableRuntimes}
            simplified={simplified}
            projectScope={projectScope}
          />
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

const runtimes = ["kimi", "cursor", "pi", "claude", "codex", "workbuddy"].map(
  (id) => ({
    id,
    name: id === "cursor" ? "Cursor CLI" : id,
    enabled: true,
    installed: true,
    state: "ready",
    defaultModel: `${id}-default`,
    defaultReasoning: "medium",
    models: [
      { id: `${id}-default`, name: `${id} Default` },
      { id: `${id}/model`, name: `${id} Model` },
    ],
  }),
);

function Controls({
  activeChatId,
  onChange,
  availableRuntimes = runtimes,
  simplified,
  projectScope,
}: {
  activeChatId?: string;
  onChange: (patch: ChatExecutionSelectionPatch) => void;
  availableRuntimes?: typeof runtimes;
  simplified: boolean;
  projectScope?: "team";
}) {
  const [selection, setSelection] = useState({
    accountId: "system",
    runtimeId: "kimi",
    model: "kimi-default",
  });
  const selected = runtimes.find(
    (runtime) => runtime.id === selection.runtimeId,
  );
  const nativeCatalog = usesNativeModelCatalog(selected?.id);
  const model = selection.model || selected?.defaultModel || "";
  const controls = useChatComposerControls({
    catalogState: nativeCatalog ? "fresh" : undefined,
    modelOptionsOverride: nativeCatalog ? selected?.models : undefined,
    selectedAccountId: selection.accountId,
    activeChatId,
    projects: [],
    projectScope,
    runtimes: availableRuntimes,
    runtimeId: selection.runtimeId,
    selectedRuntime: selected,
    selectedModel: model,
    selectedModelName:
      selected?.models.find((option) => option.id === model)?.name ?? "",
    selectedPermissionLevel: "default",
    supportedPermissions: new Set(["default"]),
    selectedReasoning: "medium",
    historicalRuntimeDisabled: false,
    workspaceDirectory: "/managed/chat-workspace",
    workspaceLabel: "Work",
    onPickDirectory: () => {},
    onSelectManaged: () => {},
    onSelectProject: () => {},
    updateExecutionSelection: (patch) => {
      onChange(patch);
      setSelection((current) => ({ ...current, ...patch }));
    },
  });
  if (simplified) {
    return (
      <OrdinaryConversationContext value={{}}>
        <ChatComposer>
          {controls.renderContextStrip("approval")}
          {controls.renderComposerSettings()}
        </ChatComposer>
      </OrdinaryConversationContext>
    );
  }
  return (
    <>
      {controls.renderContextStrip()}
      {controls.renderComposerSettings()}
    </>
  );
}

it("团队范围的项目菜单显示团队项目", async () => {
  const user = userEvent.setup();
  renderControls(vi.fn(), runtimes, undefined, false, "team");
  await user.click(screen.getByRole("button", { name: "Work" }));
  const projects = screen.getByRole("menuitem", { name: "项目" });
  projects.focus();
  await user.keyboard("{ArrowRight}");
  expect(await screen.findByText("团队项目")).toBeVisible();
});

it("紧凑输入框复用普通会话的权限菜单和模型选择器", async () => {
  const user = userEvent.setup();
  renderControls(vi.fn(), runtimes, undefined, true);

  const permission = screen.getByRole("button", { name: "执行权限：默认权限" });
  const model = screen.getByTestId("composer-model-control");
  expect(screen.getAllByTestId("composer-permission-control")).toHaveLength(1);
  expect(permission).toHaveTextContent("默认权限");
  expect(model).toHaveTextContent("kimi Default");
  expect(model).toHaveAccessibleName(/选择模型/);

  await user.click(permission);
  expect(screen.getByRole("option", { name: /^默认权限/ })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await user.keyboard("{Escape}");
  await user.click(model);
  expect(screen.getByRole("dialog", { name: "选择模型" })).toBeVisible();
});

it.each(["codex", "claude", "cursor", "pi", "workbuddy"])(
  "预览 %s 目录后一次提交智能体、账号与模型",
  async (id) => {
    const user = userEvent.setup();
    const changed = vi.fn();
    renderControls(changed);
    await user.click(screen.getByTestId("composer-model-control"));
    await user.click(
      screen.getByRole("button", { name: new RegExp(`^${id}$`, "i") }),
    );
    expect(changed).not.toHaveBeenCalled();
    await user.type(
      screen.getByRole("searchbox", { name: "搜索模型" }),
      "/model",
    );
    expect(
      screen.queryByRole("radio", { name: `${id} Default` }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("radio", { name: `${id} Model` }));
    expect(changed).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        runtimeId: id,
        accountId: "system",
        model: `${id}/model`,
      }),
    );
    expect(screen.getByTestId("composer-model-control")).toHaveAccessibleName(
      new RegExp(`${id} Model`),
    );
    expect(screen.getByRole("dialog", { name: "选择模型" })).toBeVisible();
    expect(screen.getByRole("radio", { name: `${id} Model` })).toBeChecked();
  },
);

it("目录刷新失败时用感叹号提示并允许选择已有模型", async () => {
  const user = userEvent.setup();
  const onModel = vi.fn();
  const models = [
    { id: "cursor-first", name: "Cursor First" },
    { id: "cursor-second", name: "Cursor Second" },
  ];
  const runtime = {
    id: "cursor",
    enabled: true,
    installed: true,
    state: "ready",
    models,
  };
  render(
    <ExecutionPicker
      runtimes={[runtime]}
      accounts={[]}
      runtime={runtime}
      accountId="system"
      models={models}
      modelId="cursor-first"
      modelName="Cursor First"
      reasoning=""
      allowDefaultReasoning
      catalogState="stale"
      catalogIssue="catalogStale"
      onRefresh={vi.fn()}
      onModel={onModel}
      onReasoning={vi.fn()}
      onFast={vi.fn()}
    />,
  );
  await user.click(screen.getByTestId("composer-model-control"));
  expect(screen.getByRole("status")).toHaveTextContent("模型目录刷新失败");
  expect(screen.queryByText(/已保留上次结果/)).not.toBeInTheDocument();
  const option = screen.getByRole("radio", { name: "Cursor Second" });
  expect(option).toBeEnabled();
  await user.click(option);
  expect(onModel).toHaveBeenCalledExactlyOnceWith(runtime, "system", models[1]);
});

it("已有对话的输入框不展示 Git 分支控件", () => {
  renderControls(vi.fn(), runtimes, "chat-1");
  expect(screen.getByTestId("composer-workspace-control")).toBeInTheDocument();
  expect(
    screen.queryByTestId("composer-branch-control"),
  ).not.toBeInTheDocument();
});

it("已有对话时锁定工作区选择并提示开启新对话", async () => {
  const user = userEvent.setup();
  renderControls(vi.fn(), runtimes, "chat-1");

  const control = screen.getByTestId("composer-workspace-control");
  expect(control.tagName).toBe("SPAN");
  await user.click(control);
  expect(screen.queryByText("本地目录")).not.toBeInTheDocument();

  expect(control).toHaveAttribute("title", "如需修改目录请开启新对话");
});

it("目录隐藏未安装的智能体并只展示兼容账号", async () => {
  const user = userEvent.setup();
  const availableRuntimes = [
    ...runtimes,
    {
      id: "missing",
      name: "Missing",
      enabled: true,
      installed: false,
      state: "unavailable",
      defaultModel: "",
      defaultReasoning: "",
      models: [],
    },
  ];
  const changed = vi.fn();
  renderControls(changed, availableRuntimes);
  await user.click(screen.getByTestId("composer-model-control"));
  expect(
    screen.queryByRole("button", { name: "Missing" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^claude$/i }));
  await user.click(screen.getByRole("combobox", { name: "账号" }));
  expect(
    screen.queryByRole("option", { name: "DeepSeek" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "Anthropic 账号" }));
  expect(changed).not.toHaveBeenCalled();
  await user.click(screen.getByRole("radio", { name: "claude Model" }));
  expect(changed).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      runtimeId: "claude",
      accountId: "anthropic-account",
      model: "claude/model",
    }),
  );
});

it("聊天切换同协议 Profile 时只展示目标账号，并采用目标默认账号和模型", async () => {
  const user = userEvent.setup();
  const onModel = vi.fn();
  const root = {
    id: "codex",
    enabled: true,
    installed: true,
    state: "ready",
    defaultModel: "root-default",
    models: [{ id: "root-default", name: "Root Default" }],
  };
  const profile = {
    id: "profile:work",
    baseRuntimeId: "codex",
    name: "Work Codex",
    enabled: true,
    installed: true,
    state: "ready",
    defaultAccountId: "profile-account",
    defaultModel: "profile-default",
    models: [{ id: "profile-default", name: "Profile Default" }],
  };
  render(
    <ExecutionPicker
      runtimes={[root, profile]}
      accounts={[
        {
          id: "root-account",
          runtimeId: "codex",
          name: "Root Account",
          endpoint: {
            protocol: "openai-responses",
            baseUrl: "https://api.example.test/v1",
          },
        },
        {
          id: "profile-account",
          runtimeId: "profile:work",
          name: "Profile Account",
          endpoint: {
            protocol: "openai-responses",
            baseUrl: "https://api.example.test/v1",
          },
        },
      ]}
      runtime={root}
      accountId="root-account"
      models={root.models}
      modelId="root-default"
      modelName="Root Default"
      reasoning=""
      allowDefaultReasoning
      catalogState="fresh"
      onModel={onModel}
      onReasoning={vi.fn()}
      onFast={vi.fn()}
    />,
  );
  await user.click(screen.getByTestId("composer-model-control"));
  await user.click(screen.getByRole("button", { name: "Work Codex" }));
  expect(
    screen.queryByRole("radio", { name: "Root Default" }),
  ).not.toBeInTheDocument();
  expect(screen.getByRole("combobox", { name: "账号" })).toHaveTextContent(
    "Profile Account",
  );
  await user.click(screen.getByRole("combobox", { name: "账号" }));
  expect(
    screen.queryByRole("option", { name: "Root Account" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "Profile Account" }));
  await user.click(screen.getByRole("radio", { name: "Profile Default" }));
  expect(onModel).toHaveBeenCalledExactlyOnceWith(
    profile,
    "profile-account",
    profile.models[0],
  );
});

it("模型行展示已知的上下文档位，并将 OpenCode 免费模型放到前面", async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  const fixtures = [
    ...runtimes.map((runtime) =>
      runtime.id === "cursor"
        ? {
            ...runtime,
            models: [
              {
                id: "gpt-5.6-sol",
                name: "GPT-5.6 Sol",
                contextWindowTokens: 272_000,
                maxContextWindowTokens: 1_000_000,
                defaultReasoning: "medium",
                reasoningOptions: [{ id: "medium", name: "Medium" }],
              },
              { id: "gemini[reasoning=high]", name: "Gemini" },
            ],
          }
        : runtime,
    ),
    {
      id: "opencode",
      name: "OpenCode",
      enabled: true,
      installed: true,
      state: "ready",
      defaultModel: "openai/paid",
      defaultReasoning: "",
      models: [
        { id: "openai/paid", name: "Paid Model" },
        { id: "opencode/free", name: "Beam Free" },
      ],
    },
  ];
  renderControls(changed, fixtures);
  await user.click(screen.getByTestId("composer-model-control"));
  await user.click(screen.getByRole("button", { name: "Cursor" }));
  expect(screen.getByRole("radio", { name: "GPT-5.6 Sol" })).toHaveTextContent(
    "272K / 1M · 中",
  );
  expect(screen.getByRole("radio", { name: "Gemini" })).toHaveTextContent("高");
  await user.click(screen.getByRole("button", { name: "OpenCode" }));
  const rows = screen.getAllByRole("radio");
  expect(rows[0]).toHaveTextContent("Beam Free免费");
  expect(rows[1]).toHaveTextContent("Paid Model默认");
  expect(changed).not.toHaveBeenCalled();
});

it("Qoder 直接展示原生模型，不隐藏默认档位或添加新模型分组", async () => {
  const user = userEvent.setup();
  const changed = vi.fn();
  const fixtures = [
    ...runtimes,
    {
      id: "qoder",
      name: "Qoder",
      enabled: true,
      installed: true,
      state: "ready",
      defaultModel: "qfmodel",
      defaultReasoning: "",
      models: [
        {
          id: "qfmodel",
          name: "Qwen3.8-Flash",
          group: "qoder/new",
          free: true,
          creditMultiplier: 0,
        },
        { id: "auto", name: "Auto", group: "qoder/default" },
        {
          id: "smodel",
          name: "Sonus",
          group: "qoder/new",
          creditMultiplier: 8,
        },
        { id: "custom-model", name: "Custom Model", group: "qoder/custom" },
      ],
    },
  ];
  renderControls(changed, fixtures);
  await user.click(screen.getByTestId("composer-model-control"));
  await user.click(screen.getByRole("button", { name: "Qoder" }));
  const sonus = screen.getByRole("radio", { name: "Sonus" });
  expect(screen.getByRole("radio", { name: "Auto" })).toBeEnabled();
  expect(
    screen.queryByRole("group", { name: "新模型" }),
  ).not.toBeInTheDocument();
  expect(sonus).toHaveTextContent("8×");
  const custom = screen.getByRole("radio", { name: "Custom Model" });
  expect(
    screen.queryByRole("group", { name: "自定义" }),
  ).not.toBeInTheDocument();
  expect(custom).toBeEnabled();
  const flash = screen.getByRole("radio", { name: "Qwen3.8-Flash" });
  expect(flash).toHaveTextContent("免费");
  expect(flash).toHaveTextContent("0×");
  await user.click(sonus);
  expect(changed).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ runtimeId: "qoder", model: "smodel" }),
  );
});

it("有效目录后台刷新只占用刷新按钮，不锁模型与推理选择", async () => {
  const user = userEvent.setup();
  const models = [
    { id: "first", name: "First" },
    { id: "second", name: "Second" },
  ];
  const runtime = {
    id: "codex",
    enabled: true,
    installed: true,
    state: "ready",
    models,
  };
  const refresh = vi.fn();
  const select = vi.fn();
  render(
    <ExecutionPicker
      runtimes={[runtime]}
      accounts={[]}
      runtime={runtime}
      accountId="system"
      models={models}
      modelId="first"
      modelName="First"
      reasoning="medium"
      reasoningOptions={[
        { id: "medium", name: "Medium" },
        { id: "high", name: "High" },
      ]}
      allowDefaultReasoning
      catalogState="fresh"
      pending={false}
      refreshing
      onRefresh={refresh}
      onModel={select}
      onReasoning={vi.fn()}
      onFast={vi.fn()}
    />,
  );
  await user.click(screen.getByTestId("composer-model-control"));
  const refreshButton = screen.getByRole("button", { name: "刷新模型列表" });
  expect(refreshButton).toBeDisabled();
  expect(refreshButton).toHaveAttribute("aria-busy", "true");
  const option = screen.getByRole("radio", { name: "Second" });
  expect(option).toBeEnabled();
  await user.click(option);
  expect(select).toHaveBeenCalledExactlyOnceWith(runtime, "system", models[1]);
  expect(refresh).not.toHaveBeenCalled();
});
