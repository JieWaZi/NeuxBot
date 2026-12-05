import { lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { Skeleton } from "@/shared/ui/skeleton";
import type { SavedTask, TaskConfiguration, TaskView } from "../model/types";

const TaskForm = lazy(() =>
  import("./task-form-dialog").then((module) => ({ default: module.TaskForm })),
);

function TaskDialogLoading({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation("automaticTask");
  return (
    <>
      <div role="status" aria-busy="true" className="grid gap-4 px-6 pb-6">
        <Skeleton className="h-control-md w-full" />
        <Skeleton className="h-control-md w-full" />
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
      </DialogFooter>
    </>
  );
}

/** 弹窗外壳立即挂载，表单与查询依赖只在打开时载入。 */
export function TaskFormDialog({
  open,
  onOpenChange,
  onSaved,
  wakerId = "",
  task,
  initialConfiguration,
  fixedWaker = false,
  restoreFocus,
}: {
  open: boolean;
  onOpenChange: (value: boolean) => void;
  onSaved: (value: SavedTask) => void;
  wakerId?: string;
  task?: TaskView;
  initialConfiguration?: Partial<TaskConfiguration>;
  fixedWaker?: boolean;
  restoreFocus?: () => void;
}) {
  const { t } = useTranslation("automaticTask");
  const close = () => onOpenChange(false);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        layout="form"
        title={t(task ? "edit" : "create")}
        onCloseAutoFocus={
          restoreFocus
            ? (event) => {
                event.preventDefault();
                restoreFocus();
              }
            : undefined
        }
      >
        {open && (
          <Suspense fallback={<TaskDialogLoading onClose={close} />}>
            <TaskForm
              key={task?.id || "create"}
              task={task}
              initialConfiguration={initialConfiguration}
              wakerId={wakerId}
              fixedWaker={fixedWaker}
              onSaved={onSaved}
              onCancel={close}
            />
          </Suspense>
        )}
      </DialogContent>
    </Dialog>
  );
}
