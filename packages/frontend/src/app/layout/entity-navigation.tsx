import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragMoveEvent,
  type KeyboardSensorOptions,
} from "@dnd-kit/core";
import { restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
  type SortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowLeftRight,
  CircleAlert,
  Plus,
  Search,
  UsersRound,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { TeamAvatarStack } from "@/modules/team";
import type { Waker } from "@/modules/waker";
import type { WorkAttentionTarget } from "@/modules/work-board";
import type { GithubComJieWaZiNeuxBotServerApisChannelsChannelDetail as ChannelDetail } from "@/shared/api/generated/types.gen";
import { cn } from "@/shared/lib/cn";
import { Avatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { ConversationTimestamp } from "@/shared/ui/conversation-timestamp";
import { CountBadge } from "@/shared/ui/count-badge";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { SearchField } from "@/shared/ui/search-field";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";

import type { ExecutorAttention } from "@/modules/workspaceattention";
import {
  companionAttention,
  ConversationAttentionMark,
  conversationAttentionMark,
} from "@/shared/ui/conversation-attention";
import type {
  NavigationDropPlacement,
  WakerNavigationGroup,
} from "./partner-navigation-preferences";
import type { SidebarWorkDisclosure } from "./sidebar-work-tree";

export type RenderEntityRow = (
  disclosure?: SidebarWorkDisclosure,
) => ReactElement;

export type NavigationEntity =
  | {
      id: string;
      key: string;
      kind: "team";
      team: ChannelDetail;
      attention?: ExecutorAttention;
    }
  | {
      id: string;
      key: string;
      kind: "waker";
      waker: Waker;
      attention?: ExecutorAttention;
    };

type NavigationWaker = Extract<NavigationEntity, { kind: "waker" }>;
type NavigationDropTarget = {
  targetId: string;
  placement: NavigationDropPlacement;
  keyboard: boolean;
};

type EntityNavigationProps = {
  canReorder?: boolean;
  collapsed: boolean;
  entityStatus?: "error" | "loading" | "ready";
  floating?: boolean;
  items: NavigationEntity[];
  mode: NavigationEntity["kind"];
  embedded?: boolean;
  showModeSwitcher?: boolean;
  onManageEntities: (mode: NavigationEntity["kind"]) => void;
  onModeChange?: (mode: NavigationEntity["kind"]) => void;
  onOpenRequest?: (request: WorkAttentionTarget, partnerId: string) => void;
  onOpenSearch?: (origin: HTMLElement) => void;
  onReorder: (
    sourceId: string,
    targetId: string,
    placement: NavigationDropPlacement,
  ) => void;
  onRetryGroupImport?: () => void;
  onSelectPartner: (partnerId: string) => void;
  onSelectTeam: (channelId: string) => void;
  onShowcaseWaker?: (waker: Waker, origin: HTMLElement) => void;
  mainConversationActive?: boolean;
  selectedKey: string;
  history?: ReactNode;
  wakerGroups?: readonly WakerNavigationGroup[];
  renderWakerRow?: (
    item: NavigationWaker,
    row: RenderEntityRow,
  ) => ReactElement;
  renderTeamRow?: (
    item: Extract<NavigationEntity, { kind: "team" }>,
    row: RenderEntityRow,
  ) => ReactElement;
};

const modeSwitchDurationMs = 220;
const dropGroupHighlight =
  "isolate before:border-accent before:bg-accent-surface before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:-z-10 before:border-x";
const partnerRailIndicatorHeight = {
  hover: 8,
  selected: 20,
} as const;
const pointerSensorOptions = { activationConstraint: { distance: 4 } };

export function EntityRowSkeleton() {
  return (
    <div
      aria-hidden="true"
      data-entity-row-loading=""
      className="min-h-row-entity grid w-full grid-cols-[auto_minmax(0,1fr)] items-center"
    >
      <span className="size-avatar-navigation ml-2 grid place-items-center">
        <Skeleton className="size-avatar-md rounded-xl" />
      </span>
      <div className="min-w-0 space-y-1.5 px-2">
        <Skeleton className="h-3 w-2/5" />
        <Skeleton className="h-2.5 w-3/4" />
      </div>
    </div>
  );
}

function EntityFeedback({
  collapsed,
  label,
  status,
}: {
  collapsed: boolean;
  label: string;
  status: "empty" | "error" | "loading";
}) {
  if (status === "loading")
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={label}
        className="space-y-0.5"
      >
        {[0, 1, 2].map((index) =>
          collapsed ? (
            <div
              key={index}
              className="size-row-navigation grid place-items-center"
            >
              <Skeleton className="size-avatar-sm rounded-lg" />
            </div>
          ) : (
            <EntityRowSkeleton key={index} />
          ),
        )}
      </div>
    );
  const content =
    status === "error" ? (
      <CircleAlert
        className="text-destructive size-icon-md"
        strokeWidth={1.5}
        aria-hidden="true"
      />
    ) : (
      <UsersRound
        className="size-icon-md"
        strokeWidth={1.5}
        aria-hidden="true"
      />
    );
  return collapsed ? (
    <span
      aria-label={label}
      className="text-content-muted size-control-md grid place-items-center"
      role={status === "error" ? "alert" : "status"}
    >
      {content}
    </span>
  ) : (
    <p
      className="text-content-muted type-ui px-2 py-4 text-center"
      role={status === "error" ? "alert" : "status"}
    >
      {label}
    </p>
  );
}

function TeamEntityAvatar({
  team,
  size,
}: {
  team: ChannelDetail;
  size: "md" | "navigation";
}) {
  const members = team.members ?? [];
  if (!members.some((member) => member.waker?.id)) {
    return (
      <span
        className={cn(
          "bg-muted text-muted-foreground grid place-items-center overflow-hidden rounded-sm",
          size === "navigation" ? "size-avatar-navigation" : "size-avatar-md",
        )}
        aria-hidden="true"
      >
        <UsersRound className="size-icon-md" strokeWidth={1.5} />
      </span>
    );
  }
  return (
    <TeamAvatarStack members={members} size={size} deferTextureUntilVisible />
  );
}

// 单人与组合头像都在槽内保留绘图余量，角标以主体右上部为中心。
const avatarAttentionPosition =
  "absolute right-2 top-3 inline-flex translate-x-1/2 -translate-y-1/2";

function EntityAvatar({
  item,
  mark,
  interactive = false,
  size = "md",
  onDoubleInteract,
  onOpenAction,
}: {
  item: NavigationEntity;
  mark: ReturnType<typeof entityMark>;
  interactive?: boolean;
  size?: "md" | "navigation";
  onDoubleInteract?: (trigger: HTMLElement) => void;
  onOpenAction?: () => void;
}) {
  const { t } = useTranslation("common");
  const attention =
    item.kind === "waker" ? companionAttention(mark) : undefined;
  const actionLabel =
    mark?.kind === "action"
      ? t(
          mark.request
            ? `partnerNavigation.request.${mark.request}`
            : "partnerNavigation.needsAction",
        )
      : undefined;
  return (
    <span className="relative inline-flex shrink-0">
      {item.kind === "waker" ? (
        <Avatar
          deferTextureUntilVisible
          interactive={interactive}
          attention={attention}
          activity={
            mark?.kind === "action"
              ? "waiting"
              : mark?.kind === "working"
                ? "working"
                : mark?.kind === "failed"
                  ? "failed"
                  : "idle"
          }
          name={item.waker.name ?? t("partnerNavigation.partner")}
          onDoubleInteract={onDoubleInteract}
          shape="square"
          src={item.waker.avatar}
          size={size}
        />
      ) : (
        <TeamEntityAvatar team={item.team} size={size} />
      )}
      {mark?.kind === "action" && onOpenAction ? (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onOpenAction}
              aria-label={actionLabel}
              className={cn(
                avatarAttentionPosition,
                "focus-visible:ring-ring rounded-full outline-none before:absolute before:-inset-1.5 focus-visible:ring-2",
                attention &&
                  (size === "navigation"
                    ? "size-icon-sm top-2.5"
                    : "size-icon-sm top-2"),
              )}
              data-avatar-attention
            >
              {attention ? null : (
                <ConversationAttentionMark mark={mark} variant="avatar" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent>{actionLabel}</TooltipContent>
        </Tooltip>
      ) : mark && !attention ? (
        <span
          className={cn(avatarAttentionPosition, "pointer-events-none")}
          data-avatar-attention
        >
          {item.kind === "team" && mark.kind === "working" ? (
            <span
              role="img"
              aria-label={t("partnerNavigation.working")}
              title={t("partnerNavigation.working")}
              data-conversation-attention="working"
              className="bg-accent-secondary ring-surface-panel size-1.5 rounded-full ring-2 motion-safe:animate-pulse"
            />
          ) : (
            <ConversationAttentionMark mark={mark} variant="avatar" />
          )}
        </span>
      ) : null}
    </span>
  );
}

function entityLabel(item: NavigationEntity, fallback: string) {
  return item.kind === "waker"
    ? item.waker.name || fallback
    : item.team.channel?.name || fallback;
}

// 伙伴头像、分组和点击目标共用固定主会话的请求范围，独立会话由子节点展示。
function entityRequests(item: NavigationEntity) {
  const requests = item.attention?.requests;
  return item.kind === "waker"
    ? requests?.filter((request) => request.ownerKind === "main_conversation")
    : requests;
}

function entityRequestKinds(item: NavigationEntity) {
  if (item.kind === "waker") {
    return entityRequests(item)?.flatMap(({ kind }) => (kind ? [kind] : []));
  }
  return (
    item.attention?.requestKinds ??
    item.attention?.chats?.flatMap((chat) => chat.requestKinds ?? [])
  );
}

function entityMark(item: NavigationEntity) {
  const attention = item.attention;
  const chatUnread =
    attention?.chats?.reduce(
      (total, chat) => total + (chat.unreadMessageCount ?? 0),
      0,
    ) ?? 0;
  const unread = (attention?.unreadMessageCount ?? 0) - chatUnread;
  const requestKinds = entityRequestKinds(item);
  if (item.kind === "waker") {
    return conversationAttentionMark({
      requestKinds,
      running:
        attention?.mainConversationRunning ||
        attention?.mainConversationPending,
      unread,
    });
  }
  return conversationAttentionMark({
    requestKinds,
    waiting: attention
      ? Boolean(attention.waitingWorkCount)
      : item.team.activityState === "waiting",
    running: attention
      ? Boolean(attention.runningChatCount || attention.mainConversationPending)
      : item.team.activityState === "running",
    failed: attention?.lastStatus === "failed",
    unread,
  });
}

function EntityRow({
  canReorder,
  collapsed,
  dropGroupEdge,
  dropPlacement,
  item,
  onHoverEnd,
  onHoverStart,
  onOpenRequest,
  onSelectPartner,
  onSelectTeam,
  onShowcaseWaker,
  registerItemRef,
  selected,
  disclosure,
}: {
  canReorder: boolean;
  collapsed: boolean;
  dropGroupEdge?: "middle" | "end";
  dropPlacement?: NavigationDropPlacement;
  item: NavigationEntity;
  onHoverEnd?: () => void;
  onHoverStart?: () => void;
  onOpenRequest?: EntityNavigationProps["onOpenRequest"];
  onSelectPartner: (partnerId: string) => void;
  onSelectTeam: (channelId: string) => void;
  onShowcaseWaker?: (waker: Waker, origin: HTMLElement) => void;
  registerItemRef?: (key: string, node: HTMLButtonElement | null) => void;
  selected: boolean;
  disclosure?: SidebarWorkDisclosure;
}) {
  const { t } = useTranslation("common");
  const previewId = useId();
  const timeId = useId();
  const {
    attributes,
    isDragging,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
  } = useSortable({
    id: item.key,
    disabled: { draggable: !canReorder, droppable: !canReorder },
  });
  const label = entityLabel(
    item,
    item.kind === "waker"
      ? t("partnerNavigation.partner")
      : t("partnerNavigation.team"),
  );
  const mark = entityMark(item);
  const statusLabel =
    mark?.kind === "action"
      ? t(
          mark.request
            ? `partnerNavigation.request.${mark.request}`
            : "partnerNavigation.needsAction",
        )
      : mark?.kind === "working"
        ? t("partnerNavigation.working")
        : mark?.kind === "failed"
          ? t("partnerNavigation.recentFailed")
          : mark?.kind === "unread"
            ? t("partnerNavigation.unreadMessages", { count: mark.count })
            : undefined;
  const accessibleLabel = statusLabel ? `${label}，${statusLabel}` : label;
  const preview = item.attention?.mainConversationPreview;
  const previewText = preview?.text;
  const request =
    onOpenRequest && mark?.kind === "action"
      ? entityRequests(item)?.find(({ kind }) => kind === mark.request)
      : undefined;

  const handleRowClick = () => {
    if (item.kind === "waker") onSelectPartner(item.id);
    else onSelectTeam(item.id);
  };

  if (!collapsed) {
    return (
      <div
        ref={setNodeRef}
        data-avatar-hover-scope=""
        data-hover-row={isDragging || selected ? undefined : ""}
        data-drop-group={dropGroupEdge}
        data-drop-placement={dropPlacement}
        style={{
          transform: CSS.Transform.toString(transform),
          transition,
        }}
        className={cn(
          "min-h-row-entity relative grid w-full min-w-0 grid-cols-[auto_minmax(0,1fr)] items-center rounded-md",
          selected
            ? "bg-selection-surface text-content-primary [--team-avatar-outline:var(--shell-surface-frame)]"
            : "hover:bg-surface-subtle [--team-avatar-outline:var(--shell-surface-frame)]",
          isDragging && "z-10 opacity-35",
          dropGroupEdge && dropGroupHighlight,
          dropGroupEdge === "middle" && "before:-bottom-0.5",
          dropGroupEdge === "end" &&
            "before:bottom-0 before:rounded-b-md before:border-b",
          dropPlacement &&
            "after:bg-accent after:pointer-events-none after:absolute after:inset-x-2 after:z-10 after:h-0.5 after:rounded-full",
          dropPlacement === "before" && "after:top-0",
          dropPlacement === "after" && "after:bottom-0",
        )}
      >
        <span className="flex shrink-0 items-center pl-2">
          <EntityAvatar
            item={item}
            mark={mark}
            size="navigation"
            interactive={item.kind === "waker"}
            onOpenAction={
              request && onOpenRequest
                ? () => onOpenRequest(request, item.id)
                : handleRowClick
            }
            onDoubleInteract={
              item.kind === "waker"
                ? (origin) => onShowcaseWaker?.(item.waker, origin)
                : undefined
            }
          />
        </span>
        <button
          {...(canReorder ? attributes : undefined)}
          ref={setActivatorNodeRef}
          type="button"
          data-waker-nav-row={item.kind === "waker" ? "" : undefined}
          data-team-nav-row={item.kind === "team" ? "" : undefined}
          aria-current={selected ? "page" : undefined}
          aria-label={accessibleLabel}
          aria-describedby={
            [
              previewText ? previewId : undefined,
              preview ? timeId : undefined,
              canReorder ? attributes["aria-describedby"] : undefined,
            ]
              .filter(Boolean)
              .join(" ") || undefined
          }
          {...(disclosure ?? { onClick: handleRowClick })}
          className="focus-visible:ring-ring min-h-row-entity relative grid min-w-0 items-center rounded-md px-2 py-1 text-left outline-none focus-visible:ring-2"
          {...(canReorder ? listeners : undefined)}
        >
          <span className="min-w-0">
            <span className="flex min-w-0 items-baseline justify-between gap-2">
              <strong className="type-body truncate font-medium">
                {label}
              </strong>
              <ConversationTimestamp id={timeId} value={preview?.createdAt} />
            </span>
            {previewText ? (
              <span
                id={previewId}
                className="text-muted-foreground type-caption block truncate"
              >
                {previewText}
              </span>
            ) : null}
          </span>
        </button>
      </div>
    );
  }

  const button = (
    <button
      ref={(node) => {
        setActivatorNodeRef(node);
        setNodeRef(node);
        registerItemRef?.(item.key, node);
      }}
      type="button"
      aria-current={selected ? "page" : undefined}
      aria-label={accessibleLabel}
      onBlur={onHoverEnd}
      onClick={() =>
        item.kind === "waker" ? onSelectPartner(item.id) : onSelectTeam(item.id)
      }
      onDoubleClick={(event) => {
        if (item.kind === "waker")
          onShowcaseWaker?.(item.waker, event.currentTarget);
      }}
      onFocus={onHoverStart}
      onMouseEnter={onHoverStart}
      onMouseLeave={onHoverEnd}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
      }}
      className={cn(
        "focus-visible:ring-ring size-row-navigation relative grid touch-none place-items-center rounded-sm outline-none focus-visible:ring-2",
        isDragging && "z-10 opacity-30",
      )}
      {...(canReorder ? attributes : undefined)}
      {...(canReorder ? listeners : undefined)}
    >
      <EntityAvatar item={item} mark={mark} />
    </button>
  );

  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="right">{accessibleLabel}</TooltipContent>
    </Tooltip>
  );
}

