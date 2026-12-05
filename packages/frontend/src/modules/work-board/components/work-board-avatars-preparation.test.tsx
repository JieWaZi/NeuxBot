import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AvatarMaterial } from "@/shared/companion/appearance";
import type { TextureTintRequest } from "@/shared/companion/texture-tint-client";
import { WorkBoardAvatars } from "./work-board-avatars";

const { materialTexture } = vi.hoisted(() => ({
  materialTexture: vi.fn<
    (material: AvatarMaterial, color: string) => Promise<string>
  >(async () => "data:image/png;base64,balloon"),
}));
vi.mock("@neuxbot/bloub/material-texture", () => ({ materialTexture }));

class TintWorkerStub {
  static instances: TintWorkerStub[] = [];
  requests: TextureTintRequest[] = [];
  onmessage?: (event: MessageEvent<string>) => void;
  terminate = vi.fn();

  constructor() {
    TintWorkerStub.instances.push(this);
  }

  postMessage(request: TextureTintRequest) {
    this.requests.push(request);
  }

  reply(url: string) {
    this.onmessage?.(new MessageEvent("message", { data: url }));
  }
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("离开看板撤回未开始的换色，回来后共享图集并完整显示十二个头像", async () => {
  vi.stubGlobal("Worker", TintWorkerStub);
  vi.stubGlobal("OffscreenCanvas", vi.fn());
  vi.stubGlobal("createImageBitmap", vi.fn());
  vi.stubGlobal(
    "Image",
    class {
      decode() {
        return Promise.resolve();
      }
    },
  );
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(420);
  const view = render(<WorkBoardAvatars active />);
  const departing = [...TintWorkerStub.instances];
  expect(departing).toHaveLength(2);
  for (const worker of departing) expect(worker.requests).toHaveLength(1);

  await act(async () => view.rerender(<WorkBoardAvatars active={false} />));
  for (const worker of departing) {
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(worker.requests).toHaveLength(1);
  }
  expect(view.container.querySelectorAll("[data-pile-avatar]")).toHaveLength(0);
  expect(
    materialTexture.mock.calls.every(([material]) => material === "balloon"),
  ).toBe(true);

  view.rerender(<WorkBoardAvatars active />);
  const [plush, particles] = TintWorkerStub.instances.slice(2);
  if (!plush || !particles) throw new Error("缺少恢复后的换色 Worker");
  expect(TintWorkerStub.instances).toHaveLength(4);
  expect(plush.requests).toHaveLength(1);
  expect(particles.requests).toHaveLength(1);
  const textureUrl = "data:image/png;base64,texture";
  for (const [worker, total] of [
    [plush, 6],
    [particles, 2],
  ] as const) {
    for (let index = 0; index < total; index++) {
      expect(worker.requests).toHaveLength(index + 1);
      await act(async () => worker.reply(textureUrl));
    }
    expect(new Set(worker.requests.map(({ source }) => source)).size).toBe(1);
  }
  expect(
    new Set(
      [...plush.requests, ...particles.requests].map(
        ({ source, color }) => `${source}|${color}`,
      ),
    ).size,
  ).toBe(8);
  expect(
    view.container.querySelectorAll('[data-texture-state="ready"]'),
  ).toHaveLength(12);
  expect(
    view.container.querySelectorAll(`[data-texture][href="${textureUrl}"]`),
  ).toHaveLength(9);
});
