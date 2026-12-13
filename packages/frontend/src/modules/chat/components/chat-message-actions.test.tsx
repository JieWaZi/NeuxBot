import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Activity, StrictMode } from "react";
import { useTranslation } from "react-i18next";
import { expect, it, vi } from "vitest";
import { i18n } from "@/shared/i18n";
import {
  ChatMessageActions,
  ChatMessageActionBar,
} from "./chat-message-actions";
import { ChatForkContext, MessageForkAction } from "./chat-fork";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";

it.each([false, true])(
  "打开消息菜单后才翻译菜单项并保留键盘焦点（按需 %s）",
  async (deferMenu) => {
    const user = userEvent.setup();
    const translate = vi.spyOn(i18n, "t");
    const language = i18n.language;
    const translated = (key: string) =>
      translate.mock.calls.filter(([input]) => input === key).length;
    const openWorkRecord = vi.fn();
    function Harness() {
      const { t } = useTranslation("chat");
      return (
        <ChatMessageActions
          getLabel={() => t("messageActions.more")}
          deferMenu={deferMenu}
          onOpenWorkRecord={openWorkRecord}
          onMarkUnread={() => {}}
          onDelete={() => {}}
        />
      );
    }
    try {
      render(<Harness />);
      const trigger = screen.getByRole("button", { name: "更多操作" });
      expect(trigger).toHaveAttribute("title", "更多操作");
      expect(translated("messageActions.more")).toBe(1);
      const menuKeys = [
        "openWorkRecord",
        "reading.markUnread",
        "common:delete",
      ];
      expect(menuKeys.map(translated)).toEqual([0, 0, 0]);

      trigger.focus();
      await user.keyboard("{Enter}");
      expect(
        screen.getByRole("menuitem", { name: "打开工作会话" }),
      ).toHaveFocus();
      expect(menuKeys.map(translated)).toEqual([1, 1, 1]);

      await act(async () => i18n.changeLanguage("en-US"));
      expect(trigger).toHaveAccessibleName("More actions");
      expect(trigger).toHaveAttribute("title", "More actions");
      expect(
        screen.getByRole("menuitem", { name: "Open work conversation" }),
      ).toHaveFocus();
      await user.keyboard("{Escape}");
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(screen.queryByRole("menu")).not.toBeInTheDocument();

      await user.keyboard("{Enter}{Enter}");
      expect(openWorkRecord).toHaveBeenCalledExactlyOnceWith(trigger);
    } finally {
      await act(async () => i18n.changeLanguage(language));
      translate.mockRestore();
    }
  },
);

it("历史菜单只为打开的行监听键盘，鼠标切换后删除该行会关闭菜单", async () => {
  const user = userEvent.setup();
  const listen = vi.spyOn(document, "addEventListener");
  const stopListening = vi.spyOn(document, "removeEventListener");
  const onDelete = vi.fn();
  const menuListeners = (calls: typeof listen.mock.calls) =>
    calls.filter(
      ([type, , options]) =>
        type === "keydown" && typeof options === "object" && options.capture,
    );
  const history = (count: number, deferMenu = true) => (
    <>
      {Array.from({ length: count }, (_, index) => (
        <ChatMessageActions
          key={index}
          deferMenu={deferMenu}
          getLabel={() => `消息操作 ${index + 1}`}
          onDelete={onDelete}
        />
      ))}
    </>
  );
  try {
    const eager = render(history(30, false));
    expect(menuListeners(listen.mock.calls)).toHaveLength(30);
    eager.unmount();
    listen.mockClear();
    stopListening.mockClear();

    const view = render(history(30));
    const first = screen.getByRole("button", { name: "消息操作 1" });
    const last = screen.getByRole("button", { name: "消息操作 30" });
    expect(menuListeners(listen.mock.calls)).toHaveLength(0);

    await user.click(first);
    expect(screen.getByRole("menu", { name: "消息操作 1" })).toBeVisible();
    expect(first).toHaveAttribute("aria-expanded", "true");
    const [listener] = menuListeners(listen.mock.calls);
    expect(listener).toBeDefined();

    await user.click(last);
    expect(
      await screen.findByRole("menu", { name: "消息操作 30" }),
    ).toBeVisible();
    await waitFor(() => {
      expect(first).toHaveAttribute("aria-expanded", "false");
      expect(menuListeners(stopListening.mock.calls)).toContainEqual(listener);
    });
    expect(screen.getByRole("button", { name: "消息操作 30" })).toBe(last);
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(last);
    view.rerender(history(29));
    expect(last).not.toBeInTheDocument();
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  } finally {
    listen.mockRestore();
    stopListening.mockRestore();
  }
});

