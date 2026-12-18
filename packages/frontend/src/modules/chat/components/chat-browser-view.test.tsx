import { FileDiff, Files, TerminalSquare } from "lucide-react";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import "@/shared/i18n";

import * as platform from "@/shared/platform";
import { ChatBrowserView } from "./chat-browser-view";

describe("ChatBrowserView", () => {
  it("空白页只显示独立地址框，有内容后才显示浏览导航与外部打开", async () => {
    const open = vi
      .spyOn(platform, "openExternalURL")
      .mockResolvedValue(undefined);
    try {
      const props = { active: true, onURLChange: vi.fn() };
      const view = render(<ChatBrowserView {...props} url="about:blank" />);
      expect(screen.getByRole("textbox", { name: "浏览器地址" })).toHaveValue(
        "",
      );
      expect(screen.queryByRole("button")).toBeNull();
      expect(screen.queryByRole("heading")).toBeNull();
      expect(screen.queryByRole("status")).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();

      view.rerender(
        <ChatBrowserView {...props} url="https://example.com/doc" />,
      );
      for (const name of ["后退", "前进", "刷新"]) {
        expect(screen.getByRole("button", { name })).toBeDisabled();
      }
      await userEvent
        .setup()
        .click(screen.getByRole("button", { name: "使用系统浏览器打开" }));
      expect(open).toHaveBeenCalledWith("https://example.com/doc");
    } finally {
      open.mockRestore();
    }
  });

  it("按可用工具顺序展示入口，键盘和鼠标均可打开", async () => {
    const user = userEvent.setup();
    const tools = [
      { id: "changes", label: "差异", icon: FileDiff, onOpen: vi.fn() },
      { id: "files", label: "文件", icon: Files, onOpen: vi.fn() },
      { id: "terminal", label: "终端", icon: TerminalSquare, onOpen: vi.fn() },
    ];
    render(
      <ChatBrowserView active tools={tools} onURLChange={vi.fn()} url="" />,
    );
    expect(screen.getByRole("heading", { name: "工具" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "最近使用" })).toBeNull();
    await user.tab();
    expect(screen.getByRole("textbox")).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "差异" })).toHaveFocus();
    await user.keyboard("{Enter}");
    await user.click(screen.getByRole("button", { name: "文件" }));
    await user.click(screen.getByRole("button", { name: "终端" }));
    for (const tool of tools) expect(tool.onOpen).toHaveBeenCalledOnce();
  });

  it("工具和最近使用各自共用一块悬停底色，首次进入原地显示，换行时滑动", async () => {
    const user = userEvent.setup();
    render(
      <ChatBrowserView
        active
        url=""
        onURLChange={vi.fn()}
        tools={[
          { id: "files", label: "文件", icon: Files, onOpen: vi.fn() },
          {
            id: "terminal",
            label: "终端",
            icon: TerminalSquare,
            onOpen: vi.fn(),
          },
        ]}
        sources={[
          { id: "a", title: "甲", source: "a.example", onOpen: vi.fn() },
          { id: "b", title: "乙", source: "b.example", onOpen: vi.fn() },
        ]}
      />,
    );
    for (const [name, first, next, height] of [
      ["工具", "文件", "终端", 40],
      ["最近使用", "甲 a.example", "乙 b.example", 48],
    ] as const) {
      const group = screen.getByRole("region", { name });
      const fill = group.querySelector(".hover-list-fill");
      expect(fill).toHaveAttribute("hidden");
      const rows = group.querySelectorAll("[data-hover-row]");
      rows.forEach((row, i) => {
        vi.spyOn(row, "getBoundingClientRect").mockReturnValue(
          new DOMRect(4, 4 + i * height, 320, height),
        );
      });
      await user.hover(screen.getByRole("button", { name: first }));
      expect(fill).not.toHaveAttribute("hidden");
      expect(fill).toHaveAttribute("data-glide", "false");
      expect(fill).toHaveStyle({
        transform: "translate(4px, 4px)",
        height: `${height}px`,
      });
      const target = screen.getByRole("button", { name: next });
      await user.hover(target);
      expect(fill).toHaveAttribute("data-glide", "true");
      expect(fill).toHaveStyle({
        transform: `translate(4px, ${4 + height}px)`,
      });
      await user.unhover(target);
      expect(fill).toHaveAttribute("hidden");
    }
  });

  it("工具行提示的快捷键在新标签页内生效，输入法和重复按键不重复触发", async () => {
    const user = userEvent.setup();
    const open = vi.fn();
    render(
      <ChatBrowserView
        active
        tools={[{ id: "files", label: "文件", icon: Files, onOpen: open }]}
        onURLChange={vi.fn()}
        url=""
      />,
    );
    const button = screen.getByRole("button", { name: "文件" });
    expect(button).toHaveAttribute("aria-keyshortcuts", "Alt+1");
    expect(button.querySelector("kbd")).toHaveTextContent(/(Alt\+|⌥)1/);
    await user.keyboard("{Alt>}[Digit1]{/Alt}");
    expect(open).not.toHaveBeenCalled();
    await user.tab();
    const input = screen.getByRole("textbox");
    fireEvent.keyDown(input, {
      altKey: true,
      code: "Digit1",
      isComposing: true,
    });
    fireEvent.keyDown(input, { altKey: true, code: "Digit1", repeat: true });
    expect(open).not.toHaveBeenCalled();
    await user.keyboard("{Alt>}[Digit1]{/Alt}");
    expect(open).toHaveBeenCalledOnce();
  });

  it("尚未开始对话时也能输入地址打开网页", async () => {
    const onURLChange = vi.fn();
    render(<ChatBrowserView active onURLChange={onURLChange} url="" />);
    const address = screen.getByRole("textbox", { name: "浏览器地址" });
    await userEvent.setup().type(address, "example.com{Enter}");
    expect(onURLChange).toHaveBeenCalledWith("https://example.com/");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("浏览器保留网页地址；本地 HTML 使用文件查看器的预览模式", () => {
    render(
      <ChatBrowserView
        active
        onURLChange={vi.fn()}
        url="https://example.com/report"
      />,
    );
    expect(screen.getByRole("textbox", { name: "浏览器地址" })).toHaveValue(
      "https://example.com/report",
    );
    expect(screen.getByRole("textbox", { name: "浏览器地址" })).toHaveClass(
      "h-control-sm",
      "rounded-full",
    );
  });
});
