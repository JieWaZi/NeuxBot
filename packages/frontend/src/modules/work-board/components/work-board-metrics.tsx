import { Activity, CalendarDays, Clock3, FileText } from "lucide-react";
import {
  useMemo,
  useRef,
  useState,
  type PointerEvent,
  type KeyboardEvent,
  type CSSProperties,
} from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { OverviewStyle } from "#affectui/assistant-overview";
import {
  formatUsageTokens,
  parseUsageFilters,
  usageFiltersSearch,
  usageSummaryOptions,
} from "@/modules/usage";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { recentFileChangesOptions, type WorkBoardEntry } from "../api/queries";
import {
  overviewWeeks as WEEKS,
  type useWorkBoardOverview,
} from "../model/use-work-board-overview";
import { useTranslation } from "react-i18next";
import { ChatReadingLink } from "@/shared/api/chat-reading";
import { localizedDateTimeFormat } from "@/shared/i18n/format";

import { localDateFromInput, localDateToInput } from "@/shared/lib/local-date";
import { WorkspaceFileTypeIcon } from "@/shared/workspace/workspace-file-type-icon";
import { Skeleton } from "@/shared/ui/skeleton";

import { WorkExecutorAvatar } from "./work-executor-avatar";
import { workEntryHref } from "../model/navigation";

