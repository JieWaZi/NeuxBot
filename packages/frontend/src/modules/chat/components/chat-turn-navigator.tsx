import type { BotChatMessage } from "../runtime/chat-projection";
import {
  memo,
  useLayoutEffect,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  MouseEvent as ReactMouseEvent,
} from "react";
import { useTranslation } from "react-i18next";

import {
  changesTurnRows,
  indexTurnRows,
  readingTurnIndex,
} from "./chat-turn-geometry";

const TURN_MARKER_HEIGHT = 12;

export type ChatTurn = {
  assistant?: string;
  id: string;
  user: string | undefined;
};

function previewText(content?: string) {
  return (content ?? "").slice(0, 512).replace(/\s+/g, " ").trim();
}

function chatTurns(messages: readonly BotChatMessage[]) {
  const turns: ChatTurn[] = [];
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index];
    if (!message || message.role !== "user") continue;
    const nextMessage = messages[index + 1];
    turns.push({
      id: message.id ?? "",
      user: message.content,
      assistant:
        nextMessage?.role === "assistant" ? nextMessage.content : undefined,
    });
  }
  return turns;
}

type NavigationProps = {
  viewportRef: RefObject<HTMLDivElement | null>;
  active?: boolean;
};

function ChatTurnNavigator({
  messages,
  ...props
}: NavigationProps & { messages: readonly BotChatMessage[] }) {
  const turns = useMemo(() => chatTurns(messages), [messages]);
  return <TurnNavigator {...props} turns={turns} />;
}

const TurnMarkers = memo(function TurnMarkers({
  ids,
}: {
  ids: readonly string[];
}) {
  return ids.map((id) => (
    <span
      key={id}
      aria-hidden="true"
      data-chat-turn-marker
      className="flex h-3 w-full items-center"
    >
      <i className="bg-border-strong data-active:bg-foreground data-hovered:bg-foreground block h-px w-2 transition-[width,background-color] data-active:w-6 data-hovered:w-4 motion-reduce:transition-none" />
    </span>
  ));
});

