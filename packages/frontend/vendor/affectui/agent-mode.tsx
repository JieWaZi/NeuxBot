// affectUI Agent Mode — the workflow version uses the host palette and a three-part result.
import { ArrowRight, Mic, Paperclip, Plus } from "lucide-react";
import { useEffect, useState } from "react";

type AgentModeProps = {
  placeholder: string;
  agentPlaceholder: string;
  label: string;
  steps: readonly [string, string, string];
  playing: boolean;
};

/** The pointer: the rounded one from affectUI's landing art – dark ink with a white edge */
const Cursor = () => (
  <svg viewBox="-2.186 -0.256 18.514 22.277" aria-hidden="true">
    <path
      transform="rotate(21.37)"
      d="M13.92 4.07c1.69.66 3.03 1.18 3.94 1.68.46.25.87.53 1.16.86.31.35.51.79.48 1.29-.03.51-.27.92-.62 1.23-.33.3-.77.53-1.25.74-.96.4-2.36.78-4.12 1.26-.56.15-.98.27-1.26.37-.26.1-.38.18-.47.27-.09.09-.17.21-.27.47-.1.28-.22.7-.37 1.26-.48 1.76-.86 3.16-1.26 4.12-.2.49-.44.93-.74 1.25-.32.35-.72.6-1.23.62-.51.03-.94-.17-1.29-.48-.33-.29-.61-.7-.86-1.16-.5-.91-1.02-2.25-1.68-3.94L1.66 7.76C.96 5.99.41 4.59.16 3.51-.09 2.44-.12 1.39.63.63 1.39-.12 2.44-.09 3.51.16c1.08.25 2.48.8 4.25 1.5l6.16 2.41Z"
    />
  </svg>
);

/* ---------- Agent mark: affectUI's default agent icon, as in Collaboration Stream ---------- */

/** Twinkle order – a diagonal wave */
const WAVE = [0, 120, 240, 120, 240, 360, 240, 360, 480];
/** An agent's own 3×3 pattern, mirrored left to right, from its id – never fewer than five squares */
const pattern = (id: string) => {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  for (let k = 0; k < 64; k++) {
    const bits = (h >> (k % 26)) & 63;
    const cells = [0, 1, 2].flatMap((r) => {
      const a = (bits >> (r * 2)) & 1;
      const b = (bits >> (r * 2 + 1)) & 1;
      return [a, b, a];
    });
    if (cells.filter(Boolean).length >= 5) return cells;
    h = (h * 1103515245 + 12345) >>> 0;
  }
  return [1, 0, 1, 0, 1, 0, 1, 0, 1];
};

function AgentMark({ id }: { id: string }) {
  return (
    <span className="ui-agmd__mark">
      {pattern(id).map((on, i) => (
        <i
          key={i}
          data-on={on ? "" : undefined}
          style={{ animationDelay: `${WAVE[i]}ms` }}
        />
      ))}
    </span>
  );
}

