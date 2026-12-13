import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import userEvent from "@testing-library/user-event";
import { useMemo } from "react";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";

import { i18n } from "@/shared/i18n";
import { FileReferenceProvider } from "@/shared/workspace/file-reference-link";
import { emptyFileReferenceContext } from "@/shared/workspace/file-reference";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { BotChatMessage } from "../runtime/chat-projection";
import { ChatMessageProjection } from "./chat-message-nodes";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";
import { AssistantMessage, ChatMessageList } from "./chat-thread";
import { PublicConversationMessage } from "./main-conversation-message";
import { ChatMessageReplyActions } from "./chat-message-reply";
import type { PublicMessage } from "../api/main-conversation";
import type { ChatFileOpenRequest } from "./chat-attachment";

function MessageHarness({
  message,
  showUsageMetrics = true,
  onOpenFile,
}: {
  message: BotChatMessage;
  showUsageMetrics?: boolean;
  onOpenFile?: (file: ChatFileOpenRequest) => void;
}) {
  const view = useMemo(
    () => new ChatMessageProjection().update([message])[0],
    [message],
  );
  if (!view) throw new Error("missing fixture message");
  return (
    <MemoryRouter>
      <TooltipProvider>
        <AssistantMessage
          view={view}
          name="私人助理"
          latest
          last
          showUsageMetrics={showUsageMetrics}
          onOpenFile={onOpenFile}
        />
      </TooltipProvider>
    </MemoryRouter>
  );
}

it("普通会话只为实际过程或正文提供定位节点，全程不显示消息卡片", () => {
  const message: BotChatMessage = {
    id: "empty-to-content",
    role: "assistant",
    status: "running",
  };
  const view = render(<MessageHarness message={message} />);
  expect(view.container.querySelector("[data-chat-message-bubble]")).toBeNull();
  expect(view.container.querySelector("footer")).toBeNull();
  expect(screen.queryByText("飞速运转")).toBeNull();
  view.rerender(
    <MessageHarness
      message={{ ...message, displayParts: [{ type: "text", text: " \n\t" }] }}
    />,
  );
  expect(view.container.querySelector("[data-chat-message-bubble]")).toBeNull();
  view.rerender(
    <MessageHarness
      message={{
        ...message,
        displayParts: [
          {
            type: "tool",
            toolCallId: "read-1",
            toolCategory: "file_read",
            toolAction: "read_file",
            toolStatus: "running",
          },
        ],
      }}
    />,
  );
  expect(
    view.container.querySelector("[data-chat-message-bubble]"),
  ).not.toBeNull();
  view.rerender(
    <MessageHarness
      message={{
        ...message,
        displayParts: [{ type: "text", text: "实际回复" }],
      }}
    />,
  );
  expect(
    screen.getByText("实际回复").closest("[data-chat-message-bubble]"),
  ).not.toBeNull();
  expect(view.container.querySelector("[data-chat-message-card]")).toBeNull();
  expect(screen.queryByText("飞速运转")).toBeNull();
});

