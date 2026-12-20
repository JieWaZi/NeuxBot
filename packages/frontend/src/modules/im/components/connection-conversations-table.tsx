import { useMemo, useState, type ReactNode } from "react";
import { StatusPill } from "@/shared/ui/status-pill";
import {
  SettingsCard,
  SettingsGroup,
  SettingsEmptyState,
} from "@/modules/settings";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Skeleton } from "@/shared/ui/skeleton";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { chatHref } from "@/shared/lib/chat-navigation";
import { Button } from "@/shared/ui/button";
import { Pagination } from "@/shared/ui/pagination";
import { useIMConversations } from "../queries";
import type { IMBinding } from "../types";

export function ConnectionConversationsTable({
  connectionId,
  bindings,
  chatLabel,
  ready,
  sourceError,
  onRetrySource,
  trailing,
}: {
  connectionId: string;
  bindings: IMBinding[];
  chatLabel: (binding: IMBinding) => string;
  ready: boolean;
  sourceError?: unknown;
  onRetrySource: () => void;
  trailing?: ReactNode;
}) {
  const { t, i18n } = useTranslation("im");
  const [requestedPage, setRequestedPage] = useState(1);
  const { bindingIds, bindingsById, bindingOrder } = useMemo(() => {
    const ids = bindings.flatMap((binding) => binding.id || []);
    return {
      bindingIds: ids,
      bindingsById: new Map(bindings.map((binding) => [binding.id, binding])),
      bindingOrder: new Map(ids.map((id, index) => [id, index])),
    };
  }, [bindings]);
  const query = useIMConversations(connectionId, bindingIds, ready);
  const pageSize = 10;
  const rows = useMemo(
    () =>
      [...(query.data ?? [])].sort(
        (left, right) =>
          (right.conversation.createdAt ?? 0) -
            (left.conversation.createdAt ?? 0) ||
          (bindingOrder.get(left.bindingId) ?? 0) -
            (bindingOrder.get(right.bindingId) ?? 0),
      ),
    [bindingOrder, query.data],
  );
  const showChatSource = bindings.length > 1;
  const page = Math.min(
    requestedPage,
    Math.max(1, Math.ceil(rows.length / pageSize)),
  );
  return (
    <SettingsGroup title={t("conversations")} trailing={trailing}>
      <SettingsCard>
        {sourceError || query.isError ? (
          <div className="px-4 py-3">
            <p role="alert" className="text-destructive type-body">
              {localApiErrorMessage(
                sourceError || query.error,
                t("common:detailState.failed"),
              )}
            </p>
            <Button
              size="settings"
              variant="settings-outline"
              onClick={() =>
                sourceError ? onRetrySource() : void query.refetch()
              }
            >
              {t("reload")}
            </Button>
          </div>
        ) : null}
        {rows.length ? (
          <ul aria-label={t("conversations")}>
            {rows
              .slice((page - 1) * pageSize, page * pageSize)
              .map(({ conversation, bindingId }) => ({
                conversation,
                binding: bindingsById.get(bindingId),
              }))
              .map(({ conversation, binding: item }) => (
                <li key={conversation.id} className="ui-sg-row">
                  <div className="ui-sg-label">
                    <b className="flex flex-wrap items-center gap-2">
                      <span className="wrap-anywhere">
                        {conversation.title || t("conversationTitle")}
                      </span>
                      {conversation.id &&
                      item?.activeLinkId === conversation.id ? (
                        <span role="status">
                          <StatusPill tone="connected">
                            {t("currentConversation")}
                          </StatusPill>
                        </span>
                      ) : null}
                    </b>
                    <small>
                      {[
                        item &&
                          (showChatSource
                            ? chatLabel(item)
                            : item.name !== item.externalChatId
                              ? item.name
                              : undefined),
                        conversation.createdAt
                          ? new Intl.DateTimeFormat(i18n.resolvedLanguage, {
                              dateStyle: "medium",
                              timeStyle: "short",
                            }).format(new Date(conversation.createdAt))
                          : "—",
                        t("conversationTurns", {
                          count: conversation.turnCount ?? 0,
                        }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </small>
                  </div>
                  {conversation.chatId ? (
                    <Button asChild size="settings" variant="settings-outline">
                      <Link
                        to={
                          conversation.threadId && conversation.channelId
                            ? `/teams/${conversation.channelId}/threads/${conversation.threadId}`
                            : conversation.channelId
                              ? chatHref(
                                  conversation.chatId,
                                  "",
                                  conversation.channelId,
                                )
                              : `/chats/${conversation.chatId}`
                        }
                      >
                        {t("openWork")}
                      </Link>
                    </Button>
                  ) : null}
                </li>
              ))}
          </ul>
        ) : sourceError || query.isError ? null : query.isPending || !ready ? (
          <div
            role="status"
            aria-busy="true"
            aria-label={t("loading")}
            className="grid gap-3 px-4 py-3"
          >
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-2/3" />
          </div>
        ) : (
          <SettingsEmptyState
            kind="conversations"
            title={t("noConversations")}
            description={t(
              bindings.length > 0 &&
                !bindings.some(
                  (binding) => binding.id && binding.state === "approved",
                )
                ? "empty.approveFirst"
                : "empty.history",
            )}
          />
        )}
        {rows.length ? (
          <div className="min-w-0 overflow-x-auto px-4 py-3">
            <Pagination
              page={page}
              pageSize={pageSize}
              totalItems={rows.length}
              onPageChange={setRequestedPage}
              labels={{
                navigation: t("pagination"),
                previous: t("previous"),
                next: t("next"),
                page: (value) => t("pageNumber", { page: value }),
                pageSize: (value) => t("pageSize", { count: value }),
                pageSizeSelection: t("pageSizeSelection"),
                total: (value) => t("conversationCount", { count: value }),
              }}
            />
          </div>
        ) : null}
      </SettingsCard>
    </SettingsGroup>
  );
}
