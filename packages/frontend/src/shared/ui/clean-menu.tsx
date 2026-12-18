import {
  DropdownMenu,
  type DropdownMenuProps,
} from "#affectui/dropdown-menu-clean";
import { IconButton, type IconButtonProps } from "#affectui/icon-button-clean";
import { NativeOverlayPresence } from "./native-overlay";
import { Tooltip, TooltipTrigger, TooltipContent } from "./tooltip";

export { IconButton };

export function CleanMenu({
  icon,
  label,
  pressed,
  tooltip = label,
  items,
}: Pick<DropdownMenuProps, "items"> &
  Pick<IconButtonProps, "icon" | "label" | "pressed"> & { tooltip?: string }) {
  return (
    <DropdownMenu
      align="end"
      items={items}
      header={<NativeOverlayPresence />}
      trigger={({ triggerProps }) => (
        <Tooltip>
          <TooltipTrigger asChild>
            <IconButton
              {...triggerProps}
              icon={icon}
              label={label}
              title=""
              pressed={pressed}
            />
          </TooltipTrigger>
          <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
      )}
    />
  );
}
