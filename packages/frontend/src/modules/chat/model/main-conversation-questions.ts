import type { GetMainConversationResponse } from "@/shared/api/generated/types.gen";
import type { PublicMessage } from "../api/main-conversation";

export type MainConversationQuestion = NonNullable<
  GetMainConversationResponse["teamQuestions"]
>[number];

/** 用问题创建时间插入团队时间线，提交结果和翻页均沿用同一问题身份。 */
export function mainConversationQuestionEvents(
  pages: readonly GetMainConversationResponse[],
  messages: readonly PublicMessage[],
) {
  const byId = new Map<string, MainConversationQuestion>();
  for (const page of pages) {
    for (const question of page.teamQuestions ?? []) {
      const id = JSON.stringify([
        "main-question",
        question.workChatId,
        question.executionId,
        question.elicitationId,
      ]);
      const current = byId.get(id);
      if (!current || (!current.result && question.result))
        byId.set(id, question);
    }
  }
  const events = [...byId].map(([id, question]) => ({
    id,
    question,
    createdAt: question.requestedAt ?? 0,
    beforeMessageId: undefined as string | undefined,
    afterMessageId: undefined as string | undefined,
  }));
  events.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  let cursor = 0;
  for (const event of events) {
    if (!event.createdAt) {
      event.afterMessageId = event.question.inputMessageId;
      continue;
    }
    while (cursor < messages.length) {
      const row = messages[cursor];
      if (
        row?.id &&
        ((row.createdAt ?? 0) > event.createdAt ||
          (row.createdAt === event.createdAt &&
            row.role === "assistant" &&
            row.sourceChatId === event.question.workChatId &&
            row.forkExecutionId === event.question.executionId))
      ) {
        event.beforeMessageId = row.id;
        break;
      }
      cursor++;
    }
  }
  return events;
}
