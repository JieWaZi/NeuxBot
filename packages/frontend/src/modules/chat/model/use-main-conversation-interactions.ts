import { conversationKeyParts } from "@/shared/lib/main-conversation-navigation";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import type { GetMainConversationSourceResponse } from "@/shared/api/generated/types.gen";
import {
  conversationAccessError,
  sourceScopeOptions,
  type ConversationSubject,
} from "../api/main-conversation";
import {
  mainConversationWorkRequest,
  type MainConversationWork,
} from "./main-conversation-message-group";
import {
  conversationKeyOf,
  useChatInvocationGuard,
} from "./conversation-identity";
import { mainConversationSourceRequests } from "./main-conversation-source-requests";
import {
  useChatInteractions,
  type ChatRequestSource,
} from "./use-conversation-interactions";

const emptyRequests: ChatRequestSource = {
  pendingApprovals: [],
  pendingElicitations: [],
  onSettled: () => {},
  resolveApproval: async () => {},
  resolveElicitation: async () => {},
};

export type MainConversationRequestSnapshot = {
  chat?: GetMainConversationSourceResponse["chat"];
  error: unknown;
  fetching: boolean;
  retry: () => void;
};

/** 同一工作快照服务审批和问答，操作始终核对当前执行。 */
export function useMainConversationRequestSnapshots(
  subject: ConversationSubject,
  work: readonly MainConversationWork[] | undefined,
  active: boolean,
) {
  const sources = (work ?? []).filter(
    (entry) =>
      entry.workChatId &&
      entry.executionId &&
      mainConversationWorkRequest(entry),
  );
  const snapshots = useQueries({
    queries: sources.map(({ workChatId }) => ({
      ...sourceScopeOptions(subject, workChatId ?? ""),
      enabled: active,
      staleTime: 0,
      retry: false,
    })),
  });
  const bySource = new Map<string, MainConversationRequestSnapshot>();
  for (const [index, snapshot] of snapshots.entries()) {
    const source = sources[index];
    if (!source?.workChatId) continue;
    const error =
      conversationAccessError(snapshot.data, snapshot.error) ?? snapshot.error;
    const chat =
      active &&
      !error &&
      snapshot.isSuccess &&
      snapshot.isFetchedAfterMount &&
      snapshot.data?.id === source.workChatId &&
      snapshot.data?.activeExecutionId === source.executionId
        ? snapshot.data
        : undefined;
    bySource.set(source.workChatId, {
      chat,
      error,
      fetching: snapshot.isFetching,
      retry: () => void snapshot.refetch(),
    });
  }
  return bySource;
}

/** 两个主会话入口都向同一经核验的工作提交请求。 */
export function useMainConversationInteractions(
  subject: ConversationSubject,
  workChatId: string,
  chat: GetMainConversationSourceResponse["chat"] | undefined,
  active: boolean,
) {
  const client = useQueryClient();
  const requests =
    active && chat?.id === workChatId
      ? mainConversationSourceRequests(client, subject, workChatId, chat)
      : emptyRequests;
  const queueKey = JSON.stringify([
    "main-conversation-source",
    ...conversationKeyParts(subject),
    workChatId,
  ]);
  const conversationKey = conversationKeyOf(queueKey, requests.chatId);
  const guard = useChatInvocationGuard(conversationKey);
  const {
    approvalSubmissionState,
    elicitationSubmissionState,
    resolveApprovalChoice,
    resolveElicitationChoice,
  } = useChatInteractions({ ...requests, conversationKey, guard, queueKey });

  return {
    pendingApprovals: requests.pendingApprovals,
    pendingElicitations: requests.pendingElicitations,
    approvalSubmissionState,
    elicitationSubmissionState,
    onResolveApproval: resolveApprovalChoice,
    onResolveElicitation: resolveElicitationChoice,
  };
}