export function AgentMode({
  placeholder,
  agentPlaceholder,
  label,
  steps,
  playing,
}: AgentModeProps) {
  // Demonstrate the gesture once on entry, then let the pointer take over.
  const [demo, setDemo] = useState(false);
  useEffect(() => {
    if (!playing) return;
    const enter = window.setTimeout(() => setDemo(true), 360);
    const leave = window.setTimeout(() => setDemo(false), 5200);
    return () => {
      window.clearTimeout(enter);
      window.clearTimeout(leave);
    };
  }, [playing]);

  return (
    <div
      className="ui-agmd"
      data-still={!playing || undefined}
      data-demo={demo || undefined}
      aria-hidden="true"
    >
      <style href="ui-agent-mode" precedence="default">
        {css}
      </style>
      <span className="ui-agmd__bg" />
      <div className="ui-agmd__composer">
        <div className="ui-agmd__text">
          <span className="ui-agmd__caret" />
          <span className="ui-agmd__ph">
            <span className="ui-agmd__ph-off">{placeholder}</span>
            <span className="ui-agmd__ph-on">{agentPlaceholder}</span>
          </span>
        </div>
        <div className="ui-agmd__bar">
          <Plus />
          <Paperclip />
          <span className="ui-agmd__pill">
            <AgentMark id="workflow" />
            {label}
            <span className="ui-agmd__cursor">
              <Cursor />
            </span>
          </span>
          <Mic />
        </div>
        <div className="ui-agmd__steps">
          {steps.map((step, index) => (
            <span key={step}>
              {index > 0 && <ArrowRight />}
              {step}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

const css = /* css */ `
.ui-agmd {
  --ui-agmd-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --ui-agmd-ink: var(--aui-ink);
  --ui-agmd-placeholder: var(--aui-muted);
  --ui-agmd-mark: var(--aui-placeholder);
  --ui-agmd-mark-on: var(--aui-on-primary);
  --ui-agmd-on: var(--aui-on-primary);
  --ui-agmd-on-bg: var(--aui-primary);
  position: relative;
  isolation: isolate;
  width: 512px;
  height: 288px;
  overflow: hidden;
  text-align: left;
  color: var(--ui-agmd-ink);
  font-family: var(--aui-font);
  mask-image: linear-gradient(to right, transparent, black 9%, black 82%, transparent),
    linear-gradient(to bottom, transparent, black 17%, black 77%, transparent);
  mask-composite: intersect;
}
.ui-agmd *, .ui-agmd *::before, .ui-agmd *::after { box-sizing: border-box; }
.ui-agmd svg { display: block; flex: none; }

/* Diffuse light stays inside the illustration and fades into the host surface. */
.ui-agmd__bg { position: absolute; inset: 0; z-index: -1; pointer-events: none; }
.ui-agmd__bg::before, .ui-agmd__bg::after {
  content: "";
  position: absolute;
  inset: -20%;
  animation: ui-agmd-drift-a 9s ease-in-out infinite alternate;
  background:
    radial-gradient(47% 51% at 37% 55%, rgba(202, 187, 224, 0.48), transparent),
    radial-gradient(44% 48% at 72% 48%, rgba(248, 203, 168, 0.42), transparent);
}
.ui-agmd__bg::after {
  animation-name: ui-agmd-drift-c;
  animation-duration: 13s;
  background: radial-gradient(43% 48% at 55% 59%, rgba(158, 168, 192, 0.44), transparent);
}
:where(.dark,[data-theme="dark"]) .ui-agmd__bg { opacity: 0.48; }

/* Let the field extend past the crop, keeping all text within its clear area. */
.ui-agmd__composer {
  position: absolute;
  top: 52px;
  left: 58px;
  width: 510px;
  padding: 24px 0 21px 26px;
  border-radius: 26px;
  background: var(--aui-surface);
  box-shadow: 0 0 0 0.75px var(--aui-border), 0 3px 9px -3px #211d3314, 0 22px 46px -20px #31263e40;
}
.ui-agmd__text { display: flex; align-items: center; gap: 3px; height: 28px; }
.ui-agmd__caret { flex: none; width: 2px; height: 24px; border-radius: 1px; background: var(--ui-agmd-ink); animation: ui-agmd-blink 1.06s steps(1) infinite; }
.ui-agmd__ph { display: grid; font-size: 19px; font-weight: 400; line-height: 28px; letter-spacing: -0.25px; white-space: nowrap; color: var(--ui-agmd-placeholder); }
.ui-agmd__ph > span { grid-area: 1 / 1; transition: opacity 320ms ease, transform 420ms var(--ui-agmd-ease), filter 320ms ease; }
.ui-agmd__ph-on { opacity: 0; transform: translateY(8px); filter: blur(3px); }

.ui-agmd__ph-on { color: var(--ui-agmd-ink); }
.ui-agmd__bar { display: flex; align-items: center; gap: 16px; margin-top: 24px; color: var(--aui-placeholder); }
.ui-agmd__bar > svg { width: 21px; height: 21px; stroke-width: 1.65; }
.ui-agmd__pill { position: relative; display: inline-flex; align-items: center; gap: 7px; height: 36px; padding: 0 16px 0 12px; border-radius: 999px; font-size: 15px; font-weight: 500; color: var(--aui-muted); box-shadow: inset 0 0 0 1px var(--aui-border-strong);
  transition: background-color 220ms ease, color 220ms ease, box-shadow 220ms ease; }
.ui-agmd__mark { display: grid; grid-template-columns: repeat(3, 3px); grid-auto-rows: 3px; gap: 1.5px; place-content: center; width: 16px; height: 16px; transform: scale(1.08); margin: 0 1px; }
.ui-agmd__mark i { border-radius: 0.75px; background: var(--ui-agmd-mark); opacity: 0; transition: background-color 220ms ease; }
.ui-agmd__mark i[data-on] { opacity: 1; }

/* The cursor: rests away below right and travels to the pill in a straight line */
.ui-agmd__cursor { position: absolute; top: 56%; left: calc(100% - 26px); z-index: 2; pointer-events: none; transform: translate(98px, 69px); transition: transform 700ms var(--ui-agmd-ease); }
.ui-agmd__cursor svg { width: 24px; height: 29px; overflow: visible; filter: drop-shadow(0 3px 5px rgba(0, 0, 0, 0.2)); transform-origin: 3px 1px; }
.ui-agmd__cursor path { fill: #141b34; stroke: #ffffff; stroke-width: 1.7; stroke-linejoin: round; paint-order: stroke; }

.ui-agmd__steps {
  position: absolute;
  z-index: -1;
  top: calc(100% - 24px);
  left: 7px;
  right: 7px;
  padding: 41px 0 16px 21px;
  display: flex;
  gap: 13px;
  color: var(--aui-muted);
  background: color-mix(in srgb, var(--aui-surface) 78%, transparent);
  box-shadow: 0 0 0 0.75px var(--aui-border), 0 12px 32px -15px #24203330;
  border-radius: 0 0 21px 21px;
  opacity: 0;
  transform: translateY(-10px);
  transition: opacity 250ms ease, transform 420ms var(--ui-agmd-ease);
}
.ui-agmd__steps span {
  display: flex;
  align-items: center;
  gap: 13px;
  font-size: 14px;
  line-height: 20px;
  white-space: nowrap;
  opacity: 0;
  transform: translateX(-6px);
  transition: opacity 300ms ease, transform 420ms var(--ui-agmd-ease);
}
.ui-agmd__steps svg { width: 15px; height: 15px; opacity: 0.64; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__steps { opacity: 1; transform: none; transition-delay: 980ms; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__steps span { opacity: 1; transform: none; transition-delay: 1080ms; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__steps span:nth-child(2) { transition-delay: 1280ms; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__steps span:nth-child(3) { transition-delay: 1480ms; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__caret { opacity: 0; animation: none; }

/* On: while pointed at (or active) – the cursor glides in, presses, and agent mode comes on as it lands */
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__cursor { transform: none; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__cursor svg { animation: ui-agmd-press 300ms ease 640ms both; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__pill { color: var(--ui-agmd-on); background: var(--ui-agmd-on-bg); box-shadow: inset 0 0 0 1.5px transparent;
  transition-delay: 700ms; animation: ui-agmd-pill 340ms ease 640ms both; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__mark i { background: var(--ui-agmd-mark-on); transition-delay: 700ms; animation: ui-agmd-pixel 1.2s ease-in-out 2; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__mark i:not([data-on]) { opacity: 0.16; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__ph-off { opacity: 0; transform: translateY(-8px); filter: blur(3px); transition-delay: 720ms; }
.ui-agmd:is(:hover, [data-demo], [data-still]) .ui-agmd__ph-on { opacity: 1; transform: none; filter: none; transition-delay: 760ms; }
.ui-agmd[data-still] *, .ui-agmd[data-still] *::before, .ui-agmd[data-still] *::after { transition: none !important; animation: none !important; }

@keyframes ui-agmd-press { 50% { transform: scale(0.86); } }
@keyframes ui-agmd-pill { 45% { transform: scale(0.95); } }
@keyframes ui-agmd-pixel { 0%, 100% { opacity: 1; } 50% { opacity: 0.2; } }
@keyframes ui-agmd-blink { 50% { opacity: 0; } }
@keyframes ui-agmd-drift-a { to { transform: translate(4%, -3%) scale(1.05); } }
@keyframes ui-agmd-drift-c { to { transform: translate(-3%, 4%) scale(1.06); } }
@media (prefers-reduced-motion: reduce) {
  .ui-agmd *, .ui-agmd *::before, .ui-agmd *::after { transition: none !important; animation: none !important; }
}

`;