it.each([false, true])(
  "普通会话连续正文共用一个 AI Answer 并跟随真实终态，团队模式 %s",
  (team) => {
    const projection = new ChatMessageProjection();
    const renderThread = (status: "running" | "completed" | "canceled") => (
      <TooltipProvider>
        <ChatMessageList
          name="伙伴"
          messageAuthors={team ? { response: { name: "团队成员" } } : undefined}
          views={projection.update([
            { id: "input", role: "user", content: "说明一下" },
            {
              id: "response",
              role: "assistant",
              status,
              displayParts: [
                { type: "text", id: "a", text: "第一段" },
                {
                  type: "text",
                  id: "b",
                  text: status === "running" ? "第二" : "第二段 **加粗** [1]",
                },
              ],
            },
          ])}
        />
      </TooltipProvider>
    );
    const { container, rerender } = render(renderThread("running"));
    const answer = screen.getByText("第一段").closest(".ui-ansc__answer");
    expect(answer).toHaveAttribute("aria-busy", "true");
    expect(answer).toContainElement(screen.getByText("第二"));
    const row = answer?.closest("[data-message-id]");
    expect(row).not.toHaveClass("grid");
    expect(
      row?.querySelector(
        "[data-companion-avatar], [data-chat-message-card], .ui-ansc__mark, .ui-ansc__label",
      ),
    ).toBeNull();
    expect(answer?.closest(".bg-message-card-background")).toBeNull();
    expect(answer?.closest(".ui-ansc")).toHaveAttribute(
      "data-phase",
      "writing",
    );
    expect(screen.queryByText("正在回答")).toBeNull();
    expect(screen.getByText("说明一下").closest(".ui-ansc")).toBeNull();
    if (team) expect(screen.getByText("团队成员")).toBeVisible();
    rerender(renderThread("completed"));
    expect(answer).toHaveAttribute("aria-busy", "false");
    expect(answer).toHaveTextContent("第二段 加粗 [1]");
    expect(screen.getByText("加粗").tagName).toBe("STRONG");
    expect(container.querySelectorAll(".ui-ansc")).toHaveLength(1);
    expect(container.querySelector(".ui-ansc__sources")).toBeNull();
    expect(answer?.closest(".ui-ansc")).toHaveAttribute("data-phase", "done");
    expect(screen.queryByText("回答")).toBeNull();
    expect(
      container.querySelectorAll('[data-message-id="response"] footer'),
    ).toHaveLength(1);
    rerender(renderThread("canceled"));
    expect(screen.queryByText("正在回答")).toBeNull();
    expect(screen.getByText("第一段")).toBeVisible();
  },
);

it("回答离开视区后暂停光标动效，正文仍然可读", () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const { unmount } = render(
      <MessageHarness
        message={{
          id: "visible-answer",
          role: "assistant",
          status: "running",
          displayParts: [{ type: "text", text: "部分正文" }],
        }}
      />,
    );
    const mark = screen.getByText("部分正文").closest(".ui-ansc__answer");
    if (!mark) throw new Error("缺少回答正文");
    const rect = vi.spyOn(mark, "getBoundingClientRect");
    rect.mockReturnValue(new DOMRect(10, 10, 80, 24));
    fireEvent.focus(window);
    expect(mark).toHaveAttribute("data-animate", "true");
    rect.mockReturnValue(new DOMRect(10, -60, 80, 24));
    fireEvent(document, new Event("visibilitychange"));
    expect(mark).not.toHaveAttribute("data-animate");
    expect(screen.getByText("部分正文")).toBeVisible();
    unmount();
  } finally {
    focused.mockRestore();
  }
});

it("仅将真实编号网页引文汇总为可通过宿主打开的来源，保留表格和代码原文", async () => {
  const open = vi.fn();
  const href = "https://example.com/docs";
  const { container } = render(
    <FileReferenceProvider context={emptyFileReferenceContext} onOpenURL={open}>
      <MessageHarness
        message={{
          id: "sources",
          role: "assistant",
          status: "completed",
          displayParts: [
            {
              type: "text",
              text: [
                '说明 [1](https://example.com/docs "官方文档")，再次引用 [1]。',
                '[1]: https://example.com/docs "官方文档"',
                "| 列 |\n| --- |\n| 内容 |",
                "`[2](https://example.com/unused)`",
                "无来源 [3]",
              ].join("\n\n"),
            },
          ],
        }}
      />
    </FileReferenceProvider>,
  );
  const sources = screen.getByRole("list", { name: "引用来源" });
  expect(within(sources).getAllByRole("link")).toHaveLength(1);
  fireEvent.click(within(sources).getByRole("link"));
  expect(open).toHaveBeenCalledWith(href);
  const chips = container.querySelectorAll<HTMLButtonElement>(".ui-ansc__cite");
  expect(chips).toHaveLength(2);
  const chip = chips.item(0);
  fireEvent.focus(chip);
  expect(within(sources).getByRole("link")).toHaveAttribute("data-lit", "true");
  expect(await screen.findByRole("tooltip")).toHaveTextContent("官方文档");
  fireEvent.keyDown(chip, { key: "Escape" });
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.blur(chip);
  expect(within(sources).getByRole("link")).not.toHaveAttribute("data-lit");
  fireEvent.click(chip);
  fireEvent.click(within(screen.getByRole("tooltip")).getByRole("link"));
  expect(open).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("table")).toHaveTextContent("内容");
  expect(screen.getByText("[2](https://example.com/unused)").tagName).toBe(
    "CODE",
  );
  expect(screen.getByText("无来源 [3]")).toBeVisible();
});

