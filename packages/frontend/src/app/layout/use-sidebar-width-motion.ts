import { useLayoutEffect, useRef, useState } from "react";
import {
  prefersReducedMotion,
  subscribeReducedMotion,
} from "@/shared/hooks/use-reduced-motion-preference";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";

const openWorkbench =
  "[data-chat-right-panel-host]:not([inert], [inert] *, [hidden] *)";

function frameParts(frame: HTMLDivElement) {
  const sidebar = frame.querySelector<HTMLElement>(
    ":scope > .app-context-sidebar > .app-sidebar-body",
  );
  const toolbar = frame.querySelector<HTMLElement>(
    ":scope > .app-context-sidebar > .app-sidebar-topbar",
  );
  const header = frame.querySelector<HTMLElement>(
    ":scope > [data-app-scene-workspace] > .app-content-header",
  );
  const body = frame.querySelector<HTMLElement>(
    ":scope > [data-app-scene-workspace] > [data-app-scene-body]",
  );
  const surface = frame.querySelector<HTMLElement>(
    ":scope > .app-workspace-surface",
  );
  return sidebar && toolbar && header && body && surface
    ? { sidebar, toolbar, header, body, surface }
    : null;
}

function slide(from: number, to: number): Keyframe[] {
  return [{ translate: `${from}px` }, { translate: `${to}px` }];
}

function clip(from: number, to: number): Keyframe[] {
  return [from, to].map((left) => ({
    clipPath: `inset(0px 0px 0px ${left}px)`,
  }));
}

function layoutZoom(frame: HTMLElement) {
  return (
    frame.currentCSSZoom ||
    Number.parseFloat(getComputedStyle(document.documentElement).zoom) ||
    1
  );
}

type Motion = {
  expanded: boolean;
  width: number;
  route: string;
  seam: number;
  toolbarWidth: number;
  headerLeft: number;
  anchored: boolean;
  timing: KeyframeAnimationOptions;
};

/** 开合期间保持正文的宽布局，动效结束只提交一次最终列宽。 */
export function useSidebarWidthMotion({
  expanded,
  canAnimate,
  width,
  route,
}: {
  expanded: boolean;
  canAnimate: boolean;
  width: number;
  route: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [motion, setMotion] = useState<Motion | null>(null);
  const active =
    motion &&
    canAnimate &&
    motion.expanded === expanded &&
    motion.width === width &&
    motion.route === route
      ? motion
      : null;
  if (motion && !active) setMotion(null);

  const prepareToggle = () => {
    const element = frame.current;
    const parts = element && frameParts(element);
    if (
      !canAnimate ||
      !element ||
      !parts?.body.animate ||
      document.hidden ||
      prefersReducedMotion()
    ) {
      setMotion(null);
      return;
    }
    const { duration, ease } = readLayoutMotionTokens();
    if (!duration) return;
    const zoom = layoutZoom(element);
    const frameLeft = element.getBoundingClientRect().left;
    const seam = active
      ? Math.max(
          0,
          Math.min(
            width,
            (parts.sidebar.getBoundingClientRect().right - frameLeft) / zoom,
          ),
        )
      : expanded
        ? width
        : 0;
    setMotion({
      expanded: !expanded,
      width,
      route,
      seam,
      toolbarWidth: parts.toolbar.getBoundingClientRect().width / zoom,
      headerLeft:
        (parts.header.getBoundingClientRect().left - frameLeft) / zoom,
      anchored:
        active?.anchored ?? Boolean(parts.body.querySelector(openWorkbench)),
      timing: {
        duration: duration * 1000,
        easing: ease ? `cubic-bezier(${ease.join(",")})` : undefined,
      },
    });
  };

  useLayoutEffect(() => {
    if (!active) return;
    const element = frame.current;
    const parts = element && frameParts(element);
    if (!element || !parts) return;
    const target = active.expanded ? active.width : 0;
    const { sidebar, toolbar, header, body, surface } = parts;
    const zoom = layoutZoom(element);
    const frameLeft = element.getBoundingClientRect().left;
    const targetToolbarWidth = toolbar.getBoundingClientRect().width / zoom;
    const targetHeaderLeft =
      (header.getBoundingClientRect().left - frameLeft) / zoom;
    const finish = () =>
      setMotion((current) => (current === active ? null : current));
    const timing: KeyframeAnimationOptions = { ...active.timing, fill: "both" };
    const animations = [
      body.animate(
        active.anchored
          ? clip(active.seam, target)
          : slide(active.seam, target),
        timing,
      ),
      sidebar.animate(
        slide(active.seam - active.width, target - active.width),
        timing,
      ),
      // 顶栏保持右侧操作对齐，这两处浅布局与正文列宽独立。
      toolbar.animate(
        [
          { inlineSize: `${active.toolbarWidth}px` },
          { inlineSize: `${targetToolbarWidth}px` },
        ],
        timing,
      ),
      header.animate(
        [
          { marginInlineStart: `${active.headerLeft}px` },
          { marginInlineStart: `${targetHeaderLeft}px` },
        ],
        timing,
      ),
    ];
    if (document.documentElement.dataset.windowTransparent === "true")
      animations.push(surface.animate(clip(active.seam, target), timing));
    const contentAnimation = animations[0];
    if (contentAnimation) contentAnimation.onfinish = finish;
    const watchVisibility = () => {
      if (document.hidden || prefersReducedMotion()) finish();
    };
    const unsubscribe = subscribeReducedMotion(watchVisibility);
    document.addEventListener("visibilitychange", watchVisibility);
    window.addEventListener("resize", finish);
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", watchVisibility);
      window.removeEventListener("resize", finish);
      for (const animation of animations) {
        animation.onfinish = null;
        animation.cancel();
      }
    };
  }, [active]);

  return {
    frame,
    prepareToggle,
    animating: active !== null,
    layoutWidth: expanded && !active ? width : 0,
  };
}
