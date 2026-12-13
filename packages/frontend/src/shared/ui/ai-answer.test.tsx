import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { MarkdownText } from "@/shared/markdown/MarkdownText";
import answerStyles from "@/shared/styles/ai-answer.css?raw";
import { AIAnswer, AnswerStreamText } from "./ai-answer";

const components = { streamText: AnswerStreamText };
function body(text: string, streaming = true) {
  return (
    <AIAnswer
      framed
      streaming={streaming}
      answer={
        <MarkdownText
          className="chat-markdown type-chat"
          text={text}
          streaming={streaming}
          components={components}
        />
      }
    />
  );
}

it("可见时只渐显新增文字，离屏、恢复和完成均不重播前文", () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const { container, rerender } = render(body("第一"));
    const answer = container.querySelector(".ui-ansc__answer");
    if (!answer) throw new Error("缺少正文");
    const rect = vi.spyOn(answer, "getBoundingClientRect");
    rect.mockReturnValue(new DOMRect(10, 10, 80, 24));
    fireEvent.focus(window);
    expect(answer).toHaveAttribute("aria-busy", "true");
    expect(answer.querySelector(".ui-ansc__caret")).toBeTruthy();
    expect(answer.querySelector(".ui-ansc__w")).toBeNull();
    rerender(body("第一段"));
    const added = screen.getByText("段");
    expect(added).toHaveClass("ui-ansc__w");
    rerender(body("第一段继续"));
    expect(answer).toHaveTextContent("第一段继续");
    expect(screen.getByText("段")).toBe(added);
    expect(screen.getByText("继续")).toHaveClass("ui-ansc__w");
    rect.mockReturnValue(new DOMRect(10, -60, 80, 24));
    fireEvent(document, new Event("visibilitychange"));
    rerender(body("第一段继续更新"));
    expect(answer).toHaveTextContent("第一段继续更新");
    expect(answer.querySelector(".ui-ansc__w,.ui-ansc__caret")).toBeNull();
    rect.mockReturnValue(new DOMRect(10, 10, 80, 24));
    fireEvent.focus(window);
    expect(answer.querySelector(".ui-ansc__w")).toBeNull();
    rerender(body("第一段继续更新完成", false));
    expect(answer).toHaveTextContent("第一段继续更新完成");
    expect(answer).toHaveAttribute("aria-busy", "false");
    expect(answer.closest(".ui-ansc")).toHaveAttribute("data-framed");
    expect(answer.querySelector(".ui-ansc__w,.ui-ansc__caret")).toBeNull();
    expect(
      container.querySelector(".ui-ansc__mark,.ui-ansc__label,.ui-ansc__foot"),
    ).toBeNull();
  } finally {
    focused.mockRestore();
  }
});

it("连续追加不排队，旧片段合并后仍保留全文，修正已输出的文字时丢弃旧边界", () => {
  const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  try {
    const { container, rerender } = render(body("开始"));
    const answer = container.querySelector(".ui-ansc__answer");
    if (!answer) throw new Error("缺少正文");
    vi.spyOn(answer, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 10, 80, 24),
    );
    fireEvent.focus(window);
    let text = "开始";
    for (let i = 0; i < 48; i++) {
      text += String(i);
      rerender(body(text));
      expect(answer.textContent).toBe(text);
    }
    expect(answer.querySelectorAll(".ui-ansc__w").length).toBeLessThan(48);
    expect(screen.getByText("47")).toHaveClass("ui-ansc__w");
    rerender(body("修正后的内容"));
    expect(answer.textContent).toBe("修正后的内容");
    expect(answer.querySelector(".ui-ansc__w")).toBeNull();
  } finally {
    focused.mockRestore();
  }
});

it("普通文本和复杂语法共用 Markdown，未关联的编号保留原文", () => {
  const { container, rerender } = render(body("**答复** [1]\n\n- one\n- two"));
  const first = screen.getByText("答复");
  expect(first.tagName).toBe("STRONG");
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
  rerender(
    body("**答复** [1]\n\n- one\n- two\n\n| A |\n| --- |\n| b |\n\n`a.js`"),
  );
  expect(screen.getByText("答复")).toBe(first);
  expect(container.querySelector(".ui-ansc__answer p")).toHaveTextContent(
    "答复 [1]",
  );
  expect(screen.getByRole("cell")).toHaveTextContent("b");
  expect(screen.getByText("a.js").tagName).toBe("CODE");
});

it.each(["普通回答", "主会话气泡"])(
  "%s 流式和完成态只隐藏标题前的分割线，保留段落分隔和代码原文",
  (kind) => {
    const text =
      "前言\n\n---\n\n## 标题\n\n第一段\n\n---\n\n第二段\n\n```\n---\n```";
    const view = (streaming: boolean) => (
      <>
        <style>{answerStyles}</style>
        {kind === "普通回答" ? (
          body(text, streaming)
        ) : (
          <div data-main-conversation>
            <MarkdownText
              className="chat-markdown"
              data-chat-markdown="assistant"
              text={text}
              streaming={streaming}
            />
          </div>
        )}
      </>
    );
    const { container, rerender } = render(view(true));
    for (const streaming of [true, false]) {
      if (!streaming) rerender(view(false));
      const lines = container.querySelectorAll("hr");
      expect(lines).toHaveLength(2);
      expect(lines[0]).not.toBeVisible();
      expect(lines[1]).toBeVisible();
      expect(screen.getByRole("heading")).toHaveStyle({ marginTop: "16px" });
      expect(container.querySelector("pre code")).toHaveTextContent("---");
    }
  },
);
