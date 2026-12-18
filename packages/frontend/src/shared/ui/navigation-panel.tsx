import type { ComponentProps, ReactNode } from "react";
import { Slot, Slottable } from "@radix-ui/react-slot";

import { cn } from "@/shared/lib/cn";
import { HoverListFill } from "./hover-list-fill";

export function NavigationPanel({
  appearance = "default",
  title,
  className,
  children,
  ...props
}: Omit<ComponentProps<"nav">, "title"> & {
  appearance?: "default" | "catalog" | "settings";
  title?: ReactNode;
}) {
  return (
    <nav
      className={cn(
        "flex h-full min-h-0 flex-col overflow-hidden",
        appearance === "settings"
          ? "text-content-primary gap-4"
          : appearance === "catalog"
            ? "text-resource-content gap-1 px-3 pt-4 pb-3"
            : "text-content-primary",
        className,
      )}
      {...props}
    >
      {title && <h2 className="type-label mb-3 px-2 font-semibold">{title}</h2>}
      <div className="hover-list scrollbar-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {children}
        <HoverListFill />
      </div>
    </nav>
  );
}

export function NavigationSection({
  appearance = "default",
  className,
  children,
  title,
  titleClassName,
  ...props
}: Omit<ComponentProps<"section">, "title"> & {
  title?: ReactNode;
  titleClassName?: string;
  appearance?: "default" | "catalog" | "settings";
}) {
  return (
    <section
      className={cn(
        appearance !== "default" ? "min-w-0" : "px-2 py-2",
        className,
      )}
      {...props}
    >
      {title ? (
        <div
          className={cn(
            appearance === "settings"
              ? "text-content-secondary type-ui mb-2 px-3"
              : appearance === "catalog"
                ? "text-resource-muted type-resource-caption mt-4 mb-1 px-2"
                : "text-content-caption type-caption px-2 py-1",
            titleClassName,
          )}
        >
          {title}
        </div>
      ) : null}
      <div className={appearance !== "default" ? "grid gap-1" : "grid gap-0.5"}>
        {children}
      </div>
    </section>
  );
}

type NavigationItemProps = ComponentProps<"button"> & {
  asChild?: boolean;
  active?: boolean;
  density?: "default" | "navigation" | "catalog" | "settings";
  icon?: ReactNode;
  label: ReactNode;
  description?: ReactNode;
  trailing?: ReactNode;
};

export function NavigationItem({
  active = false,
  asChild = false,
  children,
  className,
  density = "default",
  description,
  icon,
  label,
  trailing,
  ...props
}: NavigationItemProps) {
  const Component = asChild ? Slot : "button";
  return (
    <Component
      type={asChild ? undefined : "button"}
      data-hover-row=""
      aria-current={active ? "page" : undefined}
      className={cn(
        "duration-quick ease-ui focus-visible:ring-ring grid w-full grid-cols-[20px_minmax(0,1fr)_auto] items-center gap-2 rounded-md text-left transition-[background-color,color] outline-none focus-visible:ring-2",
        density === "settings"
          ? "[&_svg]:size-icon-md min-h-control-hit-target px-3"
          : density === "catalog"
            ? "[&>span:first-child>svg]:size-icon-md min-h-row-catalog px-2 focus-visible:ring-inset"
            : density === "navigation"
              ? "[&_svg]:size-icon-md min-h-row-navigation px-3"
              : "[&_svg]:size-icon-md min-h-row-default px-2",
        density === "catalog" || density === "settings"
          ? active
            ? "bg-selection-surface text-resource-content"
            : "text-resource-secondary hover:bg-resource-hover hover:text-resource-content"
          : active
            ? "bg-selection-surface text-content-primary"
            : "text-content-secondary hover:bg-action-quiet-hover hover:text-content-primary",
        className,
      )}
      {...props}
    >
      {asChild ? <Slottable>{children}</Slottable> : null}
      <span className="grid place-items-center">{icon}</span>
      <span className="min-w-0">
        <span
          className={cn(
            "block truncate",
            density === "settings" || density === "catalog"
              ? "type-resource-body"
              : "type-body font-medium",
            (density === "catalog" || density === "settings") &&
              active &&
              "font-medium",
          )}
        >
          {label}
        </span>
        {description ? (
          <span className="text-content-caption type-caption block truncate">
            {description}
          </span>
        ) : null}
      </span>
      {trailing ? <span className="shrink-0">{trailing}</span> : null}
    </Component>
  );
}
