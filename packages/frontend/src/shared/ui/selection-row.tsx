import { SelectCheck } from "#affectui/overlay-clean";
import { Check } from "lucide-react";
import { useContext } from "react";
import { SettingsLayout } from "./settings-layout";

// Radix 负责定位和键盘交互。三种选择浮层共用 affectUI Clean 表面和滚动列表。
export const selectionSurface = "ui-selc__list z-50 max-w-[calc(100vw-32px)]";
export const selectionList = "ui-cbxc__list hover-list overscroll-contain";
export const selectionMenuWidth =
  "min-w-[min(max(10rem,var(--selection-trigger-width)),calc(100vw-32px))]";

// 选择行始终预留勾号宽度，避免选中时长名称和附加信息跳动。
export const selectionRow =
  "ui-cbxc__option type-body text-content-primary min-h-control-md w-full min-w-0 rounded-sm px-2 py-1.5 text-left hover:bg-action-quiet-hover data-[highlighted]:bg-muted focus-visible:ring-ring focus-visible:ring-2 focus-visible:ring-inset outline-none disabled:pointer-events-none disabled:opacity-45 data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[state=checked]:bg-selection-surface aria-selected:bg-selection-surface aria-pressed:bg-selection-surface";

export function SelectionCheck() {
  const settings = useContext(SettingsLayout);
  return (
    <span
      aria-hidden
      className="ui-mdpc__check size-icon-sm ml-auto grid shrink-0 place-items-center"
    >
      {settings ? (
        <Check
          size={14}
          strokeWidth={1.5}
          className="ui-selc__lucide"
          aria-hidden="true"
        />
      ) : (
        <SelectCheck />
      )}
    </span>
  );
}
