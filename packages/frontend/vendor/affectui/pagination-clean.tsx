// components/ui/pagination-clean.tsx
"use client";

import {
  type ReactNode,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type CSSProperties,
} from "react";
import { useControlRef } from "./control-ref";

/** affectUI Pagination Clean · 语言和每页数量选择由宿主提供。 */
export type PaginationProps = Omit<
  ComponentPropsWithRef<"nav">,
  "children" | "onChange"
> & {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  disabled?: boolean;
  summary: ReactNode;
  sizePicker?: ReactNode;
  icons?: { previous: ReactNode; next: ReactNode; gap: ReactNode };
  labels: { page: (page: number) => string; next: string; previous: string };
};

export function Pagination({
  page,
  pageCount: count,
  onPageChange,
  disabled,
  summary,
  sizePicker,
  icons,
  labels,
  className,
  ref,
  ...rest
}: PaginationProps) {
  const fmt = new Intl.NumberFormat(document.documentElement.lang || undefined);
  // Too narrow for the numbers: only the range and the arrows (checked before paint, again when it gets wider)
  const [nav, attach] = useControlRef(ref);
  const [tight, setTight] = useState(false);
  const tightAt = useRef(0);
  // More pages (wider numbers) or other slots: measure again
  const [seen, setSeen] = useState(count);
  if (seen !== count) {
    setSeen(count);
    setTight(false);
  }
  // 侧栏拖动只改变容器宽度，页码收起后记录临界宽度，避免反复展开。
  useLayoutEffect(() => {
    const el = nav.current;
    if (!el) return;
    const measure = () => {
      if (!tight && el.scrollWidth > el.clientWidth + 1) {
        tightAt.current = el.clientWidth;
        setTight(true);
      } else if (tight && el.clientWidth > tightAt.current + 1) {
        setTight(false);
      }
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [nav, tight, count, summary, sizePicker]);

  // After a number is pressed, the focus follows the page to its new slot
  const follow = useRef(false);
  useLayoutEffect(() => {
    if (!follow.current) return;
    follow.current = false;
    nav.current
      ?.querySelector<HTMLElement>(`[data-page="${page}"]`)
      ?.focus({ preventScroll: true });
  }, [nav, page]);

  const go = (to: number, fromNumber = false) => {
    if (disabled) return;
    const next = Math.min(count, Math.max(1, to));
    if (next === page) return;
    follow.current =
      fromNumber && !!nav.current?.contains(document.activeElement);
    onPageChange(next);
  };

  return (
    <nav
      {...rest}
      ref={attach}
      className={["ui-pgnc", className].filter(Boolean).join(" ")}
      data-disabled={disabled || undefined}
      data-size-picker={sizePicker ? "" : undefined}
      style={
        {
          ...rest.style,
          "--ui-pgnc-digits": fmt.format(count).length,
        } as CSSProperties
      }
    >
      <div className="ui-pgnc__info">
        <span className="ui-pgnc__range" aria-live="polite" aria-atomic="true">
          {summary}
        </span>
        {sizePicker}
      </div>
      <ul className="ui-pgnc__pages">
        <li>
          <button
            type="button"
            className="ui-pgnc__step"
            aria-label={labels.previous}
            disabled={disabled || page <= 1}
            aria-disabled={disabled || page <= 1 || undefined}
            onClick={() => go(page - 1)}
          >
            {icons?.previous ?? <ChevronIcon dir="left" />}
          </button>
        </li>
        {!tight &&
          slots(page, count).map((p, i) =>
            p === 0 ? (
              <li key={i} className="ui-pgnc__gap" aria-hidden="true">
                {icons?.gap ?? "…"}
              </li>
            ) : (
              <li key={i}>
                <button
                  type="button"
                  className="ui-pgnc__num"
                  data-page={p}
                  aria-label={labels.page(p)}
                  disabled={disabled}
                  aria-current={p === page ? "page" : undefined}
                  aria-disabled={disabled || undefined}
                  onClick={() => go(p, true)}
                >
                  {fmt.format(p)}
                </button>
              </li>
            ),
          )}
        <li>
          <button
            type="button"
            className="ui-pgnc__step"
            aria-label={labels.next}
            disabled={disabled || page >= count}
            aria-disabled={disabled || page >= count || undefined}
            onClick={() => go(page + 1)}
          >
            {icons?.next ?? <ChevronIcon dir="right" />}
          </button>
        </li>
      </ul>
    </nav>
  );
}

/**
 * The page numbers – always the same number of slots once there are more pages than fit (first, last, the current
 * with its siblings and a … on either side), so the row never changes width. 0 stands for …
 */
export function slots(page: number, count: number, sib = 1): number[] {
  const n = 2 * sib + 5;
  const run = (from: number, to: number) =>
    Array.from({ length: to - from + 1 }, (_, i) => from + i);
  if (count <= n) return run(1, count);
  if (page - sib <= 3) return [...run(1, n - 2), 0, count];
  if (page + sib >= count - 2) return [1, 0, ...run(count - (n - 3), count)];
  return [1, 0, ...run(page - sib, page + sib), 0, count];
}

/* Icons: Hugeicons Free (MIT, © Hugeicons, hugeicons.com) */
function ChevronIcon({ dir }: { dir: "left" | "right" }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      focusable="false"
      aria-hidden="true"
    >
      <path
        d={
          dir === "left"
            ? "M15 6s-6 4.42-6 6 6 6 6 6"
            : "M9 6s6 4.42 6 6-6 6-6 6"
        }
      />
    </svg>
  );
}