it("隐藏主会话会关闭打开的历史菜单，返回后可用原按钮重开", async () => {
  const user = userEvent.setup();
  const scene = (visible: boolean) => (
    <StrictMode>
      <Activity mode={visible ? "visible" : "hidden"}>
        <div>
          <ChatMessageActions
            deferMenu
            getLabel={() => "历史操作"}
            onDelete={() => {}}
          />
        </div>
      </Activity>
    </StrictMode>
  );
  const view = render(scene(true));
  const button = screen.getByRole("button", { name: "历史操作" });
  await user.click(button);
  expect(screen.getByRole("menu")).toBeVisible();
  await act(async () => view.rerender(scene(false)));
  await act(async () => view.rerender(scene(true)));
  expect(screen.getByRole("button", { name: "历史操作" })).toBe(button);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  button.focus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menuitem", { name: "删除" })).toHaveFocus();
});

it.each([true, false])(
  "普通会话的单条原生操作栏保留复制、回复、分叉与菜单交互（按需 %s）",
  async (deferMenu) => {
    const user = userEvent.setup();
    const reply = vi.fn();
    const fork = vi.fn().mockResolvedValue(undefined);
    const mark = vi.fn();
    const target = { executionId: "exec", available: true, latest: true };
    render(
      <OrdinaryConversationContext value={{ chatId: "chat" }}>
        <ChatForkContext
          value={{
            targets: new Map([["exec", target]]),
            busy: false,
            pending: false,
            fork,
          }}
        >
          <div data-ui-message="">
            <ChatMessageActionBar
              copy={{ label: "复制", getText: () => "正文" }}
              onReply={reply}
            >
              <MessageForkAction
                message={{
                  id: "message",
                  status: "completed",
                  executionId: "exec",
                }}
              />
              <ChatMessageActions
                deferMenu={deferMenu}
                getLabel={() => "更多操作"}
                onMarkUnread={mark}
              />
            </ChatMessageActionBar>
          </div>
        </ChatForkContext>
      </OrdinaryConversationContext>,
    );
    const bar = screen.getByRole("group", { name: "消息操作" });
    expect(bar).toHaveClass("ui-mac__bar");
    const buttons = within(bar).getAllByRole("button");
    expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
      "复制",
      "回复",
      "分支到新聊天",
      "更多操作",
    ]);
    for (const button of buttons) {
      expect(button.parentElement?.parentElement).toBe(bar);
      expect(button).toHaveClass("ui-mac__btn");
      expect(button.querySelector("svg")).toHaveClass("ui-mac__glyph");
      expect(button.nextElementSibling).toHaveClass("ui-mac__tip");
    }
    const copy = within(bar).getByRole("button", { name: "复制" });
    await user.click(copy);
    expect(await navigator.clipboard.readText()).toBe("正文");
    expect(copy).toHaveAccessibleName("已复制");
    expect(copy).toHaveAttribute("data-done");
    await user.click(within(bar).getByRole("button", { name: "回复" }));
    expect(reply).toHaveBeenCalledOnce();
    await user.click(within(bar).getByRole("button", { name: "分支到新聊天" }));
    expect(fork).toHaveBeenCalledExactlyOnceWith("exec");
    const trigger = within(bar).getByRole("button", { name: "更多操作" });
    trigger.focus();
    await user.keyboard("{ArrowDown}");
    await user.click(
      await screen.findByRole("menuitem", { name: "从此处标为未读" }),
    );
    expect(mark).toHaveBeenCalledOnce();
    await waitFor(() => expect(trigger).toHaveFocus());
  },
);
