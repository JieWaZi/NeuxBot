import { useMutation } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { cancelChatExecutionMutation } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTrigger,
} from "@/shared/ui/dialog";

export type WorkflowInvocationStop = {
  executionId: string;
  beforeStart: boolean;
};

export function CancelWorkflowInvocation({
  chatId,
  executionId,
  beforeStart,
}: {
  chatId: string;
} & WorkflowInvocationStop) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);
  const cancel = useMutation(
    withLocalErrorMutation(cancelChatExecutionMutation()),
  );
  const action = t(
    beforeStart ? "workflow.cancelInvocation" : "workflow.stopTurn",
  );
  const error = cancel.error ? (
    <p role="alert" className="text-destructive type-ui">
      {localApiErrorMessage(cancel.error, t("workflow.cancelFailed"))}
    </p>
  ) : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!cancel.isPending) setOpen(next);
        }}
      >
        <DialogTrigger asChild>
          <Button
            type="button"
            variant="danger-quiet"
            size="sm"
            disabled={cancel.isSuccess}
          >
            {action}
          </Button>
        </DialogTrigger>
        <DialogContent
          title={action}
          description={t(
            beforeStart
              ? "workflow.cancelInvocationHelp"
              : "workflow.stopTurnHelp",
          )}
          size="sm"
        >
          {error ? <div className="px-6 pb-4">{error}</div> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button
                type="button"
                variant="secondary"
                disabled={cancel.isPending}
              >
                {t("common:cancel")}
              </Button>
            </DialogClose>
            <Button
              type="button"
              variant="danger"
              loading={cancel.isPending}
              onClick={() =>
                cancel.mutate(
                  { path: { chatId }, query: { executionId } },
                  { onSuccess: () => setOpen(false) },
                )
              }
            >
              {action}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {open ? null : error}
    </div>
  );
}
