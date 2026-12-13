import {
  conversationKeyParts,
  conversationRequest,
} from "@/shared/lib/main-conversation-navigation";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { getChannelOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  sendMainConversationMessage,
  sendMainConversationSourceMessage,
  setMainConversationSourceModel,
} from "@/shared/api/generated/sdk.gen";
import type { GetMainConversationSourceResponse } from "@/shared/api/generated/types.gen";
import { applicationErrorKey } from "@/shared/api/error-presentation";
import { ApiError } from "@/shared/api/errors";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { refreshQueryFromEvent } from "@/shared/api/use-query-events";
import {
  authorizedSourceChat,
  canProjectConversationReceipt,
  captureConversationCommand,
  conversationAccessError,
  conversationRevokedAt,
  hasConversationCommandAccess,
  mainConversationOptions,
  sourceHistoryOptions,
  sourceScopeOptions,
  conversationSubmissionKey,
  type ConversationSubject,
  type PendingMainConversationInput,
  type PublicMessage,
} from "../api/main-conversation";
import {
  mainConversationInputId,
  mainConversationUserPreview,
  pendingMainConversationMessage,
  type MainConversationSubmission,
} from "../model/main-conversation-submission";
import type {
  BotChatMessage,
  ChatReplyReference,
} from "../runtime/chat-projection";
import {
  useChatQueueStore,
  useScopedComposerSubmissions,
  type ChatCodeReference,
  type QueuedChatPreview,
} from "../runtime/chat-queue-store";
import { chatContentColumnClassName } from "./chat-layout";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { ChatComposerPanel } from "./chat-composer-panel";
import { dismissExecutionFailure } from "./chat-error-card";

type Props = {
  subject: ConversationSubject;
  conversationId?: string;
  queuedMessages?: readonly QueuedChatPreview[];
  reply?: ChatReplyReference;
  defaultConversation?: boolean;
  replyHasTicket?: boolean;
  setReply?: (reply: ChatReplyReference | undefined) => void;
  /** 公开输入引用的原工作，或当前正在查看的工作会话。 */
  replySourceId?: string;
  onManageProjects?: () => void;
  workChatId?: string;
  privateContinuation?: boolean;
  sourceChat?: GetMainConversationSourceResponse["chat"];
  sourceModel?: string;
  executionFailure?: BotChatMessage;
  codeReferenceRequest?: ChatCodeReference;
  active: boolean;
  ready: boolean;
};
const clearNoReply = () => {};

