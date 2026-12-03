import { expect, it } from "vitest";
import { mainConversationMessageGroups } from "./main-conversation-message-group";

it("旧结案从同来源的执行身份找回实际续办，自动回件沿用该交办", () => {
  const source = { sourceChatId: "work", sourceWakerId: "partner" };
  const conclusion = {
    ...source,
    role: "assistant",
    replyToMessageId: "root",
  };
  const { rows } = mainConversationMessageGroups([
    { ...source, id: "root", sequence: 1, role: "user" },
    { ...source, id: "followup", sequence: 2, role: "user" },
    {
      ...conclusion,
      id: "legacy-report",
      sequence: 3,
      forkExecutionId: "followup",
    },
    {
      ...conclusion,
      id: "resume",
      sequence: 4,
      forkExecutionId: "later",
      replyToMessageId: "followup",
    },
    { ...conclusion, id: "other", sequence: 5, forkExecutionId: "different" },
  ]);
  expect(rows.map(({ continued }) => continued)).toEqual([
    false,
    false,
    false,
    true,
    false,
  ]);
  expect(rows[1]?.showWorkRecord).toBe(false);
});
