import { useQuery } from "@tanstack/react-query";
import { Repeat2 } from "lucide-react";
import { RouteWorkbench } from "@/modules/chat";
import { taskDetailOptions } from "../api/task-queries";
import { lazy, Suspense, useState, useRef, useLayoutEffect } from "react";
import { useTranslation } from "react-i18next";
import {
  useNavigate,
  useSearchParams,
  useOutlet,
  useParams,
} from "react-router-dom";
import {
  PageCreateAction,
  ResourcePageHeader,
  ResourcePageSurface,
} from "@/shared/ui/resource-page";
import { Skeleton } from "@/shared/ui/skeleton";
import { TaskFormDialog } from "../components/task-dialogs";
import { automaticTaskHref } from "../model/task-navigation";
import type { SavedTask } from "../model/types";

const AutomaticTaskCalendar = lazy(() =>
  import("../components/automatic-task-calendar").then((module) => ({
    default: module.AutomaticTaskCalendar,
  })),
);
export function AutomaticTaskPage() {
  const detail = useOutlet();
  const { taskId: selectedId } = useParams();
  const { t } = useTranslation("automaticTask");
  const [params, setParams] = useSearchParams();
  // 页签只订阅详情已有缓存，详情页持有请求及更新。
  const { data: title } = useQuery({
    ...taskDetailOptions(selectedId ?? ""),
    enabled: false,
    select: (task) => task.name,
  });
  const origin = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!selectedId && origin.current) {
      origin.current.focus({ preventScroll: true });
      origin.current = null;
    }
  }, [selectedId]);
  const wakerId = params.get("wakerId") || "";
  const channelId = params.get("channelId") || "";
  const navigate = useNavigate();
  const [creatingLocally, setCreating] = useState(false);
  const creating = creatingLocally || params.get("create") === "1";
  const closeForm = () => {
    setCreating(false);
    if (params.has("create"))
      setParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete("create");
          return next;
        },
        { replace: true },
      );
  };
  const saved = (receipt: SavedTask) => {
    setCreating(false);
    if (receipt.taskId) navigate(automaticTaskHref(params, receipt.taskId));
    else closeForm();
  };
  const openTask = (taskId: string, element: HTMLElement) => {
    origin.current = element;
    navigate(automaticTaskHref(params, taskId), {
      replace: Boolean(selectedId),
    });
  };
  return (
    <RouteWorkbench
      scopeKey="automatic-tasks"
      contentId={selectedId}
      title={title || t("title")}
      icon={Repeat2}
      dismissLabel={t("back")}
      onDismiss={() => navigate(automaticTaskHref(params), { replace: true })}
      detail={detail}
    >
      <ResourcePageSurface className="flex-1">
        <ResourcePageHeader
          title={t("title")}
          description={null}
          actions={
            <PageCreateAction
              label={t("create")}
              onClick={() => setCreating(true)}
            />
          }
        />
        <Suspense
          fallback={
            <div
              role="status"
              aria-busy="true"
              aria-label={t("common:loading")}
            >
              <Skeleton className="h-64 w-full" />
            </div>
          }
        >
          <AutomaticTaskCalendar selectedId={selectedId} onOpen={openTask} />
        </Suspense>
        <TaskFormDialog
          key={channelId || wakerId}
          open={creating}
          onOpenChange={(open) => {
            if (!open) closeForm();
          }}
          wakerId={wakerId}
          initialConfiguration={
            channelId ? { channelId, targetKind: "team" } : undefined
          }
          onSaved={saved}
        />
      </ResourcePageSurface>
    </RouteWorkbench>
  );
}
