import { useCallback, type RefObject } from "react";

// 内容从长列表变成一行时，浏览器的滚动时间线会停在上一帧。同步依据真实剩余距离更新边缘。
export function observeScrollFade(
  viewport: HTMLElement,
  onLayout?: () => void,
) {
  const update = () => {
    onLayout?.();
    const { scrollTop, scrollHeight, clientHeight } = viewport;
    viewport.toggleAttribute("data-scroll-before", scrollTop > 0.5);
    viewport.toggleAttribute(
      "data-scroll-after",
      scrollHeight - clientHeight - scrollTop > 0.5,
    );
  };
  const resize =
    typeof ResizeObserver === "undefined" ? null : new ResizeObserver(update);
  const observeContent = () => {
    resize?.disconnect();
    resize?.observe(viewport);
    for (const child of viewport.children) {
      if (!child.classList.contains("hover-list-fill")) resize?.observe(child);
    }
    update();
  };
  const children = new MutationObserver(observeContent);
  children.observe(viewport, { childList: true });
  observeContent();
  viewport.addEventListener("scroll", update, { passive: true });
  return () => {
    viewport.removeEventListener("scroll", update);
    children.disconnect();
    resize?.disconnect();
  };
}

export function useScrollFadeRef(ref?: RefObject<HTMLDivElement | null>) {
  return useCallback(
    (node: HTMLDivElement | null) => {
      if (ref) ref.current = node;
      if (!node) return;
      const stop = observeScrollFade(node);
      return () => {
        stop();
        if (ref) ref.current = null;
      };
    },
    [ref],
  );
}
