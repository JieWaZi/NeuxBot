import { fireEvent, render, screen } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { useWakerShowcaseMotion } from "./use-waker-showcase-motion";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function Card() {
  const card = useRef<HTMLElement>(null);
  const motion = useWakerShowcaseMotion(card, false);
  return (
    <article ref={card}>
      <div className="bot-holo-card__tilter" />
      <button
        type="button"
        onClick={() => motion.current?.({ rotateX: 8, rotateY: 2 })}
      >
        移动
      </button>
    </article>
  );
}

it("浮卡只在视区内排帧，隐藏后取消并只响应返回后的新动作", () => {
  const request = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(1);
  const cancel = vi.spyOn(window, "cancelAnimationFrame");
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let report: IntersectionObserverCallback | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        report = callback;
      }
      observe() {}
      disconnect = disconnect;
    },
  );
  const { unmount } = render(<Card />);
  const view = (isIntersecting: boolean) =>
    report?.(
      [{ isIntersecting } as IntersectionObserverEntry],
      {} as IntersectionObserver,
    );
  expect(request).not.toHaveBeenCalled();
  view(true);
  expect(request).toHaveBeenCalledTimes(1);

  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(cancel).toHaveBeenCalledExactlyOnceWith(1);
  fireEvent.click(screen.getByRole("button", { name: "移动" }));
  expect(request).toHaveBeenCalledTimes(1);

  hidden.mockReturnValue(false);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "移动" }));
  expect(request).toHaveBeenCalledTimes(2);
  view(false);
  expect(cancel).toHaveBeenCalledTimes(2);
  unmount();
  expect(disconnect).toHaveBeenCalledTimes(1);
});
