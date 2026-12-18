import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import { listAutomaticTaskAttentionQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  listAutomaticTaskAttention,
  resolveApproval,
  resolveElicitation,
} from "@/shared/api/generated/sdk.gen";
import type { ListAutomaticTaskAttentionResponse } from "@/shared/api/generated/types.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import {
  refreshQueryFromEvent,
  useQueryEvents,
} from "@/shared/api/use-query-events";
import { QueryRefreshError } from "@/shared/ui/query-state";
import { conversationAccessError } from "../api/main-conversation";
import { chatHref } from "@/shared/lib/chat-navigation";
import {
  conversationKeyOf,
  useChatInvocationGuard,
} from "../model/conversation-identity";
import { useChatInteractions } from "../model/use-conversation-interactions";
import { isLegacyMCPApproval } from "./chat-elicitation-card";
import {
  ChatQuestionRow,
  ChatTimelineInteractions,
} from "./chat-timeline-interactions";

type ActiveChat = NonNullable<
  ListAutomaticTaskAttentionResponse["activeChats"]
>[number];

/** 自动运行沿原 Chat 处理审批。这里只展示明确向当前伙伴主会话回报的运行。 */
export function MainConversationAutomaticApprovals({
  wakerId,
  mainSourceIds,
}: {
  wakerId: string;
  mainSourceIds: ReadonlySet<string | undefined>;
}) {
  const options = withLocalErrorSurface({
    path: { wakerId },
    query: { mainConversation: true },
  });
  const queryKey = listAutomaticTaskAttentionQueryKey(options);
  const client = useQueryClient();
  const { t } = useTranslation("chat");
  const query = useQuery({
    queryKey,
    refetchOnMount: "always",
    queryFn: async ({ signal }) => {
      try {
        const { data } = await listAutomaticTaskAttention({
          ...options,
          signal,
          throwOnError: true,
        });
        return data;
      } catch (error) {
        // 撤权后清空原审批，后续暂时性错误也不能恢复旧请求。
        if (!signal.aborted && conversationAccessError(undefined, error)) {
          client.setQueryData(queryKey, { runs: [], activeChats: [] });
        }
        throw error;
      }
    },
  });
  useQueryEvents({
    topic: "automatic-tasks",
    resource: { kind: "waker", id: wakerId },
    queryKeys: [queryKey],
    authority: true,
  });
  const failure = query.isError && (
    <QueryRefreshError
      error={query.error}
      pending={query.isFetching}
      onRetry={() => void query.refetch()}
    />
  );
  if (!query.data || !query.isFetchedAfterMount) return failure;
  const chats = new Map(query.data.activeChats?.map((chat) => [chat.id, chat]));
  const approvals = (query.data.runs ?? []).map((run) => {
    if (
      !run.chatId ||
      !run.executionId ||
      run.wakerId !== wakerId ||
      run.configuration?.channelId ||
      run.configuration?.reportDestination !== "main_conversation" ||
      mainSourceIds.has(run.chatId)
    )
      return null;
    const chat = chats.get(run.chatId);
    if (chat?.wakerId !== wakerId || chat.activeExecutionId !== run.executionId)
      return null;
    const legacy = chat.pendingElicitations?.[0];
    const requestId =
      chat.pendingApprovals?.[0]?.approvalId ??
      (legacy && isLegacyMCPApproval(legacy)
        ? legacy.elicitationId
        : undefined);
    if (!requestId) return null;
    return (
      <AutomaticApproval
        key={`${run.chatId}:${run.executionId}`}
        chatId={run.chatId}
        chat={chat}
        href={`${chatHref(run.chatId, wakerId)}&request=${encodeURIComponent(requestId)}`}
        label={run.configuration.name || chat.title || t("waitingApproval")}
        onSettled={() =>
          void refreshQueryFromEvent(client, queryKey).catch(() => {})
        }
      />
    );
  });
  return (
    <>
      {failure}
      {approvals}
    </>
  );
}

function AutomaticApproval({
  chatId,
  chat,
  href,
  label,
  onSettled,
}: {
  chatId: string;
  chat: ActiveChat;
  href: string;
  label: string;
  onSettled: () => void;
}) {
  const queueKey = JSON.stringify([
    "automatic-approval",
    chatId,
    chat.activeExecutionId,
  ]);
  const conversationKey = conversationKeyOf(queueKey, chatId);
  const guard = useChatInvocationGuard(conversationKey);
  const legacy = chat.pendingElicitations?.[0];
  const pendingApprovals = chat.pendingApprovals ?? [];
  const pendingElicitations =
    legacy && isLegacyMCPApproval(legacy) ? [legacy] : [];
  const interactions = useChatInteractions({
    chatId,
    queueKey,
    conversationKey,
    guard,
    pendingApprovals,
    pendingElicitations,
    resolveApproval: (chatId, approvalId, optionId) =>
      resolveApproval(
        withLocalErrorSurface({
          path: { chatId, approvalId },
          body: { optionId },
          throwOnError: true,
        }),
      ),
    resolveElicitation: (chatId, elicitationId, content, declined) =>
      resolveElicitation(
        withLocalErrorSurface({
          path: { chatId, elicitationId },
          body: { content, declined },
          throwOnError: true,
        }),
      ),
    onSettled,
  });
  return (
    <ChatQuestionRow>
      <div className="space-y-1">
        <Link
          className="text-link type-ui wrap-anywhere hover:underline"
          to={href}
        >
          {label}
        </Link>
        <ChatTimelineInteractions
          embedded
          pendingApprovals={pendingApprovals}
          pendingElicitations={
            pendingApprovals.length ? [] : pendingElicitations
          }
          approvalSubmissionState={interactions.approvalSubmissionState}
          elicitationSubmissionState={interactions.elicitationSubmissionState}
          onResolveApproval={interactions.resolveApprovalChoice}
          onResolveElicitation={interactions.resolveElicitationChoice}
          interactionErrorScope={`chat:${chatId}`}
        />
      </div>
    </ChatQuestionRow>
  );
}
