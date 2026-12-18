import { SelectionPanel, type SelectionPanelProps } from "./picker";
import { SelectionField, type SearchSingleProps } from "./selection-field";
import { SingleMenu, type SingleMenuProps } from "./selection-menu";
import {
  selectionSurface,
  selectionList,
  selectionMenuWidth,
  selectionRow,
  SelectionCheck,
} from "./selection-row";
export {
  DropdownMenuRadioItem as SelectMenuItem,
  DropdownMenuRadioGroup as SelectMenuGroup,
} from "./dropdown-menu";
import * as SelectPrimitive from "@radix-ui/react-select";
import { ChevronDown, ChevronUp } from "lucide-react";
import type { ComponentProps } from "react";

import { HoverListFill } from "@/shared/ui/hover-list-fill";
import { cn } from "@/shared/lib/cn";
import { buttonVariants } from "@/shared/ui/button";
import {
  FieldControlTrigger,
  FieldControlChevron,
  type FieldControlTriggerProps,
} from "@/shared/ui/field-control-trigger";
import { NativeOverlayPresence } from "@/shared/ui/native-overlay";

type SelectProps<T extends string> =
  | ({ variant?: "default" } & ComponentProps<typeof SelectPrimitive.Root>)
  | ({ variant: "filter" } & FilterProps<T>)
  | ({ variant: "search" } & SearchSingleProps)
  | ({ variant: "menu" } & SingleMenuProps)
  | ({ variant: "panel" } & SelectionPanelProps);

export function Select<T extends string = string>(props: SelectProps<T>) {
  switch (props.variant) {
    case "filter":
      return <FilterSelect {...props} />;
    case "search":
      return <SelectionField {...props} />;
    case "panel":
      return <SelectionPanel {...props} />;
    case "menu":
      return <SingleMenu {...props} />;
    default:
      return <SelectPrimitive.Root {...props} />;
  }
}

export const SelectValue = SelectPrimitive.Value;

type SelectTriggerProps = ComponentProps<typeof SelectPrimitive.Trigger> &
  Pick<FieldControlTriggerProps, "size" | "width"> & {
    appearance?: FieldControlTriggerProps["appearance"] | "composer";
  };

export function SelectTrigger({
  children,
  appearance,
  className,
  size,
  width,
  ...props
}: SelectTriggerProps) {
  if (appearance === "composer") {
    return (
      <SelectPrimitive.Trigger
        className={cn(
          buttonVariants({ size: "sm", variant: "ghost", shape: "capsule" }),
          className,
        )}
        {...props}
      >
        {children}
        <FieldControlChevron />
      </SelectPrimitive.Trigger>
    );
  }
  return (
    <SelectPrimitive.Trigger asChild {...props}>
      <FieldControlTrigger
        appearance={appearance}
        size={size}
        width={width}
        className={className}
      >
        {children}
      </FieldControlTrigger>
    </SelectPrimitive.Trigger>
  );
}

export function SelectContent({
  children,
  className,
  collisionPadding = 16,
  position = "popper",
  sideOffset = 6,
  ...props
}: ComponentProps<typeof SelectPrimitive.Content>) {
  return (
    <SelectPrimitive.Portal>
      <SelectPrimitive.Content
        data-motion="popup"
        position={position}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          selectionSurface,
          "max-h-[min(320px,var(--radix-select-content-available-height,320px))] min-w-[min(var(--radix-select-trigger-width),calc(100vw-32px))] origin-(--radix-select-content-transform-origin) overflow-hidden",
          className,
        )}
        {...props}
      >
        <NativeOverlayPresence />
        <SelectPrimitive.ScrollUpButton className="text-muted-foreground bg-surface-popover h-row-compact flex cursor-default items-center justify-center">
          <ChevronUp className="size-icon-sm" strokeWidth={1.5} />
        </SelectPrimitive.ScrollUpButton>
        <SelectPrimitive.Viewport className={cn(selectionList, "p-1")}>
          <HoverListFill />
          {children}
        </SelectPrimitive.Viewport>
        <SelectPrimitive.ScrollDownButton className="text-muted-foreground bg-surface-popover h-row-compact flex cursor-default items-center justify-center">
          <ChevronDown className="size-icon-sm" strokeWidth={1.5} />
        </SelectPrimitive.ScrollDownButton>
      </SelectPrimitive.Content>
    </SelectPrimitive.Portal>
  );
}

export function SelectItem({
  children,
  className,
  ...props
}: ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      data-hover-row=""
      className={cn(
        selectionRow,
        "[&>span:first-child]:min-w-0 [&>span:first-child]:truncate",
        className,
      )}
      {...props}
    >
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
      <SelectionCheck />
    </SelectPrimitive.Item>
  );
}

export type FilterProps<T extends string> = {
  ariaLabel: string;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<{ label: string; value: T }>;
  value: T;
  size?: "sm" | "catalog";
};

function FilterSelect<T extends string>({
  ariaLabel,
  onValueChange,
  options,
  value,
  size = "sm",
}: FilterProps<T>) {
  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={(next) => {
        const selected = options.find((option) => option.value === next);
        if (selected) onValueChange(selected.value);
      }}
    >
      <SelectTrigger size={size} width="filter" aria-label={ariaLabel}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent
        className={cn(
          selectionMenuWidth,
          "[--selection-trigger-width:var(--radix-select-trigger-width)]",
        )}
      >
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </SelectPrimitive.Root>
  );
}
