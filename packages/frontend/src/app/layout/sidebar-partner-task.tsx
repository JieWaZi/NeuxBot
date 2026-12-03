import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ChatHistoryNavigationRow, ChatForkMenuItem } from "@/modules/chat";
import { waitingConversations, workAttentionHref } from "@/modules/work-board";
import type { ChatAttention } from "@/modules/workspaceattention";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsChat as Chat } from "@/shared/api/generated/types.gen";
import {
  captureChatOpenIntent,
  captureMainConversationOpenIntent,
} from "@/shared/api/chat-reading";
import { chatHref } from "@/shared/lib/chat-navigation";
import {
  conversationSubject,
  mainConversationHref,
} from "@/shared/lib/main-conversation-navigation";
import { useChatPanelNavigation } from "./use-chat-panel-navigation";

function waitingInteraction(value: unknown) {
  if (!value || typeof value !== "object") return false;
  return (
    ("waitingApproval" in value && value.waitingApproval === true) ||
    ("waitingElicitation" in value && value.waitingElicitation === true)
  );
}

type SidebarPartnerTaskProps = {
  active: boolean;
  attention?: ChatAttention;
  chat: Chat;
  activityAt?: number;
  ownerId: string;
  onAction: (mode: "delete" | "rename") => void;
  onPrefetch: (chatId: string) => void;
};

export function SidebarPartnerTask({
  active,
  attention,
  chat,
  activityAt,
  ownerId,
  onAction,
  onPrefetch,
}: SidebarPartnerTaskProps) {
  const { t } = useTranslation("common");
  const { openChatLink } = useChatPanelNavigation();
  const queryClient = useQueryClient();
  const chatId = chat.id ?? "";
  const questions = attention?.requests?.filter(({ kind }) => kind === "input");
  const pending = waitingConversations(
    questions?.length ? questions : attention?.requests,
  )[0];
  const requestKinds = attention?.requestKinds?.length
    ? attention.requestKinds
    : [
        ...(chat.waitingElicitation ? ["input"] : []),
        ...(chat.waitingApproval ? ["approval"] : []),
      ];
  const address =
    chat.teamConversation && chat.teamId
      ? { kind: "team" as const, id: chat.teamId, conversationId: chatId }
      : undefined;
  const href = pending
    ? workAttentionHref(pending.request)
    : address
      ? mainConversationHref(address)
      : chatHref(chatId, ownerId, chat.teamId);
  const status = waitingInteraction(chat)
    ? "waiting"
    : chat.activeExecutionId
      ? "running"
      : attention?.lastStatus === "failed"
        ? "failed"
        : "idle";
  return (
    <ChatHistoryNavigationRow
      variant="task"
      active={active}
      title={chat.title || t("partnerNavigation.untitledChat")}
      timestamp={activityAt}
      runtimeId={chat.lastRuntimeId}
      modelId={chat.lastModel}
      protection={
        typeof chat.retentionProtected === "boolean" && chatId
          ? {
              chatId,
              wakerId: ownerId,
              protected: chat.retentionProtected,
            }
          : undefined
      }
      status={status}
      requestKinds={requestKinds}
      unreadCount={attention?.unreadMessageCount}
      href={href}
      onOpen={(event) => {
        openChatLink(event, href, () =>
          pending
            ? undefined
            : address
              ? captureMainConversationOpenIntent(
                  queryClient,
                  conversationSubject(address),
                )
              : captureChatOpenIntent(queryClient, chatId),
        );
      }}
      onPrefetch={() => onPrefetch(chatId)}
      onAction={onAction}
      extraMenu={
        address
          ? undefined
          : (menuOpen) => (
              <ChatForkMenuItem
                chatId={chatId}
                wakerId={ownerId}
                enabled={menuOpen}
                busy={status === "running" || status === "waiting"}
              />
            )
      }
    />
  );
}
