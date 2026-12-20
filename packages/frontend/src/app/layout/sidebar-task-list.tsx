import {
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useHref, useNavigate } from "react-router-dom";
import { Plus } from "lucide-react";
import {
  ChatTaskDialog,
  chatMessagesInfiniteOptions,
  getChatOptions,
} from "@/modules/chat";
import { mainConversationOptions } from "@/modules/chat/api/main-conversation";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsChat as Chat } from "@/shared/api/generated/types.gen";
import { useQueryEvents } from "@/shared/api/use-query-events";
import {
  chatDraftHref,
  nativeChatDraftHref,
} from "@/shared/lib/chat-navigation";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import type { Project } from "@/modules/project";
import type { ChatAttention } from "@/modules/workspaceattention";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { useOptionalAppSceneWorkspace } from "@/shared/workspace/app-scene-workspace";
import type { NavigationEntity } from "./entity-navigation";
import type { PartnerNavigationPreferences } from "./partner-navigation-preferences";
import { NativeTaskChoice } from "./native-task-choice";
import { SidebarPartnerTask } from "./sidebar-partner-task";
import {
  ChatPanelContext,
  withChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import { useChatPanelNavigation } from "./use-chat-panel-navigation";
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
const emptyIds: readonly string[] = [];

type TaskRow = {
  id: string;
  rowKey: string;
  ownerId: string;
  projectId?: string;
  projectName?: string;
  additionalWorkingDirectories?: readonly string[];
  workspaceDirectory?: string;
  activityAt?: number;
  chat: Chat;
};

type TaskAction = {
  ownerId: string;
  id: string;
  title: string;
  mode: "rename" | "delete";
  nativeRuntime?: string;
  teamId?: string;
  publicTeamId?: string;
};

type TaskGroup = ReturnType<typeof groupSidebarTasks<TaskRow>>[number];

function TaskHistoryEvents({
  owner,
  id,
  queryKey,
}: {
  owner: NavigationEntity["kind"] | "cli";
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
      (owner === "cli"
        ? resource.kind === "chat"
        : resource.kind === (owner === "team" ? "channel" : "waker") &&
          resource.id === id),
  });
  return null;
}