it("来源卡片可展开及收起，不截断回答中的引用", () => {
  const { container } = render(
    <MessageHarness
      message={{
        id: "many",
        role: "assistant",
        status: "completed",
        displayParts: [
          {
            type: "text",
            text: "[1](https://example.org/a) [2](https://example.org/b) [3](https://example.org/c) [4](https://example.org/d)",
          },
        ],
      }}
    />,
  );
  const sources = within(screen.getByRole("list", { name: "引用来源" }));
  const toggle = screen.getByRole("button", { name: "引用来源" });
  expect(toggle).toHaveTextContent("+1");
  expect(sources.getAllByRole("link")).toHaveLength(3);
  fireEvent.click(toggle);
  expect(sources.getAllByRole("link")).toHaveLength(4);
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(container.querySelectorAll(".ui-ansc__cite")).toHaveLength(4);
});

it("只包含正式附件的助手消息可以打开受管成果", () => {
  const onOpenFile = vi.fn();
  render(
    <MessageHarness
      message={{
        id: "workflow-result",
        role: "assistant",
        status: "completed",
        attachments: [
          {
            name: "审核报告.md",
            path: "attachments/generated/review.md",
            managed: true,
          },
        ],
      }}
      onOpenFile={onOpenFile}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "审核报告.md" }));
  expect(onOpenFile).toHaveBeenCalledWith({
    name: "审核报告.md",
    path: "attachments/generated/review.md",
    fileSource: "chat",
  });
});

it("普通会话的用户和助手操作都在消息下方", () => {
  const views = new ChatMessageProjection().update([
    { id: "input", role: "user", content: "你是谁" },
    {
      id: "reply",
      role: "assistant",
      status: "completed",
      displayParts: [{ type: "text", text: "我是你的伙伴。" }],
    },
    { id: "next", role: "user", content: "继续" },
  ]);
  const { container } = render(<ChatMessageList views={views} name="伙伴" />);
  for (const id of ["input", "next"]) {
    const row = container.querySelector<HTMLElement>(
      `[data-message-id="${id}"]`,
    );
    if (!row) throw new Error("未找到用户消息");
    const bubble = row.querySelector("[data-chat-message-bubble]");
    const messageColumn = bubble?.parentElement;
    const actions = bubble?.nextElementSibling;
    expect(messageColumn).toHaveClass("max-w-[78%]");
    expect(actions).toBe(row.querySelector("footer"));
    expect(actions).toContainElement(
      within(row).getByRole("button", { name: "复制" }),
    );
  }
  const reply = container.querySelector('[data-message-id="reply"]');
  expect(reply).toHaveClass("mt-1");
  expect(reply).not.toHaveClass("pb-4");
  expect(reply?.querySelector("footer")).toHaveClass(
    "mt-1",
    "flex",
    "min-h-control-sm",
  );
});

