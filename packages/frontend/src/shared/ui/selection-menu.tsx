import type { ComponentProps, ReactElement, ReactNode } from "react";
import { selectionMenuWidth } from "./selection-row";
import { cn } from "@/shared/lib/cn";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuTrigger,
} from "./dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

type SelectionMenuProps = Pick<
  ComponentProps<typeof DropdownMenu>,
  "modal" | "onOpenChange"
> &
  Pick<
    ComponentProps<typeof DropdownMenuContent>,
    "align" | "aria-label" | "className" | "onCloseAutoFocus"
  > & {
    trigger: ReactElement;
    tooltip?: ReactNode;
    children: ReactNode;
  };

/** 按钮触发的选择保留 menuitemradio / menuitemcheckbox 语义与 Radix 键盘导航。 */
export function SelectionMenu({
  trigger,
  tooltip,
  children,
  modal,
  onOpenChange,
  className,
  ...content
}: SelectionMenuProps) {
  const button = <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>;
  return (
    <DropdownMenu modal={modal} onOpenChange={onOpenChange}>
      {tooltip ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>{tooltip}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
      <DropdownMenuContent
        variant="picker"
        className={cn(
          selectionMenuWidth,
          "[--selection-trigger-width:var(--radix-dropdown-menu-trigger-width)]",
          className,
        )}
        {...content}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export type SingleMenuProps = { variant?: "menu" } & SelectionMenuProps &
  Pick<
    ComponentProps<typeof DropdownMenuRadioGroup>,
    "value" | "onValueChange"
  > & {
    header?: ReactNode;
    footer?: ReactNode;
  };

export function SingleMenu({
  variant = "menu",
  value,
  onValueChange,
  children,
  header,
  footer,
  ...props
}: SingleMenuProps) {
  return (
    <SelectionMenu data-selection={variant} {...props}>
      {header}
      <DropdownMenuRadioGroup value={value} onValueChange={onValueChange}>
        {children}
      </DropdownMenuRadioGroup>
      {footer}
    </SelectionMenu>
  );
}
