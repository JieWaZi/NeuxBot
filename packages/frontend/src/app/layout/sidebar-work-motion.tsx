import {
  Component,
  useCallback,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";

type RowPosition = {
  top: number;
  shift: number;
  visible: boolean;
};

function measureRows(
  viewport: HTMLDivElement,
  running: ReadonlyMap<HTMLElement, Animation>,
) {
  const bounds = viewport.getBoundingClientRect();
  const positions = new Map<HTMLElement, RowPosition>();
  if (!bounds.height) return positions;
  const zoom =
    viewport.currentCSSZoom ||
    Number.parseFloat(getComputedStyle(document.documentElement).zoom) ||
    1;

  for (const row of viewport.querySelectorAll<HTMLElement>(
    "[data-sidebar-work-motion-row]",
  )) {
    if (row.closest("[hidden], [inert]")) continue;
    const rect = row.getBoundingClientRect();
    if (!rect.height) continue;
    const shift = running.has(row)
      ? Number.parseFloat(
          getComputedStyle(row).translate.split(" ")[1] ?? "",
        ) || 0
      : 0;
    positions.set(row, {
      top: (rect.top - bounds.top) / zoom - shift,
      shift,
      visible: rect.bottom > bounds.top && rect.top < bounds.bottom,
    });
  }
  return positions;
}

/** Bot 侧栏共用滚动视口的布局快照，工单变化也会带动下方的其他主体行。 */
export function useSidebarWorkMotion(enabled: boolean) {
  const viewport = useRef<HTMLDivElement>(null);
  const animations = useRef(new Map<HTMLElement, Animation>());
  const pending = useRef<(() => void) | undefined>(undefined);

  useLayoutEffect(() => {
    if (!enabled) return;
    const running = animations.current;
    const preference = window.matchMedia?.(reducedMotionQuery);
    const cancel = () => {
      pending.current = undefined;
      for (const animation of running.values()) animation.cancel();
      running.clear();
    };
    const onVisibilityChange = () => {
      if (document.hidden || preference?.matches) cancel();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    preference?.addEventListener?.("change", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      preference?.removeEventListener?.("change", onVisibilityChange);
      cancel();
    };
  }, [enabled]);

  const capture = useCallback(() => {
    const element = viewport.current;
    if (
      !enabled ||
      !element ||
      document.hidden ||
      window.matchMedia?.(reducedMotionQuery).matches
    )
      return undefined;
    // 同一次提交可能更新多个主体，它们共用一次布局快照。
    if (pending.current) return pending.current;
    const running = animations.current;
    const before = measureRows(element, running);
    const play = () => {
      if (pending.current !== play) return;
      pending.current = undefined;
      const after = measureRows(element, running);
      const { duration, ease } = readLayoutMotionTokens("--duration-standard");
      const timing: KeyframeAnimationOptions = {
        duration: duration * 1000,
        easing: ease ? `cubic-bezier(${ease.join(", ")})` : undefined,
        fill: "backwards",
      };
      for (const [row, from] of before) {
        const to = after.get(row);
        if (to && Math.abs(from.top - to.top) < 0.5) continue;
        running.get(row)?.cancel();
        running.delete(row);
        if (!to || !(from.visible || to.visible) || !duration || !row.animate)
          continue;
        const distance = from.top + from.shift - to.top;
        if (Math.abs(distance) < 0.5) continue;
        const slide = row.animate(
          [{ translate: `0px ${distance}px` }, { translate: "0px 0px" }],
          timing,
        );
        running.set(row, slide);
        slide.onfinish = () => {
          if (running.get(row) === slide) running.delete(row);
        };
      }
    };
    pending.current = play;
    return play;
  }, [enabled]);

  return { viewport, capture };
}

/** React 提交前采样，纳入上一帧仍在进行的 CSS 展开和行位移。 */
export class SidebarWorkLayout extends Component<
  {
    children: ReactNode;
    capture?: () => (() => void) | undefined;
    visible: boolean;
    ticketIds: readonly string[];
  },
  object,
  (() => void) | null
> {
  getSnapshotBeforeUpdate(previous: Readonly<typeof this.props>) {
    const { capture, ticketIds, visible } = this.props;
    if (!visible || !previous.visible || !capture || !previous.ticketIds.length)
      return null;
    const oldIds = new Set(previous.ticketIds);
    const remaining = ticketIds.filter((id) => oldIds.has(id));
    // 新行增长时由 CSS 为后续行腾出空间。移除或换序才需要位置补间。
    const changed =
      previous.ticketIds.length !== remaining.length ||
      previous.ticketIds.some((id, index) => id !== remaining[index]);
    return changed ? (capture() ?? null) : null;
  }

  componentDidUpdate(
    _previous: Readonly<typeof this.props>,
    _state: object,
    play: (() => void) | null,
  ) {
    play?.();
  }

  render() {
    return <div className="min-w-0">{this.props.children}</div>;
  }
}