it("一条已有接纳回执的运行位于来源输入之后，即使下一条聊天输入先显示", () => {
  const views = new ChatMessageProjection().update([
    { id: "origin", role: "user", content: "执行评审", createdAt: 10 },
    { id: "later", role: "user", content: "下个任务", createdAt: 20 },
  ]);
  render(
    <MemoryRouter>
      <TooltipProvider>
        <ChatMessageList
          name="验收伙伴"
          views={views}
          timelineEvents={[
            {
              id: "received-run",
              createdAt: 30,
              afterMessageId: "origin",
              content: <button>评审 · 执行中</button>,
            },
          ]}
        />
      </TooltipProvider>
    </MemoryRouter>,
  );
  const source = screen.getByText("执行评审");
  const marker = screen.getByRole("button", { name: "评审 · 执行中" });
  const next = screen.getByText("下个任务");
  expect(
    source.compareDocumentPosition(marker) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
  expect(
    marker.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy();
});

it("思考后的纯换行不占段落高度，也不把连续网络工具拆成多个活动组", () => {
  // 使用截图对应的实际片段顺序：思考、三个换行、工具、一个换行、工具。
  const message: BotChatMessage = {
    id: "assistant-spacing",
    role: "assistant",
    status: "running",
    displayParts: [
      { type: "reasoning", text: "先收集今日 AI 新闻。" },
      { type: "process_commentary", text: "\n\n\n" },
      {
        type: "tool",
        toolCallId: "web-1",
        toolCategory: "network",
        toolAction: "search_web",
        toolStatus: "completed",
      },
      { type: "process_commentary", text: "\n" },
      { type: "reasoning", text: " \t\n" },
      { type: "text", text: "\r\n" },
      {
        type: "tool",
        toolCallId: "web-2",
        toolCategory: "network",
        toolAction: "search_web",
        toolStatus: "completed",
      },
    ],
  };
  const { container } = render(<MessageHarness message={message} />);

  expect(screen.getAllByRole("button", { name: "已访问网络" })).toHaveLength(1);
  const reasoning = screen.getByText("先收集今日 AI 新闻。");
  const parts = reasoning.closest(".space-y-4");
  expect(parts?.children).toHaveLength(2);
  expect(
    [...container.querySelectorAll("p")].filter(
      (paragraph) => paragraph.textContent && !paragraph.textContent.trim(),
    ),
  ).toHaveLength(0);
});

function resultMessage(
  status: "running" | "completed" | "failed" = "completed",
): BotChatMessage {
  return {
    id: "assistant-result",
    role: "assistant",
    status,
    runMetrics: { durationMs: 22_000, outputTokens: 1482 },
    displayParts: [
      { type: "reasoning", text: "先检查配置来源。" },
      { type: "process_commentary", text: "正在核对项目配置。" },
      {
        type: "tool",
        toolCallId: "read-config",
        toolCategory: "file_read",
        toolAction: "read_file",
        toolStatus: "completed",
      },
      { type: "reasoning", text: "配置已经核对完成。" },
      { type: "text", text: "最终结果：配置正确。" },
    ],
  };
}

it("完成后用一个耗时摘要收起全部过程，最终正文始终可见", () => {
  render(<MessageHarness message={resultMessage()} />);
  const toggle = screen.getByRole("button", { name: "用时 22.0s" });
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("separator")).toBeVisible();
  expect(screen.getAllByText(/22\.0s/)).toHaveLength(1);
  expect(
    screen.queryByRole("button", { name: "查看执行耗时与 Token 用量" }),
  ).not.toBeInTheDocument();
  expect(screen.queryByText("先检查配置来源。")).not.toBeInTheDocument();
  expect(screen.queryByText("正在核对项目配置。")).not.toBeInTheDocument();
  expect(screen.queryByText("配置已经核对完成。")).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "已读取文件" }),
  ).not.toBeInTheDocument();
  expect(screen.getByText("最终结果：配置正确。")).toBeVisible();
  fireEvent.click(toggle);
  expect(screen.getByText("先检查配置来源。")).toBeVisible();
  expect(screen.getByText("正在核对项目配置。")).toBeVisible();
  expect(screen.getByText("配置已经核对完成。")).toBeVisible();
  expect(screen.getByRole("button", { name: "已读取文件" })).toBeVisible();
  fireEvent.click(toggle);
  expect(screen.queryByText("先检查配置来源。")).not.toBeInTheDocument();
  expect(screen.getByText("最终结果：配置正确。")).toBeVisible();
});

