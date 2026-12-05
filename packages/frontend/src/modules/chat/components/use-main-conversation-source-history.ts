import { useEffect, useMemo, useState } from "react";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { subscribeChat } from "@/shared/api/events";
import {
  refreshQueryFromEvent,
  trackQueryEventRefresh,
} from "@/shared/api/use-query-events";
import {
  authorizedSourceChat,
  conversationAccessError,
  sourceHistoryOptions,
  type ConversationSubject,
  type SourceInputTrigger,
} from "../api/main-conversation";
import { createChatEventBatcher } from "../runtime/chat-event-batcher";
import { applyChatLiveFrame, ChatLiveTracker } from "../runtime/chat-live";
import {
  mergeAuthoritativeMessages,
  type BotChatMessage,
} from "../runtime/chat-projection";

type DisplayPart = NonNullable<BotChatMessage["displayParts"]>[number];

/** 来源授权查询提供持久基线；进行中的增量沿用聊天流，断线后仍从同一主体读取。 */
export function useMainConversationSourceHistory(
  subject: ConversationSubject,
  workChatId: string,
  active: boolean,
  publicationId?: string,
) {
  const client = useQueryClient();
  const options = useMemo(
    () => sourceHistoryOptions(subject, workChatId, publicationId),
    [subject, workChatId, publicationId],
  );
  const history = useInfiniteQuery({
    ...options,
    enabled: active,
    subscribed: active,
    retry: false,
  });
  const sourcePage = history.data?.pages[0];
  const accessError = conversationAccessError(sourcePage, history.error);
  const chat = authorizedSourceChat(workChatId, sourcePage?.chat, accessError);
  const authorized = Boolean(chat);
  const [live, setLive] = useState<BotChatMessage[]>([]);
  if (accessError && live.length) setLive([]);
  useEffect(() => {
    if (!active || !authorized || publicationId) return;
    const head = () => client.getQueryData(options.queryKey)?.pages[0];
    let tracker = new ChatLiveTracker();
    let closed = false;
    const overlay = new Map<string, BotChatMessage>();
    const batch = createChatEventBatcher(() => setLive([...overlay.values()]));
    const read = () =>
      client.fetchInfiniteQuery({ ...options, staleTime: 0, retry: false });
    const publish = () => {
      const page = head();
      if (!closed && page) {
        for (const row of page.resources ?? []) {
          const current = row.id && overlay.get(row.id);
          if (
            current &&
            row.id &&
            (row.revision ?? 0) >=
              (current.liveRevision ?? current.revision ?? 0)
          )
            overlay.delete(row.id);
        }
        setLive([...overlay.values()]);
      }
    };
    const refresh = trackQueryEventRefresh(
      client,
      options.queryKey,
      read,
      publish,
    );
    const stop = subscribeChat(workChatId, {
      after: head()?.latestSequence,
      isTerminal: () => false,
      reconcileCursor: async (signal) => {
        await refreshQueryFromEvent(client, options.queryKey, read, 0, signal);
        publish();
        tracker = new ChatLiveTracker();
        return head()?.latestSequence;
      },
      onEvent: (event) => {
        if (!event.transient) {
          const row = event.message;
          if (row?.id) {
            // 持久摘要可能先于正文检查点抵达；保留已经显示的更高版本增量。
            const local = overlay.get(row.id);
            const merged = local
              ? mergeAuthoritativeMessages([local], [row])[0]
              : row;
            if (merged) overlay.set(row.id, merged);
          }
          refresh.invalidate();
          return;
        }
        const frame = event.live;
        if (!frame) return;
        const local = overlay.get(frame.messageId);
        const saved = head()?.resources?.find(
          (row) => row.id === frame.messageId,
        );
        const baseline = saved
          ? mergeAuthoritativeMessages(local ? [local] : [], [saved])[0]
          : local;
        const decision = tracker.accept(frame, baseline);
        if (decision === "recover")
          throw new Error("source chat live frame requires reconciliation");
        if (decision === "accept" && baseline) {
          overlay.set(frame.messageId, applyChatLiveFrame(baseline, frame));
          batch.push(event);
        }
      },
    });
    return () => {
      closed = true;
      stop();
      refresh.close();
      batch.close();
    };
  }, [active, authorized, client, options, publicationId, workChatId]);

  const publications = useMemo(() => {
    const byExecution = new Map<string, Map<string, DisplayPart>>();
    for (const page of history.data?.pages.toReversed() ?? []) {
      for (const { id, executionId, content } of page.publishedMessages ?? []) {
        if (!id || !executionId || !content?.trim()) continue;
        let group = byExecution.get(executionId);
        if (!group) {
          group = new Map();
          byExecution.set(executionId, group);
        }
        if (!group.has(id)) group.set(id, { id, type: "text", text: content });
      }
    }
    return new Map(
      Array.from(byExecution, ([id, group]) => [id, [...group.values()]]),
    );
  }, [history.data]);
  const inputTriggers = useMemo(() => {
    const bySource = new Map<string, SourceInputTrigger>();
    if (!authorized) return bySource;
    for (const page of history.data?.pages.toReversed() ?? []) {
      for (const trigger of page.inputTriggers ?? []) {
        if (trigger.sourceMessageId)
          bySource.set(trigger.sourceMessageId, trigger);
      }
    }
    return bySource;
  }, [authorized, history.data]);
  const messages = useMemo(() => {
    if (!authorized || !history.data) return [];
    const native = mergeAuthoritativeMessages(
      live,
      history.data.pages.toReversed().flatMap((page) => page.resources ?? []),
    );
    return native.map((message) => {
      if (message.role === "user" && message.id && !message.content?.trim()) {
        const preview = inputTriggers.get(message.id)?.preview;
        if (preview) return { ...message, content: preview };
      }
      if (
        message.role !== "assistant" ||
        message.question ||
        message.inherited ||
        !message.executionId
      )
        return message;
      const publishedResultParts = publications.get(message.executionId);
      return publishedResultParts
        ? { ...message, publishedResultParts }
        : message;
    });
  }, [authorized, history.data, inputTriggers, live, publications]);
  return {
    history,
    accessError,
    messages,
    chat,
    inputTriggers,
    privateContinuation: sourcePage?.privateContinuation === true,
    privatePendingInputs: sourcePage?.pendingInputs,
  };
}
