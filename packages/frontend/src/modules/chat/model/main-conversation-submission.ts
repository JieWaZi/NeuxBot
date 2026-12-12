import { useMutationState } from "@tanstack/react-query";
import { useLayoutEffect, useMemo } from "react";
import type {
  GithubComJieWaZiNeuxBotServerApisChatsMessageRequest as ChatMessageRequest,
  SendMainConversationMessageData,
} from "@/shared/api/generated/types.gen";
import {
  conversationSubmissionKey,
  type captureConversationCommand,
  type ConversationSubject,
  type PendingMainConversationInput,
  type PublicMessage,
} from "../api/main-conversation";
import type { BotChatMessage } from "../runtime/chat-projection";

type MainConversationSubmissionRequest = {
  message: ChatMessageRequest;
  submissionId: string;
  replyId?: string;
  memberWakerId?: string;
  historySourceChatId?: string;
  workspace?: Pick<
    SendMainConversationMessageData["body"],
    "projectId" | "workingDirectory" | "useManagedWorkspace"
  >;
};

export type MainConversationSubmission = {
  request: MainConversationSubmissionRequest;
  preview?: PublicMessage;
  signal?: AbortSignal;
  publicCommand: ReturnType<typeof captureConversationCommand>;
  sourceCommand?: ReturnType<typeof captureConversationCommand>;
};

// 预览由权威历史接管后，原请求的待确认状态与重试都不能再次补出该行。
const coveredByHistory = new WeakSet<MainConversationSubmissionRequest>();

type MainConversationSubmissionResult = {
  receipt?: PublicMessage;
  historyUpdates: number;
};

export function pendingMainConversationMessage(
  input: PendingMainConversationInput,
  conversationId: string | undefined,
): PublicMessage {
  return {
    id: input.id,
    conversationId,
    role: "user",
    content: input.content,
    sourceChatId: input.workChatId,
    memberWakerId: input.memberWakerId,
    replyToMessageId: input.replyToMessageId,
    createdAt: input.createdAt,
    failureCode: input.failureCode,
  };
}

export async function mainConversationInputId(
  conversationId: string | undefined,
  submissionId: string,
): Promise<string> {
  let id = `submission:${submissionId}`;
  if (conversationId && crypto.subtle) {
    // 与 Core 的 UserMessageID 使用同一身份，使事件可以在 HTTP 回执之前接管该行。
    const parts = JSON.stringify(["user", conversationId, submissionId]);
    const digest = await crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(parts))
      .catch(() => undefined);
    if (digest) {
      id = Array.from(new Uint8Array(digest, 0, 16), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("");
    }
  }
  return id;
}

export async function mainConversationUserPreview(
  conversationId: string | undefined,
  submissionId: string,
  message: BotChatMessage,
  workChatId: string | undefined,
  replyId: string | undefined,
  memberWakerId?: string,
): Promise<PublicMessage> {
  return {
    id: await mainConversationInputId(conversationId, submissionId),
    conversationId,
    role: "user",
    content: message.content,
    createdAt: message.updatedAt,
    sourceChatId: workChatId,
    memberWakerId,
    replyToMessageId: workChatId ? undefined : replyId,
    attachments: message.attachments?.map(({ name, mediaType }) => ({
      name,
      mediaType,
    })),
    attachmentOnly: message.attachmentOnly,
    codeReferences: message.codeReferences,
    codeReferenceOnly: message.codeReferenceOnly,
  };
}

function placeInputsBySendTime(rows: PublicMessage[], hasEarlier: boolean) {
  const firstLoadedTime = rows.find((row) => row.sequence)?.createdAt;
  const timeline: PublicMessage[] = [];
  const inputs: PublicMessage[] = [];
  let latestTime = 0;
  for (const row of rows) {
    const time = row.createdAt ?? 0;
    const publishedAfterLaterMessages =
      row.role === "user" && time > 0 && time < latestTime;
    if (row.role !== "user" || (row.sequence && !publishedAfterLaterMessages)) {
      timeline.push(row);
      latestTime = Math.max(latestTime, time);
    } else if (
      row.sequence ||
      !row.failureCode ||
      !hasEarlier ||
      firstLoadedTime === undefined ||
      (row.createdAt ?? Infinity) >= firstLoadedTime
    ) {
      inputs.push(row);
    }
  }
  if (timeline.length === rows.length) return rows;
  // 排队中的输入和延迟公开的输入都沿用发送时间。其他消息沿用公开序号。
  inputs.sort(
    (left, right) =>
      (left.createdAt ?? Infinity) - (right.createdAt ?? Infinity),
  );
  const ordered: PublicMessage[] = [];
  let next = 0;
  for (const row of timeline) {
    while (next < inputs.length) {
      const input = inputs[next];
      if (!input || (input.createdAt ?? Infinity) >= (row.createdAt ?? 0))
        break;
      ordered.push(input);
      next++;
    }
    ordered.push(row);
  }
  return [...ordered, ...inputs.slice(next)];
}

