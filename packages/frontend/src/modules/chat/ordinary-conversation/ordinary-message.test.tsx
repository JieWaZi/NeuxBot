import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { FileReferenceProvider } from "@/shared/workspace/file-reference-link";
import { emptyFileReferenceContext } from "@/shared/workspace/file-reference";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { ChatMessageProjection } from "../components/chat-message-nodes";
import { ChatMessageList } from "../components/chat-thread";
import { PublicConversationMessage } from "../components/main-conversation-message";
import { OrdinaryConversationContext } from "./context";
import type { BotChatMessage } from "../runtime/chat-projection";

vi.mock("./trace", () => ({
  ExecutionTraceButton: ({
    chatId,
    executionId,
  }: {
    chatId: string;
    executionId: string;
  }) => (
    <button>
      {chatId}/{executionId}
    </button>
  ),
  ExecutionTraceProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));
const projection = new ChatMessageProjection();
const tools: NonNullable<BotChatMessage["displayParts"]> = [
  {
    type: "tool",
    id: "a",
    toolCallId: "a",
    toolCategory: "file_read",
    toolStatus: "completed",
    toolSafeSummary: { path: "do-not-display.ts" },
  },
  {
    type: "tool",
    id: "b",
    toolCallId: "b",
    toolCategory: "file_read",
    toolStatus: "completed",
  },
];
function thread(
  status: "running" | "completed" | "failed",
  text?: string,
  parts = tools,
  timing: Pick<BotChatMessage, "runMetrics" | "createdAt"> = {},
) {
  return (
    <TooltipProvider>
      <OrdinaryConversationContext value={{ chatId: "personal" }}>
        <ChatMessageList
          name="伙伴"
          views={projection.update([
            { id: "in", role: "user", content: "检查一下" },
            {
              id: "out",
              role: "assistant",
              executionId: "exec",
              status,
              ...timing,
              displayParts: [
                ...parts,
                ...(text
                  ? [{ type: "text" as const, id: "answer", text }]
                  : []),
              ],
            },
          ])}
        />
      </OrdinaryConversationContext>
    </TooltipProvider>
  );
}

it("普通会话只展示聚合步骤，折叠和独立的轨迹入口互不影响", () => {
  const view = render(thread("running"));
  expect(view.container.querySelector(".ui-ansc")).toBeNull();
  expect(
    screen.getByText("检查一下").closest(".ui-th-user__bubble"),
  ).toBeTruthy();
  const toggle = screen.getByRole("button", { expanded: true });
  expect(
    screen.getByText("检查一下").closest(".ui-th-user__bubble"),
  ).toHaveClass("bg-user-message-background", "text-user-message-content");
  expect(view.container.querySelectorAll(".ui-thinkc__mark i")).toHaveLength(9);
  expect(
    view.container.querySelector(".ui-thinkc__title .ui-thinkc__shimmer"),
  ).toBeTruthy();
  expect(view.container.querySelectorAll(".ui-thinkc__item")).toHaveLength(1);
  expect(screen.queryByText(/do-not-display/)).toBeNull();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  const trace = screen.getByText("personal/exec");
  expect(trace.closest(".ui-thinkc__header")).toContainElement(toggle);
  expect(toggle).not.toContainElement(trace);
  view.rerender(thread("running", "部分回答"));
  expect(screen.getByText("personal/exec")).toBe(trace);
  const answer = screen.getByText("部分回答").closest(".ui-ansc");
  expect(answer).toBeVisible();
  expect(answer).not.toHaveAttribute("data-framed");
  expect(answer).toHaveAttribute("data-phase", "writing");
  fireEvent.click(toggle);
  view.rerender(thread("completed", "完整回答"));
  expect(screen.getByText("personal/exec").closest("footer")).toBeTruthy();
  expect(toggle.querySelector(".ui-thinkc__chevron")).toBeVisible();
  fireEvent.click(screen.getByText("personal/exec"));
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("完整回答").closest(".ui-ansc")).toBe(answer);
  expect(answer).not.toHaveAttribute("data-framed");
  expect(view.container.querySelector(".ui-thinkc__check")).toBeTruthy();
});
it("普通正文追加表格和代码时复用同一段 Markdown，完成后保留阅读节点", () => {
  const view = render(thread("running", "第一段 **加粗**", []));
  const first = screen.getByText("加粗");
  expect(first.tagName).toBe("STRONG");
  const markdown = first.closest<HTMLElement>(
    '[data-chat-markdown="assistant"]',
  );
  const node = first.closest("[data-chat-node-id]");
  expect(node).toContainElement(markdown);
  const text =
    "第一段 **加粗**\n\n|列|\n|---|\n|值|\n\n```js\nconst a = 1;\n```";
  view.rerender(thread("running", text, []));
  expect(screen.getByText("加粗")).toBe(first);
  expect(markdown).toContainElement(screen.getByRole("cell"));
  expect(markdown?.querySelector("pre code")).toHaveTextContent("const a = 1;");
  view.rerender(thread("completed", text, []));
  expect(first.closest("[data-chat-node-id]")).toBe(node);
  expect(
    screen.getByText("加粗").closest("[data-chat-readable-body]"),
  ).toContainElement(markdown);
  expect(markdown?.closest(".ui-ansc")).not.toHaveAttribute("data-framed");
});

