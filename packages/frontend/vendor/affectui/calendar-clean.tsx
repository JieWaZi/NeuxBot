/* affectUI / Calendar Clean. Adapted for local task occurrences and host navigation. */
import { useLayoutEffect, useRef, type CSSProperties } from "react";
export type CalendarView = "day" | "week";
export type CalendarEvent = {
  id: string;
  taskId: string;
  title: string;
  at: number;
  planned: boolean;
  tone: "blue" | "orange" | "teal" | "violet";
};
export type CalendarLabels = {
  locale: string;
  now: string;
  previous: string;
  next: string;
  planned: string;
  triggered: string;
};
type OpenEvents = (items: CalendarEvent[], origin: HTMLButtonElement) => void;
export const DAY = 86_400_000;
export const dayOf = (s: string | undefined) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s ?? "");
  if (!m) return NaN;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3]))
    return NaN;
  return Math.round(d.getTime() / DAY);
};
const asDate = (n: number) => new Date(n * DAY);
export const iso = (n: number) => asDate(n).toISOString().slice(0, 10);
/** Monday on or before day n (1970-01-01 was a Thursday) */
export const monday = (n: number) => n - ((((n + 3) % 7) + 7) % 7);
/** Months as one number – year × 12 + month – and the first day of one */
export const ymOf = (n: number) => {
  const d = asDate(n);
  return d.getUTCFullYear() * 12 + d.getUTCMonth();
};
export const monthStart = (ym: number) =>
  Math.round(Date.UTC(Math.floor(ym / 12), ym % 12, 1) / DAY);
const clock = (m: number) =>
  String(Math.floor(m / 60) % 24).padStart(2, "0") +
  ":" +
  String(m % 60).padStart(2, "0");

// Calendar days are civil dates. Convert the two boundaries independently across DST.
export const localDay = (d: Date) =>
  Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY;
export function midnight(day: number) {
  const d = asDate(day);
  return new Date(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
  ).getTime();
}
export function calendarRange(anchor: number, view: CalendarView) {
  if (view === "week") return [monday(anchor), monday(anchor) + 7] as const;
  return [anchor, anchor + 1] as const;
}
export function calendarTitle(
  anchor: number,
  view: CalendarView,
  locale: string,
) {
  const [first, end] = calendarRange(anchor, view);
  const fmt = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  return view === "week"
    ? fmt.formatRange(asDate(first), asDate(end - 1))
    : fmt.format(asDate(anchor));
}
export const formatter =
  (locale: string) => (n: number, options: Intl.DateTimeFormatOptions) =>
    asDate(n).toLocaleDateString(locale, { ...options, timeZone: "UTC" });
const minutes = (d: Date) => d.getHours() * 60 + d.getMinutes();
const HOUR = 120;
const HEAD = 36;
const y = (minute: number) => (minute * HOUR) / 60;
const hours = Array.from({ length: 24 }, (_, i) => i);
const hourLabel = (h: number) => clock(h * 60);
type Slot = { e: CalendarEvent; a: number };

export function Calendar({
  events,
  anchor,
  view,
  now,
  labels,
  onOpen,
  onChange,
  selectedId,
  dir,
}: {
  events: CalendarEvent[];
  anchor: number;
  view: CalendarView;
  now: Date;
  labels: CalendarLabels;
  onOpen: OpenEvents;
  onChange: (day: number, view: CalendarView) => void;
  selectedId?: string;
  dir: number;
}) {
  const [first, end] = calendarRange(anchor, view);

  const rows = new Map<number, Slot[]>();
  for (const e of events) {
    const d = new Date(e.at);
    const day = localDay(d);
    if (day < first || day >= end) continue;
    const row = rows.get(day) ?? [];
    row.push({ e, a: minutes(d) });
    rows.set(day, row);
  }
  return (
    <div
      className="ui-calc"
      data-view={view}
      style={{ "--ui-calc-days": end - first } as CSSProperties}
    >
      <style href="ui-calendar-clean" precedence="default">
        {css}
      </style>
      <TimeGrid
        key={view + first}
        onMove={(by) => onChange(anchor + by * (end - first), view)}
        first={first}
        count={end - first}
        rows={rows}
        now={now}
        labels={labels}
        dir={dir}
        onOpen={onOpen}
        selectedId={selectedId}
      />
    </div>
  );
}

