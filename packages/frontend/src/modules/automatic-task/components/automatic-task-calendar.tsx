import { taskTone } from "#affectui/agent-schedules-panel";
import { useEffect, useMemo, useState, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { ScheduleToolbar, SearchField } from "#affectui/schedule";
import { Popover } from "#affectui/popover-clean";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import {
  Calendar,
  calendarRange,
  dayOf,
  iso,
  localDay,
  midnight,
  type CalendarEvent,
  type CalendarView,
} from "#affectui/calendar-clean";
import { Timeline } from "#affectui/agent-schedules-timeline";
import { getAutomaticTaskCalendarOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import type {
  GetAutomaticTaskCalendarData,
  GetAutomaticTaskCalendarResponse,
} from "@/shared/api/generated/types.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { EmptyState } from "@/shared/ui/empty-state";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent } from "@/shared/ui/dialog";
import { QueryState, QueryRefreshError } from "@/shared/ui/query-state";
import { Skeleton } from "@/shared/ui/skeleton";
import { taskCalendarKey } from "../api/task-queries";
import { formatTime } from "./task-presentation";

type Filters = Omit<GetAutomaticTaskCalendarData["query"], "from" | "until">;
const executors = ["waker", "team", "workflow"] as const;
const triggers = ["schedule", "api", "event"] as const;
const statuses = ["enabled", "disabled"] as const;

function occurrences(data?: GetAutomaticTaskCalendarResponse) {
  const events: CalendarEvent[] = [];
  for (const task of data?.resources ?? []) {
    const taskId = task.taskId;
    if (!taskId) continue;
    const tone = taskTone(taskId);
    for (const planned of [false, true]) {
      const times = planned ? task.planned : task.runs;
      times?.forEach((at, i) =>
        events.push({
          id: `${taskId}-${at}-${i}`,
          title: task.name || taskId,
          at,
          taskId,
          tone,
          planned,
        }),
      );
    }
  }
  return events.sort((a, b) => a.at - b.at);
}

// 时钟只移动本地刻度。触发和配置变化沿用全局订阅，跨日期时才更新查询范围。
function useCalendarClock(active: boolean) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!active) return;
    let timer: number | undefined;
    function tick() {
      window.clearTimeout(timer);
      if (document.hidden) return;
      const date = new Date();
      setNow(date);
      timer = window.setTimeout(tick, 60000 - (date.getTime() % 60000));
    }
    tick();
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [active]);
  return now;
}

function rangeOptions(filters: Filters, first: number, end: number) {
  return getAutomaticTaskCalendarOptions(
    withLocalErrorSurface({
      query: { ...filters, from: midnight(first), until: midnight(end) },
    }),
  );
}

