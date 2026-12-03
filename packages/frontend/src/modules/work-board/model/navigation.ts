import type { WorkBoardEntry as Entry } from "../api/queries";
import { chatHref } from "@/shared/lib/chat-navigation";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsWorkBoardAttention as Attention } from "@/shared/api/generated/types.gen";

export function workEntryHref(entry: Entry, result = false) {
  if (entry.ownerKind === "team_thread") return "/work-board";
  if (entry.ownerKind === "main_conversation") {
    const owner = mainConversationWorkOwner(entry);
    return owner
      ? mainConversationHref({
          ...owner,
          messageId: result ? entry.firstUnreadMessageID : undefined,
        })
      : "/work-board";
  }
  if (entry.ownerKind === "automatic_run")
    return `/automatic-tasks/${entry.automaticTaskId}?run=${entry.ownerId}`;
  if (entry.ownerKind === "workflow_run")
    return `/workflows/${entry.workflowId}/runs/${entry.ownerId}${result ? "?result=1" : ""}`;
  if (entry.ownerKind === "chat" && entry.workflowId && entry.chatId) {
    const params = new URLSearchParams({ chat: entry.chatId });
    if (result && entry.firstUnreadMessageID)
      params.set("message", entry.firstUnreadMessageID);
    return `/workflows/${entry.workflowId}?${params}`;
  }
  const base = chatHref(
    entry.chatId ?? entry.ownerId ?? "",
    entry.wakerId ?? "",
    entry.channelId,
  );
  const id = result ? entry.firstUnreadMessageID : undefined;
  return id
    ? `${base}${base.includes("?") ? "&" : "?"}message=${encodeURIComponent(id)}`
    : base;
}

export function mainConversationWorkOwner(
  entry: Pick<Entry, "ownerKind" | "channelId" | "wakerId" | "conversationId">,
) {
  if (entry.ownerKind !== "main_conversation") return;
  if (entry.channelId)
    return {
      kind: "team" as const,
      id: entry.channelId,
      ...(entry.conversationId ? { conversationId: entry.conversationId } : {}),
    };
  if (entry.wakerId) return { kind: "waker" as const, id: entry.wakerId };
}

export type WorkAttentionTarget = Attention;

export function workAttentionHref(entry: WorkAttentionTarget) {
  if (entry.ownerKind === "team_thread") return "/work-board?mode=action";
  const request = entry.requestId ?? entry.id ?? "";
  if (entry.ownerKind === "main_conversation") {
    const owner = mainConversationWorkOwner(entry);
    return owner
      ? mainConversationHref({
          ...owner,
          request:
            entry.chatId && request
              ? { workChatId: entry.chatId, requestId: request }
              : undefined,
        })
      : "/work-board";
  }
  if (entry.workflowId && entry.chatId && !entry.runId) {
    const params = new URLSearchParams({
      chat: entry.chatId,
      request,
    });
    return `/workflows/${entry.workflowId}?${params}`;
  }
  if (entry.ownerKind === "workflow_run" && !entry.chatId) {
    const params = new URLSearchParams({ request });
    if (entry.instanceId) params.set("instance", entry.instanceId);
    return `/workflows/${entry.workflowId}/runs/${entry.runId}?${params}`;
  }
  return `${chatHref(entry.chatId ?? "", entry.wakerId ?? "", entry.channelId)}&request=${encodeURIComponent(request)}`;
}
