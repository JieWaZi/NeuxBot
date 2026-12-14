import type {
  ThreadAssistantMessagePart,
  ThreadMessageLike,
  ToolCallMessagePart,
} from "@assistant-ui/react";

import type {
  GithubComJieWaZiNeuxBotServerInternalChatMessageviewMessage as ChatMessage,
  GithubComJieWaZiNeuxBotServerInternalChatMessageviewMessageDisplayPart as MessageDisplayPart,
  GithubComJieWaZiNeuxBotServerInternalChatMessageviewMessageRunMetrics as MessageRunMetrics,
  GithubComJieWaZiNeuxBotServerInternalChatMessageviewToolApprovalResult as ToolApprovalResult,
  GithubComJieWaZiNeuxBotServerInternalChatMessageviewToolFileChangeSummary as ToolFileChangeSummary,
  GithubComJieWaZiNeuxBotServerInternalChatMessageviewToolSafeSummary as ToolSafeSummary,
  GithubComJieWaZiNeuxBotServerRepositoriesModelsPendingElicitation as PendingElicitation,
} from "@/shared/api/generated/types.gen";
import type { ChatEvent } from "@/shared/api/events";
import { chatEventCreatedAt } from "../model/chat-message-time";
import type { ChatCodeReference } from "./chat-queue-store";
import { runtimeFailurePresentation } from "../model/runtime-failure-presentation";
import { applyChatLiveFrame } from "./chat-live";

export const CHAT_PROCESS_COMMENTARY_PART = "chat.process_commentary";

export type ToolCategory =
  | "file_read"
  | "file_search"
  | "file_modify"
  | "command"
  | "network"
  | "mcp"
  | "skill"
  | "other";

export type ToolAction =
  | "read_file"
  | "list_files"
  | "search_files"
  | "write_file"
  | "modify_file"
  | "run_tests"
  | "check_project"
  | "build_project"
  | "format_code"
  | "inspect_git"
  | "execute_command"
  | "fetch_web"
  | "search_web"
  | "call_service"
  | "use_skill"
  | "view_image"
  | "other";

export type ChatProcessCommentaryData = {
  text: string;
};

export type ChatToolArgs = {
  category: ToolCategory;
  action: ToolAction;
  label?: string;
  loadingLabel?: string;
  safeSummary?: ToolSafeSummary;
  approvalResult?: ToolApprovalResult;
  status: "running" | "completed" | "failed";
};

export type ChatRunMetrics = MessageRunMetrics;
export type ChatFileChange = ToolFileChangeSummary & { path: string };
export type ChatReplyReference = NonNullable<ChatMessage["replyTo"]>;
export type ChatReplyDraftEditor = {
  capture: () => () => void;
  isEmpty: () => boolean;
};

export type ChatPendingElicitation = Omit<
  PendingElicitation,
  "requestedSchema"
> & {
  // 动态表单在渲染时解析；旧详情契约中的 RawMessage 被生成器推断为字节数组。
  requestedSchema?: unknown;
};

export type BotChatMessage = ChatMessage & {
  optimistic?: boolean;
  /** 仅草稿首发等待接纳时展示会话准备，续发不使用此提示。 */
  preparingSession?: boolean;
  /** 仅覆盖队列交接窗口；持久关系由下一执行的 steerExecutionId 表达。 */
  steerPending?: boolean;
  liveRevision?: number;
  codeReferences?: ChatCodeReference[];
  /** 来源工作缺少原生结尾时使用这个执行实际提交的公开发言。 */
  publishedResultParts?: readonly MessageDisplayPart[];
};

/** 原领域 Query 提供已提交快照和原子持久事件接管，Runtime 不识别来源缓存键。 */
export type ChatMessageSource = {
  snapshot: {
    messages: ChatMessage[];
    latestSequence: number;
    ready: boolean;
    /** 首屏历史尚不可用时，已核验 Chat 摘要覆盖的执行和交互游标。 */
    lifecycleSequence?: number;
  };
  /** 返回原 Query 已覆盖的持久游标；无法证明连续时不提交部分批次。 */
  commit: (events: readonly ChatEvent[]) => number | undefined;
  reconcile: (signal?: AbortSignal) => Promise<number | undefined>;
  reconcileLifecycle?: (signal: AbortSignal) => Promise<number | undefined>;
};

