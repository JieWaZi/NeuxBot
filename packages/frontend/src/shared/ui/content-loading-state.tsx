import { cn } from "@/shared/lib/cn";
import { Skeleton } from "./skeleton";

/** 仅占用待加载的内容区，页面布局与操作区由调用方保持挂载。 */
export function ContentLoadingState({
  label,
  className,
  layout = "text",
}: {
  label: string;
  className?: string;
  layout?: "text" | "rows" | "preview";
}) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className={cn("min-h-24 min-w-0 px-4 py-3", className)}
    >
      {layout === "rows" ? (
        <div className="grid gap-2">
          {["w-2/3", "w-1/2", "w-3/5", "w-2/5"].map((width) => (
            <div
              key={width}
              className="min-h-row-compact flex items-center gap-2"
            >
              <Skeleton className="size-icon-md shrink-0" />
              <Skeleton className={cn("h-3", width)} />
            </div>
          ))}
        </div>
      ) : layout === "preview" ? (
        <Skeleton className="mx-auto aspect-[4/3] max-h-full w-full max-w-lg rounded-lg" />
      ) : (
        <div className="max-w-2xl space-y-3">
          <Skeleton className="h-4 w-1/3" />
          <Skeleton className="h-3 w-full" />
          <Skeleton className="h-3 w-5/6" />
          <Skeleton className="h-3 w-2/3" />
        </div>
      )}
    </div>
  );
}