// Combine markers that would cover one another. The host opens a chooser for distinct tasks.
export function cluster<T>(
  items: T[],
  position: (item: T) => number,
  gap: number,
) {
  const groups: { start: number; items: [T, ...T[]] }[] = [];
  for (const item of items) {
    const start = position(item);
    const last = groups.at(-1);
    if (last && start - last.start < gap) last.items.push(item);
    else groups.push({ start, items: [item] });
  }
  return groups;
}

const Chevron = ({ back }: { back?: boolean }) => (
  <svg
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden
  >
    <path d={back ? "M10 3.5 5.5 8l4.5 4.5" : "M6 3.5 10.5 8 6 12.5"} />
  </svg>
);

function TimeGrid({
  onMove,
  first,
  count,
  rows,
  now,
  labels,
  dir,
  onOpen,
  selectedId,
}: {
  first: number;
  count: number;
  onMove: (by: number) => void;
  rows: Map<number, Slot[]>;
  now: Date;
  labels: CalendarLabels;
  dir: number;
  onOpen: OpenEvents;
  selectedId?: string;
}) {
  const fmt = formatter(labels.locale);
  const cols = Array.from({ length: count }, (_, i) => first + i);

  const nowMin = minutes(now);
  const today = localDay(now);
  const nowCol = cols.indexOf(today);
  const showNow = nowCol >= 0;
  const height = 24 * HOUR;
  const scroller = useRef<HTMLDivElement>(null);
  const starts = Array.from(rows.values(), (row) => row[0]?.a ?? 1440);
  const initial = useRef(
    starts.length ? Math.min(...starts) : showNow ? nowMin : 480,
  );
  useLayoutEffect(() => {
    const s = scroller.current;
    if (s) s.scrollTop = Math.max(0, y(initial.current) - 16);
  }, []);
  return (
    <div className="ui-calc__main">
      <div ref={scroller} className="ui-calc__frame">
        <div
          className="ui-calc__grid"
          style={{ height: height + HEAD } as CSSProperties}
        >
          <div className="ui-calc__corner">
            <button
              type="button"
              className="ui-calc__nav"
              aria-label={labels.previous}
              onClick={() => onMove(-1)}
            >
              <Chevron back />
            </button>
            <button
              type="button"
              className="ui-calc__nav"
              aria-label={labels.next}
              onClick={() => onMove(1)}
            >
              <Chevron />
            </button>
          </div>
          {cols.map((d, i) => (
            <div
              key={d}
              className="ui-calc__day"
              data-today={d === today || undefined}
              data-weekend={d - monday(d) > 4 || undefined}
              style={{ gridColumn: i + 2 }}
            >
              <span className="ui-calc__date">
                {fmt(d, { day: "2-digit" })}
              </span>{" "}
              {fmt(d, { weekday: "short" })}
            </div>
          ))}

          {/* The hours down the side */}
          <div className="ui-calc__hours" aria-hidden>
            {hours.map((h) => (
              <span
                key={h}
                className="ui-calc__hour"
                style={{ top: y(h * 60) }}
              >
                {h === 0 ? "" : hourLabel(h)}
              </span>
            ))}
          </div>

          {/* A column per day – its meetings on the hour lines */}
          <div
            className="ui-calc__body"
            data-dir={dir > 0 ? "next" : dir < 0 ? "back" : undefined}
          >
            {cols.map((d, i) => (
              <section
                key={d}
                className="ui-calc__col"
                data-weekend={d - monday(d) > 4 || undefined}
                style={{ gridColumn: i + 1 }}
                aria-label={fmt(d, {
                  weekday: "long",
                  month: "long",
                  day: "numeric",
                })}
              >
                {hours.map((h) => (
                  <span
                    key={h}
                    className="ui-calc__line"
                    style={{ top: y(h * 60) }}
                  />
                ))}

                {cluster(
                  [...(rows.get(d) ?? [])].sort((a, b) => a.a - b.a),
                  (p) => p.a,
                  18,
                ).map(({ start, items }, k) => {
                  const entry = items[0].e;
                  const when = clock(start);
                  const title =
                    entry.title +
                    (items.length > 1 ? " +" + (items.length - 1) : "");
                  const label = [
                    title,
                    fmt(d, { weekday: "long" }),
                    when,
                    entry.planned ? labels.planned : labels.triggered,
                  ].join(" · ");
                  return (
                    <article
                      key={entry.id}
                      className="ui-calc__event"
                      data-tone={entry.tone}
                      data-short={entry.planned || undefined}
                      data-selected={
                        items.some((item) => item.e.taskId === selectedId) ||
                        undefined
                      }
                      style={
                        {
                          top: y(start) + 3,
                          height: 30,
                          left: 6,
                          right: 6,
                          "--ui-calc-i": k + i,
                        } as CSSProperties
                      }
                    >
                      <button
                        type="button"
                        className="ui-calc__title"
                        title={label}
                        aria-label={label}
                        onClick={(event) =>
                          onOpen(
                            items.map((item) => item.e),
                            event.currentTarget,
                          )
                        }
                      >
                        <bdi>{title}</bdi>
                      </button>
                      <p className="ui-calc__time">{when}</p>
                    </article>
                  );
                })}
                {showNow && i === nowCol && (
                  <span
                    className="ui-calc__now"
                    style={{ top: y(nowMin) }}
                    aria-label={`${labels.now}, ${clock(nowMin)}`}
                    role="img"
                  />
                )}
              </section>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
const css = /* css */ `
/* Colors and motion as variables – override them on .ui-calc */
.ui-calc {
  --ui-calc-card: var(--aui-surface, #ffffff);
  --ui-calc-strong: var(--aui-ink, #000000);
  --ui-calc-ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --ui-calc-text: var(--aui-muted, rgba(0, 0, 0, 0.61));
  --ui-calc-muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --ui-calc-faint: var(--aui-placeholder, rgba(0, 0, 0, 0.27));
  --ui-calc-grid: rgba(0, 0, 0, 0.07);
  --ui-calc-layer: rgba(0, 0, 0, 0.03);
  --ui-calc-weekend: rgba(0, 0, 0, 0.018);
  --ui-calc-now: #f0529c;
  --ui-calc-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  --ui-calc-shadow: 0 0 0 0.5px var(--aui-border, rgba(0, 0, 0, 0.06)), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --ui-calc-ease: cubic-bezier(0.32, 0.72, 0.24, 1);
  /* Each meeting color: a soft fill, its bar, the link */
  --ui-calc-blue: rgba(1, 144, 254, 0.1);
  --ui-calc-blue-bar: #0190fe;
  --ui-calc-blue-fg: #0062c4;
  --ui-calc-orange: rgba(242, 115, 36, 0.11);
  --ui-calc-orange-bar: #f07324;
  --ui-calc-orange-fg: #b4500f;
  --ui-calc-teal: rgba(19, 179, 160, 0.11);
  --ui-calc-teal-bar: #13b3a0;
  --ui-calc-teal-fg: #0b7a6d;
  --ui-calc-violet: rgba(124, 92, 240, 0.11);
  --ui-calc-violet-bar: #7c5cf0;
  --ui-calc-violet-fg: #5a3dcc;
  position: relative;
  box-sizing: border-box;
  width: 100%;
  container-type: inline-size;
  border-radius: 14px;
  background: var(--ui-calc-card);
  box-shadow: var(--ui-calc-shadow);
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 20px;
  color: var(--ui-calc-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
  font-variant-numeric: tabular-nums;
  direction: ltr;
}
.ui-calc *, .ui-calc *::before, .ui-calc *::after { box-sizing: border-box; }
.ui-calc svg { display: block; flex: none; }
.ui-calc :where(h3, p) { margin: 0; }
.ui-calc button { margin: 0; padding: 0; border: 0; background: none; font: inherit; color: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }

/* The grid scrolls in its frame: the days stay on top, the hours on the side */
.ui-calc__main { display: flex; min-width: 0; }
.ui-calc__frame { flex: 1 1 auto; min-width: 0; max-height: min(var(--ui-calc-height,600px),max(320px, 100vh - 370px)); overflow: auto; border-radius: 0 0 14px 14px; scrollbar-width: thin; }
.ui-calc__grid { position: relative; display: grid; grid-template-columns: 80px repeat(var(--ui-calc-days), minmax(124px, 1fr)); grid-template-rows: 36px 1fr; min-width: calc(80px + var(--ui-calc-days) * 124px); }
.ui-calc__corner { position: sticky; top: 0; left: 0; z-index: 4; grid-row: 1; grid-column: 1; background: var(--ui-calc-card); border-bottom: 0.5px solid var(--ui-calc-grid); }
.ui-calc__day { position: sticky; top: 0; z-index: 3; grid-row: 1; display: flex; align-items: center; justify-content: center; gap: 4px; background: var(--ui-calc-card); border-bottom: 0.5px solid var(--ui-calc-grid); color: var(--ui-calc-muted); font-size: 12px; line-height: 16px; white-space: nowrap; }
.ui-calc__corner { display:flex;align-items:center;justify-content:center;gap:2px; }
.ui-calc .ui-calc__nav {display:grid;place-items:center;width:28px;height:28px;border-radius:8px;color:var(--ui-calc-text);transition:background-color 140ms ease,color 140ms ease;}
.ui-calc .ui-calc__nav:hover {background:var(--ui-calc-layer);color:var(--ui-calc-strong)}
.ui-calc .ui-calc__nav:focus-visible {outline:2px solid var(--ui-calc-focus);outline-offset:-2px}
/* Today: darker, no fill */
.ui-calc__day[data-today] { color: var(--ui-calc-strong); }
/* Saturday and Sunday: a light gray, their names a step lighter */
.ui-calc__day[data-weekend]:not([data-today]) { color: var(--ui-calc-faint); }
.ui-calc__col[data-weekend] { background: var(--ui-calc-weekend); }

.ui-calc__hours { position: sticky; left: 0; z-index: 2; grid-row: 2; grid-column: 1; background: var(--ui-calc-card); border-right: 0.5px solid var(--ui-calc-grid); }
/* The hours start where the title above starts */
.ui-calc__hour { position: absolute; left: 16px; transform: translateY(-50%); color: var(--ui-calc-muted); font-size: 12px; line-height: 16px; white-space: nowrap; }

.ui-calc__body { position: relative; grid-row: 2; grid-column: 2 / -1; display: grid; grid-template-columns: repeat(var(--ui-calc-days), minmax(0, 1fr)); }
.ui-calc__col { position: relative; min-width: 0; border-left: 0.5px solid var(--ui-calc-grid); }
.ui-calc__col:first-child { border-left: 0; }
.ui-calc__line { position: absolute; left: 0; right: 0; height: 0; border-top: 0.5px solid var(--ui-calc-grid); }
.ui-calc__line:first-child { display: none; }

/* A meeting: a soft tint with a bar on its left */
.ui-calc__event { position: absolute; z-index: 1; container-type: inline-size; display: flex; flex-direction: column; min-width: 0; overflow: hidden; padding: 6px 8px 6px 15px; border-radius: 8px; background: linear-gradient(var(--ui-calc-tone), var(--ui-calc-tone)), var(--ui-calc-card); color: var(--ui-calc-ink); animation: ui-calc-in 420ms var(--ui-calc-ease) calc(min(var(--ui-calc-i), 10) * 30ms) both; }
.ui-calc__event::before { content: ""; position: absolute; top: 6px; bottom: 6px; left: 6px; width: 3px; border-radius: 2px; background: var(--ui-calc-bar); }
.ui-calc__event[data-tone="blue"] { --ui-calc-tone: var(--ui-calc-blue); --ui-calc-bar: var(--ui-calc-blue-bar); --ui-calc-fg: var(--ui-calc-blue-fg); }
.ui-calc__event[data-tone="orange"] { --ui-calc-tone: var(--ui-calc-orange); --ui-calc-bar: var(--ui-calc-orange-bar); --ui-calc-fg: var(--ui-calc-orange-fg); }
.ui-calc__event[data-tone="teal"] { --ui-calc-tone: var(--ui-calc-teal); --ui-calc-bar: var(--ui-calc-teal-bar); --ui-calc-fg: var(--ui-calc-teal-fg); }
.ui-calc__event[data-tone="violet"] { --ui-calc-tone: var(--ui-calc-violet); --ui-calc-bar: var(--ui-calc-violet-bar); --ui-calc-fg: var(--ui-calc-violet-fg); }
.ui-calc__title { display: -webkit-box; flex: none; min-width: 0; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; color: var(--ui-calc-strong); font-size: 12px; font-weight: 500; line-height: 16px; text-align: left; overflow-wrap: anywhere; unicode-bidi: isolate; }
/* 标题按钮的点击区域覆盖整个时间块。 */
.ui-calc button.ui-calc__title::after { content: ""; position: absolute; inset: 0; border-radius: 8px; }
.ui-calc button.ui-calc__title:focus-visible { outline: none; }
.ui-calc button.ui-calc__title:focus-visible::after { outline: 2px solid var(--ui-calc-focus); outline-offset: -2px; }
.ui-calc__event:has(button.ui-calc__title):hover { background: linear-gradient(color-mix(in srgb, var(--ui-calc-bar) 6%, var(--ui-calc-tone)), color-mix(in srgb, var(--ui-calc-bar) 6%, var(--ui-calc-tone))), var(--ui-calc-card); }
.ui-calc__time { flex: none; overflow: hidden; margin-top: 1px; color: var(--ui-calc-text); font-size: 11px; line-height: 16px; white-space: nowrap; text-overflow: ellipsis; }
/* 任务只标出触发时刻，虚线表示未来排期。 */
.ui-calc__event { flex-direction: row; align-items:center; gap:6px; padding-block:4px; }
.ui-calc__event[data-short] { flex-direction: row; flex-wrap: nowrap; align-content: flex-start; column-gap: 6px; row-gap: 8px; padding: 4px 8px 4px 15px; background: linear-gradient(color-mix(in srgb, var(--ui-calc-tone) 60%, transparent), color-mix(in srgb, var(--ui-calc-tone) 60%, transparent)), var(--ui-calc-card); box-shadow: none; outline: 1px dashed color-mix(in srgb, var(--ui-calc-bar) 70%, transparent); outline-offset: -1px; }
.ui-calc__event[data-short]::before { top: 6px; bottom: 6px; }
.ui-calc__event[data-short] .ui-calc__title { display: block; flex: 1 1 auto; max-width: 100%; white-space: nowrap; text-overflow: ellipsis; line-height: 20px; font-size: 13px; color: var(--ui-calc-fg); }
.ui-calc__event[data-short] .ui-calc__time { flex: none; line-height: 20px; color: var(--ui-calc-fg); opacity: 0.8; font-size: 11px; }

.ui-calc__event .ui-calc__title { display:block; text-align:left; flex:1 1 auto; white-space:nowrap; text-overflow:ellipsis; }
.ui-calc__event[data-selected] { outline: 2px solid var(--ui-calc-bar); outline-offset:-2px; }
.ui-calc__col { min-height: calc(100% + 34px); }
/* Now: a pink line across today with a dot at its start */
.ui-calc__now { position: absolute; left: 0; right: 0; z-index: 2; height: 0; border-top: 1.5px solid var(--ui-calc-now); pointer-events: none; }
.ui-calc__now::before { content: ""; position: absolute; top: -3.75px; left: -3px; width: 6px; height: 6px; border-radius: 50%; background: var(--ui-calc-now); box-shadow: 0 0 0 2px var(--ui-calc-card); }

/* A new week slides in from the side it comes from */
.ui-calc__body[data-dir="next"] { animation: ui-calc-from-right 380ms var(--ui-calc-ease) both; }
.ui-calc__body[data-dir="back"] { animation: ui-calc-from-left 380ms var(--ui-calc-ease) both; }
.ui-calc__body[data-dir] .ui-calc__event { animation: none; }

@keyframes ui-calc-in { from { opacity: 0; transform: translateY(4px); } }
@keyframes ui-calc-from-right { from { opacity: 0; transform: translateX(24px); } }
@keyframes ui-calc-from-left { from { opacity: 0; transform: translateX(-24px); } }
@media (prefers-reduced-motion: reduce) {
  .ui-calc__event, .ui-calc__body[data-dir] { animation: none; }
}

/* 详情栏展开时优先保留七列。窄列只显示标题，完整时间仍在悬停提示与访问名称中。 */
@container (max-width: 948px) {
  .ui-calc__grid { grid-template-columns: 64px repeat(var(--ui-calc-days), minmax(96px, 1fr)); min-width: calc(64px + var(--ui-calc-days) * 96px); }
  .ui-calc__hour { left: 10px; font-size: 11px; }
}

@container (max-width: 94px) {
  .ui-calc__time { display: none; }
}
:where(.dark, [data-theme="dark"]) .ui-calc {
  --ui-calc-card: var(--aui-surface, #1c1c1e);
  --ui-calc-strong: var(--aui-ink, #ffffff);
  --ui-calc-ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --ui-calc-text: var(--aui-muted, rgba(255, 255, 255, 0.62));
  --ui-calc-muted: var(--aui-muted, rgba(255, 255, 255, 0.45));
  --ui-calc-faint: var(--aui-placeholder, rgba(255, 255, 255, 0.28));
  --ui-calc-grid: rgba(255, 255, 255, 0.08);
  --ui-calc-layer: rgba(255, 255, 255, 0.05);
  --ui-calc-weekend: rgba(255, 255, 255, 0.018);
  --ui-calc-now: #f799c8;
  --ui-calc-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
  --ui-calc-shadow: 0 0 0 0.5px var(--aui-border, rgba(255, 255, 255, 0.1)), 0 1px 2px 0 rgba(0, 0, 0, 0.4);
  /* Deep fills like a dark calendar app, the link a light step of the same color */
  --ui-calc-blue: rgba(1, 120, 230, 0.26);
  --ui-calc-blue-bar: #3ba6ff;
  --ui-calc-blue-fg: #6cbcff;
  --ui-calc-orange: rgba(214, 72, 18, 0.3);
  --ui-calc-orange-bar: #ff7a30;
  --ui-calc-orange-fg: #ff9a5c;
  --ui-calc-teal: rgba(16, 150, 134, 0.28);
  --ui-calc-teal-bar: #2ccbb7;
  --ui-calc-teal-fg: #5edccc;
  --ui-calc-violet: rgba(124, 92, 240, 0.28);
  --ui-calc-violet-bar: #a58bff;
  --ui-calc-violet-fg: #bba6ff;
}
`;
