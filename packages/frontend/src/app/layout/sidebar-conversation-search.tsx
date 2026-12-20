import {
  BookOpen,
  Cable,
  ChartNoAxesCombined,
  Clock3,
  MessagesSquare,
  Package,
  RotateCw,
  Sparkles,
  UsersRound,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useRef,
  useState,
  type MouseEvent,
  type ReactElement,
  isValidElement,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { isCurrentSettingsOverview } from "../scenes/settings-route";
import { PluginIcon, pluginBrowseHref } from "@/modules/plugin";
import {
  settingsNavigation,
  useSettingsNavigationGuard,
} from "@/modules/settings";
import { resourceLibraryDetailPath } from "@/shared/lib/resource-navigation";
import type { SearchWorkspaceResponse } from "@/shared/api/generated/types.gen";
import { useWorkspaceSearch } from "./use-workspace-search";
import { useTranslation } from "react-i18next";
import { TeamAvatarStack } from "@/modules/team";
import { captureChatOpenIntent } from "@/shared/api/chat-reading";
import { chatHref } from "@/shared/lib/chat-navigation";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { StaticAvatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogClose, DialogContent } from "@/shared/ui/dialog";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { Spinner } from "@/shared/ui/spinner";
import { ResourceCategoryIcon } from "@/shared/ui/resource-category-icon";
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
import { useChatPanelNavigation } from "./use-chat-panel-navigation";

type SearchItem = NonNullable<SearchWorkspaceResponse["chats"]>[number];

function sessionHref(item: SearchItem, work: boolean) {
  if (!item.id) return;
  if (work || item.conversationId) {
    const id = item.teamId || item.wakerId;
    if (!id) return;
    return mainConversationHref({
      kind: item.teamId ? "team" : "waker",
      id,
      conversationId: item.conversationId,
      workChatId: work ? item.id : undefined,
    });
  }
  return chatHref(item.id, item.wakerId ?? "", item.teamId);
}

function ownerName(owner: NavigationEntity) {
  return owner.kind === "waker" ? owner.waker.name : owner.team.channel?.name;
}

export function SidebarConversationSearch({
  open,
  onOpenChange,
  owners,
  settingsOpen,
  onSelectOwner,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  owners: NavigationEntity[];
  settingsOpen: boolean;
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
          settingsOpen={settingsOpen}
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
  settingsOpen,
  onSelectOwner,
  onNavigate,
}: {
  owners: NavigationEntity[];
  settingsOpen: boolean;
  onSelectOwner: (owner: ChatSceneOwner) => void;
  onNavigate: () => void;
}) {
  const { t } = useTranslation("common");
  const queryClient = useQueryClient();
  const { openChat } = useChatPanelNavigation();
  const navigate = useNavigate();
  const location = useLocation();
  const guard = useSettingsNavigationGuard();
  const [term, setTerm] = useState("");
  const query = term.trim();
  const matches = useWorkspaceSearch(query);
  const needle = query.toLocaleLowerCase();
  const includes = (...values: (string | undefined)[]) =>
    values.some((value) => value?.toLocaleLowerCase().includes(needle));
  function select(action: () => void, alreadyOpen = false): Command["onClick"] {
    return (event) => {
      if (!isPlainLinkClick(event)) return;
      event.preventDefault();
      onNavigate();
      if (!alreadyOpen) guard(action);
    };
  }
  const link = (
    label: string,
    to: string,
    Icon: LucideIcon | ReactElement,
    alreadyOpen = false,
  ): Command => ({
    id: to,
    label,
    to,
    icon: isValidElement(Icon) ? (
      Icon
    ) : (
      <Icon size={16} strokeWidth={1.5} aria-hidden />
    ),
    onClick: select(() => navigate(to, { flushSync: true }), alreadyOpen),
  });
  const byKey = new Map(owners.map((owner) => [owner.key, owner]));
  const sessions = matches.pages
    .flatMap((page) => [
      ...(page.chats ?? []).map((item) => ({ item, work: false })),
      ...(page.conversations ?? []).map((item) => ({ item, work: false })),
      ...(page.work ?? []).map((item) => ({ item, work: true })),
    ])
    .sort((a, b) => (b.item.updatedAt ?? 0) - (a.item.updatedAt ?? 0));
  const tasks: CommandGroup = {
    id: "suggestions",
    label: t("partnerNavigation.searchTasks"),
    commands: [],
  };
  const seen = new Set<string>();
  for (const { item, work } of sessions) {
    const href = sessionHref(item, work);
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const owner = byKey.get(
      item.teamId ? `team:${item.teamId}` : `waker:${item.wakerId}`,
    );
    tasks.commands.push({
      id: href,
      to: href,
      label: item.title || t("chatNavigation.unnamedChat"),
      hint: owner && ownerName(owner),
      logo: item.lastRuntimeId ? (
        <RuntimeCliIcon runtimeId={item.lastRuntimeId} size={14} />
      ) : (
        <MessagesSquare strokeWidth={1.5} />
      ),
      onClick: select(() =>
        openChat(
          href,
          !work && !item.conversationId && item.id
            ? captureChatOpenIntent(queryClient, item.id)
            : undefined,
        ),
      ),
    });
    if (!query && tasks.commands.length === 5) break;
  }
  const matchingOwners = new Map<
    string,
    ChatSceneOwner & { name?: string; roleName?: string }
  >();
  for (const owner of owners) {
    const name = ownerName(owner);
    const roleName = owner.kind === "waker" ? owner.waker.roleName : undefined;
    if (includes(name, roleName))
      matchingOwners.set(owner.key, {
        kind: owner.kind,
        id: owner.id,
        name,
        roleName,
      });
  }
  for (const page of matches.pages) {
    for (const kind of ["waker", "team"] as const) {
      for (const item of (kind === "waker" ? page.partners : page.teams) ??
        []) {
        if (item.id)
          matchingOwners.set(`${kind}:${item.id}`, {
            kind,
            id: item.id,
            name: item.title,
            roleName: item.roleName,
          });
      }
    }
  }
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
  for (const [key, owner] of matchingOwners) {
    const entity = byKey.get(key);
    const name =
      owner.name?.trim() ||
      t(
        owner.kind === "waker"
          ? "partnerNavigation.partner"
          : "partnerNavigation.team",
      );
    const members = entity?.kind === "team" ? (entity.team.members ?? []) : [];
    const command: Command = {
      id: key,
      to: mainConversationHref(owner),
      label: name,
      hint: owner.roleName,
      icon:
        owner.kind === "waker" ? (
          <StaticAvatar
            name={name}
            src={entity?.kind === "waker" ? entity.waker.avatar : undefined}
            size="xs"
          />
        ) : members.some((member) => member.waker?.id) ? (
          <TeamAvatarStack animated={false} members={members} size="xs" />
        ) : (
          <UsersRound className="size-icon-md" strokeWidth={1.5} />
        ),
      onClick: (event) => {
        if (!isPlainLinkClick(event)) return;
        event.preventDefault();
        onNavigate();
        onSelectOwner({ kind: owner.kind, id: owner.id });
      },
    };
    (owner.kind === "waker" ? partners : teams).commands.push(command);
  }
  const settings: CommandGroup = {
    id: "settings",
    label: t("appSettings:title"),
    commands: settingsNavigation.flatMap(({ key, labelKey, icon }) => {
      const label = t(`appSettings:${labelKey}`);
      return includes(label, t(`appSettings:keywords.${key}`))
        ? [
            link(
              label,
              `/settings/${key}`,
              icon,
              settingsOpen && isCurrentSettingsOverview(location, key),
            ),
          ]
        : [];
    }),
  };
  const groups: CommandGroup[] = query
    ? [partners, teams, tasks]
    : [tasks, partners, teams];
  const pages: CommandGroup = {
    id: "pages",
    label: t("partnerNavigation.searchPages"),
    commands: [],
  };
  function directory(
    id: string,
    label: string,
    Icon: LucideIcon,
    path: string,
    aliases: string,
    commands: Command[],
  ) {
    if (includes(label, aliases)) pages.commands.push(link(label, path, Icon));
    groups.push({
      id,
      label,
      commands: [...new Map(commands.map((cmd) => [cmd.id, cmd])).values()],
    });
  }
  directory(
    "plugins",
    t("plugin:plugins"),
    Package,
    "/resources?category=plugins",
    "plugin",
    matches.plugins.flatMap((entry) =>
      entry.name && (entry.pluginId || entry.catalogKey)
        ? [
            link(
              entry.name,
              pluginBrowseHref(entry),
              entry.icon || entry.icons?.default || entry.icons?.dark ? (
                <PluginIcon
                  size="navigation"
                  icon={entry.icon || undefined}
                  icons={entry.icons}
                />
              ) : (
                <ResourceCategoryIcon category={entry.category} size="inline" />
              ),
            ),
          ]
        : [],
    ),
  );
  for (const [key, label, Icon, aliases] of [
    ["skills", t("plugin:skills"), Sparkles, "skill"],
    ["connectors", t("plugin:connectors"), Cable, "mcp connector"],
    ["workflows", t("workflow:title"), Workflow, "workflow"],
    ["tasks", t("automaticTask:title"), Clock3, "automatic task automation"],
  ] as const) {
    const root =
      key === "tasks" ? "/automatic-tasks" : `/resources?category=${key}`;
    const commands = matches.pages
      .flatMap((page) => page[key] ?? [])
      .flatMap(({ id, title, wakerId }) => {
        if (!id || !title) return [];
        const href =
          key === "tasks"
            ? `/automatic-tasks/${encodeURIComponent(id)}`
            : key === "workflows"
              ? `/workflows/${encodeURIComponent(id)}`
              : resourceLibraryDetailPath(key, id, wakerId);
        return [link(title, href, Icon)];
      });
    directory(key, label, Icon, root, aliases, commands);
  }
  for (const cmd of [
    link(t("knowledge:knowledge"), "/knowledge", BookOpen),
    link(t("usage:title"), "/usage", ChartNoAxesCombined),
  ]) {
    if (includes(cmd.label)) pages.commands.push(cmd);
  }
  groups.push(pages);
  if (settingsOpen) groups.unshift(settings);
  else groups.push(settings);
  const hasResults = groups.some((group) => group.commands.length);
  const { pending, failure, hasMore: canLoadMore, loadingMore } = matches;

  function retrySearch(event: MouseEvent<HTMLButtonElement>) {
    // 操作完成后按钮可能消失，保留输入焦点和列表的滚动位置。
    event.currentTarget
      .closest('[role="dialog"]')
      ?.querySelector<HTMLInputElement>('[role="searchbox"]')
      ?.focus({ preventScroll: true });
    matches.retry();
  }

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
      <ResourceInfiniteScroll
        hasMore={!pending && canLoadMore}
        pending={loadingMore}
        showLoadMoreButton={false}
        onLoadMore={matches.loadMore}
        pendingContent={
          <div className="flex justify-center py-1">
            <Spinner aria-hidden />
          </div>
        }
      />
      {failure && (
        <div className="flex items-center justify-center gap-2 px-2 pt-2 pb-1">
          <span role="status" className="type-caption text-content-secondary">
            {t(`partnerNavigation.searchFailure.${failure}`)}
          </span>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={retrySearch}
          >
            <RotateCw aria-hidden strokeWidth={1.5} />
            {t("retry")}
          </Button>
        </div>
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
      ) : !pending && !failure && !hasResults && !canLoadMore ? (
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
