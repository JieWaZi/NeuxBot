import {
  useQueries,
  useQuery,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useMemo } from "react";
import { listWorkTicketActivityOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import type {
  GetMainConversationResponse,
  ListWorkTicketActivityResponse,
} from "@/shared/api/generated/types.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import type { ConversationSubject } from "./main-conversation";

export type WorkTicketActivity = ListWorkTicketActivityResponse[number];

function collectActivity(
  results: UseQueryResult<ListWorkTicketActivityResponse, unknown>[],
) {
  return results.map(({ data }) => data);
}

/** 发起方与收件方按各自获授权的主会话读取同一工单事实，不在视图层推断执行状态。 */
export function useWorkTicketActivity(
  subjectType: ConversationSubject["subjectType"],
  subjectId?: string,
  active = true,
  selection?: { conversationId?: string; ticketId?: string; sidebar?: boolean },
) {
  const enabled = Boolean(subjectId);
  const options = listWorkTicketActivityOptions(
    withLocalErrorSurface({
      query: { subjectType, subjectId: subjectId ?? "", ...selection },
    }),
  );
  const result = useQuery({ ...options, enabled: enabled && active });
  useQueryEvents({
    topic: "main-conversations",
    resource: { kind: subjectType, id: subjectId },
    eventTypes: ["main-conversations.changed"],
    queryKeys: [options.queryKey],
    active,
    enabled,
  });
  return result;
}

/** 已加载的公开历史按原交办查询，侧栏的近期活动窗口不影响旧消息。 */
export function useMainConversationDelegations(
  subject: ConversationSubject,
  pages: readonly GetMainConversationResponse[],
  active: boolean,
) {
  const { queries, queryKeys } = useMemo(() => {
    const queries = pages.flatMap(({ messages }) => {
      const ids = (messages ?? []).flatMap((row) =>
        row.role === "user" && row.id ? [row.id] : [],
      );
      if (!ids.length) return [];
      return [
        {
          ...listWorkTicketActivityOptions(
            withLocalErrorSurface({
              query: { ...subject, rootMessageId: [...new Set(ids)].sort() },
            }),
          ),
          enabled: active,
        },
      ];
    });
    return { queries, queryKeys: queries.map(({ queryKey }) => queryKey) };
  }, [active, pages, subject]);
  const results = useQueries({
    queries,
    combine: collectActivity,
  });
  useQueryEvents({
    topic: "main-conversations",
    resource: { kind: subject.subjectType, id: subject.subjectId },
    eventTypes: ["main-conversations.changed"],
    queryKeys,
    active,
    enabled: queries.length > 0,
  });

  const sender =
    subject.subjectType === "waker" ? subject.subjectId : undefined;
  return useMemo(() => {
    const byMessage = new Map<string, WorkTicketActivity[]>();
    const seen = new Set<string>();
    for (const result of results) {
      for (const row of result ?? []) {
        if (
          row.received ||
          !row.parentTicketId ||
          !row.sourceMessageId ||
          !row.ticketId ||
          (sender && row.senderWakerId && row.senderWakerId !== sender) ||
          seen.has(row.ticketId)
        )
          continue;
        seen.add(row.ticketId);
        const current = byMessage.get(row.sourceMessageId);
        if (current) current.push(row);
        else byMessage.set(row.sourceMessageId, [row]);
      }
    }
    return byMessage;
  }, [results, sender]);
}
