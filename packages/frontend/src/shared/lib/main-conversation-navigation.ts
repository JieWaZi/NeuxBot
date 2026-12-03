import type { ChatSceneOwner } from "@/shared/workspace/app-scene-model";

export type ConversationAddress = ChatSceneOwner & { conversationId?: string };

export function teamConversationTabId(conversationId: string) {
  return `team-conversation:${conversationId}`;
}

export type ConversationSubject = {
  subjectType: ChatSceneOwner["kind"];
  subjectId: string;
  conversationId?: string;
};

export function conversationSubject({
  kind,
  id,
  conversationId,
}: ConversationAddress): ConversationSubject {
  return {
    subjectType: kind,
    subjectId: id,
    ...(conversationId ? { conversationId } : {}),
  };
}

export function conversationAddress(
  subject: ConversationSubject,
): ConversationAddress {
  return {
    kind: subject.subjectType,
    id: subject.subjectId,
    conversationId: subject.conversationId,
  };
}

export function conversationKeyParts(subject: ConversationSubject) {
  return [
    subject.subjectType,
    subject.subjectId,
    ...(subject.conversationId ? [subject.conversationId] : []),
  ] as const;
}

export function conversationRequest(subject: ConversationSubject) {
  const { conversationId, ...path } = subject;
  return { path, ...(conversationId ? { query: { conversationId } } : {}) };
}

export type ConversationDestination = ConversationAddress & {
  workChatId?: string;
  defaultConversation?: boolean;
  messageId?: string;
  publicationId?: string;
  recordMessageId?: string;
  request?: MainConversationRequestTarget;
};

export type MainConversationRequestTarget = {
  workChatId: string;
  requestId: string;
};

/** 来源隶属于原对话页签，切换工作只改变该页签中的地址。 */
export function mainConversationHref({
  kind,
  id,
  conversationId,
  workChatId,
  defaultConversation,
  messageId,
  publicationId,
  recordMessageId,
  request,
}: ConversationDestination) {
  const scope =
    kind === "team" && conversationId
      ? `/${encodeURIComponent(conversationId)}`
      : "";
  const main = `/chat/main/${kind}/${encodeURIComponent(id)}${scope}`;
  if (workChatId) {
    const params = new URLSearchParams({ source: workChatId });
    if (publicationId) params.set("publication", publicationId);
    else if (messageId) params.set("message", messageId);
    return `${main}?${params}`;
  }
  if (recordMessageId)
    return `${main}?${new URLSearchParams({ record: recordMessageId })}`;
  if (defaultConversation && kind === "waker") return `${main}?default=1`;
  if (request)
    return `${main}?${new URLSearchParams({ request: request.requestId, requestChat: request.workChatId })}`;
  if (messageId)
    return `${main}?${new URLSearchParams({ message: messageId })}`;
  return main;
}

export function mainConversationAddress(
  pathname: string,
): ConversationAddress | undefined {
  const match =
    /^\/chat\/main\/(waker|team)\/([^/]+)(?:\/([0-9a-f]{32}))?$/.exec(pathname);
  const kind = match?.[1];
  if ((kind !== "waker" && kind !== "team") || !match?.[2]) return;
  if (kind === "waker" && match[3]) return;
  try {
    return {
      kind,
      id: decodeURIComponent(match[2]),
      ...(match[3] ? { conversationId: match[3] } : {}),
    };
  } catch {
    return undefined;
  }
}

export function mainConversationSourceId(params: URLSearchParams) {
  return params.get("source") || undefined;
}

export function mainConversationRecordId(params: URLSearchParams) {
  return params.get("record") || undefined;
}

export function mainConversationDefaultView(
  kind: ChatSceneOwner["kind"],
  params: URLSearchParams,
) {
  return kind === "waker" && params.get("default") === "1";
}

export function mainConversationRequestTarget(params: URLSearchParams) {
  const requestId = params.get("request");
  const workChatId = params.get("requestChat");
  return requestId && workChatId ? { requestId, workChatId } : undefined;
}
