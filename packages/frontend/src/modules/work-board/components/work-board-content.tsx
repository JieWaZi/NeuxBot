import {
  CircleAlert,
  CircleCheck,
  CircleMinus,
  CirclePause,
  LoaderCircle,
} from "lucide-react";
import { InboxStyle, Spark } from "#affectui/agent-inbox-clean";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { localizedDateTimeFormat } from "@/shared/i18n/format";
import { Link, useLocation } from "react-router-dom";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsWorkBoardAttention as Attention } from "@/shared/api/generated/types.gen";
import { cn } from "@/shared/lib/cn";
import { useReducedMotionPreference } from "@/shared/hooks/use-reduced-motion-preference";

import {
  WorkBoardInboxCard,
  resultReadingTarget,
  workIdentity,
  type InboxItem,
} from "./work-board-inbox-card";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  refreshWorkBoardFocus,
  WorkBoardFocusIncomplete,
  workBoardFocusHeadLimit,
  workBoardFocusOptions,
  type WorkBoardMode,
  type WorkBoardSummary as Summary,
  type WorkBoardEntry as Entry,
} from "../api/queries";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { ChatReadingLink } from "@/shared/api/chat-reading";
import {
  refreshQueryFromEvent,
  useQueryEvents,
} from "@/shared/api/use-query-events";
import { workspaceAttentionResource } from "@/shared/api/reading-queries";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { WorkExecutorAvatar } from "./work-executor-avatar";
import { MarkViewedDialog } from "./mark-viewed-dialog";
import {
  mainConversationWorkOwner,
  workAttentionHref,
  workEntryHref,
} from "../model/navigation";
import { PaginatedTable } from "@/shared/ui/paginated-table";
import type { PaginationProps } from "@/shared/ui/pagination";
import {
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
  TableLoadingCaption,
  TableLoadingRows,
} from "@/shared/ui/table";

const fullTime = localizedDateTimeFormat({
  dateStyle: "medium",
  timeStyle: "short",
});

function ResultTime({ at }: { at?: number }) {
  if (!at) return null;
  const absolute = fullTime.format(at);
  return (
    <time dateTime={new Date(at).toISOString()} className="whitespace-nowrap">
      {absolute}
    </time>
  );
}

