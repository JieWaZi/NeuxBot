// Adapted from DeepSeek Harness ce7073d51254c26cd63b22a60835b8f948deb447.
// Copyright (c) 2026 DeepSeek. MIT License; see THIRD_PARTY_NOTICES.md.
import { useRef, useState, useEffect } from "react";
import { Copy, Check } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { useViewportHighlighting } from "./useViewportHighlighting";
import HighlightedCode from "./highlighted-code";

type CodeBlockProps = {
  code: string;
  lang?: string;
  streaming?: boolean;
  copyLabel: string;
  copiedLabel: string;
};

export function CodeBlock({
  code,
  lang,
  streaming = false,
  copyLabel,
  copiedLabel,
}: CodeBlockProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const highlighting = useViewportHighlighting(rootRef, lang);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <section
      ref={rootRef}
      className="bg-muted my-3 min-w-0 overflow-hidden rounded-lg"
      data-streamdown="code-block"
    >
      <header className="text-muted-foreground type-caption flex items-center justify-between gap-3 px-4 py-1">
        <span>{lang ?? "text"}</span>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          aria-label={copied ? copiedLabel : copyLabel}
          title={copied ? copiedLabel : copyLabel}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(`${code}\n`);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}
        >
          {copied ? <Check /> : <Copy />}
        </Button>
      </header>
      <div
        className="type-chat-code max-w-full overflow-x-auto px-4 pb-4 font-mono [&_code]:font-mono [&_pre]:m-0 [&_pre]:bg-transparent"
        data-code-block-content
        data-streamdown="code-block-body"
      >
        <HighlightedCode
          active={highlighting}
          code={code}
          lang={lang}
          streaming={streaming}
        />
      </div>
    </section>
  );
}
