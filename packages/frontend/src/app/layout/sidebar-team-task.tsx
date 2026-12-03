import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { ChatHistoryNavigationRow } from "@/modules/chat";
import {
  deleteChannelThreadMutation,
  getChannelThreadQueryKey,
  teamQueryKeys,
} from "@/modules/team/api/channel-queries";
import { TeamConfirmationDialog } from "@/modules/team/components/team-confirmation-dialog";
import {
  waitingConversations,
  workAttentionHref,
  type WaitingConversation,
} from "@/modules/work-board";
import type { ChatAttention } from "@/modules/workspaceattention";
import { captureChatOpenIntent } from "@/shared/api/chat-reading";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsChannelThread as ChannelThread } from "@/shared/api/generated/types.gen";
import { useSceneWorkspace } from "@/shared/workspace/workspace-context";
import { chatDraftHref } from "@/shared/lib/chat-navigation";
import { useChatPanelNavigation } from "./use-chat-panel-navigation";

function teamLocationHref(channelId: string, threadId: string | undefined) {
  return threadId
    ? `/teams/${channelId}/threads/${threadId}`
    : `/teams/${channelId}`;
}

export function SidebarTeamTask({
  active,
  activityAt,
  channelId,
  thread,
  attention: chatAttention,
  onDelete,
  onChooseRequest,
}: {
  active: boolean;
  activityAt?: number;
  channelId: string;
  thread: ChannelThread;
  attention?: ChatAttention;
  onDelete: (title: string) => void;
  onChooseRequest: (choices: WaitingConversation[]) => void;
}) {
  const { t } = useTranslation("team");
  const { openChatLink } = useChatPanelNavigation();
  const queryClient = useQueryClient();
  const targetThreadId = thread.id ?? "";
  const title = thread.title || t("chatNavigation.unnamedChat");
  const choices = waitingConversations(chatAttention?.requests);
  const first = choices[0];
  const question = first?.request.chatId
    ? chatAttention?.requests?.find(
        (request) =>
          request.kind === "input" && request.chatId === first.request.chatId,
      )
    : undefined;
  const href =
    choices.length === 1 && first
      ? workAttentionHref(question ?? first.request)
      : teamLocationHref(channelId, targetThreadId);
  const status =
    thread.activityState === "running" || thread.activityState === "waiting"
      ? thread.activityState
      : "idle";
  return (
    <ChatHistoryNavigationRow
      variant="task"
      active={active}
      title={title}
      status={status}
      runtimeId={thread.leadRuntimeId}
      modelId={thread.leadModel}
      requestKinds={chatAttention?.requestKinds}
      unreadCount={chatAttention?.unreadMessageCount}
      href={href}
      timestamp={activityAt}
      allowRename={false}
      onAction={() => onDelete(title)}
      onOpen={(event) => {
        if (
          choices.length > 1 &&
          event.button === 0 &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.shiftKey &&
          !event.altKey
        ) {
          event.preventDefault();
          onChooseRequest(choices);
          return;
        }
        openChatLink(event, href, () =>
          !first && thread.leadChatId
            ? captureChatOpenIntent(queryClient, thread.leadChatId)
            : undefined,
        );
      }}
    />
  );
}

export function SidebarTeamTaskDeleteDialog({
  active,
  channelId,
  threadId,
  title,
  onClose,
  onDeleted,
}: {
  active: boolean;
  channelId: string;
  threadId: string;
  title: string;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation("team");
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const workspace = useSceneWorkspace(`team:${channelId}:${threadId}`);
  const [deleteError, setDeleteError] = useState("");
  const removeThread = useMutation(
    withLocalErrorMutation(deleteChannelThreadMutation()),
  );
  return (
    <TeamConfirmationDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("chatNavigation.deleteDialog.title")}
      description={t("chatNavigation.deleteDialog.description", {
        title: title,
      })}
      errorMessage={deleteError}
      confirmLabel={t("chatNavigation.deleteDialog.confirm")}
      isPending={removeThread.isPending}
      onConfirm={async () => {
        try {
          await removeThread.mutateAsync({
            path: { channelId, threadId: threadId },
          });
          onDeleted();
          workspace.dispatch({
            type: "clear",
            scopeKey: `team:${channelId}:${threadId}`,
          });
          queryClient.removeQueries({
            queryKey: getChannelThreadQueryKey({
              path: { channelId, threadId: threadId },
            }),
          });
          queryClient.removeQueries({
            queryKey: teamQueryKeys.timelinePages(channelId, threadId),
          });
          await queryClient.invalidateQueries({
            queryKey: teamQueryKeys.threads(channelId),
          });
          if (active) {
            navigate(chatDraftHref(undefined, channelId), {
              replace: true,
            });
          }
          onClose();
        } catch (error) {
          setDeleteError(
            localApiErrorMessage(
              error,
              t("chatNavigation.deleteDialog.failed"),
            ),
          );
        }
      }}
    />
  );
}
