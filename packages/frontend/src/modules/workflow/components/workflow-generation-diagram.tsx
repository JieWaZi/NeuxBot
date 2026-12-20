import {
  generationPipelineChannels,
  generationPipelineNodes,
  workflowGenerationLayout,
} from "./workflow-generation-layout";

const layout = workflowGenerationLayout(1120);

/** 占位图只提示编排结构。静态图和播放器沿用同一组节点与连线。 */
export function WorkflowGenerationDiagram({
  progress = 0,
  appearances = [1, 1, 1],
  motionEnabled = false,
}: {
  progress?: number;
  appearances?: readonly number[];
  motionEnabled?: boolean;
}) {
  return (
    <svg
      viewBox={`0 0 ${layout.width} ${layout.height}`}
      className="size-full"
      aria-hidden="true"
    >
      {layout.phases.map((phase, index) => (
        <g
          key={phase.x}
          data-workflow-loading-phase
          transform={`translate(${phase.x} ${phase.y})`}
        >
          <rect
            width={layout.phaseWidth}
            height={phase.height}
            className="fill-surface-raised [rx:var(--radius-xl)]"
          />
          <rect
            x={16}
            y={20}
            width={44}
            height={16}
            rx={5}
            fill="var(--status-info-surface)"
            opacity={appearances[index]}
          />
          <rect
            x={16}
            y={50}
            width={178 - index * 16}
            height={10}
            rx={5}
            fill="var(--border-strong)"
            opacity={appearances[index]}
          />
          <rect
            x={16}
            y={74}
            width={layout.phaseWidth - 68}
            height={7}
            rx={3.5}
            fill="var(--skeleton-fill)"
            opacity={appearances[index]}
          />
        </g>
      ))}
      <rect
        x={416}
        y={244}
        width={288}
        height={188}
        className="fill-card [rx:var(--radius-lg)]"
      />
      <g stroke="var(--status-info-border)" strokeWidth={1.5} fill="none">
        {generationPipelineChannels.map(({ id, x1, x2, y1, y2 }) => {
          const mid = (x1 + x2) / 2;
          return (
            <path
              key={id}
              d={`M${x1} ${y1} C${mid} ${y1} ${mid} ${y2} ${x2} ${y2}`}
            />
          );
        })}
      </g>
      <path
        d="M 434 266 l 6 -4 6 4 -6 4 z M 434 272 l 6 4 6 -4"
        className="stroke-content-secondary"
        strokeWidth={1.5}
        fill="none"
        opacity={0.4}
      />
      <rect
        x={456}
        y={262}
        width={136}
        height={7}
        rx={3.5}
        fill="var(--border-strong)"
      />
      {generationPipelineNodes.map((node, index) => {
        // 仅调整图标占位与文字的明暗，不在连线上模拟实际执行进度。
        const pulse = motionEnabled
          ? Math.max(
              0,
              Math.cos(
                (progress - index / generationPipelineNodes.length) *
                  2 *
                  Math.PI,
              ),
            ) ** 8
          : 0;
        const size = node.inset ? 26 : 36;
        const textX = 16 + size + 14;
        return (
          <g key={node.id} transform={`translate(${node.x} ${node.y})`}>
            <rect
              width={node.width}
              height={node.height}
              className={
                node.inset
                  ? "fill-surface-raised [rx:var(--radius-lg)]"
                  : "fill-card [rx:var(--radius-lg)]"
              }
            />
            <g transform={`translate(0 ${node.height / 2})`}>
              <rect
                x={16}
                y={-size / 2}
                width={size}
                height={size}
                rx={8}
                fill="var(--skeleton-fill)"
              />
              {motionEnabled && (
                <rect
                  x={16}
                  y={-size / 2}
                  width={size}
                  height={size}
                  rx={8}
                  fill="var(--status-info-emphasis)"
                  opacity={pulse * 0.22}
                />
              )}
              <rect
                x={textX}
                y={-12}
                width={node.width * (index % 2 ? 0.46 : 0.56)}
                height={8}
                rx={4}
                fill="var(--border-strong)"
                opacity={0.7 + pulse * 0.3}
              />
              <rect
                x={textX}
                y={6}
                width={node.width * 0.32}
                height={6}
                rx={3}
                fill="var(--skeleton-fill)"
              />
            </g>
          </g>
        );
      })}
    </svg>
  );
}
