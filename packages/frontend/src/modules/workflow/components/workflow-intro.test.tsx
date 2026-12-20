import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { GLOW_MS, MOVE_MS } from "#affectui/ai-chat-workflow";
import "@/shared/i18n";
import { WorkflowIntro } from "./workflow-intro";

afterEach(() => {
  cleanup();
  document.querySelector("[data-prompt-scene]")?.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderWithComposer() {
  const scene = document.createElement("div");
  scene.setAttribute("data-prompt-scene", "");
  const preview = document.createElement("div");
  const composer = document.createElement("div");
  composer.setAttribute("data-prompt-host", "");
  const editor = document.createElement("input");
  editor.setAttribute("data-chat-composer-input", "true");
  composer.append(editor);
  scene.append(preview, composer);
  document.body.append(scene);
  const view = render(<WorkflowIntro active composer={composer} />, {
    container: preview,
  });
  return { ...view, composer, editor, scene };
}

it("工作流演示只在活动场景的可见区域播放，装饰图对读屏隐藏", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  bounds.mockReturnValue(new DOMRect(0, 0, 640, 324));
  const view = renderWithComposer();
  const intro = view.container.querySelector("[data-workflow-intro]");
  expect(intro).toHaveAttribute("aria-hidden", "true");
  expect(intro).toHaveAttribute("data-motion", "playing");
  bounds.mockReturnValue(new DOMRect(0, -500, 640, 324));
  fireEvent(document, new Event("visibilitychange"));
  expect(intro).toHaveAttribute("data-motion", "paused");
  bounds.mockReturnValue(new DOMRect(0, 0, 640, 324));
  fireEvent(document, new Event("visibilitychange"));
  expect(intro).toHaveAttribute("data-motion", "playing");
  view.rerender(<WorkflowIntro active={false} composer={view.composer} />);
  expect(intro).toHaveAttribute("data-motion", "paused");
});

it("工作流演示离屏后只继续剩余的打字、下移和淡出时长", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 600),
  );
  const { container, composer, scene, rerender } = renderWithComposer();
  const phase = () =>
    container
      .querySelector("[data-workflow-intro]")
      ?.getAttribute("data-phase");
  const advance = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  const pause = () => {
    const before = phase();
    rerender(<WorkflowIntro active={false} composer={composer} />);
    advance(5000);
    expect(phase()).toBe(before);
    rerender(<WorkflowIntro active composer={composer} />);
  };
  advance(700);
  const prompt = composer.querySelector("bdi");
  const partial = prompt?.textContent;
  pause();
  advance(150);
  expect(prompt?.textContent).not.toBe(partial);
  advance(710);
  expect(phase()).toBe("sent");
  fireEvent.click(scene);
  advance(MOVE_MS - 80);
  pause();
  advance(80);
  expect(phase()).toBe("land");
  advance(GLOW_MS - 80);
  pause();
  advance(80);
  expect(phase()).toBe("ready");
});

it("工作流演示在减少动态效果时展示完整分组、执行数据和未采用的分支", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { container, composer } = renderWithComposer();
  const intro = container.querySelector("[data-workflow-intro]");
  expect(intro).toHaveAttribute("data-motion", "still");
  expect(intro).toHaveAttribute("data-phase", "ready");
  expect(composer.querySelector(".ui-atw-prompt")).toBeNull();
  expect(intro?.querySelectorAll(".ui-caw-group")).toHaveLength(5);
  expect(intro?.querySelectorAll(".ui-caw-node")).toHaveLength(7);
  expect(intro?.querySelectorAll(".ui-caw-line")).toHaveLength(6);
  expect(
    intro?.querySelectorAll('.ui-caw-status[data-status="done"]'),
  ).toHaveLength(6);
  const write = intro?.querySelector('[data-step="write"]');
  expect(write).toHaveTextContent("Sonnet 5.5");
  expect(write?.querySelector(".ui-caw-node__task")).toHaveTextContent(
    "Instagram",
  );
  expect(write?.querySelector(".ui-caw-node__meta")).toHaveTextContent(
    "2 条 · 2.1s",
  );
  expect(intro?.querySelector('[data-step="ask"]')).toHaveTextContent("Gmail");
  expect(intro?.querySelector('[data-step="review"]')).toHaveAttribute(
    "data-state",
    "skipped",
  );
  expect(intro?.querySelector('[data-edge="check-review"]')).toHaveAttribute(
    "data-state",
    "skipped",
  );
  expect(intro).toHaveTextContent("2 条通过");
  expect(intro).toHaveTextContent("未通过");
});

