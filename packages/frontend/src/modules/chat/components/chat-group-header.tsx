import { ChevronDown, ChevronRight, type LucideIcon } from "lucide-react";

import { cn } from "@/shared/lib/cn";

type ChatGroupHeaderProps = {
  collapsed: boolean;
  controls?: string;
  icon?: LucideIcon;
  label: string;
  title?: string;
  onToggle: () => void;
  variant?: "default" | "task";
};

export function ChatGroupHeader({
  collapsed,
  controls,
  icon: Icon,
  label,
  title,
  onToggle,
  variant = "default",
}: ChatGroupHeaderProps) {
  return (
    <div
      className={cn(
        "group/group flex w-full items-center rounded-sm",
        variant === "task"
          ? "hover:bg-action-quiet-hover h-control-md"
          : "hover:bg-muted h-row-compact",
      )}
    >
      <button
        type="button"
        title={title}
        aria-expanded={!collapsed}
        aria-controls={controls}
        onClick={onToggle}
        className={cn(
          "group/toggle text-content-secondary hover:text-foreground focus-visible:ring-ring type-ui flex h-full min-w-0 flex-1 items-center rounded-sm px-2 text-left font-medium outline-none focus-visible:ring-2",
          Icon && "gap-2",
        )}
      >
        {Icon ? (
          <Icon
            aria-hidden="true"
            className="size-icon-md shrink-0"
            strokeWidth={1.5}
          />
        ) : null}
        <span className="flex min-w-0 items-center gap-1">
          <span className="truncate">{label}</span>
          {collapsed ? (
            <ChevronRight
              className="size-icon-sm shrink-0 opacity-0 transition-opacity group-hover/group:opacity-100 group-focus-visible/toggle:opacity-100"
              strokeWidth={1.5}
            />
          ) : (
            <ChevronDown
              className="size-icon-sm shrink-0 opacity-0 transition-opacity group-hover/group:opacity-100 group-focus-visible/toggle:opacity-100"
              strokeWidth={1.5}
            />
          )}
        </span>
      </button>
    </div>
  );
}
