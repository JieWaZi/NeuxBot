import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { QueryRefreshError } from "@/shared/ui/query-state";
import type {
  ConversationSubject,
  PublicMessage,
} from "../api/main-conversation";
import {
  mainConversationWorkRequest,
  type MainConversationWork,
} from "../model/main-conversation-message-group";
import {
  useMainConversationInteractions,
  type MainConversationRequestSnapshot,
} from "../model/use-main-conversation-interactions";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { SourceName } from "../ordinary-conversation/controls/source-name";
import { ChatReplyMessage } from "./chat-thread";
import { ChatTimelineInteractions } from "./chat-timeline-interactions";
import { ChatMessageActions } from "./chat-message-actions";
import {
  MainConversationAvatar,
  type OpenMainConversationSource,
} from "./main-conversation-avatar";

export function MainConversationRequests({
  subject,
  active,
  work,
  snapshot,
  continued,
  openSource,
  requestedInteractionId,
  settledQuestions,
}: {
  subject: ConversationSubject;
  active: boolean;
  openSource: OpenMainConversationSource;
  work: MainConversationWork;
  snapshot?: MainConversationRequestSnapshot;
  continued?: boolean;
  requestedInteractionId?: string;
  settledQuestions?: PublicMessage["questions"];
}) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  const { sourceWakerId, workChatId = "" } = work;
  const actor =
    sourceWakerId || (subject.subjectType === "waker" ? subject.subjectId : "");
  const author = useQuery({
    ...getWakerOptions({ path: { wakerId: actor } }),
    enabled: active && !continued && Boolean(actor),
  });
  const name = author.data?.name || t("wakerFallback");
  const request = mainConversationWorkRequest(work);
  const renderRow = (status: ReactNode) => (
    <ChatReplyMessage
      message={{ role: "assistant" }}
      continued={continued}
      variant={ordinary ? "answer" : "interaction"}
      name={
        ordinary && !continued ? (
          <SourceName
            name={name}
            workChatId={workChatId}
            openSource={openSource}
          />
        ) : undefined
      }
      identity={
        !ordinary &&
        !continued && (
          <MainConversationAvatar
            key={actor}
            name={name}
            src={author.data?.avatar}
            identityReady={Boolean(author.data)}
            activity={request}
          />
        )
      }
      sideAction={
        !ordinary &&
        !continued &&
        workChatId && (
          <ChatMessageActions
            getLabel={() => t("messageActions.more")}
            deferMenu
            onOpenWorkRecord={(trigger) => openSource(workChatId, trigger)}
          />
        )
      }
      status={status}
    >
      {null}
    </ChatReplyMessage>
  );
  const interactions = useMainConversationInteractions(
    subject,
    workChatId,
    snapshot?.chat,
    active,
  );
  const pendingQuestions =
    subject.subjectType === "team"
      ? []
      : interactions.pendingElicitations.filter(
          (pending) =>
            !settledQuestions?.some(
              (question) =>
                question.result &&
                question.elicitationId === pending.elicitationId,
            ),
        );
  if (snapshot?.error) {
    return renderRow(
      <QueryRefreshError
        error={snapshot.error}
        pending={snapshot.fetching}
        onRetry={snapshot.retry}
      />,
    );
  }
  if (interactions.pendingApprovals.length || pendingQuestions.length) {
    return renderRow(
      <div data-chat-interaction-scope={workChatId}>
        <ChatTimelineInteractions
          {...interactions}
          pendingElicitations={pendingQuestions}
          embedded
          requestedInteractionId={requestedInteractionId}
          interactionErrorScope={`chat:${workChatId}`}
        />
      </div>,
    );
  }
  return null;
}
