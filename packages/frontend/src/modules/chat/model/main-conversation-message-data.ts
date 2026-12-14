import { useMemo } from "react";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import type { GetWakerResponse } from "@/shared/api/generated/types.gen";
import {
  authorizedSourceChat,
  sourceScopeOptions,
  type ConversationSubject,
  type PublicMessage,
} from "../api/main-conversation";
import type { MainConversationWork } from "./main-conversation-message-group";

export type MainConversationProfile = Pick<GetWakerResponse, "name" | "avatar">;
export type MainConversationFileScope = Pick<
  NonNullable<ReturnType<typeof authorizedSourceChat>>,
  "id" | "workspaceDirectory" | "additionalWorkingDirectories"
>;

function profile({ name, avatar }: GetWakerResponse): MainConversationProfile {
  return { name, avatar };
}

function collectProfiles(
  results: UseQueryResult<MainConversationProfile, unknown>[],
) {
  return results.map(({ data }) => data);
}

function selectFileScope(snapshot: Parameters<typeof authorizedSourceChat>[1]) {
  if (!snapshot) return undefined;
  const { id, workspaceDirectory, additionalWorkingDirectories, accessDenied } =
    snapshot;
  return { id, workspaceDirectory, additionalWorkingDirectories, accessDenied };
}

function collectFileScopes(
  results: UseQueryResult<ReturnType<typeof selectFileScope>, unknown>[],
) {
  return results.map(({ data, error, isError }) => ({ data, error, isError }));
}

/** 一个时间线为每个实际展示的伙伴持有一个查询观察者。 */
export function useMainConversationProfiles(wakerIds: ReadonlySet<string>) {
  const queries = useMemo(
    () =>
      [...wakerIds].map((wakerId) => ({
        ...getWakerOptions({ path: { wakerId } }),
        select: profile,
      })),
    [wakerIds],
  );
  const profiles = useQueries({ queries, combine: collectProfiles });
  return useMemo(
    () => new Map([...wakerIds].map((id, index) => [id, profiles[index]])),
    [profiles, wakerIds],
  );
}

export function useMainConversationFileScopes(
  subject: ConversationSubject,
  workChatIds: ReadonlySet<string>,
  staleTime?: number,
) {
  const queries = useMemo(
    () =>
      [...workChatIds].map((id) => ({
        ...sourceScopeOptions(subject, id),
        select: selectFileScope,
        ...(staleTime === undefined ? {} : { staleTime }),
      })),
    [subject, workChatIds, staleTime],
  );
  const scopes = useQueries({
    queries,
    combine: collectFileScopes,
  });
  const byId = useMemo(() => {
    const entries = new Map<
      string,
      {
        scope: MainConversationFileScope;
        hasError: boolean;
      }
    >();
    for (const [index, id] of [...workChatIds].entries()) {
      const result = scopes[index];
      const scope = authorizedSourceChat(id, result?.data, result?.error);
      if (scope) entries.set(id, { scope, hasError: result?.isError ?? false });
    }
    return entries;
  }, [scopes, workChatIds]);
  return { byId, queries };
}

/** 个人主会话引用已公开回信时使用实际发送伙伴的身份。 */
export function partnerReplyAuthorId(
  subject: ConversationSubject,
  row: PublicMessage,
) {
  if (
    subject.subjectType === "waker" &&
    row.role === "assistant" &&
    row.sourceReadOnly &&
    row.sourceWakerId &&
    row.sourceWakerId !== subject.subjectId
  )
    return row.sourceWakerId;
}

export function publicMessageProfileId(
  subject: ConversationSubject,
  row: PublicMessage,
  continued?: boolean,
) {
  if (row.role === "user") return row.memberWakerId;
  if (row.role !== "assistant") return;
  if (continued) return;
  return subject.subjectType === "waker"
    ? subject.subjectId
    : row.sourceWakerId;
}

export function isDefaultConversationReply(row: PublicMessage | undefined) {
  return Boolean(
    row?.role === "assistant" &&
    !row.sourceChatId &&
    !row.sourceReadOnly &&
    row.replyToMessageId &&
    !row.originalWork &&
    !row.workflowRun,
  );
}

export function publicMessageContent(row: PublicMessage) {
  return row.role === "user" ? (row.inputContent ?? row.content) : row.content;
}

export function publicMessageFileScopeId(row: PublicMessage) {
  if (
    !row.id ||
    (row.role !== "user" && row.role !== "assistant") ||
    row.sourceReadOnly ||
    !row.sourceChatId
  )
    return;
  if (
    row.attachments?.length ||
    row.codeReferences?.length ||
    /\]\(|\]\[|^\s*\[[^\]]+\]:/m.test(publicMessageContent(row) ?? "")
  )
    return row.sourceChatId;
}

export function usePublicConversationMessageData(
  subject: ConversationSubject,
  rows: readonly {
    row: PublicMessage;
    continued: boolean;
    timeDivider?: Date;
  }[],
  inTimeline: boolean,
  activeWork?: readonly MainConversationWork[],
) {
  const { wakerIds, workChatIds } = useMemo(() => {
    const wakerIds = new Set<string>();
    const workChatIds = new Set<string>();
    for (const { row, continued, timeDivider } of rows) {
      if (!row.id) continue;
      const partnerId = publicMessageProfileId(
        subject,
        row,
        continued && !(inTimeline && timeDivider),
      );
      if (partnerId) wakerIds.add(partnerId);
      if (row.partnerWakerId) wakerIds.add(row.partnerWakerId);
      const replyAuthorId = partnerReplyAuthorId(subject, row);
      if (replyAuthorId) wakerIds.add(replyAuthorId);
      const scopeId = publicMessageFileScopeId(row);
      if (scopeId) workChatIds.add(scopeId);
    }
    for (const work of activeWork ?? []) {
      if (!work.executionId || work.defaultConversation) continue;
      const id =
        subject.subjectType === "waker"
          ? subject.subjectId
          : work.sourceWakerId;
      if (id) wakerIds.add(id);
    }
    return { wakerIds, workChatIds };
  }, [subject, rows, inTimeline, activeWork]);
  const profiles = useMainConversationProfiles(wakerIds);
  const { byId: fileScopes } = useMainConversationFileScopes(
    subject,
    workChatIds,
    Infinity,
  );
  return { profiles, fileScopes };
}
