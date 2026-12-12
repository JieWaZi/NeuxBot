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

export function mainConversationKey(
  subject: ConversationSubject,
  defaultConversation = false,
) {
  return [
    defaultConversation ? "main-conversation-default" : "main-conversation",
    ...conversationKeyParts(subject),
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

/** 默认会话的地址保留来源定位，同时标识独立页签。 */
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
  const params = new URLSearchParams();
  if (workChatId) {
    params.set("source", workChatId);
    if (publicationId) params.set("publication", publicationId);
    else if (messageId) params.set("message", messageId);
  } else if (recordMessageId) {
    params.set("record", recordMessageId);
  } else if (defaultConversation && kind === "waker") {
    return `${main}?default=1`;
  } else if (request) {
    params.set("request", request.requestId);
    params.set("requestChat", request.workChatId);
  } else if (messageId) {
    params.set("message", messageId);
  }
  if (defaultConversation && (workChatId || recordMessageId))
    params.set("default", "1");
  return params.size ? `${main}?${params}` : main;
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

/** 工作页签沿用授权来源，消息定位不改变同一来源的页签身份。 */
export function mainConversationWorkTabId(
  address: ConversationAddress,
  params: URLSearchParams,
) {
  const source = mainConversationSourceId(params);
  const publication = params.get("publication");
  if (
    !source ||
    (!publication && mainConversationDefaultView(address.kind, params))
  )
    return;
  const identity = [
    address.kind,
    address.id,
    address.conversationId ?? "",
    source,
    ...(publication ? [publication] : []),
  ];
  return `work:${identity.map(encodeURIComponent).join(":")}`;
}

export function mainConversationRecordId(params: URLSearchParams) {
  return params.get("record") || undefined;
}

export function mainConversationDefaultView(
  kind: ChatSceneOwner["kind"],
  params: URLSearchParams,
) {
  return (
    params.get("default") === "1" &&
    (kind === "waker" || Boolean(params.get("source") || params.get("record")))
  );
}

export function mainConversationRequestTarget(params: URLSearchParams) {
  const requestId = params.get("request");
  const workChatId = params.get("requestChat");
  return requestId && workChatId ? { requestId, workChatId } : undefined;
}
