import { EmptyState as CleanEmptyState } from "#affectui/empty-state-clean";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/shared/lib/cn";

type EmptyStateProps = Omit<ComponentProps<"div">, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: LucideIcon;
  density?: "compact" | "default";
};

export function EmptyState({
  actions,
  className,
  density = "default",
  description,
  icon: Icon,
  title,
  ...props
}: EmptyStateProps) {
  return (
    <CleanEmptyState
      bare
      title={title}
      text={description}
      action={actions}
      icon={Icon ? <Icon strokeWidth={1.5} aria-hidden="true" /> : null}
      className={cn(
        "justify-center",
        density === "compact" ? "min-h-44" : "min-h-64",
        className,
      )}
      {...props}
    />
  );
}
