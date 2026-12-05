import { materialTextures, navigationMaterialTextures } from "./materials";

export type TextureTintRequest = { source: string; color: string };

type TintJob = {
  request: TextureTintRequest;
  signal: AbortSignal;
  finish: (url?: string) => void;
};

function createTintQueue() {
  const waiting = new Set<TintJob>();
  let worker: Worker | undefined;
  let idleRelease: ReturnType<typeof setTimeout> | undefined;
  let unavailable = false;
  let current:
    { job: TintJob; timeout: ReturnType<typeof setTimeout> } | undefined;

  function finishCurrent(url?: string) {
    if (!current) return;
    const { job, timeout } = current;
    current = undefined;
    clearTimeout(timeout);
    job.finish(url);
    runNext();
  }

  function stopWorker(disabled: boolean) {
    clearTimeout(idleRelease);
    unavailable = disabled;
    worker?.terminate();
    worker = undefined;
    finishCurrent();
  }

  function getWorker() {
    if (worker || unavailable) return worker;
    try {
      const instance = new Worker(
        new URL("./texture-tint-worker.ts", import.meta.url),
        {
          type: "module",
          name: "companion-texture-tint",
        },
      );
      instance.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (worker === instance)
          finishCurrent(typeof data === "string" ? data : undefined);
      };
      instance.onerror = instance.onmessageerror = () => {
        if (worker === instance) stopWorker(true);
      };
      worker = instance;
    } catch {
      unavailable = true;
    }
    return worker;
  }

  function runNext() {
    if (current) return;
    const job = waiting.values().next().value;
    clearTimeout(idleRelease);
    if (!job) {
      // 短时间换色可复用灰度图集；空闲后释放画布和像素缓冲区。
      if (worker) idleRelease = setTimeout(() => stopWorker(false), 30_000);
      return;
    }
    const instance = getWorker();
    if (!instance) {
      for (const waitingJob of waiting) waitingJob.finish();
      waiting.clear();
      return;
    }
    waiting.delete(job);
    current = { job, timeout: setTimeout(() => stopWorker(true), 20_000) };
    try {
      instance.postMessage(job.request);
    } catch {
      stopWorker(true);
    }
  }

  return (request: TextureTintRequest, signal: AbortSignal) => {
    if (unavailable) return;
    return new Promise<string | undefined>((resolve) => {
      const abort = () => {
        waiting.delete(job);
        job.finish();
        if (current?.job.signal.aborted && waiting.size === 0)
          stopWorker(false);
      };
      const job: TintJob = {
        request,
        signal,
        finish: (url) => {
          signal.removeEventListener("abort", abort);
          resolve(url);
        },
      };
      signal.addEventListener("abort", abort, { once: true });
      waiting.add(job);
      runNext();
    });
  };
}

// 同材质的高清和导航图集共享 Worker，始终只创建两路。
const plushQueue = createTintQueue();
const particlesQueue = createTintQueue();
const tintQueues = new Map([
  [materialTextures.plush, plushQueue],
  [navigationMaterialTextures.plush, plushQueue],
  [materialTextures.particles, particlesQueue],
  [navigationMaterialTextures.particles, particlesQueue],
]);

/** 每种材质逐个着色，等待中的颜色可在头像离开场景时撤回。 */
export function requestTextureTint(
  request: TextureTintRequest,
  signal: AbortSignal,
): Promise<string | undefined> | undefined {
  if (
    signal.aborted ||
    typeof Worker === "undefined" ||
    typeof OffscreenCanvas === "undefined" ||
    typeof createImageBitmap === "undefined"
  )
    return;
  return tintQueues.get(request.source)?.(request, signal);
}