it("从执行中切换为完成时自动收起过程", async () => {
  const { rerender } = render(
    <MessageHarness message={resultMessage("running")} />,
  );
  const reasoning = screen.getByText("先检查配置来源。");
  expect(reasoning).toBeVisible();
  const process = reasoning.closest('[data-presence-layout="collapse"]');
  expect(process).toHaveAttribute("data-state", "open");
  rerender(<MessageHarness message={resultMessage()} />);
  expect(
    await screen.findByRole("button", { name: "用时 22.0s" }),
  ).toHaveAttribute("aria-expanded", "false");
  const toggle = screen.getByRole("button", { name: "用时 22.0s" });
  expect(
    document.getElementById(toggle.getAttribute("aria-controls") ?? ""),
  ).toBe(process);
  expect(process).toHaveAttribute("data-state", "closed");
  expect(screen.queryByText("先检查配置来源。")).not.toBeInTheDocument();
  expect(screen.getByText("最终结果：配置正确。")).toBeVisible();
});

it.each(["running", undefined] as const)(
  "正文出现后收起独立思考，执行状态为 %s 时也可以展开",
  (status) => {
    const thought = {
      id: "thought",
      type: "reasoning",
      text: "确认用户意图。",
    } as const;
    const message: BotChatMessage = {
      id: "reasoning-before-reply",
      role: "assistant",
      status,
      displayParts: [thought],
    };
    const { rerender } = render(<MessageHarness message={message} />);
    expect(screen.getByText("确认用户意图。")).toBeVisible();

    rerender(
      <MessageHarness
        message={{
          ...message,
          displayParts: [
            thought,
            { type: "text", text: "你好，有什么可以帮你？" },
          ],
        }}
      />,
    );
    const trigger = screen.getByRole("button", { name: "查看过程" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("确认用户意图。")).not.toBeInTheDocument();
    expect(screen.getByText("你好，有什么可以帮你？")).toBeVisible();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("确认用户意图。")).toBeVisible();
    fireEvent.click(trigger);
    expect(screen.queryByText("确认用户意图。")).not.toBeInTheDocument();
  },
);

it("失败时保留过程，纯正文完成消息不增加空的过程入口", async () => {
  const { rerender } = render(
    <MessageHarness message={resultMessage("failed")} />,
  );
  expect(screen.getByText("先检查配置来源。")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "用时 22.0s" }),
  ).not.toBeInTheDocument();
  rerender(
    <MessageHarness
      message={{
        id: "text-only",
        role: "assistant",
        status: "completed",
        displayParts: [{ type: "text", text: "直接回复。" }],
      }}
    />,
  );
  expect(await screen.findByText("直接回复。")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: /用时|查看过程/ }),
  ).not.toBeInTheDocument();
});

