import { useCallback, useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { listWorkTicketsOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import type { ListWorkTicketsResponse } from "@/shared/api/generated/types.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";

export type WorkTicket = NonNullable<ListWorkTicketsResponse[number]["ticket"]>;
export type WorkTicketOrigin = {
  originKind: "chat" | "main";
  originId: string;
};

const messageLimit = 100;

/** 按现有历史页批读消息关联。流式正文更新不改变已加载消息的查询身份。 */
export function useWorkTickets(
  origin: WorkTicketOrigin | undefined,
  pages: readonly (readonly string[])[],
  active: boolean,
) {
  const originKind = origin?.originKind;
  const originId = origin?.originId;
  const batches = useMemo(() => {
    if (originKind === undefined || originId === undefined) return [];
    return pages.flatMap((ids) => {
      const messages = [...new Set(ids)].sort();
      const batches = [];
      for (let start = 0; start < messages.length; start += messageLimit) {
        const messageIds = messages.slice(start, start + messageLimit);
        batches.push({
          messageIds,
          options: listWorkTicketsOptions(
            withLocalErrorSurface({
              query: {
                originKind,
                originId,
                messageId: messageIds,
              },
            }),
          ),
        });
      }
      return batches;
    });
  }, [originKind, originId, pages]);
  const queries = useMemo(
    () => batches.map(({ options }) => ({ ...options, enabled: active })),
    [active, batches],
  );
  const combine = useCallback(
    (results: UseQueryResult<ListWorkTicketsResponse, unknown>[]) => {
      const byMessage = new Map<string, WorkTicket>();
      const checkedMessages = new Set<string>();
      for (const [index, result] of results.entries()) {
        if (result.isSuccess)
          for (const id of batches[index]?.messageIds ?? [])
            checkedMessages.add(id);
        for (const { messageId, ticket } of result.data ?? []) {
          if (messageId && ticket) byMessage.set(messageId, ticket);
        }
      }
      const failed = results.filter((result) => result.isError);
      const loadError = failed[0]
        ? {
            error: failed[0].error,
            pending: failed.some(({ isFetching }) => isFetching),
            onRetry: () =>
              void Promise.all(failed.map((result) => result.refetch())),
          }
        : undefined;
      return { byMessage, checkedMessages, loadError };
    },
    [batches],
  );
  const tickets = useQueries({ queries, combine });
  useQueryEvents({
    topic: "work-tickets",
    resource: { kind: originKind ?? "chat", id: originId },
    eventTypes: ["work-tickets.changed"],
    queryKeys: queries.map(({ queryKey }) => queryKey),
    active,
    enabled: queries.length > 0,
  });
  return tickets;
}
