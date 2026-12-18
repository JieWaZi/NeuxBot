// affectUI Segmented Control Clean · 宿主保留容器测量、动画与卡片选项。
import type { ReactNode } from "react";

export function segmentTarget<T extends { disabled?: boolean }>(
  options: readonly T[],
  current: T,
  key: string,
) {
  const enabled = options.filter((option) => !option.disabled);
  if (!enabled.length) return;
  const at = enabled.indexOf(current);
  if (key === "ArrowLeft" || key === "ArrowUp")
    return enabled[(at - 1 + enabled.length) % enabled.length];
  if (key === "ArrowRight" || key === "ArrowDown")
    return enabled[(at + 1) % enabled.length];
  if (key === "Home") return enabled[0];
  if (key === "End") return enabled[enabled.length - 1];
}

export function SegmentContent({
  icon,
  label,
}: {
  icon?: ReactNode;
  label?: string;
}) {
  return (
    <>
      <style href="ui-segmented-control-clean" precedence="default">
        {css}
      </style>
      {icon && (
        <span className="ui-segc__icon" aria-hidden="true">
          {icon}
        </span>
      )}
      {label != null && (
        <span className="ui-segc__label" dir="auto">
          {label}
        </span>
      )}
    </>
  );
}

const css = `
.ui-segc__icon { display: grid; place-items: center; flex: none; }
.ui-segc__label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
`;
