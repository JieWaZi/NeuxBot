// affectUI Schedule · RangePicker and toolbar, with App Shell SearchField and FilterButton.
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type ComponentProps,
} from "react";
import {
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Funnel,
  Search,
} from "lucide-react";
import {
  FilterMenu,
  type FilterValue,
  type FilterGroup,
} from "./filter-menu-clean";
import { Popover as PopoverItem } from "./popover-clean";
import { TextField } from "./text-field-clean";
import {
  DAY,
  monday as mondayOf,
  ymOf as monthOf,
  monthStart as firstOf,
  formatter,
  calendarTitle,
  type CalendarView,
} from "./calendar-clean";

type Labels = {
  locale: string;
  today: string;
  week: string;
  pick: string;
  prevMonth: string;
  nextMonth: string;
  filter: string;
  clear: string;
  remove: (label: string) => string;
};

export function SearchField({
  children,
  width = 220,
  ...input
}: ComponentProps<typeof TextField> & { width?: number }) {
  return (
    <span className="ui-as-search" style={{ width }}>
      <TextField
        type="search"
        size="sm"
        prefix={<Search size={15} aria-hidden />}
        clearable
        {...input}
      />
      {children}
    </span>
  );
}

export function ScheduleToolbar({
  search,
  view,
  shownDay,
  today,
  labels,
  onChange,
  groups,
  filter,
  onFilter,
}: {
  search: ReactNode;
  view: CalendarView;
  shownDay: number;
  today: number;
  labels: Labels;
  onChange: (n: number, view: CalendarView) => void;
  groups: FilterGroup[];
  filter: FilterValue;
  onFilter: (value: FilterValue) => void;
}) {
  const isToday = view === "day" && shownDay === today;
  const isWeek = view === "week" && mondayOf(shownDay) === mondayOf(today);
  const rangeText = calendarTitle(shownDay, view, labels.locale);
  return (
    <>
      <style href="ui-sdl-toolbar" precedence="default">
        {css}
      </style>
      <div className="ui-sdl-tools">
        {search}
        <div className="ui-sdl-range" role="group" aria-label={labels.pick}>
          <button
            type="button"
            className="ui-sdl-chip"
            aria-pressed={isToday}
            onClick={() => {
              onChange(today, "day");
            }}
          >
            {labels.today}
          </button>
          <button
            type="button"
            className="ui-sdl-chip"
            aria-pressed={isWeek}
            onClick={() => {
              onChange(today, "week");
            }}
          >
            {labels.week}
          </button>
          {/* The range shown – opens a month to pick another week or day */}
          <RangePicker
            day={shownDay}
            week={view !== "day"}
            today={today}
            label={rangeText}
            labels={labels}
            onPick={(n) => onChange(n, view)}
          />
        </div>
        <div className="ui-sdl-tools__end">
          <FilterButton
            label={labels.filter}
            labels={labels}
            groups={groups}
            value={filter}
            onChange={onFilter}
          />
        </div>
      </div>
    </>
  );
}
function Popover({
  open,
  onClose,
  children,
  align = "start",
  side = "bottom",
  className,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  align?: "start" | "end";
  side?: "bottom" | "top" | "right";
  className?: string;
}) {
  return (
    <PopoverItem
      open={open}
      onClose={onClose}
      unstyled
      // To the right, its bottom edge lines up with the trigger's – as the shell's own did
      side={side}
      align={side === "right" ? "end" : align}
      offset={side === "right" ? 12 : 6}
      className={["ui-as-popover", className].filter(Boolean).join(" ")}
    >
      {children}
    </PopoverItem>
  );
}

