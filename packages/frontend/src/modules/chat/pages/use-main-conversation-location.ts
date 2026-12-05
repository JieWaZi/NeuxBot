import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { GetMainConversationResponse } from "@/shared/api/generated/types.gen";
import {
  conversationAccessError,
  locatedMainConversationOptions,
  type ConversationSubject,
  type PublicMessage,
} from "../api/main-conversation";

const emptyPages: GetMainConversationResponse[] = [];

function messageIndex(pages: readonly GetMainConversationResponse[]) {
  const index = new Map<PublicMessage["id"], PublicMessage>();
  for (const page of pages.toReversed()) {
    for (const message of page.messages ?? []) index.set(message.id, message);
  }
  return index;
}

function useLocatedWindow(
  subject: ConversationSubject,
  target: string | undefined,
  revokedAt: number,
  requested: boolean,
  active: boolean,
) {
  const options = useMemo(
    () => locatedMainConversationOptions(subject, target ?? "", revokedAt),
    [subject, target, revokedAt],
  );
  const query = useInfiniteQuery({
    ...options,
    enabled: active && requested,
    subscribed: active && requested,
    retry: false,
  });
  const anchor = requested
    ? query.data?.pages[
        query.data.pageParams.findIndex(
          (parameter) =>
            typeof parameter === "object" &&
            parameter !== null &&
            "aroundMessageId" in parameter,
        )
      ]
    : undefined;
  // 旧 Core 会把定位请求当作普通首页。只在它明确支持定位时采用这批消息。
  const supported =
    anchor?.hasNewer !== undefined && !conversationAccessError(anchor);
  return {
    options,
    query,
    supported,
    pages: supported ? (query.data?.pages ?? emptyPages) : emptyPages,
    pending: requested && active && query.isPending,
    error: requested && !anchor ? query.error : undefined,
  };
}

export function useMainConversationLocation({
  subject,
  requestedId,
  recordId,
  resolveAssignment,
  latestPages = emptyPages,
  active,
  canRead,
  revokedAt,
}: {
  subject: ConversationSubject;
  requestedId?: string;
  recordId?: string;
  resolveAssignment: boolean;
  latestPages?: GetMainConversationResponse[];
  active: boolean;
  canRead: boolean;
  revokedAt: number;
}) {
  const latest = useMemo(() => messageIndex(latestPages), [latestPages]);
  const existing = requestedId ? latest.get(requestedId) : undefined;
  const alias =
    resolveAssignment && existing?.role === "assignment"
      ? existing.replyToMessageId
      : undefined;
  const targetId = recordId ?? alias ?? requestedId;
  const requested = Boolean(targetId && !latest.has(targetId) && canRead);
  const original = useLocatedWindow(
    subject,
    targetId,
    revokedAt,
    requested,
    active,
  );
  const originInput =
    resolveAssignment && !recordId && !alias && targetId
      ? original.pages
          .flatMap((page) => page.messages ?? [])
          .find((row) => row.id === targetId && row.role === "assignment")
          ?.replyToMessageId
      : undefined;
  // 交办链接实际定位到用户交办。原话超出上下文窗口时直接按其身份定位。
  const needsInput = Boolean(
    canRead &&
    originInput &&
    originInput !== targetId &&
    !latest.has(originInput) &&
    !original.pages.some((page) =>
      page.messages?.some(({ id }) => id === originInput),
    ),
  );
  const input = useLocatedWindow(
    subject,
    originInput,
    revokedAt,
    needsInput,
    active,
  );
  const window =
    needsInput && (input.pending || input.error || input.supported)
      ? input
      : original;
  const { pages, options, query } = window;
  const { byId, gapBeforeId, locationFirst } = useMemo(() => {
    const index = messageIndex(pages);
    if (!index.size)
      return { byId: latest, gapBeforeId: undefined, locationFirst: false };

    const newer = [...latest.values()];
    const located = [...index.values()];
    const min = (messages: PublicMessage[]) =>
      messages.reduce(
        (first, message) => Math.min(first, message.sequence ?? Infinity),
        Infinity,
      );
    const firstSequence = min(newer);
    const lastLocated = located.reduce(
      (last, message) => Math.max(last, message.sequence ?? -Infinity),
      -Infinity,
    );
    const gapBeforeId =
      pages[0]?.hasNewer && lastLocated + 1 < firstSequence
        ? newer.find((row) => row.sequence === firstSequence)?.id
        : undefined;
    // 同一消息在两端重合时，以正常历史的权威快照为准。
    for (const [id, message] of latest) index.set(id, message);
    const ordered = [...index.entries()].sort(
      ([, a], [, b]) => (a.sequence ?? 0) - (b.sequence ?? 0),
    );
    return {
      byId: new Map(ordered),
      gapBeforeId,
      locationFirst: min(located) < firstSequence,
    };
  }, [latest, pages]);

  const messages = useMemo(() => [...byId.values()], [byId]);
  const timelinePages = useMemo(
    () => (pages.length ? [...latestPages, ...pages] : latestPages),
    [latestPages, pages],
  );
  return {
    byId,
    messages,
    timelinePages,
    targetId: originInput ?? targetId,
    lookupId: window === input ? originInput : targetId,
    lookupPending: window.pending,
    lookupError: window.error,
    supported: original.supported || input.supported,
    locationFirst,
    gapBeforeId,
    options,
    query,
  };
}