export type ChatMessageVisibility = (message: BotChatMessage) => boolean;

function isTerminalMessageStatus(status: ChatMessage["status"]): boolean {
  return status === "completed" || status === "failed" || status === "canceled";
}

export function latestContextMetrics(
  messages: readonly BotChatMessage[],
): ChatRunMetrics | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant" || message.inherited || message.question)
      continue;
    const metrics = message.runMetrics;
    if (metrics?.contextWindowTokens && metrics.contextWindowTokens > 0) {
      return metrics;
    }
    if (isTerminalMessageStatus(message.status)) return undefined;
  }
  return undefined;
}

const toolCategoryKeys = new Set<ToolCategory>([
  "file_read",
  "file_search",
  "file_modify",
  "command",
  "network",
  "mcp",
  "skill",
  "other",
]);

const toolActionKeys = new Set<ToolAction>([
  "read_file",
  "list_files",
  "search_files",
  "write_file",
  "modify_file",
  "run_tests",
  "check_project",
  "build_project",
  "format_code",
  "inspect_git",
  "execute_command",
  "fetch_web",
  "search_web",
  "call_service",
  "use_skill",
  "view_image",
  "other",
]);

export function toolCategoryOf(value?: string): ToolCategory {
  return toolCategoryKeys.has(value as ToolCategory)
    ? (value as ToolCategory)
    : "other";
}

function toolStatusOf(value?: string): ChatToolArgs["status"] {
  if (value === "completed" || value === "failed") return value;
  return "running";
}

export function toolActionOf(value?: string): ToolAction {
  return toolActionKeys.has(value as ToolAction)
    ? (value as ToolAction)
    : "other";
}

function messageIDOf(message: BotChatMessage | ChatMessage) {
  return message.id ?? "";
}

function contentRevision(message: BotChatMessage): number {
  return message.liveRevision ?? message.revision ?? -1;
}

function displayPartsOf(message: BotChatMessage): MessageDisplayPart[] {
  return Array.isArray(message.displayParts) ? message.displayParts : [];
}

function textPartOf(text?: string): ThreadAssistantMessagePart[] {
  return text ? [{ type: "text", text }] : [];
}

function processCommentaryPartOf(text?: string): ThreadAssistantMessagePart[] {
  return text
    ? [
        {
          type: "data",
          name: CHAT_PROCESS_COMMENTARY_PART,
          data: { text } satisfies ChatProcessCommentaryData,
        },
      ]
    : [];
}

function reasoningPartOf(text?: string): ThreadAssistantMessagePart[] {
  return text ? [{ type: "reasoning", text }] : [];
}

function toolPartOf(part: MessageDisplayPart): ToolCallMessagePart {
  const status = toolStatusOf(part.toolStatus);
  return {
    type: "tool-call",
    // 展示片段身份已包含调用范围，原生工具标识可能在重试时重复。
    // 审批与问答仍直接使用各自请求携带的原生 toolCallId。
    toolCallId: part.id || part.toolCallId || "unknown",
    toolName: toolCategoryOf(part.toolCategory),
    args: {
      category: toolCategoryOf(part.toolCategory),
      action: toolActionOf(part.toolAction),
      ...(part.toolLabel ? { label: part.toolLabel } : {}),
      ...(part.toolLoadingLabel ? { loadingLabel: part.toolLoadingLabel } : {}),
      ...(part.toolSafeSummary
        ? { safeSummary: part.toolSafeSummary as ToolSafeSummary }
        : {}),
      ...(part.toolApprovalResult
        ? { approvalResult: part.toolApprovalResult as ToolApprovalResult }
        : {}),
      status,
    } satisfies ChatToolArgs,
    argsText: "{}",
    ...(status === "running" ? {} : { result: {} }),
    isError: status === "failed",
  };
}

