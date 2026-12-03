import type { GetMainConversationResponse } from "@/shared/api/generated/types.gen";
import type { PublicMessage } from "../api/main-conversation";

export type MainConversationWork = NonNullable<
  GetMainConversationResponse["activeWork"]
>[number];

export type MainConversationRequest = "input" | "approval";

const messageTimeGapMs = 15 * 60 * 1000;

export function mainConversationWorkRequest(work?: MainConversationWork) {
  if (work?.waitingElicitation) return "input";
  if (work?.waitingApproval) return "approval";
}

function turnKeys(
  chatId: string | undefined,
  wakerId: string | undefined,
  executionId: string | undefined,
  inputId: string | undefined,
) {
  if (!chatId || !wakerId) return;
  return {
    execution: executionId && JSON.stringify([chatId, wakerId, executionId]),
    input: inputId && JSON.stringify([chatId, wakerId, inputId]),
  };
}

export function mainConversationMessageGroups(
  messages: PublicMessage[],
  activeWork: GetMainConversationResponse["activeWork"] = [],
  pendingMainInputs?: ReadonlySet<string>,
) {
  const lastReplyByExecution = new Map<string, PublicMessage>();
  const firstInputByExecution = new Map<string, string>();
  const lastReplyByInput = new Map<string, PublicMessage>();
  const lastLegacyReplyByInput = new Map<string, PublicMessage>();
  const inputsById = new Map<string, PublicMessage>();
  const answeredInputs = new Set<string>();
  for (const row of messages) {
    if (row.role === "user" && row.id && row.sourceChatId) {
      inputsById.set(row.id, row);
    }
  }
  const turns = messages.map((row) => {
    const originalInput =
      row.forkExecutionId && inputsById.get(row.forkExecutionId);
    // 旧结案曾只存根工单。普通主会话的输入与执行使用同一身份，可校验真实归属。
    const replyTo =
      originalInput && originalInput.sourceChatId === row.sourceChatId
        ? originalInput.id
        : row.replyToMessageId;
    const turn =
      row.role === "assistant" && row.id
        ? turnKeys(
            row.sourceChatId,
            row.sourceWakerId,
            row.forkExecutionId,
            replyTo,
          )
        : undefined;
    if (turn?.execution) {
      lastReplyByExecution.set(turn.execution, row);
      if (turn.input && !firstInputByExecution.has(turn.execution)) {
        firstInputByExecution.set(turn.execution, turn.input);
      }
    }
    if (turn?.input) {
      lastReplyByInput.set(turn.input, row);
      if (!turn.execution) lastLegacyReplyByInput.set(turn.input, row);
    }
    if (row.role === "assistant" && replyTo) {
      answeredInputs.add(replyTo);
    }
    return turn;
  });
  const inlineWork = new Map<PublicMessage, MainConversationWork>();
  const waitingWork = new Map<PublicMessage, MainConversationWork>();
  const inputsWithWork = new Set<PublicMessage>();
  const trailingWork: MainConversationWork[] = [];
  for (const work of activeWork) {
    const { workChatId, sourceWakerId, executionId, inputMessageId } = work;
    if (!workChatId) continue;
    const candidate = inputMessageId
      ? inputsById.get(inputMessageId)
      : undefined;
    const input =
      candidate?.sourceChatId === workChatId ? candidate : undefined;
    if (!mainConversationWorkRequest(work)) {
      if (input && executionId && !work.hasPublicReply)
        waitingWork.set(input, work);
      continue;
    }
    const turn = turnKeys(
      workChatId,
      sourceWakerId,
      executionId,
      inputMessageId,
    );
    const exactReply = turn?.execution
      ? lastReplyByExecution.get(turn.execution)
      : undefined;
    const fallbackReply = turn?.input
      ? (turn.execution ? lastLegacyReplyByInput : lastReplyByInput).get(
          turn.input,
        )
      : undefined;
    // 续跑报告可能指向原工单交办。只有缺少执行身份的记录按交办匹配。
    const anchor = exactReply ?? fallbackReply ?? input;
    if (anchor) inlineWork.set(anchor, work);
    else trailingWork.push(work);
    if (input) inputsWithWork.add(input);
  }

  const canAwaitReply = (row: PublicMessage) =>
    row.role === "user" &&
    row.id &&
    !row.failureCode &&
    !answeredInputs.has(row.id) &&
    !inputsWithWork.has(row);
  // 待派发的气泡共用一条临时提示，已有工作等待时优先保留可定位的提示。
  const pendingWait = [...waitingWork.keys()].some(canAwaitReply)
    ? undefined
    : messages.findLast(
        (row) => row.id && canAwaitReply(row) && pendingMainInputs?.has(row.id),
      );

  let previousTime: Date | undefined;
  const groupInput = (turn: (typeof turns)[number]) =>
    (turn?.execution && firstInputByExecution.get(turn.execution)) ||
    turn?.input;
  return {
    rows: messages.map((row, index) => {
      const time = new Date(row.createdAt ?? 0);
      const timestamp = time.getTime();
      const validTime = Boolean(row.id) && timestamp > 0;
      const startsTimeGroup =
        validTime &&
        (!previousTime ||
          timestamp - previousTime.getTime() > messageTimeGapMs ||
          (timestamp > previousTime.getTime() &&
            time.toDateString() !== previousTime.toDateString()));
      if (validTime) previousTime = time;
      const turn = turns[index];
      const previous = turns[index - 1];
      const input = groupInput(turn);
      const sameExecution =
        turn?.execution && turn.execution === previous?.execution;
      // 自动续跑沿用交办。显式续办的报告可能回投原工单，身份仍沿用该执行先回应的输入。
      const continued = Boolean(
        sameExecution || (input && input === groupInput(previous)),
      );
      const workRecordFromMenu = Boolean(
        continued &&
        !startsTimeGroup &&
        turn?.execution &&
        previous?.execution &&
        !sameExecution,
      );
      const waiting = waitingWork.get(row);
      return {
        row,
        timeDivider: startsTimeGroup ? time : undefined,
        continued,
        showWorkRecord:
          workRecordFromMenu ||
          (row.role === "user" &&
            Boolean(
              row.id &&
              row.sequence &&
              row.sourceChatId &&
              !answeredInputs.has(row.id) &&
              !inputsWithWork.has(row),
            )),
        work: inlineWork.get(row),
        waitingWork: waiting,
        awaitingReply: Boolean(
          (waiting && canAwaitReply(row)) || row === pendingWait,
        ),
      };
    }),
    trailingWork,
  };
}
