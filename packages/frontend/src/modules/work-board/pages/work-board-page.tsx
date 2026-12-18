import { MultiSelect } from "@/shared/ui/multi-select";
import { Select } from "@/shared/ui/select";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { useWorkBoardDateBoundary } from "../model/use-work-board-date-boundary";
import { useQuery } from "@tanstack/react-query";
import {
  Columns3,
  FolderSearch,
  Inbox,
  Table2,
  CircleAlert,
  RefreshCw,
  List,
  ListTodo,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useSearchParams } from "react-router-dom";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { useVisibleScene } from "@/shared/api/chat-reading";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { workspaceAttentionResource } from "@/shared/api/reading-queries";
import {
  workBoardKeys,
  workBoardListOptions,
  workBoardSummaryOptions,
  type WorkBoardMode,
} from "../api/queries";
import { MarkViewedDialog } from "../components/mark-viewed-dialog";
import {
  localDateRangeBounds,
  normalizeDateInput,
} from "@/shared/lib/local-date";
import { Button } from "@/shared/ui/button";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import { EmptyState } from "@/shared/ui/empty-state";
import type { PaginationProps } from "@/shared/ui/pagination";
import {
  ResourcePageSearchField,
  ResourcePageSurface,
} from "@/shared/ui/resource-page";
import { Toolbar } from "@/shared/ui/toolbar";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { ExecutorFilter } from "../components/executor-filter";
import {
  WorkBoardOverview,
  WorkBoardTable,
} from "../components/work-board-content";

import { useWorkBoardOverview } from "../model/use-work-board-overview";
import { WorkBoardMetrics } from "../components/work-board-metrics";
import { RetainedPresence } from "@/shared/ui/retained-presence";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

const requestStates: readonly string[] = ["approval", "input"];
const listParameters = [
  "mode",
  "source",
  "query",
  "executorId",
  "states",
  "from",
  "to",
  "page",
  "pageSize",
  "cursor",
  "view",
];

