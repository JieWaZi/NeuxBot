import type { ReactNode } from "react";
import { cn } from "@/shared/lib/cn";

/** 委派和工作流共用居中的过程行及交互入口留白。 */
export function ChatTimelineMarker({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "text-content-secondary type-ui my-3 min-w-0 px-6",
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center justify-center gap-1">
        {children}
      </div>
    </div>
  );
}
