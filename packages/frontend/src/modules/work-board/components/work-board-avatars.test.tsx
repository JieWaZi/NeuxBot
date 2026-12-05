import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CompanionAvatar } from "@/shared/companion/companion-avatar";
import {
  prepareWorkBoardAvatarPhysics,
  WorkBoardAvatars,
} from "./work-board-avatars";

vi.mock("@/shared/companion/companion-avatar", () => ({
  CompanionAvatar: vi.fn(
    ({ avatar, expression }: { avatar: string; expression?: string }) => (
      <span data-avatar-source={avatar} data-expression={expression} />
    ),
  ),
}));

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function observeSizes() {
  const observations = new Map<
    HTMLElement,
    (width: number, height: number) => void
  >();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly targets = new Set<HTMLElement>();

      constructor(
        private readonly callback: (
          entries: Pick<ResizeObserverEntry, "contentRect">[],
        ) => void,
      ) {}

      observe(target: HTMLElement) {
        this.targets.add(target);
        observations.set(target, (width, height) =>
          this.callback([
            { contentRect: new DOMRectReadOnly(0, 0, width, height) },
          ]),
        );
      }

      disconnect() {
        for (const target of this.targets) observations.delete(target);
      }
    },
  );
  return {
    observations,
    resize(target: HTMLElement, width: number, height = 176) {
      const update = observations.get(target);
      if (!update) throw new Error("缺少尺寸观察器");
      act(() => update(width, height));
    },
  };
}

it("只切换表情参数，不重建头像或改写物理位置，场景隐藏后释放计时器", () => {
  vi.useFakeTimers();
  vi.stubGlobal("ResizeObserver", undefined);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(420);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(Math, "random").mockReturnValue(0.5);
  const subscribePreference = vi.fn();
  const unsubscribePreference = vi.fn();
  vi.stubGlobal("matchMedia", () => ({
    matches: false,
    addEventListener: subscribePreference,
    removeEventListener: unsubscribePreference,
  }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        private readonly callback: (
          entries: { isIntersecting: boolean }[],
        ) => void,
      ) {}
      observe(element: Element) {
        this.callback([
          { isIntersecting: element.hasAttribute("data-pile-avatar") },
        ]);
      }
      disconnect() {}
    },
  );
  const view = render(<WorkBoardAvatars active />);
  expect(subscribePreference).toHaveBeenCalledTimes(1);
  const pieces = [
    ...view.container.querySelectorAll<HTMLElement>("[data-pile-avatar]"),
  ];
  const sources = pieces.map((piece) =>
    piece
      .querySelector("[data-avatar-source]")
      ?.getAttribute("data-avatar-source"),
  );
  const expressions = pieces.map((piece) =>
    piece.querySelector("[data-expression]")?.getAttribute("data-expression"),
  );
  const first = pieces[0];
  if (!first) throw new Error("缺少装饰头像");
  const livePosition = "translate(calc(150px - 50%), calc(120px - 50%))";
  first.style.transform = livePosition;
  first.dataset.falling = "";
  act(() => vi.advanceTimersByTime(4500));
  expect([...view.container.querySelectorAll("[data-pile-avatar]")]).toEqual(
    pieces,
  );
  expect(first.style.transform).toBe(livePosition);
  expect(first).toHaveAttribute("data-falling");
  for (let index = 0; index < pieces.length; index++) {
    const avatar = pieces[index]?.querySelector("[data-avatar-source]");
    expect(avatar).toHaveAttribute("data-avatar-source", sources[index]);
    expect(avatar).not.toHaveAttribute("data-expression", expressions[index]);
  }
  view.rerender(<WorkBoardAvatars active={false} />);
  expect(view.container.querySelectorAll("[data-pile-avatar]")).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  expect(unsubscribePreference).toHaveBeenCalledExactlyOnceWith(
    "change",
    subscribePreference.mock.calls[0]?.[1],
  );
});

