import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";

import type { ListUsageGroupsResponse } from "@/shared/api/generated/types.gen";
import { localizedDateTimeFormat } from "@/shared/i18n/format";
import { cn } from "@/shared/lib/cn";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import { formatUsageTokens } from "../model/usage-format";
import { usageSeries } from "../model/usage-series";

type Group = NonNullable<ListUsageGroupsResponse["groups"]>[number];
const zeroMetrics: NonNullable<Group["metrics"]> = {
  totalWithCacheRead: 0,
  knownTokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 },
};
type Point = { x: number; y: number };
type PointRun = [Point, ...Point[]];

const dayMilliseconds = 86_400_000;
const plotWidth = 1000;
const plotHeight = 280;
const gridSteps = 4;
const dateParts = { month: "short", day: "numeric", timeZone: "UTC" } as const;
const date = localizedDateTimeFormat(dateParts);
const dateWithYear = localizedDateTimeFormat({ ...dateParts, year: "numeric" });

function dayPosition(index: number, count: number) {
  return (index + 0.5) / count;
}

function moveDayFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement)) return;
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;

  event.preventDefault();
  const buttons = Array.from(event.currentTarget.querySelectorAll("button"));
  const index = buttons.indexOf(event.target);
  const direction = event.key === "ArrowLeft" ? -1 : 1;
  buttons[index + direction]?.focus();
}

function plotCeiling(max: number) {
  if (max <= gridSteps) return gridSteps;
  const magnitude = 10 ** Math.floor(Math.log10(max / gridSteps));
  const step = Math.ceil(max / gridSteps / magnitude) * magnitude;
  return step * gridSteps;
}

function pointRuns(values: (number | null)[], ceiling: number) {
  const runs: PointRun[] = [];
  let run: PointRun | undefined;
  values.forEach((value, index) => {
    if (value == null) {
      run = undefined;
      return;
    }
    const point = {
      x: dayPosition(index, values.length) * plotWidth,
      y: (1 - value / ceiling) * (plotHeight - 4) + 4,
    };
    if (run) {
      run.push(point);
    } else {
      run = [point];
      runs.push(run);
    }
  });
  return runs;
}

function curve([first, ...points]: PointRun) {
  let path = `M ${first.x} ${first.y}`;
  let previous = first;
  for (const point of points) {
    // Horizontal control points keep each segment inside its measured range.
    const middle = (previous.x + point.x) / 2;
    path += ` C ${middle} ${previous.y} ${middle} ${point.y} ${point.x} ${point.y}`;
    previous = point;
  }
  return path;
}

