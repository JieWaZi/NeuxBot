import { useEffect, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./button";

/** 由所属滚动容器触发下一批；错误时暂停自动重试并提供键盘入口。 */
export function ResourceInfiniteScroll({
  hasMore,
  pending = false,
  error,
  onLoadMore,
  pendingContent,
  showLoadMoreButton = true,
}: {
  hasMore: boolean;
  pending?: boolean;
  error?: unknown;
  onLoadMore: () => void;
  pendingContent?: ReactNode;
  showLoadMoreButton?: boolean;
}) {
  const { t } = useTranslation("common");
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = target.current;
    if (
      !node ||
      !hasMore ||
      pending ||
      error ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) onLoadMore();
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasMore, pending, error, onLoadMore]);
  if (!hasMore) return null;
  const loadingContent = pending ? pendingContent : undefined;
  return (
    <div
      ref={target}
      data-slot="resource-infinite-scroll"
      className={loadingContent ? "py-0.5" : "flex justify-center py-3"}
      aria-busy={pending}
      role={pending ? "status" : undefined}
      aria-label={pending ? t("resourceSelection.loadingMore") : undefined}
    >
      {loadingContent ??
        ((showLoadMoreButton || Boolean(error)) && (
          <Button
            variant="ghost"
            size="sm"
            disabled={pending}
            onClick={onLoadMore}
          >
            {t(
              pending
                ? "resourceSelection.loadingMore"
                : error
                  ? "retry"
                  : "resourceSelection.loadMore",
            )}
          </Button>
        ))}
      {error ? (
        <p role="alert" className="type-body text-destructive">
          {t("resourceSelection.loadMoreFailed")}
        </p>
      ) : null}
    </div>
  );
}
