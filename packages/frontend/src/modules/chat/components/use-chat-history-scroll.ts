import {
  useLayoutEffect,
  useCallback,
  useRef,
  useState,
  type RefObject,
  type UIEvent,
  type WheelEvent,
} from "react";

import {
  loadChatHistoryWithAnchor,
  restoreChatHistoryAnchor,
  type ScrollSession,
} from "./chat-history-anchor";

/** 管理向前翻页的并发、滚动锚定和会话切换；不会在挂载时自动读完整历史。 */
export function useChatHistoryScroll({
  scope,
  viewport,
  revision,
  hasMore,
  loading = false,
  enabled = true,
  load,
  onError,
}: {
  scope: string;
  viewport: RefObject<HTMLDivElement | null>;
  revision?: unknown;
  hasMore: boolean;
  loading?: boolean;
  enabled?: boolean;
  load: (signal: AbortSignal) => Promise<void>;
  onError: (error: unknown) => void;
}) {
  const sessionRef = useRef<ScrollSession>(null);
  const [loadingSession, setLoadingSession] = useState<ScrollSession>();
  const [failure, setFailure] = useState<{ scope: string; error: unknown }>();
  const error = failure?.scope === scope ? failure.error : undefined;
  useLayoutEffect(() => {
    if (!enabled) return;
    const lifetime = new AbortController();
    const session: ScrollSession = { scope, signal: lifetime.signal };
    sessionRef.current = session;
    return () => {
      lifetime.abort();
      if (session.frame !== undefined) cancelAnimationFrame(session.frame);
      session.layout = undefined;
      session.anchor = undefined;
      sessionRef.current = null;
    };
  }, [enabled, scope, viewport]);
  useLayoutEffect(() => {
    const session = sessionRef.current;
    if (session) restoreChatHistoryAnchor(session, viewport.current);
  }, [hasMore, revision, viewport]);

  const loadEarlier = async () => {
    const session = sessionRef.current;
    if (
      !enabled ||
      !session ||
      session.signal.aborted ||
      session.scope !== scope
    )
      return;
    if (session.pending) return session.pending;
    if (!hasMore || loading || session.frame !== undefined) return;
    setLoadingSession(session);
    const request = (async () => {
      try {
        await loadChatHistoryWithAnchor(session, viewport, () =>
          load(session.signal),
        );
        if (session.signal.aborted) return;
        setFailure(undefined);
        return true;
      } catch (error) {
        if (session.signal.aborted) return;
        session.anchor = undefined;
        session.layout = undefined;
        setFailure({ scope, error });
        onError(error);
        return false;
      } finally {
        session.pending = undefined;
        if (!session.signal.aborted) setLoadingSession(undefined);
      }
    })();
    session.pending = request;
    return request;
  };

  const onScroll = (event: UIEvent<HTMLDivElement>) => {
    const container = event.currentTarget;
    const session = sessionRef.current;
    if (!enabled || !session || session.signal.aborted) return;
    const previous = session.previousTop;
    session.previousTop = container.scrollTop;
    const programmaticTop = session.programmaticTop;
    session.programmaticTop = undefined;
    if (
      programmaticTop !== undefined &&
      Math.abs(container.scrollTop - programmaticTop) < 1
    )
      return;
    if (session.anchor) {
      // Viewport 已关闭原生锚定；只按实际滚动量移动目标，不把前插布局位移写回基线。
      session.anchor.offset -=
        container.scrollTop - (previous ?? container.scrollTop);
    }
    if (previous !== undefined && container.scrollTop < previous)
      loadNearTop(container);
  };

  const loadNearTop = (container: HTMLDivElement) => {
    const threshold = Math.min(600, Math.max(80, container.clientHeight));
    if (
      container.clientHeight > 0 &&
      container.scrollTop <= threshold &&
      !error
    )
      void loadEarlier();
  };
  const onWheel = (event: WheelEvent<HTMLDivElement>) => {
    // 已到顶或内容较短时，上滚手势不会产生 scroll 事件。
    if (
      !event.ctrlKey &&
      event.deltaY < 0 &&
      Math.abs(event.deltaX) <= -event.deltaY
    )
      loadNearTop(event.currentTarget);
  };

  const isAnchoring = useCallback(
    () =>
      Boolean(sessionRef.current?.layout && !sessionRef.current.signal.aborted),
    [],
  );
  const ignoreProgrammaticScroll = useCallback((top: number) => {
    const session = sessionRef.current;
    if (!session) return;
    if (session.anchor)
      session.anchor.offset -= top - (session.previousTop ?? top);
    session.programmaticTop = top;
    session.previousTop = top;
  }, []);
  return {
    isAnchoring,
    ignoreProgrammaticScroll,
    loadEarlier,
    onScroll,
    onWheel,
    loadingEarlier:
      loading ||
      Boolean(
        enabled &&
        loadingSession?.scope === scope &&
        !loadingSession.signal.aborted,
      ),
    error,
    clearError: () => setFailure(undefined),
  };
}