/** 同一提交的预览及回执只补足权威历史还未覆盖的内容。 */
export function useMainConversationSubmissions(
  subject: ConversationSubject,
  conversationId: string | undefined,
  committed: PublicMessage[],
  hasEarlier: boolean,
  historyUpdates: number,
  revokedAt: number,
  defaultConversation = false,
) {
  const submissions = useMutationState({
    filters: {
      mutationKey: conversationSubmissionKey(subject, defaultConversation),
      exact: true,
    },
    select: (mutation) => {
      const { state } = mutation;
      const result =
        state.status === "success"
          ? (state.data as MainConversationSubmissionResult | undefined)
          : undefined;
      const pending = state.status === "pending";
      return pending || result?.receipt
        ? {
            input: state.variables as MainConversationSubmission | undefined,
            result,
            pending,
          }
        : undefined;
    },
  });
  const { previews, runtimeByInput } = useMemo(() => {
    const runtimeByInput = new Map<string, string>();
    const previews = submissions.flatMap((submission) => {
      if (!submission) return [];
      const { input, result, pending } = submission;
      const row = input?.preview;
      if (
        !input ||
        input.publicCommand.revokedAt !== revokedAt ||
        !row?.id ||
        row.conversationId !== conversationId
      )
        return [];
      const receipt = result?.receipt;
      const id = receipt?.id ?? row.id;
      if (input.request.message.runtimeId)
        runtimeByInput.set(id, input.request.message.runtimeId);
      return [{ request: input.request, row, receipt, id, result, pending }];
    });
    return { previews, runtimeByInput };
  }, [conversationId, revokedAt, submissions]);
  const messages = previews.length
    ? new Map(committed.map((row) => [row.id, row]))
    : undefined;
  const confirmed: MainConversationSubmissionRequest[] = [];
  const appended = new Set<string>();
  const oldest = committed[0]?.sequence;
  let pendingMainInputs: Set<string> | undefined;
  let changed = false;
  for (const { request, row, receipt, id, result, pending } of previews) {
    if (!messages) break;
    const current = messages.get(id);
    if (current) {
      if (!appended.has(id) && !coveredByHistory.has(request))
        confirmed.push(request);
      if (
        current.inputContent === undefined &&
        (row.attachments?.length || row.codeReferences?.length)
      ) {
        messages.set(id, {
          ...current,
          inputContent: row.content,
          attachments: row.attachments,
          attachmentOnly: row.attachmentOnly,
          codeReferences: row.codeReferences,
          codeReferenceOnly: row.codeReferenceOnly,
        });
        changed = true;
      }
      continue;
    }
    // 确认后更新的权威历史决定消息是否仍可见，旧回执只能填补对账失败。
    if (
      coveredByHistory.has(request) ||
      (result && historyUpdates > result.historyUpdates)
    )
      continue;
    if (
      hasEarlier &&
      oldest !== undefined &&
      receipt?.sequence !== undefined &&
      receipt.sequence < oldest
    )
      continue;
    messages.set(id, {
      ...row,
      ...receipt,
      inputContent: row.content,
    });
    appended.add(id);
    if (pending && !row.sourceChatId) {
      pendingMainInputs ??= new Set();
      pendingMainInputs.add(id);
    }
    changed = true;
  }
  useLayoutEffect(() => {
    for (const request of confirmed) coveredByHistory.add(request);
  });
  const rows =
    changed && messages
      ? [...messages.values()].sort(
          (left, right) =>
            (left.sequence ?? Infinity) - (right.sequence ?? Infinity),
        )
      : committed;
  const timeline = useMemo(
    () => placeInputsBySendTime(rows, hasEarlier),
    [rows, hasEarlier],
  );
  return { messages: timeline, pendingMainInputs, runtimeByInput };
}
