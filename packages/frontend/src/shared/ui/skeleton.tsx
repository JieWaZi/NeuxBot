import { Skeleton as ShimmerSkeleton } from "#affectui/shimmer-loader";
import { cn } from "@/shared/lib/cn";

export function Skeleton({ className }: { className?: string }) {
  return (
    <span
      data-slot="skeleton"
      className={cn("relative block rounded-md", className)}
      aria-hidden="true"
    >
      <ShimmerSkeleton
        width="100%"
        height="100%"
        radius="inherit"
        className="pointer-events-none absolute inset-0"
      />
    </span>
  );
}