export function AutomaticTaskCalendar({
  selectedId,
  onOpen,
}: {
  selectedId?: string;
  onOpen: (taskId: string, origin: HTMLElement) => void;
}) {
  const { t, i18n } = useTranslation("automaticTask");
  const active = useRouteSceneActive();
  const now = useCalendarClock(active);
  const today = localDay(now);
  const [params, setParams] = useSearchParams();
  const date = dayOf(params.get("date") ?? undefined);
  const anchor = Number.isFinite(date) && date > 0 ? date : today;
  const view = params.get("period") === "day" ? "day" : "week";
  const executorKind = executors.find(
    (id) => id === params.get("executorKind"),
  );
  const trigger = triggers.find((id) => id === params.get("trigger"));
  const status = statuses.find((id) => id === params.get("status"));
  const search = params.get("search") ?? "";
  const filters: Filters = {
    query: search,
    channelId: params.get("channelId") || undefined,
    executorKind,
    trigger,
    enabled: status ? status === "enabled" : undefined,
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const update = (values: Record<string, string | undefined>) =>
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        for (const [k, v] of Object.entries(values)) {
          if (v) next.set(k, v);
          else next.delete(k);
        }
        return next;
      },
      { replace: true },
    );
  const [first, end] = calendarRange(anchor, view);
  const [dir, setDir] = useState(0);
  const [picker, setPicker] = useState<{
    items: CalendarEvent[];
    origin: HTMLButtonElement;
  }>();
  // 周中只需一次查询。跨周边界或翻到其他日期时，活动曲线仍围绕此刻。
  const separate = first >= today || end <= today + 1;
  const period = rangeOptions(filters, first, end);
  const around = rangeOptions(filters, today - 1, today + 2);
  const calendar = useQuery({ ...period, enabled: active, subscribed: active });
  const nearby = useQuery({
    ...around,
    enabled: active && separate,
    subscribed: active && separate,
  });
  useQueryEvents({
    topic: "automatic-tasks",
    resource: { kind: "global" },
    // 一次运行可能影响多个日期和筛选。非当前窗口只标记陈旧，切回时再读取。
    queryKeys: [taskCalendarKey],
    active,
  });
  const activity = separate ? nearby : calendar;
  const currentTime = Math.max(now.getTime(), calendar.dataUpdatedAt);
  const allEvents = useMemo(() => occurrences(calendar.data), [calendar.data]);
  const events = useMemo(
    () => allEvents.filter((entry) => !entry.planned || entry.at > currentTime),
    [allEvents, currentTime],
  );
  const nearEvents = useMemo(
    () => (separate ? occurrences(nearby.data) : events),
    [separate, nearby.data, events],
  );
  const hasFilters = Object.values(filters).some(
    (v) => v !== undefined && v !== "",
  );
  const change = (day: number, period: CalendarView) => {
    setDir(period === view ? Math.sign(day - anchor) : 0);
    update({
      date: day === today ? undefined : iso(day),
      period: period === "week" ? undefined : period,
    });
  };
  const open = (items: CalendarEvent[], origin: HTMLButtonElement) => {
    const first = items[0];
    if (!first) return;
    const tasks = [...new Map(items.map((e) => [e.taskId, e])).values()];
    if (tasks.length === 1) onOpen(first.taskId, origin);
    else setPicker({ items: tasks, origin });
  };
  const states = {
    planned: t("calendar.planned"),
    triggered: t("calendar.triggered"),
  };
  const refreshError = calendar.isRefetchError
    ? calendar
    : activity.isRefetchError
      ? activity
      : null;
  return (
    <div className="ui-sdl grid min-w-0 grid-cols-1 gap-5">
      {activity.data ? (
        <Timeline
          events={nearEvents}
          now={Math.max(now.getTime(), activity.dataUpdatedAt)}
          onOpen={open}
          labels={{
            ...states,
            activity: t("calendar.activity"),
            perTen: t("calendar.perTen"),
            next: t("nextRun"),
            nothingNext: t("calendar.nothingNext"),
          }}
        />
      ) : activity.isPending ? (
        <div role="status" aria-busy="true" aria-label={t("common:loading")}>
          <Skeleton className="h-48 w-full" />
        </div>
      ) : separate ? (
        <QueryState
          dense
          error={activity.error}
          onRetry={() => void activity.refetch()}
        />
      ) : null}
      <section className="ui-sdl-sec" aria-label={t("title")}>
        <ScheduleToolbar
          key={active ? "active" : "hidden"}
          view={view}
          today={today}
          shownDay={anchor}
          onChange={change}
          labels={{
            locale: i18n.language,
            today: t("calendar.today"),
            week: t("calendar.week"),
            pick: t("calendar.pick"),
            prevMonth: t("calendar.prevMonth"),
            nextMonth: t("calendar.nextMonth"),
            filter: t("calendar.filter"),
            clear: t("calendar.clear"),
            remove: (label) => t("calendar.remove", { label }),
          }}
          groups={[
            {
              id: "executorKind",
              label: t("executor"),
              options: [
                { id: "waker", label: t("partnerExecutor") },
                { id: "team", label: t("teamExecutor") },
                { id: "workflow", label: t("workflowExecutor") },
              ],
            },
            {
              id: "trigger",
              label: t("filterTrigger"),
              options: triggers.map((id) => ({ id, label: t(id) })),
            },
            {
              id: "status",
              label: t("filterEnabled"),
              options: statuses.map((id) => ({ id, label: t(id) })),
            },
          ]}
          filter={{
            executorKind: executorKind ? [executorKind] : [],
            trigger: trigger ? [trigger] : [],
            status: status ? [status] : [],
          }}
          onFilter={(value) => {
            const kind = value.executorKind?.at(-1);
            update({
              executorKind: kind,
              trigger: value.trigger?.at(-1),
              status: value.status?.at(-1),
              ...(kind !== executorKind && kind !== "team"
                ? { channelId: undefined }
                : {}),
            });
          }}
          search={
            <RouteSearchDraft
              value={search}
              routeKey={search}
              active={active}
              onCommit={(value) => update({ search: value })}
            >
              {(input) => (
                <SearchField
                  ref={inputRef}
                  {...input}
                  placeholder={t("search")}
                  aria-label={t("search")}
                  onClick={() => setSearchOpen(true)}
                  onChange={(event) => {
                    input.onChange?.(event);
                    setSearchOpen(true);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === "ArrowDown") {
                      event.preventDefault();
                      setSearchOpen(true);
                      event.currentTarget
                        .closest(".ui-as-search")
                        ?.querySelector<HTMLButtonElement>(
                          ".ui-sdl-popc button",
                        )
                        ?.focus();
                    }
                  }}
                >
                  <Popover
                    open={
                      active &&
                      searchOpen &&
                      !!calendar.data?.resources?.length &&
                      search === input.value
                    }
                    onClose={() => setSearchOpen(false)}
                    focusOnOpen={false}
                    width={280}
                    aria-label={t("calendar.choose")}
                  >
                    <div className="max-h-64 overflow-y-auto">
                      {calendar.data?.resources?.map(
                        (task) =>
                          task.taskId && (
                            <Button
                              key={task.taskId}
                              variant="ghost"
                              size="row"
                              onClick={() => {
                                if (!inputRef.current || !task.taskId) return;
                                setSearchOpen(false);
                                onOpen(task.taskId, inputRef.current);
                              }}
                            >
                              <span className="truncate">
                                {task.name || task.taskId}
                              </span>
                            </Button>
                          ),
                      )}
                    </div>
                  </Popover>
                </SearchField>
              )}
            </RouteSearchDraft>
          }
        />
        {refreshError ? (
          <QueryRefreshError
            error={refreshError.error}
            pending={refreshError.isFetching}
            onRetry={() => void refreshError.refetch()}
          />
        ) : null}
        {calendar.data?.partial || activity.data?.partial ? (
          <p role="status" className="text-warning type-ui">
            {t("calendar.partial")}
          </p>
        ) : null}
        {calendar.data && !calendar.data.resources?.length ? (
          <EmptyState
            density="compact"
            title={t(hasFilters ? "noResults" : "empty")}
          />
        ) : calendar.data ? (
          <>
            {!events.length && !calendar.data.partial && (
              <p role="status" className="type-ui text-content-secondary">
                {t("calendar.noEvents")}
              </p>
            )}
            <div className="ui-sdl-calendar">
              <Calendar
                events={events}
                now={now}
                anchor={anchor}
                view={view}
                dir={dir}
                labels={{
                  ...states,
                  locale: i18n.language,
                  now: t("calendar.now"),
                  previous: t("calendar.previous"),
                  next: t("calendar.next"),
                }}
                selectedId={selectedId}
                onOpen={open}
                onChange={change}
              />
            </div>
          </>
        ) : (
          <QueryState
            pending={calendar.isPending}
            error={calendar.error}
            onRetry={() => void calendar.refetch()}
          />
        )}
      </section>
      {picker ? (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) {
              picker.origin.focus();
              setPicker(undefined);
            }
          }}
        >
          <DialogContent
            title={t("calendar.choose")}
            onCloseAutoFocus={(event) => event.preventDefault()}
          >
            <div className="max-h-80 overflow-y-auto px-5 pb-4">
              {picker.items.map((item) => (
                <Button
                  key={item.id}
                  variant="ghost"
                  size="row"
                  onClick={() => {
                    setPicker(undefined);
                    onOpen(item.taskId, picker.origin);
                  }}
                >
                  <span className="truncate">{item.title}</span>
                  <span className="type-ui text-content-secondary ml-auto whitespace-nowrap">
                    {formatTime(item.at, undefined, i18n.language)}
                  </span>
                </Button>
              ))}
            </div>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}
