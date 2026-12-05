import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { CodeBlock } from "./CodeBlock";
import type {
  CodeHighlightRequest,
  CodeHighlightResponse,
} from "./highlight-worker-client";
import { MarkdownVisibility } from "./visibility";

class HighlightWorkerStub {
  static instances: HighlightWorkerStub[] = [];
  requests: CodeHighlightRequest[] = [];
  onmessage?: (event: MessageEvent<CodeHighlightResponse>) => void;
  onerror?: () => void;
  terminate = vi.fn();

  constructor() {
    HighlightWorkerStub.instances.push(this);
  }

  postMessage(request: CodeHighlightRequest) {
    this.requests.push(request);
  }

  reply(request: CodeHighlightRequest, html: string) {
    this.onmessage?.(
      new MessageEvent("message", { data: { id: request.id, html } }),
    );
  }
}

afterEach(() => vi.unstubAllGlobals());

it("deduplicates visible settled fences and preserves their text selection, focus and hidden DOM", async () => {
  const code = "const immediate = true";
  const replacement = "const next = false";
  const labels = { copyLabel: "Copy", copiedLabel: "Copied" };
  vi.stubGlobal("Worker", HighlightWorkerStub);
  vi.stubGlobal("IntersectionObserver", undefined);
  const fences = (visible: boolean, firstCode = code) => (
    <MarkdownVisibility value={visible}>
      <CodeBlock code={firstCode} lang="ts" {...labels} />
      <CodeBlock code={code} lang="javascript" {...labels} />
    </MarkdownVisibility>
  );
  const view = render(fences(false));
  const [first, second] = [...view.container.querySelectorAll("pre")];
  if (!first || !second) throw new Error("Expected both plain fences");
  expect(first.textContent).toBe(code);
  expect(HighlightWorkerStub.instances).toHaveLength(0);

  view.rerender(fences(true));
  const [worker] = HighlightWorkerStub.instances;
  const request = worker?.requests[0];
  if (!request || !worker)
    throw new Error("Expected a visible highlight request");
  expect(HighlightWorkerStub.instances).toHaveLength(1);
  expect(worker.requests).toEqual([
    { id: request.id, code, lang: "typescript" },
  ]);
  expect(first).not.toHaveClass("shiki");

  first.focus();
  const selection = window.getSelection();
  const range = document.createRange();
  range.selectNodeContents(first);
  selection?.removeAllRanges();
  selection?.addRange(range);
  expect(selection?.toString()).toBe(code);
  await act(async () =>
    worker.reply(request, `<code><span>${code}</span></code>`),
  );
  expect(first).not.toHaveClass("shiki");
  expect(selection?.toString()).toBe(code);
  expect(second).toHaveClass("shiki");
  selection?.removeAllRanges();
  fireEvent(document, new Event("selectionchange"));
  await waitFor(() => expect(first).toHaveClass("shiki"));
  expect(first).toHaveFocus();

  view.rerender(fences(false));
  expect(first).toHaveClass("shiki");
  expect(first.isConnected).toBe(true);
  view.rerender(fences(true, replacement));
  expect(first.textContent).toBe(replacement);
  expect(first).not.toHaveClass("shiki");
  expect(worker.requests).toHaveLength(2);

  await act(async () => worker.onerror?.());
  expect(first.textContent).toBe(replacement);
  expect(first).not.toHaveClass("shiki");
  expect(worker.terminate).toHaveBeenCalledOnce();
  expect(second).toHaveClass("shiki");
});
