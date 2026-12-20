import { MoreHorizontal, Pencil, Trash2 } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import type { TaskView } from "../model/types";
import { TaskDeleteDialog } from "./task-delete-dialog";
import { TaskFormDialog } from "./task-dialogs";

export function AutomaticTaskActions({
  task,
  taskId,
  wakerId,
  onEdit,
  onDeleted,
  children,
}: {
  task: TaskView;
  taskId: string;
  wakerId: string;
  onEdit?: () => void;
  onDeleted?: () => void;
  children?: ReactNode;
}) {
  const { t } = useTranslation("automaticTask");
  const [dialog, setDialog] = useState<"edit" | "delete">();
  const menuTrigger = useRef<HTMLButtonElement>(null);
  const closeDialog = () => setDialog(undefined);
  const restoreFocus = () =>
    menuTrigger.current?.focus({ preventScroll: true });
  const label = t("taskActions", { name: task.name || t("viewTask") });

  return (
    <>
      <DropdownMenu>
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={menuTrigger}
                  type="button"
                  size="icon"
                  variant="plain"
                  aria-label={label}
                >
                  <MoreHorizontal aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        </TooltipProvider>
        <DropdownMenuContent
          align="end"
          onCloseAutoFocus={(event) => {
            if (dialog) event.preventDefault();
          }}
        >
          <DropdownMenuItem onSelect={onEdit ?? (() => setDialog("edit"))}>
            <Pencil aria-hidden="true" />
            {t("edit")}
          </DropdownMenuItem>
          {children}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => setDialog("delete")}
          >
            <Trash2 aria-hidden="true" />
            {t("remove")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {dialog === "edit" ? (
        <TaskFormDialog
          open
          task={task}
          wakerId={task.workflowId ? undefined : task.wakerId}
          onOpenChange={(open) => {
            if (!open) closeDialog();
          }}
          onSaved={closeDialog}
          restoreFocus={restoreFocus}
        />
      ) : null}
      {dialog === "delete" ? (
        <TaskDeleteDialog
          task={task}
          path={{ taskId, wakerId }}
          onClose={closeDialog}
          onDeleted={() => {
            closeDialog();
            onDeleted?.();
          }}
          restoreFocus={restoreFocus}
        />
      ) : null}
    </>
  );
}
