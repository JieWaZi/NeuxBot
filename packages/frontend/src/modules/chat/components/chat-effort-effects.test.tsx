import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ComposerSurface } from "@/shared/ui/composer";
import { ChatEffortEffects } from "./chat-effort-effects";
import { isMaximumReasoning } from "@/shared/lib/runtime-reasoning";

const frames = new Map<number, FrameRequestCallback>();
const disconnectResize = vi.fn(),
  disconnectIntersection = vi.fn();
let sequence = 0,
  time = 0;
let intersect: IntersectionObserverCallback;
let reducedMotion: EventTarget & { matches: boolean };
const context = {
  clearRect: vi.fn(),
  setTransform: vi.fn(),
  beginPath: vi.fn(),
  arc: vi.fn(),
  fill: vi.fn(),
  fillStyle: "",
  shadowColor: "",
  shadowBlur: 0,
  globalAlpha: 1,
};
beforeEach(() => {
  vi.clearAllMocks();
  reducedMotion = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => reducedMotion);
  frames.clear();
  time = performance.now() + 20;
  vi.stubGlobal(
    "requestAnimationFrame",
    vi.fn((callback: FrameRequestCallback) => {
      const id = ++sequence;
      frames.set(id, callback);
      return id;
    }),
  );
  vi.stubGlobal(
    "cancelAnimationFrame",
    vi.fn((id: number) => frames.delete(id)),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect = disconnectResize;
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        intersect = callback;
      }
      observe() {}
      disconnect = disconnectIntersection;
    },
  );
  // 仅模拟 Canvas 绘制边界，仍运行真实动画调度、输入监听与清理。
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(
    HTMLCanvasElement.prototype,
    "getBoundingClientRect",
  ).mockReturnValue(new DOMRect(0, 0, 320, 100));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function advanceFrame() {
  const entry = frames.entries().next().value;
  if (!entry) throw new Error("没有待绘制的动画帧");
  frames.delete(entry[0]);
  time += 16;
  entry[1](time);
}
function notifyVisibility(visible: boolean) {
  intersect(
    [{ isIntersecting: visible } as IntersectionObserverEntry],
    {} as IntersectionObserver,
  );
}
function content(active: boolean) {
  return (
    <ComposerSurface visualEffect={<ChatEffortEffects active={active} />}>
      <input
        aria-label="消息"
        data-chat-composer-input
        defaultValue="保留草稿"
      />
      <input aria-label="其他控件" />
    </ComposerSurface>
  );
}
it("只用真实档位中的最高档触发，单档位不触发且有效默认值保持一致", () => {
  const options = [{ id: "medium" }, { id: "xhigh" }];
  expect(isMaximumReasoning(options, "xhigh")).toBe(true);
  expect(isMaximumReasoning(options, "", "xhigh")).toBe(true);
  expect(isMaximumReasoning(options, "medium")).toBe(false);
  expect(isMaximumReasoning(options, "", "unknown")).toBe(false);
  expect(isMaximumReasoning([{ id: "high" }], "high")).toBe(false);
  expect(isMaximumReasoning([], "max")).toBe(false);
});
it("最高档增强当前编辑器输入的粒子，退出最高档保持草稿与输入框实例并清理动画", () => {
  const view = render(content(true));
  const input = screen.getByRole("textbox", { name: "消息" });
  notifyVisibility(true);
  expect(frames.size).toBe(1);
  advanceFrame();
  expect(context.fill).toHaveBeenCalled();
  const initialBlur = context.shadowBlur;
  fireEvent.input(screen.getByRole("textbox", { name: "其他控件" }));
  advanceFrame();
  expect(context.shadowBlur).toBe(initialBlur);
  fireEvent.input(input);
  advanceFrame();
  expect(context.shadowBlur).toBeGreaterThan(initialBlur);
  view.rerender(content(false));
  expect(screen.getByRole("textbox", { name: "消息" })).toBe(input);
  expect(input).toHaveValue("保留草稿");
  expect(view.container.querySelector("canvas")).not.toBeInTheDocument();
  expect(frames.size).toBe(0);
  expect(disconnectResize).toHaveBeenCalledTimes(1);
  expect(disconnectIntersection).toHaveBeenCalledTimes(1);
});
it("离开可见区域停止绘制，返回后恢复；卸载后没有残留帧", () => {
  const view = render(content(true));
  notifyVisibility(false);
  expect(frames.size).toBe(0);
  notifyVisibility(true);
  expect(frames.size).toBe(1);
  view.unmount();
  expect(frames.size).toBe(0);
});
it("实际进入视区后才申请 Canvas，隐藏时释放像素缓存与帧", () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  const { container } = render(content(true));
  const canvas = container.querySelector("canvas");
  expect(HTMLCanvasElement.prototype.getContext).not.toHaveBeenCalled();
  expect(frames.size).toBe(0);
  notifyVisibility(true);
  expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledTimes(1);
  expect(canvas?.width).toBeGreaterThan(0);
  expect(frames.size).toBe(1);
  window.dispatchEvent(new Event("resize"));
  expect(context.setTransform).toHaveBeenCalledTimes(1);

  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(frames.size).toBe(0);
  expect(canvas?.width).toBe(0);
  expect(canvas?.height).toBe(0);
  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(frames.size).toBe(1);
  expect(canvas?.width).toBeGreaterThan(0);
});
it("系统切换为减少动态时立即取消已打开输入框的动画", () => {
  const { container } = render(content(true));
  notifyVisibility(true);
  expect(frames.size).toBe(1);

  act(() => {
    reducedMotion.matches = true;
    reducedMotion.dispatchEvent(new Event("change"));
  });
  expect(frames.size).toBe(0);
  expect(container.querySelector("canvas")).not.toBeInTheDocument();
  expect(container.querySelector(".composer-effort-effect")).toHaveAttribute(
    "data-active",
  );
});
it("减少动态时保留最高档的静态辉光，不创建 Canvas 或动画帧", () => {
  reducedMotion.matches = true;
  const view = render(content(true));
  expect(
    view.container.querySelector(".composer-effort-effect"),
  ).toHaveAttribute("data-active");
  expect(view.container.querySelector("canvas")).not.toBeInTheDocument();
  expect(requestAnimationFrame).not.toHaveBeenCalled();
});