export const SidebarTaskList = memo(function SidebarTaskList({
  activeChatId,
  owners,
  collapsedTaskGroups = emptyIds,
  sidebarProjectIds = emptyIds,
  onPreferencesChange,
  onStartProjectTask,
  projectFocus,
}: {
  activeChatId?: string;
  owners: readonly NavigationEntity[];
  collapsedTaskGroups?: readonly string[];
  sidebarProjectIds?: readonly string[];
  onPreferencesChange: Dispatch<SetStateAction<PartnerNavigationPreferences>>;
  onStartProjectTask?: (owner: NavigationEntity, projectId: string) => void;
  projectFocus?: { key: string };
}) {
  const { t, i18n } = useTranslation("common");
  const navigate = useNavigate();
  const client = useQueryClient();
  const { openChatLink } = useChatPanelNavigation();
  const panel = useContext(ChatPanelContext);
  const rootHref = useHref("/");
  const anchorPrefix = rootHref.endsWith("/") ? rootHref : `${rootHref}/`;
  const appScenes = useOptionalAppSceneWorkspace();
  const [taskAction, setTaskAction] = useState<TaskAction>();
  const histories = useSidebarConversationHistory(owners);
  const rows = useMemo(() => {
    const unique = new Map<string, TaskRow>();
    for (const history of histories) {
      for (const page of history.result.data?.pages ?? []) {
        for (const chat of page.resources ?? []) {
          if (!chat.id) continue;
          const rowKey = `${history.key}:${chat.id}`;
          if (!unique.has(rowKey))
            unique.set(rowKey, {
              ...chat,
              activityAt:
                chat.lastActivityAt || chat.updatedAt || chat.createdAt,
              id: chat.id,
              rowKey,
              ownerId: history.id,
              chat,
            });
        }
      }
    }
    return [...unique.values()];
  }, [histories]);
  const projectIds = useMemo(
    () => [
      ...sidebarProjectIds,
      ...rows.flatMap(({ projectId }) => (projectId ? [projectId] : [])),
    ],
    [sidebarProjectIds, rows],
  );
  const { projects, projectsPending } = useSidebarProjects(projectIds);
  const groups = useMemo(
    () =>
      groupSidebarTasks(
        rows,
        projects,
        sidebarProjectIds,
        {
          noProject: t("conversationGroups.noProject"),
          unnamedProject: t("conversationGroups.unnamedProject"),
        },
        i18n.language,
      ),
    [rows, projects, sidebarProjectIds, t, i18n.language],
  );
  const flat = !groups.some(({ kind }) => kind !== "ungrouped");
  const collapsedGroups = new Set(collapsedTaskGroups);
  const active = rows.find((row) => row.id === activeChatId);
  const activeGroupKey =
    active && !flat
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
  const toggleGroup = useCallback(
    (groupKey: string) => {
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
    },
    [onPreferencesChange],
  );
  const statuses = histories.map(({ result }) => result);
  const failed = statuses.filter(({ isLoadingError }) => isLoadingError);
  const nextPages = statuses.filter(({ hasNextPage }) => hasNextPage);
  const nextError = nextPages.find(
    ({ isFetchNextPageError }) => isFetchNextPageError,
  )?.error;
  const pending =
    projectsPending || statuses.some(({ isPending }) => isPending);
  const showSkeleton = pending && !rows.length;
  const ownersByKey = useMemo(
    () => new Map(owners.map((owner) => [owner.key, owner])),
    [owners],
  );
  const attentionByChat = useMemo(() => {
    const entries = new Map<string, ChatAttention>();
    for (const { key, attention } of owners) {
      for (const entry of attention?.chats ?? []) {
        if (!entry.work?.id) continue;
        const chatKey = `${key}:${entry.work.id}`;
        if (!entries.has(chatKey)) entries.set(chatKey, entry);
      }
    }
    return entries;
  }, [owners]);
  const chooseAction = useCallback(
    (chat: Chat, ownerId: string, mode: TaskAction["mode"]) => {
      if (!chat.id) return;
      setTaskAction({
        mode,
        ownerId,
        teamId: chat.teamId,
        nativeRuntime:
          chat.chatMode === "cli" ? (chat.lastRuntimeId ?? "") : undefined,
        publicTeamId: chat.teamConversation ? chat.teamId : undefined,
        id: chat.id,
        title: chat.title ?? "",
      });
    },
    [],
  );
  const prefetchChat = useCallback(
    (chat: Chat) => {
      const chatId = chat.id;
      if (!chatId) return;
      if (chat.teamConversation && chat.teamId) {
        void client.prefetchInfiniteQuery(
          mainConversationOptions({
            subjectType: "team",
            subjectId: chat.teamId,
            conversationId: chatId,
          }),
        );
        return;
      }
      void client.prefetchQuery(getChatOptions({ path: { chatId } }));
      void client.prefetchInfiniteQuery(chatMessagesInfiniteOptions(chatId));
    },
    [client],
  );
  const renderTask = useCallback(
    (row: TaskRow, active: boolean) => {
      const team = ownersByKey.get(`team:${row.ownerId}`);
      const owner = row.chat.teamConversation
        ? team
        : (ownersByKey.get(`waker:${row.chat.wakerId || row.ownerId}`) ?? team);
      return (
        <SidebarPartnerTask
          active={active}
          activityAt={row.activityAt}
          attention={attentionByChat.get(
            `${row.chat.teamId ? "team" : "waker"}:${row.ownerId}:${row.id}`,
          )}
          chat={row.chat}
          ownerId={row.chat.wakerId ?? row.ownerId}
          waker={owner?.kind === "waker" ? owner.waker : undefined}
          team={owner?.kind === "team" ? owner.team : undefined}
          anchorPrefix={anchorPrefix}
          openChatLink={openChatLink}
          queryClient={client}
          onAction={chooseAction}
          onPrefetch={prefetchChat}
        />
      );
    },
    [
      anchorPrefix,
      attentionByChat,
      chooseAction,
      client,
      openChatLink,
      ownersByKey,
      prefetchChat,
    ],
  );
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
          <SidebarConversationGroup
            key={group.key}
            group={group}
            flat={flat}
            collapsed={collapsedGroups.has(group.key)}
            activeChatId={
              activeChatId && group.tasks.some((row) => row.id === activeChatId)
                ? activeChatId
                : undefined
            }
            onToggle={toggleGroup}
            emptyLabel={t("partnerNavigation.noTasksInProject")}
            owners={owners}
            onStartProjectTask={onStartProjectTask}
            renderTask={renderTask}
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
        pending={nextPages.some(({ isFetching }) => isFetching)}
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
            if (taskAction.nativeRuntime !== undefined) {
              navigate(nativeChatDraftHref(taskAction.nativeRuntime), {
                replace: true,
                state: withChatPanelOwner(undefined, panel),
              });
              return;
            }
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
});

