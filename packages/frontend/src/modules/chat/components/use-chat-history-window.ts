import { useCallback, useLayoutEffect, useRef } from "react";

/** 只有最新一页已经覆盖当前视口并留有上翻余量，才释放更早的已加载页。 */
export function useChatHistoryWindow(getViewport: () => HTMLElement | null) {
  const current = useRef<() => HTMLElement | null>(null);
  useLayoutEffect(() => {
    current.current = getViewport;
    return () => {
      current.current = null;
    };
  }, [getViewport]);
  return useCallback((oldestHeadMessageId: string) => {
    const viewport = current.current?.();
    if (
      !viewport ||
      viewport.clientHeight <= 0 ||
      viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 2 ||
      viewport.contains(document.activeElement)
    )
      return false;
    const selection = viewport.ownerDocument.getSelection();
    if (
      selection &&
      !selection.isCollapsed &&
      (viewport.contains(selection.anchorNode) ||
        viewport.contains(selection.focusNode))
    )
      return false;
    const first = viewport.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(oldestHeadMessageId)}"]`,
    );
    if (!first) return false;
    const boundary = first.getBoundingClientRect();
    const view = viewport.getBoundingClientRect();
    return (
      boundary.height > 0 &&
      view.height > 0 &&
      boundary.bottom <= view.top - view.height
    );
  }, []);
}
