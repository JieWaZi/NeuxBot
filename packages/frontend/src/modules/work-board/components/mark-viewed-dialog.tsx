import { useEffect, useRef, useState, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import {
  applyViewingOperation,
  prepareViewingOperation,
  type ViewingOperation,
} from "../api/queries";

export function MarkViewedDialog({
  active,
  visible,
  filters,
  confirm = true,
}: {
  active: boolean;
  visible: boolean;
  filters?: Parameters<typeof prepareViewingOperation>[0];
  confirm?: boolean;
}) {
  const { t } = useTranslation("workBoard");
  const request = useRef<AbortController>(undefined);
  const [operation, setOperation] = useState<ViewingOperation>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  useEffect(() => () => request.current?.abort(), [active]);
  const dismiss: ComponentProps<typeof Dialog>["onOpenChange"] = (open) => {
    if (open) return;
    request.current?.abort();
    setBusy(false);
    setOperation(undefined);
    setError(undefined);
  };
  const submit = async (frozen?: ViewingOperation) => {
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(undefined);
    let progress = frozen;
    try {
      const captured =
        frozen ??
        (await prepareViewingOperation(filters ?? {}, controller.signal));
      if (controller.signal.aborted) return;
      if (confirm && !frozen) {
        setOperation(captured);
        return;
      }
      progress = captured;
      await applyViewingOperation(captured, controller.signal, (next) => {
        progress = next;
        if (frozen && !controller.signal.aborted) setOperation(next);
      });
      if (controller.signal.aborted) return;
      if (!frozen && (progress.skippedConflict || progress.skippedDeleted))
        setOperation(progress);
    } catch (error) {
      if (!controller.signal.aborted) {
        setOperation(progress);
        setError(error);
      }
    } finally {
      if (request.current === controller) setBusy(false);
    }
  };
  const complete =
    operation && operation.completed === operation.targets.length;
  return (
    <>
      {visible ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => void submit()}
          disabled={busy}
          aria-busy={busy}
        >
          {t(confirm ? "markAllViewed" : "markAllRead")}
        </Button>
      ) : null}
      {!operation && error ? (
        <p role="alert" className="text-destructive type-ui">
          {localApiErrorMessage(error, t("viewTargetsFailed"))}
        </p>
      ) : null}
      <Dialog open={active && Boolean(operation)} onOpenChange={dismiss}>
        <DialogContent
          title={t("markAllViewed")}
          description={t("markAllViewedConfirm", {
            count: operation?.targets.length ?? 0,
          })}
        >
          {operation && (operation.completed > 0 || complete) ? (
            <p role="status" className="text-content-secondary type-body">
              {t("markViewedProgress", {
                applied: operation.applied,
                conflict: operation.skippedConflict,
                deleted: operation.skippedDeleted,
                remaining: operation.targets.length - operation.completed,
              })}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-destructive type-ui">
              {localApiErrorMessage(error, t("markViewedFailed"))}
            </p>
          ) : null}
          <DialogFooter>
            <Button variant="ghost" onClick={() => dismiss(false)}>
              {t(complete ? "close" : "cancel")}
            </Button>
            {complete ? null : (
              <Button loading={busy} onClick={() => void submit(operation)}>
                {t(busy ? "markingViewed" : error ? "retry" : "markAllViewed")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
