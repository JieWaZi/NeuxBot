import { MessagesSquare, UsersRound } from "lucide-react";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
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
import {
  CommandMenu,
  type Command,
  type CommandGroup,
} from "@/shared/ui/command-menu";

import { Skeleton } from "@/shared/ui/skeleton";
import type { ChatSceneOwner } from "@/shared/workspace/app-scene-model";
import type { NavigationEntity } from "./entity-navigation";
import { isPlainLinkClick } from "./immediate-route-navigation";
import { sidebarOwnsWork, sidebarWorkHref } from "./sidebar-work-tree";
import { useSidebarConversationHistory } from "./use-sidebar-task-history";
import { useChatPanelNavigation } from "./use-chat-panel-navigation";

const ownerBatchSize = 6;
const taskLimit = 5;
type SearchResult = {
  title: string;
  owner?: string;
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
  const names = new Map(owners.map((owner) => [owner.key, ownerName(owner)]));
  for (const history of histories) {
    for (const { resources } of history.result.data?.pages ?? []) {
      for (const chat of resources ?? []) {
        if (!chat.id) continue;
        results.push({
          owner: names.get(history.key),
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
        owner: ownerName(owner),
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
    ].slice(0, taskLimit),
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
  const tasks: CommandGroup = {
    id: "suggestions",
    label: t("partnerNavigation.searchTasks"),
    commands: matches.results.map((result) => ({
      id: result.href,
      to: result.href,
      label: result.title || t("chatNavigation.unnamedChat"),
      hint: result.owner,
      logo: result.runtimeId ? (
        <RuntimeCliIcon runtimeId={result.runtimeId} size={14} />
      ) : (
        <MessagesSquare strokeWidth={1.5} />
      ),
      onClick: (event) =>
        openChatLink(event, result.href, () => {
          onNavigate();
          return result.chatId
            ? captureChatOpenIntent(queryClient, result.chatId)
            : undefined;
        }),
    })),
  };
  const partners: CommandGroup = {
    id: "partners",
    label: t("partnerNavigation.filterPartners"),
    commands: [],
  };
  const teams: CommandGroup = {
    id: "teams",
    label: t("partnerNavigation.filterTeams"),
    commands: [],
  };
  for (const owner of matchingOwners) {
    const name =
      ownerName(owner)?.trim() ||
      t(
        owner.kind === "waker"
          ? "partnerNavigation.partner"
          : "partnerNavigation.team",
      );
    const members = owner.kind === "team" ? (owner.team.members ?? []) : [];
    const command: Command = {
      id: owner.key,
      to: mainConversationHref(owner),
      label: name,
      hint: owner.kind === "waker" ? owner.waker.roleName : undefined,
      icon:
        owner.kind === "waker" ? (
          <StaticAvatar name={name} src={owner.waker.avatar} size="xs" />
        ) : members.some((member) => member.waker?.id) ? (
          <TeamAvatarStack animated={false} members={members} size="xs" />
        ) : (
          <UsersRound className="size-icon-md" strokeWidth={1.5} />
        ),
      onClick: (event) => {
        if (!isPlainLinkClick(event)) return;
        event.preventDefault();
        onNavigate();
        onSelectOwner(owner);
      },
    };
    (owner.kind === "waker" ? partners : teams).commands.push(command);
  }
  const groups = query ? [partners, teams, tasks] : [tasks, partners, teams];
  const hasResults = groups.some((group) => group.commands.length);
  const moreTasks = matches.results.length < taskLimit && matches.hasMore;
  const canLoadMore = moreTasks || ownerPagination?.hasMore;
  const loadingMore =
    (moreTasks && matches.loadingMore) || ownerPagination?.pending;
  const failedMore =
    (moreTasks && matches.failedMore) || Boolean(ownerPagination?.error);
  return (
    <CommandMenu
      groups={groups}
      label={t("partnerNavigation.sidebarSearch")}
      resultsLabel={t("partnerNavigation.sidebarSearchResults")}
      placeholder={t("partnerNavigation.searchEverything")}
      jumpLabel={t("partnerNavigation.searchJump")}
      moveLabel={t("partnerNavigation.searchMove")}
      openLabel={t("partnerNavigation.searchToggle")}
      query={term}
      onQueryChange={setTerm}
      clearLabel={t("partnerNavigation.clearSidebarSearch")}
      close={
        <DialogClose aria-label={t("partnerNavigation.closeSidebarSearch")}>
          <kbd>Esc</kbd>
        </DialogClose>
      }
    >
      {matches.failed && (
        <Button type="button" size="sm" variant="ghost" onClick={matches.retry}>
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
            if (moreTasks && (!failedMore || matches.failedMore))
              matches.loadMore();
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
        <p role="status" className="type-caption text-content-muted px-3 py-2">
          {t(
            query
              ? "partnerNavigation.noSearchResults"
              : "partnerNavigation.noChats",
          )}
        </p>
      ) : null}
    </CommandMenu>
  );
}