const ExpandedEntityRow = memo(function ExpandedEntityRow({
  mainConversationActive,
  renderWakerRow,
  renderTeamRow,
  ...props
}: Omit<ComponentProps<typeof EntityRow>, "collapsed" | "disclosure"> &
  Pick<
    EntityNavigationProps,
    "mainConversationActive" | "renderWakerRow" | "renderTeamRow"
  >) {
  const { item } = props;
  const row: RenderEntityRow = (disclosure) => (
    <EntityRow
      {...props}
      collapsed={false}
      disclosure={mainConversationActive ? disclosure : undefined}
    />
  );
  if (item.kind === "waker" && renderWakerRow) return renderWakerRow(item, row);
  if (item.kind === "team" && renderTeamRow) return renderTeamRow(item, row);
  return row();
});

const emptyWakerGroups: WakerNavigationGroup[] = [];

export const EntityNavigation = memo(function EntityNavigation({
  canReorder = true,
  collapsed,
  embedded = false,
  entityStatus = "ready",
  floating = false,
  items,
  mode,
  onManageEntities,
  onModeChange,
  onOpenRequest,
  onOpenSearch,
  onReorder,
  onRetryGroupImport,
  onSelectPartner,
  onSelectTeam,
  onShowcaseWaker,
  mainConversationActive,
  selectedKey,
  showModeSwitcher = true,
  history,
  wakerGroups = emptyWakerGroups,
  renderWakerRow,
  renderTeamRow,
}: EntityNavigationProps) {
  const { t } = useTranslation("common");
  const [activeKey, setActiveKey] = useState("");
  const [dropTarget, setDropTarget] = useState<NavigationDropTarget | null>(
    null,
  );
  const keyboardDropTarget = useRef<NavigationDropTarget | null>(null);
  const [hoveredRailKey, setHoveredRailKey] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [switching, setSwitching] = useState(false);
  const switchTimer = useRef<number | undefined>(undefined);
  const itemRefs = useRef(new Map<string, HTMLButtonElement>());
  const indicatorRef = useRef<HTMLSpanElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const normalizedSearchQuery = searchQuery.trim().toLocaleLowerCase("zh-CN");
  const visibleItems = useMemo(
    () =>
      normalizedSearchQuery
        ? items.filter((item) => {
            const searchable =
              item.kind === "waker"
                ? [item.waker.name, item.waker.roleName]
                : [item.team.channel?.name];
            return searchable.some((value) =>
              value?.toLocaleLowerCase("zh-CN").includes(normalizedSearchQuery),
            );
          })
        : items,
    [items, normalizedSearchQuery],
  );
  const groupNames = useMemo(
    () =>
      new Map(
        wakerGroups.flatMap(({ name, wakerIds }) =>
          wakerIds.map((id) => [id, name] as const),
        ),
      ),
    [wakerGroups],
  );
  const groupedNavigation =
    !collapsed && mode === "waker" && wakerGroups.length > 0;
  const groupNeedsMe = embedded && !collapsed && mode === "waker";
  const groups = useMemo(() => {
    const names =
      mode === "waker" ? ["", ...wakerGroups.map((group) => group.name)] : [""];
    const needsMe: NavigationEntity[] = [];
    const members = new Map<string, NavigationEntity[]>();
    for (const item of visibleItems) {
      const requestKinds = groupNeedsMe ? entityRequestKinds(item) : undefined;
      if (
        requestKinds?.includes("input") ||
        requestKinds?.includes("approval")
      ) {
        needsMe.push(item);
        continue;
      }
      const name = item.kind === "waker" ? (groupNames.get(item.id) ?? "") : "";
      const list = members.get(name);
      if (list) list.push(item);
      else members.set(name, [item]);
    }
    return [
      { name: "", items: needsMe, needsMe: true },
      ...names.map((name) => ({
        name,
        items: members.get(name) ?? [],
        needsMe: false,
      })),
    ];
  }, [mode, wakerGroups, groupNames, visibleItems, groupNeedsMe]);
  const navigationItems = useMemo(
    () =>
      collapsed
        ? items
        : groups.flatMap((group) => (group.needsMe ? [] : group.items)),
    [collapsed, items, groups],
  );
  const activeItem = activeKey
    ? navigationItems.find((item) => item.key === activeKey)
    : undefined;
  const itemKeys = useMemo(
    () => navigationItems.map((item) => item.key),
    [navigationItems],
  );
  const groupAt = useCallback(
    (index: number) => {
      const item = navigationItems[index];
      return item && (groupNames.get(item.id) ?? "");
    },
    [groupNames, navigationItems],
  );
  // 保持 DndContext 的输入处理稳定，地址选中变化时不唤醒无关行。
  const keyboardSensorOptions = useMemo<KeyboardSensorOptions>(
    () => ({
      // 回车激活身份行，空格启动键盘排序。
      keyboardCodes: embedded
        ? {
            start: ["Space"],
            cancel: ["Escape"],
            end: ["Space", "Enter", "Tab"],
          }
        : undefined,
      coordinateGetter(event, args) {
        const side = event.code;
        const over = args.context.over;
        if (
          groupedNavigation &&
          over &&
          (side === "ArrowLeft" || side === "ArrowRight") &&
          groupAt(itemKeys.indexOf(String(args.active))) !==
            groupAt(itemKeys.indexOf(String(over.id)))
        ) {
          event.preventDefault();
          const target: NavigationDropTarget = {
            targetId: String(over.id),
            placement: side === "ArrowLeft" ? "before" : "after",
            keyboard: true,
          };
          keyboardDropTarget.current = target;
          setDropTarget(target);
          return;
        }
        return sortableKeyboardCoordinates(event, args);
      },
    }),
    [embedded, groupAt, groupedNavigation, itemKeys],
  );
  const sensors = useSensors(
    useSensor(PointerSensor, pointerSensorOptions),
    useSensor(KeyboardSensor, keyboardSensorOptions),
  );
  const keyboardTargetItem = dropTarget?.keyboard
    ? navigationItems.find((item) => item.key === dropTarget.targetId)
    : undefined;
  const highlightedGroup = dropTarget
    ? groupAt(itemKeys.indexOf(dropTarget.targetId))
    : undefined;
  const sortWithinGroups = useCallback<SortingStrategy>(
    (args) => {
      const sourceGroup = groupAt(args.activeIndex);
      if (
        groupAt(args.overIndex) !== sourceGroup ||
        groupAt(args.index) !== sourceGroup
      ) {
        return null;
      }
      return verticalListSortingStrategy(args);
    },
    [groupAt],
  );
  const entityName =
    mode === "waker"
      ? t(
          embedded
            ? "partnerNavigation.partnerList"
            : "partnerNavigation.wakers",
        )
      : t(
          embedded
            ? "partnerNavigation.filterTeams"
            : "partnerNavigation.teams",
        );
  const feedbackStatus =
    entityStatus === "loading"
      ? "loading"
      : entityStatus === "error"
        ? "error"
        : items.length === 0
          ? "empty"
          : undefined;
  const feedbackLabel = feedbackStatus
    ? t(
        feedbackStatus === "loading"
          ? "partnerNavigation.loadingEntities"
          : feedbackStatus === "error"
            ? "partnerNavigation.entitiesUnavailable"
            : "partnerNavigation.noEntities",
        { name: entityName },
      )
    : "";
  const createLabel =
    mode === "waker"
      ? t("partnerNavigation.createWaker")
      : t("partnerNavigation.createTeam");
  const searchLabel = t(
    onOpenSearch
      ? "partnerNavigation.sidebarSearch"
      : mode === "waker"
        ? "partnerNavigation.searchWakers"
        : "partnerNavigation.searchTeams",
  );

  useEffect(
    () => () => {
      if (switchTimer.current) window.clearTimeout(switchTimer.current);
    },
    [],
  );
  const changeMode = (nextMode: NavigationEntity["kind"]) => {
    if (!onModeChange || nextMode === mode || switching) return;
    setSwitching(true);
    setSearchOpen(false);
    setSearchQuery("");
    onModeChange(nextMode);
    switchTimer.current = window.setTimeout(
      () => setSwitching(false),
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
        ? 0
        : modeSwitchDurationMs,
    );
  };
  const toggleMode = () => changeMode(mode === "waker" ? "team" : "waker");
  const openingSearchRef = useRef(false);
  const closeSearch = () => {
    setSearchOpen(false);
    setSearchQuery("");
  };
  const openSearch = () => {
    openingSearchRef.current = true;
    setSearchOpen(true);
  };
  const handleSearchBlur = () => {
    window.setTimeout(() => {
      if (openingSearchRef.current) return;
      closeSearch();
    }, 0);
  };
  useEffect(() => {
    if (!searchOpen) return;
    const frame = window.requestAnimationFrame(() => {
      openingSearchRef.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [searchOpen]);
  const expandedCreateToolbar = (
    <div className="mt-3 flex items-center gap-2 pb-1">
      <button
        type="button"
        onClick={() => onManageEntities(mode)}
        aria-label={createLabel}
        className={cn(
          "border-border text-content-secondary hover:border-border-strong hover:bg-action-quiet-hover hover:text-content-primary focus-visible:ring-ring duration-quick ease-ui h-control-search-sm flex items-center justify-center rounded-sm border border-dashed transition-[background-color,border-color,color] outline-none focus-visible:ring-2",
          searchOpen
            ? "w-control-search-sm shrink-0"
            : "type-ui min-w-0 flex-1 gap-1.5 px-3",
        )}
      >
        <Plus className="size-icon-sm shrink-0" strokeWidth={1.5} />
        {searchOpen ? null : <span className="truncate">{createLabel}</span>}
      </button>
      {searchOpen ? (
        <SearchField
          aria-label={searchLabel}
          autoFocus
          containerClassName="min-w-0 flex-1"
          onChange={(event) => setSearchQuery(event.target.value)}
          onBlur={handleSearchBlur}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            closeSearch();
          }}
          placeholder={searchLabel}
          size="sm"
          value={searchQuery}
        />
      ) : (
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={searchLabel}
              onClick={(event) => {
                if (onOpenSearch) onOpenSearch(event.currentTarget);
                else openSearch();
              }}
              className="text-content-muted hover:bg-action-quiet-hover hover:text-content-primary focus-visible:ring-ring size-control-search-sm grid shrink-0 place-items-center rounded-sm outline-none focus-visible:ring-2"
            >
              <Search className="size-icon-sm" strokeWidth={1.5} />
            </button>
          </TooltipTrigger>
          <TooltipContent>{searchLabel}</TooltipContent>
        </Tooltip>
      )}
    </div>
  );
  const collapsedModeButton = (
    <Button
      type="button"
      disabled={switching}
      aria-label={
        mode === "waker"
          ? t("partnerNavigation.switchToTeams")
          : t("partnerNavigation.switchToWakers")
      }
      onClick={toggleMode}
      className="mt-1"
      shape="circle"
      size="icon"
      variant="ghost"
    >
      <ArrowLeftRight
        className={cn(
          "size-icon-md duration-standard transition-transform",
          switching && "rotate-180",
        )}
        strokeWidth={1.5}
      />
    </Button>
  );
  const syncIndicator = useCallback(
    (nextHoveredRailKey = hoveredRailKey) => {
      const indicator = indicatorRef.current;
      if (!indicator || !collapsed) return;
      if (activeKey) {
        indicator.style.opacity = "0";
        return;
      }
      const targetKey = nextHoveredRailKey || selectedKey;
      const item = itemRefs.current.get(targetKey);
      if (!item) {
        indicator.style.opacity = "0";
        return;
      }
      const expanded =
        targetKey === selectedKey &&
        (!nextHoveredRailKey || nextHoveredRailKey === selectedKey);
      const height = expanded
        ? partnerRailIndicatorHeight.selected
        : partnerRailIndicatorHeight.hover;
      const top = item.offsetTop + item.offsetHeight / 2 - height / 2;
      indicator.style.top = `${top}px`;
      indicator.style.height = `${height}px`;
      indicator.style.opacity = "1";
    },
    [activeKey, collapsed, hoveredRailKey, selectedKey],
  );
  const registerItemRef = useCallback(
    (key: string, node: HTMLButtonElement | null) => {
      if (node) itemRefs.current.set(key, node);
      else itemRefs.current.delete(key);
    },
    [],
  );
  useLayoutEffect(() => {
    syncIndicator();
  }, [items, navigationItems, syncIndicator]);
  useEffect(() => {
    if (!collapsed) return;
    const list = listRef.current;
    if (!list) return;
    const handleScroll = () => syncIndicator();
    list.addEventListener("scroll", handleScroll, { passive: true });
    let observer: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(handleScroll);
      observer.observe(list);
      for (const item of itemRefs.current.values()) observer.observe(item);
    }
    return () => {
      list.removeEventListener("scroll", handleScroll);
      observer?.disconnect();
    };
  }, [collapsed, navigationItems, syncIndicator]);
  const resolveDrop = ({ active, activatorEvent, over }: DragMoveEvent) => {
    if (!canReorder) return null;
    const sourceId = String(active.id);
    if (!over || sourceId === String(over.id)) return null;
    const targetId = String(over.id);
    const sourceIndex = itemKeys.indexOf(sourceId);
    const targetIndex = itemKeys.indexOf(targetId);
    if (sourceIndex < 0 || targetIndex < 0) return null;

    const crossGroup =
      groupedNavigation && groupAt(sourceIndex) !== groupAt(targetIndex);
    let placement: NavigationDropPlacement =
      sourceIndex < targetIndex ? "after" : "before";
    const keyboardTarget = keyboardDropTarget.current;
    if (crossGroup && keyboardTarget?.targetId === targetId)
      placement = keyboardTarget.placement;
    const translated = active.rect.current.translated;
    if (
      mode === "waker" &&
      (!groupedNavigation || crossGroup) &&
      translated &&
      activatorEvent instanceof MouseEvent
    ) {
      const center = translated.top + translated.height / 2;
      const targetCenter = over.rect.top + over.rect.height / 2;
      if (center !== targetCenter)
        placement = center < targetCenter ? "before" : "after";
    }
    return { sourceId, targetId, placement, crossGroup };
  };
  const previewDrop = (event: DragMoveEvent) => {
    if (keyboardDropTarget.current?.targetId !== event.over?.id)
      keyboardDropTarget.current = null;
    const drop = resolveDrop(event);
    const next = drop?.crossGroup
      ? {
          targetId: drop.targetId,
          placement: drop.placement,
          keyboard: event.activatorEvent instanceof KeyboardEvent,
        }
      : null;
    setDropTarget((current) =>
      current?.targetId === next?.targetId &&
      current?.placement === next?.placement &&
      current?.keyboard === next?.keyboard
        ? current
        : next,
    );
  };
  const clearDrag = () => {
    keyboardDropTarget.current = null;
    setActiveKey("");
    setDropTarget(null);
    syncIndicator();
  };
  const finishDrag = (event: DragEndEvent) => {
    const drop = resolveDrop(event);
    if (drop) onReorder(drop.sourceId, drop.targetId, drop.placement);
    clearDrag();
  };

  return (
    <TooltipProvider delayDuration={350}>
      <aside
        className={cn(
          "flex min-h-0 flex-col",
          !embedded && "overflow-x-hidden",
          floating
            ? "max-h-[calc(var(--radix-popover-content-available-height)-0.5rem)] min-h-0 bg-transparent"
            : !embedded && "h-full bg-transparent",
          collapsed
            ? floating
              ? "items-center"
              : "items-center px-2 pt-0 pb-2"
            : cn(
                "min-w-0",
                !embedded && "px-3 pb-2",
                showModeSwitcher && !embedded && "pt-2",
              ),
        )}
        data-collapsed={collapsed}
        data-floating={floating || undefined}
      >
        {collapsed ? (
          <div
            className={cn(
              "flex w-full shrink-0 flex-col items-center overflow-hidden px-1 pb-2",
              floating
                ? "max-h-full min-h-0 flex-1 shrink rounded-2xl bg-transparent"
                : "min-h-0 flex-1 bg-transparent",
            )}
          >
            {floating ? (
              collapsedModeButton
            ) : (
              <Tooltip>
                <TooltipTrigger asChild>{collapsedModeButton}</TooltipTrigger>
                <TooltipContent side="right">
                  {mode === "waker"
                    ? t("partnerNavigation.switchToTeams")
                    : t("partnerNavigation.switchToWakers")}
                </TooltipContent>
              </Tooltip>
            )}
            <span
              className="bg-border my-1 h-px w-6 shrink-0"
              aria-hidden="true"
            />
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={() => onManageEntities(mode)}
                  aria-label={createLabel}
                  className="border-border text-muted-foreground hover:border-border-strong hover:bg-action-quiet-hover hover:text-content-primary focus-visible:ring-ring size-control-md duration-quick ease-ui grid shrink-0 place-items-center rounded-full border border-dashed transition-[background-color,border-color,color] outline-none focus-visible:ring-2"
                >
                  <Plus className="size-icon-md" strokeWidth={1.5} />
                </button>
              </TooltipTrigger>
              <TooltipContent side="right">{createLabel}</TooltipContent>
            </Tooltip>
            <DndContext
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis]}
              sensors={sensors}
              onDragCancel={clearDrag}
              onDragEnd={finishDrag}
              onDragStart={
                canReorder
                  ? ({ active }) => {
                      setActiveKey(String(active.id));
                      indicatorRef.current?.style.setProperty("opacity", "0");
                    }
                  : undefined
              }
            >
              <nav
                aria-label={t("partnerNavigation.partnerList")}
                className={cn(
                  "group/partner-rail mt-1 flex w-full flex-col items-center",
                  "min-h-0 flex-1",
                )}
                data-motion="view"
                data-state={switching ? "open" : undefined}
                data-mode={mode}
              >
                <div
                  ref={listRef}
                  className={cn(
                    "scrollbar-hidden relative grid min-w-0 gap-1 overflow-x-hidden",
                    "min-h-0 flex-1 overflow-y-auto overscroll-contain",
                  )}
                >
                  <span
                    ref={indicatorRef}
                    aria-hidden="true"
                    className="bg-accent duration-ui ease-ui pointer-events-none absolute left-0 z-10 w-[3px] rounded-r-full opacity-0 transition-[top,height,opacity]"
                  />
                  <SortableContext
                    items={itemKeys}
                    strategy={verticalListSortingStrategy}
                  >
                    {feedbackStatus ? (
                      <EntityFeedback
                        collapsed
                        label={feedbackLabel}
                        status={feedbackStatus}
                      />
                    ) : null}
                    {navigationItems.map((item) => (
                      <EntityRow
                        key={item.key}
                        canReorder={canReorder}
                        collapsed
                        item={item}
                        onHoverEnd={() => {
                          setHoveredRailKey("");
                          syncIndicator("");
                        }}
                        onHoverStart={() => {
                          setHoveredRailKey(item.key);
                          syncIndicator(item.key);
                        }}
                        onSelectPartner={onSelectPartner}
                        onSelectTeam={onSelectTeam}
                        onShowcaseWaker={onShowcaseWaker}
                        registerItemRef={registerItemRef}
                        selected={item.key === selectedKey}
                      />
                    ))}
                  </SortableContext>
                </div>
              </nav>
              <DragOverlay>
                {activeItem ? (
                  <div className="bg-surface size-row-navigation grid place-items-center rounded-sm shadow-sm">
                    <EntityAvatar
                      mark={entityMark(activeItem)}
                      item={activeItem}
                    />
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          </div>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {showModeSwitcher && !embedded && (
              <EntityModeControl mode={mode} onChange={changeMode} />
            )}
            {!embedded && expandedCreateToolbar}
            {onRetryGroupImport && mode === "waker" ? (
              <div className="flex items-center justify-between gap-2 px-2 py-1">
                <p role="alert" className="text-content-muted type-ui">
                  {t("partnerNavigation.wakerActions.groupImportError")}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  onClick={onRetryGroupImport}
                >
                  {t("retry")}
                </Button>
              </div>
            ) : null}
            <DndContext
              accessibility={
                groupedNavigation
                  ? {
                      screenReaderInstructions: {
                        draggable: t(
                          "partnerNavigation.groupedDragInstructions",
                        ),
                      },
                    }
                  : undefined
              }
              collisionDetection={closestCenter}
              modifiers={[restrictToVerticalAxis]}
              sensors={sensors}
              onDragCancel={clearDrag}
              onDragEnd={finishDrag}
              onDragMove={groupedNavigation ? previewDrop : undefined}
              onDragOver={groupedNavigation ? previewDrop : undefined}
              onDragStart={
                canReorder
                  ? ({ active }) => setActiveKey(String(active.id))
                  : undefined
              }
            >
              {groupedNavigation ? (
                <span className="sr-only" role="status">
                  {keyboardTargetItem && dropTarget
                    ? t(
                        dropTarget.placement === "before"
                          ? "partnerNavigation.dropBefore"
                          : "partnerNavigation.dropAfter",
                        {
                          name: entityLabel(
                            keyboardTargetItem,
                            t("partnerNavigation.partner"),
                          ),
                        },
                      )
                    : null}
                </span>
              ) : null}
              <SortableContext
                items={itemKeys}
                strategy={
                  groupedNavigation
                    ? sortWithinGroups
                    : verticalListSortingStrategy
                }
              >
                <nav
                  aria-label={t(
                    embedded && mode === "team"
                      ? "partnerNavigation.filterTeams"
                      : "partnerNavigation.partnerList",
                  )}
                  className={cn(
                    "mt-1 min-h-0 min-w-0 flex-1 space-y-0.5",
                    !embedded &&
                      "scrollbar-hidden overflow-x-hidden overflow-y-auto",
                  )}
                  data-motion="view"
                  data-state={switching ? "open" : undefined}
                  data-mode={mode}
                >
                  {feedbackStatus ? (
                    <EntityFeedback
                      collapsed={false}
                      label={feedbackLabel}
                      status={feedbackStatus}
                    />
                  ) : null}
                  {!feedbackStatus && visibleItems.length === 0 ? (
                    <p className="text-content-muted type-ui px-2 py-4 text-center">
                      {t("partnerNavigation.noSearchResults")}
                    </p>
                  ) : null}
                  {groups.flatMap((group) => {
                    // Highlight across siblings so a moved row keeps its DOM identity.
                    const showGroupHighlight =
                      !group.needsMe && group.name === highlightedGroup;
                    const rows = group.items.map((item, index) => (
                      <ExpandedEntityRow
                        key={item.key}
                        canReorder={canReorder && !group.needsMe}
                        dropGroupEdge={
                          showGroupHighlight
                            ? index === group.items.length - 1
                              ? "end"
                              : "middle"
                            : undefined
                        }
                        dropPlacement={
                          dropTarget?.targetId === item.key
                            ? dropTarget.placement
                            : undefined
                        }
                        item={item}
                        onOpenRequest={
                          group.needsMe ? onOpenRequest : undefined
                        }
                        onSelectPartner={onSelectPartner}
                        onSelectTeam={onSelectTeam}
                        onShowcaseWaker={onShowcaseWaker}
                        mainConversationActive={
                          mainConversationActive && item.key === selectedKey
                        }
                        renderWakerRow={renderWakerRow}
                        renderTeamRow={renderTeamRow}
                        selected={item.key === selectedKey}
                      />
                    ));
                    if (!rows.length || (!groupedNavigation && !group.needsMe))
                      return rows;
                    return [
                      <h3
                        key={group.needsMe ? "needs-me" : `group:${group.name}`}
                        aria-label={
                          group.needsMe
                            ? t("partnerNavigation.needsMeHeading", {
                                count: rows.length,
                              })
                            : undefined
                        }
                        data-sidebar-work-motion-row={embedded || undefined}
                        data-drop-group={
                          showGroupHighlight ? "start" : undefined
                        }
                        className={cn(
                          "text-muted-foreground type-caption px-3 pt-2 pb-1",
                          group.needsMe && "flex min-w-0 items-center gap-2",
                          showGroupHighlight &&
                            "relative before:-bottom-0.5 before:rounded-t-md before:border-t",
                          showGroupHighlight && dropGroupHighlight,
                        )}
                      >
                        <span className="block truncate">
                          {group.needsMe
                            ? t("partnerNavigation.needsMe")
                            : group.name ||
                              t("partnerNavigation.wakerActions.ungrouped")}
                        </span>
                        {group.needsMe ? (
                          <CountBadge
                            count={rows.length}
                            max={rows.length}
                            variant="warning"
                            className="bg-warning text-warning-foreground"
                          />
                        ) : null}
                      </h3>,
                      ...rows,
                      group.needsMe && navigationItems.length ? (
                        <hr
                          key="needs-me-divider"
                          className="border-border mx-2 my-2"
                        />
                      ) : null,
                    ];
                  })}
                </nav>
              </SortableContext>
              <DragOverlay dropAnimation={groupedNavigation ? null : undefined}>
                {activeItem ? (
                  <div className="bg-surface flex min-w-40 items-center gap-2 rounded-md p-2 shadow-sm">
                    <EntityAvatar
                      mark={entityMark(activeItem)}
                      item={activeItem}
                      size="navigation"
                    />
                    <span className="type-body truncate">
                      {entityLabel(activeItem, t("partnerNavigation.partner"))}
                    </span>
                  </div>
                ) : null}
              </DragOverlay>
            </DndContext>
          </div>
        )}

        {history}
      </aside>
    </TooltipProvider>
  );
});

