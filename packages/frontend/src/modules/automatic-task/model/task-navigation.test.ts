import { expect, it } from "vitest";
import { automaticRunHref } from "./task-navigation";

it("用实际工作来源打开团队跟进，用线程打开普通团队运行", () => {
  const run = {
    taskId: "event-rule",
    wakerId: "team-lead",
    chatId: "event-chat",
    configuration: { name: "Event rule", channelId: "my-team" },
  };

  expect(automaticRunHref(run)).toBe("/chat/main/team/my-team?source=event-chat");
  expect(automaticRunHref({ ...run, threadId: "regular-thread" })).toBe(
    "/teams/my-team/threads/regular-thread",
  );
});
