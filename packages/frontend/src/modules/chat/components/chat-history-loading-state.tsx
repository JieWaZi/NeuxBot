import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { Skeleton } from "@/shared/ui/skeleton";
import { assistantMessageRowClassName } from "./chat-layout";

const historySkeletonDelayMs = 150;

export function ChatEarlierMessagesButton({
  loading,
  disabled,
  onLoad,
}: {
  loading: boolean;
  disabled?: boolean;
  onLoad: () => void;
}) {
  const { t } = useTranslation("chat");
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      aria-busy={loading || undefined}
      disabled={disabled || loading}
      onClick={onLoad}
    >
      {t(loading ? "loadingEarlierMessages" : "loadEarlierMessages")}
    </Button>
  );
}

function AssistantMessageSkeleton({
  long = false,
  unframed,
}: {
  long?: boolean;
  unframed: boolean;
}) {
  return (
    <div className={unframed ? "px-6" : assistantMessageRowClassName}>
      {!unframed && <Skeleton className="size-avatar-sm rounded-full" />}
      <div className="min-w-0 space-y-2">
        {!unframed && <Skeleton className="h-3 w-16" />}
        <div
          className={cn(
            "space-y-2",
            !unframed &&
              "bg-message-card-background/55 rounded-xl rounded-tl-xs px-4 py-3",
            long ? "w-11/12 max-w-xl" : "w-3/5 max-w-sm",
          )}
        >
          <Skeleton className="h-3 w-full" />
          {long && <Skeleton className="h-3 w-3/4" />}
          <Skeleton className="h-3 w-1/2" />
        </div>
      </div>
    </div>
  );
}

/** 短暂读取保留加载语义，持续等待时再显示占位。 */
export function ChatHistoryLoadingState({
  unframed = false,
}: {
  unframed?: boolean;
}) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  const [showSkeleton, setShowSkeleton] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(
      () => setShowSkeleton(true),
      historySkeletonDelayMs,
    );
    return () => window.clearTimeout(timer);
  }, []);

  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={t("loadingMessages")}
      data-skeleton-immediate=""
    >
      {showSkeleton && ordinary && (
        <div className="grid gap-6 px-6" aria-hidden>
          <div className="flex justify-end">
            <Skeleton className="h-control-md w-2/5 rounded-xl" />
          </div>
          <div className="grid gap-2">
            <Skeleton className="h-3 w-[85%]" />
            <Skeleton className="h-3 w-3/5" />
            <Skeleton className="h-3 w-2/5" />
          </div>
        </div>
      )}
      {showSkeleton && !ordinary && (
        <div
          aria-hidden="true"
          data-motion="presence"
          data-state="delayed-open"
          className="grid gap-6"
        >
          <Skeleton className="h-control-md mr-6 ml-auto w-2/5 max-w-xs rounded-xl" />
          <AssistantMessageSkeleton unframed={unframed} />
          <Skeleton className="h-control-md mr-6 ml-auto w-1/4 max-w-56 rounded-xl" />
          <AssistantMessageSkeleton unframed={unframed} long />
        </div>
      )}
    </div>
  );
}
