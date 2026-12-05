import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { evictDeletedChatsFromCache } from "@/modules/chat";
import type { ListAutomaticRunsResponse } from "@/shared/api/generated/types.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import {
  deleteAutomaticTaskMutation,
  getGlobalAutomaticTaskQueryKey,
  listAutomaticRunsQueryKey,
  refreshAutomaticTasks,
} from "../api/task-queries";
import type { TaskView } from "../model/types";

export function TaskDeleteDialog({
  task,
  path,
  onClose,
  onDeleted = onClose,
  restoreFocus,
}: {
  task: TaskView;
  path: { taskId: string; wakerId: string };
  onClose: () => void;
  onDeleted?: () => void;
  restoreFocus?: () => void;
}) {
  const { t } = useTranslation("automaticTask");
  const client = useQueryClient();
  const remove = useMutation({
    ...withLocalErrorMutation(deleteAutomaticTaskMutation()),
    onSuccess: async (_, { path }) => {
      const runsKey = listAutomaticRunsQueryKey({ path });
      const deletedChatIds = new Set(
        [
          task.lastRun?.chatId,
          task.activeRun?.chatId,
          ...client
            .getQueriesData<ListAutomaticRunsResponse>({ queryKey: runsKey })
            .flatMap(
              ([, data]) => data?.resources?.map((entry) => entry.chatId) || [],
            ),
        ].filter((id): id is string => Boolean(id)),
      );
      evictDeletedChatsFromCache(client, [...deletedChatIds]);
      await refreshAutomaticTasks(client, path.wakerId);
      client.removeQueries({
        queryKey: getGlobalAutomaticTaskQueryKey({
          path: { taskId: path.taskId },
        }),
      });
      client.removeQueries({ queryKey: runsKey });
      onDeleted();
      // 聚合删除同时改变伙伴统计及已打开的历史。
      await client.invalidateQueries();
    },
  });
  const close = () => {
    if (!remove.isPending) onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent
        size="sm"
        title={t("deleteTitle")}
        description={t("deleteWarning", {
          name: task.name,
          runCount: task.deletionRunCount ?? 0,
          chatCount: task.deletionChatCount ?? 0,
        })}
        onCloseAutoFocus={
          restoreFocus
            ? (event) => {
                event.preventDefault();
                restoreFocus();
              }
            : undefined
        }
      >
        {remove.error ? (
          <p role="alert" className="text-destructive type-body px-6 pb-4">
            {localApiErrorMessage(remove.error, t("actionFailed"))}
          </p>
        ) : null}
        <DialogFooter>
          <Button
            variant="secondary"
            disabled={remove.isPending}
            onClick={close}
          >
            {t("cancel")}
          </Button>
          <Button
            variant="danger"
            loading={remove.isPending}
            onClick={() => remove.mutate({ path })}
          >
            {t("remove")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