const SidebarConversationGroup = memo(function SidebarConversationGroup({
  group,
  flat,
  collapsed,
  activeChatId,
  onToggle,
  emptyLabel,
  owners,
  onStartProjectTask,
  renderTask,
}: {
  group: TaskGroup;
  flat: boolean;
  collapsed: boolean;
  activeChatId?: string;
  onToggle: (groupKey: string) => void;
  emptyLabel: string;
  owners: readonly NavigationEntity[];
  onStartProjectTask?: (owner: NavigationEntity, projectId: string) => void;
  renderTask: (task: TaskRow, active: boolean) => ReactNode;
}) {
  const available = group.projects.filter((project) => project.available);
  return (
    <SidebarTaskGroup
      group={group}
      flat={flat}
      collapsed={collapsed}
      onToggle={() => onToggle(group.key)}
      emptyLabel={emptyLabel}
      renderTask={(task) => renderTask(task, task.id === activeChatId)}
      action={
        onStartProjectTask && available.length ? (
          <StartProjectTask
            name={group.label}
            projects={available}
            owners={owners}
            onSelect={onStartProjectTask}
          />
        ) : undefined
      }
    />
  );
});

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
  const { t } = useTranslation("common");
  const label = t("partnerNavigation.newTaskInProject", { name });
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
        <ProjectTaskChoices
          projects={projects}
          owners={owners}
          onSelect={onSelect}
        />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProjectTaskChoices({
  projects,
  owners,
  onSelect,
}: {
  projects: Project[];
  owners: readonly NavigationEntity[];
  onSelect: (owner: NavigationEntity, projectId: string) => void;
}) {
  const { t } = useTranslation("project");
  const ownerItems = (id: string) => (
    <>
      <NativeTaskChoice projectId={id} />
      {owners.length > 0 && <DropdownMenuSeparator />}
      {owners.map((owner) => (
        <DropdownMenuItem key={owner.key} onSelect={() => onSelect(owner, id)}>
          {owner.kind === "waker" ? owner.waker.name : owner.team.channel?.name}
        </DropdownMenuItem>
      ))}
    </>
  );
  return (
    <>
      {projects.length === 1
        ? ownerItems(projects[0]?.id ?? "")
        : projects.map((project) => (
            <DropdownMenuSub key={project.id}>
              <DropdownMenuSubTrigger>
                <span className="grid min-w-0">
                  {t(project.shared ? "catalog.shared" : "catalog.personal")}
                  <span className="type-caption text-content-secondary truncate">
                    {project.sources?.find(({ isDefault }) => isDefault)?.path}
                  </span>
                </span>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                {ownerItems(project.id ?? "")}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
    </>
  );
}
