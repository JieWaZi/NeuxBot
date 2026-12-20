import {
  render as renderView,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { NotificationPreferences } from "@neuxbot/platform-contracts/services";
import { useState, type ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

import { SettingsContextSidebar } from "../components/settings-context-sidebar";
import { SettingsScene } from "./settings-scene";
import type { SettingsSection } from "../settings-navigation";
import { useNativeOverlayVisible } from "@/shared/ui/native-overlay";
import { TooltipProvider } from "@/shared/ui/tooltip";
import "@/shared/i18n";

function render(content: ReactNode) {
  const client = new QueryClient();
  return renderView(content, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <TooltipProvider>{children}</TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>
    ),
  });
}

const host = vi.hoisted(() => ({
  get_notification_preferences: vi.fn(),
  set_notification_preferences: vi.fn(),
  send_test_notification: vi.fn(),
  open_notification_settings: vi.fn(),
}));

vi.mock(import("@/shared/platform/provider"), async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...original,
    platform: () => {
      const platform = original.platform();
      return { ...platform, host: { ...platform.host, ...host } };
    },
  };
});

vi.mock("@/shared/theme", () => ({
  useTheme: () => ({ mode: "system", setMode: vi.fn() }),
}));

vi.mock("../components/runtime-environments-section", () => ({
  RuntimeEnvironmentsSection: ({
    onOpenRuntime,
    onBack,
    runtimeId,
  }: {
    onOpenRuntime?: (id: string) => void;
    onBack?: () => void;
    runtimeId?: string;
  }) => (
    <>
      <h1>{runtimeId ? `智能体 ${runtimeId}` : "执行环境内容"}</h1>
      <button onClick={() => onOpenRuntime?.("codex")}>打开 Codex</button>
      <button onClick={onBack}>返回智能体</button>
    </>
  ),
}));

vi.mock("../components/integrations-section", () => ({
  IntegrationsSection: ({ imContent }: { imContent?: ReactNode }) => (
    <>
      {imContent}
      <h1>集成内容</h1>
    </>
  ),
}));

