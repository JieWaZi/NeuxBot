import { fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { dropWorkBoardAvatars } from "./work-board-avatar-physics";

afterEach(() => vi.restoreAllMocks());

function livePosition(avatar: HTMLElement) {
  const coordinates = avatar.style.transform.matchAll(
    /calc\(([-\d.e+]+)px - 50%\)/g,
  );
  const [x, y] = [...coordinates].map((coordinate) => Number(coordinate[1]));
  return { x: x ?? 210, y: y ?? 159.2 };
}

function animationClock() {
  const frames = new Map<number, FrameRequestCallback>();
  let nextFrame = 0;
  let time = 0;
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
    frames.set(++nextFrame, callback);
    return nextFrame;
  });
  vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
    frames.delete(id);
  });
  function advance(count: number, interval = 1000 / 60) {
    for (let frame = 0; frame < count && frames.size; frame++) {
      time += interval;
      const callbacks = [...frames.values()];
      frames.clear();
      callbacks.forEach((callback) => callback(time));
    }
  }

  return { advance, frames };
}

function avatarStage() {
  const stage = document.createElement("div");
  Object.defineProperties(stage, {
    clientWidth: { value: 420 },
    clientHeight: { value: 200 },
  });
  const avatar = document.createElement("div");
  avatar.dataset.pileAvatar = "";
  avatar.style.setProperty("--pile-rest-x", "50%");
  avatar.style.setProperty("--pile-rest-angle", "0deg");
  Object.defineProperty(avatar, "offsetWidth", { value: 80 });
  stage.append(avatar);
  vi.spyOn(stage, "getBoundingClientRect").mockImplementation(
    () => new DOMRect(0, 0, 420, 200),
  );
  vi.spyOn(avatar, "getBoundingClientRect").mockImplementation(() => {
    const { x, y } = livePosition(avatar);
    return new DOMRect(x - 40, y - 40, 80, 80);
  });
  return { stage, avatar };
}

it("每个头像一帧只更新一次变换，高刷新率下到下一物理步前不重复写入", () => {
  const { advance } = animationClock();
  const { stage, avatar } = avatarStage();
  for (let index = 1; index < 12; index++) {
    const piece = avatar.cloneNode() as HTMLElement;
    Object.defineProperty(piece, "offsetWidth", { value: 80 });
    stage.append(piece);
  }
  const writes = vi.spyOn(CSSStyleDeclaration.prototype, "setProperty");
  const dispose = dropWorkBoardAvatars(stage);
  try {
    expect(writes).toHaveBeenCalledTimes(12);
    writes.mockClear();
    advance(1);
    expect(writes).toHaveBeenCalledTimes(1);
    expect(writes).toHaveBeenCalledWith("transform", expect.any(String));
    writes.mockClear();
    advance(1, 1000 / 120);
    expect(writes).not.toHaveBeenCalled();
  } finally {
    dispose?.();
  }
});

it("拨动后自然停在新的位置，不再拉回旧落点", () => {
  const { advance, frames } = animationClock();
  const { stage, avatar } = avatarStage();

  const dispose = dropWorkBoardAvatars(stage);
  try {
    expect(stage).toHaveAttribute("data-pile-moving");
    advance(240);
    expect(frames.size).toBe(0);
    expect(stage).not.toHaveAttribute("data-pile-moving");
    const restX = livePosition(avatar).x;
    fireEvent.pointerMove(stage, {
      pointerType: "mouse",
      clientX: 50,
      clientY: 100,
    });
    expect(frames.size).toBe(0);
    fireEvent.pointerMove(stage, {
      pointerType: "mouse",
      clientX: 190,
      clientY: 159,
    });
    fireEvent.pointerMove(stage, {
      pointerType: "mouse",
      clientX: 206,
      clientY: 159,
    });
    expect(stage).toHaveAttribute("data-pile-moving");
    advance(8);
    expect(livePosition(avatar).x).toBeGreaterThan(restX + 4.2);
    advance(180);
    expect(frames.size).toBe(0);
    expect(stage).not.toHaveAttribute("data-pile-moving");
    expect(livePosition(avatar).x).toBeGreaterThan(restX + 4.2);
    const settled = avatar.style.cssText;
    advance(120);
    expect(avatar.style.cssText).toBe(settled);
  } finally {
    dispose?.();
  }
  expect(frames.size).toBe(0);
});

it("落下途中暂停保留当前位置，恢复后继续落稳", () => {
  const { advance, frames } = animationClock();
  const { stage, avatar } = avatarStage();
  const pause = dropWorkBoardAvatars(stage);
  advance(12);
  const paused = avatar.style.cssText;
  pause?.();
  expect(avatar.style.cssText).toBe(paused);
  expect(avatar).toHaveAttribute("data-falling");
  expect(stage).not.toHaveAttribute("data-pile-moving");
  expect(frames.size).toBe(0);

  const resume = dropWorkBoardAvatars(stage, false);
  try {
    const position = avatar.getBoundingClientRect();
    advance(1);
    const resumed = avatar.getBoundingClientRect();
    expect(Math.abs(resumed.y - position.y)).toBeLessThan(1);
    advance(360);
    expect(avatar.getBoundingClientRect().y).toBeGreaterThan(position.y + 20);
    expect(frames.size).toBe(0);
  } finally {
    const lastFrame = avatar.style.cssText;
    resume?.();
    expect(avatar.style.cssText).toBe(lastFrame);
  }
  expect(frames.size).toBe(0);
});

it("首个动画帧之前已定位到舞台上方", () => {
  animationClock();
  const { stage, avatar } = avatarStage();
  const dispose = dropWorkBoardAvatars(stage);
  try {
    expect(avatar).toHaveAttribute("data-falling");
    expect(avatar.getBoundingClientRect().bottom).toBeLessThanOrEqual(0);
  } finally {
    dispose?.();
  }
});
