import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import { chatListInfiniteOptions, getChatOptions } from "../api/chat-queries";
import { resolveChatRecentTarget } from "../model/resolve-chat-recent-target";
import { ChatPageContent } from "./chat-page";
import { listWakersOptions } from "@/modules/waker";
import {
  clearChatLastActiveIfMatches,
  chatHref,
  readChatLastActive,
  readChatLastWakerId,
  writeChatLastWakerId,
} from "@/shared/lib/chat-navigation";
import { Button } from "@/shared/ui/button";
import { ApiError } from "@/shared/api/errors";
import {
  useRouteSceneActive,
  useScenePresentationKey,
} from "@/shared/workspace/app-scene-workspace";

export function ChatEntryPage({
  presentationScopeKey,
  routeCurrent = true,
}: { presentationScopeKey?: string; routeCurrent?: boolean } = {}) {
  const scopeKey = useScenePresentationKey(presentationScopeKey);
  const sceneActive = useRouteSceneActive();
  const { chatId } = useParams();
  const [searchParams] = useSearchParams();
  const nativeRoute = searchParams.get("chatMode") === "cli";
  const requestedWakerId = nativeRoute
    ? ""
    : (searchParams.get("wakerId")?.trim() ?? "");
  const resolveRecent = !chatId && !nativeRoute && !searchParams.get("draftId");
  const entryActive = sceneActive && routeCurrent;
  useLayoutEffect(() => {
    if (!entryActive || !requestedWakerId) return;
    writeChatLastWakerId(requestedWakerId);
  }, [entryActive, requestedWakerId]);
  const { t } = useTranslation("chat");
  const navigate = useNavigate();
  const wakersOptions = listWakersOptions({
    query: { pageNum: 1, pageSize: 100 },
  });
  const wakersQuery = useQuery({
    ...wakersOptions,
    enabled: entryActive && resolveRecent,
    subscribed: entryActive && !chatId && !nativeRoute,
  });
  const wakers = chatId ? [] : (wakersQuery.data?.resources ?? []);
  const lastWakerId = chatId ? undefined : readChatLastWakerId();
  const lastActive = resolveRecent ? readChatLastActive() : undefined;
  const requestedWakerReady = Boolean(requestedWakerId);
  const wakerId =
    chatId || nativeRoute
      ? ""
      : resolveChatRecentTarget({
          requestedWakerId,
          lastWakerId,
          wakers,
        }).wakerId;
  const listOptions = chatListInfiniteOptions(wakerId || "pending");
  const preferredChatId =
    resolveRecent && wakerId && lastActive?.wakerId === wakerId
      ? lastActive.chatId
      : undefined;
  const readPreferred =
    entryActive &&
    Boolean(preferredChatId) &&
    (requestedWakerReady || wakersQuery.isSuccess);
  const lastActiveQuery = useQuery({
    ...getChatOptions({
      path: { chatId: preferredChatId ?? "pending" },
    }),
    enabled: readPreferred,
    subscribed: readPreferred,
  });
  const lastActiveChat = lastActiveQuery.data?.chat;
  const verifiedChat =
    preferredChatId &&
    lastActiveChat?.id === preferredChatId &&
    (!lastActiveChat?.wakerId || lastActiveChat.wakerId === wakerId)
      ? lastActiveChat
      : undefined;
  const preferredUnavailable = Boolean(
    preferredChatId &&
    !verifiedChat &&
    (lastActiveQuery.isSuccess ||
      (lastActiveQuery.error instanceof ApiError &&
        lastActiveQuery.error.status === 404 &&
        lastActiveQuery.fetchStatus === "idle")),
  );
  useLayoutEffect(() => {
    if (entryActive && preferredUnavailable && preferredChatId)
      clearChatLastActiveIfMatches(preferredChatId);
  }, [entryActive, preferredChatId, preferredUnavailable]);

  const readHistory =
    entryActive &&
    resolveRecent &&
    Boolean(wakerId) &&
    (requestedWakerReady || wakersQuery.isSuccess);
  const chatsQuery = useInfiniteQuery({
    ...listOptions,
    enabled: readHistory,
    subscribed: readHistory,
  });
  const waitingForPreferred = Boolean(
    preferredChatId && !verifiedChat && !preferredUnavailable,
  );
  const rejectedChatId = preferredUnavailable ? preferredChatId : undefined;
  let latestChat;
  if (resolveRecent && !waitingForPreferred && !verifiedChat) {
    for (const page of chatsQuery.data?.pages ?? []) {
      latestChat = page.resources?.find(
        (chat) => chat.id && chat.id !== rejectedChatId,
      );
      if (latestChat) break;
    }
  }
  const resolvedTarget = resolveRecent
    ? resolveChatRecentTarget({
        requestedWakerId,
        lastWakerId,
        lastActive: verifiedChat,
        wakers,
        latestChat,
      })
    : undefined;
  const resolvedChatHref =
    resolvedTarget?.kind === "chat"
      ? chatHref(resolvedTarget.chatId, resolvedTarget.wakerId)
      : "";

  useEffect(() => {
    if (!routeCurrent || !sceneActive || !resolvedChatHref) return;
    navigate(resolvedChatHref, { replace: true });
  }, [navigate, resolvedChatHref, routeCurrent, sceneActive]);

  // 最近对话解析与接纳后的路由只改变参数，保留同一个聊天组件及输入区。
  if (chatId)
    return <ChatPageContent chatId={chatId} presentationScopeKey={scopeKey} />;
  if (!resolveRecent)
    return (
      <ChatPageContent
        resolvedWakerId={wakerId || undefined}
        presentationScopeKey={scopeKey}
      />
    );

  if (resolvedTarget?.kind === "chat") {
    return (
      <ChatPageContent
        chatId={resolvedTarget.chatId}
        resolvedWakerId={resolvedTarget.wakerId}
        presentationScopeKey={scopeKey}
      />
    );
  }

  if (
    waitingForPreferred &&
    lastActiveQuery.isError &&
    lastActiveQuery.fetchStatus === "idle"
  ) {
    return (
      <ChatEntryState
        description={t("entryLoadFailed")}
        actionLabel={t("entryRetry")}
        onAction={() => void lastActiveQuery.refetch()}
      />
    );
  }

  if (wakersQuery.isError && !requestedWakerReady) {
    return (
      <ChatEntryState
        description={t("entryLoadFailed")}
        actionLabel={t("entryRetry")}
        onAction={() => void wakersQuery.refetch()}
      />
    );
  }

  if (
    chatsQuery.isError &&
    (requestedWakerReady || wakersQuery.isSuccess) &&
    Boolean(wakerId) &&
    !latestChat &&
    !waitingForPreferred
  ) {
    return (
      <ChatEntryState
        description={t("entryLoadFailed")}
        actionLabel={t("entryRetry")}
        onAction={() => void chatsQuery.refetch()}
      />
    );
  }

  if (
    (!requestedWakerReady && !wakersQuery.isSuccess) ||
    waitingForPreferred ||
    (Boolean(wakerId) && !latestChat && chatsQuery.isPending)
  ) {
    return (
      <ChatPageContent
        routeTransitioning
        resolvedWakerId={wakerId || undefined}
        presentationScopeKey={scopeKey}
      />
    );
  }

  return (
    <ChatPageContent
      resolvedWakerId={wakerId || undefined}
      presentationScopeKey={scopeKey}
    />
  );
}

function ChatEntryState({
  actionLabel,
  description,
  onAction,
}: {
  actionLabel?: string;
  description: string;
  onAction?: () => void;
}) {
  return (
    <div className="text-muted-foreground type-body bg-surface-scene grid h-full place-items-center px-6 text-center">
      <div className="grid gap-3">
        <p>{description}</p>
        {actionLabel && onAction ? (
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={onAction}
          >
            {actionLabel}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
