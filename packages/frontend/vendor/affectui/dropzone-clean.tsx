// affectUI Dropzone Clean · 仅提取拖放区。文件选择、校验和暂存由宿主控制。
import { useId, type ComponentProps } from "react";

/** A small document with a folded corner and a type label – on the left, or on the right with `end` (the area's stack) */
function FileBadge({ label, end }: { label: string; end?: boolean }) {
  const color =
    label === "MD"
      ? "#0070d6"
      : label === "PDF"
        ? "#f04438"
        : label === "PNG"
          ? "#a651f0"
          : "#8f8f8f";
  const width = Math.max(18, label.length * 5.2 + 8);
  const x = end ? 30 - width : 0;
  return (
    <svg viewBox="0 0 30 36" className="ui-dzc__badge" aria-hidden="true">
      <path
        d="M5 1h14l10 10v20a4 4 0 0 1-4 4H5a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4z"
        className="ui-dzc__badge-sheet"
      />
      <path d="M19 1v6a4 4 0 0 0 4 4h6" className="ui-dzc__badge-fold" />
      <rect
        x={x}
        y="19"
        width={width}
        height="11"
        rx="3"
        fill={color}
        fillOpacity="0.12"
      />
      <text x={x + 4} y="27.2" className="ui-dzc__badge-text" fill={color}>
        {label}
      </text>
    </svg>
  );
}

function Stack({ badges }: { badges: readonly [string, string] }) {
  return (
    <span className="ui-dzc__stack" aria-hidden="true">
      <span className="ui-dzc__sheet ui-dzc__sheet-l">
        <FileBadge label={badges[0]} />
      </span>
      <span className="ui-dzc__sheet ui-dzc__sheet-r">
        <FileBadge label={badges[1]} end />
      </span>
      <span className="ui-dzc__sheet ui-dzc__sheet-m">
        <svg viewBox="0 0 24 24" className="ui-dzc__glyph" aria-hidden="true">
          <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 15v3.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V15" />
        </svg>
      </span>
    </span>
  );
}

/** 受控单文件模式，已选择的文件名和实际传输状态由调用方传入。 */
export function DropzoneArea({
  badges = ["PDF", "PNG"],
  label,
  hint,
  fileName,
  dragging,
  releaseLabel,
  "aria-describedby": describedBy,
  ...button
}: Omit<ComponentProps<"button">, "children" | "className" | "type"> & {
  badges?: readonly [string, string];
  label: string;
  hint?: string;
  fileName?: string;
  dragging: boolean;
  releaseLabel?: string;
}) {
  const id = useId();
  const releasing = dragging && Boolean(releaseLabel);
  const title = releasing ? releaseLabel : fileName || label;
  const description = [
    (fileName || releasing) && `${id}-name`,
    hint && !releasing && `${id}-hint`,
    describedBy,
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <div className="ui-dzc">
      <style href="ui-dropzone-clean" precedence="default">
        {css}
      </style>
      <button
        {...button}
        type="button"
        className="ui-dzc__area"
        data-dragging={dragging || undefined}
        aria-label={label}
        aria-describedby={description || undefined}
      >
        <Stack badges={badges} />
        <span
          id={`${id}-name`}
          className="ui-dzc__title"
          key={dragging ? "drop" : "idle"}
          title={releasing ? undefined : fileName || undefined}
        >
          {dragging || fileName || button.disabled ? (
            title
          ) : (
            <span className="ui-dzc__browse">{title}</span>
          )}
        </span>
        {hint && (
          <span
            className="ui-dzc__hint"
            id={`${id}-hint`}
            aria-hidden={releasing}
          >
            {hint}
          </span>
        )}
      </button>
    </div>
  );
}

