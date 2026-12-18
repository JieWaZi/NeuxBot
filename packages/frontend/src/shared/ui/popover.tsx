import * as PopoverPrimitive from "@radix-ui/react-popover";
import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";

import { selectionSurface } from "./selection-row";
import { cn } from "@/shared/lib/cn";
import { NativeOverlayPresence } from "@/shared/ui/native-overlay";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";

export function Popover({
  open,
  defaultOpen = false,
  onOpenChange,
  ...props
}: ComponentProps<typeof PopoverPrimitive.Root>) {
  const active = useRouteSceneActive();
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  if (!active && localOpen) setLocalOpen(false);
  const expanded = active && (open ?? localOpen);
  const wasOpen = useRef(false);

  // 保活页面切走时未必发生外部点击，沿用正常关闭回调清理选择器的临时状态。
  useLayoutEffect(() => {
    if (!active && wasOpen.current) onOpenChange?.(false);
    wasOpen.current = expanded;
  }, [active, expanded, onOpenChange]);

  return (
    <PopoverPrimitive.Root
      {...props}
      open={expanded}
      onOpenChange={(next) => {
        if (open === undefined) setLocalOpen(next);
        onOpenChange?.(next);
      }}
    />
  );
}

export const PopoverTrigger = PopoverPrimitive.Trigger;
export const PopoverAnchor = PopoverPrimitive.Anchor;
export const PopoverClose = PopoverPrimitive.Close;

type PopoverContentProps = ComponentProps<typeof PopoverPrimitive.Content> & {
  variant?: "default" | "navigation" | "selection" | "picker";
  width?: "default" | "compact" | "wide" | "trigger";
};

export function PopoverContent({
  align = "center",
  children,
  className,
  collisionPadding = 16,
  sideOffset = 6,
  variant = "default",
  width = "default",
  ...props
}: PopoverContentProps) {
  // Portal 位于页面容器外，切页时跳过退出动画，避免锚点隐藏后浮层移到窗口角落。
  if (!useRouteSceneActive()) return null;
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-motion="popup"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          variant === "picker"
            ? selectionSurface
            : "ui-popc z-50 max-w-[calc(100vw-32px)]",
          "max-h-[var(--radix-popover-content-available-height)] origin-(--radix-popover-content-transform-origin) overscroll-contain outline-none",
          variant === "navigation"
            ? "flex min-h-0 w-auto overflow-hidden rounded-2xl p-1"
            : cn(
                "overflow-y-auto",
                variant === "selection" ? "rounded-xl p-3" : "p-3",
                width === "trigger"
                  ? "w-(--radix-popover-trigger-width)"
                  : width === "wide"
                    ? "w-100"
                    : width === "compact"
                      ? "w-64"
                      : "w-80",
              ),
          className,
        )}
        {...props}
      >
        <NativeOverlayPresence />
        {children}
      </PopoverPrimitive.Content>
    </PopoverPrimitive.Portal>
  );
}
