import { act, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect, useRef } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import "@/shared/i18n";
import * as classes from "@/shared/lib/cn";
import type { BotChatMessage } from "../runtime/chat-projection";
import { ChatTurnNavigator } from "./chat-turn-navigator";

it("keeps turn markers stable while the latest reply and its hovered preview stream", () => {
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal("ResizeObserver", undefined);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    frames.push(callback),
  );
  const markerClasses = vi.spyOn(classes, "cn");
  onTestFinished(() => {
    markerClasses.mockRestore();
    vi.unstubAllGlobals();
  });
  const userMessages: BotChatMessage[] = Array.from(
    { length: 100 },
    (_, i) => ({
      id: `user-${i}`,
      role: "user",
      content: `消息 ${i}`,
    }),
  );
  function Conversation({ text }: { text: string }) {
    const viewport = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const element = viewport.current;
      if (!element) return;
      Object.defineProperties(element, {
        clientHeight: { value: 100, configurable: true },
        scrollHeight: { value: 5000, configurable: true },
      });
    }, []);
    return (
      <>
        <div ref={viewport} />
        <ChatTurnNavigator
          viewportRef={viewport}
          messages={[
            ...userMessages,
            { id: "assistant", role: "assistant", content: text },
          ]}
        />
      </>
    );
  }
  const view = render(<Conversation text="等待最新结果" />);
  act(() => frames.splice(0).forEach((run) => run(0)));
  const navigator = screen.getByRole("slider");
  expect(navigator).toHaveAttribute("aria-valuemax", "100");
  vi.spyOn(navigator, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 32, 1200),
  );
  fireEvent.mouseMove(navigator, { clientY: 1195 });
  expect(screen.getByRole("tooltip")).toHaveTextContent("等待最新结果");
  markerClasses.mockClear();
  for (let batch = 1; batch <= 4; batch += 1)
    view.rerender(<Conversation text={`流式结果 ${batch}`} />);
  expect(screen.getByRole("tooltip")).toHaveTextContent("流式结果 4");
  expect(markerClasses).not.toHaveBeenCalled();
});

it("uses observer sizes for switch and scroll without reading viewport dimensions in the next frame", () => {
  const frames: FrameRequestCallback[] = [];
  let observeSize: ResizeObserverCallback | undefined;
  const height = vi.fn(() => 100);
  const scrollHeight = vi.fn(() => 500);
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) =>
    frames.push(callback),
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: ResizeObserverCallback) {
        observeSize = callback;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  const messages: BotChatMessage[] = [
    { id: "first", role: "user" },
    { id: "second", role: "user" },
  ];
  let scrollTop = 0;
  function Conversation({ active }: { active: boolean }) {
    const viewport = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
      const element = viewport.current;
      if (!element) return;
      Object.defineProperties(element, {
        clientHeight: { get: height, configurable: true },
        scrollHeight: { get: scrollHeight, configurable: true },
      });
      const second = element.querySelector('[data-message-id="second"]');
      if (second)
        second.getBoundingClientRect = () =>
          new DOMRect(0, 200 - scrollTop, 400, 100);
    }, []);
    return (
      <>
        <div ref={viewport} data-testid="viewport">
          <div data-chat-message-column>
            <article data-message-id="first" />
            <article data-message-id="second" />
          </div>
        </div>
        <ChatTurnNavigator
          viewportRef={viewport}
          messages={messages}
          active={active}
        />
      </>
    );
  }
  const view = render(<Conversation active={false} />);
  view.rerender(<Conversation active />);
  const viewport = screen.getByTestId("viewport");
  const column = viewport.firstElementChild;
  if (!column) throw new Error("Missing history column");
  const dimensions = (target: Element, size: number): ResizeObserverEntry => {
    const box = [{ blockSize: size, inlineSize: 400 }];
    return {
      target,
      contentRect: new DOMRect(0, 0, 400, size),
      borderBoxSize: box,
      contentBoxSize: box,
      devicePixelContentBoxSize: box,
    };
  };
  act(() => {
    observeSize?.(
      [dimensions(viewport, 100), dimensions(column, 500)],
      {} as ResizeObserver,
    );
    frames.splice(0).forEach((run) => run(0));
  });
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "1");
  for (const top of [40, 100, 180, 200]) {
    scrollTop = top;
    fireEvent.scroll(viewport);
    act(() => frames.splice(0).forEach((run) => run(0)));
  }
  expect(screen.getByRole("slider")).toHaveAttribute("aria-valuenow", "2");
  expect({
    height: height.mock.calls.length,
    scrollHeight: scrollHeight.mock.calls.length,
  }).toEqual({ height: 0, scrollHeight: 0 });
});
