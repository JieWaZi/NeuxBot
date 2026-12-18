import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import {
  getChannelOptions,
  getWakerOptions,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type { ConversationSubject } from "../api/main-conversation";
import type { MainConversationWork } from "../model/main-conversation-message-group";
import { useContext } from "react";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";
import { SourceName } from "../ordinary-conversation/controls/source-name";
import { TeamProcess } from "../ordinary-conversation/team-process";
import { ThinkingLoader } from "@/shared/ui/thinking-state-clean";
import { AssistantReplyWaitStatus, ChatReplyMessage } from "./chat-thread";
import { ChatMessageActions } from "./chat-message-actions";
import {
  MainConversationAvatar,
  type OpenMainConversationSource,
} from "./main-conversation-avatar";

export function MainConversationWait({
  subject,
  work,
  memberWakerId,
  openSource,
}: {
  subject: ConversationSubject;
  work?: MainConversationWork;
  memberWakerId?: string;
  openSource: OpenMainConversationSource;
}) {
  const { t } = useTranslation("chat");
  const isTeam = subject.subjectType === "team";
  const sourceActor = work?.sourceWakerId || memberWakerId;
  const team = useQuery({
    ...getChannelOptions({ path: { channelId: subject.subjectId } }),
    enabled: isTeam && !sourceActor,
  });
  const actor = isTeam
    ? sourceActor || team.data?.channel?.leadWakerId || ""
    : subject.subjectId;
  const author = useQuery({
    ...getWakerOptions({ path: { wakerId: actor } }),
    enabled: Boolean(actor),
  });
  const member = team.data?.members?.find(
    ({ waker }) => waker?.id === actor,
  )?.waker;
  const name = author.data?.name || member?.name || t("wakerFallback");
  const ordinary = useContext(OrdinaryConversationContext);
  const workChatId = work?.workChatId;
  if (ordinary) {
    const paused = work?.waitingApproval || work?.waitingElicitation;
    const label = t(
      work?.waitingApproval
        ? "waitingApproval"
        : work?.waitingElicitation
          ? "waitingElicitation"
          : "awaitingReply",
    );
    return (
      <div
        data-ui-message=""
        className="group/message-actions min-w-0 px-6 py-2"
      >
        <SourceName
          name={name}
          workChatId={workChatId}
          openSource={openSource}
        />
        <div>
          {ordinary.conversationId && work?.workChatId && work.executionId ? (
            <TeamProcess
              key={work.executionId}
              chatId={work.workChatId}
              executionId={work.executionId}
              activeLabel={label}
              paused={paused}
            />
          ) : (
            <ThinkingLoader paused={paused} label={label} />
          )}
        </div>
      </div>
    );
  }
  return (
    <ChatReplyMessage
      message={{ role: "assistant" }}
      variant="status"
      name={isTeam ? name : undefined}
      identity={
        <MainConversationAvatar
          key={actor}
          name={name}
          src={(author.data ?? member)?.avatar}
          identityReady={Boolean(author.data ?? member)}
          activity="working"
        />
      }
      sideAction={
        workChatId && (
          <ChatMessageActions
            getLabel={() => t("messageActions.more")}
            deferMenu
            onOpenWorkRecord={(trigger) => openSource(workChatId, trigger)}
          />
        )
      }
      status={<AssistantReplyWaitStatus showWaitingText />}
    >
      {null}
    </ChatReplyMessage>
  );
}