it("英文摘要与无耗时的历史过程入口使用对应翻译", async () => {
  await i18n.changeLanguage("en-US");
  try {
    const { rerender } = render(<MessageHarness message={resultMessage()} />);
    expect(screen.getByRole("button", { name: "Took 22.0s" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    rerender(
      <MessageHarness
        message={{
          id: "without-metrics",
          role: "assistant",
          status: "completed",
          displayParts: [
            { type: "reasoning", text: "历史思考过程。" },
            { type: "text", text: "历史最终回复。" },
          ],
        }}
      />,
    );
    const toggle = await screen.findByRole("button", { name: "View process" });
    expect(await screen.findByText("历史最终回复。")).toBeVisible();
    fireEvent.click(toggle);
    expect(screen.getByText("历史思考过程。")).toBeVisible();
  } finally {
    await i18n.changeLanguage("zh-CN");
  }
});

it("耗时与 Token 详情合并到过程入口，键盘聚焦可查看", async () => {
  render(<MessageHarness message={resultMessage()} />);
  const toggle = screen.getByRole("button", { name: "用时 22.0s" });
  fireEvent.focus(toggle);
  const details = await screen.findByRole("tooltip");
  expect(details).toHaveTextContent("耗时:");
  expect(details).toHaveTextContent("输出:");
  expect(details).toHaveTextContent("1,482");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
});

it("纯正文完成消息保留底部用量入口", () => {
  render(
    <MessageHarness
      message={{
        id: "plain-with-metrics",
        role: "assistant",
        status: "completed",
        runMetrics: { durationMs: 22_000 },
        displayParts: [{ type: "text", text: "直接回复，无中间过程。" }],
      }}
    />,
  );
  expect(
    screen.getByRole("button", { name: "查看执行耗时与 Token 用量" }),
  ).toBeVisible();
  expect(screen.queryByRole("separator")).not.toBeInTheDocument();
});

it("关闭用量展示时仍可展开过程，且不暴露 Token 详情", async () => {
  render(<MessageHarness message={resultMessage()} showUsageMetrics={false} />);
  const toggle = screen.getByRole("button", { name: "用时 22.0s" });
  fireEvent.focus(toggle);
  expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  expect(screen.getAllByText(/22\.0s/)).toHaveLength(1);
  fireEvent.click(toggle);
  expect(screen.getByText("先检查配置来源。")).toBeVisible();
});

it("完成时收起过程会把工具入口中的键盘焦点还给耗时摘要", () => {
  const view = render(<MessageHarness message={resultMessage("running")} />);
  const tool = screen.getByRole("button", { name: "已读取文件" });
  tool.focus();
  expect(document.activeElement).toBe(tool);
  view.rerender(<MessageHarness message={resultMessage()} />);
  const summary = screen.getByRole("button", { name: "用时 22.0s" });
  expect(document.activeElement).toBe(summary);
  expect(summary).toHaveAttribute("aria-expanded", "false");
});

it("截图固定语料保留13.5s、过程说明、网络组、具体搜索动作、收起和最终分隔", () => {
  render(
    <MessageHarness
      message={{
        id: "screenshot-equivalence",
        role: "assistant",
        status: "completed",
        runMetrics: { durationMs: 13_500 },
        displayParts: [
          {
            id: "commentary",
            type: "process_commentary",
            text: "我会先查阅官方资料。",
          },
          {
            id: "search",
            type: "tool",
            toolCategory: "network",
            toolAction: "search_web",
            toolStatus: "completed",
            toolLabel: "搜索 OpenAI 官方资料",
          },
          { id: "body", type: "text", text: "已经完成核对，以下是最终答复。" },
        ],
      }}
    />,
  );
  const duration = screen.getByRole("button", { name: "用时 13.5s" });
  expect(duration).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("separator")).toBeVisible();
  expect(screen.getByText("已经完成核对，以下是最终答复。")).toBeVisible();
  fireEvent.click(duration);
  expect(screen.getByText("我会先查阅官方资料。")).toBeVisible();
  const network = screen.getByRole("button", { name: "已访问网络" });
  expect(network).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(network);
  expect(screen.getByText("搜索 OpenAI 官方资料")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "收起" }));
  expect(network).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("已经完成核对，以下是最终答复。")).toBeVisible();
});

