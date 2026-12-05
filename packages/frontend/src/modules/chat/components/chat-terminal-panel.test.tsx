import { StrictMode } from "react";
import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  TerminalExitEvent,
  TerminalOutputEvent,
} from "@neuxbot/platform-contracts/resources";

const { attachTerminal, detachTerminal, fit, startTerminal, write, writeln } =
  vi.hoisted(() => ({
    attachTerminal: vi.fn(() =>
      Promise.resolve({
        sessionId: "session-1",
        shell: "/bin/sh",
        attachmentId: "attachment-1",
        screen: "",
        sequence: 0,
        state: "running",
      }),
    ),
    detachTerminal: vi.fn(() => Promise.resolve()),
    fit: vi.fn(),
    startTerminal: vi.fn(),
    write: vi.fn(),
    writeln: vi.fn(),
  }));
const { output, exit, observe, disconnect } = vi.hoisted(() => ({
  output: vi.fn<(listener: (event: TerminalOutputEvent) => void) => () => void>(
    () => () => {},
  ),
  exit: vi.fn<(listener: (event: TerminalExitEvent) => void) => () => void>(
    () => () => {},
  ),
  observe: vi.fn(),
  disconnect: vi.fn(),
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class {
    fit() {
      fit();
    }
  },
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class {
    rows = 24;
    cols = 80;
    options: { theme?: unknown } = {};
    loadAddon() {}
    open() {}
    onData() {
      return { dispose() {} };
    }
    write(...args: unknown[]) {
      write(...args);
    }
    writeln(...args: unknown[]) {
      writeln(...args);
    }
    dispose() {}
  },
}));

vi.mock("@/shared/platform", () => ({
  attachTerminal,
  detachTerminal,
  resizeTerminal: vi.fn(() => Promise.resolve()),
  startTerminal,
  subscribeTerminalExit: exit,
  subscribeTerminalSnapshot: vi.fn(() => () => undefined),
  subscribeTerminalOutput: output,
  writeTerminal: vi.fn(() => Promise.resolve()),
}));

vi.mock("@/shared/diagnostics/logger", () => ({
  logger: { error: vi.fn() },
}));

import { ChatTerminalPanel } from "./chat-terminal-panel";

class ResizeObserverStub {
  observe = observe;
  disconnect = disconnect;
}

