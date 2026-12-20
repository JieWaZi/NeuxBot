import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { ModelWheel } from "./model-wheel";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function showWheel({ reduced = false, still = false } = {}) {
  vi.useFakeTimers();
  const media = Object.assign(new EventTarget(), { matches: reduced });
  vi.stubGlobal("matchMedia", () => media);
  let visible: (show: boolean) => void;
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        visible = (isIntersecting) => notify([{ isIntersecting }]);
      }
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    window.setTimeout(() => callback(performance.now()), 16),
  );
  vi.stubGlobal("cancelAnimationFrame", (id: number) =>
    window.clearTimeout(id),
  );
  const models = ["Agent", "Alpha", "Beta", "Gamma"].map((name) => ({
    name,
    icon: <i />,
  }));
  const { container, unmount } = render(
    <ModelWheel models={models} hold={1800} still={still} />,
  );
  const wheel = container.querySelector<HTMLElement>(".ui-mw");
  if (!wheel) throw new Error("Missing model wheel");
  return {
    wheel,
    active: () => wheel.querySelector("[data-active]")?.textContent,
    visible: (show: boolean) => visible(show),
    media,
    unmount,
  };
}

it("滚轮进入可视区后转动，悬停、离屏或打开减少动态效果时暂停", () => {
  const { active, wheel, visible, media, unmount } = showWheel();
  vi.advanceTimersByTime(4000);
  expect(active()).toBe("Agent");
  visible(true);
  vi.advanceTimersByTime(3200);
  expect(active()).toBe("Gamma");
  fireEvent.pointerEnter(wheel);
  vi.advanceTimersByTime(3400);
  expect(active()).toBe("Gamma");
  fireEvent.pointerLeave(wheel);
  vi.advanceTimersByTime(3200);
  expect(active()).toBe("Beta");
  visible(false);
  vi.advanceTimersByTime(3200);
  expect(active()).toBe("Beta");
  visible(true);
  media.matches = true;
  media.dispatchEvent(new Event("change"));
  vi.advanceTimersByTime(3200);
  expect(active()).toBe("Beta");
  media.matches = false;
  media.dispatchEvent(new Event("change"));
  vi.advanceTimersByTime(2100);
  expect(active()).toBe("Alpha");
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it("减少动态效果时允许手动拖动，按界面缩放换算行高并就近停靠", () => {
  const { active, wheel, visible } = showWheel({ reduced: true });
  Object.defineProperty(wheel, "currentCSSZoom", { value: 1.5 });
  visible(true);
  vi.advanceTimersByTime(4000);
  expect(active()).toBe("Agent");
  fireEvent.pointerDown(wheel, { button: 0, buttons: 1, clientY: 120 });
  expect(wheel).toHaveAttribute("data-dragging");
  fireEvent.pointerMove(wheel, { buttons: 1, clientY: 50 });
  fireEvent.pointerUp(wheel);
  expect(wheel).not.toHaveAttribute("data-dragging");
  expect(active()).toBe("Alpha");
  vi.advanceTimersByTime(3500);
  expect(active()).toBe("Alpha");
});

it("静态配置不响应拖动或自动滚动", () => {
  const { active, wheel } = showWheel({ still: true });
  fireEvent.pointerDown(wheel, { button: 0, buttons: 1, clientY: 120 });
  expect(wheel).not.toHaveAttribute("data-dragging");
  vi.advanceTimersByTime(3500);
  expect(active()).toBe("Agent");
});
