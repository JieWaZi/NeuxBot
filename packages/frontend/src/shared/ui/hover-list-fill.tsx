import { observeScrollFade } from "@/shared/hooks/use-scroll-fade";

// 高亮与列表共用滚动坐标。只移动这一个底色，不让指针移动触发整份目录重渲染。
function trackRow(fill: HTMLSpanElement | null) {
  const list = fill?.parentElement;
  if (!fill || !list) return;

  let current: HTMLElement | null = null;
  let leaveFrame = 0;
  let active: HTMLElement | null = null;
  const rowSelector =
    "[data-hover-row]:not(:disabled, [data-disabled], [aria-disabled=true], label:has(:disabled))";
  const show = (row: HTMLElement | null, glide = true) => {
    cancelAnimationFrame(leaveFrame);
    if (glide && row === current) return;
    if (!row) {
      fill.hidden = true;
      current = null;
      return;
    }
    const bounds = row.getBoundingClientRect();
    const viewport = list.getBoundingClientRect();
    // 视口坐标包含窗口缩放和浮层的入场缩放，滚动坐标使用本地 CSS 像素。
    const scaleX = list.offsetWidth / viewport.width || 1;
    const scaleY = list.offsetHeight / viewport.height || 1;
    const x =
      (bounds.left - viewport.left) * scaleX +
      list.scrollLeft -
      list.clientLeft;
    const y =
      (bounds.top - viewport.top) * scaleY + list.scrollTop - list.clientTop;
    fill.dataset.glide = String(glide && !!current);
    fill.style.transform = `translate(${x}px, ${y}px)`;
    fill.style.width = `${bounds.width * scaleX}px`;
    fill.style.height = `${bounds.height * scaleY}px`;
    fill.hidden = false;
    current = row;
  };

  const target = (node: EventTarget | null) =>
    node instanceof Element && list.contains(node)
      ? node.closest<HTMLElement>(rowSelector)
      : null;
  const leave = () => show(active);
  const over = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const row = target(event.target);
    if (event.buttons) leave();
    else if (row) show(row);
    else {
      // 穿过相邻行间的细缝时，下一帧若已进入目标行就接续原来的底色。
      cancelAnimationFrame(leaveFrame);
      leaveFrame = requestAnimationFrame(leave);
    }
  };
  const focus = (event: FocusEvent) => {
    if (
      event.target instanceof Element &&
      event.target.matches(":focus-visible")
    )
      show(target(event.target));
  };
  const blur = (event: FocusEvent) => {
    if (!target(event.relatedTarget)) leave();
  };
  const scroll = () => {
    // 键盘滚动保持焦点提示；滚轮滚动时高亮跟随指针下的新行。
    if (!current) return;
    const focused = list.ownerDocument.activeElement;
    show(
      focused?.matches(":focus-visible") && list.contains(focused)
        ? target(focused)
        : (list.querySelector<HTMLElement>(rowSelector + ":hover") ?? active),
      false,
    );
  };
  const syncActive = () => {
    const next = list.querySelector<HTMLElement>("[data-picker-active]");
    if (active === next) {
      if (current && !list.contains(current)) scroll();
      return;
    }
    active = next;
    active?.scrollIntoView?.({ block: "nearest" });
    show(active);
  };
  const cursor = list.hasAttribute("data-picker-list")
    ? new MutationObserver(syncActive)
    : null;
  if (cursor) {
    cursor.observe(list, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-picker-active"],
      childList: true,
    });
    syncActive();
  }
  // 组内滚动不会改变外层的 scrollTop，但悬停行在外层的位置已经改变。
  const nestedScroll = (event: Event) => {
    if (
      event.target !== list &&
      event.target instanceof Element &&
      event.target.contains(current)
    )
      scroll();
  };
  const stop = observeScrollFade(list, scroll);
  list.addEventListener("scroll", nestedScroll, true);
  list.addEventListener("pointerover", over);
  list.addEventListener("pointerleave", leave);
  list.addEventListener("focusin", focus);
  list.addEventListener("focusout", blur);

  return () => {
    cancelAnimationFrame(leaveFrame);
    cursor?.disconnect();
    stop();
    list.removeEventListener("scroll", nestedScroll, true);
    list.removeEventListener("pointerover", over);
    list.removeEventListener("pointerleave", leave);
    list.removeEventListener("focusin", focus);
    list.removeEventListener("focusout", blur);
  };
}

export function HoverListFill() {
  return <span hidden aria-hidden ref={trackRow} className="hover-list-fill" />;
}