it.each([
  [1330, 300, 5],
  [1000, 300, 4],
  [680, 300, 4],
  [720, 620, 2],
  [390, 570, 2],
])(
  "工作流演示在 %i × %i 的画布内换行显示完整分支",
  (width, height, columns) => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(
      width,
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(
      height,
    );
    const { container } = renderWithComposer();
    const canvas = container.querySelector(".ui-caw");
    expect(canvas).toHaveAttribute("data-columns", String(columns));
    const world = canvas?.querySelector<HTMLElement>(".ui-caw-world");
    const scale = world?.style.transform.match(/scale\(([\d.]+)\)/);
    expect(Number(scale?.[1])).toBeGreaterThanOrEqual(0.8);
    const step = (id: string) => {
      const node = container.querySelector<HTMLElement>(`[data-step="${id}"]`);
      if (!node) throw new Error(`缺少工作流演示节点 ${id}`);
      return { x: parseFloat(node.style.left), y: parseFloat(node.style.top) };
    };
    expect(step("ask").y).toBeGreaterThan(step("read").y);
    expect(step("review").y).toBeGreaterThan(step("check").y);
    if (columns < 5) expect(step("save").y).toBeGreaterThan(step("check").y);
    else expect(step("save").x).toBeGreaterThan(step("check").x);
    if (columns === 2) expect(step("write").y).toBeGreaterThan(step("read").y);
  },
);

it("工作流演示输入期间保留画布轮廓，按范例并行生成和跟进，在校验后分流", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 600),
  );
  const { container, composer, editor } = renderWithComposer();
  const intro = container.querySelector("[data-workflow-intro]");
  expect(intro?.querySelectorAll(".ui-caw-node[data-skel]")).toHaveLength(7);
  const prompt = composer.querySelector("bdi");
  expect(intro?.querySelector("bdi")).toBeNull();
  expect(prompt).toBeEmptyDOMElement();
  act(() => {
    vi.advanceTimersByTime(750);
  });
  expect(prompt).toHaveTextContent(/^每周一/);
  expect(prompt).not.toHaveTextContent("排期");
  const state = (id: string) =>
    intro?.querySelector(`[data-step="${id}"]`)?.getAttribute("data-state");
  function advanceUntil(id: string, status: string) {
    for (let frame = 0; frame < 30 && state(id) !== status; frame++) {
      act(() => {
        vi.advanceTimersToNextTimer();
      });
    }
    expect(state(id)).toBe(status);
  }
  advanceUntil("write", "running");
  expect(prompt).toHaveTextContent("每周一把表格里的选题写成帖子并排期");
  expect(state("read")).toBe("done");
  expect(state("ask")).toBe("running");
  advanceUntil("save", "done");
  expect(state("review")).toBe("skipped");
  expect(intro?.querySelector("[data-skel]")).toBeNull();
  expect(editor.value).toBe("");
  act(() => {
    vi.advanceTimersToNextTimer();
  });
  expect(intro).toHaveAttribute("data-phase", "move");
  expect(composer.querySelector(".ui-atw-prompt")).toHaveAttribute(
    "data-phase",
    "move",
  );
  act(() => {
    vi.advanceTimersToNextTimer();
  });
  expect(intro).toHaveAttribute("data-phase", "land");
  expect(composer.querySelector(".ui-atw-ring")).toBeInTheDocument();
  expect(editor).not.toHaveFocus();
  act(() => {
    vi.advanceTimersByTime(30000);
  });
  expect(intro).toHaveAttribute("data-phase", "ready");
  expect(state("save")).toBe("done");
  expect(composer.querySelector(".ui-atw-prompt")).toBeNull();
  expect(composer.querySelector("input")).toBe(editor);
});

