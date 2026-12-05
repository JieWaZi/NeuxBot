import type { RefObject } from "react";
import { firstChatBlockBelow } from "./chat-viewport-geometry";

export type ScrollSession = {
  scope: string;
  signal: AbortSignal;
  pending?: Promise<boolean | undefined>;
  frame?: number;
  previousTop?: number;
  programmaticTop?: number;
  layout?: { viewport: HTMLDivElement; height: number };
  anchor?: { element: HTMLElement; messageId?: string; offset: number };
};

function firstHistoryMessage(viewport: HTMLElement, top: number) {
  for (
    let block = firstChatBlockBelow(viewport, top);
    block;
    block = block.nextElementSibling
  ) {
    if (block instanceof HTMLElement && block.hasAttribute("data-message-id"))
      return block;
    // 团队报告等复合块内有多个独立消息，保留原来的消息级锚点。
    for (const message of block.querySelectorAll<HTMLElement>(
      "[data-message-id]",
    ))
      if (message.getBoundingClientRect().bottom > top) return message;
  }
}

/** 在旧页进入时间线的布局阶段恢复原消息，用户在途滚动会更新相对偏移。 */
export function restoreChatHistoryAnchor(
  session: ScrollSession,
  container: HTMLDivElement | null,
) {
  const layout = session.layout;
  if (!container || layout?.viewport !== container || session.signal.aborted)
    return;
  const position = session.anchor;
  const target =
    position &&
    (container.contains(position.element)
      ? position.element
      : position.messageId !== undefined
        ? container.querySelector<HTMLElement>(
            `[data-message-id="${CSS.escape(position.messageId)}"]`,
          )
        : undefined);
  const before = container.scrollTop;
  let nextTop: number;
  if (position && target) {
    nextTop =
      before +
      target.getBoundingClientRect().top -
      container.getBoundingClientRect().top -
      position.offset;
    position.element = target;
  } else {
    nextTop =
      (session.previousTop ?? before) +
      Math.max(0, container.scrollHeight - layout.height);
  }
  if (Math.abs(nextTop - before) > 0.5) container.scrollTop = nextTop;
  if (container.scrollTop !== before)
    session.programmaticTop = container.scrollTop;
  session.previousTop = container.scrollTop;
  layout.height = container.scrollHeight;
}

export async function loadChatHistoryWithAnchor(
  session: ScrollSession,
  viewport: RefObject<HTMLDivElement | null>,
  load: () => Promise<void>,
) {
  const container = viewport.current;
  session.layout = container
    ? { viewport: container, height: container.scrollHeight }
    : undefined;
  session.previousTop = container?.scrollTop;
  const viewportTop = container?.getBoundingClientRect().top ?? 0;
  const anchor = container && firstHistoryMessage(container, viewportTop);
  session.anchor = anchor
    ? {
        element: anchor,
        messageId: anchor.dataset.messageId,
        offset: anchor.getBoundingClientRect().top - viewportTop,
      }
    : undefined;
  await load();
  if (session.signal.aborted || viewport.current !== container) return;
  session.frame = requestAnimationFrame(() => {
    restoreChatHistoryAnchor(session, viewport.current);
    session.anchor = undefined;
    session.layout = undefined;
    session.frame = undefined;
  });
}
