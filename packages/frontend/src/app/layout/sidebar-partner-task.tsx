import type { QueryClient } from "@tanstack/react-query";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { ChatHistoryNavigationRow, ChatForkMenuItem } from "@/modules/chat";
import { TeamAvatarStack } from "@/modules/team";
import type { Waker } from "@/modules/waker";
import { waitingConversations, workAttentionHref } from "@/modules/work-board";
import type { ChatAttention } from "@/modules/workspaceattention";
import type {
  GithubComJieWaZiNeuxBotServerApisChannelsChannelDetail as ChannelDetail,
  GithubComJieWaZiNeuxBotServerRepositoriesModelsChat as Chat,
} from "@/shared/api/generated/types.gen";
import {
  captureChatOpenIntent,
  captureMainConversationOpenIntent,
} from "@/shared/api/chat-reading";
import { chatHref } from "@/shared/lib/chat-navigation";
import { StaticAvatar } from "@/shared/ui/avatar";
import {
  conversationSubject,
  mainConversationHref,
} from "@/shared/lib/main-conversation-navigation";
import type { useChatPanelNavigation } from "./use-chat-panel-navigation";

function taskStatus(chat: Chat, attention?: ChatAttention) {
  if (chat.waitingApproval || chat.waitingElicitation) return "waiting";
  if (chat.activeExecutionId) return "running";
  if (
    attention?.lastStatus === "failed" ||
    (chat.chatMode === "cli" && chat.lastEndedExecutionStatus === "failed")
  )
    return "failed";
  return "idle";
}

type SidebarPartnerTaskProps = {
  active: boolean;
  attention?: ChatAttention;
  chat: Chat;
  activityAt?: number;
  ownerId: string;
  waker?: Waker;
  team?: ChannelDetail;
  anchorPrefix: string;
  openChatLink: ReturnType<typeof useChatPanelNavigation>["openChatLink"];
  queryClient: QueryClient;
  onAction: (chat: Chat, ownerId: string, mode: "delete" | "rename") => void;
  onPrefetch: (chat: Chat) => void;
};

export const SidebarPartnerTask = memo(function SidebarPartnerTask({
  active,
  attention,
  chat,
  activityAt,
  ownerId,
  waker,
  team,
  anchorPrefix,
  openChatLink,
  queryClient,
  onAction,
  onPrefetch,
}: SidebarPartnerTaskProps) {
  const { t } = useTranslation("common");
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
  const status = taskStatus(chat, attention);
  const ownerName = waker?.name ?? team?.channel?.name;
  const avatar = waker ? (
    <StaticAvatar name={ownerName || ownerId} size="sm" src={waker.avatar} />
  ) : team?.members?.some(({ waker }) => waker?.id) ? (
    <TeamAvatarStack members={team.members} size="sm" animated={false} />
  ) : undefined;
  return (
    <ChatHistoryNavigationRow
      variant="task"
      active={active}
      title={chat.title || t("partnerNavigation.untitledChat")}
      timestamp={activityAt}
      avatar={avatar}
      nativeChat={chat.chatMode === "cli"}
      description={ownerName}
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
      unreadCount={attention?.unreadMessageCount ?? chat.unreadMessageCount}
      resolvedHref={`${anchorPrefix}${href.slice(1)}`}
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
      onPrefetch={() => onPrefetch(chat)}
      onAction={(mode) => onAction(chat, ownerId, mode)}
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
});