it("只有普通回复使用 AI Answer，公开回复直接展示正文并保留用户引用定位", async () => {
  const greeting = { id: "greeting", role: "user", content: "你好" };
  const text =
    "你好！我是你的 AI 助手。\n\n    const result = true;\n\n最后一段。";
  const reply = {
    id: "public-reply",
    role: "assistant",
    content: text,
    replyToMessageId: greeting.id,
    sourceChatId: "work",
  };
  const [ordinary] = new ChatMessageProjection().update([
    {
      id: "ordinary",
      role: "assistant",
      status: "completed",
      createdSequence: 1,
      displayParts: [{ type: "text", text }],
    },
  ]);
  if (!ordinary) throw new Error("未找到普通聊天回复");
  const select = vi.fn();
  const locate = vi.fn();
  const deleteMessage = vi.fn();
  function publicRow(row: PublicMessage, quoted?: PublicMessage) {
    return (
      <PublicConversationMessage
        subject={{ subjectType: "waker", subjectId: "author" }}
        row={row}
        quoted={quoted}
        active={false}
        select={select}
        navigateToSource={() => {}}
        onDelete={deleteMessage}
        openFile={() => {}}
      />
    );
  }
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <TooltipProvider>
          <ChatMessageReplyActions.Provider value={{ locate, select }}>
            <AssistantMessage view={ordinary} name="助手" latest last />
            {publicRow(reply, greeting)}
            {publicRow({
              ...reply,
              id: "earlier",
              replyToMessageId: "outside-page",
            })}
            {publicRow(
              {
                id: "follow-up",
                role: "user",
                sequence: 3,
                content: "请继续",
                replyToMessageId: reply.id,
              },
              reply,
            )}
          </ChatMessageReplyActions.Provider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  for (const id of ["ordinary", reply.id, "earlier"]) {
    const bubble = container.querySelector<HTMLElement>(
      `[data-message-id="${id}"] [data-chat-message-bubble]`,
    );
    if (!bubble) throw new Error("未找到回复气泡");
    expect(
      within(bubble).queryByRole("button", { name: /定位原消息/ }),
    ).toBeNull();
    expect(within(bubble).queryByText("原消息在更早的历史中")).toBeNull();
    const answer = bubble.querySelector(".ui-ansc__answer");
    if (id === "ordinary") {
      expect(answer).toHaveAttribute("aria-busy", "false");
      expect(within(bubble).queryByText("回答")).toBeNull();
    } else expect(answer).toBeNull();
    expect(
      (answer ?? bubble).textContent?.startsWith("你好！我是你的 AI 助手。"),
    ).toBe(true);
    expect(bubble.querySelector("pre code")).toHaveTextContent(
      "const result = true;",
    );
    expect(within(bubble).getByText("最后一段。").tagName).toBe("P");
  }
  const publicMessage = container.querySelector<HTMLElement>(
    '[data-message-id="public-reply"]',
  );
  if (!publicMessage) throw new Error("未找到公开回复");
  const replyButton = within(publicMessage).getByRole("button", {
    name: "回复",
  });
  expect(publicMessage.querySelector("footer")).toBeNull();
  expect(publicMessage).not.toHaveClass("pb-4");
  expect(
    publicMessage.querySelector("[data-chat-message-bubble]")
      ?.nextElementSibling,
  ).toContainElement(replyButton);
  expect(
    container.querySelector('[data-message-id="ordinary"] footer'),
  ).toBeInTheDocument();
  const publicInput = container.querySelector<HTMLElement>(
    '[data-message-id="follow-up"]',
  );
  if (!publicInput) throw new Error("未找到公开用户消息");
  expect(publicInput.querySelector("footer")).toBeNull();
  const inputBubble = publicInput.querySelector("[data-chat-message-bubble]");
  const inputActions = inputBubble?.parentElement?.nextElementSibling;
  expect(inputActions).toHaveClass("order-first");
  expect(inputActions).toContainElement(
    within(publicInput).getByRole("button", { name: "复制消息" }),
  );
  expect(inputActions).toContainElement(
    within(publicInput).getByRole("button", { name: "更多操作" }),
  );
  expect(replyButton.tabIndex).toBe(0);
  replyButton.focus();
  await userEvent.keyboard("{Enter}");
  expect(select).toHaveBeenCalledWith(
    expect.objectContaining({ messageId: reply.id, role: "assistant" }),
  );
  const quote = screen.getByRole("button", { name: /定位原消息/ });
  fireEvent.click(quote);
  expect(locate).toHaveBeenCalledWith(reply.id, quote, "follow-up");
  const ordinaryMessage = container.querySelector<HTMLElement>(
    '[data-message-id="ordinary"]',
  );
  if (!ordinaryMessage) throw new Error("未找到普通回复");
  const ordinaryReply = within(ordinaryMessage).getByRole("button", {
    name: "回复",
  });
  const language = i18n.language;
  try {
    await act(async () => i18n.changeLanguage("en-US"));
    expect(replyButton).toHaveAccessibleName("Reply");
    expect(ordinaryReply).toHaveAccessibleName("Reply");
    act(() => ordinaryReply.focus());
    expect(await screen.findByRole("tooltip", { name: "Reply" })).toBeVisible();
    await userEvent.keyboard("{Enter}");
    expect(select).toHaveBeenLastCalledWith(
      expect.objectContaining({ messageId: "ordinary", role: "assistant" }),
    );
  } finally {
    await act(async () => i18n.changeLanguage(language));
  }
});

