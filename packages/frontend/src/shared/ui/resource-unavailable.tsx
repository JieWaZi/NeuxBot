import { useId, type ReactNode } from "react";
import illustration from "@/shared/assets/illustrations/resource-unavailable.webp";

type ResourceUnavailableProps = {
  title: string;
  description?: string;
  avatar?: ReactNode;
  action: ReactNode;
};

export function ResourceUnavailable({
  title,
  description,
  avatar,
  action,
}: ResourceUnavailableProps) {
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="flex min-h-0 flex-1 flex-col overflow-y-auto px-4 py-8"
    >
      <div className="mx-auto my-auto flex w-full max-w-sm flex-col items-center gap-4 text-center">
        <img
          className="h-auto w-64 max-w-full"
          src={illustration}
          alt=""
          width={640}
          height={480}
          decoding="async"
        />
        <div role="status" className="grid w-full justify-items-center gap-2">
          <div className="flex items-center justify-center gap-2">
            {avatar}
            <h1 id={titleId} className="type-page-title font-semibold">
              {title}
            </h1>
          </div>
          {description && (
            <p className="type-body text-content-secondary text-pretty">
              {description}
            </p>
          )}
        </div>
        {action}
      </div>
    </section>
  );
}