export function TurnNavigator({
  viewportRef,
  turns,
  active = true,
}: NavigationProps & { turns: readonly ChatTurn[] }) {
  const { t } = useTranslation("chat");
  const turnIdsKey = useMemo(
    () => turns.map((turn) => encodeURIComponent(turn.id)).join("|"),
    [turns],
  );
  const turnIds = useMemo(
    () => (turnIdsKey ? turnIdsKey.split("|").map(decodeURIComponent) : []),
    [turnIdsKey],
  );
  const navigatorRef = useRef<HTMLDivElement>(null);
  const findTurn = useRef<(id: string) => HTMLElement | undefined>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [previewTop, setPreviewTop] = useState<number | null>(null);
  const [isScrollable, setIsScrollable] = useState(false);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport || !active || turnIds.length < 2) return;
    let alive = true;
    let frame = 0;
    let index: ReturnType<typeof indexTurnRows> | undefined;
    let messageList: Element | null = null;
    let viewportHeight: number | undefined;
    let contentHeight: number | undefined;
    const indexRows = () => {
      if (mutations.takeRecords().some(changesTurnRows)) index = undefined;
      return (index ??= indexTurnRows(viewport, turnIds));
    };
    const updateReadingTurn = () => {
      if (viewportHeight === undefined || contentHeight === undefined) return;
      const scrollable =
        viewportHeight > 0 && contentHeight > viewportHeight + 1;
      setIsScrollable(scrollable);
      setActiveIndex(
        scrollable
          ? readingTurnIndex(viewport, indexRows().rows, viewportHeight)
          : 0,
      );
    };
    const updateOnScroll = () => {
      if (!alive || frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        // 当前宿主无 ResizeObserver 时才从滚动元素读取尺寸。
        if (!resize) {
          viewportHeight = viewport.clientHeight;
          contentHeight = viewport.scrollHeight;
        }
        updateReadingTurn();
      });
    };
    const observeMessageList = () => {
      const currentList =
        viewport.querySelector("[data-chat-message-column]") ??
        viewport.firstElementChild;
      if (messageList === currentList) return;
      if (messageList) resize?.unobserve(messageList);
      messageList = currentList;
      contentHeight = undefined;
      if (currentList) resize?.observe(currentList, { box: "border-box" });
    };
    const mutations = new MutationObserver((records) => {
      if (!records.some(changesTurnRows)) return;
      index = undefined;
      observeMessageList();
      if (!resize) contentHeight = undefined;
      if (contentHeight !== undefined || !resize) updateOnScroll();
    });
    mutations.observe(viewport, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["data-message-id"],
    });
    findTurn.current = (id) => indexRows().byId.get(id);
    const resize =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver((entries) => {
            if (!alive) return;
            for (const entry of entries) {
              if (entry.target === viewport)
                viewportHeight = entry.contentRect.height;
              if (entry.target === messageList)
                contentHeight =
                  entry.borderBoxSize?.[0]?.blockSize ?? viewport.scrollHeight;
            }
            if (frame) {
              window.cancelAnimationFrame(frame);
              frame = 0;
            }
            updateReadingTurn();
          });
    resize?.observe(viewport);
    observeMessageList();
    if (!resize) updateOnScroll();
    viewport.addEventListener("scroll", updateOnScroll, { passive: true });
    return () => {
      alive = false;
      findTurn.current = null;
      viewport.removeEventListener("scroll", updateOnScroll);
      mutations.disconnect();
      resize?.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [turnIds, viewportRef, active]);

  // Markers have a fixed height. Move only the highlights when reading or hovering.
  useLayoutEffect(() => {
    const navigator = navigatorRef.current;
    const marker = navigator?.children.item(activeIndex)?.firstElementChild;
    if (!navigator || !marker) return;
    const top = activeIndex * TURN_MARKER_HEIGHT;
    const bottom = top + TURN_MARKER_HEIGHT;
    const height = navigator.clientHeight;
    if (top < navigator.scrollTop) navigator.scrollTop = top;
    else if (height && bottom > navigator.scrollTop + height)
      navigator.scrollTop = bottom - height;
    marker.setAttribute("data-active", "");
    return () => marker.removeAttribute("data-active");
  }, [activeIndex, turnIds, active, isScrollable]);

  useLayoutEffect(() => {
    if (hoveredIndex === null) return;
    const marker =
      navigatorRef.current?.children.item(hoveredIndex)?.firstElementChild;
    if (!marker) return;
    marker.setAttribute("data-hovered", "");
    return () => marker.removeAttribute("data-hovered");
  }, [hoveredIndex, turnIds, active, isScrollable]);

  const indexAtPointer = (
    event: ReactMouseEvent<HTMLDivElement>,
    bounds = event.currentTarget.getBoundingClientRect(),
  ) => {
    const navigator = event.currentTarget;
    if (bounds.height <= 0 || turns.length === 0) return 0;
    const contentHeight = Math.max(
      navigator.scrollHeight,
      turns.length * TURN_MARKER_HEIGHT,
    );
    const relativeY = Math.max(
      0,
      Math.min(
        contentHeight - 1,
        event.clientY - bounds.top + navigator.scrollTop,
      ),
    );
    return Math.min(
      turns.length - 1,
      Math.floor(relativeY / TURN_MARKER_HEIGHT),
    );
  };
  const updateHover = (event: ReactMouseEvent<HTMLDivElement>) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    const relativeY = event.clientY - bounds.top;
    const edge = Math.min(48, bounds.height / 2);
    setHoveredIndex(indexAtPointer(event, bounds));
    setPreviewTop(Math.max(edge, Math.min(bounds.height - edge, relativeY)));
  };
  const jumpToTurn = (index: number) => {
    const turn = turns[index];
    if (!turn) return;
    findTurn.current?.(turn.id)?.scrollIntoView({
      behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
        ? "instant"
        : "smooth",
      block: "start",
    });
    setActiveIndex(index);
    setHoveredIndex(index);
  };
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    event.preventDefault();
    const direction = event.key === "ArrowUp" ? -1 : 1;
    jumpToTurn(
      Math.max(0, Math.min(turns.length - 1, activeIndex + direction)),
    );
  };

  if (!isScrollable || !active || turnIds.length < 2) return null;
  const previewTurn = hoveredIndex === null ? undefined : turns[hoveredIndex];

  return (
    <div className="pointer-events-none absolute inset-y-4 left-2 z-20 flex items-center">
      <div className="pointer-events-auto relative h-fit max-h-full">
        <div
          ref={navigatorRef}
          data-chat-turn-navigator
          role="slider"
          tabIndex={0}
          aria-label={t("turnNavigator")}
          aria-orientation="vertical"
          aria-valuemin={1}
          aria-valuemax={turns.length}
          aria-valuenow={activeIndex + 1}
          aria-valuetext={t("turnNavigatorPosition", {
            current: activeIndex + 1,
            total: turns.length,
          })}
          className="focus-visible:ring-ring scrollbar-hidden w-control-sm max-h-80 cursor-pointer overflow-y-auto outline-none focus-visible:ring-2 focus-visible:ring-offset-2"
          onClick={(event) => jumpToTurn(indexAtPointer(event))}
          onKeyDown={handleKeyDown}
          onMouseLeave={() => {
            setHoveredIndex(null);
            setPreviewTop(null);
          }}
          onMouseMove={updateHover}
        >
          <TurnMarkers ids={turnIds} />
        </div>
        {previewTurn && previewTop !== null && (
          <div
            role="tooltip"
            className="border-border bg-surface-elevated pointer-events-none absolute left-8 w-[320px] -translate-y-1/2 rounded-lg border p-3 shadow-sm"
            style={{ top: previewTop }}
          >
            <p className="type-body line-clamp-2 font-medium">
              {previewText(previewTurn.user) || t("attachmentOnlyMessage")}
            </p>
            {previewTurn.assistant && (
              <p className="border-border text-muted-foreground type-body mt-2 line-clamp-2 border-t pt-2">
                {previewText(previewTurn.assistant)}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

export { ChatTurnNavigator };