function FilterButton({
  label,
  labels,
  groups,
  value,
  onChange,
  align = "end",
}: {
  label: string;
  labels: Labels;
  groups: FilterGroup[];
  value: FilterValue;
  onChange: (value: FilterValue) => void;
  align?: "start" | "end";
}) {
  const [open, setOpen] = useState(false);
  const count = Object.values(value).reduce((n, ids) => n + ids.length, 0);
  return (
    <span className="ui-as-anchor">
      <button
        type="button"
        className="ui-as-tool ui-as-tool--label"
        aria-expanded={open}
        data-active={count > 0 || undefined}
        onClick={() => setOpen((o) => !o)}
      >
        <Funnel aria-hidden size={15} />
        {label}
        {count > 0 ? (
          <span className="ui-as-tool__count">{count}</span>
        ) : (
          <ChevronDown aria-hidden size={13} />
        )}
      </button>
      <Popover
        open={open}
        onClose={() => setOpen(false)}
        align={align}
        className="ui-as-popover--filter"
      >
        <FilterMenu
          groups={groups}
          value={value}
          onChange={onChange}
          defaultOpen={groups.map((g) => g.id)}
          hints={false}
          title={label}
          clearLabel={labels.clear}
          removeLabel={labels.remove}
        />
      </Popover>
    </span>
  );
}

function RangePicker({
  day,
  week,
  today,
  label,
  labels,
  onPick,
}: {
  labels: Labels;
  day: number;
  week: boolean;
  today: number;
  label: string;
  onPick: (day: number) => void;
}) {
  const fmtDay = formatter(labels.locale);
  const WEEKDAYS = Array.from({ length: 7 }, (_, i) =>
    fmtDay(mondayOf(day) + i, { weekday: "short" }),
  );
  const [open, setOpen] = useState(false);
  const [ym, setYm] = useState(() => monthOf(day));
  const [focus, setFocus] = useState(day);
  const grid = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);

  // Focus follows the arrow keys
  useEffect(() => {
    if (!open || !moved.current) return;
    moved.current = false;
    requestAnimationFrame(() =>
      grid.current
        ?.querySelector<HTMLElement>(`[data-day="${focus}"]`)
        ?.focus(),
    );
  }, [open, focus, ym]);

  const start = mondayOf(firstOf(ym));
  const days = Array.from({ length: 42 }, (_, i) => start + i);
  const shownMon = mondayOf(day);
  const close = (back = true) => {
    setOpen(false);
    if (back) trigger.current?.focus();
  };
  const pick = (n: number) => {
    onPick(n);
    close();
  };
  const move = (n: number) => {
    moved.current = true;
    setFocus(n);
    if (monthOf(n) !== ym) setYm(monthOf(n));
  };
  const onKey = (e: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[
      e.key
    ];
    if (step) {
      e.preventDefault();
      move(focus + step);
    } else if (e.key === "PageUp" || e.key === "PageDown") {
      e.preventDefault();
      move(focus + (e.key === "PageUp" ? -28 : 28));
    } else if (e.key === "Escape") {
      e.preventDefault();
      close();
    }
  };

  return (
    <span className="ui-sdl-anchor">
      <button
        ref={trigger}
        type="button"
        className="ui-sdl-chip ui-sdl-chip--date"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={label}
        onClick={() => {
          setYm(monthOf(day));
          setFocus(day);
          moved.current = true;
          setOpen(!open);
        }}
      >
        <CalendarDays aria-hidden size={14} />
        <span>{label}</span>
        <ChevronDown aria-hidden size={12} />
      </button>
      <Popover
        open={open}
        onClose={() => close(false)}
        align="start"
        className="ui-sdl-pick"
      >
        <div
          className="ui-sdl-pick__in"
          role="dialog"
          aria-label={labels.pick}
          data-week={week || undefined}
        >
          <div className="ui-sdl-pick__nav">
            <button
              type="button"
              className="ui-sdl-pick__arrow"
              aria-label={labels.prevMonth}
              onClick={() => move(firstOf(ym - 1))}
            >
              <ChevronLeft aria-hidden size={14} />
            </button>
            <span className="ui-sdl-pick__title" aria-live="polite">
              {fmtDay(firstOf(ym), { month: "long", year: "numeric" })}
            </span>
            <button
              type="button"
              className="ui-sdl-pick__arrow"
              aria-label={labels.nextMonth}
              onClick={() => move(firstOf(ym + 1))}
            >
              <ChevronRight aria-hidden size={14} />
            </button>
          </div>
          <div
            className="ui-sdl-pick__row ui-sdl-pick__head"
            aria-hidden="true"
          >
            {WEEKDAYS.map((w, i) => (
              <span key={i}>{w}</span>
            ))}
          </div>
          <div
            ref={grid}
            className="ui-sdl-pick__weeks"
            role="grid"
            onKeyDown={onKey}
          >
            {Array.from({ length: 6 }, (_, r) => (
              <div
                key={r}
                role="row"
                className="ui-sdl-pick__row"
                data-shown={(week && days[r * 7] === shownMon) || undefined}
              >
                {days.slice(r * 7, r * 7 + 7).map((n, c) => {
                  const chosen = week
                    ? n >= shownMon && n <= shownMon + 6
                    : n === day;
                  return (
                    <span key={n} role="gridcell" aria-selected={chosen}>
                      <button
                        type="button"
                        className="ui-sdl-pick__day"
                        data-day={n}
                        data-outside={monthOf(n) !== ym || undefined}
                        data-weekend={c > 4 || undefined}
                        data-chosen={chosen || undefined}
                        data-edge={
                          week && chosen
                            ? c === 0
                              ? "start"
                              : c === 6
                                ? "end"
                                : undefined
                            : undefined
                        }
                        aria-current={n === today ? "date" : undefined}
                        aria-label={fmtDay(n, {
                          weekday: "long",
                          month: "long",
                          day: "numeric",
                          year: "numeric",
                        })}
                        tabIndex={n === focus ? 0 : -1}
                        onClick={() => pick(n)}
                      >
                        {new Date(n * DAY).getUTCDate()}
                      </button>
                    </span>
                  );
                })}
              </div>
            ))}
          </div>
          <button
            type="button"
            className="ui-sdl-pick__today"
            onClick={() => pick(today)}
          >
            {week ? labels.week : labels.today}
          </button>
        </div>
      </Popover>
    </span>
  );
}

