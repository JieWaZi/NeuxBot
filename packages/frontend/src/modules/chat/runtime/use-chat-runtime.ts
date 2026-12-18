import { ApiError } from "@/shared/api/errors";
import { applicationErrorKey } from "@/shared/api/error-presentation";
import {
  reportErrorNotice,
  apiErrorNoticePresentation,
  clearErrorNoticeActions,
  dismissErrorNotice,
  captureErrorNoticeRecovery,
  resolveErrorNoticeRecovery,
} from "@/shared/api/error-notices";
import { i18n } from "@/shared/i18n";
import { waitForAbortable } from "@/shared/lib/wait-for-abortable";
import {
  useExternalStoreRuntime,
  type AppendMessage,
  type AssistantRuntime,
  type ExternalThreadQueueAdapter,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  applyChatEvent,
  isTerminalEvent,
  latestContextMetrics,
  mergeAuthoritativeMessages,
  uncommittedChatMessages,
  type BotChatMessage,
  type ChatMessageVisibility,
  type ChatMessageSource,
  type ChatPendingElicitation,
  type ChatRunMetrics,
} from "./chat-projection";
import {
  attachmentPathsOf,
  chatAttachmentAdapter,
  fileForFreshSubmission,
  pathFile,
  renewReplyAttachments,
  type BotPathFile,
} from "./chat-attachment-adapter";
import {
  isQueuedDraft,
  useChatHandoff,
  useChatQueueEntries,
  useChatQueueStore,
  useScopedComposerSubmissions,
  type ChatSendSelection,
  type ChatSendSnapshot as SendSnapshot,
  type ChatComposerQueue,
  type QueueDraftEditor,
  type QueuedChatEntry,
  type QueuedChatSteering,
  type PreparedChatSubmission,
  type ChatSubmissionPreparer,
  type ScopedChatReplyRetry,
  type ScopedComposerSubmission,
} from "./chat-queue-store";
import {
  classifyChatSendFailure,
  sendFailureDisplayText,
  NO_SEND_FAILURE,
  type ChatSendFailure,
} from "./chat-send-failure";
import { createChatEventBatcher } from "./chat-event-batcher";
import { ChatLiveTracker } from "./chat-live";
import type {
  ChatInvocation,
  ChatScopeKey,
} from "../model/conversation-identity";
import {
  subscribeChat,
  type ChatEvent,
  type StreamState,
} from "@/shared/api/events";

function overlayMatchesScope(
  overlayChatId: string | undefined,
  optionsChatId: string | undefined,
  messages: readonly BotChatMessage[],
): boolean {
  if (overlayChatId === optionsChatId) return true;
  return !optionsChatId && overlayChatId !== undefined && messages.length > 0;
}
import type {
  GithubComJieWaZiNeuxBotServerRepositoriesModelsPendingApproval as PendingApproval,
  GithubComJieWaZiNeuxBotServerServicesExecutionAcceptedExecution as MessageResult,
} from "@/shared/api/generated/types.gen";

/** assistant-ui 仅承担输入适配，消息正文由领域消息直接渲染。 */
const COMPOSER_MESSAGES: readonly ThreadMessageLike[] = [];
const convertComposerMessage = (message: ThreadMessageLike) => message;

export type { PreparedChatSubmission } from "./chat-queue-store";

type ChatCancellationTarget =
  | { executionId: string; submissionId?: never }
  | { executionId?: never; submissionId: string };

type ChatRuntimeOptions = {
  conversationKey: ChatScopeKey;
  queueKey: string;
  /** 隐藏 Scene 暂停临时队列出队，已开始的执行继续运行。 */
  queueActive?: boolean;
  chatId?: string;
  messageSource: ChatMessageSource;
  activeExecutionId?: string;
  /** Chat 摘要确认的最近一次执行终态，只清理对应执行。 */
  lastEndedExecutionId?: string;
  /** Chat 摘要覆盖执行和待办的权威日志游标，与消息历史分别对账。 */
  initialInteractionSequence?: number;
  initialPendingApprovals?: PendingApproval[];
  initialPendingElicitations?: ChatPendingElicitation[];
  isLoading: boolean;
  isSendDisabled: boolean;
  /** 单轮输入等当前执行结算后才接纳下一条。 */
  singleSubmission?: boolean;
  /** 主会话可独立核对原输入，单条待确认回执不占其他发送。 */
  scopedSubmissions?: boolean;
  /** 新输入可在上一条的回执到达前直接提交。 */
  allowConcurrentSubmissions?: boolean;
  serverManagedQueue?: boolean;
  allowSteering?: boolean;
  messageVisibility?: ChatMessageVisibility;
  attachmentOnlyText: string;
  referenceOnlyText?: string;
  incompleteErrorText: string;
  selection: ChatSendSelection;
  onMessageAccepted?: () => void;
  onMessageRejected?: (selection: ChatSendSelection, mode?: "edit") => void;
  captureDraft?: (message: AppendMessage) => QueuedChatEntry["settleDraft"];
  captureReplyDraft?: () => QueuedChatEntry["replyDraft"];
  onApprovalRequested?: (approval: PendingApproval) => void;
  prepareSubmission: ChatSubmissionPreparer;
  cancel: (target?: ChatCancellationTarget) => Promise<void>;
  onSettled?: (
    result: MessageResult,
    invocation: ChatInvocation & { current: boolean },
  ) => void;
  onStarted: (result: MessageResult, invocation: ChatInvocation) => void;
  onTerminal: () => void;
};

type ChatRuntimeResult = {
  messages: readonly BotChatMessage[];
  runtime: AssistantRuntime;
  streamState: StreamState;
  isRunning: boolean;
  hasLocalSubmission: boolean;
  activeExecutionId?: string;
  hasVisibleMessages: boolean;
  sendFailure: ChatSendFailure;
  retryFirstSubmission?: () => void;
  editFirstSubmission?: () => void;
  scopedRecovery: ReadonlyArray<{
    id: string;
    text: string;
    failure: ChatSendFailure;
    retry: () => void;
    edit?: () => void;
  }>;
  contextMetrics?: ChatRunMetrics;
  localQueue: ChatComposerQueue;
  pendingApprovals: PendingApproval[];
  pendingElicitations: ChatPendingElicitation[];
};

type FirstSubmissionRecovery = {
  prepared: PreparedChatSubmission;
  message: AppendMessage;
  snapshot: SendSnapshot;
};

type ChatSendAttempt = {
  queueKey: string;
  submission: PreparedChatSubmission;
  stop: AbortController;
};

type ExecutionRequest<T> = T & { executionId: string };

type RequestOverlay<T> = {
  chatId?: string;
  added: ExecutionRequest<T>[];
  resolvedIds: string[];
};

function removeFinishedRequests<T>(
  overlay: RequestOverlay<T>,
  chatId: string | undefined,
  finished: ReadonlySet<string>,
): RequestOverlay<T> {
  if (overlay.chatId !== chatId || finished.size === 0) return overlay;
  const added = overlay.added.filter(
    ({ executionId }) => !finished.has(executionId),
  );
  return added.length === overlay.added.length
    ? overlay
    : { ...overlay, added };
}

async function waitForSubmission(
  attempt: ChatSendAttempt,
  message: BotChatMessage,
  scoped: boolean,
) {
  const signal = AbortSignal.any([
    attempt.stop.signal,
    AbortSignal.timeout(scoped ? 30_000 : 120_000),
  ]);
  return waitForAbortable(signal, () =>
    attempt.submission.accept(message, signal),
  );
}

function textOf(message: AppendMessage): string {
  const text = message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
  return text.trim() ? text : "";
}

function optimisticID(role: "user" | "assistant"): string {
  return `optimistic:${role}:${crypto.randomUUID()}`;
}

function promptOf(message: AppendMessage): string {
  const text = textOf(message);
  if (text) return text;
  const names = (message.attachments ?? []).map(
    (attachment) => attachment.name,
  );
  return names.join("、");
}

function canSteerSelection(selection: ChatSendSelection) {
  return (
    !selection.deferReplySteering &&
    !selection.replyTo &&
    !selection.workflow &&
    !selection.attachmentOnly &&
    !selection.codeReferenceOnly &&
    !selection.skillIds?.length &&
    !selection.pluginIds?.length &&
    !selection.connectorIds?.length &&
    !selection.codeReferences?.length
  );
}

function canSteerQueuedMessage(
  message: AppendMessage,
  selection: ChatSendSelection,
) {
  return Boolean(
    textOf(message) &&
    !message.attachments?.length &&
    canSteerSelection(selection),
  );
}

function optimisticAttachmentsOf(message: AppendMessage) {
  return (message.attachments ?? []).flatMap((attachment) =>
    (attachment.content ?? []).flatMap((part) => {
      if (part.type !== "file") return [];
      return [
        {
          name: attachment.name,
          path: part.data,
          mediaType: part.mimeType,
          managed: false,
        },
      ];
    }),
  );
}

function mergeLocalMessages(
  first: readonly BotChatMessage[],
  second: readonly BotChatMessage[],
): BotChatMessage[] {
  const merged = [...first];
  const indexByID = new Map(
    merged.flatMap((message, index) =>
      message.id ? [[message.id, index]] : [],
    ),
  );

  for (const message of second) {
    const index = message.id ? indexByID.get(message.id) : undefined;
    if (index === undefined) {
      if (message.id) indexByID.set(message.id, merged.length);
      merged.push(message);
      continue;
    }
    merged[index] = message;
  }

  return merged;
}

