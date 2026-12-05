import {
  Component,
  useCallback,
  useLayoutEffect,
  useRef,
  type ReactNode,
} from "react";
import {
  prefersReducedMotion,
  subscribeReducedMotion,
} from "@/shared/hooks/use-reduced-motion-preference";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";

const rowSelector =
  "[data-sidebar-work-motion-row]:not([hidden], [hidden] *, [inert], [inert] *)";
const listSelector = "[data-sidebar-work-motion-list]";

type RowPosition = {
  top: number;
  shift: number;
  visible: boolean;
};

type RowGeometry = RowPosition & {
  flowTop: number;
  flowBottom: number;
  hasHeight: boolean;
  clippedTail: Element | null;
};

function firstMatchingIndex(
  end: number,
  matches: (index: number) => boolean,
  start = 0,
) {
  while (start < end) {
    const middle = Math.floor((start + end) / 2);
    if (matches(middle)) end = middle;
    else start = middle + 1;
  }
  return start;
}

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
  const rows = viewport.querySelectorAll<HTMLElement>(rowSelector);
  const measuredRows = new Map<HTMLElement, RowGeometry>();
  const measuredLists = new Map<Element, DOMRect>();
  const measure = (row: HTMLElement) => {
    const measured = measuredRows.get(row);
    if (measured) return measured;
    const rect = row.getBoundingClientRect();
    const shift = running.has(row)
      ? Number.parseFloat(
          getComputedStyle(row).translate.split(" ")[1] ?? "",
        ) || 0
      : 0;
    const list = row.closest(listSelector);
    let clip = list && measuredLists.get(list);
    if (list && !clip) {
      clip = list.getBoundingClientRect();
      measuredLists.set(list, clip);
    }
    // 展开过程中的行可能超出折叠区。按容器占用的布局位置截断后仍保持文档顺序。
    const clampToFlow = (y: number) =>
      clip ? Math.max(clip.top, Math.min(clip.bottom, y)) : y;
    const flowTop = clampToFlow(rect.top - shift * zoom);
    const geometry = {
      top: (rect.top - bounds.top) / zoom - shift,
      shift,
      flowTop,
      flowBottom: clampToFlow(rect.bottom - shift * zoom),
      hasHeight: rect.height > 0,
      visible: rect.bottom > bounds.top && rect.top < bounds.bottom,
      clippedTail: clip && flowTop === clip.bottom ? list : null,
    };
    measuredRows.set(row, geometry);
    return geometry;
  };

  // 多取相邻一屏，使从边缘进入视区的后续行也能接续重排。
  const firstY = bounds.top - bounds.height;
  const lastY = bounds.bottom + bounds.height;
  const first = firstMatchingIndex(
    rows.length,
    (index) => measure(rows.item(index)).flowBottom > firstY,
  );
  for (let index = first; index < rows.length; index++) {
    const row = rows.item(index);
    const geometry = measure(row);
    if (geometry.flowTop >= lastY) break;
    if (geometry.clippedTail) {
      const list = geometry.clippedTail;
      index =
        firstMatchingIndex(
          rows.length,
          (next) => !list.contains(rows.item(next)),
          index + 1,
        ) - 1;
      continue;
    }
    if (geometry.hasHeight) positions.set(row, geometry);
  }
  // 大位移尚未完成时，从已绘制的位置接续，即使其布局落点已在视区之外。
  for (const row of running.keys()) {
    if (
      !positions.has(row) &&
      viewport.contains(row) &&
      row.matches(rowSelector)
    ) {
      const geometry = measure(row);
      if (geometry.hasHeight && geometry.visible) positions.set(row, geometry);
    }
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
    const cancel = () => {
      pending.current = undefined;
      for (const animation of running.values()) animation.cancel();
      running.clear();
    };
    const onVisibilityChange = () => {
      if (document.hidden || prefersReducedMotion()) cancel();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    const unsubscribe = subscribeReducedMotion(onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      unsubscribe();
      cancel();
    };
  }, [enabled]);

  const capture = useCallback(() => {
    const element = viewport.current;
    if (!enabled || !element || document.hidden || prefersReducedMotion())
      return undefined;
    // 同一次提交可能更新多个主体，它们共用一次布局快照。
    if (pending.current) return pending.current;
    const { duration, ease } = readLayoutMotionTokens("--duration-standard");
    if (!duration) return undefined;
    const running = animations.current;
    const before = measureRows(element, running);
    const play = () => {
      if (pending.current !== play) return;
      pending.current = undefined;
      const after = measureRows(element, running);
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
        if (!to || !(from.visible || to.visible) || !row.animate) continue;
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
