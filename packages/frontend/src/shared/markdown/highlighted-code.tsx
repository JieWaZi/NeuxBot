// Adapted from DeepSeek Harness ce7073d51254c26cd63b22a60835b8f948deb447.
// Copyright (c) 2026 DeepSeek. MIT License; see THIRD_PARTY_NOTICES.md.
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type * as Highlight from "./highlight";
import { requestCodeHighlight } from "./highlight-worker-client";

const SHIKI_PRE_PROPS = {
  className: "shiki css-variables",
  tabIndex: 0,
} as const;
const SHIKI_PRE_STYLE = {
  backgroundColor: "var(--muted)",
  color: "var(--foreground)",
};
const STREAMING_LINE_GROUP_SIZE = 32;
type HighlightEngine = typeof Highlight;
const unsubscribe = () => {};
const emptySubscription = () => unsubscribe;
const emptyRevision = () => 0;

let engineLoad: Promise<HighlightEngine | undefined> | undefined;

function loadStreamingEngine() {
  return (engineLoad ??= import("./highlight").catch(() => undefined));
}

function renderLine(
  line: readonly Highlight.HighlightSpan[],
  index: number,
): ReactNode {
  return (
    <Fragment key={index}>
      {index > 0 && "\n"}
      <span className="line">
        {line.map((span, spanIndex) => (
          <span key={spanIndex} style={span.style}>
            {span.text}
          </span>
        ))}
      </span>
    </Fragment>
  );
}

/** 每个代码块独占可丢弃的渲染缓存，保持完成行分组的 React 身份。 */
class StreamingCodeRenderer {
  private session: Highlight.StreamingHighlightSession | null = null;
  private settled = false;
  private lineCache: {
    code: string;
    lang: string | undefined;
    generation: number;
    frame: Highlight.StreamingHighlightFrame;
    groups: ReactNode[];
    pending: ReactNode[];
    nextLine: number;
    body: ReactNode;
  } | null = null;
  render(
    code: string,
    lang: string | undefined,
    streaming: boolean,
    engine: HighlightEngine | undefined,
  ): ReactNode | undefined {
    if (streaming !== true) {
      const previous = this.lineCache;
      if (
        previous !== null &&
        previous.code === code &&
        previous.lang === lang
      ) {
        this.settled = true;
        return previous.body;
      }
      this.session = null;
      this.lineCache = null;
      this.settled = true;
      return undefined;
    }
    if (!engine) {
      return this.lineCache?.code === code && this.lineCache.lang === lang
        ? this.lineCache.body
        : undefined;
    }
    if (this.settled) {
      this.session = null;
      this.lineCache = null;
      this.settled = false;
    }
    this.session ??= new engine.StreamingHighlightSession();
    const frame = this.session.updateFrame(code, lang);
    if (frame === undefined) {
      this.lineCache = null;
      return undefined;
    }
    const previous = this.lineCache;
    if (
      previous?.frame === frame &&
      previous.code === code &&
      previous.lang === lang
    ) {
      return previous.body;
    }
    const sameGeneration = previous?.generation === frame.generation;
    const groups = sameGeneration ? [...previous.groups] : [];
    let pending = sameGeneration ? [...previous.pending] : [];
    let nextLine = sameGeneration ? previous.nextLine : 0;
    for (const line of frame.appended) {
      pending.push(renderLine(line, nextLine));
      nextLine += 1;
      if (pending.length !== STREAMING_LINE_GROUP_SIZE) continue;
      const start = nextLine - pending.length;
      groups.push(<Fragment key={start}>{pending}</Fragment>);
      pending = [];
    }
    const tail = frame.tail.map((line, index) =>
      renderLine(line, nextLine + index),
    );
    const tailGroup = (
      <Fragment key={nextLine - pending.length}>
        {[...pending, ...tail]}
      </Fragment>
    );
    const body = (
      <pre {...SHIKI_PRE_PROPS}>
        <code>
          {groups}
          {tailGroup}
        </code>
      </pre>
    );
    this.lineCache = {
      code,
      lang,
      generation: frame.generation,
      frame,
      groups,
      pending,
      nextLine,
      body,
    };
    return body;
  }
}

export default function HighlightedCode({
  active,
  code,
  lang,
  streaming,
}: {
  active: boolean;
  code: string;
  lang: string | undefined;
  streaming: boolean;
}) {
  const pre = useRef<HTMLPreElement>(null);
  const [engine, setEngine] = useState<HighlightEngine>();
  const [highlight, setHighlight] = useState<{
    code: string;
    lang: string | undefined;
    html: string;
  }>();
  const streamingActive = active && streaming;
  useEffect(() => {
    if (!streamingActive || engine) return;
    let disposed = false;
    void loadStreamingEngine().then((loaded) => {
      if (!disposed && loaded) setEngine(loaded);
    });
    return () => {
      disposed = true;
    };
  }, [engine, streamingActive]);
  const streamingEngine = streamingActive ? engine : undefined;
  const grammarRevision = useSyncExternalStore(
    streamingEngine?.subscribeGrammarLoaded ?? emptySubscription,
    streamingEngine?.grammarLoadCount ?? emptyRevision,
    emptyRevision,
  );
  const renderer = useMemo(() => new StreamingCodeRenderer(), []);
  const streamedBody = useMemo(() => {
    // 语法加载后刷新输出，完成行仍由流式会话保留。
    void grammarRevision;
    return renderer.render(code, lang, streaming, streamingEngine);
  }, [renderer, code, lang, streaming, streamingEngine, grammarRevision]);

  const html =
    !streaming && highlight?.code === code && highlight.lang === lang
      ? highlight.html
      : undefined;
  useEffect(() => {
    const element = pre.current;
    if (
      !active ||
      streaming ||
      streamedBody !== undefined ||
      html !== undefined ||
      !element
    )
      return;
    const document = element.ownerDocument;
    let disposed = false;
    let apply: (() => void) | undefined;
    void requestCodeHighlight(code, lang).then((body) => {
      if (disposed || body === undefined) return;
      apply = () => {
        const selection = document.getSelection();
        if (selection && !selection.isCollapsed) {
          for (let index = 0; index < selection.rangeCount; index++) {
            if (selection.getRangeAt(index).intersectsNode(element)) return;
          }
        }
        if (apply) document.removeEventListener("selectionchange", apply);
        setHighlight({ code, lang, html: body });
      };
      // 延后替换仍在选取的原文，焦点留在同一个 pre 上。
      document.addEventListener("selectionchange", apply);
      apply();
    });
    return () => {
      disposed = true;
      if (apply) document.removeEventListener("selectionchange", apply);
    };
  }, [active, code, html, lang, streamedBody, streaming]);
  if (streamedBody !== undefined) return streamedBody;
  if (html === undefined)
    return (
      <pre ref={pre} tabIndex={0}>
        <code>{code}</code>
      </pre>
    );
  return (
    <pre
      ref={pre}
      {...SHIKI_PRE_PROPS}
      style={SHIKI_PRE_STYLE}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
