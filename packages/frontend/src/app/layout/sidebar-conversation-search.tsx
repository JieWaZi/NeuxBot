import { MessagesSquare, UsersRound, X } from "lucide-react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { TeamAvatarStack } from "@/modules/team";
import { listWorkTicketActivityOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { captureChatOpenIntent } from "@/shared/api/chat-reading";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { chatHref } from "@/shared/lib/chat-navigation";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { StaticAvatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/shared/ui/dialog";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import { SearchField } from "@/shared/ui/search-field";
import { Skeleton } from "@/shared/ui/skeleton";
import type { ChatSceneOwner } from "@/shared/workspace/app-scene-model";
import type { NavigationEntity } from "./entity-navigation";
import { isPlainLinkClick } from "./immediate-route-navigation";
import { sidebarOwnsWork, sidebarWorkHref } from "./sidebar-work-tree";
import { useSidebarConversationHistory } from "./use-sidebar-task-history";
import { useChatPanelNavigation } from "./use-chat-panel-navigation";

const ownerBatchSize = 6;
const resultClass =
  "focus-visible:ring-ring hover:bg-action-quiet-hover focus-visible:bg-action-quiet-hover type-body flex min-h-control-md w-full min-w-0 items-center gap-2.5 rounded-control px-3 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset";

type SearchResult = {
  title: string;
  href: string;
  chatId?: string;
  runtimeId?: string;
  time?: number;
};

type OwnerPagination = {
  hasMore: boolean;
  pending: boolean;
  error?: unknown;
  onLoadMore: () => void;
};

function ownerName(owner: NavigationEntity) {
  return owner.kind === "waker" ? owner.waker.name : owner.team.channel?.name;
}

function useSessionMatches(owners: NavigationEntity[], query: string) {
  const histories = useSidebarConversationHistory(owners, query || undefined);
  const workQueries = useQueries({
    queries: (query ? owners : []).map(({ kind, id }) =>
      listWorkTicketActivityOptions(
        withLocalErrorSurface({
          query: { subjectType: kind, subjectId: id },
        }),
      ),
    ),
  });
  const results: SearchResult[] = [];
  for (const history of histories) {
    for (const { resources } of history.result.data?.pages ?? []) {
      for (const chat of resources ?? []) {
        if (!chat.id) continue;
        results.push({
          title: chat.title ?? "",
          href:
            chat.teamConversation && chat.teamId
              ? mainConversationHref({
                  kind: "team",
                  id: chat.teamId,
                  conversationId: chat.id,
                })
              : chatHref(chat.id, chat.wakerId ?? "", chat.teamId),
          chatId: chat.teamConversation ? undefined : chat.id,
          runtimeId: chat.lastRuntimeId,
          time: chat.updatedAt,
        });
      }
    }
  }
  const normalizedQuery = query.toLocaleLowerCase();
  workQueries.forEach(({ data }, index) => {
    const owner = owners[index];
    if (!owner) return;
    for (const row of data ?? []) {
      const href = sidebarWorkHref(row);
      if (
        !href ||
        !sidebarOwnsWork(row, owner.kind, owner.id) ||
        !row.title?.toLocaleLowerCase().includes(normalizedQuery)
      )
        continue;
      results.push({
        title: row.title,
        href,
        runtimeId: row.runtimeId,
        time: row.createdAt,
      });
    }
  });
  const sessions = histories.map(({ result }) => result);
  const queries = [...sessions, ...workQueries];
  const errors = queries.filter((result) => result.isLoadingError);
  const nextPages = sessions.filter((result) => result.hasNextPage);
  const nextPageErrors = nextPages.filter(
    (result) => result.isFetchNextPageError,
  );
  return {
    results: [
      ...new Map(
        results
          .toSorted((a, b) => (b.time ?? 0) - (a.time ?? 0))
          .map((result) => [result.href, result] as const),
      ).values(),
    ],
    pending: queries.some((result) => result.isPending),
    failed: errors.length > 0,
    hasMore: nextPages.length > 0,
    loadingMore: nextPages.some((result) => result.isFetching),
    failedMore: nextPageErrors.length > 0,
    loadMore: () => {
      for (const result of nextPageErrors.length ? nextPageErrors : nextPages) {
        if (!result.isFetching)
          void result.fetchNextPage({ cancelRefetch: false });
      }
    },
    retry: () => {
      for (const result of errors) void result.refetch();
    },
  };
}

export function SidebarConversationSearch({
  open,
  onOpenChange,
  owners,
  ownerPagination,
  currentOwner,
  onSelectOwner,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  owners: NavigationEntity[];
  ownerPagination?: OwnerPagination;
  currentOwner?: NavigationEntity;
  onSelectOwner: (owner: ChatSceneOwner) => void;
  restoreFocus: (restore: boolean) => void;
}) {
  const { t } = useTranslation("common");
  const navigated = useRef(false);
  const label = t("partnerNavigation.sidebarSearch");
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title={label}
        layout="search"
        aria-describedby={undefined}
        onOpenAutoFocus={() => {
          navigated.current = false;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          restoreFocus(!navigated.current);
        }}
        onEscapeKeyDown={(event) => {
          if (event.isComposing) event.preventDefault();
        }}
        onKeyDown={(event) => {
          if (event.defaultPrevented || event.nativeEvent.isComposing) return;
          if (!["Enter", "ArrowDown", "ArrowUp"].includes(event.key)) return;
          const input = event.currentTarget.querySelector("input");
          const fromInput = event.target === input;
          const rows = Array.from(
            event.currentTarget.querySelectorAll<HTMLElement>(
              "[data-conversation-search-result]",
            ),
          );
          if (event.key === "Enter" && fromInput && rows.length) {
            event.preventDefault();
            rows[0]?.click();
          }
          if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
          const index = rows.findIndex((row) => row === document.activeElement);
          if (!fromInput && index === -1) return;
          event.preventDefault();
          const next = event.key === "ArrowDown" ? index + 1 : index - 1;
          if (next < 0) input?.focus();
          else rows[Math.min(next, rows.length - 1)]?.focus();
        }}
      >
        <SearchBody
          owners={owners}
          ownerPagination={ownerPagination}
          currentOwner={currentOwner}
          onSelectOwner={onSelectOwner}
          onNavigate={() => {
            navigated.current = true;
            onOpenChange(false);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}

function SearchBody({
  owners,
  ownerPagination,
  currentOwner,
  onSelectOwner,
  onNavigate,
}: {
  owners: NavigationEntity[];
  ownerPagination?: OwnerPagination;
  currentOwner?: NavigationEntity;
  onSelectOwner: (owner: ChatSceneOwner) => void;
  onNavigate: () => void;
}) {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const { openChatLink } = useChatPanelNavigation();
  const [term, setTerm] = useState("");
  const [settled, setSettled] = useState("");
  const [batch, setBatch] = useState({ query: "", size: ownerBatchSize });
  const query = term.trim();
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(query), 180);
    return () => window.clearTimeout(timer);
  }, [query]);
  const matchingOwners = owners.filter((owner) => {
    const description =
      owner.kind === "waker" ? owner.waker.roleName : undefined;
    return [ownerName(owner), description].some((value) =>
      value?.toLocaleLowerCase().includes(query.toLocaleLowerCase()),
    );
  });
  const ordered = [
    ...new Map(
      [
        ...matchingOwners,
        ...(currentOwner ? [currentOwner] : []),
        ...owners,
      ].map((owner) => [owner.key, owner] as const),
    ).values(),
  ];
  const ownerLimit = batch.query === query ? batch.size : ownerBatchSize;
  const querying = !query || query === settled;
  const candidates = query ? ordered.slice(0, ownerLimit) : owners;
  const matches = useSessionMatches(querying ? candidates : [], query);
  const moreOwners = querying && Boolean(query) && ordered.length > ownerLimit;
  // 各主体已有独立搜索接口，按批次查询并即时合并返回的结果。
  useEffect(() => {
    if (!moreOwners || matches.pending) return;
    const timer = window.setTimeout(() => {
      setBatch({ query, size: ownerLimit + ownerBatchSize });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [matches.pending, ownerLimit, moreOwners, query]);
  const pending = !querying || matches.pending || moreOwners;
  const hasResults =
    matches.results.length > 0 || (Boolean(query) && matchingOwners.length > 0);
  const canLoadMore = matches.hasMore || ownerPagination?.hasMore;
  const loadingMore = matches.loadingMore || ownerPagination?.pending;
  const failedMore = matches.failedMore || Boolean(ownerPagination?.error);
  return (
    <>
      <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-2">
        <SearchField
          aria-label={t("partnerNavigation.sidebarSearch")}
          clearLabel={t("partnerNavigation.clearSidebarSearch")}
          placeholder={t("partnerNavigation.searchEverything")}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          maxLength={120}
          size="md"
          containerClassName="min-w-0 flex-1"
        />
        <DialogClose asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("partnerNavigation.closeSidebarSearch")}
          >
            <X strokeWidth={1.5} aria-hidden="true" />
          </Button>
        </DialogClose>
      </div>
      <div
        role="region"
        aria-label={t("partnerNavigation.sidebarSearchResults")}
        className="scrollbar-hidden min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain p-2"
      >
        {query &&
          matchingOwners.map((owner) => {
            const name =
              ownerName(owner)?.trim() ||
              t(
                owner.kind === "waker"
                  ? "partnerNavigation.partner"
                  : "partnerNavigation.team",
              );
            const members =
              owner.kind === "team" ? (owner.team.members ?? []) : [];
            const href = mainConversationHref(owner);
            return (
              <Link
                key={owner.key}
                to={href}
                className={resultClass}
                data-conversation-search-result
                onClick={(event) => {
                  if (!isPlainLinkClick(event)) return;
                  event.preventDefault();
                  onNavigate();
                  onSelectOwner(owner);
                }}
              >
                {owner.kind === "waker" ? (
                  <StaticAvatar
                    name={name}
                    src={owner.waker.avatar}
                    size="xs"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="size-avatar-xs grid shrink-0 place-items-center"
                  >
                    {members.some((member) => member.waker?.id) ? (
                      <TeamAvatarStack
                        animated={false}
                        members={members}
                        size="xs"
                      />
                    ) : (
                      <UsersRound className="size-icon-md" strokeWidth={1.5} />
                    )}
                  </span>
                )}
                <span className="truncate">{name}</span>
              </Link>
            );
          })}
        {matches.results.map((result) => (
          <Link
            key={result.href}
            to={result.href}
            className={resultClass}
            data-conversation-search-result
            onClick={(event) =>
              openChatLink(event, result.href, () => {
                onNavigate();
                return result.chatId
                  ? captureChatOpenIntent(queryClient, result.chatId)
                  : undefined;
              })
            }
          >
            <span
              aria-hidden="true"
              className="size-avatar-xs grid shrink-0 place-items-center"
            >
              {result.runtimeId ? (
                <RuntimeCliIcon
                  runtimeId={result.runtimeId}
                  size={14}
                  className="size-icon-sm"
                />
              ) : (
                <MessagesSquare className="size-icon-sm" strokeWidth={1.5} />
              )}
            </span>
            <span className="min-w-0 flex-1 truncate">
              {result.title || t("chatNavigation.unnamedChat")}
            </span>
          </Link>
        ))}
        {matches.failed && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={matches.retry}
          >
            {t("partnerNavigation.retrySidebarSearch")}
          </Button>
        )}
        {!pending && canLoadMore && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={loadingMore}
            onClick={() => {
              if (!failedMore || matches.failedMore) matches.loadMore();
              if (
                ownerPagination?.hasMore &&
                (!failedMore || ownerPagination.error)
              )
                ownerPagination.onLoadMore();
            }}
          >
            {t(
              loadingMore
                ? "resourceSelection.loadingMore"
                : failedMore
                  ? "partnerNavigation.retrySidebarSearch"
                  : "resourceSelection.loadMore",
            )}
          </Button>
        )}
        {pending && !hasResults ? (
          <div
            role="status"
            aria-busy="true"
            aria-label={t("partnerNavigation.loadingChats")}
            className="space-y-2 p-2"
          >
            <Skeleton className="h-control-md" />
            <Skeleton className="h-control-md" />
            <Skeleton className="h-control-md" />
          </div>
        ) : !pending && !matches.failed && !hasResults && !canLoadMore ? (
          <p
            role="status"
            className="type-caption text-content-muted px-3 py-2"
          >
            {t(
              query
                ? "partnerNavigation.noSearchResults"
                : "partnerNavigation.noChats",
            )}
          </p>
        ) : null}
      </div>
    </>
  );
}