export function UsageTrend({
  active = true,
  filterKey,
  groups,
  from,
  to,
  hasMore,
  projectionPartial = false,
  pending = false,
}: {
  active?: boolean;
  filterKey?: string;
  groups: readonly Group[];
  from: string;
  to: string;
  hasMore: boolean;
  projectionPartial?: boolean;
  pending?: boolean;
}) {
  const { t } = useTranslation("usage");
  const gradient = useId();
  const plot = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const node = plot.current;
    if (!active || !node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      node.style.setProperty(
        "--trend-play",
        entry?.isIntersecting ? "running" : "paused",
      );
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [active]);
  const [focusedDay, setFocusedDay] = useState<string>();
  const start = Date.parse(from);
  const rangeEnd = Date.parse(to);
  const lastLoaded = Date.parse(groups.at(-1)?.key ?? "");
  const end =
    hasMore && lastLoaded >= start && lastLoaded <= rangeEnd
      ? lastLoaded
      : rangeEnd;
  const dates = from.slice(0, 4) === to.slice(0, 4) ? date : dateWithYear;
  const { days, series, maximum, ceiling } = useMemo(() => {
    const metricsByDate = new Map(
      groups.map(({ key, metrics }) => [key, metrics]),
    );
    const days = Array.from(
      { length: (end - start) / dayMilliseconds + 1 },
      (_, index) => {
        const date = new Date(start + index * dayMilliseconds);
        const key = date.toISOString().slice(0, 10);
        const recorded = metricsByDate.has(key);
        // 完整日期查询省略的是无调用日；已记录调用中缺失的计数仍然未知。
        const idle = !pending && !projectionPartial && !recorded;
        const metrics = pending
          ? undefined
          : idle
            ? zeroMetrics
            : metricsByDate.get(key);
        return { key, date, observed: !pending && (recorded || idle), metrics };
      },
    );
    let maximum = 0;
    const availableSeries = usageSeries.flatMap((item) => {
      const values = days.map(({ metrics }) => {
        const value = metrics?.knownTokens?.[item.key] ?? null;
        if (value !== null) maximum = Math.max(maximum, value);
        return value;
      });
      return values.some((value) => value !== null)
        ? [{ ...item, values }]
        : [];
    });
    const ceiling = plotCeiling(maximum);
    const series = availableSeries.map(({ key, color, values }) => ({
      key,
      color,
      paths: pointRuns(values, ceiling).map((points) => ({
        firstX: points[0].x,
        lastX: points.at(-1)?.x ?? points[0].x,
        line: curve(points),
        single: points.length === 1,
      })),
    }));
    return { days, series, maximum, ceiling };
  }, [end, groups, pending, projectionPartial, start]);
  const title = t("dailyTokens");
  const tabStop =
    days.find(({ key, observed }) => observed && key === focusedDay)?.key ??
    days.find(({ observed }) => observed)?.key;
  const tickCount = Math.min(7, days.length);
  const ticks = Array.from({ length: tickCount }, (_, index) => {
    const dayIndex = Math.round(
      (index * (days.length - 1)) / Math.max(1, tickCount - 1),
    );
    const time = start + dayIndex * dayMilliseconds;
    return {
      label: dates.format(time),
      key: new Date(time).toISOString().slice(0, 10),
      position: dayPosition(dayIndex, days.length),
    };
  });

  return (
    <figure
      className="min-w-0 space-y-4"
      role={pending ? "status" : undefined}
      aria-busy={pending || undefined}
      aria-label={pending ? title : undefined}
    >
      <figcaption className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="type-title font-semibold">{title}</span>
        <span className="text-content-secondary type-ui">
          {t("rangeDays", { count: days.length })}
        </span>
      </figcaption>
      <div
        role="group"
        aria-label={title}
        className="grid min-w-0 grid-cols-[max-content_minmax(0,1fr)] gap-x-3 gap-y-2"
      >
        <div
          aria-hidden="true"
          className="text-content-secondary type-caption flex flex-col items-end justify-between whitespace-nowrap tabular-nums"
        >
          {pending ? (
            <Skeleton className="mt-auto h-4 w-6" />
          ) : series.length && maximum === 0 ? (
            <span className="mt-auto">0</span>
          ) : series.length ? (
            Array.from({ length: gridSteps + 1 }, (_, index) => {
              const value = (ceiling * (gridSteps - index)) / gridSteps;
              return <span key={value}>{formatUsageTokens(value)}</span>;
            })
          ) : null}
        </div>
        <div className="relative h-[clamp(8rem,18cqi,14rem)] min-w-0">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex flex-col justify-between"
          >
            {Array.from({ length: gridSteps + 1 }, (_, index) => (
              <div
                key={index}
                className="border-border-subtle border-t border-dashed last:border-solid"
              />
            ))}
          </div>
          <svg
            ref={plot}
            aria-hidden="true"
            viewBox={`0 0 ${plotWidth} ${plotHeight}`}
            preserveAspectRatio="none"
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible"
          >
            <defs>
              {series.map(({ key, color }) => (
                <linearGradient
                  key={key}
                  id={`${gradient}-${key}`}
                  x2="0"
                  y2="1"
                >
                  <stop
                    stopColor="currentColor"
                    stopOpacity={0.1}
                    className={color}
                  />
                  <stop
                    offset="100%"
                    stopColor="currentColor"
                    stopOpacity={0}
                    className={color}
                  />
                </linearGradient>
              ))}
            </defs>
            {/* 仅切换筛选或重新进入页面时重播，悬停、焦点与后台刷新保留绘制进度。 */}
            {series.length > 0 && (
              <g
                key={filterKey ?? `${from}:${to}`}
                data-motion={active ? "usage-trend" : undefined}
              >
                {[...series].reverse().map(({ key, color, paths }) => (
                  <g key={key} className={color}>
                    {paths.map(({ firstX, lastX, line, single }) => (
                      <g key={firstX}>
                        {!single ? (
                          <path
                            d={`${line} L ${lastX} ${plotHeight} H ${firstX} Z`}
                            fill={`url(#${gradient}-${key})`}
                          />
                        ) : null}
                        <path
                          d={single ? `${line} h 0.01` : line}
                          fill="none"
                          stroke="currentColor"
                          style={{ strokeWidth: single ? 5 : 1.75 }}
                          strokeLinecap="round"
                          vectorEffect="non-scaling-stroke"
                        />
                      </g>
                    ))}
                  </g>
                ))}
              </g>
            )}
          </svg>
          <div
            className="absolute inset-0 grid"
            style={{
              gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
            }}
            onKeyDown={moveDayFocus}
          >
            <TooltipProvider delayDuration={0}>
              {days.map(({ key, date, observed, metrics }) => {
                if (!observed) return <div key={key} aria-hidden="true" />;
                const total = metrics?.totalWithCacheRead;
                const value = total ?? metrics?.knownTotalWithCacheRead;
                const amount =
                  value == null
                    ? t("unknown")
                    : t(
                        total == null || projectionPartial
                          ? "recordedTokenAmount"
                          : "tokenAmount",
                        {
                          value: formatUsageTokens(value),
                        },
                      );
                const label = t("dailyTokenValue", {
                  date: dates.format(date),
                  value: amount,
                });
                return (
                  <Tooltip key={key}>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        tabIndex={key === tabStop ? 0 : -1}
                        aria-label={label}
                        className="hover:bg-accent-surface-subtle focus-visible:bg-accent-surface-strong after:border-accent-border relative h-full min-w-0 outline-none after:pointer-events-none after:absolute after:inset-y-0 after:left-1/2 after:border-l after:border-dashed after:opacity-0 hover:after:opacity-100 focus-visible:after:opacity-100"
                        onFocus={() => setFocusedDay(key)}
                      />
                    </TooltipTrigger>
                    <TooltipContent side="top">
                      <p className="mb-1.5 font-medium">{label}</p>
                      <dl className="grid gap-1">
                        {usageSeries.map(({ key, color }) => {
                          const count = metrics?.knownTokens?.[key];
                          return (
                            <div
                              key={key}
                              className="flex justify-between gap-4"
                            >
                              <dt className="flex items-center gap-1.5">
                                <span
                                  aria-hidden="true"
                                  className={cn(
                                    "size-1.5 rounded-full bg-current",
                                    color,
                                  )}
                                />
                                {t(key)}
                              </dt>
                              <dd className="tabular-nums">
                                {count == null
                                  ? t("unknown")
                                  : formatUsageTokens(count)}
                              </dd>
                            </div>
                          );
                        })}
                      </dl>
                    </TooltipContent>
                  </Tooltip>
                );
              })}
            </TooltipProvider>
          </div>
          {pending ? (
            <div className="pointer-events-none absolute inset-0 grid place-items-center">
              <Skeleton className="h-3 w-32" />
            </div>
          ) : series.length === 0 ? (
            <p className="text-content-secondary type-body pointer-events-none absolute inset-0 grid place-items-center">
              {t("noTrendTokens")}
            </p>
          ) : null}
        </div>
        <div
          aria-hidden="true"
          className="text-content-secondary type-caption relative col-start-2 h-4"
        >
          {ticks.map(({ label, key, position }, index) => (
            <time
              key={key}
              dateTime={key}
              className={cn(
                "absolute whitespace-nowrap",
                position < 0.12
                  ? undefined
                  : position > 0.88
                    ? "-translate-x-full"
                    : "-translate-x-1/2",
                index > 0 &&
                  index < ticks.length - 1 &&
                  "hidden @[39.5rem]/usage:block",
              )}
              style={{ left: `${position * 100}%` }}
            >
              {label}
            </time>
          ))}
        </div>
      </div>
      <ul className="text-content-secondary type-ui flex flex-wrap justify-center gap-x-4 gap-y-2">
        {usageSeries.map(({ key, color }) => (
          <li key={key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn("h-0.5 w-3 rounded-full bg-current", color)}
            />
            {t(key)}
          </li>
        ))}
      </ul>
    </figure>
  );
}