export function WorkBoardPage() {
  const { t } = useTranslation("workBoard");
  const { state: navigationState, key: routeKey } = useLocation();
  const [params, setParams] = useSearchParams();
  const active = useVisibleScene();
  const showRecords =
    params.get("tab") === "all" ||
    (params.get("tab") !== "current" &&
      listParameters.some((key) => params.has(key)));
  const viewHeader = useRef<HTMLElement>(null);
  const [stacked, setStacked] = useState(false);
  useEffect(() => {
    const header = viewHeader.current;
    if (!header || !active || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setStacked(entry.contentRect.width <= 620);
    });
    observer.observe(header);
    return () => observer.disconnect();
  }, [active]);
  const inboxView =
    stacked || params.get("layout") === "list" ? "list" : "board";
  const mode: WorkBoardMode =
    params.get("mode") === "action"
      ? "action"
      : params.get("mode") === "awaiting_view"
        ? "awaiting_view"
        : "all";
  const executorId = params.get("executorId") ?? "";
  const executorKind = params.get("executorKind") ?? "";
  const source = params.get("source") ?? "";
  const text = params.get("query") ?? "";
  const pendingSearch = useRef<{ routeKey: string; text: string }>(null);
  const currentSearch = () =>
    pendingSearch.current?.routeKey === routeKey
      ? pendingSearch.current.text
      : text;
  const pageCursors = useRef(new Map<number, string>());
  // 旧交付视图的游标只适用于当时的结果范围。
  const requestedPage =
    params.get("view") === "deliveries" ? 1 : Number(params.get("page") ?? 1);
  const page =
    Number.isSafeInteger(requestedPage) && requestedPage > 0
      ? requestedPage
      : 1;
  const cursor = page > 1 ? (params.get("cursor") ?? "") : "";
  const requestedSize = Number(params.get("pageSize") ?? 10);
  const pageSize = [10, 20, 50].includes(requestedSize) ? requestedSize : 10;
  const from = normalizeDateInput(params.get("from"));
  const to = normalizeDateInput(params.get("to"));
  const dates = localDateRangeBounds(from, to);
  const states = (params.get("states") ?? "").split(",").filter(Boolean);
  const pendingStates = states.filter((value) => requestStates.includes(value));
  const selectedStates =
    mode === "action"
      ? pendingStates.length
        ? pendingStates
        : requestStates
      : mode === "awaiting_view"
        ? ["awaiting_view"]
        : states;
  const filters = {
    executorId: executorId || undefined,
    source: source || undefined,
    query: text,
  };
  const listOptions = workBoardListOptions({
    ...filters,
    mode,
    limit: pageSize,
    cursor: cursor || undefined,
    page: cursor ? undefined : page,
    ...(mode === "all"
      ? {
          from: dates.start,
          to: dates.end,
          states: states.join(",") || undefined,
        }
      : mode === "action"
        ? { states: pendingStates.join(",") || undefined }
        : {}),
  });
  const list = useQuery({
    ...listOptions,
    enabled: active && showRecords && (mode !== "all" || dates.valid),
    subscribed: active && showRecords,
  });
  useEffect(() => {
    const total = list.data?.totalSize;
    if (
      !active ||
      !showRecords ||
      !list.isSuccess ||
      list.data?.complete === false ||
      list.isFetching ||
      typeof total !== "number" ||
      (mode === "all" && !dates.valid)
    )
      return;
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    if (page <= lastPage) return;
    // 处理或阅读使末页消失后，实际请求与页码一起回到有效页。
    pageCursors.current.clear();
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.delete("cursor");
        if (lastPage > 1) next.set("page", String(lastPage));
        else next.delete("page");
        return next;
      },
      { replace: true, state: navigationState },
    );
  }, [
    active,
    dates.valid,
    list.data?.complete,
    list.data?.totalSize,
    list.isFetching,
    list.isSuccess,
    mode,
    navigationState,
    page,
    pageSize,
    setParams,
    showRecords,
  ]);
  const summary = useQuery({
    ...workBoardSummaryOptions,
    enabled: active,
    subscribed: active,
  });
  const overview = useWorkBoardOverview(summary.data, active);
  useWorkBoardDateBoundary(active, [
    workBoardKeys.summary,
    listOptions.queryKey,
  ]);
  useQueryEvents({
    topic: "work-board",
    resource: workspaceAttentionResource,
    queryKeys: [workBoardKeys.summary],
    eventTypes: ["work-board.changed"],
    authority: true,
    active,
  });
  useQueryEvents({
    topic: "work-board",
    resource: workspaceAttentionResource,
    queryKeys: [workBoardKeys.list],
    eventTypes: ["work-board.changed"],
    authority: true,
    active: active && showRecords,
  });
  const change = (values: Record<string, string>) => {
    pageCursors.current.clear();
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.set("tab", "all");
        next.delete("view");
        next.delete("cursor");
        next.delete("page");
        for (const [key, value] of Object.entries({
          query: currentSearch(),
          ...values,
        })) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true, state: navigationState },
    );
  };
  const move = (target: number) => {
    if (target === page) return;
    pageCursors.current.set(page, cursor);
    const anchor =
      target === page + 1
        ? list.data?.nextCursor
        : pageCursors.current.get(target);
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        next.set("tab", "all");
        next.delete("view");
        if (target > 1) next.set("page", String(target));
        else next.delete("page");
        if (target > 1 && anchor) next.set("cursor", anchor);
        else next.delete("cursor");
        return next;
      },
      { replace: true, state: navigationState },
    );
  };
  const openRecords = (selection: string, day = "") => {
    change({
      mode: "all",
      executorId: "",
      executorName: "",
      executorKind: "",
      source: "",
      query: "",
      states: selection,
      from: day,
      to: day,
    });
  };
  const filtered = Boolean(
    source ||
    executorId ||
    text ||
    (mode === "all" && (states.length || from || to)),
  );
  const canClearFilters =
    mode !== "all" || filtered || Boolean(states.length || from || to);
  const count =
    mode === "action"
      ? (list.data?.attention?.length ?? 0)
      : mode === "awaiting_view"
        ? (list.data?.awaitingView?.length ?? 0)
        : (list.data?.resources?.length ?? 0);
  const invalidDates = mode === "all" && !dates.valid;
  const incomplete = list.data?.complete === false;
  const health = showRecords && list.data ? list.data : summary.data;
  const recovering = health?.incompleteReason === "recovering";
  const healthText = t(
    recovering
      ? "readingRecovering"
      : health?.incompleteReason === "isolated"
        ? "readingIsolated"
        : "attentionIncomplete",
  );
  const pending = !invalidDates && list.isPending && !list.data;

  const pagination: PaginationProps | undefined =
    typeof list.data?.totalSize === "number" &&
    !invalidDates &&
    !(incomplete && mode === "awaiting_view")
      ? {
          labels: {
            navigation: t("pagination"),
            next: t("next"),
            previous: t("previous"),
            page: (page) => t("page", { page }),
            pageSize: (size) => t("pageSize", { size }),
            pageSizeSelection: t("pageSizeSelection"),
            total: (count) => t("totalCount", { count }),
          },
          page,
          pageSize,
          pageSizeOptions: [10, 20, 50],
          onPageSizeChange: (size) => change({ pageSize: String(size) }),
          totalItems: list.data?.totalSize ?? 0,
          pending: list.isFetching,
          onPageChange: move,
        }
      : undefined;
  const empty = invalidDates ? (
    <EmptyState
      icon={FolderSearch}
      title={t("invalidRange")}
      description={t("invalidRangeHint")}
      actions={
        <Button
          variant="secondary"
          onClick={() => change({ from: "", to: "" })}
        >
          {t("clear")}
        </Button>
      }
    />
  ) : list.isError && !list.data ? (
    <EmptyState
      title={t("loadFailed")}
      description={localApiErrorMessage(list.error, t("loadFailed"))}
      actions={
        <Button variant="secondary" onClick={() => void list.refetch()}>
          {t("retry")}
        </Button>
      }
    />
  ) : !pending && !count && !(incomplete && mode === "awaiting_view") ? (
    <EmptyState
      icon={filtered ? FolderSearch : ListTodo}
      title={t(
        filtered
          ? "noMatches"
          : mode === "all"
            ? "empty"
            : mode === "action"
              ? "attentionEmpty"
              : "resultsEmpty",
      )}
      description={t(
        filtered
          ? "noMatchesHint"
          : mode === "all"
            ? "emptyHint"
            : mode === "action"
              ? "attentionEmptyHint"
              : "resultsEmptyHint",
      )}
    />
  ) : undefined;

  const selectView = (view: "board" | "list" | "table") => {
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        if (showRecords) {
          const search = currentSearch();
          if (search !== text) {
            next.delete("page");
            next.delete("cursor");
            if (search) next.set("query", search);
            else next.delete("query");
          }
        }
        next.set("tab", view === "table" ? "all" : "current");
        if (view === "list") next.set("layout", "list");
        if (view === "board") next.delete("layout");
        return next;
      },
      { replace: true, state: navigationState },
    );
  };
  return (
    <ResourcePageSurface contentClassName="mx-auto w-full max-w-6xl">
      <WorkBoardMetrics
        active={active}
        overview={overview}
        pending={summary.isPending || overview.pending}
        openRecords={openRecords}
        showHistory={() => openRecords("")}
      />
      <header
        ref={viewHeader}
        className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2"
      >
        <div className="flex min-w-0 items-center gap-1">
          <h1 className="type-body flex items-center gap-2 font-medium">
            <Inbox
              aria-hidden
              className="text-content-secondary size-icon-md"
            />
            {t("inbox")}
          </h1>
          {health?.complete === false && (
            <Popover>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  title={healthText}
                  aria-label={healthText}
                >
                  {recovering ? (
                    <RefreshCw className="text-content-secondary motion-safe:animate-spin" />
                  ) : (
                    <CircleAlert className="text-status-warning-content" />
                  )}
                </Button>
              </PopoverTrigger>
              <PopoverContent width="compact" align="start" className="type-ui">
                <p role="status">{healthText}</p>
                {health.incompleteReason !== "isolated" && (
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={summary.isFetching || list.isFetching}
                    onClick={() => {
                      void summary.refetch();
                      if (showRecords && !invalidDates) void list.refetch();
                    }}
                  >
                    {t("retry")}
                  </Button>
                )}
              </PopoverContent>
            </Popover>
          )}
        </div>
        <SegmentedControl
          appearance="segments"
          size="sm"
          ariaLabel={t("inboxLayout")}
          value={showRecords ? "table" : inboxView}
          options={[
            ...(stacked
              ? []
              : [
                  {
                    value: "board" as const,
                    icon: <Columns3 />,
                    label: t("boardView"),
                  },
                ]),
            { value: "list", icon: <List />, label: t("listView") },
            { value: "table", icon: <Table2 />, label: t("tableView") },
          ]}
          onValueChange={selectView}
        />
      </header>
      <div className="relative min-w-0 [overflow-anchor:none]">
        <RetainedPresence
          present={!showRecords}
          className="min-w-0 data-[state=closed]:absolute data-[state=closed]:inset-x-0 data-[state=closed]:top-0"
        >
          <WorkBoardOverview
            view={inboxView}
            onMoreRunning={() => openRecords("running")}
            onMoreResults={() =>
              change({
                mode: "awaiting_view",
                states: "",
                from: "",
                to: "",
                executorId: "",
                executorKind: "",
                executorName: "",
                source: "",
                query: "",
              })
            }
            summary={overview.summary}
            pending={summary.isPending || overview.pending}
            active={active && !showRecords}
            error={
              summary.isError
                ? localApiErrorMessage(summary.error, t("loadFailed"))
                : undefined
            }
            onRetry={() => void summary.refetch()}
          />
        </RetainedPresence>
        <RetainedPresence
          present={showRecords}
          className="min-w-0 data-[state=closed]:absolute data-[state=closed]:inset-x-0 data-[state=closed]:top-0"
        >
          <section
            data-motion="view"
            data-state="open"
            className="min-w-0 scroll-mt-4"
            aria-label={t("records")}
          >
            <Toolbar size="md" className="pb-2">
              <div className="flex w-full min-w-0 flex-wrap items-center gap-2">
                <Select
                  variant="filter"
                  ariaLabel={t("source")}
                  value={source || "all"}
                  onValueChange={(value) =>
                    change({ source: value === "all" ? "" : value })
                  }
                  options={[
                    { value: "all", label: t("allSources") },
                    ...["chat", "team", "workflow", "automatic", "im"].map(
                      (value) => ({ value, label: t(value) }),
                    ),
                  ]}
                />
                <MultiSelect
                  variant="search"
                  width="filter"
                  value={selectedStates}
                  onValueChange={(values) => {
                    const added = values.find(
                      (value) => !selectedStates.includes(value),
                    );
                    if (added === "awaiting_view") {
                      change({ mode: "awaiting_view", states: "" });
                    } else if (
                      (added && requestStates.includes(added)) ||
                      (mode === "action" && !added)
                    ) {
                      const pending = values.filter((value) =>
                        requestStates.includes(value),
                      );
                      change({
                        mode: pending.length ? "action" : "all",
                        states: pending.join(","),
                      });
                    } else {
                      change({
                        mode: "all",
                        states: values
                          .filter(
                            (value) =>
                              !requestStates.includes(value) &&
                              value !== "awaiting_view",
                          )
                          .join(","),
                      });
                    }
                  }}
                  triggerLabel={
                    selectedStates.length
                      ? t("selectedStates", {
                          count: selectedStates.length,
                        })
                      : t("taskState")
                  }
                  searchLabel={t("searchState")}
                  emptyLabel={t("noStates")}
                  clearSearchLabel={t("clearSearch")}
                  clearSelectionLabel={t("allStates")}
                  options={[
                    ...[
                      "running",
                      "waiting",
                      "completed",
                      "failed",
                      "canceled",
                      "idle",
                    ].map((value) => ({ value, label: t(value) })),
                    { value: "approval", label: t("pendingApproval") },
                    { value: "input", label: t("pendingInput") },
                    { value: "awaiting_view", label: t("results") },
                  ]}
                />
                <ExecutorFilter
                  value={executorId}
                  label={params.get("executorName") ?? ""}
                  kind={executorKind}
                  onChange={(id, name, kind) =>
                    change({
                      executorId: id,
                      executorName: name,
                      executorKind: kind,
                    })
                  }
                />
                {mode === "all" && (
                  <DateRangePicker
                    from={from}
                    to={to}
                    onChange={(start, end) => change({ from: start, to: end })}
                    labels={{
                      clear: t("clear"),
                      empty: t("recent"),
                      title: t("range"),
                      help: t("rangeHelp"),
                      trigger: t("chooseRange"),
                    }}
                  />
                )}
                <RouteSearchDraft
                  active={active && showRecords}
                  value={text}
                  routeKey={routeKey}
                  onDraft={(text) => {
                    pendingSearch.current = { routeKey, text };
                  }}
                  onCommit={(query) => change({ query })}
                >
                  {(input) => (
                    <ResourcePageSearchField
                      aria-label={t("search")}
                      placeholder={t("search")}
                      {...input}
                    />
                  )}
                </RouteSearchDraft>
                <MarkViewedDialog
                  active={active && showRecords}
                  visible={(summary.data?.awaitingViewWorkCount ?? 0) > 0}
                  filters={{
                    ...filters,
                    states:
                      mode === "all"
                        ? states.join(",") || undefined
                        : undefined,
                  }}
                />
                {canClearFilters ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => openRecords("")}
                  >
                    {t("clearFilters")}
                  </Button>
                ) : null}
              </div>
            </Toolbar>
            <div
              className="@container/records min-h-64 min-w-0 pt-3"
              aria-busy={list.isFetching}
            >
              {incomplete &&
              mode === "awaiting_view" &&
              !count &&
              !list.isError ? (
                <p
                  role="status"
                  className="text-content-secondary type-ui mb-3"
                >
                  {healthText}
                </p>
              ) : null}
              {list.isError && list.data ? (
                <div
                  role="alert"
                  className="text-destructive type-ui mb-3 flex flex-wrap items-center justify-between gap-2"
                >
                  {localApiErrorMessage(list.error, t("loadFailed"))}
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => void list.refetch()}
                  >
                    {t("retry")}
                  </Button>
                </div>
              ) : null}
              <WorkBoardTable
                mode={mode}
                pending={pending}
                entries={
                  mode === "awaiting_view"
                    ? list.data?.awaitingView
                    : list.data?.resources
                }
                attention={list.data?.attention}
                pagination={pagination}
                empty={empty}
              />
            </div>
          </section>
        </RetainedPresence>
      </div>
    </ResourcePageSurface>
  );
}