/** 主会话及其来源共用聊天编辑器，按当前视图选择接纳回址。 */
export function MainConversationComposer({
  subject,
  conversationId,
  queuedMessages,
  reply,
  defaultConversation = false,
  replyHasTicket = false,
  setReply = clearNoReply,
  onManageProjects,
  replySourceId,
  workChatId,
  privateContinuation = false,
  sourceChat,
  sourceModel,
  executionFailure,
  codeReferenceRequest,
  active,
  ready,
}: Props) {
  const ordinary = useOrdinaryConversation();
  const client = useQueryClient();
  const [editingSource, setEditingSource] = useState<string>();
  const resourceCatalogRequested = !workChatId || editingSource === workChatId;
  const beginEditing = resourceCatalogRequested
    ? undefined
    : () => setEditingSource(workChatId);
  const [mentionedMember, setMentionedMember] = useState<string>();
  const sourceId = workChatId || replySourceId;
  const source = useQuery({
    ...sourceScopeOptions(subject, sourceId ?? ""),
    enabled: active && Boolean(replySourceId) && !sourceChat && !workChatId,
    staleTime: Infinity,
  });
  const chat = sourceChat ?? source.data;
  const sessionSource = sourceId
    ? authorizedSourceChat(
        sourceId,
        chat,
        sourceChat ? undefined : source.error,
      )
    : undefined;
  const isTeam = subject.subjectType === "team";
  const team = useQuery({
    ...getChannelOptions({ path: { channelId: subject.subjectId } }),
    enabled: active && isTeam,
  });
  const allowMemberMention = isTeam && !workChatId && !defaultConversation;
  const memberWakerId = allowMemberMention ? mentionedMember : undefined;
  const wakerId =
    memberWakerId ||
    chat?.wakerId ||
    (isTeam ? team.data?.channel?.leadWakerId : subject.subjectId) ||
    "";
  const member = team.data?.members?.find((item) => item.waker?.id === wakerId);
  const mainScopeKey = `main:${conversationKeyParts(subject).join(":")}`;
  const scopeKey = workChatId
    ? `source:${workChatId}`
    : defaultConversation
      ? `${mainScopeKey}:default`
      : mainScopeKey;
  const request = conversationRequest(subject);
  const publicOptions = mainConversationOptions(subject, defaultConversation);
  const workOptions = sourceHistoryOptions(subject, workChatId ?? "");
  const { queryKey } = publicOptions;
  const sourceKey = workChatId ? workOptions.queryKey : undefined;
  const publicHistory = useInfiniteQuery({
    ...publicOptions,
    enabled: false,
  }).data;
  const workHistory = useInfiniteQuery({
    ...workOptions,
    enabled: false,
  }).data;
  const revokedAt = Math.max(
    conversationRevokedAt(publicHistory?.pages[0]),
    conversationRevokedAt(workHistory?.pages[0]),
  );
  const queueKey = revokedAt
    ? `composer:${scopeKey}:access:${revokedAt}`
    : `composer:${scopeKey}`;
  const queue = useChatQueueStore();
  const submissions = useScopedComposerSubmissions(queueKey);
  useEffect(() => {
    let active = true;
    async function reconcile() {
      const actualConversationId =
        conversationId ?? publicHistory?.pages[0]?.id;
      for (const { submissionId } of submissions) {
        const id = await mainConversationInputId(
          actualConversationId,
          submissionId,
        );
        if (!active) return;
        const committedInSource = workHistory?.pages.some(({ resources }) =>
          resources?.some(
            (row) => row.role === "user" && row.submissionId === submissionId,
          ),
        );
        const queuedInSource = workHistory?.pages[0]?.pendingInputs?.some(
          (row) => row.id === id,
        );
        const committedInPublic =
          !privateContinuation &&
          publicHistory?.pages.some(({ messages }) =>
            messages?.some(
              (row) =>
                row.role === "user" &&
                row.id === id &&
                (!workChatId || row.sourceChatId === workChatId),
            ),
          );
        const queuedInPublic =
          !privateContinuation &&
          publicHistory?.pages[0]?.pendingInputs?.some(
            (row) =>
              row.id === id && (!workChatId || row.workChatId === workChatId),
          );
        if (
          committedInSource ||
          queuedInSource ||
          committedInPublic ||
          queuedInPublic
        )
          queue.confirmScopedSubmission(queueKey, submissionId);
      }
    }
    if (submissions.length) void reconcile();
    return () => {
      active = false;
    };
  }, [
    conversationId,
    privateContinuation,
    publicHistory,
    queue,
    queueKey,
    submissions,
    workChatId,
    workHistory,
  ]);
  const updateModel = useMutation({
    scope: { id: scopeKey },
    mutationFn: async ({
      chatId,
      model,
    }: {
      chatId: string;
      model: string;
    }) => {
      const { queryKey } = sourceHistoryOptions(subject, chatId);
      const seed = client.getQueryState(queryKey);
      const command = captureConversationCommand(client, queryKey);
      const parentKey = publicOptions.queryKey;
      const parentSeed = client.getQueryState(parentKey);
      const parentCommand = captureConversationCommand(client, parentKey);
      const denied =
        conversationAccessError(
          parentSeed?.data?.pages[0],
          parentSeed?.error,
        ) ?? conversationAccessError(seed?.data?.pages[0], seed?.error);
      if (denied) throw denied;
      const { data } = await setMainConversationSourceModel({
        ...request,
        path: { ...request.path, workChatId: chatId },
        body: { model },
        signal: AbortSignal.timeout(30_000),
        throwOnError: true,
      });
      const { change, selectedModel } = data;
      const currentVersion = client.getQueryState(queryKey)?.dataUpdateCount;
      const parentAuthorized = hasConversationCommandAccess(
        client.getQueryData(parentKey)?.pages[0],
        parentCommand,
      );
      // 保存回执已包含新配置。读回只补齐来源历史，不占用发送入口。
      client.setQueryData(queryKey, (current) => {
        const head = current?.pages[0];
        if (
          !current ||
          !head ||
          !parentAuthorized ||
          !hasConversationCommandAccess(head, command)
        )
          return undefined;
        const changes = head.modelChanges ?? [];
        const sequence = change?.sequence ?? 0;
        const superseded = sequence
          ? (head.latestSequence ?? 0) >= sequence ||
            changes.some((row) => (row.sequence ?? 0) > sequence)
          : currentVersion !== seed?.dataUpdateCount;
        if (superseded && !change) return undefined;
        return {
          ...current,
          pages: [
            {
              ...head,
              selectedModel: superseded
                ? head.selectedModel
                : (selectedModel ?? model),
              modelChanges:
                change && !changes.some((row) => row.sequence === sequence)
                  ? [...changes, change]
                  : changes,
            },
            ...current.pages.slice(1),
          ],
        };
      });
      void refreshQueryFromEvent(client, queryKey).catch(() => {});
    },
  });
  const send = useMutation({
    mutationKey: conversationSubmissionKey(subject, defaultConversation),
    mutationFn: async ({
      request: {
        message,
        submissionId,
        replyId,
        historySourceChatId,
        memberWakerId,
        workspace,
      },
      preview,
      signal,
      publicCommand,
      sourceCommand,
    }: MainConversationSubmission) => {
      signal?.throwIfAborted();
      const publicAccess = client.getQueryState(queryKey);
      const sourceAccess = sourceKey && client.getQueryState(sourceKey);
      const denied =
        conversationAccessError(
          publicAccess?.data?.pages[0],
          publicAccess?.error,
        ) ??
        conversationAccessError(
          sourceAccess?.data?.pages[0],
          sourceAccess?.error,
        );
      if (denied) throw denied;
      let receipt: PublicMessage | undefined;
      let queued: PendingMainConversationInput | undefined;
      try {
        if (workChatId) {
          const response = await sendMainConversationSourceMessage(
            withLocalErrorSurface({
              ...request,
              path: { ...request.path, workChatId },
              ...(historySourceChatId
                ? { query: { ...request.query, switchSession: true } }
                : {}),
              body: { ...message, submissionId, replyToMessageId: replyId },
              signal,
              throwOnError: true,
            }),
          );
          queued = response.data.queuedInput;
          // 来源回执确认原输入，但公开记录的顺序仍由主会话读取提供。
          if (preview?.id && !preview.id.startsWith("submission:"))
            receipt = preview;
        } else {
          const response = await sendMainConversationMessage(
            withLocalErrorSurface({
              ...request,
              body: {
                message,
                submissionId,
                replyToMessageId: replyId,
                ...(memberWakerId ? { memberWakerId } : {}),
                ...(defaultConversation ? { defaultConversation: true } : {}),
                ...(historySourceChatId ? { historySourceChatId } : {}),
                ...workspace,
              },
              signal,
              throwOnError: true,
            }),
          );
          receipt = response.data.message;
          queued = response.data.queuedInput;
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        if (sourceKey && privateContinuation) {
          const pages = client.getQueryData(sourceKey)?.pages;
          if (
            pages?.some(({ resources }) =>
              resources?.some((item) => item.submissionId === submissionId),
            )
          )
            return { historyUpdates: 0 };
          const inputId = await mainConversationInputId(
            conversationId,
            submissionId,
          );
          queued = pages?.[0]?.pendingInputs?.find(
            (input) => input.id === inputId,
          );
        } else {
          const pages = client.getQueryData(queryKey)?.pages;
          const committed = preview?.id
            ? pages
                ?.flatMap((page) => page.messages ?? [])
                .find((row) => row.id === preview.id)
            : undefined;
          if (committed) return { receipt: committed, historyUpdates: 0 };
          queued = pages?.[0]?.pendingInputs?.find(
            (input) => input.id === preview?.id,
          );
        }
        if (!queued) throw error;
      }
      signal?.throwIfAborted();
      const currentSource =
        sourceKey && client.getQueryData(sourceKey)?.pages[0];
      const currentPublic = client.getQueryData(queryKey)?.pages[0];
      const sourceAuthorized =
        !sourceCommand ||
        hasConversationCommandAccess(currentSource, sourceCommand);
      const publicAuthorized = hasConversationCommandAccess(
        currentPublic,
        publicCommand,
      );
      if (!sourceAuthorized || !publicAuthorized) receipt = undefined;
      if (queued) {
        const input = queued;
        if (sourceKey && input.privateSource && sourceCommand) {
          client.setQueryData(sourceKey, (current) => {
            const first = current?.pages[0];
            if (
              !current ||
              !first ||
              !publicAuthorized ||
              !canProjectConversationReceipt(first, sourceCommand) ||
              first.pendingInputs?.some(({ id }) => id === input.id)
            )
              return undefined;
            return {
              ...current,
              pages: [
                {
                  ...first,
                  pendingInputs: [...(first.pendingInputs ?? []), input],
                },
                ...current.pages.slice(1),
              ],
            };
          });
        } else {
          receipt = undefined;
          if (
            sourceAuthorized &&
            canProjectConversationReceipt(currentPublic, publicCommand)
          ) {
            receipt = pendingMainConversationMessage(input, conversationId);
            client.setQueryData(queryKey, (current) => {
              const first = current?.pages[0];
              if (
                !current ||
                !first ||
                !canProjectConversationReceipt(first, publicCommand) ||
                current.pages.some((page) =>
                  page.messages?.some((row) => row.id === input.id),
                ) ||
                first.pendingInputs?.some((row) => row.id === input.id)
              )
                return undefined;
              return {
                ...current,
                pages: [
                  {
                    ...first,
                    pendingInputs: [...(first.pendingInputs ?? []), input],
                  },
                  ...current.pages.slice(1),
                ],
              };
            });
          }
        }
      }
      const historyUpdates =
        client.getQueryState(queryKey)?.dataUpdateCount ?? 0;
      const affectedSource = workChatId ?? queued?.workChatId;
      const refreshKeys = [
        queryKey,
        ...(defaultConversation
          ? [mainConversationOptions(subject).queryKey]
          : []),
        ...(affectedSource
          ? [sourceHistoryOptions(subject, affectedSource).queryKey]
          : []),
      ];
      for (const key of refreshKeys)
        void refreshQueryFromEvent(client, key).catch(() => {});
      return { receipt, historyUpdates };
    },
  });
  return (
    <div
      className={
        ordinary
          ? `ui-th mx-auto w-full shrink-0 px-6 pb-4 ${chatContentColumnClassName}`
          : "shrink-0 px-6 pb-4"
      }
      data-ordinary-column={ordinary || undefined}
      onFocusCapture={beginEditing}
      onPointerDownCapture={beginEditing}
    >
      <ChatComposerPanel
        resourceCatalogRequested={resourceCatalogRequested}
        scopeKey={scopeKey}
        codeReferenceRequest={codeReferenceRequest}
        wakerId={wakerId}
        active={active}
        composerMembers={
          allowMemberMention
            ? team.data?.members?.flatMap(({ waker }) =>
                waker?.id && waker.name
                  ? [
                      {
                        id: waker.id,
                        name: waker.name,
                        avatar: waker.avatar,
                        isLead: waker.id === team.data?.channel?.leadWakerId,
                      },
                    ]
                  : [],
              )
            : undefined
        }
        onMemberMentionChange={
          allowMemberMention ? setMentionedMember : undefined
        }
        defaults={
          member
            ? {
                runtimeId: member.runtimeId,
                accountId: member.accountId,
                model: member.model,
                reasoning: member.reasoning,
                fast: member.fast,
                permissionLevel: member.permissionLevel,
              }
            : chat?.lastRuntimeId
              ? {
                  runtimeId: chat.lastRuntimeId,
                  accountId: chat.lastAccountId,
                  model: sourceModel || chat.lastModel,
                  reasoning: chat.lastReasoning,
                  fast: chat.lastFast,
                  contextWindow: chat.lastContextWindow,
                  permissionLevel: chat.lastPermissionLevel,
                }
              : undefined
        }
        isSendDisabled={
          !ready ||
          !wakerId ||
          Boolean(workChatId && !sessionSource) ||
          updateModel.isPending
        }
        onSourceModelChange={
          workChatId && !isTeam
            ? (model) => updateModel.mutate({ chatId: workChatId, model })
            : undefined
        }
        conversation={{
          submissionQueueKey: queueKey,
          queuedMessages,
          reply,
          setReply,
          source: chat,
          sessionSource,
          executionFailure,
          view: workChatId ? "source" : "main",
          defaultConversation,
          fixedMember: isTeam,
          projectTeamId: isTeam ? subject.subjectId : undefined,
          onManageProjects,
          independentTeam:
            isTeam &&
            Boolean(subject.conversationId) &&
            !workChatId &&
            !defaultConversation,
        }}
        workTicketTransfer={
          active && !workChatId && !defaultConversation && conversationId
            ? {
                origin: { originKind: "main", originId: conversationId },
                replyHasTicket,
                refresh: () =>
                  refreshQueryFromEvent(
                    client,
                    mainConversationOptions(subject).queryKey,
                  ),
              }
            : undefined
        }
        onAccepted={() => {}}
        prepareSubmission={(message, _targetChatId, workspace) => {
          const submissionId = crypto.randomUUID();
          const failureId =
            executionFailure?.executionId || executionFailure?.id;
          const request = {
            message,
            submissionId,
            replyId: reply?.messageId,
            memberWakerId,
            workspace:
              workspace?.type === "project"
                ? { projectId: workspace.projectId }
                : workspace?.type === "folder"
                  ? { workingDirectory: workspace.path }
                  : workspace?.type === "managed"
                    ? { useManagedWorkspace: true }
                    : undefined,
            historySourceChatId: message.startNewSession
              ? sessionSource?.id
              : undefined,
          };
          let receipt:
            "rejected" | "preparation-failed" | "unknown" | undefined;
          return {
            submissionId,
            confirmAccepted: () => {
              if (failureId) dismissExecutionFailure(failureId);
            },
            hasUnconfirmedReceipt: () => receipt === "unknown",
            canReturnToDraft: () => receipt === "preparation-failed",
            confirmRejected: () => !receipt || receipt === "rejected",
            accept: async (userMessage, signal) => {
              const preview =
                userMessage && !privateContinuation
                  ? await mainConversationUserPreview(
                      conversationId,
                      submissionId,
                      userMessage,
                      workChatId,
                      request.replyId,
                      request.memberWakerId,
                    )
                  : undefined;
              signal?.throwIfAborted();
              const markReceiptUnconfirmed = () => {
                receipt = "unknown";
              };
              // 只有已经开始提交的输入在截止后仍需核对原接纳结果。
              signal?.addEventListener("abort", markReceiptUnconfirmed, {
                once: true,
              });
              try {
                await send.mutateAsync({
                  request,
                  preview,
                  signal,
                  publicCommand: captureConversationCommand(client, queryKey),
                  sourceCommand: sourceKey
                    ? captureConversationCommand(client, sourceKey)
                    : undefined,
                });
                signal?.throwIfAborted();
                receipt = undefined;
                return { published: true };
              } catch (error) {
                // 本次准备失败无法证明之前丢失回执的尝试没有接纳。
                if (signal?.aborted || receipt === "unknown") throw error;
                const status =
                  error instanceof ApiError ? error.status : undefined;
                const key =
                  error instanceof ApiError
                    ? applicationErrorKey(error.code)
                    : undefined;
                if (
                  key === "RuntimeSessionPreparationTimeout" ||
                  (status === 500 &&
                    (key === "RuntimeSessionStartFailed" ||
                      key === "RuntimeSessionRestoreFailed"))
                ) {
                  receipt = "preparation-failed";
                } else if (
                  status !== undefined &&
                  status >= 400 &&
                  status < 500 &&
                  status !== 408 &&
                  key !== "CreateRequestInProgress"
                ) {
                  receipt = "rejected";
                } else {
                  receipt = "unknown";
                }
                throw error;
              } finally {
                signal?.removeEventListener("abort", markReceiptUnconfirmed);
              }
            },
          };
        }}
      />
    </div>
  );
}