function EntityModeControl({
  mode,
  onChange,
}: {
  mode: NavigationEntity["kind"];
  onChange: (mode: NavigationEntity["kind"]) => void;
}) {
  const { t } = useTranslation("common");
  return (
    <SegmentedControl
      appearance="shell"
      ariaLabel={t("partnerNavigation.entityMode")}
      distribution="fill"
      onValueChange={onChange}
      options={[
        { label: t("partnerNavigation.wakers"), value: "waker" },
        { label: t("partnerNavigation.teams"), value: "team" },
      ]}
      size="sm"
      value={mode}
    />
  );
}

type FloatingEntityNavigationProps = Omit<
  EntityNavigationProps,
  "collapsed" | "floating" | "history"
> & {
  renderEntityChats?: (
    item: NavigationEntity,
    onBack: () => void,
    onClose: () => void,
  ) => ReactNode;
  selectedItem?: NavigationEntity;
};

export function FloatingEntityNavigation({
  items,
  mode,
  onManageEntities,
  renderEntityChats,
  onSelectPartner,
  onSelectTeam,
  onShowcaseWaker,
  selectedItem,
  ...props
}: FloatingEntityNavigationProps) {
  const { t } = useTranslation("common");
  const [open, setOpen] = useState(false);
  const [conversationEntityKey, setChatEntityKey] = useState("");
  const conversationEntity = items.find(
    (item) => item.key === conversationEntityKey,
  );
  const selectedLabel = selectedItem
    ? entityLabel(
        selectedItem,
        selectedItem.kind === "waker"
          ? t("partnerNavigation.partner")
          : t("partnerNavigation.team"),
      )
    : "";
  const triggerLabel = selectedItem
    ? t("partnerNavigation.openEntitySwitcherWithCurrent", {
        name: selectedLabel,
      })
    : t("partnerNavigation.openEntitySwitcher");
  const launcherLabel =
    mode === "waker"
      ? t("partnerNavigation.selectWaker")
      : t("partnerNavigation.selectTeam");
  const selectedMark = selectedItem && entityMark(selectedItem);
  const selectedStatus =
    selectedMark?.kind === "action"
      ? "waiting"
      : selectedMark?.kind === "working"
        ? "running"
        : "idle";
  const closePopover = () => {
    setChatEntityKey("");
    setOpen(false);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setChatEntityKey("");
      }}
    >
      <PopoverTrigger asChild>
        <Button
          aria-label={triggerLabel}
          className="group/launcher hover:w-control-launcher focus-visible:w-control-launcher relative transition-[width,background-color,color,box-shadow,opacity]"
          data-activity-state={selectedStatus}
          shape="corner"
          size="icon-lg"
          type="button"
          variant="launcher"
        >
          <span className="size-control-lg relative grid shrink-0 place-items-center">
            <UsersRound className="size-icon-lg" strokeWidth={1.5} />
            {selectedItem ? (
              <ConversationAttentionMark
                mark={selectedMark}
                className="pointer-events-none absolute top-3 right-3 translate-x-1/2 -translate-y-1/2"
                variant="avatar"
              />
            ) : null}
          </span>
          <span
            aria-hidden="true"
            className="type-ui -translate-x-1 pr-4 whitespace-nowrap opacity-0 transition-[opacity,transform] group-hover/launcher:translate-x-0 group-hover/launcher:opacity-100 group-focus-visible/launcher:translate-x-0 group-focus-visible/launcher:opacity-100"
            data-launcher-label
          >
            {launcherLabel}
          </span>
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        aria-label={t(
          conversationEntity
            ? "partnerNavigation.conversationHistory"
            : "partnerNavigation.entitySwitcher",
        )}
        collisionPadding={16}
        side="top"
        sideOffset={8}
        variant="navigation"
      >
        {conversationEntity && renderEntityChats ? (
          renderEntityChats(
            conversationEntity,
            () => setChatEntityKey(""),
            closePopover,
          )
        ) : (
          <EntityNavigation
            {...props}
            collapsed
            floating
            items={items}
            mode={mode}
            onManageEntities={(currentMode) => {
              setOpen(false);
              onManageEntities(currentMode);
            }}
            onSelectPartner={(partnerId) => {
              const item = items.find(
                (candidate) =>
                  candidate.kind === "waker" && candidate.id === partnerId,
              );
              if (item && renderEntityChats) {
                setChatEntityKey(item.key);
                return;
              }
              setOpen(false);
              onSelectPartner(partnerId);
            }}
            onSelectTeam={(channelId) => {
              const item = items.find(
                (candidate) =>
                  candidate.kind === "team" && candidate.id === channelId,
              );
              if (item && renderEntityChats) {
                setChatEntityKey(item.key);
                return;
              }
              setOpen(false);
              onSelectTeam(channelId);
            }}
            onShowcaseWaker={(waker, origin) => {
              onShowcaseWaker?.(waker, origin);
              setOpen(false);
            }}
          />
        )}
      </PopoverContent>
    </Popover>
  );
}
