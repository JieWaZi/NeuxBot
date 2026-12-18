/* affectUI / Agent Schedules · Timeline, adapted for recorded and planned task triggers. */
import { useId, useLayoutEffect, useRef, useState } from "react";
import { cluster, type CalendarEvent } from "./calendar-clean";
const MIN = 60000;
const HOUR = 60 * MIN;
const clock = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const BEHIND = 4 * HOUR;
const AHEAD = 8 * HOUR;
const BUCKET = 10 * MIN;
const smooth = (pts: [number, number][]) =>
  pts
    .map(([x, y], i) => {
      if (i === 0) return `M${x.toFixed(1)},${y.toFixed(1)}`;
      const [x0, y0] = pts[Math.max(0, i - 2)] ?? [x, y];
      const [x1, y1] = pts[i - 1] ?? [x, y];
      const [x3, y3] = pts[Math.min(pts.length - 1, i + 1)] ?? [x, y];
      const c1x = x1 + (x - x0) / 6;
      const c1y = y1 + (y - y0) / 6;
      const c2x = x - (x3 - x1) / 6;
      const c2y = y - (y3 - y1) / 6;
      return `C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join("");

export function Timeline({
  events,
  now,
  labels,
  onOpen,
}: {
  events: CalendarEvent[];
  now: number;
  labels: {
    activity: string;
    perTen: string;
    next: string;
    nothingNext: string;
    planned: string;
    triggered: string;
  };
  onOpen: (items: CalendarEvent[], origin: HTMLButtonElement) => void;
}) {
  const fade = useId();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) setW(Math.round(entry.contentRect.width));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const H = 136;
  const capY = 32;
  const base = H - 22;
  const gridTop = 10;
  const from = now - BEHIND;
  const to = now + AHEAD;
  const x = (t: number) => ((t - from) / (to - from)) * w;
  const visible = events.filter(
    (e) => e.at >= from && e.at <= to && (!e.planned || e.at > now),
  );
  const marks = cluster(visible, (e) => x(e.at), 20);
  const next = visible.find((e) => e.planned);
  const past = events.filter(
    (e) => !e.planned && e.at > from - BUCKET && e.at <= now,
  );
  // 从当前时刻往前每十分钟统计一次真实触发次数。
  const steps = Array.from(
    { length: BEHIND / BUCKET + 1 },
    (_, i) => from + i * BUCKET,
  );
  const values = steps.map(
    (t) => past.filter((e) => e.at > t - BUCKET && e.at <= t).length,
  );
  const max = Math.max(1, ...values) * 1.15;
  const y = (v: number) => base - (v / max) * (base - capY - 6);
  // Quiet horizontal lines behind it all
  // Three of them – the top one would cut off the run markers, which end where the chart does
  const grid = [0.25, 0.5, 0.75].map((f) => base - f * (base - gridTop));
  const pts: [number, number][] = steps.map((t, i) => [
    x(t),
    y(values[i] ?? 0),
  ]);
  const line = smooth(pts);
  const head: [number, number] = pts.at(-1) ?? [x(now), base];
  const area = `${line}L${head[0].toFixed(1)},${base}L0,${base}Z`;
  const rate = values.at(-1) ?? 0;

  const ticks: number[] = [];
  const every = w < 420 ? 4 : 2;
  const first = new Date(from);
  first.setMinutes(0, 0, 0);
  for (let t = first.getTime() + HOUR; t < to; t += HOUR)
    if (new Date(t).getHours() % every === 0) ticks.push(t);

  return (
    <section className="ui-ags ui-ags-section" aria-label={labels.activity}>
      <style href="ui-ags-timeline" precedence="default">
        {css}
      </style>
      <div className="ui-ags-card ui-ags-line">
        <div className="ui-ags-line__top">
          <span>{labels.activity}</span>
          <span className="ui-ags-num">
            <b>{rate}</b> {labels.perTen}
          </span>
        </div>
        <div ref={box} className="ui-ags-chart">
          <svg
            width={w}
            height={H}
            viewBox={`0 0 ${w} ${H}`}
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={fade} x1="0" x2="0" y1="0" y2="1">
                <stop
                  offset="0"
                  stopColor="var(--ags-blue)"
                  stopOpacity="0.14"
                />
                <stop offset="1" stopColor="var(--ags-blue)" stopOpacity="0" />
              </linearGradient>
            </defs>
            {grid.map((gy) => (
              <line
                key={gy}
                className="ui-ags-chart__grid"
                x1="0"
                x2={w}
                y1={gy}
                y2={gy}
              />
            ))}
            <line
              className="ui-ags-chart__base"
              x1="0"
              x2={w}
              y1={base}
              y2={base}
            />

            {marks.map(({ items, start }) => {
              const m = items[0];
              return (
                <g
                  key={m.id}
                  className="ui-ags-marker"
                  data-state={m.planned ? "next" : "ran"}
                  style={{
                    ["--ags-tone" as string]: "var(--ags-c-" + m.tone + ")",
                  }}
                >
                  <line x1={start} x2={start} y1={capY} y2={base} />
                  {m.planned ? (
                    <circle cx={start} cy={capY} r="3" />
                  ) : (
                    <rect
                      x={start - 2.5}
                      y={capY - 2.5}
                      width="5"
                      height="5"
                      rx="1"
                    />
                  )}
                </g>
              );
            })}
            <path fill={`url(#${fade})`} d={area} />
            <path className="ui-ags-chart__line" d={line} />
            <circle
              className="ui-ags-chart__glow"
              cx={head[0]}
              cy={head[1]}
              r="9"
            />
            <circle
              className="ui-ags-chart__head"
              cx={head[0]}
              cy={head[1]}
              r="3.5"
            />
            {ticks.map((t) => (
              <text
                key={t}
                className="ui-ags-tick"
                x={x(t)}
                y={H - 4}
                textAnchor="middle"
              >
                {clock.format(t)}
              </text>
            ))}
          </svg>

          {marks.map(({ items, start }) => {
            const m = items[0];
            const label = [
              m.title + (items.length > 1 ? " +" + (items.length - 1) : ""),
              clock.format(m.at),
              m.planned ? labels.planned : labels.triggered,
            ].join(" · ");
            return (
              <button
                type="button"
                key={m.id}
                className="ui-ags-mark"
                style={{ left: start, top: capY, height: base - capY + 10 }}
                aria-label={label}
                title={label}
                onClick={(event) => onOpen(items, event.currentTarget)}
              />
            );
          })}
        </div>
        {next ? (
          <button
            className="ui-ags-line__say"
            type="button"
            onClick={(event) => onOpen([next], event.currentTarget)}
          >
            <b>{labels.next}</b>
            <span className="ui-ags-line__name">{next.title}</span>
            <span className="ui-ags-num ui-ags-faint">
              · {clock.format(next.at)}
            </span>
          </button>
        ) : (
          <p className="ui-ags-line__say ui-ags-faint">{labels.nothingNext}</p>
        )}
      </div>
    </section>
  );
}
const css = `
.ui-ags {
  --ui-ags-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  --ags-out: cubic-bezier(0.23, 1, 0.32, 1);
  --ags-line: var(--aui-border, rgba(0, 0, 0, 0.06));
  --ags-blue: var(--aui-blue, #0190fe);
  --ags-c-violet: var(--aui-purple, #a651f0);
  --ags-c-orange: var(--aui-orange, #f28a2e);
  --ags-c-teal: var(--aui-teal, #13b3a0);
  --ags-c-blue: var(--aui-blue, #0190fe);
}
:where(.dark, [data-theme="dark"]) :is(.ui-ags) {
  --ui-ags-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
  --ags-line: var(--aui-border, rgba(255, 255, 255, 0.07));
  --ags-blue: var(--aui-blue, #4fb0fe);
  --ags-c-violet: var(--aui-purple, #b98af0);
  --ags-c-orange: var(--aui-orange, #f2a15c);
  --ags-c-teal: var(--aui-teal, #4fc3b4);
  --ags-c-blue: var(--aui-blue, #4fb0fe);
}
.ui-ags-num { font-variant-numeric: tabular-nums; }
.ui-ags-faint { color: var(--faint); }
:is(.ui-ags) :focus-visible { outline: 2px solid var(--ui-ags-focus); outline-offset: 2px; }
.ui-ags-line { display: grid; gap: 10px; padding: 14px 16px 14px; }
.ui-ags-line__top { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; font-size: 12px; color: var(--muted); }
.ui-ags-line__top b { font-weight: 500; color: var(--ink); }
.ui-ags-chart { position: relative; contain: inline-size; }
.ui-ags-chart svg { display: block; overflow: visible; }
.ui-ags-chart__grid { stroke: var(--ags-line); stroke-width: 1; opacity: 0.4; }
.ui-ags-chart__base { stroke: var(--ags-line); stroke-width: 1; }
.ui-ags-chart__line { fill: none; stroke: var(--ags-blue); stroke-width: 1.75; stroke-linejoin: round; stroke-linecap: round; }
.ui-ags-chart__head { fill: var(--ags-blue); stroke: var(--card); stroke-width: 1.5; }
.ui-ags-chart__glow { fill: var(--ags-blue); opacity: 0.18; transform-box: fill-box; transform-origin: center; animation: ui-ags-glow 2200ms ease-in-out infinite; }
.ui-ags-tick { font: 400 11px var(--font-sans, inherit); fill: var(--faint); }
.ui-ags-marker line { stroke: var(--ags-tone); stroke-width: 1; opacity: 0.55; }
.ui-ags-marker rect { fill: var(--ags-tone); }
.ui-ags-marker[data-state="next"] line { stroke-dasharray: 2 3; opacity: 0.45; }
.ui-ags-marker[data-state="next"] circle { fill: var(--card); stroke: var(--ags-tone); stroke-width: 1.5; }
.ui-ags-mark { position: absolute; width: 20px; cursor: pointer; margin: -10px 0 0 -10px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); }
.ui-ags-mark:hover { background: color-mix(in srgb, var(--ink) 6%, transparent); }
.ui-ags-line__say { display: flex; align-items: center; gap: 6px; min-width: 0; margin: 0; font-size: 13px; line-height: 20px; color: var(--text); white-space: nowrap; }
.ui-ags-line__say b { font-weight: 500; color: var(--ink); }
.ui-ags-line__name { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
@keyframes ui-ags-glow { 0%, 100% { transform: scale(0.7); opacity: 0.25; } 50% { transform: scale(1.25); opacity: 0.08; } }

.ui-ags-line__say:hover .ui-ags-line__name{text-decoration:underline;}
@media(prefers-reduced-motion:reduce){.ui-ags-chart__glow{animation:none}}
`;