it("流式文字持续更新，改判为过程后完整保留长段落和换行", () => {
  const view = render(thread("running", "正在核对", []));
  expect(screen.getByText("正在核对")).toBeVisible();
  expect(screen.getByText("正在核对").closest(".ui-ansc")).not.toHaveAttribute(
    "data-framed",
  );
  view.rerender(thread("running", "正在核对来源", []));
  expect(screen.getByText("正在核对来源")).toBeVisible();
  const text = "正在核对来源" + "内容".repeat(80) + "\n第二段说明";
  view.rerender(
    thread("running", undefined, [
      { id: "answer", type: "process_commentary", text },
      ...tools,
    ]),
  );
  expect(
    view.container.querySelector("[data-thinking-preview] p")?.textContent,
  ).toBe(text);
  expect(view.container.querySelector(".ui-ansc")).toBeNull();
  view.rerender(thread("failed", "未完成的片段", []));
  expect(screen.getByText("未完成的片段")).toBeVisible();
  expect(view.container.querySelector("[data-framed]")).toBeNull();
});

it("纯正文首段直接流式展示，追加文字才渐显，定稿保留原位", () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const view = render(thread("running", "第一段", []));
    const answer = view.container.querySelector(".ui-ansc__answer");
    if (!answer) throw new Error("缺少流式正文");
    expect(view.container.querySelector(".ui-thinkc")).toBeNull();
    vi.spyOn(answer, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 10, 80, 24),
    );
    fireEvent.focus(window);
    expect(answer.querySelector(".ui-ansc__caret")).toBeTruthy();
    view.rerender(thread("running", "第一段继续", []));
    expect(screen.getByText("继续")).toHaveClass("ui-ansc__w");
    expect(answer).toHaveTextContent("第一段继续");
    view.rerender(thread("completed", "第一段继续", []));
    expect(view.container.querySelector(".ui-ansc__answer")).toBe(answer);
    expect(answer.querySelector(".ui-ansc__w,.ui-ansc__caret")).toBeNull();
  } finally {
    focused.mockRestore();
  }
});

it("思考流式跟随末尾，开始回答后展示开头，定稿保留思考预览", () => {
  const progress = {
    id: "progress",
    type: "text" as const,
    text: "我会先读取文件",
  };
  const view = render(thread("running", undefined, [progress, ...tools]));
  const header = view.container.querySelector(".ui-thinkc");
  expect(header).toBeVisible();
  const title = header?.querySelector(".ui-thinkc__title");
  const label = title?.textContent;
  expect(screen.getAllByText(progress.text)).toHaveLength(1);
  expect(
    screen.getByText(progress.text).closest(".ui-thinkc__item"),
  ).toBeTruthy();
  const toggle = screen.getByRole("button", { expanded: true });
  const parts = [progress, ...tools];
  view.rerender(thread("running", "再核对", parts));
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(header).not.toHaveAttribute("data-done");
  expect(screen.getByText("再核对").closest(".ui-ansc")).toHaveAttribute(
    "data-phase",
    "writing",
  );
  expect(title?.textContent).toBe(label);
  const second = { id: "check", type: "text" as const, text: "再核对" };
  const reasoning = {
    id: "reason",
    type: "reasoning" as const,
    text: "检查结果",
  };
  const updated = [...parts, second, reasoning];
  view.rerender(thread("running", undefined, updated));
  expect(screen.getAllByText(second.text)).toHaveLength(1);
  expect(view.container.querySelector(".ui-thinkc")).toBe(header);
  expect(title?.textContent).toBe(label);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText(reasoning.text).parentElement).toHaveAttribute(
    "data-thinking-preview",
    "tail",
  );
  view.rerender(thread("running", "最终结果", updated));
  expect(screen.getByText(reasoning.text).parentElement).toHaveAttribute(
    "data-thinking-preview",
    "head",
  );
  const markdown = screen.getByText("最终结果").closest("[data-chat-markdown]");
  expect(markdown).toBeVisible();
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  view.rerender(thread("completed", "最终结果", updated));
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByText("最终结果").closest("[data-chat-markdown]")).toBe(
    markdown,
  );
  expect(screen.getAllByText("最终结果")).toHaveLength(1);
});

