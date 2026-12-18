import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSidebarWidthMotion } from "./use-sidebar-width-motion";

const width = 301;

function Sidebar({ initiallyExpanded = false, workbench = false }) {
  const [expanded, setExpanded] = useState(initiallyExpanded);
  const { frame, layoutWidth, prepareToggle } = useSidebarWidthMotion({
    expanded,
    canAnimate: true,
    width,
    route: "chat",
  });
  return (
    <div
      ref={frame}
      data-testid="frame"
      style={{ gridTemplateColumns: `${layoutWidth}px 1fr` }}
    >
      <div className="app-workspace-surface" />
      <div className="app-context-sidebar">
        <div className="app-sidebar-topbar">
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() => {
              prepareToggle();
              setExpanded(!expanded);
            }}
          >
            切换左栏
          </button>
        </div>
        <aside className="app-sidebar-body" inert={!expanded} />
      </div>
      <section data-app-scene-workspace>
        <header className="app-content-header" />
        <main data-app-scene-body>
          正文
          {workbench ? <div data-chat-right-panel-host /> : null}
        </main>
      </section>
    </div>
  );
}

let reduced: EventTarget & { matches: boolean };
let seam: number;
let originalAnimate: PropertyDescriptor | undefined;
const animations: Array<{
  element: HTMLElement;
  frames: Keyframe[];
  cancel: () => void;
  onfinish: (() => void) | null;
}> = [];

beforeEach(() => {
  animations.length = 0;
  seam = 0;
  reduced = Object.assign(new EventTarget(), { matches: false });
  vi.stubGlobal("matchMedia", () => reduced);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      if (this.classList.contains("app-sidebar-body"))
        return new DOMRect(seam - width, 38, width, 600);
      if (this.classList.contains("app-sidebar-topbar"))
        return new DOMRect(0, 0, 180, 38);
      if (this.classList.contains("app-content-header"))
        return new DOMRect(180, 0, 900, 38);
      return new DOMRect(0, 0, 1080, 640);
    },
  );
  document.documentElement.style.setProperty("--duration-layout", "220ms");
  originalAnimate = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "animate",
  );
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: function (this: HTMLElement, frames: Keyframe[]) {
      const animation = {
        element: this,
        frames,
        cancel: vi.fn(),
        onfinish: null,
      };
      animations.push(animation);
      return animation;
    },
  });
});

afterEach(() => {
  if (originalAnimate)
    Object.defineProperty(HTMLElement.prototype, "animate", originalAnimate);
  else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  document.documentElement.style.removeProperty("--duration-layout");
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("展开期间正文左边界连续移动，完成后将列宽交还网格", () => {
  render(<Sidebar />);
  const frame = screen.getByTestId("frame");
  const body = screen.getByRole("main");
  const toggle = screen.getByRole("button", { name: "切换左栏" });
  expect(frame.style.gridTemplateColumns).toBe("0px 1fr");
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(frame.style.gridTemplateColumns).toBe("0px 1fr");
  const scene = animations.find(({ element }) => element === body);
  expect(scene?.frames).toEqual([
    { marginInlineStart: "0px" },
    { marginInlineStart: "301px" },
  ]);
  act(() => scene?.onfinish?.());
  expect(frame.style.gridTemplateColumns).toBe("301px 1fr");
  expect(screen.getByRole("main")).toBe(body);
  expect(scene?.cancel).toHaveBeenCalledOnce();
});

it("收起立即使用宽布局，反向展开从正在显示的侧栏边界接续", () => {
  render(<Sidebar initiallyExpanded />);
  const frame = screen.getByTestId("frame");
  const toggle = screen.getByRole("button", { name: "切换左栏" });
  fireEvent.click(toggle);
  expect(frame.style.gridTemplateColumns).toBe("0px 1fr");
  const previous = animations[0];
  expect(previous?.frames).toEqual([
    { marginInlineStart: "301px" },
    { marginInlineStart: "0px" },
  ]);
  const lateFinish = previous?.onfinish;
  seam = 112;
  fireEvent.click(toggle);
  expect(previous?.cancel).toHaveBeenCalledOnce();
  const current = animations
    .filter(({ element }) => element.matches("[data-app-scene-body]"))
    .at(-1);
  expect(current?.frames).toEqual([
    { marginInlineStart: "112px" },
    { marginInlineStart: "301px" },
  ]);
  act(() => lateFinish?.());
  expect(frame.style.gridTemplateColumns).toBe("0px 1fr");
  act(() => current?.onfinish?.());
  expect(frame.style.gridTemplateColumns).toBe("301px 1fr");
});

it("工作台开启时右边缘保持原位，切到减少动态立即完成布局", () => {
  render(<Sidebar workbench />);
  fireEvent.click(screen.getByRole("button", { name: "切换左栏" }));
  const motion = animations.find(({ element }) =>
    element.matches("[data-app-scene-body]"),
  );
  expect(motion?.frames).toEqual([
    { marginInlineStart: "0px" },
    { marginInlineStart: "301px" },
  ]);
  act(() => {
    reduced.matches = true;
    reduced.dispatchEvent(new Event("change"));
  });
  expect(motion?.cancel).toHaveBeenCalledOnce();
  expect(screen.getByTestId("frame").style.gridTemplateColumns).toBe(
    "301px 1fr",
  );
});