it.each(["空白处", "流程节点", "示例输入框"])(
  "工作流演示点击%s直接下移并聚焦，重复点击不重播",
  (area) => {
    vi.useFakeTimers();
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 1000, 600),
    );
    const { container, composer, editor, scene } = renderWithComposer();
    const intro = container.querySelector("[data-workflow-intro]");
    const other = document.createElement("button");
    scene.append(other);
    fireEvent.click(document.body);
    fireEvent.click(other);
    fireEvent.click(scene, { button: 2 });
    expect(intro).toHaveAttribute("data-phase", "typing");
    const target =
      area === "流程节点"
        ? container.querySelector("[data-step]")
        : area === "示例输入框"
          ? composer
          : scene;
    if (!target) throw new Error("未找到演示区域");
    fireEvent.click(target);
    expect(intro).toHaveAttribute("data-phase", "move");
    expect(editor).toHaveFocus();
    expect(editor.value).toBe("");
    expect(container.querySelector('[data-state="running"]')).toBeNull();
    fireEvent.click(scene);
    act(() => {
      vi.advanceTimersByTime(MOVE_MS);
    });
    expect(intro).toHaveAttribute("data-phase", "land");
    expect(composer.querySelector(".ui-atw-ring")).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    expect(intro).toHaveAttribute("data-phase", "ready");
    expect(composer.querySelector(".ui-atw-ring")).toBeNull();
    act(() => editor.blur());
    fireEvent.click(scene);
    expect(editor).not.toHaveFocus();
  },
);

it("工作流演示在编辑器恢复草稿并收回演示位置时直接显示结果", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  const { container, composer, rerender } = renderWithComposer();
  expect(composer.querySelector(".ui-atw-prompt")).toBeInTheDocument();
  rerender(<WorkflowIntro active composer={null} />);
  expect(container.querySelector("[data-workflow-intro]")).toHaveAttribute(
    "data-phase",
    "ready",
  );
  expect(composer.querySelector(".ui-atw-prompt")).toBeNull();
});

it("工作流演示点击箭头后落地，输入草稿不会打断光环淡出", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 600),
  );
  const { composer, editor, rerender } = renderWithComposer();
  const arrow = composer.querySelector(".ui-atw-arrow");
  if (!arrow) throw new Error("缺少示例箭头");
  fireEvent.click(arrow);
  expect(editor).toHaveFocus();
  act(() => {
    vi.advanceTimersByTime(MOVE_MS);
  });
  const ring = composer.querySelector(".ui-atw-ring");
  expect(ring).toBeInTheDocument();
  // 编辑器可先更新草稿状态，再通知外层原生输入事件。
  rerender(<WorkflowIntro active composer={null} />);
  fireEvent.input(editor, { target: { value: "整理每周进展" } });
  expect(ring).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(GLOW_MS);
  });
  expect(ring).not.toBeInTheDocument();
  expect(editor).toHaveFocus();
  expect(editor.value).toBe("整理每周进展");
});

it("工作流演示提前输入时立即让位，草稿和焦点不受后续计时影响", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 1000, 600),
  );
  const { container, composer, editor } = renderWithComposer();
  expect(composer.querySelector(".ui-atw-prompt")).toBeInTheDocument();
  act(() => editor.focus());
  fireEvent.input(editor, { target: { value: "我的流程" } });
  expect(composer.querySelector(".ui-atw-prompt")).toBeNull();
  act(() => {
    vi.advanceTimersByTime(30000);
  });
  expect(container.querySelector("[data-workflow-intro]")).toHaveAttribute(
    "data-phase",
    "ready",
  );
  expect(editor).toHaveFocus();
  expect(editor.value).toBe("我的流程");
});
