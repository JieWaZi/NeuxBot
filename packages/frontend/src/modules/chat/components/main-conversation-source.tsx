import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { MainConversationComposer } from "./main-conversation-composer";
import { useMainConversationSourceHistory } from "./use-main-conversation-source-history";
import {
  isDelegationInput,
  ReceivedDelegation,
} from "./main-conversation-delegations";
import { useMainConversationInteractions } from "../model/use-main-conversation-interactions";
import type {
  BotChatMessage,
  ChatReplyReference,
} from "../runtime/chat-projection";
import type { ChatCodeReference } from "../runtime/chat-queue-store";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  conversationAccessError,
  type ConversationSubject,
  type PendingMainConversationInput,
} from "../api/main-conversation";
import { useWorkTicketActivity } from "../api/work-ticket-activity";
import { OrdinaryConversation } from "../ordinary-conversation/ordinary-conversation";
import { ChatConversation } from "./chat-conversation";
import { ChatHistoryLoadingState } from "./chat-history-loading-state";
import { chatContentColumnClassName } from "./chat-layout";
import type {
  ChatFileChangeOpenRequest,
  ChatTimelineEvent,
} from "./chat-thread";
import type { ChatFileOpenRequest } from "./chat-attachment";
import type { ChatCodeReferenceOpenScope } from "./use-chat-workspace-bindings";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { NO_SEND_FAILURE } from "../runtime/chat-send-failure";
import {
  conversationAddress,
  mainConversationHref,
} from "@/shared/lib/main-conversation-navigation";
import { useAppSceneTabTitle } from "@/shared/workspace/app-scene-workspace";
import { StaticAvatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { ResourceUnavailable } from "@/shared/ui/resource-unavailable";

function SourceInputOrigin({
  subject,
  publicMessageId,
}: {
  subject: ConversationSubject;
  publicMessageId?: string;
}) {
  const { t } = useTranslation("chat");
  const label = t("sourceInputOrigin");
  if (!publicMessageId)
    return (
      <span className="text-action-quiet type-ui min-h-button-sm flex items-center px-3">
        {label}
      </span>
    );
  return (
    <Button asChild size="sm" variant="text" className="hover:underline">
      <Link
        preventScrollReset
        title={t("viewMainConversationMessage")}
        to={mainConversationHref({
          ...conversationAddress(subject),
          messageId: publicMessageId,
        })}
      >
        {label}
        <ArrowUpRight aria-hidden="true" className="shrink-0" />
      </Link>
    </Button>
  );
}

/** 工作会话展示原始消息和过程，后续指示由来源输入框提交到同一工作。 */
export function MainConversationSource({
  subject,
  tabId,
  conversationId,
  workChatId,
  pendingInputs,
  publicMessageId,
  sourceWakerId,
  readOnlyPublicationId,
  executionId,
  requestedInteractionId,
  onLegacySource,
  active,
  onOpenLink,
  onOpenFile,
  onOpenCodeReference,
  onOpenFileChange,
  codeReferenceRequest,
}: {
  subject: ConversationSubject;
  tabId?: string;
  conversationId?: string;
  workChatId: string;
  pendingInputs?: PendingMainConversationInput[];
  publicMessageId?: string;
  sourceWakerId?: string;
  readOnlyPublicationId?: string;
  executionId?: string;
  requestedInteractionId?: string;
  onLegacySource?: (workChatId: string) => void;
  active: boolean;
  onOpenLink?: (url: string) => boolean;
  onOpenFile: (file: ChatFileOpenRequest) => void;
  onOpenCodeReference?: (
    reference: ChatCodeReference,
    scope: ChatCodeReferenceOpenScope,
  ) => void;
  onOpenFileChange?: (file: ChatFileChangeOpenRequest) => void;
  codeReferenceRequest?: ChatCodeReference;
}) {
  const { t } = useTranslation("chat");
  const readOnly = Boolean(readOnlyPublicationId);
  const {
    history,
    accessError,
    messages: native,
    chat,
    inputTriggers,
    privateContinuation,
    privatePendingInputs,
  } = useMainConversationSourceHistory(
    subject,
    workChatId,
    active,
    readOnlyPublicationId,
  );
  useAppSceneTabTitle(tabId, chat?.title?.trim() || t("workRecordTitle"));
  const interactions = useMainConversationInteractions(
    subject,
    workChatId,
    chat,
    active && !readOnly,
  );
  const sourceConversationId =
    history.data?.pages[0]?.conversationId ?? conversationId;
  const [reply, setReply] = useState<ChatReplyReference>();
  if (accessError && reply) setReply(undefined);
  // 正文先提交，下一帧启动输入区，避免当前会话的更新一直推迟编辑器。
  const editable = Boolean(chat && !readOnly);
  const [showComposer, setShowComposer] = useState(false);
  useEffect(() => {
    if (!active || !editable || showComposer) return;
    const frame = requestAnimationFrame(() => setShowComposer(true));
    return () => cancelAnimationFrame(frame);
  }, [active, editable, showComposer]);
  useEffect(() => {
    if (active && editable && (!privateContinuation || !sourceConversationId))
      onLegacySource?.(workChatId);
  }, [
    active,
    editable,
    onLegacySource,
    privateContinuation,
    sourceConversationId,
    workChatId,
  ]);
  // 来源接口对不存在和不可见的工作记录使用同一个 404。
  const unavailable = accessError?.status === 404;
  const historyError = accessError ?? history.error;
  const authorId =
    chat?.wakerId ??
    (unavailable
      ? (sourceWakerId ??
        (subject.subjectType === "waker" ? subject.subjectId : ""))
      : "");
  const author = useQuery({
    ...getWakerOptions({ path: { wakerId: authorId } }),
    enabled: active && Boolean(authorId),
  });
  // 初次输入持有子工单身份。只在来源已授权并读到历史开头后读取这一条工单。
  const firstInput =
    editable && !history.hasNextPage
      ? native.find(
          (message) =>
            message.role === "user" &&
            Boolean(message.id) &&
            !message.inherited,
        )
      : undefined;
  const ticketId =
    firstInput?.actor === "work-ticket" ? firstInput.submissionId : undefined;
  const received = useWorkTicketActivity(
    subject.subjectType,
    ticketId ? subject.subjectId : undefined,
    active && Boolean(ticketId),
    { conversationId: subject.conversationId, ticketId },
  );
  const delegation = conversationAccessError(undefined, received.error)
    ? undefined
    : received.data?.find(
        (row) =>
          row.parentTicketId &&
          row.ticketId === ticketId &&
          row.workChatId === workChatId,
      );
  const senderWakerId = delegation?.senderWakerId;
  const sender = useQuery({
    ...getWakerOptions({ path: { wakerId: senderWakerId ?? "" } }),
    enabled: active && !readOnly && Boolean(senderWakerId),
  });
  const { messages, triggers } = useMemo(() => {
    const pendingSourceInputs = privatePendingInputs?.length
      ? [...(pendingInputs ?? []), ...privatePendingInputs]
      : pendingInputs;
    if (readOnly || !chat || !pendingSourceInputs?.length)
      return { messages: native, triggers: inputTriggers };
    const existing = new Set(native.map((message) => message.id));
    const pending: BotChatMessage[] = [];
    const triggers = new Map(inputTriggers);
    for (const input of pendingSourceInputs) {
      if (
        input.workChatId !== workChatId ||
        !input.sourceMessageId ||
        existing.has(input.sourceMessageId)
      )
        continue;
      existing.add(input.sourceMessageId);
      pending.push({
        id: input.sourceMessageId,
        role: "user",
        content: input.content,
        createdAt: input.createdAt,
        status: input.failureCode ? "failed" : undefined,
        errorCode: input.failureCode,
      });
      if (input.fromMain) {
        triggers.set(input.sourceMessageId, {
          sourceMessageId: input.sourceMessageId,
          publicMessageId: input.id,
          preview: input.content?.trim().split("\n", 1)[0] ?? "",
        });
      }
    }
    return {
      messages: pending.length ? [...native, ...pending] : native,
      triggers,
    };
  }, [
    chat,
    inputTriggers,
    native,
    pendingInputs,
    privatePendingInputs,
    readOnly,
    workChatId,
  ]);
  const last = messages.findLast((message) => !message.question);
  const answeredFailure = history.data?.pages[0]?.answeredFailureExecutionId;
  const executionFailure =
    last?.status === "failed" &&
    (!answeredFailure || last.executionId !== answeredFailure)
      ? last
      : undefined;
  const modelChanges = useMemo(() => {
    if (readOnly || !chat) return [];
    const rows = new Map<number, ChatTimelineEvent>();
    for (const page of history.data?.pages ?? []) {
      for (const change of page.modelChanges ?? []) {
        if (
          change.actor !== "user" ||
          !change.sequence ||
          !change.createdAt ||
          !change.toModel
        )
          continue;
        const actor = t("replyAuthorYou");
        rows.set(change.sequence, {
          id: `model:${change.sequence}`,
          sequence: change.sequence,
          createdAt: change.createdAt,
          content: (
            <div className="type-caption text-content-muted flex items-center gap-3 px-6">
              <span
                aria-hidden="true"
                className="bg-border h-px min-w-4 flex-1"
              />
              <span className="min-w-0 text-center wrap-anywhere">
                {change.fromModel
                  ? t("sourceModelSelected", {
                      actor,
                      before: change.fromModel,
                      after: change.toModel,
                    })
                  : t("sourceModelSelectedInitial", {
                      actor,
                      after: change.toModel,
                    })}
              </span>
              <span
                aria-hidden="true"
                className="bg-border h-px min-w-4 flex-1"
              />
            </div>
          ),
        });
      }
    }
    return [...rows.values()];
  }, [chat, history.data, readOnly, t]);
  // 公开发言的标识由来源历史映射回原执行。权威回合标识允许直接定位旧页。
  const targetExecutionId =
    executionId ??
    (publicMessageId
      ? history.data?.pages
          .flatMap((page) => page.publishedMessages ?? [])
          .find(({ id }) => id === publicMessageId)?.executionId
      : undefined);
  const targetInputId = publicMessageId
    ? [...triggers.values()].find(
        (trigger) => trigger.publicMessageId === publicMessageId,
      )?.sourceMessageId
    : undefined;
  // 冷打开时公开消息和原执行都可能在更早页。以公开身份驱动原有定位翻页，
  // 查到来源页的权威索引后再使用真正的消息身份定位。
  const targetMessageId =
    !targetInputId &&
    targetExecutionId &&
    chat?.activeExecutionId === targetExecutionId &&
    !messages.some(({ id }) => id === targetExecutionId)
      ? undefined
      : (targetInputId ?? targetExecutionId ?? publicMessageId);
  if (unavailable)
    return (
      <ResourceUnavailable
        title={t("sourceUnavailableTitle")}
        description={t("sourceUnavailableDescription")}
        avatar={
          author.data && (
            <StaticAvatar
              name={author.data.name || t("wakerFallback")}
              src={author.data.avatar}
              size="sm"
            />
          )
        }
        action={
          <Button asChild variant="secondary">
            <Link
              replace
              preventScrollReset
              to={mainConversationHref({
                ...conversationAddress(subject),
                messageId: publicMessageId,
              })}
            >
              <ArrowLeft aria-hidden="true" />
              {t("returnToMain")}
            </Link>
          </Button>
        }
      />
    );
  const canReadTrace =
    editable &&
    chat?.id === workChatId &&
    history.data?.pages[0]?.executionTraceAvailable === true;
  if (history.isPending)
    return active ? (
      <div
        className={`mx-auto grid w-full gap-2 py-4 ${chatContentColumnClassName}`}
      >
        <ChatHistoryLoadingState unframed />
      </div>
    ) : null;
  const conversation = (
    <ChatConversation
      {...interactions}
      active={active}
      interactionsInTimeline
      interactionErrorScope={
        active && chat && !readOnly ? `chat:${workChatId}` : undefined
      }
      forkSession={{
        chatId: chat?.id,
        wakerId: chat?.wakerId,
        messages: native,
        enabled: active && !readOnly && history.isSuccess,
        latestExecutionId: history.data?.pages[0]?.forkLatestExecutionId,
      }}
      showHistoricalExecutionFailures={false}
      onReplyToChange={chat && !readOnly ? setReply : undefined}
      messages={messages}
      timelineEvents={modelChanges}
      sourceWork
      presentUserMessage={(message) => {
        if (delegation && isDelegationInput(message, delegation))
          return {
            before: (
              <ReceivedDelegation
                item={delegation}
                sender={sender.data}
                message={message}
                subject={subject}
              />
            ),
          };
        const trigger = message.id && triggers.get(message.id);
        if (trigger)
          return {
            origin: (
              <SourceInputOrigin
                subject={subject}
                publicMessageId={trigger.publicMessageId}
              />
            ),
          };
      }}
      targetMessageId={chat && targetMessageId}
      requestedInteractionId={requestedInteractionId}
      wakerName={author.data?.name || t("wakerFallback")}
      wakerId={chat?.wakerId}
      isRunning={Boolean(chat?.activeExecutionId)}
      historyError={
        historyError
          ? {
              message: localApiErrorMessage(
                historyError,
                t("loadMessagesFailed"),
              ),
              onRetry: () => void history.refetch(),
            }
          : undefined
      }
      fileScopeChatId={readOnly ? undefined : workChatId}
      presentationScopeKey={workChatId}
      linkWorkspaceRoot={chat?.workspaceDirectory}
      linkAdditionalWorkingDirectories={chat?.additionalWorkingDirectories}
      onOpenLink={onOpenLink}
      onOpenFile={
        chat && !readOnly
          ? (file) => onOpenFile({ ...file, sourceChatId: workChatId })
          : undefined
      }
      onOpenCodeReference={
        chat && !readOnly && onOpenCodeReference
          ? (reference) =>
              onOpenCodeReference(reference, {
                sourceChatId: workChatId,
                rootPath: chat.workspaceDirectory,
              })
          : undefined
      }
      onOpenFileChange={
        chat && !readOnly && onOpenFileChange
          ? (file) => onOpenFileChange({ ...file, sourceChatId: workChatId })
          : undefined
      }
      emptyState={
        chat && !historyError ? (
          <p className="type-ui text-content-muted px-6 py-2" role="status">
            {t(chat.activeExecutionId ? "awaitingReply" : "sourceEmptyHistory")}
          </p>
        ) : null
      }
      sendFailure={NO_SEND_FAILURE}
      hasEarlierMessages={history.hasNextPage}
      isLoadingEarlier={history.isFetchingNextPage}
      onLoadEarlier={async () => {
        await history.fetchNextPage({ throwOnError: true });
      }}
      composer={
        showComposer && chat && !readOnly ? (
          <MainConversationComposer
            subject={subject}
            conversationId={sourceConversationId}
            workChatId={workChatId}
            privateContinuation={privateContinuation}
            sourceChat={chat}
            sourceModel={history.data?.pages[0]?.selectedModel}
            executionFailure={executionFailure}
            codeReferenceRequest={codeReferenceRequest}
            reply={reply}
            setReply={setReply}
            ready={Boolean(chat.id)}
            active={active}
          />
        ) : null
      }
    />
  );
  return (
    <OrdinaryConversation
      enabled
      chatId={canReadTrace ? workChatId : undefined}
      defaultSubject={canReadTrace ? subject : undefined}
    >
      {conversation}
    </OrdinaryConversation>
  );
}
