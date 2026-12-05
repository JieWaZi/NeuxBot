import { useContext, useLayoutEffect, useRef } from "react";

import { ContentVisibility } from "@/shared/lib/content-visibility";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";

function measureHighlight(track: HTMLDivElement) {
  const highlight = track.querySelector<HTMLElement>(
    "[data-scene-tab-highlight]",
  );
  const selected = track.querySelector<HTMLElement>(
    "[data-scene-tab-item][data-selected]:not([data-invalid])",
  );
  if (!highlight) return;
  const width = selected?.offsetWidth ?? 0;
  if (selected && width) {
    const translate = `${selected.offsetLeft}px`;
    const size = `${width}px`;
    if (highlight.style.translate !== translate)
      highlight.style.translate = translate;
    if (highlight.style.width !== size) highlight.style.width = size;
  }
  track.toggleAttribute("data-tab-highlight-ready", width > 0);
}

function measureTabs(track: HTMLDivElement) {
  return new Map(
    Array.from(
      track.querySelectorAll<HTMLElement>(
        "[data-scene-tab-item]:not([data-fixed]), [data-scene-tab-trailing]",
      ),
      (item) => [item, item.offsetLeft],
    ),
  );
}

/** 在已提交的页签布局上补间位置，不延长关闭项的交互或内容生命周期。 */
export function useSceneTabMotion(enabled = true) {
  const visible = useContext(ContentVisibility) && enabled;
  const trackRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const track = trackRef.current;
    if (!track || !visible) return;
    const list = track.querySelector("[role=tablist]");
    if (!list) return;
    let previous = new Map<HTMLElement, number>();
    const animations = new Map<HTMLElement, Animation>();
    let frame: number | undefined;
    const cancelFrame = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
    };
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const updateMotion = () => {
      const paused = document.hidden || Boolean(preference?.matches);
      track.toggleAttribute("data-tab-motion-paused", paused);
      if (paused) {
        for (const animation of animations.values()) animation.cancel();
        animations.clear();
      }
    };
    const measure = () => {
      cancelFrame();
      if (document.hidden || track.closest("[hidden], [inert]")) return;
      const before = previous;
      const after = measureTabs(track);
      previous = after;
      measureHighlight(track);
      if (track.hasAttribute("data-tab-motion-paused")) return;
      if (![...before.keys()].some((item) => !after.has(item))) return;
      const { duration, ease } = readLayoutMotionTokens("--duration-standard");
      if (duration === 0) return;
      const easing = ease ? `cubic-bezier(${ease.join(", ")})` : undefined;
      for (const [item, from] of before) {
        const to = after.get(item);
        const animation = animations.get(item);
        if (to === from) continue;
        const displacement = animation
          ? Number.parseFloat(getComputedStyle(item).translate) || 0
          : 0;
        animation?.cancel();
        animations.delete(item);
        if (to === undefined || !item.animate) continue;
        const slide = item.animate(
          [
            { translate: `${from - to + displacement}px` },
            { translate: "0px" },
          ],
          { duration: duration * 1000, easing },
        );
        animations.set(item, slide);
        slide.onfinish = () => {
          if (animations.get(item) === slide) animations.delete(item);
        };
      }
    };
    const schedule = () => {
      if (frame === undefined && !document.hidden)
        frame = requestAnimationFrame(measure);
    };
    // 页签以外的更新不会改变选中底色，不在 React 提交时读取布局。
    const mutations = new MutationObserver((changes) => {
      if (
        changes.some(({ target, type }) => {
          if (target === list || target === track) return true;
          const element =
            target instanceof Element ? target : target.parentElement;
          return type === "attributes"
            ? element?.matches(
                "[data-scene-tab-item], [data-scene-tab-trailing]",
              )
            : Boolean(element?.closest("[data-scene-tab-item][data-fixed]"));
        })
      )
        schedule();
    });
    mutations.observe(track, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "data-selected",
        "data-invalid",
        "data-fixed",
        "data-icon-only",
        "data-collapsed",
        "class",
        "hidden",
      ],
    });
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(track);
    observer?.observe(list);
    const onScroll = () => {
      track.toggleAttribute("data-tab-track-scrolled", track.scrollLeft !== 0);
      if (
        track.querySelector("[data-scene-tab-item][data-fixed][data-selected]")
      )
        schedule();
    };
    const onVisibility = () => {
      updateMotion();
      if (document.hidden) cancelFrame();
      else schedule();
    };
    track.addEventListener("scroll", onScroll, { passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    preference?.addEventListener?.("change", updateMotion);
    updateMotion();
    if (!observer) schedule();
    return () => {
      cancelFrame();
      mutations.disconnect();
      observer?.disconnect();
      track.removeEventListener("scroll", onScroll);
      document.removeEventListener("visibilitychange", onVisibility);
      preference?.removeEventListener?.("change", updateMotion);
      for (const animation of animations.values()) animation.cancel();
    };
  }, [visible]);
  return trackRef;
}