const stamp = localizedDateTimeFormat({
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const dayLabel = localizedDateTimeFormat({
  month: "short",
  day: "numeric",
  weekday: "short",
});
const level = (n: number) =>
  n <= 0 ? 0 : n <= 2 ? 1 : n <= 4 ? 2 : n <= 6 ? 3 : 4;
type Overview = ReturnType<typeof useWorkBoardOverview>;
const monthLabel = localizedDateTimeFormat({ month: "short" });
function ActivityCalendar({
  overview,
  select,
  pending,
}: {
  overview: Overview;
  select: (day: string) => void;
  pending: boolean;
}) {
  const { t } = useTranslation("workBoard");
  const activityDays = overview.summary?.activityDays;
  const { days, total, dayOf, end } = useMemo(() => {
    const end = localDateFromInput(overview.through) ?? new Date();
    const dayOf = (i: number) =>
      new Date(
        end.getFullYear(),
        end.getMonth(),
        end.getDate() - WEEKS * 7 + i + 1,
      );
    const days = Array.from(
      { length: WEEKS * 7 },
      (_, i) => activityDays?.[localDateToInput(dayOf(i))] ?? 0,
    );
    return { days, total: days.reduce((a, b) => a + b, 0), dayOf, end };
  }, [activityDays, overview.through]);
  const activityRef = useRef<HTMLElement>(null);
  const [tip, setTip] = useState<{ i: number; x: number; y: number } | null>(
    null,
  );
  const show = (cell: HTMLElement | null) => {
    const card = activityRef.current;
    if (!cell || !card) return setTip(null);
    const i = Number(cell.dataset.i);
    if (tip?.i === i) return;
    const c = cell.getBoundingClientRect();
    const box = card.getBoundingClientRect();
    // Measured in layout pixels – a scaled preview stays exact
    const scale = box.width / card.offsetWidth || 1;
    setTip({
      i,
      x: (c.left + c.width / 2 - box.left) / scale,
      y: (c.top - box.top) / scale,
    });
  };
  const onHeat = (e: PointerEvent<HTMLButtonElement>) =>
    show((e.target as HTMLElement).closest<HTMLElement>("i[data-i]"));
  // The keyboard walks the days: ← → a week, ↑ ↓ a day, Home and End the first and the last – the tip follows
  const cellAt = (i: number) =>
    activityRef.current?.querySelector<HTMLElement>(`i[data-i="${i}"]`) ?? null;
  const onHeatKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const at = tip?.i ?? days.length - 1;
    const step = { ArrowLeft: -7, ArrowRight: 7, ArrowUp: -1, ArrowDown: 1 }[
      e.key
    ];
    const to =
      e.key === "Home"
        ? 0
        : e.key === "End"
          ? days.length - 1
          : e.key === "Escape"
            ? -1
            : step !== undefined
              ? at + step
              : null;
    if (to === null) return;
    e.preventDefault();
    if (to < 0) return setTip(null);
    show(cellAt(Math.max(0, Math.min(days.length - 1, to))));
  };

  const label = tip
    ? t("activityDay", {
        date: dayLabel.format(dayOf(tip.i)),
        count: days[tip.i],
      })
    : "";
  const period = overview.unavailable
    ? t("overviewUnavailable")
    : t(overview.limited ? "limitedActivity" : "activityPeriod", {
        count: total,
      });
  return (
    <section className="ui-ov-card ui-ov-card--activity" ref={activityRef}>
      <h2 className="ui-ov-head">
        <CalendarDays size={14} aria-hidden />
        {t("activityCalendar")}
      </h2>
      <button
        type="button"
        className="ui-ov-heat"
        disabled={pending || overview.unavailable}
        aria-label={period}
        onClick={(e) => {
          const cell = (e.target as HTMLElement).closest<HTMLElement>(
            "i[data-i]",
          );
          const index = cell
            ? Number(cell.dataset.i)
            : e.detail === 0
              ? (tip?.i ?? days.length - 1)
              : undefined;
          if (index !== undefined) select(localDateToInput(dayOf(index)));
        }}
        onPointerMove={onHeat}
        // A tap shows the tip too – on touch there is no hover
        onPointerDown={onHeat}
        onPointerLeave={(e) =>
          e.currentTarget !== document.activeElement && setTip(null)
        }
        onFocus={() => tip === null && show(cellAt(days.length - 1))}
        onBlur={() => setTip(null)}
        onKeyDown={onHeatKey}
      >
        {Array.from({ length: WEEKS }, (_, w) => (
          <span key={w} className="ui-ov-heat__week">
            {days.slice(w * 7, w * 7 + 7).map((n, d) => (
              <i
                key={d}
                data-i={w * 7 + d}
                data-level={level(n)}
                data-on={tip?.i === w * 7 + d ? "" : undefined}
              />
            ))}
          </span>
        ))}
      </button>
      <span className="ui-ov-sr" aria-live="polite">
        {label}
      </span>
      {tip && (
        <span
          className="ui-ov-tip"
          aria-hidden="true"
          style={
            {
              "--tip-x": tip.x + "px",
              "--tip-y": tip.y + "px",
            } as CSSProperties
          }
        >
          {label}
        </span>
      )}
      <p className="ui-ov-foot">
        <span>{pending ? "—" : period}</span>
        <span className="ui-ov-muted">
          {monthLabel.format(dayOf(0))} – {monthLabel.format(end)}
        </span>
      </p>
    </section>
  );
}

function MonthUsage({ through, active }: { through: string; active: boolean }) {
  const { t } = useTranslation(["workBoard", "usage"]);
  const date = localDateFromInput(through) ?? new Date();
  const filters = {
    ...parseUsageFilters(new URLSearchParams(), date),
    from: new Date(date.getFullYear(), date.getMonth(), 1).getTime(),
    to: new Date(
      date.getFullYear(),
      date.getMonth(),
      date.getDate() + 1,
    ).getTime(),
  };
  const options = usageSummaryOptions(filters);
  const usage = useQuery({
    ...options,
    enabled: active,
    subscribed: active,
    retry: false,
  });
  useQueryEvents({
    topic: "usage",
    resource: { kind: "global" },
    eventTypes: ["usage.changed"],
    queryKeys: [options.queryKey],
    active,
  });
  const metrics = usage.data?.metrics;
  const partial = usage.data?.coverage?.reasons?.includes(
    "native_projection_incomplete",
  );
  const empty = !partial && metrics?.invocations === 0;
  const value = empty
    ? 0
    : (metrics?.totalWithCacheRead ?? metrics?.knownTotalWithCacheRead);
  const rate = usage.data?.observedCacheHitRate;
  return (
    <Link className="ui-ov-card" to={"/usage?" + usageFiltersSearch(filters)}>
      <h2 className="ui-ov-head">
        <Activity size={14} aria-hidden />
        {t("monthUsage")}
      </h2>
      <p className="ui-ov-big">
        {value != null ? formatUsageTokens(value) : "—"}{" "}
        <span className="ui-ov-muted">
          {!empty &&
          (partial || metrics?.totalWithCacheRead == null) &&
          value != null
            ? t("usage:recordedTokens")
            : "Token"}
        </span>
      </p>
      {rate != null && (
        <span
          className="ui-ov-meter"
          style={
            { "--ov-share": Math.max(0, Math.min(1, rate)) } as CSSProperties
          }
        >
          <i />
        </span>
      )}
      <p className="ui-ov-muted ui-ov-small">
        {rate != null
          ? t("cacheRate", { rate: Math.round(rate * 100) + "%" })
          : metrics?.invocations != null
            ? t("usage:invocationCount", { count: metrics.invocations })
            : usage.isError
              ? t("overviewUnavailable")
              : "—"}
      </p>
    </Link>
  );
}

function MonthStats({ overview }: { overview: Overview }) {
  const { t } = useTranslation("workBoard");
  const date = localDateFromInput(overview.through) ?? new Date();
  const totals = (offset: number) => {
    const month = localDateToInput(
      new Date(date.getFullYear(), date.getMonth() + offset, 1),
    ).slice(0, 7);
    const counts = Object.entries(overview.summary?.activityDays ?? {}).filter(
      ([day, n]) => day.startsWith(month) && n > 0,
    );
    return {
      taskCount: counts.reduce((sum, [, n]) => sum + n, 0),
      activeDays: counts.length,
    };
  };
  const current = totals(0),
    previous = totals(-1);
  const known = overview.summary?.activityDays && !overview.limited;
  return (
    <section className="ui-ov-card">
      <h2 className="ui-ov-head">
        <CalendarDays size={14} aria-hidden />
        {t("monthStats")}
      </h2>
      <dl className="ui-ov-stats">
        {(["taskCount", "activeDays"] as const).map((key) => {
          const diff = current[key] - previous[key];
          const change = (diff > 0 ? "+" : "") + diff;
          return (
            <div key={key}>
              <dt>{t(key)}</dt>
              <dd>
                <span className="ui-ov-stat">{known ? current[key] : "—"}</span>
                {known && diff !== 0 && (
                  <span
                    className="ui-ov-delta"
                    title={t("monthChange", { change })}
                    data-dir={diff > 0 ? "up" : "down"}
                  >
                    {change}
                  </span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </section>
  );
}

function OverviewRow({
  entry,
  file,
}: {
  entry: WorkBoardEntry;
  file?: { name: string; messageId: string; at?: number };
}) {
  const { t } = useTranslation("workBoard");
  const at = file?.at ?? entry.updatedAt;
  const title = file?.name || entry.title || t("untitled");
  return (
    <li>
      <ChatReadingLink
        className="ui-ov-row"
        chatId={entry.chatId}
        to={
          file
            ? workEntryHref(
                { ...entry, firstUnreadMessageID: file.messageId },
                true,
              )
            : workEntryHref(entry)
        }
        title={title}
      >
        {file ? (
          <WorkspaceFileTypeIcon
            name={file.name}
            isDirectory={false}
            size={18}
          />
        ) : (
          <WorkExecutorAvatar
            size="xs"
            name={entry.executorName ?? ""}
            runtimeId={entry.runtimeId}
            ownerKind={entry.ownerKind}
            executorId={
              entry.executorId ||
              entry.wakerId ||
              entry.channelId ||
              entry.workflowId
            }
            kind={
              entry.channelId
                ? "team"
                : entry.wakerId
                  ? "waker"
                  : entry.workflowId
                    ? "workflow"
                    : undefined
            }
          />
        )}
        <span dir="auto" className="ui-ov-row__title">
          {title}
        </span>
        {at ? (
          <time
            className="ui-ov-row__meta"
            dateTime={new Date(at).toISOString()}
          >
            {stamp.format(at)}
          </time>
        ) : null}
      </ChatReadingLink>
    </li>
  );
}

function RecentFiles({
  recent,
  active,
  pending,
  unavailable,
}: {
  recent: WorkBoardEntry[];
  active: boolean;
  pending: boolean;
  unavailable: boolean;
}) {
  const { t } = useTranslation("workBoard");
  const chats = recent.filter(
    (row): row is WorkBoardEntry & { chatId: string } =>
      row.ownerKind === "chat" &&
      Boolean(row.chatId) &&
      Boolean(row.lastStatus) &&
      !row.workflowId,
  );
  const results = useQueries({
    queries: chats.map((row) => ({
      ...recentFileChangesOptions(row.chatId, row.updatedAt),
      enabled: active,
    })),
    subscribed: active,
  });
  const seen = new Set<string>();
  const files = chats
    .flatMap((entry, i) =>
      (results[i]?.data ?? []).map((file) => ({ file, entry })),
    )
    .sort((a, b) => (b.file.at ?? 0) - (a.file.at ?? 0))
    .filter(({ file }) => {
      if (seen.has(file.identity)) return false;
      seen.add(file.identity);
      return true;
    });
  const [expanded, setExpanded] = useState(false);
  return (
    <section className="ui-ov-card ui-ov-card--files">
      <div className="ui-ov-top">
        <h2 className="ui-ov-head" title={t("filesScope")}>
          <FileText size={14} aria-hidden />
          {t("recentFiles")}
        </h2>
        {files.length > 3 && (
          <button
            type="button"
            aria-expanded={expanded}
            className="ui-ov-more"
            onClick={() => setExpanded(!expanded)}
          >
            {expanded
              ? t("close")
              : t("moreRecords", { count: files.length - 3 })}
          </button>
        )}
      </div>
      {files.length ? (
        <ul className="ui-ov-list">
          {files
            .slice(0, expanded ? files.length : 3)
            .map(({ file, entry }) => (
              <OverviewRow key={file.identity} entry={entry} file={file} />
            ))}
        </ul>
      ) : pending || results.some((r) => r.isPending) ? (
        <Skeleton className="h-4 w-2/3" />
      ) : (
        <p className="ui-ov-muted ui-ov-small">
          {t(
            unavailable || results.some((r) => r.isError)
              ? "overviewUnavailable"
              : "noRecentFiles",
          )}
        </p>
      )}
    </section>
  );
}

export function WorkBoardMetrics({
  overview,
  active,
  pending,
  openRecords,
  showHistory,
}: {
  overview: Overview;
  active: boolean;
  pending: boolean;
  openRecords: (states: string, day?: string) => void;
  showHistory: () => void;
}) {
  const { t } = useTranslation("workBoard");
  const recent = overview.summary?.recentPreview?.slice(0, 3) ?? [];
  const extra = (overview.summary?.workCount ?? 0) - recent.length;
  return (
    <div className="@container/ui-start mb-5">
      <OverviewStyle />
      <div className="ui-ov" data-motion="view" data-state="open">
        <ActivityCalendar
          overview={overview}
          select={(day) => openRecords("", day)}
          pending={pending}
        />
        <section className="ui-ov-card ui-ov-card--recent">
          <div className="ui-ov-top">
            <h2 className="ui-ov-head" title={t("recentScope")}>
              <Clock3 size={14} aria-hidden />
              {t("recentTasks")}
            </h2>
            <button
              type="button"
              className="ui-ov-more"
              onClick={showHistory}
              aria-label={t("allRecords")}
            >
              {extra > 0 ? t("moreRecords", { count: extra }) : t("allRecords")}
            </button>
          </div>
          {recent.length ? (
            <ul className="ui-ov-list">
              {recent.map((entry) => (
                <OverviewRow
                  entry={entry}
                  key={entry.ownerKind + ":" + entry.ownerId}
                />
              ))}
            </ul>
          ) : pending ? (
            <Skeleton className="h-4 w-2/3" />
          ) : (
            <p className="ui-ov-muted ui-ov-small">
              {t(overview.unavailable ? "overviewUnavailable" : "noRecent")}
            </p>
          )}
        </section>
        <MonthUsage through={overview.through} active={active} />
        <RecentFiles
          recent={recent}
          active={active}
          pending={pending}
          unavailable={overview.unavailable}
        />
        <MonthStats overview={overview} />
      </div>
    </div>
  );
}