function assistantPartsOf(
  message: BotChatMessage,
): ThreadAssistantMessagePart[] {
  const displayParts = displayPartsOf(message);
  return displayParts.flatMap((part): ThreadAssistantMessagePart[] => {
    // 按当前完整片段判断可展示内容，在工具分组前跳过纯空白。
    // trim 只用于判断，原始文本与流式增量保留，避免丢失段落换行和代码缩进。
    if (part.type !== "tool" && !part.text?.trim()) return [];
    if (part.type === "text") return textPartOf(part.text);
    if (part.type === "process_commentary") {
      return processCommentaryPartOf(part.text);
    }
    if (part.type === "reasoning") return reasoningPartOf(part.text);
    if (part.type === "tool") return [toolPartOf(part)];
    return [];
  });
}

function sameSubmittedMessage(
  first: BotChatMessage,
  second: ChatMessage,
): boolean {
  return Boolean(
    first.optimistic &&
    first.submissionId &&
    first.submissionId === second.submissionId &&
    first.role === second.role,
  );
}

/** 权威快照已覆盖的乐观或临时消息退出叠层，未提交的更高修订继续保留。 */
export function uncommittedChatMessages(
  current: readonly BotChatMessage[],
  authoritative: readonly ChatMessage[],
): BotChatMessage[] {
  return current.filter(
    (message) =>
      !authoritative.some(
        (snapshot) =>
          (snapshot.id === message.id ||
            sameSubmittedMessage(message, snapshot)) &&
          (message.optimistic ||
            isTerminalMessageStatus(snapshot.status) ||
            contentRevision(snapshot) >= contentRevision(message)),
      ),
  );
}

export function mergeAuthoritativeMessages(
  current: BotChatMessage[],
  authoritative: ChatMessage[],
): BotChatMessage[] {
  const currentByID = new Map(
    current
      .filter((message) => message.id)
      .map((message) => [message.id, message]),
  );
  const merged = authoritative.map((snapshot) => {
    const local =
      currentByID.get(snapshot.id) ??
      current.find((item) => sameSubmittedMessage(item, snapshot));
    const message =
      !snapshot.createdAt && local?.createdAt
        ? { ...snapshot, createdAt: local.createdAt }
        : snapshot;
    currentByID.delete(local?.id ?? message.id);
    if (!local) return message;
    if (local.optimistic || isTerminalMessageStatus(message.status))
      return mergeTaskReceipts(message, local);
    const localRevision = contentRevision(local);
    const authoritativeRevision = contentRevision(message);
    return mergeMessageCoverage(
      local,
      message,
      localRevision > authoritativeRevision,
    );
  });

  for (const message of currentByID.values()) {
    merged.push(message);
  }
  // 仅在存在提问记录时按创建游标定位，晚到的回答不会把旧提问移到当前回复之后。
  if (merged.some((message) => message.question && message.createdSequence)) {
    merged.sort(
      (left, right) =>
        (left.createdSequence ?? Number.MAX_SAFE_INTEGER) -
        (right.createdSequence ?? Number.MAX_SAFE_INTEGER),
    );
  }
  return merged;
}

function mergeTaskReceipts(
  base: BotChatMessage,
  source: ChatMessage,
): BotChatMessage {
  const delivered = source.automaticTaskReceipts?.filter(
    (receipt) =>
      !base.automaticTaskReceipts?.some(
        (existing) => existing.receiptId === receipt.receiptId,
      ),
  );
  if (!delivered?.length) return base;
  return {
    ...base,
    readable: base.readable || source.readable,
    automaticTaskReceipts: [
      ...(base.automaticTaskReceipts ?? []),
      ...delivered,
    ],
  };
}

