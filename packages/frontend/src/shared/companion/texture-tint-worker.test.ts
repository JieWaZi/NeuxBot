import { tintRamp } from "@neuxbot/bloub/tint";
import { afterEach, expect, it, vi } from "vitest";
import { materialTextures } from "./materials";
import { requestTextureTint } from "./texture-tint-client";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("同图集复用工作线程，其他图集出错不阻塞；空闲释放后可重新着色", async () => {
  vi.useFakeTimers();
  const workers: TintWorker[] = [];
  class TintWorker {
    onmessage?: (event: MessageEvent<string>) => void;
    onerror?: (event: ErrorEvent) => void;
    postMessage = vi.fn();
    terminate = vi.fn();
    constructor() {
      workers.push(this);
    }
    complete() {
      this.onmessage?.(new MessageEvent("message", { data: "texture" }));
    }
    fail() {
      this.onerror?.(new ErrorEvent("error"));
    }
  }
  vi.stubGlobal("Worker", TintWorker);
  vi.stubGlobal("OffscreenCanvas", vi.fn());
  vi.stubGlobal("createImageBitmap", vi.fn());
  const signal = new AbortController().signal;
  const tint = (color: string) =>
    requestTextureTint({ source: materialTextures.plush, color }, signal);
  const first = tint("#cccccc");
  const particles = requestTextureTint(
    { source: materialTextures.particles, color: "#cccccc" },
    signal,
  );
  const [worker, failed] = workers;
  if (!worker || !failed) throw new Error("两张图集未分别启动工作线程");
  expect(worker.postMessage).toHaveBeenCalledOnce();
  expect(failed.postMessage).toHaveBeenCalledOnce();
  failed.fail();
  await expect(particles).resolves.toBeUndefined();
  expect(failed.terminate).toHaveBeenCalledOnce();
  expect(worker.terminate).not.toHaveBeenCalled();
  worker.complete();
  await expect(first).resolves.toBe("texture");
  vi.advanceTimersByTime(25_000);
  const second = tint("#abcdef");
  vi.advanceTimersByTime(6_000);
  expect(worker.terminate).not.toHaveBeenCalled();
  expect(workers).toHaveLength(2);
  worker.complete();
  await expect(second).resolves.toBe("texture");
  vi.advanceTimersByTime(30_000);
  expect(worker.terminate).toHaveBeenCalledOnce();
  const third = tint("#ffffff");
  expect(workers).toHaveLength(3);
  const restarted = workers[2];
  if (!restarted) throw new Error("未重建空闲后释放的工作线程");
  restarted.complete();
  await expect(third).resolves.toBe("texture");
  vi.advanceTimersByTime(30_000);
});

it("同一图集只读取一次灰度，换色保持 Bloub 色阶、原尺寸和透明度", async () => {
  const source = "https://example.com/particles.svg";
  const grayscale = new Uint8ClampedArray([
    128, 128, 128, 90, 211, 211, 211, 255,
  ]);
  const close = vi.fn();
  const getImageData = vi.fn(() => ({ width: 2, height: 1, data: grayscale }));
  const context = {
    drawImage: vi.fn(),
    getImageData,
    createImageData: (width: number, height: number) => ({
      width,
      height,
      data: new Uint8ClampedArray(width * height * 4),
    }),
    putImageData: vi.fn(),
  };
  const encode = vi.fn(
    async () => new Blob(["texture"], { type: "image/png" }),
  );
  const fetch = vi.fn(async () => ({
    ok: true,
    blob: async () => new Blob(["atlas"], { type: "image/svg+xml" }),
  }));
  const postMessage = vi.fn();
  vi.stubGlobal("fetch", fetch);
  vi.stubGlobal("createImageBitmap", async () => ({
    width: 2,
    height: 1,
    close,
  }));
  vi.stubGlobal("postMessage", postMessage);
  vi.stubGlobal("onmessage", undefined);
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      getContext() {
        return context;
      }

      convertToBlob = encode;
    },
  );
  await import("./texture-tint-worker");
  const handle = globalThis.onmessage;
  if (!handle) throw new Error("缺少换色 Worker 消息处理函数");
  const colors = ["#ff8000", "#0066ff"];
  for (const color of colors)
    await handle.call(
      window,
      new MessageEvent("message", { data: { source, color } }),
    );

  expect(fetch).toHaveBeenCalledExactlyOnceWith(source);
  expect(close).toHaveBeenCalledOnce();
  expect(context.drawImage).toHaveBeenCalledOnce();
  expect(getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 2, 1);
  expect(encode.mock.calls).toEqual(colors.map(() => [{ type: "image/png" }]));
  expect(context.putImageData.mock.calls).toEqual(
    colors.map((color) => {
      const ramp = tintRamp(color);
      return [
        {
          width: 2,
          height: 1,
          data: new Uint8ClampedArray([
            ...ramp.slice(128 * 3, 128 * 3 + 3),
            90,
            ...ramp.slice(211 * 3, 211 * 3 + 3),
            255,
          ]),
        },
        0,
        0,
      ];
    }),
  );
  expect(postMessage.mock.calls).toEqual(
    colors.map(() => [expect.stringMatching(/^data:image\/png;base64,/)]),
  );
});
