// affectUI Tab Overload — three views of the same source, with the original hover lighting.
import { AlignLeft, BookOpen, CalendarDays, FileText } from "lucide-react";
import { useId } from "react";

type TabOverloadProps = {
  labels: readonly [string, string, string];
  source: string;
  excerpt: string;
  topic: string;
  playing: boolean;
};

// Each title and excerpt fits in the 95 units left visible by the next window.
const windows = [
  { n: 1, x: 30, y: 54, Icon: FileText },
  { n: 2, x: 125, y: 42, Icon: AlignLeft },
  { n: 3, x: 220, y: 30, Icon: BookOpen },
] as const;

export function TabOverload({
  labels,
  source,
  excerpt,
  topic,
  playing,
}: TabOverloadProps) {
  const id = "ui-to" + useId().replace(/[^a-zA-Z0-9_-]/g, "");

  return (
    <div
      className="ui-to"
      data-still={!playing || undefined}
      aria-hidden="true"
    >
      <style href="ui-tab-overload" precedence="default">
        {css}
      </style>
      <svg className="ui-to-art" viewBox="0 0 360 208" aria-hidden="true">
        <defs>
          <linearGradient id={`${id}-blob-h`} x1="0%" y1="0%" x2="100%" y2="0%">
            <stop offset="0%" stopColor="#FFB89E" stopOpacity="0.3" />
            <stop offset="50%" stopColor="#C8A8E5" stopOpacity="0.3" />
            <stop offset="100%" stopColor="#A8B5FF" stopOpacity="0.3" />
          </linearGradient>
          <linearGradient id={`${id}-blob-v`} x1="0%" y1="100%" x2="0%" y2="0%">
            <stop offset="0%" stopColor="#FF6B5C" stopOpacity="0.3" />
            <stop offset="100%" stopColor="#FFB89E" stopOpacity="0.3" />
          </linearGradient>
          <filter
            id={`${id}-blur`}
            x="-200%"
            y="-200%"
            width="500%"
            height="500%"
          >
            <feGaussianBlur stdDeviation="12" />
          </filter>
          <linearGradient
            id={`${id}-stroke`}
            x1="100%"
            y1="0%"
            x2="0%"
            y2="100%"
          >
            <stop offset="0%" stopColor="#B5C0FF" />
            <stop offset="40%" stopColor="#D5BBEF" />
            <stop offset="75%" stopColor="#FFC5AB" />
            <stop offset="100%" stopColor="#FFB5BC" />
          </linearGradient>
        </defs>

        {/* Each window: glow → frame → content; the next window covers any overflow */}
        {windows.map(({ n, x, y, Icon }, index) => (
          <g key={n}>
            <g className={`ui-to-blobs ui-to-blobs-${n}`}>
              <ellipse
                cx={x + 70}
                cy={y + 8}
                rx="90"
                ry="14"
                fill={`url(#${id}-blob-h)`}
                filter={`url(#${id}-blur)`}
              />
              <ellipse
                cx={x + 8}
                cy={y + 96}
                rx="14"
                ry="90"
                fill={`url(#${id}-blob-v)`}
                filter={`url(#${id}-blur)`}
              />
            </g>
            <g
              className={`ui-to-tab ui-to-tab-${n}`}
              transform={`translate(${x} ${y})`}
            >
              {/* Outer gray frame, reaching well past the edges */}
              <rect
                className="ui-to-frame"
                width="380"
                height="300"
                rx="6"
                fill="#F4F5F7"
                stroke="#E4E7EC"
                strokeWidth="0.7"
              />
              <circle
                className="ui-to-dot"
                cx="14"
                cy="14"
                r="3"
                fill="#CCCCCC"
              />
              <circle
                className="ui-to-dot"
                cx="24"
                cy="14"
                r="3"
                fill="#CCCCCC"
              />
              <circle
                className="ui-to-dot"
                cx="34"
                cy="14"
                r="3"
                fill="#CCCCCC"
              />
              <rect
                className="ui-to-page"
                x="4"
                y="24"
                width="372"
                height="272"
                rx="5"
                fill="#FFFFFF"
                stroke="#E4E7EC"
                strokeWidth="0.7"
              />
            </g>
            <g
              className={`ui-to-content ui-to-content-${n}`}
              transform={`translate(${x} ${y})`}
            >
              <Icon x="13" y="36" size={11} strokeWidth={1.65} />
              <text x="28" y="45" className="ui-to-label">
                {labels[index]}
              </text>
              {n === 1 && (
                <>
                  <text x="13" y="65">
                    {source}
                  </text>
                  <rect
                    className="ui-to-bar"
                    x="13"
                    y="73"
                    width="66"
                    height="3"
                    rx="1.5"
                  />
                  <rect
                    className="ui-to-bar"
                    x="13"
                    y="80"
                    width="58"
                    height="3"
                    rx="1.5"
                  />
                  <rect
                    className="ui-to-highlight"
                    x="11"
                    y="89"
                    width="56"
                    height="14"
                    rx="3"
                  />
                  <text x="14" y="99" className="ui-to-detail">
                    {excerpt}
                  </text>
                  <rect
                    className="ui-to-bar"
                    x="13"
                    y="110"
                    width="69"
                    height="3"
                    rx="1.5"
                  />
                </>
              )}
              {n === 2 && (
                <>
                  <rect
                    className="ui-to-rule"
                    x="13"
                    y="58"
                    width="1.8"
                    height="27"
                    rx="0.9"
                  />
                  <text x="20" y="68">
                    {excerpt}
                  </text>
                  <rect
                    className="ui-to-bar"
                    x="20"
                    y="76"
                    width="53"
                    height="3"
                    rx="1.5"
                  />
                  {[96, 106, 116].map((y, line) => (
                    <g key={y}>
                      <circle
                        cx="15"
                        cy={y}
                        r="1.6"
                        fill="currentColor"
                        opacity="0.42"
                      />
                      <rect
                        className="ui-to-bar"
                        x="21"
                        y={y - 1.5}
                        width={line === 1 ? 44 : 60}
                        height="3"
                        rx="1.5"
                      />
                    </g>
                  ))}
                </>
              )}
              {n === 3 && (
                <>
                  <text x="13" y="68" className="ui-to-title">
                    {topic}
                  </text>
                  <rect
                    className="ui-to-bar"
                    x="13"
                    y="77"
                    width="142"
                    height="1"
                  />
                  <CalendarDays x="13" y="87" size={10} strokeWidth={1.6} />
                  <text className="ui-to-detail" x="28" y="96">
                    {excerpt}
                  </text>
                  <rect
                    className="ui-to-bar"
                    x="13"
                    y="110"
                    width="105"
                    height="3.5"
                    rx="1.75"
                  />
                  <rect
                    className="ui-to-bar"
                    x="13"
                    y="119"
                    width="78"
                    height="3.5"
                    rx="1.75"
                  />
                  <rect
                    className="ui-to-bar"
                    x="13"
                    y="128"
                    width="92"
                    height="3.5"
                    rx="1.75"
                  />
                </>
              )}
            </g>
          </g>
        ))}

        {/* Active-window decoration (colored dots + outline), shown on one window at a time */}
        {windows.map(({ n, x, y }) => (
          <g key={n} className={`ui-to-front ui-to-front-${n}`}>
            <circle cx={x + 14} cy={y + 14} r="3" fill="#FF6B5C" />
            <circle cx={x + 24} cy={y + 14} r="3" fill="#FFB89E" />
            <circle cx={x + 34} cy={y + 14} r="3" fill="#A8B5FF" />
            <path
              d={`M ${x} 208 L ${x} ${y + 6} A 6 6 0 0 1 ${x + 6} ${y} L ${n === 3 ? 360 : x + 95} ${y}`}
              fill="none"
              stroke={`url(#${id}-stroke)`}
              strokeWidth="0.8"
            />
          </g>
        ))}
      </svg>
    </div>
  );
}

