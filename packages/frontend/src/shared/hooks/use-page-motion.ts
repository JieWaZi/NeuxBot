import { useCallback, useLayoutEffect, useRef, type RefObject } from "react";
import {
  prefersReducedMotion,
  subscribeReducedMotion,
} from "@/shared/hooks/use-reduced-motion-preference";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";

/** 在刚刚切换的内容区播放入场，不复制旧页面、重挂表单或等待动画结束。 */
export function usePageMotion(
  contentRef: RefObject<HTMLElement | null> | undefined,
  enabled = true,
) {
  const cancel = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => () => cancel.current?.(), [enabled, contentRef]);
  return useCallback(
    (direction: number) => {
      cancel.current?.();
      const element = contentRef?.current;
      if (!enabled || !element) return;
      const offset = -32 * Math.sign(direction);
      if (!element.animate || document.hidden || prefersReducedMotion()) return;
      const { duration, ease } = readLayoutMotionTokens("--duration-standard");
      if (!duration) return;
      const frames: Keyframe[] = offset
        ? [
            { translate: `${offset}px`, opacity: 0 },
            { translate: "0px", opacity: 1 },
          ]
        : [{ opacity: 0.55 }, { opacity: 1 }];
      const animation = element.animate(frames, {
        duration: duration * 1000,
        easing: ease ? `cubic-bezier(${ease.join(",")})` : "ease-out",
      });
      const stop = () => {
        cancel.current = undefined;
        animation.onfinish = null;
        animation.cancel();
        unsubscribe();
        document.removeEventListener("visibilitychange", stop);
      };
      const unsubscribe = subscribeReducedMotion(stop);
      document.addEventListener("visibilitychange", stop);
      animation.onfinish = stop;
      cancel.current = stop;
    },
    [contentRef, enabled],
  );
}
