// affectUI Inspect Agent Card & Inspect Composer. Both use the same measured selection and stage.
// NeuxBot supplies the content, translated labels and motion preference. One pass rests on the first row.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";

/* ---------- The selection: measured on the real rows, so the marks line up with them ---------- */

const IN_MS = 560;
const OUT_MS = 180;
const GAP_MS = 120;

type Row = { name: string; x: number; top: number; height: number; width: number; card: { x: number; y: number; w: number; h: number } };
type Card = { x: number; y: number; w: number; h: number; rows: Row[] };

// Layout boxes (offset*), not rects – the stage is tilted, and may sit inside a zoom
const offset = (from: HTMLElement, to: HTMLElement) => {
  let x = 0;
  let y = 0;
  for (let e: HTMLElement | null = from; e && e !== to; e = e.offsetParent as HTMLElement | null) {
    x += e.offsetLeft;
    y += e.offsetTop;
  }
  return { x, y };
};

/** Finds the main card and its rows (data-row="Name", in their order) in the stage, also those in the card above */
function useSelection(stage: RefObject<HTMLDivElement | null>, playing: boolean, hold: number, delay: number) {
  const [card, setCard] = useState<Card | null>(null);
  const [step, setStep] = useState(0);
  const [shown, setShown] = useState(false);

  useLayoutEffect(() => {
    const el = stage.current;
    const node = el?.querySelector<HTMLElement>("[data-main]");
    if (!el || !node) return;
    const measure = () => {
      const n = offset(node, el);
      const rows = [...el.querySelectorAll<HTMLElement>("[data-row]")]
        .sort((a, b) => Number(a.dataset.order) - Number(b.dataset.order))
        .map((r) => {
          const holder = r.closest<HTMLElement>("[data-card]") ?? node;
          const h = offset(holder, el);
          const c = { x: h.x - n.x, y: h.y - n.y, w: holder.offsetWidth, h: holder.offsetHeight };
          const at = offset(r, holder);
          // Its content box – a row with side padding starts and ends inside it
          const cs = getComputedStyle(r);
          const left = parseFloat(cs.paddingLeft) || 0;
          const right = parseFloat(cs.paddingRight) || 0;
          return { name: r.dataset.row ?? "", x: c.x + at.x + left, top: c.y + at.y, height: r.offsetHeight, width: r.offsetWidth - left - right, card: c };
        });
      setCard({ x: n.x, y: n.y, w: node.offsetWidth, h: node.offsetHeight, rows });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    el.querySelectorAll("[data-card], [data-row]").forEach((part) => ro.observe(part));
    return () => ro.disconnect();
  }, [stage]);

  const count = card?.rows.length ?? 0;
  useEffect(() => {
    if (!count) return;
    if (!playing) {
      setStep(0);
      setShown(true);
      return;
    }
    // Allow the last frame to settle before selecting the next measured row.
    const timers: number[] = [];
    const later = (fn: () => void, ms: number) => timers.push(window.setTimeout(fn, ms));
    const next = (i: number) => {
      setStep(i % count);
      later(() => setShown(true), 30);
      if (i === count) return;
      later(() => setShown(false), 30 + IN_MS + hold);
      later(() => next(i + 1), 30 + IN_MS + hold + OUT_MS + GAP_MS);
    };
    setShown(false);
    later(() => next(0), delay);
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, [count, playing, hold, delay]);


  const row = card?.rows[step % (count || 1)];
  const style =
    card && row
      ? ({
          "--x": `${card.x}px`,
          "--y": `${card.y}px`,
          "--w": `${card.w}px`,
          "--h": `${card.h}px`,
          "--cx": `${row.card.x}px`,
          "--cy": `${row.card.y}px`,
          "--cw": `${row.card.w}px`,
          "--ch": `${row.card.h}px`,
          "--ft": `${row.top - 10}px`,
          "--fh": `${row.height + 20}px`,
          "--rx": `${row.x}px`,
          "--rw": `${row.width}px`,
        } as CSSProperties)
      : undefined;
  return { row, style, shown, last: !!card && row === card.rows[count - 1] };
}

export function InspectScene({
  children, above, playing, mirror = false,
}: {
  children: ReactNode;
  above: ReactNode;
  playing: boolean;
  mirror?: boolean;
}) {
  const stage = useRef<HTMLDivElement>(null);
  const { row, style, shown, last } = useSelection(stage, playing, 1600, 250);
  return (
    <div className="ui-iac" data-mirror={mirror ? "" : undefined} aria-hidden="true">
      <style href="ui-inspect-scene" precedence="default">{css}</style>
      <div ref={stage} className="ui-iac__stage">
        <div className="ui-iac__main">
          <div className="ui-iac__above">{above}</div>
          {children}
        </div>
        {row && (
          <div className="ui-iac__marks" style={style}>
            <div className="ui-iac__select" data-shown={shown ? "" : undefined} data-last={last ? "" : undefined} data-other={row.card.y !== 0 ? "" : undefined}>
              <span className="ui-iac__frame">
                <span className="ui-iac__box" />
                <span className="ui-iac__tag">
                  <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.2">
                    <rect x="1.5" y="2" width="9" height="3" rx="1" />
                    <rect x="1.5" y="7" width="6" height="3" rx="1" />
                  </svg>
                  {row.name}
                </span>
                <span className="ui-iac__handle ui-iac__handle--tl" />
                <span className="ui-iac__handle ui-iac__handle--tr" />
                <span className="ui-iac__handle ui-iac__handle--br" />
                <span className="ui-iac__handle ui-iac__handle--bl" />
                <span className="ui-iac__badge ui-iac__badge--blue ui-iac__badge--pad-top">10</span>
                <span className="ui-iac__badge ui-iac__badge--blue ui-iac__badge--pad-side">10</span>
              </span>
              <span className="ui-iac__guide" />
              <span className="ui-iac__badge ui-iac__badge--red ui-iac__badge--edge">0</span>
              <svg className="ui-iac__cursor" viewBox="0 0 24 24">
                <path
                  d="M9 11V4.5a1.5 1.5 0 0 1 3 0V10m0-1.5a1.5 1.5 0 0 1 3 0V11m0-1a1.5 1.5 0 0 1 3 0v1.5m0 0a1.5 1.5 0 0 1 3 0V15a7 7 0 0 1-7 7h-1.2a6 6 0 0 1-4.6-2.2L4.6 16.4a1.6 1.6 0 0 1 2.4-2.1L9 16V11"
                  fill="#fff"
                  stroke="#111"
                  strokeWidth="1.3"
                  strokeLinejoin="round"
                />
              </svg>
              <span className="ui-iac__size">
                <b>{Math.round(row.width)}px</b>
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

const css = /* css */ `
/* Colors and motion as variables – override them on .ui-iac */
.ui-iac {
  --ui-iac-blue: #4f8ff7;
  --ui-iac-red: #ff3b30;
  --ui-iac-hatch: rgba(79, 143, 247, 0.3);
  --ui-iac-dash: rgba(79, 143, 247, 0.85);
  --ui-iac-handle: #ffffff;
  position: relative;
  box-sizing: border-box;
  display: inline-block;
  /* Room for the card above, the tilted card's edge and its shadow, which the fade would otherwise cut */
  padding: 168px 0 56px 64px;
  font-family: "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  -webkit-font-smoothing: antialiased;
  /* Fades out to the right and the bottom */
  -webkit-mask-image: linear-gradient(90deg, #000 74%, transparent 100%), linear-gradient(180deg, #000 40%, transparent 82%);
  -webkit-mask-composite: source-in;
  mask-image: linear-gradient(90deg, #000 74%, transparent 100%), linear-gradient(180deg, #000 40%, transparent 82%);
  mask-composite: intersect;
}
.ui-iac[data-mirror] { padding: 168px 64px 56px 0; }
.ui-iac *, .ui-iac *::before, .ui-iac *::after { box-sizing: border-box; }
.ui-iac svg { display: block; flex: none; }
/* Tilted back like a sheet lying on a desk */
.ui-iac__stage { position: relative; width: calc(320px + 10px); padding: 22px 0 0 10px; transform: perspective(1100px) rotateX(30deg) rotateY(-14deg) rotateZ(7deg); transform-origin: 0 0; }
.ui-iac[data-mirror] .ui-iac__stage { padding: 22px 10px 0 0; }
.ui-iac__main { position: relative; }
/* The card above: 6px over the main one and 16px further out, faded out towards the top (40px of room so its stroke
   and shadow aren't cut) */
.ui-iac__above { position: absolute; left: -56px; right: -24px; bottom: calc(100% + 6px - 40px); padding: 0 40px 40px; -webkit-mask-image: linear-gradient(180deg, transparent 15%, #000 85%); mask-image: linear-gradient(180deg, transparent 15%, #000 85%); }

.ui-iac {
  --ui-iac-card: #ffffff;
  --ui-iac-strong: #000000;
  --ui-iac-ink: rgba(0, 0, 0, 0.88);
  --ui-iac-text: rgba(0, 0, 0, 0.61);
  --ui-iac-muted: rgba(0, 0, 0, 0.45);
  --ui-iac-badge-bg: rgba(0,0,0,0.05);
  --ui-iac-badge-fg: var(--ui-iac-text);
  --ui-iac-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  color: var(--ui-iac-text);
}
/* The card: drawn wider and taller than its content (room below the detail), so it runs on past the fade */
.ui-iac__card { position: relative; display: grid; gap: 6px; width: 320px; padding: 10px 10px 8px; border-radius: 8px; background: var(--ui-iac-card); box-shadow: var(--ui-iac-shadow); }
.ui-iac__card > * { max-width: 236px; }
/* Keep both annotations in the row gap: 10px of frame padding + 14px tag - 3px overlap. */
.ui-iac__card[data-main] { row-gap: 22px; padding-bottom: 72px; box-shadow: var(--ui-iac-shadow), 0 18px 40px -10px rgba(0, 0, 0, 0.12), 0 40px 80px -24px rgba(0, 0, 0, 0.1); }
.ui-iac__above .ui-iac__card { box-shadow: var(--ui-iac-shadow), 0 2px 4px -2px rgba(0, 0, 0, 0.04); }
.ui-iac__top { display: flex; align-items: center; gap: 8px; min-width: 0; }
.ui-iac__avatar { display: grid; flex: none; place-items: center; width: 22px; height: 22px; border-radius: 6px; background: var(--ui-iac-card); box-shadow: var(--ui-iac-shadow); font-size: 10px; font-weight: 500; }
.ui-iac__avatar > svg { width: 13px; height: 13px; }
.ui-iac__who { display: grid; flex: 1; min-width: 0; }
.ui-iac__name { overflow: hidden; font-weight: 500; line-height: 16px; color: var(--ui-iac-strong); white-space: nowrap; text-overflow: ellipsis; }
.ui-iac__model { overflow: hidden; font-size: 11px; line-height: 14px; color: var(--ui-iac-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-iac__status { display: inline-flex; flex: none; align-items: center; gap: 4px; height: 18px; padding: 0 6px 0 4px; border-radius: 4px; background: var(--ui-iac-badge-bg); color: var(--ui-iac-badge-fg); font-size: 11px; font-weight: 500; line-height: 16px; white-space: nowrap; }
.ui-iac__task { display: -webkit-box; margin: 0; overflow: hidden; font-size: 12px; line-height: 16px; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.ui-iac__tools { display: inline-flex; margin-right: 6px; vertical-align: top; }
.ui-iac__tool { display: grid; place-items: center; width: 16px; height: 16px; border-radius: 4px; background: var(--ui-iac-card); box-shadow: var(--ui-iac-shadow); }
.ui-iac__tool + .ui-iac__tool { margin-left: -4px; }
.ui-iac__tool > svg { width: 10px; height: 10px; }
.ui-iac__meta { display: flex; align-items: center; min-height: 20px; }
.ui-iac__item { font-size: 11px; font-weight: 500; line-height: 16px; color: var(--ui-iac-ink); font-variant-numeric: tabular-nums; }
.ui-iac__detail { font-weight: 400; color: var(--ui-iac-muted); }
:where(.dark, [data-theme="dark"]) .ui-iac {
  --ui-iac-card: #1c1c1f;
  --ui-iac-strong: #ffffff;
  --ui-iac-ink: rgba(255, 255, 255, 0.92);
  --ui-iac-text: rgba(255, 255, 255, 0.62);
  --ui-iac-muted: rgba(255, 255, 255, 0.45);
  --ui-iac-badge-bg: rgba(255,255,255,0.08);
  --ui-iac-badge-fg: var(--ui-iac-text);
  --ui-iac-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 1px 2px rgba(0, 0, 0, 0.4);
}

.ui-iac[data-mirror] {
  --ui-icp-card: #ffffff;
  --ui-icp-tray: #f5f5f5;
  --ui-icp-hint: rgba(0, 0, 0, 0.36);
  --ui-icp-icon: rgba(0, 0, 0, 0.447);
  --ui-icp-muted: rgba(0, 0, 0, 0.45);
  --ui-icp-faint: rgba(0, 0, 0, 0.27);
  --ui-icp-fill: rgba(0, 0, 0, 0.06);
  --ui-icp-line: rgba(0, 0, 0, 0.06);
  --ui-icp-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  color: var(--ui-icp-muted);
}
.ui-icp__body { position: relative; width: 320px; border-radius: 16px; background: var(--ui-icp-tray); box-shadow: var(--ui-icp-shadow); }
.ui-icp__body[data-main] { box-shadow: var(--ui-icp-shadow), 0 18px 40px -10px rgba(0, 0, 0, 0.12), 0 40px 80px -24px rgba(0, 0, 0, 0.1); }
.ui-icp__write { position: relative; padding: 14px 10px 10px; border-radius: 16px; background: var(--ui-icp-card); box-shadow: 0 0 0 0.5px var(--ui-icp-line), 0 1px 2px 0 rgba(0, 0, 0, 0.04); }
.ui-icp__field { padding: 0 4px; }
.ui-icp__message { display: block; height: 40px; overflow: hidden; color: var(--ui-icp-hint); }
.ui-icp__tools { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 22px; }
.ui-icp__group { display: flex; align-items: center; gap: 4px; }
.ui-icp__icon { display: grid; place-items: center; width: 28px; height: 28px; color: var(--ui-icp-icon); }
.ui-icp__icon svg { width: 16px; height: 16px; }
.ui-icp__icon svg:not([fill="none"]) { fill: currentColor; }
.ui-icp__approval { display: inline-flex; align-items: center; gap: 6px; height: 28px; padding: 0 8px; white-space: nowrap; }
.ui-icp__approval-icon { width: 16px; height: 16px; color: var(--ui-icp-icon); }
.ui-icp__approval-icon svg, .ui-icp__chevron svg { width: 100%; height: 100%; }
.ui-icp__chevron { width: 14px; height: 14px; margin-left: -2px; color: var(--ui-icp-faint); }
.ui-icp__send { display: grid; place-items: center; width: 28px; height: 28px; margin-left: 2px; border-radius: 999px; background: var(--ui-icp-fill); color: var(--ui-icp-faint); }
.ui-icp__send svg { width: 16px; height: 16px; }
.ui-icp__foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; height: 36px; padding: 0 6px; }
.ui-icp__row { display: inline-flex; align-items: center; gap: 7px; height: 26px; padding: 0 8px 0 7px; font-size: 12px; line-height: 16px; white-space: nowrap; }
.ui-icp__row--apps { gap: 10px; }
.ui-icp__folder { width: 16px; height: 16px; }
.ui-icp__folder svg { width: 100%; height: 100%; }
.ui-icp__logos { display: flex; align-items: center; gap: 6px; }
.ui-icp__logos svg { width: 13px; height: 13px; }
:where(.dark, [data-theme="dark"]) .ui-iac[data-mirror] {
  --ui-icp-card: #1c1c1f;
  --ui-icp-tray: #141416;
  --ui-icp-hint: rgba(255, 255, 255, 0.38);
  --ui-icp-icon: rgba(255, 255, 255, 0.55);
  --ui-icp-muted: rgba(255, 255, 255, 0.5);
  --ui-icp-faint: rgba(255, 255, 255, 0.3);
  --ui-icp-fill: rgba(255, 255, 255, 0.08);
  --ui-icp-line: rgba(255, 255, 255, 0.08);
  --ui-icp-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 1px 2px rgba(0, 0, 0, 0.4);
}

/* The selection: over the card, coming in piece by piece – the cursor, the blue frame, its handles, the tag, the
   numbers, the red guide and the width – and leaving all at once */
.ui-iac__marks { position: absolute; z-index: 2; left: var(--x); top: var(--y); width: var(--w); height: var(--h); pointer-events: none; }
.ui-iac__select { position: absolute; inset: 0; }
.ui-iac__select > *,
.ui-iac__frame > * { opacity: 0; transform: scale(0.94); transition: opacity 160ms ease, transform 160ms ease; }
.ui-iac__select[data-shown] > *,
.ui-iac__select[data-shown] .ui-iac__frame > * { opacity: 1; transform: none; transition: opacity 220ms ease var(--d, 0ms), transform 260ms cubic-bezier(0.22, 1, 0.36, 1) var(--d, 0ms); }
.ui-iac__select > .ui-iac__frame { opacity: 1; transform: none; transition: none; }
.ui-iac__select > .ui-iac__cursor { transform: translate(6px, 6px); --d: 0ms; }
.ui-iac__select[data-shown] > .ui-iac__cursor { transform: none; }
.ui-iac__select > .ui-iac__guide { transform: scaleY(0); transform-origin: 50% 0; --d: 280ms; }
.ui-iac__select[data-shown] > .ui-iac__guide { transform: none; }
/* On the card above (it fades out towards the top) the guide fades out upwards with it */
.ui-iac__select[data-other] > .ui-iac__guide { -webkit-mask-image: linear-gradient(180deg, transparent 10%, #000 75%); mask-image: linear-gradient(180deg, transparent 10%, #000 75%); }
.ui-iac__box { --d: 90ms; }
.ui-iac__handle { --d: 160ms; }
.ui-iac__tag { --d: 200ms; }
.ui-iac__frame > .ui-iac__badge { --d: 250ms; }
.ui-iac__select > .ui-iac__badge, .ui-iac__select > .ui-iac__size { --d: 300ms; }

/* The frame: the row with 10px of padding all round, across its card; hatch only in the padding, a dashed line where
   the padding ends */
.ui-iac__frame { position: absolute; top: var(--ft); left: var(--cx); width: var(--cw); height: var(--fh); }
.ui-iac__box { position: absolute; inset: 0; box-shadow: inset 0 0 0 1px var(--ui-iac-blue); }
.ui-iac__box::before {
  content: "";
  position: absolute;
  inset: 0;
  background: repeating-linear-gradient(135deg, var(--ui-iac-hatch) 0 0.6px, transparent 0.6px 3.5px);
  clip-path: polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, 10px 10px, 10px calc(100% - 10px), calc(100% - 10px) calc(100% - 10px), calc(100% - 10px) 10px, 10px 10px);
}
.ui-iac__box::after { content: ""; position: absolute; inset: 10px; border: 0.6px dashed var(--ui-iac-dash); border-radius: 4px; }
.ui-iac__tag { position: absolute; left: -0.5px; bottom: calc(100% - 3px); display: inline-flex; align-items: center; gap: 3px; height: 14px; padding: 0 5px 0 4px; border-radius: 3px; background: var(--ui-iac-blue); color: #fff; font-size: 9px; font-weight: 500; line-height: 1; white-space: nowrap; }
.ui-iac__tag svg { width: 9px; height: 9px; }
.ui-iac__handle { position: absolute; width: 4px; height: 4px; box-sizing: border-box; border: 0.75px solid var(--ui-iac-blue); background: var(--ui-iac-handle); }
.ui-iac__handle--tl { top: -1.5px; left: -1.5px; }
.ui-iac__handle--tr { top: -1.5px; right: -1.5px; }
.ui-iac__handle--br { bottom: -1.5px; right: -1.5px; }
.ui-iac__handle--bl { bottom: -1.5px; left: -1.5px; }
.ui-iac__badge { position: absolute; z-index: 1; min-width: 13px; height: 13px; padding: 0 3px; box-sizing: border-box; border-radius: 3px; color: #fff; font-size: 8.5px; font-weight: 500; line-height: 13px; text-align: center; }
.ui-iac__badge--blue { background: var(--ui-iac-blue); }
.ui-iac__badge--red { background: var(--ui-iac-red); }
.ui-iac__badge--pad-top { top: -1.5px; left: calc(var(--rx) + var(--rw) - 50px); }
.ui-iac__badge--pad-side { top: calc(var(--fh) / 2 - 6.5px); left: -1.5px; }
/* 0 – the next row starts on the content edge (nothing after the last one) */
.ui-iac__badge--edge { top: calc(var(--ft) + var(--fh) + 12px - 6.5px); left: -6px; }
.ui-iac__select[data-last] .ui-iac__badge--edge { display: none; }
/* The content edge: a red dashed line down the row's card, capped at both ends */
.ui-iac__guide { position: absolute; top: var(--cy); height: var(--ch); left: var(--rx); width: 1px; background: repeating-linear-gradient(180deg, var(--ui-iac-red) 0 3px, transparent 3px 6px); }
.ui-iac__guide::before,
.ui-iac__guide::after { content: ""; position: absolute; left: -3px; width: 7px; height: 1px; background: var(--ui-iac-red); }
.ui-iac__guide::before { top: 0; }
.ui-iac__guide::after { bottom: 0; }
.ui-iac__cursor { position: absolute; z-index: 2; top: calc(var(--ft) + var(--fh) - 20px); left: calc(var(--rx) + var(--rw) - 46px); width: 18px; height: 18px; filter: drop-shadow(0 1px 1px rgba(0, 0, 0, 0.2)); }
.ui-iac__size { position: absolute; z-index: 1; top: calc(var(--ft) + var(--fh) - 3px); left: calc(var(--rx) + var(--rw) - 50px); height: 14px; padding: 0 5px; border-radius: 3px; background: var(--ui-iac-blue); color: rgba(255, 255, 255, 0.75); font-size: 9px; line-height: 14px; white-space: nowrap; }
.ui-iac__size b { color: #fff; font-weight: 500; }

/* Mirrored: tilted the other way, fading out to the left, the marks of the left edge on the right edge */
.ui-iac[data-mirror] .ui-iac__stage { transform: perspective(1100px) rotateX(30deg) rotateY(14deg) rotateZ(-7deg); transform-origin: 100% 0; }
.ui-iac[data-mirror] { -webkit-mask-image: linear-gradient(270deg, #000 74%, transparent 100%), linear-gradient(180deg, #000 40%, transparent 82%); mask-image: linear-gradient(270deg, #000 74%, transparent 100%), linear-gradient(180deg, #000 40%, transparent 82%); }
.ui-iac[data-mirror] .ui-iac__above { left: -24px; right: -56px; }
.ui-iac[data-mirror] .ui-iac__guide { left: calc(var(--rx) + var(--rw)); }
.ui-iac[data-mirror] .ui-iac__tag { left: auto; right: -0.5px; }
.ui-iac[data-mirror] .ui-iac__badge--pad-side,
.ui-iac[data-mirror] .ui-iac__badge--edge { left: auto; right: -1.5px; }
.ui-iac[data-mirror] .ui-iac__badge--pad-top { left: calc(var(--rx) + var(--rw) - 74px); }
.ui-iac[data-mirror] .ui-iac__cursor { left: calc(var(--rx) + var(--rw) - 70px); }
.ui-iac[data-mirror] .ui-iac__size { left: auto; right: calc(var(--w) - var(--rx) - var(--rw) + 6px); }


@media (prefers-reduced-motion: reduce) {
  .ui-iac *, .ui-iac *::before, .ui-iac *::after { transition: none !important; animation: none !important; }
}

/* Dark */
:where(.dark, [data-theme="dark"]) .ui-iac { --ui-iac-handle: #19191b; --ui-iac-hatch: rgba(96, 165, 250, 0.32); --ui-iac-dash: rgba(96, 165, 250, 0.85); --ui-iac-blue: #3b82f6; }
`;
