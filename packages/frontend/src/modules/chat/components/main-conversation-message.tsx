import { memo, useContext, type ComponentProps, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import {
  localizedDateTimeFormat,
  localizedRelativeTimeFormat,
} from "@/shared/i18n/format";
import { MarkdownVisibility } from "@/shared/markdown/visibility";
import { Button } from "@/shared/ui/button";
import { toast } from "@/shared/ui/sonner";
import { FileReferenceProvider } from "@/shared/workspace/file-reference-link";
import type {
  ConversationSubject,
  PublicMessage,
} from "../api/main-conversation";
import {
  isDefaultConversationReply,
  partnerReplyAuthorId,
  publicMessageContent,
  type MainConversationFileScope,
  type MainConversationProfile,
} from "../model/main-conversation-message-data";
import { AssistantMarkdown } from "./chat-message-content";
import {
  ChatMessageAttachments,
  type ChatFileOpenRequest,
} from "./chat-attachment";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";
import { SourceName } from "../ordinary-conversation/controls/source-name";
import { TeamProcess } from "../ordinary-conversation/team-process";
import {
  OrdinaryAnswer,
  TraceAction,
} from "../ordinary-conversation/ordinary-message";
import { ChatReplyMessage, UserMessage } from "./chat-thread";
import { ChatTimelineMarker } from "./chat-timeline-marker";
import { MessageReplyQuote } from "./chat-message-reply";
import {
  ChatMessageActions,
  ChatMessageActionBar,
} from "./chat-message-actions";
import { PublicMessageForkMenuItem } from "./chat-fork";
import { MainConversationAvatar } from "./main-conversation-avatar";
import { chatMessageReferenceChipClass } from "./chat-reference-chip";
import type {
  BotChatMessage,
  ChatReplyReference,
} from "../runtime/chat-projection";
import type { ChatCodeReference } from "../runtime/chat-queue-store";
import type { ChatCodeReferenceOpenScope } from "./use-chat-workspace-bindings";

const conversationClock = localizedDateTimeFormat({
  hour: "2-digit",
  minute: "2-digit",
});
const conversationDateTime = localizedDateTimeFormat({
  dateStyle: "medium",
  timeStyle: "short",
});
const conversationDay = localizedRelativeTimeFormat({ numeric: "auto" });

export function MainConversationRestartMarker({ row }: { row: PublicMessage }) {
  const { t } = useTranslation("chat");
  const date = row.createdAt ? new Date(row.createdAt) : undefined;
  return (
    <div data-message-id={row.id}>
      <ChatTimelineMarker>
        {t("conversationRestarted")}
        {date && (
          <time dateTime={date.toISOString()} className="tabular-nums">
            {conversationClock.format(date)}
          </time>
        )}
      </ChatTimelineMarker>
    </div>
  );
}

export function MainConversationTimeDivider({
  date,
  messageId,
}: {
  date: Date;
  messageId: string;
}) {
  const now = new Date();
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const calendarDate = date.toDateString();
  const exactTime = conversationDateTime.format(date);
  let label = exactTime;
  if (calendarDate === now.toDateString())
    label = `${conversationDay.format(0, "day")} ${conversationClock.format(date)}`;
  else if (calendarDate === yesterday.toDateString())
    label = `${conversationDay.format(-1, "day")} ${conversationClock.format(date)}`;

  return (
    <time
      dateTime={date.toISOString()}
      title={exactTime}
      data-chat-time-divider={messageId}
      className="type-caption text-content-secondary px-6 py-1 text-center tabular-nums"
    >
      {label}
    </time>
  );
}

export function quotePublicMessage(
  row: PublicMessage,
): ChatReplyReference | undefined {
  if (!row.id || (row.role !== "user" && row.role !== "assistant")) return;
  const characters = Array.from(
    row.content?.trim() || row.automaticTaskReceipts?.[0]?.name || "",
  );
  return {
    messageId: row.id,
    role: row.role,
    preview:
      characters.length > 160
        ? characters.slice(0, 159).join("").trimEnd() + "…"
        : characters.join(""),
  };
}

function PublicConversationMessageView({
  subject,
  row,
  partner,
  replyAuthor,
  sourceScope,
  quoted,
  quoteFeedback,
  inTimeline = true,
  continued,
  active,
  preview,
  deferLayout,
  select,
  navigateToSource,
  openRecord,
  avatarActivity,
  showWorkRecord,
  sourceBusy,
  defaultSource,
  onMarkUnread,
  onDelete,
  openLink,
  openFile,
  openCodeReference,
}: {
  subject: ConversationSubject;
  row: PublicMessage;
  partner?: MainConversationProfile;
  replyAuthor?: MainConversationProfile;
  sourceScope?: MainConversationFileScope;
  quoted?: PublicMessage;
  quoteFeedback?: ReactNode;
  inTimeline?: boolean;
  continued?: boolean;
  active: boolean;
  preview?: boolean;
  deferLayout?: boolean;
  select?: (quote: ChatReplyReference) => void;
  navigateToSource?: (
    workChatId: string,
    messageId?: string,
    publicationId?: string,
  ) => void;
  openRecord?: (messageId: string, defaultConversation: boolean) => void;
  avatarActivity?: ComponentProps<typeof MainConversationAvatar>["activity"];
  showWorkRecord?: boolean;
  sourceBusy?: boolean;
  defaultSource?: boolean;
  onMarkUnread?: (messageId: string) => void;
  onDelete?: (messageId: string, trigger: HTMLButtonElement) => void;
  openLink?: (url: string) => boolean;
  openFile: (file: ChatFileOpenRequest) => void;
  openCodeReference?: (
    reference: ChatCodeReference,
    scope: ChatCodeReferenceOpenScope,
  ) => void;
}) {
  const { t } = useTranslation("chat");
  const scope = useContext(OrdinaryConversationContext);
  const ordinary = !!scope && inTimeline;
  const workChatId = row.sourceChatId || "";
  const openSource =
    navigateToSource && !(row.sourceReadOnly && row.role === "user")
      ? (chatId: string) =>
          navigateToSource(
            chatId,
            row.id,
            row.sourceReadOnly && row.role === "assistant" ? row.id : undefined,
          )
      : undefined;
  const showIdentity = row.role === "assistant" && !continued;
  const memberWakerId = row.role === "user" ? row.memberWakerId : undefined;
  const reportAuthorId = partnerReplyAuthorId(subject, row);
  const name = partner?.name || t("wakerFallback");
  const originalWork = row.role === "assistant" ? row.originalWork : undefined;
  const originalTitle = originalWork?.title?.trim();
  const content = publicMessageContent(row);
  const workflowRun = row.workflowRun;
  const runLink =
    workflowRun?.definitionId && workflowRun.runId ? (
      <Button asChild size="sm" variant="link" className="w-fit">
        <Link
          to={`/workflows/${encodeURIComponent(workflowRun.definitionId)}/runs/${encodeURIComponent(workflowRun.runId)}`}
        >
          {t("openWorkflowRun")}
        </Link>
      </Button>
    ) : null;
  const source =
    active &&
    openSource &&
    !row.sourceReadOnly &&
    sourceScope?.id === workChatId
      ? sourceScope
      : undefined;
  const openSourceFile = source
    ? (file: ChatFileOpenRequest) =>
        openFile({ ...file, sourceChatId: workChatId })
    : undefined;
  const { id, role } = row;
  if (!id || (role !== "user" && role !== "assistant")) return null;
  const selectReply =
    select && (row.sequence || role === "assistant")
      ? () => {
          const reply = quotePublicMessage(row);
          if (reply) select(reply);
        }
      : undefined;
  const deleteAction =
    row.sequence && onDelete
      ? (trigger: HTMLButtonElement) => onDelete(id, trigger)
      : undefined;
  const message: BotChatMessage = {
    id,
    role,
    content,
    createdAt: row.createdAt,
    createdSequence: row.sequence,
    status: row.failureCode ? "failed" : undefined,
    readable: row.readable,
    automaticTaskReceipts: row.automaticTaskReceipts,
    attachments: row.attachments,
    codeReferences: row.codeReferences,
    attachmentOnly: row.attachmentOnly,
    codeReferenceOnly: row.codeReferenceOnly,
  };
  // 助手发言默认只关联原交办，显式引用时才在公开时间线展示原话。
  const replyQuote =
    row.replyToMessageId &&
    (role === "user" ||
      (role === "assistant" && inTimeline && row.quoteReply === true)) ? (
      <>
        <MessageReplyQuote
          replyTo={
            (quoted && quotePublicMessage(quoted)) ?? {
              messageId: row.replyToMessageId,
            }
          }
          replyingMessageId={row.id}
          variant={role}
        />
        {quoteFeedback}
      </>
    ) : undefined;
  const traceAction =
    ordinary &&
    !preview &&
    scope?.conversationId &&
    subject.subjectType === "team" &&
    role === "assistant" &&
    workChatId &&
    row.traceExecutionId ? (
      <TraceAction chatId={workChatId} executionId={row.traceExecutionId} />
    ) : null;
  const actions = (
    <ChatMessageActionBar
      replyFirst
      onReply={selectReply}
      copy={
        !ordinary || content
          ? {
              getText: () => content ?? "",
              label: t("messageActions.copy"),
              onError: () => toast.error(t("messageActions.copyFailed")),
            }
          : undefined
      }
    >
      {traceAction}
      <ChatMessageActions
        getLabel={() => t("messageActions.more")}
        deferMenu={inTimeline}
        onOpenWorkRecord={
          role === "assistant" &&
          (showWorkRecord || row.sourceReadOnly) &&
          workChatId &&
          openSource
            ? () => openSource(workChatId)
            : undefined
        }
        forkItem={
          role === "assistant" &&
          openSource &&
          workChatId &&
          row.sourceWakerId &&
          row.forkExecutionId ? (
            <PublicMessageForkMenuItem
              chatId={workChatId}
              wakerId={row.sourceWakerId}
              executionId={row.forkExecutionId}
              busy={sourceBusy}
            />
          ) : undefined
        }
        onMarkUnread={
          role === "assistant" && row.readable && onMarkUnread
            ? () => onMarkUnread(id)
            : undefined
        }
        onDelete={deleteAction}
      />
    </ChatMessageActionBar>
  );
  const defaultRecord = isDefaultConversationReply(row);
  const identity =
    !ordinary && showIdentity ? (
      <MainConversationAvatar
        name={name}
        src={partner?.avatar}
        identityReady={Boolean(partner)}
        workChatId={workChatId}
        activity={avatarActivity}
        deferImage={deferLayout}
        openSource={openSource}
        defaultConversation={defaultSource || defaultRecord}
        openRecord={
          active &&
          !workChatId &&
          !row.sourceReadOnly &&
          (row.replyToMessageId || originalWork) &&
          openRecord
            ? () => openRecord(id, defaultRecord)
            : undefined
        }
      />
    ) : null;
  return (
    <FileReferenceProvider
      context={{
        chatId: source?.id,
        baseDirectory: source?.workspaceDirectory || "",
        workspaceRoot: source?.workspaceDirectory || "",
        sourceRoots: source?.additionalWorkingDirectories ?? [],
      }}
      allowLocalReveal={Boolean(openSourceFile)}
      onOpenURL={openLink}
      onOpenFile={
        openSourceFile
          ? (file) => openSourceFile({ ...file, reference: file })
          : undefined
      }
    >
      <MarkdownVisibility value={active}>
        {role === "user" ? (
          <>
            <UserMessage
              message={message}
              deferLayout={deferLayout}
              onOpenFile={openSourceFile}
              onOpenCodeReference={
                source && openCodeReference
                  ? (reference) =>
                      openCodeReference(reference, {
                        sourceChatId: workChatId,
                        rootPath: source.workspaceDirectory,
                      })
                  : undefined
              }
              sideAction={inTimeline ? actions : undefined}
              replyQuote={replyQuote}
              memberMention={
                memberWakerId && (
                  <span className={chatMessageReferenceChipClass}>
                    <span className="truncate">@{name}</span>
                  </span>
                )
              }
            />
            {runLink && <div className="flex justify-end px-6">{runLink}</div>}
          </>
        ) : (
          <>
            <ChatReplyMessage
              message={message}
              deferLayout={deferLayout}
              variant={ordinary ? "answer" : inTimeline ? "post" : undefined}
              name={
                inTimeline && showIdentity ? (
                  ordinary && openSource && workChatId ? (
                    <SourceName
                      name={name}
                      workChatId={workChatId}
                      openSource={openSource}
                    />
                  ) : (
                    name
                  )
                ) : undefined
              }
              continued={continued}
              identity={identity}
              sideAction={
                !ordinary && inTimeline && !preview ? actions : undefined
              }
              footer={
                (!inTimeline || ordinary) && !preview ? actions : undefined
              }
            >
              {replyQuote ||
              content ||
              runLink ||
              message.attachments?.length ||
              originalWork?.ticketId ? (
                <>
                  {replyQuote}
                  {ordinary && workChatId && row.traceExecutionId && (
                    <TeamProcess
                      key={row.traceExecutionId}
                      chatId={workChatId}
                      executionId={row.traceExecutionId}
                      failed={!!row.failureCode}
                    />
                  )}
                  {content &&
                    (ordinary ? (
                      <OrdinaryAnswer
                        text={content}
                        streaming={!!preview}
                        leadingText={
                          reportAuthorId
                            ? t("partnerReplyPrefix", {
                                name: replyAuthor?.name || t("wakerFallback"),
                              })
                            : undefined
                        }
                      />
                    ) : (
                      <AssistantMarkdown
                        text={content}
                        isTerminal={!preview}
                        leadingText={
                          reportAuthorId
                            ? t("partnerReplyPrefix", {
                                name: replyAuthor?.name || t("wakerFallback"),
                              })
                            : undefined
                        }
                      />
                    ))}
                  {runLink}
                  {message.attachments?.length ? (
                    <div className="flex flex-wrap items-start gap-1 py-1">
                      <ChatMessageAttachments
                        attachments={message.attachments}
                        onOpenFile={openSourceFile}
                      />
                    </div>
                  ) : null}
                  {originalWork?.chatId && originalWork.ticketId && (
                    <p className="type-ui text-content-secondary wrap-anywhere">
                      {originalTitle
                        ? t("deletedWorkOriginWithTitle", {
                            title: originalTitle,
                          })
                        : t("deletedWorkOrigin")}
                    </p>
                  )}
                </>
              ) : null}
            </ChatReplyMessage>
          </>
        )}
      </MarkdownVisibility>
    </FileReferenceProvider>
  );
}

export const PublicConversationMessage = memo<
  typeof PublicConversationMessageView
>(PublicConversationMessageView);
