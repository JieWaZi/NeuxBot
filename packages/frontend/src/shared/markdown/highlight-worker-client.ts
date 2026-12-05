import { grammarForHint } from "./highlight-languages";

export type CodeHighlightRequest = { id: number; code: string; lang: string };
export type CodeHighlightResponse = { id: number; html?: string };

const CACHE_LIMIT = 1024 * 1024;
const JOB_TIMEOUT_MS = 20_000;

const cache = new Map<string, string>();
let cachedLength = 0;
const inFlight = new Map<string, Promise<string | undefined>>();
const pending = new Map<number, (html?: string) => void>();
let worker: Worker | undefined;
let workerUnavailable = false;
let nextId = 0;

function cacheResult(key: string, html: string) {
  const length = key.length + html.length;
  if (length > CACHE_LIMIT) return;
  cache.set(key, html);
  cachedLength += length;
  for (const [oldKey, oldHtml] of cache) {
    if (cachedLength <= CACHE_LIMIT) break;
    cache.delete(oldKey);
    cachedLength -= oldKey.length + oldHtml.length;
  }
}

function stopWorker(instance: Worker, unavailable: boolean) {
  if (worker !== instance) return;
  worker = undefined;
  workerUnavailable = unavailable;
  instance.terminate();
  for (const complete of pending.values()) complete();
}

/** 可见的完成围栏共享一个本地 Worker，首次显示直接读取原文。 */
function getWorker(): Worker | undefined {
  if (worker || workerUnavailable) return worker;
  try {
    const instance = new Worker(
      new URL("./highlight-worker.ts", import.meta.url),
      {
        type: "module",
        name: "bot-markdown-highlighter",
      },
    );
    instance.onmessage = (event: MessageEvent<unknown>) => {
      const result = event.data;
      if (
        worker !== instance ||
        typeof result !== "object" ||
        result === null ||
        !("id" in result) ||
        typeof result.id !== "number"
      ) {
        stopWorker(instance, true);
        return;
      }
      const html =
        "html" in result && typeof result.html === "string"
          ? result.html
          : undefined;
      pending.get(result.id)?.(html);
    };
    instance.onerror = instance.onmessageerror = () =>
      stopWorker(instance, true);
    worker = instance;
  } catch {
    workerUnavailable = true;
  }
  return worker;
}

function highlightInWorker(
  code: string,
  lang: string,
): Promise<string | undefined> {
  const instance = getWorker();
  if (!instance) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const id = ++nextId;
    const timeout = setTimeout(
      () => stopWorker(instance, false),
      JOB_TIMEOUT_MS,
    );
    pending.set(id, (html) => {
      clearTimeout(timeout);
      pending.delete(id);
      resolve(html);
    });
    const request: CodeHighlightRequest = { id, code, lang };
    try {
      instance.postMessage(request);
    } catch {
      stopWorker(instance, true);
    }
  });
}

export function requestCodeHighlight(
  code: string,
  hint: string | undefined,
): Promise<string | undefined> {
  const lang = grammarForHint(hint);
  if (!lang || !code) return Promise.resolve(undefined);
  const key = `${lang}\0${code}`;
  const cached = cache.get(key);
  if (cached !== undefined) {
    cache.delete(key);
    cache.set(key, cached);
    return Promise.resolve(cached);
  }
  const existing = inFlight.get(key);
  if (existing) return existing;

  const result =
    typeof Worker === "undefined"
      ? import("./highlight").then(({ highlightCodeBody }) =>
          highlightCodeBody(code, lang),
        )
      : highlightInWorker(code, lang);
  const promise = result
    .catch(() => undefined)
    .then((html) => {
      inFlight.delete(key);
      if (html !== undefined) cacheResult(key, html);
      return html;
    });
  inFlight.set(key, promise);
  return promise;
}