describe("ChatTerminalPanel", () => {
  beforeEach(() => {
    startTerminal.mockReset();
    attachTerminal.mockClear();
    detachTerminal.mockClear();
    fit.mockClear();
    write.mockClear();
    writeln.mockClear();
    output.mockClear();
    exit.mockClear();
    observe.mockClear();
    disconnect.mockClear();
    vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("在写入终端快照前按当前分屏尺寸适配", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    startTerminal.mockResolvedValue({
      sessionId: "session-1",
      shell: "/bin/sh",
    });
    attachTerminal.mockResolvedValueOnce({
      sessionId: "session-1",
      shell: "/bin/sh",
      attachmentId: "attachment-1",
      screen: "saved screen",
      sequence: 0,
      state: "running",
    });

    await act(async () => {
      render(
        <ChatTerminalPanel
          chatId="chat-id"
          onSessionBound={vi.fn()}
          ownerKey="tab-1"
          workingDirectory="/tmp"
        />,
      );
    });

    expect(write).toHaveBeenCalledWith("saved screen");
    const firstWriteCall = write.mock.invocationCallOrder[0];
    expect(firstWriteCall).toBeDefined();
    expect(fit.mock.invocationCallOrder.at(-1)).toBeLessThan(
      firstWriteCall ?? 0,
    );
  });

  it("初次布局过窄时不把错误列数同步给终端进程", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(16);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    startTerminal.mockResolvedValue({
      sessionId: "session-1",
      shell: "/bin/sh",
    });

    await act(async () => {
      render(
        <ChatTerminalPanel
          chatId="chat-id"
          onSessionBound={vi.fn()}
          ownerKey="tab-1"
          workingDirectory="/tmp"
        />,
      );
    });

    expect(fit).not.toHaveBeenCalled();
  });

  it("隐藏终端停止尺寸观察，原附件仍保留输出及退出记录", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(640);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(480);
    startTerminal.mockResolvedValue({
      sessionId: "session-1",
      shell: "/bin/sh",
    });
    const onSessionBound = vi.fn();
    const content = (active: boolean) => (
      <ChatTerminalPanel
        active={active}
        chatId="chat-id"
        onSessionBound={onSessionBound}
        ownerKey="tab-1"
        workingDirectory="/tmp"
      />
    );
    const view = render(content(true));
    await act(async () => {});
    expect(observe).toHaveBeenCalledOnce();
    expect(attachTerminal).toHaveBeenCalledOnce();
    const fitBeforeHide = fit.mock.calls.length;
    view.rerender(content(false));
    expect(
      view.container.querySelector("[data-chat-terminal-view]"),
    ).toHaveAttribute("hidden");
    expect(disconnect).toHaveBeenCalledOnce();
    output.mock.calls[0]?.[0]({
      sessionId: "session-1",
      sequence: 1,
      data: "hidden output",
    });
    exit.mock.calls[0]?.[0]({ sessionId: "session-1", code: 0 });
    expect(fit).toHaveBeenCalledTimes(fitBeforeHide);
    expect(detachTerminal).not.toHaveBeenCalled();
    expect(write).toHaveBeenLastCalledWith("hidden output");
    expect(writeln).toHaveBeenCalledOnce();
    view.rerender(content(true));
    expect(observe).toHaveBeenCalledTimes(2);
    expect(attachTerminal).toHaveBeenCalledOnce();
    expect(startTerminal).toHaveBeenCalledOnce();
  });

  it("在 StrictMode 重放 Effect 时复用同一标签身份且不关闭终端", async () => {
    startTerminal.mockResolvedValue({
      sessionId: "session-1",
      shell: "/bin/sh",
    });
    const onSessionBound = vi.fn();

    await act(async () => {
      render(
        <StrictMode>
          <ChatTerminalPanel
            chatId="chat-id"
            onSessionBound={onSessionBound}
            ownerKey="tab-1"
            workingDirectory="/tmp"
          />
        </StrictMode>,
      );
    });

    expect(startTerminal).toHaveBeenCalledWith(
      "/tmp",
      "chat-id",
      "tab-1",
      true,
    );
    expect(onSessionBound).toHaveBeenCalledWith("session-1");
    expect(writeln).not.toHaveBeenCalled();
  });

  it("保留桌面端返回的终端启动错误", async () => {
    startTerminal.mockRejectedValue("启动终端 Shell 失败: permission denied");

    await act(async () => {
      render(
        <ChatTerminalPanel
          chatId="chat-id"
          onSessionBound={vi.fn()}
          ownerKey="tab-1"
          workingDirectory="/tmp"
        />,
      );
    });

    expect(writeln).toHaveBeenCalledWith(
      expect.stringContaining("启动终端 Shell 失败: permission denied"),
    );
  });

  it("启动结果晚于视图卸载时不再绑定或附着终端", async () => {
    let resolveStart:
      ((started: { sessionId: string; shell: string }) => void) | undefined;
    startTerminal.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveStart = resolve;
        }),
    );
    const onSessionBound = vi.fn();
    const { unmount } = render(
      <ChatTerminalPanel
        chatId="chat-id"
        onSessionBound={onSessionBound}
        ownerKey="tab-1"
        workingDirectory="/tmp"
      />,
    );
    unmount();
    await act(async () =>
      resolveStart?.({ sessionId: "session-1", shell: "/bin/sh" }),
    );
    expect(onSessionBound).not.toHaveBeenCalled();
    expect(attachTerminal).not.toHaveBeenCalled();
  });
});