it("工具运行时的文字留在过程，工具结束后新正文立即流式渐显", () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const view = render(
      thread("running", "还在读取", [
        {
          id: "tool",
          type: "tool",
          toolStatus: "running",
          toolCategory: "file_read",
        },
      ]),
    );
    expect(
      screen.getByText("还在读取").closest(".ui-thinkc__item"),
    ).toBeTruthy();
    expect(view.container.querySelector(".ui-ansc")).toBeNull();
    const parts = [
      {
        id: "tool",
        type: "tool" as const,
        toolStatus: "completed" as const,
        toolCategory: "file_read" as const,
      },
      { id: "progress", type: "process_commentary" as const, text: "还在读取" },
    ];
    view.rerender(thread("running", "找到", parts));
    const answer = view.container.querySelector(".ui-ansc__answer");
    if (!answer) throw new Error("缺少流式正文");
    vi.spyOn(answer, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 10, 80, 24),
    );
    fireEvent.focus(window);
    view.rerender(thread("running", "找到两个结果", parts));
    expect(screen.getByText("两个结果")).toHaveClass("ui-ansc__w");
    expect(answer).toHaveTextContent("找到两个结果");
    expect(answer.querySelector(".ui-ansc__caret")).toBeTruthy();
    expect(screen.getAllByText("还在读取")).toHaveLength(1);
    expect(
      view.container.querySelector(".ui-thinkc__item[data-active]"),
    ).toBeNull();
  } finally {
    focused.mockRestore();
  }
});