describe("SettingsScene", () => {
  it("在独立通知页更改通知范围和本机设置，并可发送测试", async () => {
    let preferences: NotificationPreferences = {
      mode: "all",
      enabled: true,
      preview: false,
    };
    host.get_notification_preferences.mockImplementation(
      async () => preferences,
    );
    host.set_notification_preferences.mockImplementation(async (next) => {
      preferences = next;
      return preferences;
    });
    host.send_test_notification.mockRejectedValueOnce(new Error("denied"));
    const user = userEvent.setup();
    function Harness() {
      const [section, setSection] = useState<SettingsSection>("general");
      return (
        <>
          <SettingsContextSidebar
            activeSection={section}
            onSelect={setSection}
          />
          <SettingsScene section={section} />
        </>
      );
    }
    render(<Harness />);
    expect(host.get_notification_preferences).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "偏好设置" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("heading", { name: "语言与外观" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: "通知" }));
    expect(screen.getByRole("heading", { name: "通知" })).toBeVisible();
    const scope = await screen.findByRole("combobox", { name: "通知我" });
    await user.click(scope);
    await user.click(screen.getByRole("option", { name: "需要我时" }));
    await waitFor(() => expect(scope).toHaveTextContent("需要我时"));
    const preview = screen.getByRole("switch", { name: "显示消息预览" });
    expect(screen.getByText("桌面通知会隐藏消息正文。")).toBeVisible();
    expect(screen.queryByText("请确认下一步操作。")).toBeNull();
    await user.click(preview);
    await waitFor(() => expect(preview).toBeChecked());
    expect(screen.getByText("请确认下一步操作。")).toBeVisible();
    const desktop = screen.getByRole("switch", { name: "发送桌面通知" });
    await user.click(desktop);
    await waitFor(() => expect(desktop).not.toBeChecked());
    expect(preview).toBeDisabled();
    expect(screen.queryByText("通知示例")).toBeNull();
    expect(preferences).toEqual({
      mode: "needs-me",
      enabled: false,
      preview: true,
    });
    await user.click(screen.getByRole("button", { name: "打开系统设置" }));
    expect(host.open_notification_settings).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "发送测试" }));
    expect(host.send_test_notification).toHaveBeenCalledOnce();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "未能发送测试通知",
    );
  });

  it("消息接入独立选中并显示应用装配的 IM 内容", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <>
        <SettingsContextSidebar
          activeSection="integrations"
          onSelect={onSelect}
        />
        <SettingsScene
          section="integrations"

          imIntegrationContent={<h1>IM 平台与连接列表</h1>}
        />
      </>,
    );
    expect(screen.getByRole("button", { name: "消息接入" })).toBeVisible();
    expect(screen.getByRole("heading", { name: "设置" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "返回工作区" })).toBeNull();
    expect(screen.queryByText("NeuxBot")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "IM 平台与连接列表" }),
    ).toBeVisible();
    const item = screen.getByRole("button", { name: "消息接入" });
    expect(item).toHaveAttribute("aria-current", "page");
    await user.click(item);
    expect(onSelect).toHaveBeenCalledWith("integrations");
  });
  it("消息接入按需加载并与 API 和 MCP 入口分开", async () => {
    const onSelectSection = vi.fn();
    render(
      <>
        <SettingsContextSidebar
          activeSection="integrations"
          onSelect={onSelectSection}
        />
        <SettingsScene section="integrations" />
      </>,
    );
    expect(screen.getByRole("navigation", { name: "设置菜单" })).toBeVisible();
    expect(screen.getByRole("button", { name: "API 与 MCP" })).toBeVisible();
    expect(screen.getByRole("button", { name: "消息接入" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(screen.getByRole("button", { name: "消息接入" })).toBeVisible();
    expect(
      await screen.findByRole("heading", { name: "集成内容" }),
    ).toBeVisible();
  });
  it("在同一设置分类打开智能体详情并返回", async () => {
    const user = userEvent.setup();
    const onOpenRuntime = vi.fn();
    const onRuntimeBack = vi.fn();
    const view = render(
      <SettingsScene
        section="agents"

        onOpenRuntime={onOpenRuntime}
      />,
    );
    await user.click(await screen.findByRole("button", { name: "打开 Codex" }));
    expect(onOpenRuntime).toHaveBeenCalledWith("codex");
    view.rerender(
      <SettingsScene
        section="agents"
        runtimeId="codex"

        onRuntimeBack={onRuntimeBack}
      />,
    );
    expect(
      await screen.findByRole("heading", { name: "智能体 codex" }),
    ).toBeVisible();
    await user.click(screen.getByRole("button", { name: "返回智能体" }));
    expect(onRuntimeBack).toHaveBeenCalledOnce();
  });

  it("打开时注册原生浮层以隐藏分屏浏览器", async () => {
    const visibility = renderHook(() => useNativeOverlayVisible());
    expect(visibility.result.current).toBe(false);

    const { unmount } = render(<SettingsScene section="general" />);

    await waitFor(() => expect(visibility.result.current).toBe(true));
    unmount();
    await waitFor(() => expect(visibility.result.current).toBe(false));
  });

  it("智能体分类选中，不再显示顶级账号入口", async () => {
    function Harness() {
      const [section, setSection] = useState<SettingsSection>("agents");
      return (
        <div className="grid grid-cols-[240px_1fr]">
          <SettingsContextSidebar
            activeSection={section}
            onSelect={setSection}
          />
          <SettingsScene section={section} />
        </div>
      );
    }
    render(<Harness />);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("navigation", { name: "设置菜单" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "智能体与模型" }),
    ).toHaveAttribute("aria-current", "page");
    const runtimeNavItem = screen.getByRole("button", { name: "智能体与模型" });
    expect(runtimeNavItem).toHaveClass(
      "min-h-row-catalog",
      "bg-selection-surface",
    );
    expect(runtimeNavItem.querySelector("svg.lucide")).toHaveAttribute(
      "stroke-width",
      "1.5",
    );
    expect(
      screen.getByRole("button", { name: "偏好设置" }),
    ).not.toHaveAttribute("aria-current");
    expect(screen.getByText("个人")).toBeVisible();
    expect(screen.getByText("工作区")).toBeVisible();
    expect(
      await screen.findByRole("heading", { name: "执行环境内容" }),
    ).toBeInTheDocument();

    expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "账号管理" }),
    ).not.toBeInTheDocument();
  });
});

it("设置侧栏保留分组导航，把命令菜单交给顶栏", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  render(
    <SettingsContextSidebar activeSection="general" onSelect={onSelect} />,
  );
  expect(screen.queryByRole("button", { name: "搜索设置" })).toBeNull();
  await user.keyboard("{Control>}k{/Control}");
  expect(screen.queryByRole("dialog")).toBeNull();
  await user.click(screen.getByText("记忆与学习"));
  expect(onSelect).toHaveBeenCalledWith("memory");
});