/** 持久元数据可以先于正文检查点到达；保留尚未被检查点覆盖的增量正文。 */
function mergeMessageCoverage(
  local: BotChatMessage,
  authoritative: ChatMessage,
  keepLive: boolean,
): BotChatMessage {
  if (keepLive && (authoritative.revision ?? -1) <= (local.revision ?? -1))
    return mergeTaskReceipts(local, authoritative);
  const next = mergeTaskReceipts(
    keepLive
      ? {
          ...local,
          ...authoritative,
          content: local.content,
          displayParts: local.displayParts,
          liveRevision: local.liveRevision,
          revision: Math.max(local.revision ?? 0, authoritative.revision ?? 0),
        }
      : authoritative,
    local,
  );
  if (
    !["completed", "failed", "canceled"].includes(authoritative.status ?? "") &&
    local.runMetrics &&
    !authoritative.runMetrics
  )
    return { ...next, runMetrics: local.runMetrics };
  return next;
}

function findMessageIndex(
  messages: BotChatMessage[],
  messageID?: string,
): number {
  if (!messageID) return -1;
  return messages.findIndex((message) => message.id === messageID);
}

export function applyChatEvent(
  messages: BotChatMessage[],
  event: ChatEvent,
  isMessageVisible: ChatMessageVisibility = () => true,
): BotChatMessage[] {
  if (event.fileChanges) {
    const index = findMessageIndex(messages, event.fileChanges.messageId);
    const current = messages[index];
    if (
      !current ||
      (current.fileChangeRecord?.version ?? 0) >=
        (event.fileChanges.record.version ?? 0)
    )
      return messages;
    const next = [...messages];
    next[index] = {
      ...current,
      fileChangeRecord: event.fileChanges.record,
      revision: Math.max(current.revision ?? 0, event.sequence ?? 0),
    };
    return next;
  }
  if (event.live) {
    const index = findMessageIndex(messages, event.live.messageId);
    if (index < 0) return messages;
    const current = messages[index];
    if (!current) return messages;
    const next = applyChatLiveFrame(current, event.live);
    if (next === current) return messages;
    const updated = [...messages];
    updated[index] = next;
    return updated;
  }
  if (!event.message) return messages;
  const matchedIndex = findMessageIndex(messages, event.message.id);
  const snapshot = event.message;
  const index =
    matchedIndex >= 0
      ? matchedIndex
      : messages.findIndex((item) => sameSubmittedMessage(item, snapshot));
  const currentMessage = index >= 0 ? messages[index] : undefined;
  const authoritative: BotChatMessage = {
    ...snapshot,
    createdAt: chatEventCreatedAt(event, currentMessage?.createdAt),
    updatedAt: snapshot.updatedAt ?? event.recordedAt,
    optimistic: false,
  };
  if (!isMessageVisible(authoritative)) return messages;
  const delivery =
    event.type === "execution.delivery" &&
    authoritative.role === "assistant" &&
    isTerminalMessageStatus(authoritative.status);
  if (event.type === "execution.delivery") {
    if (!currentMessage) return messages;
    if ((currentMessage.revision ?? -1) >= (authoritative.revision ?? -1)) {
      const merged = mergeMessageCoverage(currentMessage, authoritative, true);
      if (merged === currentMessage) return messages;
      const next = [...messages];
      next[index] = merged;
      return next;
    }
  }
  if (
    currentMessage &&
    ["completed", "failed", "canceled"].includes(currentMessage.status ?? "") &&
    !delivery &&
    !isTerminalEvent(event)
  )
    return messages;
  // 执行终态是已提交的权威边界，即使修订号落后也必须接管实时快照。
  if (
    currentMessage &&
    !delivery &&
    !isTerminalEvent(event) &&
    contentRevision(currentMessage) > contentRevision(authoritative)
  ) {
    const next = [...messages];
    next[index] = mergeMessageCoverage(currentMessage, authoritative, true);
    return next;
  }

  // 流式更新只替换命中的消息，保留历史消息引用，让消费方可以跳过
  // 已稳定消息的转换和渲染。
  const next = [...messages];
  if (currentMessage)
    next[index] =
      delivery || isTerminalEvent(event)
        ? mergeTaskReceipts(authoritative, currentMessage)
        : mergeMessageCoverage(currentMessage, authoritative, false);
  else next.push(authoritative);
  return next;
}

