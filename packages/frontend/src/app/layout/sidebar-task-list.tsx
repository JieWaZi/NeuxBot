import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import {
  ChatTaskDialog,
  chatMessagesInfiniteOptions,
  getChatOptions,
} from "@/modules/chat";
import { mainConversationOptions } from "@/modules/chat/api/main-conversation";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsChat as Chat } from "@/shared/api/generated/types.gen";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { chatDraftHref } from "@/shared/lib/chat-navigation";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import type { Project } from "@/modules/project";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { useOptionalAppSceneWorkspace } from "@/shared/workspace/app-scene-workspace";
import type { NavigationEntity } from "./entity-navigation";
import type { PartnerNavigationPreferences } from "./partner-navigation-preferences";
import { SidebarPartnerTask } from "./sidebar-partner-task";
import {
  groupSidebarTasks,
  SidebarTaskGroup,
  SidebarTaskListSkeleton,
} from "./sidebar-task-group";
import {
  useSidebarConversationHistory,
  useSidebarProjects,
} from "./use-sidebar-task-history";

const taskGroupPreferenceKey = "tasks";

type TaskRow = {
  id: string;
  rowKey: string;
  ownerId: string;
  projectId?: string;
  projectName?: string;
  activityAt?: number;
  chat: Chat;
};

type TaskAction = {
  ownerId: string;
  id: string;
  title: string;
  mode: "rename" | "delete";
  teamId?: string;
  publicTeamId?: string;
};

function TaskHistoryEvents({
  owner,
  id,
  queryKey,
}: {
  owner: NavigationEntity["kind"];
  id: string;
  queryKey: QueryKey;
}) {
  useQueryEvents({
    topic: "entities",
    resource: { kind: "global" },
    queryKeys: [queryKey],
    eventTypes: ["entities.activity.changed"],
    eventFilter: ({ resource }) =>
      resource.kind === "global" ||
      (resource.kind === (owner === "team" ? "channel" : "waker") &&
        resource.id === id),
  });
  return null;
}