it("普通聊天与独立团队的助手操作都在各自消息的一条原生操作栏内", () => {
  const select = vi.fn();
  const { container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <OrdinaryConversationContext value={{ chatId: "chat" }}>
        <ChatMessageReplyActions value={{ select }}>
          <MessageHarness
            message={{
              id: "chat-message",
              createdAt: 1700000000000,
              createdSequence: 1,
              role: "assistant",
              status: "completed",
              displayParts: [{ type: "text", text: "普通回答" }],
            }}
          />
        </ChatMessageReplyActions>
      </OrdinaryConversationContext>
      <OrdinaryConversationContext
        value={{ conversationId: "conversation", teamId: "team" }}
      >
        <MemoryRouter>
          <TooltipProvider>
            <PublicConversationMessage
              subject={{ subjectType: "team", subjectId: "team" }}
              row={{
                id: "public-message",
                role: "assistant",
                sequence: 1,
                content: "团队回答",
              }}
              inTimeline
              active
              select={select}
              onDelete={vi.fn()}
              openFile={vi.fn()}
            />
          </TooltipProvider>
        </MemoryRouter>
      </OrdinaryConversationContext>
    </QueryClientProvider>,
  );
  for (const id of ["chat-message", "public-message"]) {
    const row = container.querySelector<HTMLElement>(
      `[data-message-id="${id}"]`,
    );
    if (!row) throw new Error("缺少测试消息");
    const bar = within(row).getByRole("group", { name: "消息操作" });
    const footer = row.querySelector("footer");
    expect(bar.closest("footer")).toBe(footer);
    expect(footer).toHaveClass(
      "opacity-0",
      "pointer-events-none",
      "group-hover/message-actions:opacity-100",
      "group-has-[:focus-visible]/message-actions:opacity-100",
      "has-[[aria-expanded=true]]:opacity-100",
      "has-[[data-state=open]]:opacity-100",
      "[@media(hover:none)]:opacity-100",
    );
    expect(bar.closest(".ui-mac")).not.toHaveClass("opacity-0");
    if (id === "chat-message") {
      expect(row.querySelector("time")?.closest("footer")).toBe(footer);
    }
    expect(bar.closest("[data-ui-message]")).toBe(row);
    const actions = within(bar)
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"));
    expect(actions).toEqual(
      id === "chat-message"
        ? ["复制", "回复"]
        : ["复制消息", "回复", "更多操作"],
    );
    expect(row.querySelectorAll("footer button")).toHaveLength(actions.length);
  }
});