const css = /* css */ `
.ui-ags-section { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.ui-ags-card { margin: 0; padding: 0; list-style: none; border-radius: var(--aui-radius-lg, 10px); background: var(--card); box-shadow:var(--card-shadow); }
.ui-sdl {container:ui-sdl / inline-size;min-width:0;}
.ui-sdl,.ui-ags,.ui-ags-panel {
  --card: var(--aui-surface, #ffffff);
  --ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --text: var(--aui-muted, rgba(0, 0, 0, 0.61));
  --muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --faint: var(--aui-placeholder, rgba(0, 0, 0, 0.27));
  --chip: var(--aui-subtle, rgba(0, 0, 0, 0.04));
  --card-shadow: var(--aui-shadow-card, 0 0 0 0.5px var(--aui-border, rgba(0, 0, 0, 0.06)), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05));
  --card-shadow-hover: 0 0 0 0.5px var(--aui-border-strong, rgba(0, 0, 0, 0.1)), 0 2px 6px -1px rgba(0, 0, 0, 0.08), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --on-ink: #ffffff;
  --ease: var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1));
  --ui-sdl-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  --sdl-edge: rgba(0, 0, 0, 0.09);
  --sdl-bg: var(--panel, var(--card));
  --sdl-layer: color-mix(in srgb, var(--ink) 3.5%, transparent);

}
:where(.dark,[data-theme="dark"]) :is(.ui-sdl,.ui-ags,.ui-ags-panel){--sdl-edge:rgba(255,255,255,.09);--sdl-live-ink:#6cb6ff;
  --card: var(--aui-surface, #1b1b1e);
  --ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --text: var(--aui-muted, rgba(255, 255, 255, 0.62));
  --muted: var(--aui-muted, rgba(255, 255, 255, 0.45));
  --faint: var(--aui-placeholder, rgba(255, 255, 255, 0.28));
  --chip: var(--aui-subtle, rgba(255, 255, 255, 0.06));
  --card-shadow: var(--aui-shadow-card, 0 0 0 0.5px var(--aui-border, rgba(255, 255, 255, 0.1)), 0 1px 2px rgba(0, 0, 0, 0.4));
  --card-shadow-hover: 0 0 0 0.5px var(--aui-border-strong, rgba(255, 255, 255, 0.16)), 0 2px 6px rgba(0, 0, 0, 0.4);
  --on-ink: #111113;
}
.ui-sdl {--sdl-live-ink:var(--aui-blue,#0066cc)}
.ui-sdl button:focus-visible {outline:2px solid var(--ui-sdl-focus);outline-offset:2px}
.ui-as-tool {border:none;cursor:pointer;padding:0;}
.ui-as-search {position:relative;display:block;min-width:0;}
.ui-sdl-sec { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px; min-width: 0; margin: 0; }
.ui-sdl-tools { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ui-sdl-range { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.ui-sdl-tools__end { margin-left: auto; }
.ui-sdl-chip { position: relative; display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 11px; border: 0; border-radius: 8px; background: var(--card); box-shadow: 0 0 0 0.5px var(--sdl-edge), 0 1px 2px rgba(0, 0, 0, 0.04); font: inherit; font-size: 12.5px; font-weight: 500; color: var(--muted); white-space: nowrap; cursor: pointer; transition: background-color 120ms ease, color 120ms ease; }
.ui-sdl-chip:hover { color: var(--ink); }
.ui-sdl-chip[aria-pressed="true"] { background: var(--chip); box-shadow: none; color: var(--ink); }
.ui-sdl-chip--date { color: var(--ink); font-variant-numeric: tabular-nums; }
.ui-sdl-chip--date > svg { flex: none; color: var(--muted); }
.ui-sdl-anchor { position: relative; display: inline-flex; }

/* The month in the range's popover – like the Date Picker: days that touch, the week shown as one dark band */
.ui-sdl-pick { z-index: 20; padding: 8px; border-radius: calc(var(--aui-radius-lg, 10px) + 2px); background: var(--aui-overlay, var(--card)); box-shadow: var(--aui-shadow-popover, 0 0 0 0.5px var(--line-strong), 0 12px 32px -8px rgba(0, 0, 0, 0.16)); }
.ui-sdl-pick__in { --cell: 34px; display: grid; width: calc(var(--cell) * 7); font-size: 13px; color: var(--ink); }
.ui-sdl-pick__nav { display: flex; align-items: center; gap: 4px; height: 28px; margin-bottom: 4px; }
.ui-sdl-pick__title { flex: 1; min-width: 0; overflow: hidden; font-weight: 500; text-align: center; white-space: nowrap; text-overflow: ellipsis; }
.ui-sdl-pick__arrow { display: grid; flex: none; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px; background: none; color: var(--muted); cursor: pointer; transition: background-color 120ms ease, color 120ms ease; }
.ui-sdl-pick__arrow:hover { background: var(--sdl-layer); color: var(--ink); }
.ui-sdl-pick__row { display: grid; grid-template-columns: repeat(7, var(--cell)); }
.ui-sdl-pick__row > span { display: grid; height: var(--cell); }
.ui-sdl-pick__head > span { height: 24px; font-size: 10px; font-weight: 500; line-height: 24px; letter-spacing: 0.5px; text-align: center; text-transform: uppercase; color: var(--muted); }
.ui-sdl-pick__day { position: relative; margin: 2px; padding: 0; border: 0; border-radius: 6px; background: none; font: inherit; font-size: 13px; font-variant-numeric: tabular-nums; color: var(--ink); cursor: pointer; transition: background-color 120ms ease, color 120ms ease, transform 160ms ease; }
.ui-sdl-pick__day:hover:not([data-chosen]) { background: var(--sdl-layer); }
.ui-sdl-pick__day:active { transform: scale(0.94); }
.ui-sdl-pick__day[data-outside], .ui-sdl-pick__day[data-weekend] { color: var(--muted); }
.ui-sdl-pick__day[aria-current="date"] { color: var(--sdl-live-ink); font-weight: 500; }
.ui-sdl-pick__day[aria-current="date"]::after { content: ""; position: absolute; bottom: 3px; left: 50%; width: 4px; height: 4px; margin-left: -2px; border-radius: 50%; background: currentColor; }
.ui-sdl-pick__day[data-chosen] { background: var(--ink); color: var(--card); font-weight: 500; }
/* A week: its five days join into one band, the hovered week shows as a wash */
.ui-sdl-pick__in[data-week] .ui-sdl-pick__day { margin-inline: 0; border-radius: 0; }
.ui-sdl-pick__in[data-week] .ui-sdl-pick__row > span:first-child .ui-sdl-pick__day { margin-inline-start: 2px; border-start-start-radius: 6px; border-end-start-radius: 6px; }
.ui-sdl-pick__in[data-week] .ui-sdl-pick__row > span:last-child .ui-sdl-pick__day { margin-inline-end: 2px; border-start-end-radius: 6px; border-end-end-radius: 6px; }
.ui-sdl-pick__in[data-week] .ui-sdl-pick__row:not([data-shown]):hover .ui-sdl-pick__day { background: var(--sdl-layer); }
.ui-sdl-pick__day[data-chosen][aria-current="date"] { color: var(--card); }
.ui-sdl-pick__in :focus-visible { outline: 2px solid var(--ui-sdl-focus); outline-offset: -2px; }
.ui-sdl-pick__today { height: 30px; margin-top: 6px; padding: 0; border: 0; border-radius: 7px; background: var(--sdl-layer); font: inherit; font-size: 12.5px; font-weight: 500; color: var(--ink); cursor: pointer; transition: background-color 120ms ease; }
.ui-sdl-pick__today:hover { background: color-mix(in srgb, var(--ink) 7%, transparent); }

/* The calendar – a little taller than its default, the frame scrolls inside */
.ui-sdl-calendar { position: relative; min-width: 0; }
.ui-sdl-calendar .ui-calc { --ui-calc-height: 640px; }
.ui-as-tool {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: 28px;
  height: 28px;
  border-radius: calc(var(--aui-radius, 7px) - 1px);
  background: var(--card);
  box-shadow: var(--card-shadow);
  color: var(--text);
  transition: box-shadow 140ms ease, color 140ms ease;
}
.ui-as-tool svg { color: var(--muted); }
.ui-as-tool:hover { box-shadow: var(--card-shadow-hover); color: var(--ink); }
.ui-as-tool--label { padding: 0 10px; font-size: 13px; }
.ui-as-tool[data-active] { box-shadow: var(--card-shadow-hover); color: var(--ink); }
.ui-as-tool__count {
  display: grid;
  place-items: center;
  min-width: 18px;
  height: 18px;
  padding: 0 5px;
  border-radius: 999px;
  background: var(--ink);
  font-size: 11px;
  font-weight: 500;
  color: var(--on-ink);
  animation: ui-as-pop 220ms var(--ease);
}

/* Popovers: attached to their trigger, they fade and scale in from that side */
.ui-as-anchor { position: relative; display: inline-flex; }
/* The Filter Menu at its own size – 13px rows like every other menu, no shrinking */
.ui-as-popover--filter .ui-fmc { width: 300px; }
.ui-as-popover--filter .ui-fmc__title { font-size: 13px; line-height: 20px; }
@container ui-sdl (max-width: 640px) {
  .ui-sdl-tools .ui-as-search { flex: 1 1 100%; width: auto !important; }
  /* Search on top, then Today, This week and the filter, the range below */
  .ui-sdl-range { display: contents; }
  .ui-sdl-tools__end { order: 4; }
  .ui-sdl-chip--date { order: 5; }
}
`;