export function SidebarTaskList({
  activeChatId,
  owners,
  preferences,
  onPreferencesChange,
  onStartProjectTask,
  projectFocus,
}: {
  activeChatId?: string;
  owners: readonly NavigationEntity[];
  preferences: PartnerNavigationPreferences;
  onPreferencesChange: Dispatch<SetStateAction<PartnerNavigationPreferences>>;
  onStartProjectTask?: (owner: NavigationEntity, projectId: string) => void;
  projectFocus?: { key: string };
}) {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const client = useQueryClient();
  const appScenes = useOptionalAppSceneWorkspace();
  const [taskAction, setTaskAction] = useState<TaskAction>();
  const histories = useSidebarConversationHistory(owners);
  const rows = new Map<string, TaskRow>();
  for (const history of histories) {
    for (const page of history.result.data?.pages ?? []) {
      for (const chat of page.resources ?? []) {
        if (!chat.id) continue;
        const rowKey = `${history.key}:${chat.id}`;
        if (!rows.has(rowKey))
          rows.set(rowKey, {
            ...chat,
            activityAt: chat.lastActivityAt || chat.updatedAt || chat.createdAt,
            id: chat.id,
            rowKey,
            ownerId: history.id,
            chat,
          });
      }
    }
  }
  const addedProjectIds = preferences.sidebarProjectIds ?? [];
  const { projects, projectsPending } = useSidebarProjects([
    ...addedProjectIds,
    ...[...rows.values()].flatMap(({ projectId }) =>
      projectId ? [projectId] : [],
    ),
  ]);
  const groups = groupSidebarTasks(
    [...rows.values()],
    projects,
    addedProjectIds,
    {
      noProject: t("conversationGroups.noProject"),
      unnamedProject: t("conversationGroups.unnamedProject"),
    },
    i18n.language,
  );
  const noProjects = !groups.some(({ project }) => project);
  const collapsedGroups = new Set(
    preferences.collapsedGroups[taskGroupPreferenceKey] ?? [],
  );
  const isActive = (row: TaskRow) => row.id === activeChatId;
  const active = [...rows.values()].find(isActive);
  const activeGroupKey =
    active && !noProjects
      ? (groups.find(({ tasks }) => tasks.includes(active))?.key ?? "")
      : "";
  const groupList = useRef<HTMLDivElement>(null);
  const lastProjectFocus = useRef<typeof projectFocus>(undefined);
  useLayoutEffect(() => {
    if (!projectFocus || lastProjectFocus.current === projectFocus) return;
    const group = Array.from(groupList.current?.children ?? []).find(
      (element) =>
        (element as HTMLElement).dataset.sidebarTaskGroup === projectFocus.key,
    );
    const header = group?.querySelector("button");
    if (!header) return;
    lastProjectFocus.current = projectFocus;
    header.focus();
  }, [groups, projectFocus]);
  const activeMarker = activeGroupKey
    ? `${active?.rowKey}:${activeGroupKey}`
    : "";
  const autoExpanded = useRef("");
  useEffect(() => {
    if (!activeMarker || autoExpanded.current === activeMarker) return;
    autoExpanded.current = activeMarker;
    onPreferencesChange((current) => {
      const groups = current.collapsedGroups[taskGroupPreferenceKey];
      if (!groups?.includes(activeGroupKey)) return current;
      return {
        ...current,
        collapsedGroups: {
          ...current.collapsedGroups,
          [taskGroupPreferenceKey]: groups.filter(
            (key) => key !== activeGroupKey,
          ),
        },
      };
    });
  }, [activeGroupKey, activeMarker, onPreferencesChange]);
  const toggleGroup = (groupKey: string) => {
    onPreferencesChange((current) => {
      const next = new Set(
        current.collapsedGroups[taskGroupPreferenceKey] ?? [],
      );
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return {
        ...current,
        collapsedGroups: {
          ...current.collapsedGroups,
          [taskGroupPreferenceKey]: [...next],
        },
      };
    });
  };
  const statuses = histories.map(({ result }) => result);
  const failed = statuses.filter(({ isLoadingError }) => isLoadingError);
  const nextPages = statuses.filter(({ hasNextPage }) => hasNextPage);
  const nextError = nextPages.find(
    ({ isFetchNextPageError }) => isFetchNextPageError,
  )?.error;
  const pending =
    projectsPending || statuses.some(({ isPending }) => isPending);
  const showSkeleton = pending && !rows.size;
  const attentionByOwner = new Map(
    owners.map(({ key, attention }) => [key, attention?.chats]),
  );
  const prefetchChat = (chatId: string) => {
    if (!chatId) return;
    void client.prefetchQuery(getChatOptions({ path: { chatId } }));
    void client.prefetchInfiniteQuery(chatMessagesInfiniteOptions(chatId));
  };
  return (
    <>
      {histories.map(({ id, owner, key, queryKey }) => (
        <TaskHistoryEvents
          key={key}
          id={id}
          owner={owner}
          queryKey={queryKey}
        />
      ))}
      {showSkeleton ? (
        <SidebarTaskListSkeleton label={t("partnerNavigation.loadingChats")} />
      ) : null}
      <div ref={groupList}>
        {groups.map((group) => (
          <SidebarTaskGroup
            key={group.key}
            group={group}
            flat={noProjects}
            collapsed={collapsedGroups.has(group.key)}
            onToggle={() => toggleGroup(group.key)}
            emptyLabel={t("partnerNavigation.noTasksInProject")}
            action={
              onStartProjectTask &&
              group.projects.some((project) => project.available) &&
              owners.length ? (
                <StartProjectTask
                  name={group.label}
                  projects={group.projects.filter(
                    (project) => project.available,
                  )}
                  owners={owners}
                  onSelect={onStartProjectTask}
                />
              ) : undefined
            }
            renderTask={(row) => {
              const attention = attentionByOwner
                .get(`${row.chat.teamId ? "team" : "waker"}:${row.ownerId}`)
                ?.find((entry) => entry.work?.id === row.id);
              return (
                <SidebarPartnerTask
                  active={isActive(row)}
                  activityAt={row.activityAt}
                  attention={attention}
                  chat={row.chat}
                  ownerId={row.chat.wakerId ?? row.ownerId}
                  onAction={(mode) =>
                    setTaskAction({
                      mode,
                      ownerId: row.chat.wakerId ?? row.ownerId,
                      teamId: row.chat.teamId,
                      publicTeamId: row.chat.teamConversation
                        ? row.chat.teamId
                        : undefined,
                      id: row.id,
                      title: row.chat.title ?? "",
                    })
                  }
                  onPrefetch={(id) => {
                    if (row.chat.teamConversation && row.chat.teamId) {
                      void client.prefetchInfiniteQuery(
                        mainConversationOptions({
                          subjectType: "team",
                          subjectId: row.chat.teamId,
                          conversationId: id,
                        }),
                      );
                    } else {
                      prefetchChat(id);
                    }
                  }}
                />
              );
            }}
          />
        ))}
      </div>
      {!pending && groups.length === 0 && !failed.length ? (
        <p className="text-muted-foreground type-caption px-2 py-4">
          {t("partnerNavigation.noChats")}
        </p>
      ) : null}
      {failed.length ? (
        <div className="px-2 py-4">
          <p className="text-muted-foreground type-caption">
            {t("partnerNavigation.chatsUnavailable")}
          </p>
          <Button
            className="mt-2"
            size="sm"
            variant="ghost"
            onClick={() => {
              for (const result of failed) void result.refetch();
            }}
          >
            {t("retry")}
          </Button>
        </div>
      ) : null}
      <ResourceInfiniteScroll
        hasMore={nextPages.length > 0}
        pending={statuses.some(({ isFetching }) => isFetching)}
        error={nextError}
        onLoadMore={() => {
          for (const result of nextPages) {
            if (!nextError || result.isFetchNextPageError)
              void result.fetchNextPage();
          }
        }}
      />
      {taskAction && (
        <ChatTaskDialog
          key={`${taskAction.mode}:${taskAction.id}`}
          chatId={taskAction.id}
          publicTeamId={taskAction.publicTeamId}
          mode={taskAction.mode}
          open
          title={taskAction.title}
          onOpenChange={(open) => {
            if (!open) setTaskAction(undefined);
          }}
          onDeleted={(chatId) => {
            if (chatId !== activeChatId) return;
            if (taskAction.publicTeamId) {
              navigate(
                mainConversationHref({
                  kind: "team",
                  id: taskAction.publicTeamId,
                }),
                { replace: true },
              );
              return;
            }
            if (
              appScenes?.openNewChat?.({
                kind: taskAction.teamId ? "team" : "waker",
                id: taskAction.teamId ?? taskAction.ownerId,
              })
            )
              return;
            navigate(chatDraftHref(taskAction.ownerId, taskAction.teamId), {
              replace: true,
            });
          }}
        />
      )}
    </>
  );
}