it("开始回答时默认收起过程并保留运行轨迹入口，历史加载不播放执行动画", () => {
  const view = render(thread("running"));
  const toggle = screen.getByRole("button", { expanded: true });
  const trace = screen.getByText("personal/exec");
  view.rerender(thread("running", "开始回答"));
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("personal/exec")).toBe(trace);
  expect(trace).toBeVisible();
  expect(
    view.container.querySelector(".ui-thinkc__title .ui-thinkc__shimmer"),
  ).toBeTruthy();
  view.unmount();
  const history = render(thread("completed", "历史内容"));
  expect(screen.getByRole("button", { expanded: false })).toBeVisible();
  expect(history.container.querySelector("[data-animate]")).toBeNull();
});
it("独立团队答复直接显示在会话底色上，固定主会话保留原来的卡片", () => {
  const client = new QueryClient();
  const message = (ordinary: boolean, preview = false) => {
    const body = (
      <PublicConversationMessage
        subject={{
          subjectType: "team",
          subjectId: "team",
          ...(ordinary ? { conversationId: "independent" } : {}),
        }}
        preview={preview}
        row={{ id: "msg", role: "assistant", content: "团队结果" }}
        active
        openFile={() => {}}
      />
    );
    return (
      <MemoryRouter>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            {ordinary ? (
              <OrdinaryConversationContext
                value={{ conversationId: "independent" }}
              >
                {body}
              </OrdinaryConversationContext>
            ) : (
              body
            )}
          </TooltipProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
  };
  const view = render(message(true, true));
  const answer = screen.getByText("团队结果").closest(".ui-ansc");
  expect(answer).toHaveAttribute("data-phase", "writing");
  expect(answer).not.toHaveAttribute("data-framed");
  view.rerender(message(true));
  expect(screen.getByText("团队结果").closest(".ui-ansc")).toBe(answer);
  expect(answer).toHaveAttribute("data-phase", "done");
  expect(answer).not.toHaveAttribute("data-framed");
  expect(
    view.container.querySelector(
      "[data-companion-avatar], [data-chat-message-card]",
    ),
  ).toBeNull();
  view.rerender(message(false));
  expect(
    screen.getByText("团队结果").closest("[data-chat-message-card]"),
  ).toBeTruthy();
  expect(view.container.querySelector(".ui-ansc")).toBeNull();
});

it("普通会话的委派和回件直接从署名跳转，固定主会话仍可用头像", async () => {
  const { TeamPartnerButton } =
    await import("../components/team-partner-button");
  const entry = <TeamPartnerButton name="接单伙伴" linkAvatarOnly to="/work" />;
  const view = render(
    <MemoryRouter>
      <OrdinaryConversationContext value={{ conversationId: "independent" }}>
        {entry}
      </OrdinaryConversationContext>
    </MemoryRouter>,
  );
  expect(screen.getByRole("link")).toHaveTextContent("接单伙伴");
  expect(view.container.querySelector(".size-avatar-xs")).toBeNull();
  view.rerender(<MemoryRouter>{entry}</MemoryRouter>);
  expect(
    screen.getByRole("link").querySelector(".size-avatar-xs"),
  ).toBeTruthy();
});

it("过程折叠后仍逐项展示审批决定、命令和授权目标", () => {
  const parts: NonNullable<BotChatMessage["displayParts"]> = [
    { optionKind: "allow_always", optionName: "Allow for session" },
    { optionKind: "reject_once", optionName: "Reject once" },
    {
      optionKind: "allow_always",
      optionName: "Allow commands starting with `pnpm`",
    },
    {
      optionKind: "allow_always",
      optionName: "Allow example.org in the Future",
    },
  ].map((option, index) => ({
    id: String(index),
    type: "tool",
    toolCallId: String(index),
    toolCategory: "command",
    toolStatus: "completed",
    toolApprovalResult: {
      ...option,
      result: "selected",
      command: "pnpm test",
    },
  }));
  const { container } = render(
    <TooltipProvider>
      <OrdinaryConversationContext value={{ chatId: "one" }}>
        <ChatMessageList
          name="伙伴"
          views={new ChatMessageProjection().update([
            {
              id: "review",
              role: "assistant",
              status: "completed",
              executionId: "review",
              displayParts: parts,
            },
          ])}
        />
      </OrdinaryConversationContext>
    </TooltipProvider>,
  );
  expect(screen.getByRole("button", { expanded: false })).toBeVisible();
  expect(container.querySelectorAll("[data-approval-receipt]")).toHaveLength(4);
  expect(screen.getAllByText("pnpm test")).toHaveLength(4);
  expect(screen.getByText("本次会话已允许")).toBeVisible();
  expect(screen.getByText("已拒绝")).toBeVisible();
  expect(screen.getByText("已允许所有以「pnpm」开头的命令")).toBeVisible();
  expect(screen.getByText("以后将允许 example.org")).toBeVisible();
});

it("网页来源保留页面地址、归并重复来源，更多可展开，只有域名时不推测链接", () => {
  const onOpenURL = vi.fn();
  const url = "https://example.org/article";
  const view = render(
    <FileReferenceProvider
      context={emptyFileReferenceContext}
      onOpenURL={onOpenURL}
    >
      {thread("running", undefined, [
        {
          type: "tool",
          id: "web1",
          toolCallId: "web1",
          toolCategory: "network",
          toolStatus: "completed",
          toolSafeSummary: {
            domain: "example.org",
            sources: [
              url,
              "https://example.org/news",
              "https://example.com/",
              "https://example.net/docs",
            ],
          },
        },
        {
          type: "tool",
          id: "web2",
          toolCallId: "web2",
          toolCategory: "network",
          toolStatus: "completed",
          toolSafeSummary: {
            domain: "other.example",
            sources: [
              url,
              "invalid",
              "file:///tmp/secret",
              "javascript:alert(1)",
              "https://user:secret@example.com/",
              "https://example.org/unsafe?key=secret",
              "https://example.org/last",
            ],
          },
        },
      ])}
    </FileReferenceProvider>,
  );
  expect(view.container.querySelectorAll(".ui-thinkc__sources")).toHaveLength(
    1,
  );
  expect(screen.getAllByRole("link")).toHaveLength(4);
  const first = screen.getByRole("link", { name: "example.org/article" });
  expect(first).toHaveAttribute("href", url);
  fireEvent.click(first);
  expect(onOpenURL).toHaveBeenCalledWith(url);
  fireEvent.click(screen.getByRole("button", { name: "另 2 条" }));
  expect(screen.getAllByRole("link")).toHaveLength(5);
  expect(screen.getByText("other.example").closest("a")).toBeNull();
  expect(view.container).not.toHaveTextContent(/secret|javascript|invalid/);
  fireEvent.click(screen.getByRole("button", { name: "收起" }));
  expect(screen.queryByRole("link", { name: "example.org/last" })).toBeNull();
});

it("等待首个事件时直接在会话底色上展示加载动画", () => {
  const view = render(thread("running", undefined, []));
  expect(view.container.querySelector(".ui-tlc")).toHaveAttribute(
    "data-variant",
    "plain",
  );
  expect(view.container.querySelector(".ui-ansc")).toBeNull();
});