const shortTime = localizedDateTimeFormat({
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
function CompactRecordInfo({
  source,
  name,
  at,
}: {
  source?: string;
  name?: string;
  at?: number;
}) {
  const { t } = useTranslation("workBoard");
  return (
    <p className="type-caption text-content-muted mt-1 flex flex-wrap gap-x-1.5 @[680px]/records:hidden">
      <span className="truncate">
        {[name, t(source ?? "chat")].filter(Boolean).join(" · ")}
      </span>
      {at ? (
        <time dateTime={new Date(at).toISOString()} title={fullTime.format(at)}>
          {shortTime.format(at)}
        </time>
      ) : null}
    </p>
  );
}

function WorkState({ entry }: { entry: Entry }) {
  const { t } = useTranslation("workBoard");
  const state =
    entry.activity === "running" || entry.activity === "waiting"
      ? entry.activity
      : entry.lastStatus === "failed"
        ? "failed"
        : entry.lastStatus === "canceled" || entry.lastStatus === "cancelled"
          ? "cancelled"
          : entry.lastStatus === "completed" || entry.lastStatus === "succeeded"
            ? "succeeded"
            : "idle";
  const Icon = {
    running: LoaderCircle,
    waiting: CirclePause,
    failed: CircleAlert,
    cancelled: CircleMinus,
    succeeded: CircleCheck,
    idle: CircleMinus,
  }[state];
  return (
    <span className="type-ui inline-flex items-center gap-1.5 align-middle whitespace-nowrap">
      <Icon
        aria-hidden
        className={cn(
          "size-icon-sm shrink-0",
          {
            running: "text-link motion-safe:animate-spin",
            waiting: "text-status-warning-content",
            failed: "text-status-danger-content",
            cancelled: "text-content-muted",
            succeeded: "text-status-success-content",
            idle: "text-content-secondary",
          }[state],
        )}
      />
      {t(state)}
    </span>
  );
}

const focusVisibleRows = 5;

function WorkBoardFocusLoading() {
  const { t } = useTranslation("workBoard");
  const [revealed, setRevealed] = useState(false);
  useEffect(() => {
    // 快速读取只保留布局，避免骨架刚出现就被结果替换；慢读取仍展示加载状态。
    const timer = window.setTimeout(() => setRevealed(true), 140);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={t("loadingRecords")}
      className="grid min-h-24 flex-1 content-center px-3 py-2"
    >
      <div hidden={!revealed}>
        <div className="grid gap-3">
          <Skeleton className="h-4 w-3/4" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      </div>
    </div>
  );
}

function useWorkBoardFocusEvents(
  mode: Exclude<WorkBoardMode, "all">,
  expanded: boolean,
  active: boolean,
  isBrowsingDeep: () => boolean,
) {
  const client = useQueryClient();
  const read = useCallback(
    () => refreshWorkBoardFocus(client, mode, isBrowsingDeep),
    [client, mode, isBrowsingDeep],
  );
  useQueryEvents({
    topic: "work-board",
    resource: workspaceAttentionResource,
    queryKeys: expanded ? [workBoardFocusOptions(mode).queryKey] : [],
    eventTypes: ["work-board.changed"],
    authority: true,
    active,
    read,
  });
  return useCallback(
    (signal?: AbortSignal) =>
      refreshQueryFromEvent(
        client,
        workBoardFocusOptions(mode).queryKey,
        read,
        0,
        signal,
      ),
    [client, mode, read],
  );
}

function InboxHeading({
  label,
  count,
  pending,
}: {
  label: string;
  count?: number;
  pending: boolean;
}) {
  return (
    <h3 className="ui-aic__lane-head">
      <span className="ui-aic__lane-spark">
        <Spark />
      </span>
      <span className="ui-aic__lane-name">{label}</span>
      {typeof count === "number" ? (
        <span aria-live="polite" className="ui-aic__count">
          {count}
        </span>
      ) : pending ? (
        <Skeleton className="h-4 w-6" />
      ) : null}
    </h3>
  );
}
function InboxEmpty({ label }: { label: string }) {
  return <p className="ui-aic__empty">{label}</p>;
}

type RenderItem = (item: InboxItem, paged?: boolean) => ReactNode;
type Lane = InboxItem["lane"];

// 同一工作可能有多条待办。只对唯一对应的工作做跨栏过渡，先在原位置更新状态。
function usePlacedItems(summary: Summary | undefined, animate: boolean) {
  const items: InboxItem[] = [
    ...(summary?.actionPreview ?? []).map((entry) => ({
      lane: "attention" as const,
      entry,
    })),
    ...(summary?.runningPreview ?? []).map((entry) => ({
      lane: "running" as const,
      entry,
    })),
    ...(summary?.awaitingViewPreview ?? []).map((entry) => ({
      lane: "results" as const,
      entry,
    })),
  ];
  const owners = new Map<string, Lane | null>();
  for (const item of items) {
    const key = workIdentity(item.entry);
    owners.set(key, owners.has(key) ? null : item.lane);
  }
  const [placed, setPlaced] = useState(owners);
  // 新增和移除立即参与布局，只有已有任务跨栏时才保留原位置。
  const changed =
    placed.size !== owners.size ||
    [...owners].some(([key, lane]) => placed.get(key) !== lane);
  const moving =
    animate &&
    [...owners].some(
      ([key, lane]) => lane && placed.get(key) && placed.get(key) !== lane,
    );
  if (changed && !moving) setPlaced(owners);
  const destination = JSON.stringify(
    [...owners].sort(([a], [b]) => a.localeCompare(b)),
  );
  useEffect(() => {
    if (!moving) return;
    const timer = window.setTimeout(
      () => setPlaced(new Map(JSON.parse(destination))),
      900,
    );
    return () => window.clearTimeout(timer);
  }, [destination, moving]);
  const lanes: Record<Lane, InboxItem[]> = {
    attention: [],
    running: [],
    results: [],
  };
  for (const item of items) {
    const key = workIdentity(item.entry);
    const lane = animate && owners.get(key) ? placed.get(key) : null;
    lanes[lane ?? item.lane].push(item);
  }
  return { owners, lanes };
}

export function WorkBoardOverview({
  view,
  onMoreRunning,
  onMoreResults,
  summary,
  pending,
  active,
  error,
  onRetry,
}: {
  view: "board" | "list";
  onMoreRunning: () => void;
  onMoreResults: () => void;
  summary?: Summary;
  pending: boolean;
  active: boolean;
  error?: string;
  onRetry: () => void;
}) {
  const { t } = useTranslation("workBoard");
  const scope = useId();
  const reduced = useReducedMotionPreference(active);
  const motion = active && !reduced;
  const { owners, lanes } = usePlacedItems(summary, motion);
  const renderItem: RenderItem = (item, paged = false) => {
    const owner = workIdentity(item.entry);
    const unique = !paged && owners.get(owner);
    const key = unique
      ? owner
      : item.lane +
        ":" +
        owner +
        (item.lane === "attention" ? ":" + item.entry.id : "");
    return (
      <WorkBoardInboxCard
        key={key}
        item={item}
        layoutId={motion && unique ? scope + ":" + owner : undefined}
        transition={{ duration: 0.56, ease: [0.32, 0.72, 0.24, 1] }}
      />
    );
  };
  const navigationState: unknown = useLocation().state;
  const openToken =
    navigationState &&
    typeof navigationState === "object" &&
    "workBoardOpenToken" in navigationState &&
    typeof navigationState.workBoardOpenToken === "string"
      ? navigationState.workBoardOpenToken
      : undefined;
  return (
    <section aria-label={t("currentWork")} className="min-w-0">
      {error ? (
        <div
          role="status"
          className="text-content-secondary type-ui mb-3 flex items-center gap-2"
        >
          {error}
          <Button size="sm" variant="ghost" onClick={onRetry}>
            {t("retry")}
          </Button>
        </div>
      ) : null}

      <InboxStyle />
      <div className="ui-aic" data-view={view}>
        <div className="ui-aic__lanes">
          <WorkBoardFocusPanel
            summary={summary}
            pending={pending}
            active={active}
            openToken={openToken}
            preview={lanes.attention}
            renderItem={renderItem}
          />
          {(["running", "results"] as const).map((lane) => {
            const results = lane === "results";
            const label = t(lane);
            const rows = lanes[lane];
            const total = results
              ? summary?.awaitingViewWorkCount
              : summary?.runningCount;
            const canMarkRead = results && (total ?? 0) > 0;
            const preview = results
              ? summary?.awaitingViewPreview
              : summary?.runningPreview;
            const count =
              total === undefined
                ? undefined
                : Math.max(0, total - (preview?.length ?? 0) + rows.length);
            const hasMore = (total ?? 0) > (preview?.length ?? 0);
            return (
              <section
                className="ui-aic__lane"
                key={lane}
                aria-label={label}
                aria-busy={pending}
              >
                <InboxHeading label={label} count={count} pending={pending} />
                {rows.length ? (
                  <ul className="ui-aic__cards">
                    {rows.map((item) => renderItem(item))}
                  </ul>
                ) : pending ? (
                  <WorkBoardFocusLoading />
                ) : (
                  <InboxEmpty
                    label={t(
                      count || !summary
                        ? "overviewUnavailable"
                        : results
                          ? "resultsEmpty"
                          : "runningEmpty",
                    )}
                  />
                )}
                {(hasMore || canMarkRead) && (
                  <div className="flex flex-wrap items-center justify-center gap-1 pt-1">
                    {canMarkRead && (
                      <MarkViewedDialog
                        active={active}
                        visible
                        confirm={false}
                      />
                    )}
                    {hasMore && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={t(results ? "moreResults" : "moreRunning")}
                        onClick={results ? onMoreResults : onMoreRunning}
                      >
                        {t("more")}
                      </Button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function WorkBoardFocusPanel({
  preview,
  renderItem,
  summary,
  pending,
  active,
  openToken,
}: {
  preview: InboxItem[];
  renderItem: RenderItem;
  summary?: Summary;
  pending: boolean;
  active: boolean;
  openToken?: string;
}) {
  const { t } = useTranslation("workBoard");
  const sceneActive = useRouteSceneActive();
  const focusMode = "action";
  const count = summary?.pendingRequestCount;
  const label = t("needsAction");
  const client = useQueryClient();
  const focusOptions = workBoardFocusOptions(focusMode);
  const { dataUpdateCount = 0, errorUpdateCount = 0 } =
    client.getQueryState(focusOptions.queryKey) ?? {};
  const [expansion, setExpansion] = useState<{
    openToken?: string;
    dataUpdateCount: number;
    errorUpdateCount: number;
    deep: boolean;
  }>();
  const inScene = sceneActive && expansion && expansion.openToken === openToken;
  const canExpand = (count ?? 0) > focusVisibleRows;
  const deep = Boolean(inScene && expansion?.deep);
  const paged = Boolean(
    inScene && (canExpand || deep || summary?.complete !== true),
  );
  const focusQuery = useInfiniteQuery({
    ...focusOptions,
    enabled: false,
    subscribed: active && paged,
  });
  if (expansion && !paged) setExpansion(undefined);
  const listRef = useRef<HTMLUListElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const isBrowsingDeep = useCallback(() => {
    const viewport = viewportRef.current;
    const boundary = listRef.current?.children.item(workBoardFocusHeadLimit);
    return Boolean(
      viewport &&
      viewport.scrollTop > 0 &&
      boundary &&
      boundary.getBoundingClientRect().top <=
        (headerRef.current?.getBoundingClientRect().bottom ??
          viewport.getBoundingClientRect().top),
    );
  }, []);
  const refreshFocus = useWorkBoardFocusEvents(
    focusMode,
    paged,
    active && paged && !deep,
    isBrowsingDeep,
  );
  // 首次展开沿用摘要预览，直到当前展开取得新的权威页面。
  const pages =
    paged && expansion && dataUpdateCount > expansion.dataUpdateCount
      ? focusQuery.data?.pages
      : undefined;
  const focusError =
    paged && expansion && errorUpdateCount > expansion.errorUpdateCount
      ? focusQuery.error
      : null;
  const waitingForFocus = paged && !pages && !focusError;
  useEffect(() => {
    if (!active || !waitingForFocus) return;
    const controller = new AbortController();
    void refreshFocus(controller.signal).catch(() => {});
    return () => controller.abort();
  }, [active, refreshFocus, waitingForFocus]);
  const focusIncomplete =
    focusError instanceof WorkBoardFocusIncomplete ||
    pages?.some(
      (page) => page.complete === false && page.incompleteReason !== "isolated",
    );
  const rows: InboxItem[] =
    pages?.flatMap((page) =>
      (page.attention ?? []).map((entry) => ({
        lane: "attention" as const,
        entry,
      })),
    ) ?? preview;
  const rowCount = rows.length;
  const [focusMaxHeight, setFocusMaxHeight] = useState<number>();

  useLayoutEffect(() => {
    if (viewportRef.current) viewportRef.current.scrollTop = 0;
  }, [openToken, sceneActive]);
  useLayoutEffect(() => {
    if (!active || !paged) return;
    const rows = Array.from({ length: focusVisibleRows }, (_, index) =>
      listRef.current?.children.item(index),
    ).filter((row): row is Element => Boolean(row));
    const last = rows[focusVisibleRows - 1];
    const viewport = viewportRef.current;
    if (!last || !viewport) {
      setFocusMaxHeight(undefined);
      return;
    }
    const measure = () => {
      const padding =
        Number.parseFloat(getComputedStyle(viewport).paddingBottom) || 0;
      const height =
        last.getBoundingClientRect().bottom -
        viewport.getBoundingClientRect().top +
        viewport.scrollTop +
        padding;
      setFocusMaxHeight(height > 0 ? Math.ceil(height) : undefined);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    if (headerRef.current) observer.observe(headerRef.current);
    if (listRef.current) observer.observe(listRef.current);
    for (const row of rows) observer.observe(row);
    return () => observer.disconnect();
  }, [active, paged, rowCount, summary, focusError, focusQuery.dataUpdatedAt]);

  const loading = pending || waitingForFocus;
  return (
    <section className="min-w-0">
      <div
        ref={viewportRef}
        role="region"
        aria-label={label}
        aria-busy={loading || (paged && focusQuery.isFetching)}
        tabIndex={canExpand || paged ? 0 : undefined}
        style={
          paged && focusMaxHeight ? { maxHeight: focusMaxHeight } : undefined
        }
        onScroll={(event) => {
          const viewport = event.currentTarget;
          if (!active || !expansion || !pages) return;
          const nextDeep = isBrowsingDeep();
          if (nextDeep !== deep) setExpansion({ ...expansion, deep: nextDeep });
          if (
            focusQuery.hasNextPage &&
            !focusQuery.isFetching &&
            !focusQuery.isError &&
            !focusIncomplete &&
            viewport.scrollHeight -
              viewport.scrollTop -
              viewport.clientHeight <=
              viewport.clientHeight
          )
            void focusQuery.fetchNextPage({ cancelRefetch: false });
        }}
        className={cn(
          "focus-visible:ring-ring ui-aic__lane flex min-w-0 flex-col outline-none focus-visible:ring-2 focus-visible:ring-inset",
          paged &&
            "max-h-work-board-focus-list overflow-y-auto overscroll-y-auto",
        )}
      >
        <div
          ref={headerRef}
          className={cn(
            "ui-aic__lane-header shrink-0 rounded-t-xl",
            paged && "sticky top-0 z-10",
          )}
        >
          <InboxHeading
            label={label}
            count={
              count === undefined
                ? undefined
                : Math.max(
                    0,
                    count -
                      (summary?.actionPreview?.length ?? 0) +
                      preview.length,
                  )
            }
            pending={pending}
          />
        </div>
        {focusError || focusIncomplete ? (
          <div
            role="alert"
            className="bg-surface-raised text-destructive type-body flex items-center justify-between gap-2 rounded-md px-3 py-2"
          >
            {focusIncomplete
              ? t("attentionIncomplete")
              : localApiErrorMessage(focusError, t("loadFailed"))}
            <Button
              size="sm"
              variant="surface"
              disabled={focusQuery.isFetching}
              onClick={() => {
                if (focusQuery.isFetchNextPageError)
                  void focusQuery.fetchNextPage({ cancelRefetch: false });
                else void refreshFocus().catch(() => {});
              }}
            >
              {t("retry")}
            </Button>
          </div>
        ) : null}
        {rowCount ? (
          <ul ref={listRef} className="ui-aic__cards shrink-0">
            {rows.map((item) => renderItem(item, paged))}
          </ul>
        ) : loading ? (
          <WorkBoardFocusLoading />
        ) : (
          <InboxEmpty
            label={t(
              focusIncomplete ||
                (!summary?.complete && summary?.incompleteReason !== "isolated")
                ? "noSyncedItems"
                : "attentionEmpty",
            )}
          />
        )}
        {canExpand && !paged && (
          <div className="flex shrink-0 items-center justify-center pt-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={(event) => {
                if (event.detail === 0)
                  viewportRef.current?.focus({ preventScroll: true });
                setExpansion({
                  openToken,
                  dataUpdateCount,
                  errorUpdateCount,
                  deep: false,
                });
              }}
            >
              {t("more")}
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

/** 工作记录复用共享表格与分页，空状态仍保留列标题和当前筛选上下文。 */
export function WorkBoardTable({
  mode,
  entries,
  attention,
  pagination,
  empty,
  pending,
}: {
  mode: WorkBoardMode;
  entries?: Entry[];
  attention?: Attention[];
  pagination?: PaginationProps;
  empty?: ReactNode;
  pending?: boolean;
}) {
  const { t } = useTranslation("workBoard");
  const isAttention = mode === "action";
  return (
    <PaginatedTable
      aria-label={t("records")}
      aria-busy={pending || undefined}
      className="table-fixed @max-[680px]/records:[&_tr>*]:px-2 @max-[680px]/records:[&_tr>:is(:nth-child(2),:nth-child(3),:nth-child(5))]:hidden [&_tr>:nth-child(2)]:w-20 [&_tr>:nth-child(3)]:w-24 [&_tr>:nth-child(4)]:w-24 [&_tr>:nth-child(5)]:w-48 [&_tr>:nth-child(6)]:w-24 [&_tr>:nth-child(6)]:text-center [&_tr>:nth-child(6)]:whitespace-nowrap"
      pagination={pagination}
    >
      {pending ? <TableLoadingCaption label={t("loadingRecords")} /> : null}
      <TableHeader>
        <TableRow>
          {[
            "titleColumn",
            "executor",
            "source",
            isAttention ? "requestKind" : "state",
            mode === "awaiting_view"
              ? "resultTime"
              : isAttention
                ? "waitingTime"
                : "time",
            "operation",
          ].map((key) => (
            <TableHead key={key}>{t(key)}</TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {pending ? (
          <TableLoadingRows columnCount={6} />
        ) : empty ? (
          <TableRow>
            <TableCell colSpan={6}>{empty}</TableCell>
          </TableRow>
        ) : isAttention ? (
          attention?.map((entry) => (
            <TableRow key={entry.id} className="hover:bg-muted/50">
              <TableCell className="max-w-64">
                <Link
                  className="hover:text-link block truncate font-medium"
                  title={entry.title}
                  to={workAttentionHref(entry)}
                >
                  {entry.title || t("untitled")}
                </Link>
                <CompactRecordInfo
                  source={entry.source}
                  name={
                    entry.runtimeId
                      ? runtimeDisplayName({ id: entry.runtimeId })
                      : entry.actorName
                  }
                  at={entry.createdAt}
                />
                {entry.workTitle && entry.workTitle !== entry.title && (
                  <p className="type-caption text-content-secondary mt-1 truncate">
                    {entry.workTitle}
                  </p>
                )}
              </TableCell>
              <TableCell>
                <WorkExecutorAvatar
                  name={entry.actorName ?? ""}
                  kind={entry.wakerId ? "waker" : undefined}
                  runtimeId={entry.runtimeId}
                  ownerKind={entry.ownerKind}
                  executorId={
                    entry.wakerId ||
                    entry.executorId ||
                    entry.workflowId ||
                    entry.channelId
                  }
                  size="xs"
                />
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {t(entry.source ?? "chat")}
              </TableCell>
              <TableCell>
                <Badge variant="warning">{t(entry.kind ?? "input")}</Badge>
              </TableCell>
              <TableCell>
                <ResultTime at={entry.createdAt} />
              </TableCell>
              <TableCell>
                <Button
                  asChild
                  variant="ghost"
                  size="sm"
                  className="px-1.5 whitespace-nowrap"
                >
                  <Link to={workAttentionHref(entry)}>{t("handle")}</Link>
                </Button>
              </TableCell>
            </TableRow>
          ))
        ) : (
          entries?.map((entry) => {
            const unread = Boolean(entry.unreadMessageCount);
            return (
              <TableRow
                key={entry.ownerKind + ":" + entry.ownerId}
                className="hover:bg-muted/50"
              >
                <TableCell className="max-w-64">
                  <ChatReadingLink
                    {...resultReadingTarget(entry)}
                    className="hover:text-link block truncate font-medium"
                    title={entry.title}
                    to={workEntryHref(entry, mode === "awaiting_view")}
                  >
                    {entry.title || t("untitled")}
                  </ChatReadingLink>
                  <CompactRecordInfo
                    source={entry.source}
                    name={
                      entry.runtimeId
                        ? runtimeDisplayName({ id: entry.runtimeId })
                        : entry.executorName
                    }
                    at={entry.updatedAt}
                  />
                  {unread ? (
                    <p className="type-caption text-success mt-1">
                      {t("unread")}
                    </p>
                  ) : null}
                </TableCell>
                <TableCell>
                  <span className="inline-flex items-center gap-2 whitespace-nowrap">
                    <WorkExecutorAvatar
                      name={entry.executorName ?? ""}
                      runtimeId={entry.runtimeId}
                      ownerKind={entry.ownerKind}
                      kind={
                        entry.channelId
                          ? "team"
                          : mainConversationWorkOwner(entry)?.kind
                      }
                      executorId={
                        entry.executorId || entry.wakerId || entry.channelId
                      }
                      size="xs"
                    />
                  </span>
                </TableCell>
                <TableCell className="whitespace-nowrap">
                  {t(entry.source ?? "chat")}
                </TableCell>
                <TableCell>
                  <WorkState entry={entry} />
                </TableCell>
                <TableCell>
                  <ResultTime at={entry.updatedAt} />
                </TableCell>
                <TableCell>
                  <Button
                    asChild
                    variant="ghost"
                    size="sm"
                    className="px-1.5 whitespace-nowrap"
                  >
                    <ChatReadingLink
                      {...resultReadingTarget(entry)}
                      to={workEntryHref(
                        entry,
                        mode === "awaiting_view" || unread,
                      )}
                    >
                      {t(mode === "awaiting_view" || unread ? "view" : "open")}
                    </ChatReadingLink>
                  </Button>
                </TableCell>
              </TableRow>
            );
          })
        )}
      </TableBody>
    </PaginatedTable>
  );
}