/** 同一输入的乐观消息与权威消息在上下文接管期间保持相同的助手呈现位置。 */
export function isLatestAssistantMessage(
  message: Pick<ThreadMessageLike, "id" | "role" | "metadata">,
  messages: readonly Pick<ThreadMessageLike, "id" | "role" | "metadata">[],
): boolean {
  const latest = messages.findLast((item) => item.role === "assistant");
  if (!latest || message.role !== "assistant") return false;
  if (message.id && latest.id === message.id) return true;
  // 两个真实消息始终按真实身份区分；输入身份只补齐乐观到权威的接管窗口。
  if (
    (message.metadata?.isOptimistic === true) ===
    (latest.metadata?.isOptimistic === true)
  )
    return false;
  const submissionId = message.metadata?.custom?.submissionId;
  return (
    typeof submissionId === "string" &&
    submissionId !== "" &&
    latest.metadata?.custom?.submissionId === submissionId
  );
}

export function toThreadMessage(
  message: BotChatMessage,
  incompleteErrorText = "",
): ThreadMessageLike {
  const role = message.role === "assistant" ? "assistant" : "user";
  const failure =
    message.status === "failed"
      ? runtimeFailurePresentation(
          message.errorCode,
          message.errorMessage,
          message.errorParams,
          message.errorMessageSource,
        )
      : undefined;
  const errorMessage =
    failure?.message || message.errorMessage?.trim() || incompleteErrorText;
  const isTerminal = isTerminalMessageStatus(message.status);
  const content =
    role === "assistant"
      ? assistantPartsOf(message)
      : [{ type: "text" as const, text: message.content ?? "" }];
  return {
    id: messageIDOf(message),
    role,
    content,
    createdAt: message.createdAt ? new Date(message.createdAt) : undefined,
    metadata: {
      isOptimistic: message.optimistic,
      custom: {
        isTerminal,
        ...(message.submissionId ? { submissionId: message.submissionId } : {}),
        ...(failure
          ? {
              failureMessage: errorMessage,
              failureCode: message.errorCode,
              executionId: message.executionId,
            }
          : {}),
        ...(message.runMetrics ? { runMetrics: message.runMetrics } : {}),
        ...(message.plugins?.length ? { plugins: message.plugins } : {}),
        ...(message.skills?.length ? { skills: message.skills } : {}),
        ...(message.connectors?.length
          ? { connectors: message.connectors }
          : {}),
        ...(message.codeReferences?.length
          ? { codeReferences: message.codeReferences }
          : {}),
      },
    },
    attachments: (message.attachments ?? []).map((attachment, index) => ({
      id: `${message.id}:attachment:${index}`,
      type: attachment.mediaType?.startsWith("image/") ? "image" : "file",
      name: attachment.name ?? attachment.path ?? "attachment",
      contentType: attachment.mediaType,
      status: { type: "complete" },
      content: [
        {
          type: "file",
          filename: attachment.name,
          data: attachment.path ?? "",
          mimeType: attachment.mediaType || "application/octet-stream",
        },
      ],
    })),
    status:
      role === "user"
        ? undefined
        : message.status === "completed"
          ? { type: "complete", reason: "stop" }
          : message.status === "failed"
            ? {
                type: "incomplete",
                reason: "error",
                error: { message: errorMessage },
              }
            : message.status === "canceled"
              ? { type: "incomplete", reason: "cancelled" }
              : { type: "running" },
  };
}

export function isTerminalEvent(event: ChatEvent): boolean {
  return (
    event.type === "execution.completed" ||
    event.type === "execution.failed" ||
    event.type === "execution.canceled"
  );
}