/* ---------- Styles ---------- */

const css = /* css */ `
.ui-to {
  position: relative;
  width: 100%;
  aspect-ratio: 360 / 208;
  color: var(--aui-ink);
  font: 500 9.5px/1 var(--aui-font);
  overflow: hidden;
  /* Fade out towards the right and bottom edge */
  -webkit-mask-image:
    linear-gradient(to right, #000 79%, transparent 100%),
    linear-gradient(to bottom, #000 60%, transparent 100%);
  -webkit-mask-composite: source-in;
  mask-image:
    linear-gradient(to right, #000 79%, transparent 100%),
    linear-gradient(to bottom, #000 60%, transparent 100%);
  mask-composite: intersect;
}
.ui-to-art {
  position: absolute;
  inset: 0;
  display: block;
  width: 100%;
  height: 100%;
}

.ui-to-content text { fill: currentColor; }
.ui-to-label { font-size: 9px; font-weight: 500; }
.ui-to-title { font-size: 11.5px; font-weight: 600; }
.ui-to-detail { font-size: 8.5px; }
.ui-to-highlight { fill: #fac88b; opacity: 0.45; }
.ui-to-rule { fill: #c9a4d5; }
.ui-to[data-still] .ui-to-bar { animation: none; }
.ui-to[data-still] :is(.ui-to-blobs, .ui-to-content, .ui-to-front) { transition: none; }
.ui-to-bar { animation: ui-to-shimmer 2.4s ease-in-out 2; }
@keyframes ui-to-shimmer {
  0%, 100% { fill: #EFF1F4; }
  50% { fill: #DDE1E5; }
}

/* The highlight follows the hovered window; the front window is active by default */
.ui-to-blobs,
.ui-to-front {
  opacity: 0;
  pointer-events: none;
  transition: opacity 0.3s ease;
}
.ui-to-content {
  opacity: 0.5;
  pointer-events: none;
  transition: opacity 0.3s ease;
}
.ui-to-blobs-3,
.ui-to-front-3,
.ui-to-content-3 { opacity: 1; }

.ui-to-art:has(.ui-to-tab-1:hover) .ui-to-blobs-1,
.ui-to-art:has(.ui-to-tab-1:hover) .ui-to-front-1,
.ui-to-art:has(.ui-to-tab-1:hover) .ui-to-content-1,
.ui-to-art:has(.ui-to-tab-2:hover) .ui-to-blobs-2,
.ui-to-art:has(.ui-to-tab-2:hover) .ui-to-front-2,
.ui-to-art:has(.ui-to-tab-2:hover) .ui-to-content-2 { opacity: 1; }

.ui-to-art:has(.ui-to-tab-1:hover, .ui-to-tab-2:hover) .ui-to-blobs-3,
.ui-to-art:has(.ui-to-tab-1:hover, .ui-to-tab-2:hover) .ui-to-front-3 { opacity: 0; }
.ui-to-art:has(.ui-to-tab-1:hover, .ui-to-tab-2:hover) .ui-to-content-3 { opacity: 0.5; }

@media (prefers-reduced-motion: reduce) {
  .ui-to-bar { animation: none; }
  .ui-to-blobs, .ui-to-front, .ui-to-content { transition: none; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-to-frame { fill: #1b1b1d; stroke: rgba(255, 255, 255, 0.1); }
:where(.dark, [data-theme="dark"]) .ui-to-dot { fill: #3a3a3f; }
:where(.dark, [data-theme="dark"]) .ui-to-page { fill: #232326; stroke: rgba(255, 255, 255, 0.08); }
:where(.dark, [data-theme="dark"]) .ui-to-bar { fill: #2e2e32; }
@media (prefers-reduced-motion: no-preference) {
  :where(.dark, [data-theme="dark"]) .ui-to-bar { animation-name: ui-to-shimmer-dark; }
}
@keyframes ui-to-shimmer-dark {
  0%, 100% { fill: #2e2e32; }
  50% { fill: #3a3a3f; }
}
`;
