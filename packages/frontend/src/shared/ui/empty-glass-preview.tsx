import { GlassFolder } from "#affectui/glass-folder";
import { FileText, Plug, Puzzle } from "lucide-react";
import { useId } from "react";

type GlassScene =
  | "files"
  | "knowledge"
  | "documents"
  | "projects"
  | "installed-resources"
  | "automatic-tasks";

// 与 Glass Folder 共用 3:2 画幅。主体占宽 40%，光影和悬停展开都留在画幅内。
export function EmptyGlassPreview({ kind }: { kind: GlassScene }) {
  return (
    <div className="empty-art empty-glass" data-art={kind} aria-hidden="true">
      {kind === "installed-resources" || kind === "automatic-tasks" ? (
        <GlassObject kind={kind} />
      ) : (
        <GlassFolder label="" />
      )}
    </div>
  );
}

function GlassObject({
  kind,
}: {
  kind: "installed-resources" | "automatic-tasks";
}) {
  const id = useId();
  return (
    <svg className="glass-object" viewBox="0 0 150 100" fill="none">
      <defs>
        <linearGradient id={`${id}-glass`} x2="0" y2="1">
          <stop stopColor="var(--glass-light)" />
          <stop offset="1" stopColor="var(--glass-mid)" />
        </linearGradient>
        <linearGradient id={`${id}-depth`} x2="0" y2="1">
          <stop offset=".74" stopColor="var(--glass-shade)" stopOpacity="0" />
          <stop offset="1" stopColor="var(--glass-shade)" />
        </linearGradient>
        <linearGradient id={`${id}-rim`} x2="0" y2="1">
          <stop stopColor="var(--glass-edge)" />
          <stop offset=".35" stopColor="var(--glass-edge)" stopOpacity=".3" />
          <stop offset="1" stopColor="var(--glass-edge)" stopOpacity=".55" />
        </linearGradient>
        <linearGradient id={`${id}-paper`} x2="0" y2="1">
          <stop stopColor="var(--glass-paper)" />
          <stop offset="1" stopColor="var(--glass-paper-end)" />
        </linearGradient>
        <filter
          id={`${id}-shadow`}
          x="-40%"
          y="-40%"
          width="180%"
          height="180%"
          colorInterpolationFilters="sRGB"
        >
          <feDropShadow
            dx="0"
            dy="2.4"
            stdDeviation="2.76"
            floodColor="var(--glass-shadow)"
            result="ambient"
          />
          <feDropShadow
            dx="0"
            dy=".78"
            in="ambient"
            stdDeviation="1.2"
            floodColor="var(--glass-contact)"
          />
        </filter>
        <filter id={`${id}-blur`} x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur stdDeviation="2" />
        </filter>
      </defs>
      <g transform="translate(75 51)">
        <g className="glass-body" filter={`url(#${id}-shadow)`}>
          {kind === "installed-resources" ? (
            <ResourceBox id={id} />
          ) : (
            <TaskClock id={id} />
          )}
        </g>
      </g>
    </svg>
  );
}

const resourceTiles = [
  { Icon: Puzzle, pose: "translate(-16.5 -12) rotate(-10)", side: "left" },
  { Icon: Plug, pose: "translate(16.5 -12) rotate(10)", side: "right" },
  { Icon: FileText, pose: "translate(0 -16)", side: "center" },
];

function ResourceBox({ id }: { id: string }) {
  const pocket = `#${id}-pocket`;
  return (
    <>
      <defs>
        <rect
          id={`${id}-pocket`}
          x="-30"
          y="-4"
          width="60"
          height="29"
          rx="4"
        />
        <clipPath id={`${id}-clip`}>
          <use href={pocket} />
        </clipPath>
      </defs>
      <rect
        x="-29"
        y="-17"
        width="58"
        height="41"
        rx="5"
        fill="var(--glass-base)"
      />
      <g id={`${id}-tiles`}>
        {resourceTiles.map(({ Icon, pose, side }) => (
          <g key={side} transform={pose}>
            <g className="glass-tile" data-side={side}>
              <rect
                x="-10"
                y="-10"
                width="20"
                height="42"
                rx="4"
                fill={`url(#${id}-paper)`}
                stroke="var(--glass-contact)"
                strokeWidth=".4"
              />
              <Icon x="-5.5" y="-6" size={11} strokeWidth={1.5} />
            </g>
          </g>
        ))}
      </g>
      {/* 前盖内折射同一组卡片，展开时透出的轮廓也跟随移动。 */}
      <g className="glass-pocket">
        <use href={pocket} fill="var(--glass-base)" />
        <g clipPath={`url(#${id}-clip)`}>
          <use href={`#${id}-tiles`} filter={`url(#${id}-blur)`} />
        </g>
        <use href={pocket} fill={`url(#${id}-glass)`} />
        <use
          href={pocket}
          fill={`url(#${id}-depth)`}
          stroke={`url(#${id}-rim)`}
          strokeWidth=".7"
        />
        <path
          d="M-6 4H6"
          stroke="var(--glass-edge)"
          strokeWidth="3"
          strokeLinecap="round"
        />
        <path
          d="M-6 3.5H6"
          stroke="var(--glass-ink)"
          strokeOpacity=".7"
          strokeWidth="2.4"
          strokeLinecap="round"
        />
      </g>
    </>
  );
}

function TaskClock({ id }: { id: string }) {
  return (
    <>
      <circle r="26" fill="var(--glass-base)" />
      <circle r="21.5" fill={`url(#${id}-paper)`} filter={`url(#${id}-blur)`} />
      <circle r="26" fill={`url(#${id}-glass)`} />
      <circle
        r="26"
        fill={`url(#${id}-depth)`}
        stroke={`url(#${id}-rim)`}
        strokeWidth=".7"
      />
      <circle r="22" stroke={`url(#${id}-rim)`} strokeWidth=".65" />
      <path
        d="M-20 -12 A23.5 23.5 0 0 1 11 -20.75"
        stroke="var(--glass-edge)"
        strokeWidth="1.2"
        strokeLinecap="round"
      />
      <g stroke="var(--glass-ink)" strokeLinecap="round">
        {Array.from({ length: 12 }, (_, tick) => (
          <path
            key={tick}
            transform={`rotate(${tick * 30})`}
            d={tick % 3 ? "M0 -18v1" : "M0 -18v2.5"}
            strokeWidth="1.5"
            opacity={tick % 3 ? 0.45 : 0.8}
          />
        ))}
        <g className="glass-hands">
          <path className="glass-hour" d="M0 0L-8 -5" strokeWidth="3.4" />
          <path className="glass-minute" d="M0 0L10 -9" strokeWidth="2.8" />
          <circle r="1.7" fill="var(--glass-paper)" strokeWidth="1.5" />
        </g>
      </g>
    </>
  );
}
