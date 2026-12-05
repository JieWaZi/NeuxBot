import {
  createContext,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { firstChatBlockBelow } from "./chat-viewport-geometry";

type AnchorIdentity = {
  attribute: "data-chat-node-id" | "data-message-id" | "data-chat-source-link";
  id: string;
  offset: number;
};
type ReadingAnchor = {
  element: HTMLElement;
  offset: number;
  identities: readonly AnchorIdentity[];
};
type ChatViewportPosition = {
  following: boolean;
  identities: readonly AnchorIdentity[];
  top: number;
};
type SourceLinkPosition = {
  historyKey: string;
  position: ChatViewportPosition;
};
export type ChatViewportPositions = Map<
  string,
  ChatViewportPosition & { sourceLink?: SourceLinkPosition }
>;
export const ChatViewportPositionContext = createContext<
  ChatViewportPositions | undefined
>(undefined);

/** canonical 消息、前插历史及异步 Markdown 增高共用一个阅读锚点。 */
export function useChatViewportScroll({
  viewport,
  scope,
  revision,
  enabled = true,
  followInitially = true,
  sourceLinkHistoryKey,
  isHistoryAnchoring,
  onProgrammaticScroll,
  onFollowRevision,
  onUserScroll,
}: {
  viewport: RefObject<HTMLDivElement | null>;
  scope: string;
  revision: unknown;
  enabled?: boolean;
  followInitially?: boolean;
  sourceLinkHistoryKey?: string;
  isHistoryAnchoring?: () => boolean;
  onProgrammaticScroll?: (top: number) => void;
  onFollowRevision?: (distance: number) => void;
  onUserScroll?: () => void;
}) {
  const refresh = useRef<
    ((revision: unknown) => number | undefined) | undefined
  >(undefined);
  const getRevision = useEffectEvent(() => revision);
  const notifyFollowRevision = useEffectEvent((distance: number) => {
    onFollowRevision?.(distance);
  });
  const notifyUserScroll = useEffectEvent(() => {
    onUserScroll?.();
  });
  const [localPositions] = useState<ChatViewportPositions>(() => new Map());
  const positions = useContext(ChatViewportPositionContext) ?? localPositions;
  useLayoutEffect(() => {
    const element = viewport.current;
    if (!enabled || !element) return;
    const saved = positions.get(scope);
    const previous =
      saved?.sourceLink && saved.sourceLink.historyKey === sourceLinkHistoryKey
        ? saved.sourceLink.position
        : followInitially
          ? saved
          : undefined;
    let following = previous?.following ?? followInitially;
    let anchor: ReadingAnchor | undefined;
    let sourceLink: SourceLinkPosition | undefined;
    let restore = previous;
    let latestTop = previous?.top ?? (following ? 0 : element.scrollTop);
    // 重新启用时，定位的原生滚动事件可能还未送达。
    let programmaticTop = followInitially ? undefined : latestTop;
    // 首次贴底在浏览器完成布局后的视区通知中执行，避免切换时同步测量消息树。
    let awaitingFirstLayout = following;
    let lastRevision = getRevision();
    const remember = (target: HTMLElement, viewportTop: number) => {
      const identities: AnchorIdentity[] = [];
      for (const attribute of [
        "data-chat-node-id",
        "data-message-id",
      ] as const) {
        const owner = target.closest<HTMLElement>(`[${attribute}]`);
        const id = owner?.getAttribute(attribute);
        if (owner && id && element.contains(owner)) {
          identities.push({
            attribute,
            id,
            offset: owner.getBoundingClientRect().top - viewportTop,
          });
        }
      }
      anchor = {
        element: target,
        offset: target.getBoundingClientRect().top - viewportTop,
        identities,
      };
    };
    const capture = (height: number) => {
      const box = element.getBoundingClientRect();
      const pointTargets =
        typeof document.elementsFromPoint === "function"
          ? document.elementsFromPoint(
              box.left + Math.min(24, box.width / 2),
              box.top + Math.min(12, height / 2),
            )
          : [];
      for (const candidate of pointTargets) {
        if (!element.contains(candidate)) continue;
        const target = candidate.closest<HTMLElement>(
          "p,pre,table,[data-chat-node-id],[data-message-id]",
        );
        if (target && target !== element && element.contains(target)) {
          remember(target, box.top);
          return;
        }
      }
      // 无命中检测的宿主只二分顶层消息；单条消息内最多检查64个元素。
      const message = firstChatBlockBelow(element, box.top);
      if (!(message instanceof HTMLElement)) {
        anchor = undefined;
        return;
      }
      let target = message;
      let cursor: Element | null = message;
      for (let visited = 0; cursor && visited < 64; visited += 1) {
        const bounds = cursor.getBoundingClientRect();
        const visible =
          bounds.height > 0 &&
          bounds.bottom > box.top &&
          bounds.top < box.top + height;
        if (
          visible &&
          cursor instanceof HTMLElement &&
          cursor.matches("p,pre,table")
        ) {
          target = cursor;
          break;
        }
        if (visible && cursor.firstElementChild) {
          cursor = cursor.firstElementChild;
          continue;
        }
        while (cursor && cursor !== message && !cursor.nextElementSibling)
          cursor = cursor.parentElement;
        cursor =
          cursor && cursor !== message ? cursor.nextElementSibling : null;
      }
      remember(target, box.top);
    };
    const scroll = (top: number) => {
      const before = element.scrollTop;
      if (Math.abs(top - before) <= 0.5) {
        latestTop = before;
        return 0;
      }
      element.scrollTo({ top, behavior: "instant" });
      latestTop = element.scrollTop;
      const distance = latestTop - before;
      if (distance !== 0) {
        programmaticTop = latestTop;
        onProgrammaticScroll?.(latestTop);
      }
      return distance;
    };
    const update = () => {
      if (document.hidden) return;
      const height = element.clientHeight;
      if (height <= 0) return;
      awaitingFirstLayout = false;
      if (following) {
        restore = undefined;
        return scroll(Math.max(0, element.scrollHeight - height));
      }
      // 翻页请求由既有历史锚点负责一次补偿，避免两个滚动所有者重复移动。
      if (isHistoryAnchoring?.()) return;
      if (anchor && !element.contains(anchor.element)) {
        restore = {
          following: false,
          identities: anchor.identities,
          top: latestTop,
        };
        anchor = undefined;
      }
      if (restore) {
        const position = restore;
        // 只在重新进入或原节点消失时按稳定身份查找，常规增量直接复用已测量的节点。
        for (const { attribute, id, offset } of position.identities) {
          const restored = element.querySelector<HTMLElement>(
            `[${attribute}="${CSS.escape(id)}"]`,
          );
          if (restored) {
            anchor = {
              element: restored,
              offset,
              identities: position.identities,
            };
            break;
          }
        }
        // 历史恢复前可能只有占位内容，保留锚点给首批真实消息。
        if (
          !anchor &&
          !element.querySelector("[data-chat-node-id],[data-message-id]")
        )
          return;
        restore = undefined;
        if (!anchor) scroll(position.top);
      }
      if (anchor) {
        const delta =
          anchor.element.getBoundingClientRect().top -
          element.getBoundingClientRect().top -
          anchor.offset;
        if (Math.abs(delta) > 0.5) scroll(element.scrollTop + delta);
        return;
      }
      capture(height);
    };
    const onScroll = () => {
      if (awaitingFirstLayout) return;
      if (restore && element.scrollHeight <= element.clientHeight) return;
      const top = element.scrollTop;
      if (
        programmaticTop !== undefined &&
        Math.abs(top - programmaticTop) < 1
      ) {
        programmaticTop = undefined;
        return;
      }
      programmaticTop = undefined;
      restore = undefined;
      if (top !== latestTop) notifyUserScroll();
      if (sourceLink && sourceLink.position.top !== top) sourceLink = undefined;
      latestTop = top;
      const height = element.clientHeight;
      following = element.scrollHeight - latestTop - height <= 24;
      if (following) anchor = undefined;
      else capture(height);
    };
    const onSourceLinkClick = (event: MouseEvent) => {
      if (
        !sourceLinkHistoryKey ||
        event.defaultPrevented ||
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        !(event.target instanceof Element)
      )
        return;
      const link = event.target.closest<HTMLAnchorElement>(
        "a[data-chat-source-link]",
      );
      const id = link?.dataset.chatSourceLink;
      if (!id || !link || !element.contains(link)) return;
      // 委派链接与消息行是兄弟节点。路由提交前保存实际点中的头像及其视区偏移。
      sourceLink = {
        historyKey: sourceLinkHistoryKey,
        position: {
          following: false,
          identities: [
            {
              attribute: "data-chat-source-link",
              id,
              offset:
                link.getBoundingClientRect().top -
                element.getBoundingClientRect().top,
            },
          ],
          top: element.scrollTop,
        },
      };
    };
    const observer = new ResizeObserver(update);
    const observe = () => {
      observer.observe(element);
      const content = element.querySelector("[data-chat-message-column]");
      if (content) observer.observe(content);
    };
    const visibility = () => {
      if (document.hidden) {
        observer.disconnect();
      } else {
        observe();
        if (!awaitingFirstLayout) update();
      }
    };
    refresh.current = (nextRevision) => {
      if (Object.is(lastRevision, nextRevision)) return;
      lastRevision = nextRevision;
      if (!awaitingFirstLayout) return update();
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    if (sourceLinkHistoryKey)
      element.addEventListener("click", onSourceLinkClick, true);
    document.addEventListener("visibilitychange", visibility);
    observe();
    if (!awaitingFirstLayout) update();
    return () => {
      positions.delete(scope);
      positions.set(scope, {
        following,
        identities: anchor?.identities ?? restore?.identities ?? [],
        top: latestTop,
        sourceLink,
      });
      if (positions.size > 10) {
        const oldest = positions.keys().next().value;
        if (oldest !== undefined) positions.delete(oldest);
      }
      refresh.current = undefined;
      observer.disconnect();
      element.removeEventListener("scroll", onScroll);
      if (sourceLinkHistoryKey)
        element.removeEventListener("click", onSourceLinkClick, true);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [
    viewport,
    scope,
    enabled,
    followInitially,
    sourceLinkHistoryKey,
    isHistoryAnchoring,
    onProgrammaticScroll,
    positions,
  ]);
  useLayoutEffect(() => {
    notifyFollowRevision(refresh.current?.(revision) ?? 0);
  }, [revision]);
}
