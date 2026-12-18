import {
  selectionList,
  selectionSurface,
  selectionRow,
  SelectionCheck,
} from "./selection-row";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { ChevronRight, Pin } from "lucide-react";
import type { ComponentProps } from "react";

import { cn } from "@/shared/lib/cn";
import { HoverListFill } from "@/shared/ui/hover-list-fill";
import { NativeOverlayPresence } from "@/shared/ui/native-overlay";

export const DropdownMenu = DropdownMenuPrimitive.Root;
export const DropdownMenuTrigger = DropdownMenuPrimitive.Trigger;
export const DropdownMenuRadioGroup = DropdownMenuPrimitive.RadioGroup;
export const DropdownMenuSub = DropdownMenuPrimitive.Sub;

const menuList = cn(selectionList, "overflow-y-auto p-1");
export const menuContentClass = cn(
  menuList,
  "ui-dmc__panel z-50 max-w-[calc(100vw-32px)] min-w-[160px]",
);

export function DropdownMenuContent({
  variant = "default",
  children,
  className,
  collisionPadding = 16,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  variant?: "default" | "picker";
}) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.Content
        data-motion="popup"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          variant === "picker"
            ? cn(selectionSurface, menuList)
            : menuContentClass,
          "max-h-[min(320px,var(--radix-dropdown-menu-content-available-height))] origin-(--radix-dropdown-menu-content-transform-origin)",
          className,
        )}
        {...props}
      >
        <NativeOverlayPresence />
        <HoverListFill />
        {children}
      </DropdownMenuPrimitive.Content>
    </DropdownMenuPrimitive.Portal>
  );
}

export function DropdownMenuSubContent({
  children,
  className,
  collisionPadding = 16,
  sideOffset = 6,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  return (
    <DropdownMenuPrimitive.Portal>
      <DropdownMenuPrimitive.SubContent
        data-motion="popup"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          menuContentClass,
          "max-h-[min(320px,var(--radix-dropdown-menu-content-available-height))] origin-(--radix-dropdown-menu-content-transform-origin)",
          className,
        )}
        {...props}
      >
        <NativeOverlayPresence />
        <HoverListFill />
        {children}
      </DropdownMenuPrimitive.SubContent>
    </DropdownMenuPrimitive.Portal>
  );
}

const menuItemContentClass =
  "type-ui flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 outline-none select-none [&>svg]:size-icon-sm data-[disabled]:pointer-events-none data-[disabled]:opacity-45 data-[state=checked]:bg-selection-surface data-[state=checked]:text-content-primary data-[highlighted]:bg-muted data-[highlighted]:text-foreground";

export const menuItemClass = `min-h-row-compact ${menuItemContentClass}`;

export function DropdownMenuLabel({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Label>) {
  return (
    <DropdownMenuPrimitive.Label
      className={cn(
        "border-border text-muted-foreground type-caption min-h-row-compact -mx-1 mb-1 flex items-center border-b px-3",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuSeparator({
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      className={cn("bg-border -mx-1 my-1 h-px", className)}
      {...props}
    />
  );
}

export function DropdownMenuItem({
  className,
  variant = "default",
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  variant?: "default" | "destructive";
}) {
  return (
    <DropdownMenuPrimitive.Item
      data-hover-row={variant === "destructive" ? undefined : ""}
      className={cn(
        menuItemClass,
        variant === "destructive" &&
          "text-destructive data-[highlighted]:bg-destructive/8 data-[highlighted]:text-destructive",
        className,
      )}
      {...props}
    />
  );
}

export function DropdownMenuCheckboxItem({
  children,
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-hover-row=""
      className={cn(selectionRow, "[&>svg]:size-icon-sm", className)}
      {...props}
    >
      {children}
      <SelectionCheck />
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

/** 导航与置顶操作共用整行反馈；固定操作保持独立键盘语义且不关闭菜单。 */
export function DropdownMenuPinnableItem({
  children,
  className,
  pinned,
  pinLabel,
  onPinnedChange,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.Item> & {
  pinned: boolean;
  pinLabel: string;
  onPinnedChange?: (pinned: boolean) => void;
}) {
  return (
    <div
      role="none"
      data-hover-row=""
      className="group/menu-row hover:bg-muted has-[[data-highlighted]]:bg-muted flex items-center rounded-sm"
    >
      <DropdownMenuPrimitive.Item
        className={cn(
          menuItemContentClass,
          "min-h-control-sm min-w-0 flex-1 font-normal data-[highlighted]:bg-transparent",
          className,
        )}
        {...props}
      >
        {children}
      </DropdownMenuPrimitive.Item>
      <DropdownMenuPrimitive.CheckboxItem
        checked={pinned}
        disabled={!onPinnedChange}
        aria-label={pinLabel}
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={(checked) => onPinnedChange?.(checked === true)}
        className={cn(
          "text-content-tertiary hover:text-content-primary data-[highlighted]:text-content-primary focus-visible:ring-ring size-control-sm grid shrink-0 cursor-pointer place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-inset data-[disabled]:pointer-events-none data-[disabled]:opacity-45",
          !pinned &&
            "opacity-0 group-focus-within/menu-row:opacity-100 group-hover/menu-row:opacity-100 [@media(hover:none)]:opacity-100",
        )}
      >
        <Pin
          className="size-icon-sm rotate-45"
          strokeWidth={1.5}
          fill={pinned ? "currentColor" : "none"}
          aria-hidden="true"
        />
      </DropdownMenuPrimitive.CheckboxItem>
    </div>
  );
}

export function DropdownMenuRadioItem({
  children,
  className,
  ...props
}: ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-hover-row=""
      className={cn(selectionRow, className)}
      {...props}
    >
      {children}
      <SelectionCheck />
    </DropdownMenuPrimitive.RadioItem>
  );
}

type DropdownMenuSubTriggerProps = ComponentProps<
  typeof DropdownMenuPrimitive.SubTrigger
> & {
  // value 是在子菜单标题右侧展示的当前选中值。
  value?: string;
};

export function DropdownMenuSubTrigger({
  children,
  className,
  value,
  ...props
}: DropdownMenuSubTriggerProps) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-hover-row=""
      className={cn(menuItemClass, "data-[state=open]:bg-muted", className)}
      {...props}
    >
      <span className="[&>svg]:size-icon-sm flex min-w-0 flex-1 items-center gap-2 truncate [&>svg]:shrink-0">
        {children}
      </span>
      {value ? (
        <span className="text-muted-foreground type-caption max-w-[120px] min-w-0 shrink-0 truncate">
          {value}
        </span>
      ) : null}
      <ChevronRight
        className="text-muted-foreground size-icon-sm shrink-0"
        strokeWidth={1.5}
      />
    </DropdownMenuPrimitive.SubTrigger>
  );
}
