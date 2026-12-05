import { highlightCodeBody } from "./highlight";
import type {
  CodeHighlightRequest,
  CodeHighlightResponse,
} from "./highlight-worker-client";

globalThis.onmessage = async ({ data }: MessageEvent<CodeHighlightRequest>) => {
  const { id, code, lang } = data;
  let html: string | undefined;
  try {
    html = await highlightCodeBody(code, lang);
  } catch {
    // Worker 或语法失败时，代码块继续提供可复制的原文。
  }
  const response: CodeHighlightResponse = { id, html };
  globalThis.postMessage(response);
};
