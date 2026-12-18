import {
  useInfiniteQuery,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import {
  conversationKeyParts,
  type MainConversationRequestTarget,
} from "@/shared/lib/main-conversation-navigation";
import {
  authorizedSourceChat,
  conversationAccessError,
  conversationRevokedAt,
  mainConversationOptions,
  refreshMainConversationHistory,
  sourceScopeOptions,
  type ConversationSubject,
  type PublicMessage,
} from "../api/main-conversation";
import { useMainConversationDelegations } from "../api/work-ticket-activity";
import {
  pendingMainConversationMessage,
  useMainConversationSubmissions,
} from "../model/main-conversation-submission";
import { mainConversationMessageGroups } from "../model/main-conversation-message-group";
import {
  partnerReplyAuthorId,
  publicMessageProfileId,
} from "../model/main-conversation-message-data";
import { mainConversationQuestionEvents } from "../model/main-conversation-questions";
import { useMainConversationRequestSnapshots } from "../model/use-main-conversation-interactions";
import type {
  BotChatMessage,
  ChatReplyReference,
} from "../runtime/chat-projection";
import type { ChatCodeReference } from "../runtime/chat-queue-store";
import { NO_SEND_FAILURE } from "../runtime/chat-send-failure";
import { OrdinaryConversation } from "../ordinary-conversation/ordinary-conversation";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";
import { chatContentColumnClassName } from "./chat-layout";
import type { ChatFileOpenRequest } from "./chat-attachment";
import { ChatConversation } from "./chat-conversation";
import { useChatHistoryWindow } from "./use-chat-history-window";
import type {
  ChatMessageAuthor,
  ChatTimelineEvent,
  ReplyGroupPosition,
} from "./chat-thread";
import { MainConversationComposer } from "./main-conversation-composer";
import {
  MainConversationDelegations,
  partnerRepliesByMessage,
  useDelegationPartners,
} from "./main-conversation-delegations";
import {
  MainConversationRestartMarker,
  quotePublicMessage,
} from "./main-conversation-message";
import { MainConversationRequests } from "./main-conversation-requests";
import { MainConversationQuestion } from "./main-conversation-question";
import { MainConversationWait } from "./main-conversation-wait";
import { SettledChatQuestion } from "./chat-timeline-interactions";
import type { ChatCodeReferenceOpenScope } from "./use-chat-workspace-bindings";

/** 默认会话读取 Router 记录，消息与操作沿用普通会话。 */
export function MainConversationDefault({
  subject,
  record,
  request,
  active,
  onOpenWork,
  onOpenLink,
  onOpenFile,
  onOpenCodeReference,
}: {
  subject: ConversationSubject;
  record?: PublicMessage;
  request?: MainConversationRequestTarget;
  active: boolean;
  onOpenWork: (workChatId: string) => void;
  onOpenLink?: (url: string) => boolean;
  onOpenFile: (file: ChatFileOpenRequest) => void;
  onOpenCodeReference: (
    reference: ChatCodeReference,
    scope: ChatCodeReferenceOpenScope,
  ) => void;
}) {
  const { t } = useTranslation("chat");
  const { subjectType, subjectId } = subject;
  const client = useQueryClient();
  const [reply, setReply] = useState<ChatReplyReference>();
  const options = useMemo(
    () => mainConversationOptions(subject, true),
    [subject],
  );
  const history = useInfiniteQuery({
    ...options,
    enabled: active,
    retry: false,
  });
  const recordId = record?.id;
  const section = useRef<HTMLElement>(null);
  const canReleaseOlderPages = useChatHistoryWindow(() =>
    active && !reply && !recordId && !request
      ? (section.current?.querySelector<HTMLElement>(
          "[data-chat-scroll-viewport]",
        ) ?? null)
      : null,
  );
  const read = useCallback(
    (queryKey: QueryKey) =>
      queryKey[0] === options.queryKey[0]
        ? refreshMainConversationHistory(
            client,
            options,
            () => recordId,
            canReleaseOlderPages,
          )
        : client.refetchQueries(
            { queryKey, exact: true, type: "active" },
            { cancelRefetch: false },
          ),
    [client, options, recordId, canReleaseOlderPages],
  );
  const actor =
    subjectType === "waker" ? subjectId : record?.sourceWakerId || "";
  const author = useQuery({
    ...getWakerOptions({ path: { wakerId: actor } }),
    enabled: active && Boolean(actor),
  });
  const head = history.data?.pages[0];
  const conversationId = head?.id;
  const accessDenied = conversationAccessError(head, history.error);
  const requestSnapshots = useMainConversationRequestSnapshots(
    subject,
    head?.activeWork,
    active && !accessDenied,
  );
  const historyError = accessDenied ?? history.error;
  if (accessDenied && reply) setReply(undefined);
  const sentDelegations = useMainConversationDelegations(
    subject,
    history.data?.pages ?? [],
    active && !accessDenied,
  );
  const delegationPartners = useDelegationPartners(
    active && !accessDenied && sentDelegations.size > 0,
  );
  const committed = useMemo(() => {
    const byId = new Map<string, PublicMessage>();
    for (const page of history.data?.pages.toReversed() ?? []) {
      for (const row of page.messages ?? []) {
        if (row.id) byId.set(row.id, row);
      }
    }
    for (const row of head?.pendingInputs ?? []) {
      if (row.id && !byId.has(row.id))
        byId.set(row.id, pendingMainConversationMessage(row, conversationId));
    }
    return [...byId.values()];
  }, [history.data, head?.pendingInputs, conversationId]);
  const { messages: visibleRows, pendingMainInputs } =
    useMainConversationSubmissions(
      subject,
      conversationId,
      committed,
      history.hasNextPage,
      client.getQueryState(options.queryKey)?.dataUpdateCount ?? 0,
      conversationRevokedAt(head),
      true,
    );
  const sourceIds = [
    ...new Set(
      visibleRows.flatMap((row) =>
        row.sourceChatId &&
        row.role === "user" &&
        (row.attachments?.length || row.codeReferences?.length)
          ? [row.sourceChatId]
          : [],
      ),
    ),
  ];
  const sourceQueries = sourceIds.map((id) => sourceScopeOptions(subject, id));
  const sourceScopes = useQueries({
    queries: sourceQueries.map((query) => ({
      ...query,
      enabled: active && !accessDenied,
    })),
  });
  useQueryEvents({
    topic: "main-conversations",
    resource: { kind: subjectType, id: subjectId },
    eventTypes: ["main-conversations.changed"],
    queryKeys: [
      options.queryKey,
      ...sourceQueries.map(({ queryKey }) => queryKey),
      ...(head?.activeWork ?? []).flatMap((work) =>
        work.workChatId && (work.waitingApproval || work.waitingElicitation)
          ? [sourceScopeOptions(subject, work.workChatId).queryKey]
          : [],
      ),
    ],
    enabled: active,
    active,
    authority: true,
    observeConnection: false,
    read,
  });
  const alternateAuthorId = (row: PublicMessage) => {
    if (row.role !== "assistant") return;
    const id =
      partnerReplyAuthorId(subject, row) ??
      publicMessageProfileId(subject, row);
    if (id !== actor) return id;
  };
  const alternateAuthors = [
    ...new Set(
      visibleRows.flatMap((row) => {
        const id = alternateAuthorId(row);
        return id ? [id] : [];
      }),
    ),
  ];
  const authorQueries = useQueries({
    queries: alternateAuthors.map((wakerId) => ({
      ...getWakerOptions({ path: { wakerId } }),
      enabled: active && !accessDenied,
    })),
  });
  const authors = new Map(
    alternateAuthors.map((id, index) => [id, authorQueries[index]?.data]),
  );
  const messageAuthors = alternateAuthors.length
    ? Object.fromEntries(
        visibleRows.flatMap((row): [string, ChatMessageAuthor][] => {
          const authorId = alternateAuthorId(row);
          if (!row.id || !authorId) return [];
          const profile = authors.get(authorId);
          return [
            [
              row.id,
              {
                wakerId: authorId,
                name: profile?.name || t("wakerFallback"),
                avatar: profile ? profile.avatar : null,
                displayAsPrefix: subjectType === "waker",
              },
            ],
          ];
        }),
      )
    : undefined;
  const messages = useMemo(() => {
    const byId = new Map(visibleRows.map((row) => [row.id, row]));
    return visibleRows.flatMap((row): BotChatMessage[] => {
      if (!row.id || (row.role !== "user" && row.role !== "assistant"))
        return [];
      const content =
        row.role === "user" ? (row.inputContent ?? row.content) : row.content;
      const target = row.replyToMessageId
        ? byId.get(row.replyToMessageId)
        : undefined;
      const replyTo =
        row.replyToMessageId && (row.role === "user" || row.quoteReply)
          ? ((target && quotePublicMessage(target)) ?? {
              messageId: row.replyToMessageId,
              role: row.role === "user" ? "assistant" : "user",
              preview: "",
            })
          : undefined;
      const message: BotChatMessage = {
        id: row.id,
        role: row.role,
        content,
        status: row.failureCode ? "failed" : "completed",
        errorCode: row.failureCode,
        sourceChatId: row.sourceChatId,
        createdAt: row.createdAt,
        createdSequence: row.sequence,
        replyTo,
        automaticTaskReceipts: row.automaticTaskReceipts,
        attachments: row.attachments,
        codeReferences: row.codeReferences,
        attachmentOnly: row.attachmentOnly,
        codeReferenceOnly: row.codeReferenceOnly,
        displayParts:
          row.role === "assistant" && content
            ? [{ id: `${row.id}:text`, type: "text", text: content }]
            : undefined,
      };
      return [message];
    });
  }, [visibleRows]);
  const awaiting = new Set(pendingMainInputs);
  for (const input of head?.pendingInputs ?? []) {
    if (input.id && !input.failureCode) awaiting.add(input.id);
  }
  const {
    rows: grouped,
    trailingWork,
    trailingWaits,
  } = mainConversationMessageGroups(
    visibleRows,
    head?.activeWork,
    awaiting,
    subjectType === "waker"
      ? { waitingInputIds: head?.waitingReplyInputIds }
      : undefined,
    { ordinary: true },
  );
  const requestAnchor = request
    ? head?.activeWork?.find((work) => work.workChatId === request.workChatId)
        ?.inputMessageId
    : undefined;
  const unloadedRequestAnchor =
    requestAnchor &&
    history.hasNextPage &&
    !messages.some(({ id }) => id === requestAnchor)
      ? requestAnchor
      : undefined;
  const replyGroupPositions = new Map<string, ReplyGroupPosition>();
  for (const [index, { row, continued, timeDivider }] of grouped.entries()) {
    if (!row.id || !continued || timeDivider) continue;
    const previousId = grouped[index - 1]?.row.id;
    if (!previousId) continue;
    if (!replyGroupPositions.has(previousId))
      replyGroupPositions.set(previousId, "first");
    replyGroupPositions.set(row.id, "continuation");
  }
  const timeline: ChatTimelineEvent[] = [];
  if (active && !accessDenied) {
    const partnerReplies = partnerRepliesByMessage({
      entries: sentDelegations,
      subject,
      partners: delegationPartners,
      profiles: authors,
      rows: grouped,
    });
    if (subjectType === "team") {
      for (const { question, ...event } of mainConversationQuestionEvents(
        history.data?.pages ?? [],
        visibleRows.filter((row) => row.role !== "assignment"),
      )) {
        timeline.push({
          ...event,
          content: (
            <MainConversationQuestion
              subject={subject}
              question={question}
              snapshot={requestSnapshots.get(question.workChatId ?? "")}
              active={active}
              openSource={onOpenWork}
            />
          ),
        });
      }
    }
    for (const { row, work, waitingWork, awaitingReply } of grouped) {
      if (!row.id) continue;
      if (row.role === "contextReset") {
        timeline.push({
          id: row.id,
          createdAt: row.createdAt ?? 0,
          sequence: row.sequence,
          content: <MainConversationRestartMarker row={row} />,
        });
        continue;
      }
      const delegations = sentDelegations.get(row.id);
      if (delegations?.length) {
        timeline.push({
          id: `delegations:${row.id}`,
          afterMessageId: row.id,
          createdAt: row.createdAt ?? 0,
          content: (
            <OrdinaryConversationContext value={null}>
              <MainConversationDelegations
                entries={delegations}
                partners={delegationPartners}
                subject={subject}
                active={active}
              />
            </OrdinaryConversationContext>
          ),
        });
      }
      for (const event of partnerReplies.get(row.id) ?? []) {
        timeline.push({
          ...event,
          content: (
            <OrdinaryConversationContext value={null}>
              {event.content}
            </OrdinaryConversationContext>
          ),
        });
      }
      for (const question of row.questions ?? []) {
        timeline.push({
          id: `question:${row.id}:${question.elicitationId}`,
          afterMessageId: row.id,
          createdAt: row.createdAt ?? 0,
          content: <SettledChatQuestion question={question} />,
        });
      }
      if (work) {
        timeline.push({
          id: `work:${work.workChatId}:${work.executionId}`,
          afterMessageId: row.id,
          createdAt: row.createdAt ?? 0,
          content: (
            <MainConversationRequests
              subject={subject}
              active={active}
              work={work}
              snapshot={requestSnapshots.get(work.workChatId ?? "")}
              continued={row.role === "assistant"}
              openSource={onOpenWork}
              requestedInteractionId={
                work.workChatId === request?.workChatId
                  ? request?.requestId
                  : undefined
              }
              settledQuestions={
                grouped.find(({ row }) => row.id === work.inputMessageId)?.row
                  .questions
              }
            />
          ),
        });
      } else if (awaitingReply) {
        timeline.push({
          id: `wait:${row.id}`,
          afterMessageId: row.id,
          createdAt: row.createdAt ?? 0,
          content: (
            <MainConversationWait
              subject={subject}
              work={waitingWork}
              memberWakerId={row.memberWakerId}
              openSource={onOpenWork}
            />
          ),
        });
      }
    }
    for (const work of trailingWork) {
      timeline.push({
        id: `work:${work.workChatId}:${work.executionId}`,
        createdAt: Number.MAX_SAFE_INTEGER,
        content: (
          <MainConversationRequests
            subject={subject}
            active={active}
            work={work}
            snapshot={requestSnapshots.get(work.workChatId ?? "")}
            openSource={onOpenWork}
            requestedInteractionId={
              work.workChatId === request?.workChatId
                ? request?.requestId
                : undefined
            }
          />
        ),
      });
    }
    for (const work of trailingWaits) {
      timeline.push({
        id: `wait:${work.inputMessageId}`,
        createdAt: Number.MAX_SAFE_INTEGER,
        content: (
          <MainConversationWait
            subject={subject}
            work={work}
            openSource={onOpenWork}
          />
        ),
      });
    }
  }
  const latestInput = messages.findLast((message) => message.role === "user");
  return (
    <section
      ref={section}
      aria-label={t("defaultConversationTitle")}
      className={active ? "flex min-h-0 flex-1 flex-col" : "hidden"}
      hidden={!active}
    >
      <OrdinaryConversation enabled defaultSubject={subject}>
        <ChatConversation
          active={active}
          messages={active && !accessDenied ? messages : []}
          timelineEvents={accessDenied ? [] : timeline}
          replyGroupPositions={replyGroupPositions}
          onReplyToChange={accessDenied ? undefined : setReply}
          targetMessageId={
            active && !accessDenied
              ? unloadedRequestAnchor || record?.replyToMessageId || recordId
              : undefined
          }
          requestedInteractionId={request?.requestId}
          requestedInteractionScope={request?.workChatId}
          presentationScopeKey={`main:${conversationKeyParts(subject).join(":")}:default`}
          wakerId={actor}
          wakerName={author.data?.name || t("wakerFallback")}
          messageAuthors={messageAuthors}
          presentUserMessage={(message) => {
            if (!message.sourceChatId) return;
            const query = sourceScopes[sourceIds.indexOf(message.sourceChatId)];
            const scope = authorizedSourceChat(
              message.sourceChatId,
              query?.data,
              query?.error,
            );
            if (!scope?.id) return;
            const sourceChatId = scope.id;
            const rootPath = scope.workspaceDirectory;
            return {
              onOpenFile: (file) => onOpenFile({ ...file, sourceChatId }),
              onOpenCodeReference: (reference) =>
                onOpenCodeReference(reference, { sourceChatId, rootPath }),
            };
          }}
          onOpenLink={onOpenLink}
          isHistoryLoading={history.isPending}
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
          emptyState={null}
          sendFailure={NO_SEND_FAILURE}
          hasEarlierMessages={!accessDenied && history.hasNextPage}
          isLoadingEarlier={history.isFetchingNextPage}
          onLoadEarlier={async () => {
            await history.fetchNextPage({
              cancelRefetch: false,
              throwOnError: true,
            });
          }}
          composer={
            !accessDenied && (
              <div
                className={`mx-auto w-full shrink-0 ${chatContentColumnClassName}`}
              >
                <MainConversationComposer
                  subject={subject}
                  conversationId={conversationId}
                  defaultConversation
                  reply={accessDenied ? undefined : reply}
                  setReply={setReply}
                  executionFailure={
                    latestInput?.status === "failed" ? latestInput : undefined
                  }
                  ready
                  active={active}
                />
              </div>
            )
          }
        />
      </OrdinaryConversation>
    </section>
  );
}
