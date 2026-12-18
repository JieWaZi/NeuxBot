import { expect, it } from "vitest";
import { mainConversationMessageGroups } from "./main-conversation-message-group";

it("团队中原交办尚未翻到的运行仍保留独立等待", () => {
  const visible = { id: "new", role: "user", sourceChatId: "new-work" };
  const oldWork = {
    workChatId: "old-work",
    sourceWakerId: "old-member",
    executionId: "old-execution",
    inputMessageId: "older-input",
    hasPublicReply: false,
  };
  const { rows, trailingWaits } = mainConversationMessageGroups(
    [visible],
    [oldWork],
    new Set([visible.id]),
  );
  expect(rows[0]?.awaitingReply).toBe(true);
  expect(trailingWaits).toEqual([oldWork]);
});

it("旧结案从同来源的执行身份找回实际续办，自动回件沿用该交办", () => {
  const source = { sourceChatId: "work", sourceWakerId: "partner" };
  const conclusion = {
    ...source,
    role: "assistant",
    replyToMessageId: "root",
  };
  const { rows } = mainConversationMessageGroups(
    [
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
    ],
    [],
    undefined,
    undefined,
    { ordinary: true },
  );
  expect(rows.map(({ continued }) => continued)).toEqual([
    false,
    false,
    false,
    true,
    false,
  ]);
  expect(rows.map(({ showWorkRecord }) => showWorkRecord)).toEqual([
    false,
    false,
    false,
    true,
    false,
  ]);
});

it("派工活动收起发起者的等待状态，并让实际发言者独立分组", () => {
  const source = { sourceChatId: "default", sourceWakerId: "coordinator" };
  const input = { id: "input", role: "user", ...source };
  const reply = { role: "assistant", replyToMessageId: input.id, ...source };
  const assignment = {
    id: "assignment",
    role: "assignment",
    replyToMessageId: input.id,
    sourceChatId: "worker",
    sourceWakerId: "coordinator",
  };
  const waiting = mainConversationMessageGroups(
    [input, assignment],
    [],
    new Set([input.id]),
  );
  expect(waiting.rows[0]?.awaitingReply).toBe(false);
  const { rows } = mainConversationMessageGroups([
    input,
    { ...reply, id: "first", forkExecutionId: "default-turn" },
    assignment,
    { ...reply, id: "second", forkExecutionId: "default-turn" },
    {
      ...reply,
      id: "invited-reply",
      sourceChatId: "guest-work",
      sourceWakerId: "guest",
    },
  ]);
  expect(rows[3]?.continued).toBe(true);
  expect(rows[4]?.continued).toBe(false);
});