it("窄栏不挂载头像，宽度恢复时显示并在收窄后释放", () => {
  const { observations, resize } = observeSizes();
  const clientWidth = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(420);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const { container } = render(<WorkBoardAvatars active />);
  const slot = container.querySelector<HTMLElement>(
    "[data-work-board-avatars]",
  );
  if (!slot) throw new Error("缺少看板头像容器");
  const avatars = () => slot.querySelectorAll("[data-pile-avatar]");
  expect(avatars()).toHaveLength(0);
  resize(slot, 0);
  expect(avatars()).toHaveLength(0);

  resize(slot, 160);
  expect(avatars()).toHaveLength(12);
  expect(CompanionAvatar).toHaveBeenCalledWith(
    expect.objectContaining({ animated: true, interactive: false }),
    undefined,
  );
  expect(container.querySelector("button")).toBeNull();

  resize(slot, 0);
  expect(avatars()).toHaveLength(0);
  expect([...observations.keys()]).toEqual([slot]);
  expect(clientWidth).not.toHaveBeenCalled();
});

it.each(["视区先回调", "尺寸先回调"])(
  "%s时舞台有可用尺寸即可启动，实际尺寸变化和离屏会取消动画",
  async (order) => {
    await prepareWorkBoardAvatarPhysics();
    const { resize } = observeSizes();
    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(420);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(176);
    const cancel = vi.spyOn(window, "cancelAnimationFrame");
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(48);
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.stubGlobal("matchMedia", () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }));
    const observations = new Map<
      Element,
      (visible: boolean, width: number) => void
    >();
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private readonly callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          observations.set(target, (isIntersecting, width) =>
            this.callback(
              [
                {
                  isIntersecting,
                  boundingClientRect: new DOMRectReadOnly(0, 0, width, 176),
                } as IntersectionObserverEntry,
              ],
              this as unknown as IntersectionObserver,
            ),
          );
        }
        disconnect() {}
      },
    );
    const { container } = render(<WorkBoardAvatars active />);
    const slot = container.querySelector<HTMLElement>(
      "[data-work-board-avatars]",
    );
    if (!slot) throw new Error("缺少看板头像容器");
    resize(slot, 420);
    const avatar = container.querySelector<HTMLElement>("[data-pile-avatar]");
    const stage = avatar?.parentElement;
    if (!stage) throw new Error("缺少头像舞台");
    const reportIntersection = observations.get(stage);
    if (!reportIntersection) throw new Error("缺少舞台视区观察器");
    if (order === "视区先回调") act(() => reportIntersection(true, 0));
    else resize(stage, 420);
    expect(avatar).not.toHaveAttribute("data-falling");
    expect(clientWidth).not.toHaveBeenCalled();
    expect(clientHeight).not.toHaveBeenCalled();

    act(() => reportIntersection(true, 420));
    expect(avatar).toHaveAttribute("data-falling");
    expect(avatar.style.transform).toContain("151.2px");
    expect(clientWidth).toHaveBeenCalledTimes(1);
    expect(clientHeight).toHaveBeenCalledTimes(1);
    resize(stage, 420);
    resize(stage, 420.4, 176.4);
    expect(clientWidth).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();

    clientWidth.mockReturnValue(480);
    resize(stage, 480);
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(clientWidth).toHaveBeenCalledTimes(2);
    act(() => reportIntersection(false, 420));
    expect(cancel).toHaveBeenCalledTimes(2);
    act(() => reportIntersection(true, 480));
    expect(clientWidth).toHaveBeenCalledTimes(3);
    expect(avatar).toHaveAttribute("data-falling");
  },
);

it("无尺寸观察器时保留十二个头像及三种材质，并响应窗口缩放", () => {
  vi.stubGlobal("ResizeObserver", undefined);
  const width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(420);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener() {},
    removeEventListener() {},
  }));
  const { container } = render(<WorkBoardAvatars active />);
  const sources = [...container.querySelectorAll("[data-avatar-source]")].map(
    (node) => node.getAttribute("data-avatar-source")?.split(":")[1],
  );
  expect(sources).toHaveLength(12);
  expect(new Set(sources)).toEqual(new Set(["plush", "particles", "balloon"]));
  width.mockReturnValue(0);
  act(() => window.dispatchEvent(new Event("resize")));
  expect(container.querySelectorAll("[data-pile-avatar]")).toHaveLength(0);
});