const css = `
@layer components {
.ui-dzc {
  --ui-dzc-card: #ffffff;
  --ui-dzc-ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --ui-dzc-muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --ui-dzc-icon: var(--aui-muted, rgba(0, 0, 0, 0.447));
  --ui-dzc-dash: rgba(0, 0, 0, 0.12);
  --ui-dzc-dash-hover: rgba(0, 0, 0, 0.2);
  --ui-dzc-sheet-line: rgba(0, 0, 0, 0.14);
  --ui-dzc-wash-big: rgba(0, 0, 0, 0.015);
  --ui-dzc-accent: rgba(0, 96, 226, 0.765);
  --ui-dzc-accent-soft: rgba(0, 96, 226, 0.035);
  /* Strokes are shadows: a 0.5px hairline plus a soft lift */
  --ui-dzc-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --ui-dzc-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  --ui-dzc-ease: var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1));
  position: relative;
  box-sizing: border-box;
  container-type: inline-size;
  display: grid;
  width: 100%;
  min-width: 0;
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  color: var(--ui-dzc-ink);
  -webkit-font-smoothing: antialiased;
}
.ui-dzc *, .ui-dzc *::before, .ui-dzc *::after { box-sizing: border-box; }
:where(.ui-dzc) svg { display: block; flex: none; }
.ui-dzc button:focus-visible { outline: 2px solid var(--ui-dzc-focus); outline-offset: 2px; }
/* 16px icons with thin ~1.1px lines, or solid shapes */
.ui-dzc__glyph { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.65; stroke-linecap: round; stroke-linejoin: round; }
.ui-dzc__area {
  position: relative;
  display: grid;
  justify-items: center;
  width: 100%;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  padding: 24px 16px 20px;
  border: 1px dashed var(--ui-dzc-dash);
  border-radius: var(--aui-radius-lg, 10px);
  background: var(--aui-surface, var(--ui-dzc-card));
  text-align: center;
  transition: background-color 160ms ease, border-color 160ms ease;
}
.ui-dzc__area:where(:enabled):hover { border-color: var(--ui-dzc-dash-hover); background-color: var(--ui-dzc-wash-big); }
.ui-dzc__area[aria-invalid="true"] { border-color: var(--aui-red, #f04438); }
.ui-dzc__area[data-dragging] { border-color: var(--ui-dzc-accent); background-color: var(--ui-dzc-accent-soft); }
.ui-dzc__area:focus-visible { outline-offset: 2px; }
.ui-dzc__area:disabled { cursor: not-allowed; opacity: 0.55; }
/* Three little documents that fan out while files are dragged over */
.ui-dzc__stack { position: relative; width: 64px; height: 44px; margin-bottom: 12px; }
.ui-dzc__sheet {
  position: absolute;
  left: 50%;
  bottom: 0;
  width: 30px;
  height: 36px;
  margin-left: -15px;
  border-radius: 6px;
  background: var(--ui-dzc-card);
  box-shadow: var(--ui-dzc-shadow);
  transition: transform 420ms var(--ui-dzc-ease);
}
.ui-dzc__sheet-l, .ui-dzc__sheet-r { background: none; box-shadow: none; filter: drop-shadow(0 1px 1.5px rgba(0, 0, 0, 0.05)); }
.ui-dzc__sheet .ui-dzc__badge { width: 100%; height: 100%; }
.ui-dzc__sheet-l { transform: translate(-12px, 2px) rotate(-10deg); }
.ui-dzc__sheet-r { transform: translate(12px, 2px) rotate(10deg); }
.ui-dzc__sheet-m { display: grid; place-items: center; transform: translateY(-2px); }
.ui-dzc__sheet-m .ui-dzc__glyph { color: var(--ui-dzc-icon); transition: color 160ms ease; }
.ui-dzc__area:where(:enabled):hover .ui-dzc__sheet-m { transform: translateY(-4px); }
.ui-dzc__area:where(:enabled):hover .ui-dzc__sheet-m .ui-dzc__glyph { color: var(--ui-dzc-ink); }
.ui-dzc__area[data-dragging] .ui-dzc__sheet-l { transform: translate(-28px, 0) rotate(-16deg); }
.ui-dzc__area[data-dragging] .ui-dzc__sheet-r { transform: translate(28px, 0) rotate(16deg); }
.ui-dzc__area[data-dragging] .ui-dzc__sheet-m { transform: translateY(-8px) scale(1.05); }
.ui-dzc__area[data-dragging] .ui-dzc__sheet-m .ui-dzc__glyph { color: var(--ui-dzc-accent); animation: ui-dzc-bob 900ms ease-in-out infinite; }

.ui-dzc__badge-sheet { fill: var(--ui-dzc-card); stroke: var(--ui-dzc-sheet-line); stroke-width: 0.9; }
.ui-dzc__badge-fold { fill: none; stroke: var(--ui-dzc-sheet-line); stroke-width: 0.9; stroke-linejoin: round; }
.ui-dzc__badge-text { font-family: inherit; font-size: 6.5px; font-weight: 500; letter-spacing: 0.04em; }

.ui-dzc__title { font-size: 13px; line-height: 20px; font-weight: 500; color: var(--ui-dzc-ink); animation: ui-dzc-in 260ms var(--ui-dzc-ease) both; }
.ui-dzc__browse { color: var(--ui-dzc-accent); }
.ui-dzc__hint { font-size: 12px; line-height: 16px; color: var(--ui-dzc-muted); overflow-wrap: anywhere; }
.ui-dzc__hint[aria-hidden="true"] { visibility: hidden; }
.ui-dzc__title { max-width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
@keyframes ui-dzc-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
@keyframes ui-dzc-bob { 50% { transform: translateY(-3px); } }
@media (prefers-reduced-motion: reduce) {
  .ui-dzc *, .ui-dzc *::before, .ui-dzc *::after { animation: none !important; transition: none !important; }
}

:where(.dark, [data-theme="dark"]) .ui-dzc {
  --ui-dzc-card: #1c1c1e;
  --ui-dzc-ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --ui-dzc-muted: var(--aui-muted, rgba(255, 255, 255, 0.46));
  --ui-dzc-icon: var(--aui-muted, rgba(255, 255, 255, 0.5));
  --ui-dzc-dash: rgba(255, 255, 255, 0.16);
  --ui-dzc-dash-hover: rgba(255, 255, 255, 0.26);
  --ui-dzc-sheet-line: rgba(255, 255, 255, 0.2);
  --ui-dzc-wash-big: rgba(255, 255, 255, 0.02);
  --ui-dzc-accent: var(--aui-blue, #4fb0fe);
  --ui-dzc-accent-soft: rgba(77, 141, 255, 0.07);
  --ui-dzc-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.4);
  --ui-dzc-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
}
}
`;
