import { EmptyState as CleanEmptyState } from "#affectui/empty-state-clean";
import type { LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "@/shared/lib/cn";
import { EmptyIllustration, type IllustrationKind } from "./empty-illustration";

type EmptyStateProps = Omit<ComponentProps<"div">, "title"> & {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  icon?: LucideIcon;
  scene?: IllustrationKind;
  /** 页头已提供入口，插画下的重复说明只供读屏。 */
  previewOnly?: boolean;
  density?: "compact" | "default";
};

export function EmptyState({
  actions,
  className,
  density = "default",
  description,
  icon: Icon,
  previewOnly = false,
  scene,
  title,
  ...props
}: EmptyStateProps) {
  if (scene) {
    const hideCaption = previewOnly && scene !== "search" && !actions;
    return (
      <div
        data-illustrated={density}
        role={scene === "search" ? "status" : undefined}
        className={cn("empty-collection", className)}
        {...props}
      >
        <div className="empty-panel">
          <EmptyIllustration kind={scene} compact={density === "compact"} />
          <div className={hideCaption ? "sr-only" : "empty-copy"}>
            <p className="empty-title">{title}</p>
            {description && (
              <div className="empty-description">{description}</div>
            )}
            {actions && <div className="empty-actions">{actions}</div>}
          </div>
        </div>
      </div>
    );
  }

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