function StartProjectTask({
  name,
  projects,
  owners,
  onSelect,
}: {
  name: string;
  projects: Project[];
  owners: readonly NavigationEntity[];
  onSelect: (owner: NavigationEntity, projectId: string) => void;
}) {
  const { t } = useTranslation(["common", "project"]);
  const label = t("partnerNavigation.newTaskInProject", { name });
  const ownerItems = (id: string) =>
    owners.map((owner) => (
      <DropdownMenuItem key={owner.key} onSelect={() => onSelect(owner, id)}>
        {owner.kind === "waker" ? owner.waker.name : owner.team.channel?.name}
      </DropdownMenuItem>
    ));
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" aria-label={label}>
              <Plus />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" aria-label={label}>
        {projects.length === 1
          ? ownerItems(projects[0]?.id ?? "")
          : projects.map((project) => (
              <DropdownMenuSub key={project.id}>
                <DropdownMenuSubTrigger>
                  <span className="grid min-w-0">
                    {t(
                      project.shared
                        ? "project:catalog.shared"
                        : "project:catalog.personal",
                    )}
                    <span className="type-caption text-content-secondary truncate">
                      {
                        project.sources?.find(({ isDefault }) => isDefault)
                          ?.path
                      }
                    </span>
                  </span>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent>
                  {ownerItems(project.id ?? "")}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
