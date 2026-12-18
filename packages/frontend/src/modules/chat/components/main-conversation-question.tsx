import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import type { ConversationSubject } from "../api/main-conversation";
import type { MainConversationQuestion as Question } from "../model/main-conversation-questions";
import {
  useMainConversationInteractions,
  type MainConversationRequestSnapshot,
} from "../model/use-main-conversation-interactions";
import { ChatElicitationCard } from "./chat-elicitation-card";
import { useChatErrorNotices } from "./chat-error-card";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { SourceName } from "../ordinary-conversation/controls/source-name";
import { ChatReplyMessage } from "./chat-thread";
import { ChatMessageActions } from "./chat-message-actions";
import {
  MainConversationAvatar,
  type OpenMainConversationSource,
} from "./main-conversation-avatar";

export function MainConversationQuestion({
  subject,
  question,
  snapshot,
  active,
  openSource,
}: {
  subject: ConversationSubject;
  question: Question;
  snapshot?: MainConversationRequestSnapshot;
  active: boolean;
  openSource: OpenMainConversationSource;
}) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  const { workChatId, executionId, sourceWakerId, elicitationId } = question;
  const author = useQuery({
    ...getWakerOptions({ path: { wakerId: sourceWakerId ?? "" } }),
    enabled: active && Boolean(sourceWakerId),
  });
  const chat =
    !question.result && snapshot?.chat?.activeExecutionId === executionId
      ? snapshot?.chat
      : undefined;
  const interactions = useMainConversationInteractions(
    subject,
    workChatId ?? "",
    chat,
    active,
  );
  const [first] = interactions.pendingElicitations;
  const pending = interactions.pendingElicitations.find(
    (entry) => entry.elicitationId === elicitationId,
  );
  const errorScope = `chat:${workChatId}`;
  const errors = useChatErrorNotices({ scopes: [errorScope] });
  if (!question.result && snapshot?.error) return null;
  const name = author.data?.name || t("wakerFallback");
  return (
    <ChatReplyMessage
      message={{ role: "assistant" }}
      variant={ordinary ? "answer" : "interaction"}
      name={
        ordinary ? (
          <SourceName
            name={name}
            workChatId={workChatId}
            openSource={openSource}
          />
        ) : (
          name
        )
      }
      identity={
        !ordinary && (
          <MainConversationAvatar
            name={name}
            src={author.data?.avatar}
            identityReady={Boolean(author.data)}
            activity={pending ? "input" : undefined}
          />
        )
      }
      sideAction={
        !ordinary &&
        workChatId && (
          <ChatMessageActions
            getLabel={() => t("messageActions.more")}
            deferMenu
            onOpenWorkRecord={(trigger) => openSource(workChatId, trigger)}
          />
        )
      }
      status={
        <div
          data-chat-interaction-scope={workChatId}
          data-chat-interaction-id={elicitationId}
        >
          <ChatElicitationCard
            elicitation={pending ?? question}
            resolution={question}
            submissionState={
              question.result
                ? "idle"
                : pending
                  ? interactions.elicitationSubmissionState
                  : "confirming"
            }
            waitingForTurn={Boolean(pending && pending !== first)}
            onResolve={pending ? interactions.onResolveElicitation : undefined}
          />
          {pending && pending === first ? errors : null}
        </div>
      }
    >
      {null}
    </ChatReplyMessage>
  );
}