export function useChatRuntime(options: ChatRuntimeOptions): ChatRuntimeResult {
  const history = options.messageSource.snapshot;
  const sourceRef = useRef(options.messageSource);
  useLayoutEffect(() => {
    sourceRef.current = options.messageSource;
  }, [options.messageSource]);
  const queueKey = options.queueKey;
  const queueStore = useChatQueueStore();
  const queueEditorRef = useRef<QueueDraftEditor | null>(null);
  const scopedSubmissions = options.scopedSubmissions;
  const scopedInputs = useScopedComposerSubmissions(queueKey);
  const serverManagedQueue = options.serverManagedQueue;
  const cancel = options.cancel;
  const prepareSubmission = options.prepareSubmission;
  const onStarted = options.onStarted;
  const onSettled = options.onSettled;
  const attachmentOnlyText = options.attachmentOnlyText;
  const referenceOnlyText = options.referenceOnlyText;
  const [overlay, setOverlay] = useState<{
    chatId?: string;
    messages: BotChatMessage[];
  }>({ chatId: options.chatId, messages: [] });
  const [sending, setSending] = useState<ChatSendAttempt>();
  // 保留最近一次输入命令的所有权，HTTP 结算后其延迟回调也不能接管后续输入。
  const currentSubmissionRef = useRef<PreparedChatSubmission | undefined>(
    undefined,
  );
  const recoveryRef = useRef<FirstSubmissionRecovery | undefined>(undefined);
  const [firstSubmissionRecovery, setFirstSubmissionRecovery] =
    useState<FirstSubmissionRecovery>();
  const [sendFailure, setSendFailure] = useState<{
    chatId?: string;
    value: ChatSendFailure;
    noticeId?: string;
  }>({ chatId: options.chatId, value: NO_SEND_FAILURE });
  // 这里只保存等待接纳确认的原输入及其本地错误身份。
  const pendingSubmissionsRef = useRef(
    new Map<
      string,
      {
        submission: PreparedChatSubmission;
        settleDraft?: SendSnapshot["settleDraft"];
        noticeId?: string;
      }
    >(),
  );
  const confirmSubmission = useCallback(
    (submissionId: string | undefined) => {
      if (!submissionId) return;
      queueStore.confirmTeamReply(queueKey, submissionId);
      const pending = pendingSubmissionsRef.current.get(submissionId);
      if (!pending) return;
      pendingSubmissionsRef.current.delete(submissionId);
      pending.submission.confirmAccepted?.();
      pending.settleDraft?.(false);
      if (recoveryRef.current?.prepared === pending.submission) {
        recoveryRef.current = undefined;
        setFirstSubmissionRecovery(undefined);
      }
      const { noticeId } = pending;
      if (noticeId) {
        dismissErrorNotice(noticeId);
        setSendFailure((current) =>
          current.noticeId === noticeId
            ? { chatId: current.chatId, value: NO_SEND_FAILURE }
            : current,
        );
      }
    },
    [queueKey, queueStore],
  );
  useLayoutEffect(() => {
    for (const message of history.messages)
      confirmSubmission(message.submissionId);
  }, [confirmSubmission, history.messages]);
  const [streamState, setStreamState] = useState<StreamState>("closed");
  const [streamRecoveryGeneration, setStreamRecoveryGeneration] = useState(0);
  const [approvalOverlay, setApprovalOverlay] = useState<
    RequestOverlay<PendingApproval>
  >({
    chatId: options.chatId,
    added: [],
    resolvedIds: [],
  });
  const [elicitationOverlay, setElicitationOverlay] = useState<
    RequestOverlay<ChatPendingElicitation>
  >({
    chatId: options.chatId,
    added: [],
    resolvedIds: [],
  });
  const queuedEntries = useChatQueueEntries(queueKey);
  const handoffMessages = useChatHandoff(options.chatId);
  const overlayRef = useRef(overlay);
  const handoffMessagesRef = useRef(handoffMessages);
  const cursorRef = useRef({
    chatId: options.chatId,
    sequence: history.latestSequence,
  });
  const runningRef = useRef(false);
  const runningByQueueRef = useRef<Record<string, boolean>>({});
  const terminalRef = useRef(options.onTerminal);
  const messageAcceptedRef = useRef(options.onMessageAccepted);
  const messageRejectedRef = useRef(options.onMessageRejected);
  const approvalRequestedRef = useRef(options.onApprovalRequested);
  const notifiedApprovalIDsRef = useRef(new Set<string>());
  const interactionPendingRef = useRef(
    Boolean(
      options.initialPendingApprovals?.length ||
      options.initialPendingElicitations?.length,
    ),
  );
  const runtimeRef = useRef<AssistantRuntime | null>(null);
  const mountedRef = useRef(false);
  const observedChatKeyRef = useRef(options.conversationKey);
  useLayoutEffect(() => {
    observedChatKeyRef.current = options.conversationKey;
  }, [options.conversationKey]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    overlayRef.current = overlay;
  }, [overlay]);
  useEffect(() => {
    handoffMessagesRef.current = handoffMessages;
  }, [handoffMessages]);
  const messages = useMemo(() => {
    const overlayMessages = overlayMatchesScope(
      overlay.chatId,
      options.chatId,
      overlay.messages,
    )
      ? overlay.messages
      : [];
    const localMessages = mergeLocalMessages(handoffMessages, overlayMessages);
    const merged = mergeAuthoritativeMessages(localMessages, history.messages);
    const pendingSteerInputs = new Set(
      queuedEntries.flatMap(({ steering }) =>
        steering?.state === "sending" || steering?.state === "uncertain"
          ? [steering.prepared.submissionId]
          : [],
      ),
    );
    if (pendingSteerInputs.size === 0) return merged;
    // 收到回执前保留队列项，交接中的原回合暂不显示为单独的取消。
    const pendingExecution = queuedEntries.find(
      ({ steering }) => steering?.state === "sending",
    )?.steering;
    return merged
      .filter(
        (message) =>
          message.role !== "user" ||
          !message.submissionId ||
          !pendingSteerInputs.has(message.submissionId),
      )
      .map((message) =>
        pendingExecution?.state === "sending" &&
        message.role === "assistant" &&
        message.status === "canceled" &&
        message.executionId === pendingExecution.executionId
          ? { ...message, steerPending: true }
          : message,
      );
  }, [
    handoffMessages,
    options.chatId,
    history.messages,
    overlay,
    queuedEntries,
  ]);
  const finishedExecutions = useMemo(() => {
    const finished = new Set<string>();
    if (options.lastEndedExecutionId)
      finished.add(options.lastEndedExecutionId);
    for (const message of messages) {
      if (
        message.role === "assistant" &&
        !message.question &&
        !message.optimistic &&
        message.executionId &&
        ["completed", "failed", "canceled"].includes(message.status ?? "")
      ) {
        finished.add(message.executionId);
      }
    }
    return finished;
  }, [messages, options.lastEndedExecutionId]);
  const finishedExecutionsRef = useRef(finishedExecutions);
  useLayoutEffect(() => {
    finishedExecutionsRef.current = finishedExecutions;
  }, [finishedExecutions]);
  useEffect(() => {
    setApprovalOverlay((current) =>
      removeFinishedRequests(current, options.chatId, finishedExecutions),
    );
    setElicitationOverlay((current) =>
      removeFinishedRequests(current, options.chatId, finishedExecutions),
    );
  }, [finishedExecutions, options.chatId]);
  const summaryExecutionEnded = Boolean(
    options.activeExecutionId &&
    finishedExecutions.has(options.activeExecutionId),
  );

  const pendingApprovals = useMemo(() => {
    const overlay =
      approvalOverlay.chatId === options.chatId
        ? approvalOverlay
        : { added: [], resolvedIds: [] };
    const resolved = new Set(overlay.resolvedIds);
    const approvals = new Map<string, PendingApproval>();
    // 摘要中的审批全部属于它声明的活动执行。精确终态足以让该批旧请求失效。
    const fromSummary = summaryExecutionEnded
      ? []
      : (options.initialPendingApprovals ?? []);
    for (const approval of fromSummary) {
      if (approval.approvalId && !resolved.has(approval.approvalId)) {
        approvals.set(approval.approvalId, approval);
      }
    }
    for (const approval of overlay.added) {
      if (
        approval.approvalId &&
        !resolved.has(approval.approvalId) &&
        !finishedExecutions.has(approval.executionId) &&
        (approval.requestedSequence ?? 0) >
          (options.initialInteractionSequence ?? 0)
      ) {
        approvals.set(approval.approvalId, approval);
      }
    }
    return [...approvals.values()];
  }, [
    approvalOverlay,
    finishedExecutions,
    options.chatId,
    options.initialPendingApprovals,
    options.initialInteractionSequence,
    summaryExecutionEnded,
  ]);

  const pendingElicitations = useMemo(() => {
    const overlay =
      elicitationOverlay.chatId === options.chatId
        ? elicitationOverlay
        : { added: [], resolvedIds: [] };
    const resolved = new Set(overlay.resolvedIds);
    for (const message of messages) {
      const question = message.question;
      if (question?.elicitationId && question.result)
        resolved.add(question.elicitationId);
    }
    const elicitations = new Map<string, ChatPendingElicitation>();
    const interactionSequence = options.initialInteractionSequence ?? 0;
    const fromSummary = summaryExecutionEnded
      ? []
      : (options.initialPendingElicitations ?? []);
    for (const elicitation of fromSummary) {
      if (
        elicitation.elicitationId &&
        !resolved.has(elicitation.elicitationId)
      ) {
        elicitations.set(elicitation.elicitationId, elicitation);
      }
    }
    for (const elicitation of overlay.added) {
      if (
        elicitation.elicitationId &&
        !resolved.has(elicitation.elicitationId) &&
        !finishedExecutions.has(elicitation.executionId) &&
        (elicitation.requestedSequence ?? 0) > interactionSequence
      ) {
        elicitations.set(elicitation.elicitationId, elicitation);
      }
    }
    // 初始 SSE 游标可能已覆盖新提问。只用比详情更新的已提交历史补齐该竞态。
    for (const message of history.messages) {
      const question = message.question;
      const id = question?.elicitationId;
      const sequence = message.createdSequence ?? 0;
      if (
        id &&
        !question.result &&
        message.executionId &&
        !finishedExecutions.has(message.executionId) &&
        !resolved.has(id) &&
        !elicitations.has(id) &&
        sequence > interactionSequence
      ) {
        elicitations.set(id, {
          ...question,
          requestedAt: message.createdAt,
          requestedSequence: sequence,
        });
      }
    }
    return [...elicitations.values()].sort(
      (left, right) =>
        (left.requestedSequence ?? 0) - (right.requestedSequence ?? 0),
    );
  }, [
    elicitationOverlay,
    finishedExecutions,
    history.messages,
    messages,
    options.chatId,
    options.initialPendingElicitations,
    options.initialInteractionSequence,
    summaryExecutionEnded,
  ]);
  const hasPendingInteraction =
    pendingApprovals.length > 0 || pendingElicitations.length > 0;
  useLayoutEffect(() => {
    interactionPendingRef.current =
      pendingApprovals.length > 0 || pendingElicitations.length > 0;
  }, [pendingApprovals, pendingElicitations]);

  const pendingSubmission =
    sending?.queueKey === options.queueKey &&
    (!scopedSubmissions ||
      scopedInputs.some(({ prepared }) => prepared === sending.submission)) &&
    !messages.some(
      (message) =>
        sending.submission?.submissionId &&
        message.submissionId === sending.submission.submissionId &&
        message.role === "assistant" &&
        ["completed", "failed", "canceled"].includes(message.status ?? ""),
    )
      ? sending
      : undefined;
  // 摘要游标已覆盖的回合只按同一快照中的活动执行占位。
  const summarySequence = options.lastEndedExecutionId
    ? options.initialInteractionSequence
    : undefined;
  const runningAssistant = messages.findLast((message) => {
    const createdSequence = message.createdSequence ?? message.revision;
    const coveredBySummary =
      summarySequence !== undefined &&
      createdSequence !== undefined &&
      createdSequence > 0 &&
      createdSequence <= summarySequence &&
      message.executionId !== options.activeExecutionId;
    return (
      message.role === "assistant" &&
      !message.question &&
      (!scopedSubmissions || !message.optimistic) &&
      (!message.executionId ||
        (!finishedExecutions.has(message.executionId) && !coveredBySummary)) &&
      ["pending", "running"].includes(message.status ?? "")
    );
  });
  const activeExecutionId = summaryExecutionEnded
    ? undefined
    : options.activeExecutionId;
  const isRunning = Boolean(
    pendingSubmission ||
    (scopedSubmissions && scopedInputs.some((input) => input.pending)) ||
    runningAssistant ||
    activeExecutionId,
  );
  const cancelExecutionId =
    runningAssistant?.executionId ??
    (runningAssistant?.optimistic ? undefined : activeExecutionId);
  const canSteerActiveExecution = options.allowSteering;
  const cancelSubmissionId =
    runningAssistant?.submissionId ??
    pendingSubmission?.submission?.submissionId;
  const pendingCancel = pendingSubmission?.submission?.cancel;
  const teamPendingSubmissionId = options.serverManagedQueue
    ? pendingSubmission?.submission?.submissionId
    : undefined;
  const cancelCurrent = useCallback(async () => {
    if (pendingSubmission && !scopedSubmissions) {
      const { submission, stop } = pendingSubmission;
      if (submission.cancel) await submission.cancel();
      else if (options.chatId && submission.submissionId)
        await cancel({ submissionId: submission.submissionId });
      else if (cancelExecutionId)
        await cancel({ executionId: cancelExecutionId });
      else {
        // 未知 Chat 的领域首发只能停止本次等待，保留原输入的接纳不确定状态。
        stop.abort(new ApiError(i18n.t("chat:sendReceiptWaitStopped")));
        return;
      }
      stop.abort(new ApiError("", "OperationCanceled", 408));
      return;
    }
    if (pendingCancel) return pendingCancel();
    if (teamPendingSubmissionId)
      return cancel({ submissionId: teamPendingSubmissionId });
    if (cancelExecutionId) return cancel({ executionId: cancelExecutionId });
    if (cancelSubmissionId) return cancel({ submissionId: cancelSubmissionId });
    return cancel();
  }, [
    cancel,
    cancelExecutionId,
    cancelSubmissionId,
    pendingCancel,
    pendingSubmission,
    teamPendingSubmissionId,
    scopedSubmissions,
    options.chatId,
  ]);
  const reconcileHistory = useCallback(() => {
    void sourceRef.current.reconcile().catch(() => {});
  }, []);
  const hasScopedDrafts = Boolean(options.captureDraft);
  useEffect(
    () => () => clearErrorNoticeActions(queueKey, hasScopedDrafts),
    [queueKey, hasScopedDrafts],
  );

  const currentSendFailure =
    sendFailure.chatId === options.chatId ? sendFailure.value : NO_SEND_FAILURE;

  const submit = useCallback(
    async function submitMessage(
      message: AppendMessage,
      snapshot: SendSnapshot,
      original?: PreparedChatSubmission,
    ) {
      const attachmentPaths = attachmentPathsOf(message);
      const workflowOnly = Boolean(
        snapshot.selection.workflow && snapshot.selection.workflowOnly,
      );
      const composedText = textOf(message);
      const codeReferenceOnly = Boolean(
        !workflowOnly &&
        snapshot.selection.codeReferences?.length &&
        (snapshot.selection.codeReferenceOnly || !composedText),
      );
      const attachmentOnly =
        !composedText &&
        !workflowOnly &&
        attachmentPaths.length > 0 &&
        !snapshot.selection.codeReferences?.length;
      const automaticBody = attachmentOnly
        ? { attachmentOnly }
        : codeReferenceOnly
          ? { codeReferenceOnly }
          : undefined;
      const text = workflowOnly
        ? ""
        : composedText ||
          (attachmentPaths.length
            ? attachmentOnlyText
            : snapshot.selection.codeReferences?.length
              ? (referenceOnlyText ?? attachmentOnlyText)
              : "");
      if (!text && !workflowOnly) return;

      const now = Date.now();
      const isReply = Boolean(snapshot.selection.replyTo);
      const scopedReply = isReply && Boolean(snapshot.settleDraft);
      const optimisticAttachments = optimisticAttachmentsOf(message);
      const prepared =
        original ??
        snapshot.prepareSubmission(
          text,
          snapshot.chatId,
          attachmentPaths,
          automaticBody
            ? { ...snapshot.selection, ...automaticBody }
            : snapshot.selection,
        );
      currentSubmissionRef.current = prepared;
      const scopedInput: ScopedComposerSubmission | undefined =
        scopedSubmissions && prepared.submissionId
          ? {
              message,
              snapshot,
              prepared,
              submissionId: prepared.submissionId,
              pending: true,
              failure:
                original &&
                queueStore
                  .getScopedSubmissions(snapshot.queueKey)
                  .find(({ prepared: prior }) => prior === prepared)?.failure,
            }
          : undefined;
      if (scopedInput) queueStore.trackScopedSubmission(scopedInput);
      if (
        !scopedInput &&
        prepared.submissionId &&
        (!original || !pendingSubmissionsRef.current.has(prepared.submissionId))
      )
        pendingSubmissionsRef.current.set(prepared.submissionId, {
          submission: prepared,
          settleDraft: snapshot.settleDraft,
        });
      const operation = `send:${snapshot.queueKey}`;
      const replyOperation =
        isReply && prepared.submissionId
          ? `${operation}:${prepared.submissionId}`
          : undefined;
      const recovery = [
        ...captureErrorNoticeRecovery(operation),
        ...(replyOperation ? captureErrorNoticeRecovery(replyOperation) : []),
      ];
      const userID = optimisticID("user");
      const assistantID = optimisticID("assistant");
      runningRef.current = true;
      runningByQueueRef.current[snapshot.queueKey] = true;
      const attempt: ChatSendAttempt = {
        queueKey: snapshot.queueKey,
        submission: prepared,
        stop: new AbortController(),
      };
      setSending(attempt);
      setSendFailure({
        chatId: snapshot.chatId,
        value: NO_SEND_FAILURE,
      });
      const currentOverlay = overlayRef.current;
      const optimisticUser = {
        id: userID,
        submissionId: prepared.submissionId,
        role: "user",
        content: text,
        attachments: optimisticAttachments,
        ...automaticBody,
        plugins: snapshot.selection.selectedPlugins?.map((plugin) => ({
          ...plugin,
        })),
        skills: (snapshot.selection.selectedSkills ?? []).map((skill) => ({
          ...skill,
        })),
        connectors: (snapshot.selection.selectedConnectors ?? []).map(
          (connector) => ({ ...connector }),
        ),
        codeReferences: (snapshot.selection.codeReferences ?? []).map(
          (reference) => ({ ...reference }),
        ),
        replyTo: snapshot.selection.replyTo,
        workflow: snapshot.selection.workflow,
        updatedAt: now,
        optimistic: true,
      } satisfies BotChatMessage;
      const optimisticMessages = [
        optimisticUser,
        {
          id: assistantID,
          submissionId: prepared.submissionId,
          role: "assistant",
          content: "",
          status: "pending",
          preparingSession: !snapshot.chatId,
          updatedAt: now,
          optimistic: true,
        },
      ] satisfies BotChatMessage[];
      const optimisticOverlay = {
        chatId: snapshot.chatId,
        messages: [
          ...(currentOverlay.chatId === snapshot.chatId
            ? currentOverlay.messages
            : []),
          ...optimisticMessages,
        ],
      };
      overlayRef.current = optimisticOverlay;
      setOverlay(optimisticOverlay);

      try {
        const result = await waitForSubmission(
          attempt,
          optimisticUser,
          Boolean(scopedInput),
        );
        const execution = result.execution;
        const queuedInputId = result.queuedInput?.id;
        const submissionId = prepared.submissionId;
        if (scopedInput) {
          queueStore.confirmScopedSubmission(
            snapshot.queueKey,
            scopedInput.submissionId,
          );
        } else if (submissionId) {
          if (
            serverManagedQueue &&
            scopedReply &&
            queuedInputId &&
            !execution
          ) {
            // 同一输入的 Chat 事件可能早于 HTTP 回执。
            if (pendingSubmissionsRef.current.delete(submissionId)) {
              prepared.confirmQueued?.();
              queueStore.trackTeamReply({
                message,
                snapshot,
                prepared,
                inputId: queuedInputId,
                submissionId,
              });
            }
          } else {
            confirmSubmission(submissionId);
          }
        } else {
          prepared.confirmAccepted?.();
          snapshot.settleDraft?.(false);
        }
        const resultChatID = result.chat?.id ?? snapshot.chatId;
        const settleMessages = (messages: BotChatMessage[]) =>
          messages.flatMap((item): BotChatMessage[] => {
            const assistant = item.id === assistantID;
            if (item.id !== userID && !assistant) return [item];
            if (!execution) {
              if (snapshot.chatId || result.published) return [];
              return [assistant ? { ...item, preparingSession: false } : item];
            }
            const id =
              (assistant ? execution.id : execution.userMessageId) ?? item.id;
            if (id !== item.id && messages.some((message) => message.id === id))
              return [];
            return [
              {
                ...item,
                id,
                executionId: execution.id,
                optimistic: false,
                ...(assistant
                  ? {
                      status: execution.status ?? "pending",
                      preparingSession: false,
                    }
                  : {}),
              },
            ];
          });
        const invocation: ChatInvocation = {
          chatId: snapshot.chatId,
          key: snapshot.conversationKey,
          queueKey: snapshot.queueKey,
        };
        const current =
          mountedRef.current &&
          observedChatKeyRef.current === snapshot.conversationKey;
        if (current) {
          // 推送可能先于接纳回执到达；只替换本次乐观身份，保留已经投影的事实。
          setOverlay((previous) => {
            if (
              previous.chatId !== snapshot.chatId &&
              previous.chatId !== resultChatID
            )
              return previous;
            const next = {
              chatId: resultChatID,
              messages: settleMessages(previous.messages),
            };
            overlayRef.current = next;
            return next;
          });
        }
        if (resultChatID && (resultChatID !== snapshot.chatId || !current)) {
          queueStore.setHandoff(
            resultChatID,
            mergeLocalMessages(
              queueStore.getHandoff(resultChatID),
              settleMessages(optimisticMessages),
            ),
          );
        }
        if (current) {
          cursorRef.current = {
            chatId: resultChatID,
            sequence:
              cursorRef.current.chatId === resultChatID
                ? Math.max(
                    cursorRef.current.sequence,
                    sourceRef.current.snapshot.latestSequence,
                  )
                : sourceRef.current.snapshot.latestSequence,
          };
        }
        if (
          resultChatID &&
          resultChatID !== snapshot.queueKey &&
          queueStore.getEntries(snapshot.queueKey).length
        ) {
          queueStore.migrate(snapshot.queueKey, resultChatID);
        }
        resolveErrorNoticeRecovery(recovery);
        onSettled?.(result, { ...invocation, current });
        if (current) {
          onStarted(result, invocation);
        }
      } catch (error) {
        // 已被权威日志确认的输入不再处理 HTTP 失败。
        const pending = prepared.submissionId
          ? pendingSubmissionsRef.current.get(prepared.submissionId)
          : undefined;
        if (!scopedInput && prepared.submissionId && !pending) return;
        if (mountedRef.current) {
          setOverlay((previous) => {
            if (previous.chatId !== snapshot.chatId) return previous;
            const next = {
              ...previous,
              messages: previous.messages.filter(
                (item) => item.id !== userID && item.id !== assistantID,
              ),
            };
            overlayRef.current = next;
            return next;
          });
        }
        const failure = classifyChatSendFailure(error);
        const canceled =
          error instanceof ApiError &&
          applicationErrorKey(error.code) === "OperationCanceled";
        const needsReceipt =
          !canceled &&
          (prepared.hasUnconfirmedReceipt?.() === true ||
            prepared.canReturnToDraft?.() === true);
        const rejected =
          !needsReceipt && prepared.confirmRejected?.(error) === true;
        if (scopedInput) {
          if (
            !queueStore
              .getScopedSubmissions(snapshot.queueKey)
              .includes(scopedInput)
          )
            return;
          const restored = rejected && snapshot.settleDraft?.(true, true);
          if (restored) {
            queueStore.takeScopedSubmission(
              snapshot.queueKey,
              scopedInput.submissionId,
            );
            reportErrorNotice({
              id: `send:${userID}`,
              scope: snapshot.queueKey,
              lifetime: "session",
              operation,
              ...apiErrorNoticePresentation(
                error,
                sendFailureDisplayText(failure, (key) =>
                  i18n.t(key, { ns: "chat" }),
                ),
              ),
            });
            if (
              mountedRef.current &&
              observedChatKeyRef.current === snapshot.conversationKey
            ) {
              setSendFailure({ chatId: snapshot.chatId, value: failure });
            }
          } else {
            queueStore.trackScopedSubmission({
              ...scopedInput,
              pending: false,
              failure,
            });
          }
          return;
        }
        const renewSubmission =
          scopedReply &&
          rejected &&
          prepared.retryWithNewSubmission?.() === true;
        const rejectedReply =
          isReply &&
          !needsReceipt &&
          (rejected ||
            canceled ||
            (!scopedReply &&
              (failure.kind === "rejected" ||
                failure.kind === "session-not-found")));
        let restoredReply = false;
        if (
          !needsReceipt &&
          snapshot.settleDraft &&
          (!isReply || rejectedReply)
        ) {
          const restored = snapshot.settleDraft(
            !(serverManagedQueue && canceled) &&
              (rejected || canceled || rejectedReply),
          );
          restoredReply = isReply && restored;
          if (
            pending?.submission === prepared &&
            (!isReply || restoredReply || canceled)
          ) {
            pending.settleDraft = undefined;
            if (!isReply && rejected && prepared.submissionId)
              pendingSubmissionsRef.current.delete(prepared.submissionId);
          }
        }
        if (rejectedReply && !scopedReply) {
          // 立即拒绝时也等待输入框完成清空，再判断用户是否已有下一份草稿。
          await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
          if (
            prepared.submissionId &&
            !pendingSubmissionsRef.current.has(prepared.submissionId)
          )
            return;
        }
        // 当前编辑器和错误提示仍受原呈现生命周期约束。
        const currentSubmission =
          mountedRef.current && currentSubmissionRef.current === prepared;
        if (!currentSubmission && !scopedReply) return;
        if (currentSubmission)
          runningByQueueRef.current[snapshot.queueKey] = false;
        const current =
          currentSubmission &&
          observedChatKeyRef.current === snapshot.conversationKey;
        if (current) runningRef.current = false;
        if (needsReceipt) {
          const next = { prepared, message, snapshot };
          recoveryRef.current = next;
          setFirstSubmissionRecovery(next);
        } else if (recoveryRef.current?.prepared === prepared) {
          recoveryRef.current = undefined;
          setFirstSubmissionRecovery(undefined);
        }
        const replyDraft = snapshot.replyDraft;
        const composer = rejectedReply
          ? runtimeRef.current?.thread?.composer
          : undefined;
        const composerState = composer?.getState();
        if (
          current &&
          rejectedReply &&
          replyDraft?.isEmpty() &&
          !composerState?.text.trim() &&
          !composerState?.attachments.length
        ) {
          replyDraft.restore();
          for (const { path, name, mediaType } of optimisticAttachments) {
            void composer?.addAttachment(
              pathFile(path, { name, contentType: mediaType }),
            );
          }
          restoredReply = true;
        }
        const uncertainReply =
          isReply &&
          Boolean(prepared.submissionId) &&
          (failure.kind === "unknown" ||
            failure.kind === "active-execution" ||
            failure.kind === "create-request-in-progress" ||
            (scopedReply &&
              !rejectedReply &&
              failure.kind !== "create-request-conflict"));
        const retryReply =
          isReply && !restoredReply && (rejectedReply || uncertainReply);
        const canRetry =
          !needsReceipt &&
          (isReply
            ? (current || scopedReply) && retryReply
            : current &&
              !snapshot.settleDraft &&
              error instanceof ApiError &&
              error.status === 429);
        const retainForRetry = Boolean(canRetry && retryReply && !canceled);
        const canCheck =
          current &&
          snapshot.chatId &&
          (failure.kind === "unknown" ||
            failure.kind === "active-execution" ||
            failure.kind === "create-request-in-progress");
        const noticeId =
          retainForRetry && replyOperation ? replyOperation : `send:${userID}`;
        if (replyOperation && !retainForRetry)
          dismissErrorNotice(replyOperation);
        if (prepared.submissionId) {
          if (rejectedReply && (restoredReply || canceled || renewSubmission)) {
            pendingSubmissionsRef.current.delete(prepared.submissionId);
          } else if (pending) {
            pending.noticeId = noticeId;
          }
        }
        if (!needsReceipt && !canceled)
          reportErrorNotice(
            {
              id: noticeId,
              scope: snapshot.queueKey,
              lifetime: "session",
              operation: retainForRetry
                ? (replyOperation ?? operation)
                : operation,
              retainForRetry: retainForRetry || undefined,
              ...apiErrorNoticePresentation(
                error,
                sendFailureDisplayText(failure, (key) =>
                  i18n.t(key, { ns: "chat" }),
                ),
              ),
              action: canRetry ? "retry" : canCheck ? "check" : undefined,
            },
            canRetry
              ? async () => {
                  if (scopedReply) {
                    await queueStore.retryReply({
                      message,
                      snapshot,
                      prepared,
                      noticeId,
                      reconcile: uncertainReply,
                      renewSubmission,
                    });
                    return;
                  }
                  const canReplay = () =>
                    mountedRef.current &&
                    observedChatKeyRef.current === snapshot.conversationKey &&
                    !runningRef.current &&
                    !interactionPendingRef.current &&
                    (isReply && prepared.submissionId
                      ? pendingSubmissionsRef.current.get(prepared.submissionId)
                          ?.submission === prepared
                      : currentSubmissionRef.current === prepared);
                  if (!canReplay()) return;
                  // 先用权威历史确认接纳。回执仍未出现时只重放同一提交身份。
                  if (uncertainReply) {
                    await sourceRef.current.reconcile().catch(() => {});
                    if (!canReplay()) return;
                  }
                  await submitMessage(
                    message,
                    snapshot,
                    isReply ? prepared : undefined,
                  );
                }
              : canCheck
                ? () => {
                    if (
                      mountedRef.current &&
                      observedChatKeyRef.current === snapshot.conversationKey
                    )
                      reconcileHistory();
                    terminalRef.current();
                  }
                : undefined,
          );
        if (current && !canceled)
          setSendFailure({ chatId: snapshot.chatId, value: failure, noticeId });
        if (
          !snapshot.settleDraft &&
          !isReply &&
          (!needsReceipt || !prepared.canReturnToDraft)
        )
          window.setTimeout(() => {
            if (
              !mountedRef.current ||
              observedChatKeyRef.current !== snapshot.conversationKey ||
              currentSubmissionRef.current !== prepared ||
              (prepared.submissionId &&
                !pendingSubmissionsRef.current.has(prepared.submissionId))
            ) {
              return;
            }
            if (
              !needsReceipt &&
              (prepared.hasUnconfirmedReceipt || canceled) &&
              prepared.submissionId
            )
              pendingSubmissionsRef.current.delete(prepared.submissionId);
            const composer = runtimeRef.current?.thread?.composer;
            const editing = composer?.getState();
            if (
              !composer ||
              editing?.text.trim() ||
              editing?.attachments.length
            )
              return;
            messageRejectedRef.current?.(snapshot.selection);
            composer.setText(text);
            for (const attachmentPath of attachmentPaths) {
              void composer.addAttachment(pathFile(attachmentPath));
            }
          }, 0);
        if (
          !needsReceipt &&
          !canceled &&
          failure.kind === "unknown" &&
          mountedRef.current &&
          observedChatKeyRef.current === snapshot.conversationKey
        ) {
          reconcileHistory();
          terminalRef.current();
        }
      } finally {
        setSending((current) => (current === attempt ? undefined : current));
      }
    },
    [
      onStarted,
      attachmentOnlyText,
      onSettled,
      referenceOnlyText,
      confirmSubmission,
      reconcileHistory,
      queueStore,
      scopedSubmissions,
      serverManagedQueue,
    ],
  );

  const replayScopedReply = useCallback(
    async ({
      message,
      snapshot,
      prepared,
      noticeId,
      reconcile,
      renewSubmission,
    }: ScopedChatReplyRetry) => {
      const canReplay = () =>
        mountedRef.current &&
        observedChatKeyRef.current === snapshot.conversationKey &&
        (serverManagedQueue || !runningRef.current) &&
        !interactionPendingRef.current;
      const confirmIfObserved = () => {
        const submissionId = prepared.submissionId;
        if (
          !submissionId ||
          !sourceRef.current.snapshot.messages.some(
            (item) =>
              item.submissionId === submissionId &&
              (!renewSubmission || item.role === "user"),
          )
        )
          return false;
        prepared.confirmAccepted?.();
        snapshot.settleDraft?.(false);
        dismissErrorNotice(noticeId);
        return true;
      };
      if (!canReplay() || confirmIfObserved()) return;
      if (reconcile) {
        await sourceRef.current.reconcile().catch(() => {});
        if (!canReplay() || confirmIfObserved()) return;
      }
      if (!renewSubmission) {
        await submit(message, snapshot, prepared);
        return;
      }
      const renewal = message.attachments?.length
        ? await renewReplyAttachments(message.attachments)
        : undefined;
      if (!canReplay() || confirmIfObserved()) {
        await renewal?.discard();
        return;
      }
      dismissErrorNotice(noticeId);
      await submit(
        renewal ? { ...message, attachments: renewal.attachments } : message,
        snapshot,
      );
    },
    [serverManagedQueue, submit],
  );
  useLayoutEffect(() => {
    if (!hasScopedDrafts || options.queueActive === false) return;
    return queueStore.registerReplyRetryHandler(
      options.conversationKey,
      replayScopedReply,
    );
  }, [
    hasScopedDrafts,
    options.conversationKey,
    options.queueActive,
    queueStore,
    replayScopedReply,
  ]);

  const currentSnapshot = useMemo<SendSnapshot>(
    () => ({
      conversationKey: options.conversationKey,
      queueKey: options.queueKey,
      chatId: options.chatId,
      prepareSubmission,
      selection: {
        ...options.selection,
        skillIds: options.selection.skillIds
          ? [...options.selection.skillIds]
          : undefined,
        selectedSkills: options.selection.selectedSkills?.map((skill) => ({
          ...skill,
        })),
        pluginIds: options.selection.pluginIds
          ? [...options.selection.pluginIds]
          : undefined,
        selectedPlugins: options.selection.selectedPlugins?.map((plugin) => ({
          ...plugin,
        })),
        connectorIds: options.selection.connectorIds
          ? [...options.selection.connectorIds]
          : undefined,
        selectedConnectors: options.selection.selectedConnectors?.map(
          (connector) => ({ ...connector }),
        ),
        codeReferences: options.selection.codeReferences?.map((reference) => ({
          ...reference,
        })),
        replyTo: options.selection.replyTo && { ...options.selection.replyTo },
        workflow: options.selection.workflow && {
          ...options.selection.workflow,
        },
      },
    }),
    [
      options.chatId,
      options.conversationKey,
      options.queueKey,
      options.selection,
      prepareSubmission,
    ],
  );
  const advanceQueue = useCallback(
    (queueKey: string) => {
      if (options.queueActive === false) return;
      if (recoveryRef.current) return;
      if (queueKey !== options.queueKey) return;
      if (runningByQueueRef.current[queueKey]) return;
      if (interactionPendingRef.current) return;
      if (
        queueStore
          .getEntries(queueKey)
          .some(
            ({ steering }) =>
              steering?.state === "waiting" || steering?.state === "sending",
          )
      )
        return;
      const head = queueStore.take(queueKey);
      if (!head) return;
      void submit(head.message, {
        conversationKey: options.conversationKey,
        queueKey,
        chatId: head.chatId,
        selection: head.selection,
        prepareSubmission: head.prepareSubmission ?? prepareSubmission,
        settleDraft: head.settleDraft,
        replyDraft: head.replyDraft,
      });
    },
    [
      options.conversationKey,
      options.queueActive,
      options.queueKey,
      queueStore,
      submit,
      prepareSubmission,
    ],
  );

  const sendQueuedSteering = useCallback(
    async function send(entry: QueuedChatEntry, executionId: string) {
      if (!entry.chatId) return;
      const source = sourceRef.current;
      const noticeId = `steer:${queueKey}:${entry.id}`;
      let prepared: PreparedChatSubmission;
      try {
        prepared =
          entry.steering?.state === "uncertain"
            ? entry.steering.prepared
            : (entry.prepareSubmission ?? prepareSubmission)(
                textOf(entry.message),
                entry.chatId,
                [],
                {
                  ...entry.selection,
                  steerExecutionId: executionId,
                },
              );
      } catch {
        queueStore.setSteering(queueKey, entry, { state: "unavailable" });
        return;
      }
      const sending: QueuedChatSteering = {
        state: "sending",
        executionId,
        prepared,
      };
      if (!queueStore.setSteering(queueKey, entry, sending)) return;
      try {
        const result = await prepared.accept(
          undefined,
          AbortSignal.timeout(30_000),
        );
        const execution = result.execution;
        const submissionId = prepared.submissionId;
        if (
          !execution?.id ||
          (result.chat?.id && result.chat.id !== entry.chatId) ||
          (execution.chatId && execution.chatId !== entry.chatId) ||
          (execution.id !== executionId &&
            (!submissionId || execution.submissionId !== submissionId))
        )
          throw new Error("Missing steering receipt");
        prepared.confirmAccepted?.();
        entry.settleDraft?.(false);
        if (submissionId) {
          // 回执先于消息日志时，按提交身份接替队列项。已接纳的新执行也要占住队列。
          const accepted: BotChatMessage[] = [
            {
              id: entry.id,
              submissionId,
              role: "user",
              executionId: execution.id,
              content: textOf(entry.message),
              optimistic: true,
            },
          ];
          if (
            execution.submissionId === submissionId &&
            execution.id !== executionId
          ) {
            accepted.push({
              id: execution.id,
              submissionId,
              role: "assistant",
              executionId: execution.id,
              steerExecutionId: executionId,
              status: execution.status ?? "pending",
              optimistic: true,
            });
          }
          queueStore.setHandoff(
            entry.chatId,
            mergeLocalMessages(queueStore.getHandoff(entry.chatId), accepted),
          );
        }
        if (result.chat?.activeExecutionId === execution.id) {
          onSettled?.(result, {
            chatId: entry.chatId,
            key: options.conversationKey,
            queueKey,
            current:
              mountedRef.current &&
              observedChatKeyRef.current === options.conversationKey,
          });
        }
        queueStore.remove(queueKey, entry.id);
        dismissErrorNotice(noticeId);
        void source.reconcile().catch(() => {});
      } catch (error) {
        const active = queueStore
          .getEntries(queueKey)
          .find((item) => item.steering === sending);
        if (!active) return;
        // 保留这一条原请求供对账，后续输入仍可继续出队。
        queueStore.setSteering(queueKey, active, {
          ...sending,
          state: "uncertain",
        });
        reportErrorNotice(
          {
            id: noticeId,
            scope: `chat:${entry.chatId}`,
            lifetime: "session",
            action: "retry",
            ...apiErrorNoticePresentation(
              error,
              error instanceof ApiError && error.code === "NETWORK"
                ? i18n.t("common:serviceOffline")
                : i18n.t("chat:taskActionFailed"),
            ),
          },
          async () => {
            if (
              !mountedRef.current ||
              observedChatKeyRef.current !== options.conversationKey
            )
              return;
            const current = queueStore
              .getEntries(queueKey)
              .find((item) => item.id === entry.id);
            if (current?.steering?.state === "uncertain")
              await send(current, executionId);
          },
        );
      }
    },
    [
      onSettled,
      options.conversationKey,
      prepareSubmission,
      queueKey,
      queueStore,
    ],
  );

  const advanceQueueSteering = useCallback(() => {
    if (options.queueActive === false || hasPendingInteraction) return;
    const entries = queueStore.getEntries(queueKey);
    if (entries.some(({ steering }) => steering?.state === "sending")) return;
    const entry = entries.find(({ steering }) => steering?.state === "waiting");
    if (entry?.steering?.state !== "waiting") return;
    const target = entry.steering;
    const executionId =
      target.executionId ??
      messages.find(
        (message) =>
          message.role === "assistant" &&
          message.submissionId === target.submissionId &&
          message.executionId,
      )?.executionId;
    if (
      !canSteerActiveExecution ||
      !isRunning ||
      (executionId && cancelExecutionId && executionId !== cancelExecutionId)
    ) {
      queueStore.setSteering(queueKey, entry, { state: "unavailable" });
    } else if (
      executionId &&
      executionId === cancelExecutionId &&
      entry.chatId
    ) {
      void sendQueuedSteering(entry, executionId);
    }
  }, [
    cancelExecutionId,
    hasPendingInteraction,
    isRunning,
    messages,
    options.queueActive,
    canSteerActiveExecution,
    queueKey,
    queueStore,
    sendQueuedSteering,
  ]);
  useEffect(() => {
    if (!queuedEntries.some(({ steering }) => steering?.state === "waiting"))
      return;
    const timer = window.setTimeout(advanceQueueSteering, 0);
    return () => window.clearTimeout(timer);
  }, [advanceQueueSteering, queuedEntries]);

  useEffect(() => {
    for (const entry of queuedEntries) {
      const steering = entry.steering;
      if (steering?.state !== "uncertain" || !steering.prepared.submissionId)
        continue;
      if (
        !history.messages.some(
          (message) =>
            message.role === "user" &&
            message.submissionId === steering.prepared.submissionId,
        )
      )
        continue;
      steering.prepared.confirmAccepted?.();
      entry.settleDraft?.(false);
      queueStore.remove(queueKey, entry.id);
      dismissErrorNotice(`steer:${queueKey}:${entry.id}`);
    }
  }, [history.messages, queueKey, queueStore, queuedEntries]);

  useEffect(() => {
    runningRef.current = isRunning;
    terminalRef.current = options.onTerminal;
    messageAcceptedRef.current = options.onMessageAccepted;
    messageRejectedRef.current = options.onMessageRejected;
    approvalRequestedRef.current = options.onApprovalRequested;

    const wasRunning = runningByQueueRef.current[options.queueKey] ?? false;
    runningByQueueRef.current[options.queueKey] = isRunning;
    if (wasRunning && !isRunning) {
      const timer = window.setTimeout(() => advanceQueue(options.queueKey), 0);
      return () => window.clearTimeout(timer);
    }
  }, [
    advanceQueue,
    isRunning,
    history.latestSequence,
    history.messages,
    options.onMessageAccepted,
    options.onMessageRejected,
    options.onApprovalRequested,
    options.onTerminal,
    options.queueKey,
  ]);

  useEffect(() => {
    setOverlay((current) => {
      if (current.chatId !== options.chatId) return current;
      const pending = uncommittedChatMessages(
        current.messages,
        history.messages,
      );
      return pending.length === current.messages.length
        ? current
        : { ...current, messages: pending };
    });
  }, [options.chatId, history.messages]);

  useEffect(() => {
    if (!options.chatId || handoffMessages.length === 0) return;
    const handoffIsAuthoritative =
      history.ready &&
      uncommittedChatMessages(handoffMessages, history.messages).length === 0;
    if (handoffIsAuthoritative) {
      queueStore.clearHandoff(options.chatId);
    }
  }, [
    handoffMessages,
    options.chatId,
    history.ready,
    history.messages,
    queueStore,
  ]);

  useEffect(() => {
    if (
      hasPendingInteraction ||
      isRunning ||
      queueStore.getEntries(options.queueKey).length === 0
    ) {
      return;
    }
    const timer = window.setTimeout(() => advanceQueue(options.queueKey), 0);
    return () => window.clearTimeout(timer);
  }, [
    advanceQueue,
    hasPendingInteraction,
    isRunning,
    options.queueKey,
    queueStore,
    queuedEntries,
  ]);

  const lifecycleAvailable = history.lifecycleSequence !== undefined;
  useEffect(() => {
    if (
      options.queueActive === false ||
      !options.chatId ||
      (!history.ready && !lifecycleAvailable)
    ) {
      return;
    }
    let subscribed = true;
    const subscribedChatKey = options.conversationKey;
    const isCurrentSubscription = () =>
      subscribed &&
      mountedRef.current &&
      observedChatKeyRef.current === subscribedChatKey;
    let pendingDurableEvents: ChatEvent[] = [];
    let historyMerged = false;
    let liveRecovering = false;
    let liveTracker = new ChatLiveTracker();
    const eventBatcher = createChatEventBatcher((events) => {
      if (!isCurrentSubscription()) return;
      // 原始持久事件使用递增的稀疏游标；UI 批次会折叠同一消息的中间快照。
      // 接收不等于投影，隐藏时丢弃的批次不能推进原历史游标。
      if (pendingDurableEvents.length > 0 && options.chatId) {
        const sequence = sourceRef.current.commit(pendingDurableEvents);
        historyMerged = sequence !== undefined;
        if (sequence !== undefined) cursorRef.current.sequence = sequence;
        pendingDurableEvents = [];
      }
      setOverlay((current) => {
        const localMessages = mergeLocalMessages(
          handoffMessagesRef.current,
          current.chatId === options.chatId ? current.messages : [],
        );
        let projected = localMessages;
        for (const event of events) {
          if (event.live) {
            const baseline = sourceRef.current.snapshot.messages.find(
              (message) => message.id === event.live?.messageId,
            );
            if (baseline) {
              const index = projected.findIndex(
                (message) => message.id === baseline.id,
              );
              const local = projected[index];
              if (!local) projected = [...projected, baseline];
              else if (
                (baseline.liveRevision ?? baseline.revision ?? -1) >
                (local.liveRevision ?? local.revision ?? -1)
              ) {
                projected = [...projected];
                projected[index] = {
                  ...baseline,
                  runMetrics: baseline.runMetrics ?? local.runMetrics,
                };
              }
            }
          }
          projected = applyChatEvent(
            projected,
            event,
            options.messageVisibility,
          );
        }
        return {
          chatId: options.chatId,
          messages: projected,
        };
      });
    });
    if (cursorRef.current.chatId !== options.chatId) {
      cursorRef.current = {
        chatId: options.chatId,
        sequence: sourceRef.current.snapshot.latestSequence,
      };
    } else {
      cursorRef.current.sequence = Math.max(
        cursorRef.current.sequence,
        sourceRef.current.snapshot.latestSequence,
      );
    }
    const streamOperation = `stream:${options.chatId}`;
    let streamRecovery = captureErrorNoticeRecovery(streamOperation);
    const unsubscribe = subscribeChat(options.chatId, {
      // 摘要能核验执行与交互，但历史游标只能由原消息 Query 推进。
      after: history.ready
        ? cursorRef.current.sequence
        : sourceRef.current.snapshot.lifecycleSequence,
      isTerminal: () => false,
      reconcileCursor: async (signal) => {
        const source = sourceRef.current;
        const sequence = history.ready
          ? await source.reconcile(signal)
          : await source.reconcileLifecycle?.(signal);
        if (!history.ready && sequence === undefined)
          throw new Error(i18n.t("common:errors.eventRecoveryFailed"));
        if (isCurrentSubscription()) {
          if (history.ready && sequence !== undefined)
            cursorRef.current.sequence = sequence;
          // 对账先于缓冲事件交付完成；重连后的代次和帧号从新基线核验。
          liveRecovering = false;
          liveTracker = new ChatLiveTracker();
        }
        return sequence;
      },
      onEvent: (event) => {
        if (!isCurrentSubscription()) return;
        if (event.live) {
          if (liveRecovering || !history.ready) return;
          const id = event.live.messageId;
          const baseline = [
            [...pendingDurableEvents]
              .reverse()
              .find((entry) => entry.message?.id === id)?.message,
            overlayRef.current.messages.find((message) => message.id === id),
            sourceRef.current.snapshot.messages.find(
              (message) => message.id === id,
            ),
          ]
            .filter((message): message is BotChatMessage => Boolean(message))
            .sort(
              (a, b) =>
                (b.liveRevision ?? b.revision ?? -1) -
                (a.liveRevision ?? a.revision ?? -1),
            )[0];
          const decision = liveTracker.accept(event.live, baseline);
          if (decision === "duplicate") return;
          if (decision === "recover") {
            liveRecovering = true;
            eventBatcher.flush();
            void sourceRef.current
              .reconcile()
              .then((sequence) => {
                if (isCurrentSubscription()) {
                  if (sequence !== undefined)
                    cursorRef.current.sequence = sequence;
                  setStreamRecoveryGeneration((value) => value + 1);
                }
              })
              .catch(() => {
                if (isCurrentSubscription()) {
                  liveRecovering = false;
                  setStreamState("unavailable");
                }
              });
            return;
          }
        }
        resolveErrorNoticeRecovery(streamRecovery);
        if (!event.transient) {
          confirmSubmission(event.message?.submissionId);
          if (history.ready) pendingDurableEvents.push(event);
        }
        const terminal = isTerminalEvent(event);
        const approvalRequest = event.approvalRequest;
        const approvalExecutionId = approvalRequest?.executionId;
        if (
          event.type === "approval.requested" &&
          approvalRequest?.approvalId &&
          typeof approvalExecutionId === "string" &&
          approvalExecutionId &&
          !finishedExecutionsRef.current.has(approvalExecutionId)
        ) {
          const approval: ExecutionRequest<PendingApproval> = {
            executionId: approvalExecutionId,
            approvalId: approvalRequest.approvalId,
            toolCallId: approvalRequest.toolCallId,
            title: approvalRequest.title,
            command: approvalRequest.command,
            summary: approvalRequest.summary,
            kind: approvalRequest.kind,
            locations: approvalRequest.locations?.map((location) => ({
              path: location.path,
              line: location.line,
            })),
            options: approvalRequest.options?.map((option) => ({
              id: option.id,
              kind: option.kind,
              name: option.name,
            })),
            requestedAt: event.recordedAt,
            requestedSequence: event.sequence,
          };
          setApprovalOverlay((current) => {
            const added =
              current.chatId === options.chatId ? current.added : [];
            if (added.some((item) => item.approvalId === approval.approvalId)) {
              return current;
            }
            return {
              chatId: options.chatId,
              added: [...added, approval],
              resolvedIds:
                current.chatId === options.chatId ? current.resolvedIds : [],
            };
          });
          interactionPendingRef.current = true;
          if (!notifiedApprovalIDsRef.current.has(approvalRequest.approvalId)) {
            notifiedApprovalIDsRef.current.add(approvalRequest.approvalId);
            approvalRequestedRef.current?.(approval);
          }
        }
        const approvalResolution = event.approvalResolution;
        const resolvedApprovalId = approvalResolution?.approvalId;
        if (event.type === "approval.resolved" && resolvedApprovalId) {
          setApprovalOverlay((current) => {
            const sameChat = current.chatId === options.chatId;
            return {
              chatId: options.chatId,
              added: sameChat
                ? current.added.filter(
                    (item) => item.approvalId !== resolvedApprovalId,
                  )
                : [],
              resolvedIds: Array.from(
                new Set([
                  ...(sameChat ? current.resolvedIds : []),
                  resolvedApprovalId,
                ]),
              ),
            };
          });
        }
        const elicitationRequest = event.elicitationRequest;
        const elicitationExecutionId = elicitationRequest?.executionId;
        if (
          event.type === "elicitation.requested" &&
          elicitationRequest?.elicitationId &&
          typeof elicitationExecutionId === "string" &&
          elicitationExecutionId &&
          !finishedExecutionsRef.current.has(elicitationExecutionId)
        ) {
          interactionPendingRef.current = true;
          const elicitation: ExecutionRequest<ChatPendingElicitation> = {
            executionId: elicitationExecutionId,
            elicitationId: elicitationRequest.elicitationId,
            allowSkip: elicitationRequest.allowSkip,
            toolCallId: elicitationRequest.toolCallId,
            mode: elicitationRequest.mode,
            message: elicitationRequest.message,
            requestedSchema: elicitationRequest.requestedSchema,
            url: elicitationRequest.url,
            requestedAt: event.recordedAt,
            requestedSequence: event.sequence,
          };
          setElicitationOverlay((current) => {
            const added =
              current.chatId === options.chatId ? current.added : [];
            if (
              added.some(
                (item) => item.elicitationId === elicitation.elicitationId,
              )
            ) {
              return current;
            }
            return {
              chatId: options.chatId,
              added: [...added, elicitation],
              resolvedIds:
                current.chatId === options.chatId ? current.resolvedIds : [],
            };
          });
        }
        const elicitationResolution = event.elicitationResolution;
        const resolvedElicitationId = elicitationResolution?.elicitationId;
        if (event.type === "elicitation.resolved" && resolvedElicitationId) {
          setElicitationOverlay((current) => {
            const sameChat = current.chatId === options.chatId;
            return {
              chatId: options.chatId,
              added: sameChat
                ? current.added.filter(
                    (item) => item.elicitationId !== resolvedElicitationId,
                  )
                : [],
              resolvedIds: Array.from(
                new Set([
                  ...(sameChat ? current.resolvedIds : []),
                  resolvedElicitationId,
                ]),
              ),
            };
          });
        }
        eventBatcher.push(event, terminal);
        if (terminal) {
          const executionId = event.message?.executionId;
          if (executionId && !event.transient) {
            const finished = new Set([executionId]);
            setApprovalOverlay((current) =>
              removeFinishedRequests(current, options.chatId, finished),
            );
            setElicitationOverlay((current) =>
              removeFinishedRequests(current, options.chatId, finished),
            );
          }
          if (!historyMerged) reconcileHistory();
          terminalRef.current();
        }
      },
      onReconnect: () => {
        if (!isCurrentSubscription()) return;
        resolveErrorNoticeRecovery(streamRecovery);
        // 来源快照与游标已由同一恢复端口提交；保留其后收到的有效事件批次。
        terminalRef.current();
      },
      onUnavailable: () => {
        if (!isCurrentSubscription()) return;
        reportErrorNotice({
          id: `stream:${options.chatId}`,
          scope: `chat:${options.chatId}`,
          operation: streamOperation,
          message: i18n.t("runtimeFailure.networkError", { ns: "chat" }),
          messageSource: "public",
        });
        streamRecovery = captureErrorNoticeRecovery(streamOperation);
        setApprovalOverlay({
          chatId: options.chatId,
          added: [],
          resolvedIds: [],
        });
        setElicitationOverlay({
          chatId: options.chatId,
          added: [],
          resolvedIds: [],
        });
        terminalRef.current();
      },
      onState: (state) => {
        if (!isCurrentSubscription()) return;
        if (state === "reconnecting") {
          setApprovalOverlay({
            chatId: options.chatId,
            added: [],
            resolvedIds: [],
          });
          setElicitationOverlay({
            chatId: options.chatId,
            added: [],
            resolvedIds: [],
          });
        }
        setStreamState(state);
      },
    });
    return () => {
      subscribed = false;
      unsubscribe();
      eventBatcher.close();
    };
  }, [
    options.chatId,
    options.conversationKey,
    history.ready,
    lifecycleAvailable,
    options.messageVisibility,
    options.queueActive,
    reconcileHistory,
    confirmSubmission,
    streamRecoveryGeneration,
  ]);

  const captureDraft = options.captureDraft;
  const captureReplyDraft = options.captureReplyDraft;
  const clearOutgoingDraft = useCallback(
    (message: AppendMessage): SendSnapshot => {
      const settleDraft = captureDraft?.(message);
      const replyDraft = currentSnapshot.selection.replyTo
        ? captureReplyDraft?.()
        : undefined;
      messageAcceptedRef.current?.();
      return { ...currentSnapshot, settleDraft, replyDraft };
    },
    [captureDraft, captureReplyDraft, currentSnapshot],
  );
  const queue = useMemo<ExternalThreadQueueAdapter>(() => {
    const steerTarget: QueuedChatSteering | undefined =
      isRunning && (cancelExecutionId || cancelSubmissionId)
        ? {
            state: "waiting",
            executionId: cancelExecutionId,
            submissionId: cancelSubmissionId,
          }
        : undefined;
    return {
      items: options.serverManagedQueue
        ? []
        : queuedEntries.map(({ id, prompt }) => ({ id, prompt })),
      enqueue: (message, { steer }) => {
        if (
          interactionPendingRef.current ||
          recoveryRef.current ||
          (options.singleSubmission && runningRef.current)
        )
          return;
        if (options.serverManagedQueue || options.allowConcurrentSubmissions) {
          void submit(message, clearOutgoingDraft(message));
          return;
        }
        const document = queueEditorRef.current?.capture();
        const snapshot = clearOutgoingDraft(message);
        const entry: QueuedChatEntry = {
          id: crypto.randomUUID(),
          document,
          prompt: [
            snapshot.selection.workflow?.name,
            snapshot.selection.workflowOnly ? "" : promptOf(message),
          ]
            .filter(Boolean)
            .join(" · "),
          message,
          chatId: snapshot.chatId,
          selection: snapshot.selection,
          steering:
            steer &&
            canSteerActiveExecution &&
            canSteerQueuedMessage(message, snapshot.selection)
              ? steerTarget
              : undefined,
          prepareSubmission: snapshot.prepareSubmission,
          settleDraft: snapshot.settleDraft,
          replyDraft: snapshot.replyDraft,
        };
        const current = queueStore.getEntries(queueKey);
        const queueIsRunning = runningByQueueRef.current[queueKey] ?? isRunning;
        if (
          options.queueActive !== false &&
          !queueIsRunning &&
          current.length === 0
        ) {
          void submit(message, snapshot);
          return;
        }
        queueStore.enqueue(queueKey, entry);
        if (!queueIsRunning) advanceQueue(queueKey);
      },
      steer: (queueItemID) => {
        if (options.queueActive === false || interactionPendingRef.current)
          return;
        const current = queueStore.getEntries(queueKey);
        const target = current.find((item) => item.id === queueItemID);
        if (!target) return;
        if (target.steering?.state === "uncertain") {
          void sendQueuedSteering(target, target.steering.executionId);
        } else if (
          canSteerActiveExecution &&
          !target.steering &&
          steerTarget &&
          canSteerQueuedMessage(target.message, target.selection)
        ) {
          queueStore.setSteering(queueKey, target, steerTarget);
        }
      },
      remove: (queueItemID) => {
        const entry = queueStore
          .getEntries(queueKey)
          .find((item) => item.id === queueItemID);
        if (!entry) return;
        const { steering } = entry;
        if (steering?.state === "sending" || steering?.state === "waiting")
          return;
        if (steering?.state === "uncertain")
          dismissErrorNotice(`steer:${queueKey}:${queueItemID}`);
        entry.settleDraft?.(false);
        queueStore.remove(queueKey, queueItemID);
      },
      clear: (reason) => {
        if (reason === "cancel-run") return;
        queueStore.clear(queueKey);
      },
    };
  }, [
    advanceQueue,
    clearOutgoingDraft,
    isRunning,
    cancelExecutionId,
    cancelSubmissionId,
    queueKey,
    queuedEntries,
    queueStore,
    sendQueuedSteering,
    submit,
    options.serverManagedQueue,
    options.allowConcurrentSubmissions,
    options.singleSubmission,
    options.queueActive,
    canSteerActiveExecution,
  ]);

  const onNew = useCallback(
    async (message: AppendMessage) => {
      if (
        interactionPendingRef.current ||
        recoveryRef.current ||
        (options.singleSubmission && runningRef.current)
      )
        return;
      if (
        !serverManagedQueue &&
        !options.allowConcurrentSubmissions &&
        queueStore.getEntries(queueKey).length > 0
      ) {
        queue.enqueue(message, { steer: false });
        return;
      }
      return submit(message, clearOutgoingDraft(message));
    },
    [
      clearOutgoingDraft,
      options.allowConcurrentSubmissions,
      options.singleSubmission,
      queue,
      queueKey,
      queueStore,
      serverManagedQueue,
      submit,
    ],
  );

  const runtime = useExternalStoreRuntime<ThreadMessageLike>({
    messages: COMPOSER_MESSAGES,
    convertMessage: convertComposerMessage,
    isRunning,
    isLoading: options.isLoading,
    isSendDisabled:
      options.isSendDisabled ||
      hasPendingInteraction ||
      (options.singleSubmission && isRunning) ||
      Boolean(firstSubmissionRecovery),
    queue,
    onNew,
    onCancel: cancelCurrent,
    adapters: { attachments: chatAttachmentAdapter },
    unstable_capabilities: { copy: true },
  });
  useEffect(() => {
    runtimeRef.current = runtime;
    return () => {
      if (runtimeRef.current === runtime) runtimeRef.current = null;
    };
  }, [runtime]);

  const recoveryForCurrentConversation =
    firstSubmissionRecovery?.snapshot.conversationKey ===
    options.conversationKey
      ? firstSubmissionRecovery
      : undefined;
  const getCurrentRecovery = () => {
    const recovery = recoveryRef.current;
    if (
      !mountedRef.current ||
      observedChatKeyRef.current !== options.conversationKey ||
      recovery !== recoveryForCurrentConversation ||
      runningRef.current ||
      options.queueActive === false
    ) {
      return undefined;
    }
    return recovery;
  };

  function restoreComposerAttachments(
    message: AppendMessage,
    source: "queue" | "recovery",
  ) {
    const composer = runtime.thread.composer;
    for (const attachment of message.attachments ?? []) {
      const file = attachment.file as BotPathFile | undefined;
      if (file?.botSourcePath) {
        // 待发消息可直接取回原文件。失败提交的暂存路径仍用于对账。
        void composer.addAttachment(
          source === "queue" ? file : fileForFreshSubmission(file),
        );
        continue;
      }
      for (const part of attachment.content) {
        if (part.type !== "file") continue;
        void composer.addAttachment(
          pathFile(part.data, {
            name: attachment.name,
            contentType: part.mimeType,
          }),
        );
      }
    }
  }

  return {
    runtime,
    messages,
    streamState: isRunning ? streamState : "closed",
    isRunning,
    hasLocalSubmission: Boolean(
      pendingSubmission ||
      queuedEntries.length ||
      recoveryForCurrentConversation,
    ),
    activeExecutionId,
    hasVisibleMessages: messages.length > 0,
    sendFailure: currentSendFailure,
    scopedRecovery: scopedInputs.flatMap((entry) => {
      if (!entry.failure || !scopedSubmissions) return [];
      const stillCurrent = () =>
        mountedRef.current &&
        observedChatKeyRef.current === entry.snapshot.conversationKey &&
        options.queueActive !== false &&
        !runningRef.current &&
        queueStore.getScopedSubmissions(queueKey).includes(entry);
      const description =
        textOf(entry.message) ||
        entry.snapshot.selection.workflow?.name ||
        entry.message.attachments?.map(({ name }) => name).join(", ") ||
        entry.snapshot.selection.codeReferences
          ?.map(({ path }) => path)
          .join(", ") ||
        "";
      return [
        {
          id: entry.submissionId,
          text: description.replace(/\s+/g, " ").slice(0, 120),
          failure: entry.failure,
          retry: () => {
            if (stillCurrent())
              void submit(entry.message, entry.snapshot, entry.prepared);
          },
          edit:
            entry.prepared.hasUnconfirmedReceipt?.() === true
              ? undefined
              : () => {
                  if (
                    stillCurrent() &&
                    entry.snapshot.settleDraft?.(true, true)
                  )
                    queueStore.takeScopedSubmission(
                      queueKey,
                      entry.submissionId,
                    );
                },
        },
      ];
    }),
    retryFirstSubmission: recoveryForCurrentConversation
      ? () => {
          const recovery = getCurrentRecovery();
          if (!recovery) return;
          // 允许返回编辑的入口保留首次清空前的文档，重放无需再次清空。
          if (!recovery.prepared.canReturnToDraft)
            messageAcceptedRef.current?.();
          void submit(recovery.message, recovery.snapshot, recovery.prepared);
        }
      : undefined,
    editFirstSubmission:
      recoveryForCurrentConversation?.prepared.canReturnToDraft?.()
        ? () => {
            const recovery = getCurrentRecovery();
            if (!recovery?.prepared.canReturnToDraft?.()) return;
            const { prepared, snapshot, message } = recovery;
            const submissionId = prepared.submissionId;
            if (
              !submissionId ||
              pendingSubmissionsRef.current.get(submissionId)?.submission !==
                prepared
            )
              return;

            pendingSubmissionsRef.current.delete(submissionId);
            currentSubmissionRef.current = undefined;
            recoveryRef.current = undefined;
            setFirstSubmissionRecovery(undefined);
            setSendFailure({ chatId: snapshot.chatId, value: NO_SEND_FAILURE });
            messageRejectedRef.current?.(snapshot.selection, "edit");
            restoreComposerAttachments(message, "recovery");
          }
        : undefined,
    contextMetrics: latestContextMetrics(messages),
    localQueue: {
      editorRef: queueEditorRef,
      canSteerDraft: Boolean(
        !serverManagedQueue &&
        !options.allowConcurrentSubmissions &&
        canSteerActiveExecution &&
        isRunning &&
        (cancelExecutionId || cancelSubmissionId) &&
        canSteerSelection(currentSnapshot.selection),
      ),
      items: options.serverManagedQueue
        ? []
        : queuedEntries.map(({ id, prompt, message, selection, steering }) => ({
            id,
            prompt,
            state: steering?.state,
            canSteer:
              steering?.state === "uncertain" ||
              Boolean(
                canSteerActiveExecution &&
                isRunning &&
                !steering &&
                canSteerQueuedMessage(message, selection),
              ),
          })),
      steer: queue.steer,
      move: (id, targetId) => queueStore.move(queueKey, id, targetId),
      edit: (id, replace = false) => {
        const entry = queueStore
          .getEntries(queueKey)
          .find((item) => item.id === id);
        if (!entry?.document || !isQueuedDraft(entry.steering?.state)) return;
        const result = queueEditorRef.current?.restore(
          entry.document,
          entry.selection.replyTo,
          replace,
        );
        if (result !== "restored") return result;
        queue.remove(id);
        restoreComposerAttachments(entry.message, "queue");
        return result;
      },
      remove: queue.remove,
    },
    pendingApprovals,
    pendingElicitations,
  };
}
