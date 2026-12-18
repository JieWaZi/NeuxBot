import { ChevronDown } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";

const previewLines = 3;

export function ThinkingPreview({
  text,
  streaming,
  className,
}: {
  text: string;
  streaming: boolean;
  className?: string;
}) {
  const { t } = useTranslation("chat");
  const bodyId = useId();
  const bodyRef = useRef<HTMLParagraphElement>(null);
  const [overflowing, setOverflowing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const displayText = text.replace(/^[\r\n]+/, "");
  const hasText = Boolean(displayText.trim());
  const open = expanded && overflowing;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => {
      const lineHeight = Number.parseFloat(getComputedStyle(body).lineHeight);
      setOverflowing(body.scrollHeight > previewLines * lineHeight + 0.5);
    };
    measure();
    // 观察正文而非截断区，使增量内容、字体和容器换行都能更新展开入口。
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(body);
    return () => observer?.disconnect();
  }, [hasText]);

  if (!hasText) return null;
  return (
    <div
      className={cn(
        "text-content-secondary type-body min-w-0 [overflow-anchor:none]",
        className,
      )}
    >
      <div
        id={bodyId}
        data-thinking-preview={open ? "expanded" : streaming ? "tail" : "head"}
        role={open ? "region" : undefined}
        aria-label={open ? t("reasoningActivity") : undefined}
        tabIndex={open ? 0 : undefined}
        className={cn(
          "min-w-0",
          open
            ? "group/thinking-content max-h-[min(12lh,40dvh)] overflow-y-auto overscroll-contain outline-none"
            : "flex max-h-[3lh] flex-col overflow-clip",
          !open && streaming && "justify-end",
        )}
      >
        {/* 底对齐直接显示末三行，无需滚动当前容器或影响会话的滚动位置。 */}
        <p
          ref={bodyRef}
          dir="auto"
          className={cn(
            "shrink-0 wrap-anywhere whitespace-pre-wrap",
            open &&
              "group-focus-visible/thinking-content:border-ring border-s-2 border-transparent ps-2",
          )}
        >
          {displayText}
        </p>
      </div>
      {overflowing && (
        <Button
          type="button"
          variant="text"
          size="sm"
          aria-controls={bodyId}
          aria-expanded={open}
          onClick={() => setExpanded((value) => !value)}
        >
          {t(open ? "collapseReasoning" : "expandReasoning")}
          <ChevronDown
            aria-hidden="true"
            className={open ? "rotate-180" : undefined}
          />
        </Button>
      )}
    </div>
  );
}
