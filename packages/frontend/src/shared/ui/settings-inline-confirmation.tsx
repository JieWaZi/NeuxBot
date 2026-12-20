import * as DialogPrimitive from "@radix-ui/react-dialog";
import type { ReactNode } from "react";
import { Button } from "./button";
import { Dialog } from "./dialog";
import { useDialogFocusRestore } from "./use-dialog-focus-restore";

/** 在所属设置行内确认，取消优先获得焦点，提交期间阻止重复操作和意外关闭。 */
export function SettingsInlineConfirmation({
  title,
  description,
  cancel,
  confirm,
  pending,
  disabled,
  error,
  onConfirm,
  onClose,
  returnFocusTo,
}: {
  title: string;
  description: ReactNode;
  cancel: string;
  confirm?: string;
  pending: boolean;
  disabled?: boolean;
  error?: ReactNode;
  onConfirm: () => void;
  onClose: () => void;
  returnFocusTo?: () => HTMLElement | null;
}) {
  const focus = useDialogFocusRestore(returnFocusTo);
  return (
    <Dialog
      open
      modal={false}
      onOpenChange={(open) => {
        if (!open && !pending) onClose();
      }}
    >
      <DialogPrimitive.Content
        {...focus}
        className="ui-sg-confirm outline-none"
        onInteractOutside={(event) => {
          if (pending) event.preventDefault();
        }}
      >
        <div className="ui-sg-label">
          <DialogPrimitive.Title className="sr-only">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Description asChild>
            <span className="grid">{description}</span>
          </DialogPrimitive.Description>
          {error}
        </div>
        <span className="ui-sg-control">
          <Button
            type="button"
            size="settings"
            variant="settings-outline"
            disabled={pending}
            onClick={onClose}
          >
            {cancel}
          </Button>
          {confirm ? (
            <Button
              type="button"
              size="settings"
              variant="danger"
              disabled={disabled}
              loading={pending}
              onClick={onConfirm}
            >
              {confirm}
            </Button>
          ) : null}
        </span>
      </DialogPrimitive.Content>
    </Dialog>
  );
}
