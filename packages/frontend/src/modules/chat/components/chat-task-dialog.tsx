import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import {
  deleteTeamConversation,
  renameTeamConversation,
} from "@/shared/api/generated/sdk.gen";
import { searchWorkspaceInfiniteQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import { TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";

import {
  deleteChatMutation,
  evictDeletedChatsFromCache,
  updateChatMutation,
} from "../api/chat-queries";
import { mainConversationOptions } from "../api/main-conversation";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { Input } from "@/shared/ui/input";
import { useDialogFocusRestore } from "@/shared/ui/use-dialog-focus-restore";

type ChatTaskDialogProps = {
  chatId: string;
  publicTeamId?: string;
  mode: "rename" | "delete";
  open: boolean;
  title: string;
  onChanged?: () => Promise<void> | void;
  onOpenChange: (open: boolean) => void;
  onDeleted: (deletedChatId: string) => void;
  returnFocusTo?: () => HTMLElement | null;
  disabled?: boolean;
};

export function ChatTaskDialog({
  chatId,
  publicTeamId,
  mode,
  onChanged,
  onDeleted,
  onOpenChange,
  open,
  title,
  returnFocusTo,
  disabled = false,
}: ChatTaskDialogProps) {
  const { t } = useTranslation("chat");
  const queryClient = useQueryClient();
  const [nextTitle, setNextTitle] = useState(title);
  const rename = useMutation(withLocalErrorMutation(updateChatMutation()));
  const remove = useMutation(withLocalErrorMutation(deleteChatMutation()));
  const changeTeam = useMutation({
    mutationFn: async (teamId: string) => {
      const path = { teamId, conversationId: chatId };
      if (mode === "rename") {
        await renameTeamConversation(
          withLocalErrorSurface({
            path,
            body: { title: nextTitle.trim() },
            throwOnError: true,
          }),
        );
        return;
      }
      await deleteTeamConversation(
        withLocalErrorSurface({ path, throwOnError: true }),
      );
    },
  });
  const focus = useDialogFocusRestore(returnFocusTo);

  const close = () => {
    rename.reset();
    remove.reset();
    changeTeam.reset();
    onOpenChange(false);
  };
  const confirm = async () => {
    try {
      if (publicTeamId) {
        await changeTeam.mutateAsync(publicTeamId);
        if (mode === "delete") onDeleted(chatId);
        await queryClient.invalidateQueries({
          queryKey: mainConversationOptions({
            subjectType: "team",
            subjectId: publicTeamId,
            conversationId: chatId,
          }).queryKey,
        });
      } else if (mode === "rename") {
        await rename.mutateAsync({
          path: { chatId },
          body: { title: nextTitle.trim() },
        });
      } else {
        await remove.mutateAsync({ path: { chatId } });
        evictDeletedChatsFromCache(queryClient, [chatId]);
        onDeleted(chatId);
      }
      // 标题变更可能影响任意关键词的分页和最近会话，重开时不展示已失效的跳转。
      void queryClient.resetQueries({
        queryKey: searchWorkspaceInfiniteQueryKey(),
      });
      await queryClient.invalidateQueries({
        queryKey: ["chats", "list"],
      });
      await onChanged?.();
      close();
    } catch {
      // React Query 保存错误，弹窗就近展示。
    }
  };
  const pending = rename.isPending || remove.isPending || changeTeam.isPending;
  const error = rename.error || remove.error || changeTeam.error;

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) close();
      }}
    >
      <DialogContent
        {...(mode === "delete" && returnFocusTo ? focus : undefined)}
        size="sm"
        title={mode === "rename" ? t("renameTask") : t("deleteTask")}
        description={mode === "delete" ? t("deleteTaskDescription") : undefined}
      >
        <div className="px-6 pb-5">
          {mode === "rename" ? (
            <Input
              autoFocus
              aria-label={t("taskTitle")}
              maxLength={120}
              value={nextTitle}
              onChange={(event) => setNextTitle(event.target.value)}
            />
          ) : (
            <div className="bg-destructive/8 text-destructive type-body flex gap-2 rounded-md p-3">
              <TriangleAlert className="size-icon-md mt-0.5 shrink-0" />
              <p>{t("deleteTaskWarning", { title })}</p>
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive type-body mt-3">
              {localApiErrorMessage(
                rename.isError ? rename.error : remove.error,
                t("taskActionFailed"),
              )}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={close}>
            {t("cancelAction")}
          </Button>
          <Button
            type="button"
            variant={mode === "delete" ? "danger" : "primary"}
            disabled={disabled || (mode === "rename" && !nextTitle.trim())}
            loading={pending}
            onClick={() => void confirm()}
          >
            {mode === "rename" ? t("saveTask") : t("deleteTask")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
