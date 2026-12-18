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

/** 个人主会话统一由当前伙伴署名，团队按实际发言成员分组。 */
export function continuesMainReply(
  previous: Pick<PublicMessage, "sourceWakerId"> | undefined,
  current: Pick<PublicMessage, "sourceWakerId">,
  personal: boolean,
) {
  if (!previous) return false;
  return (
    personal ||
    Boolean(
      current.sourceWakerId && current.sourceWakerId === previous.sourceWakerId,
    )
  );
}

export function mainConversationMessageGroups(
  messages: PublicMessage[],
  activeWork: GetMainConversationResponse["activeWork"] = [],
  pendingMainInputs?: ReadonlySet<string>,
  personal?: {
    waitingInputIds?: readonly string[];
    anchorWaitingToReply?: boolean;
  },
  layout: { ordinary?: boolean; gapBeforeId?: string } = {},
) {
  const lastReplyByExecution = new Map<string, PublicMessage>();
  const firstInputByExecution = new Map<string, string>();
  const lastReplyByInput = new Map<string, PublicMessage>();
  const lastLegacyReplyByInput = new Map<string, PublicMessage>();
  const inputsById = new Map<string, PublicMessage>();
  const visibleInputIds = new Set<string>();
  const handledInputs = new Set<string>();
  for (const row of messages) {
    if ((row.role === "user" || row.role === "assignment") && row.id) {
      visibleInputIds.add(row.id);
      if (row.sourceChatId) inputsById.set(row.id, row);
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
    if (
      (row.role === "assistant" ||
        row.role === "partnerSent" ||
        (!personal && row.role === "assignment")) &&
      replyTo
    ) {
      handledInputs.add(replyTo);
    }
    return { turn, replyTo };
  });
  const inlineWork = new Map<PublicMessage, MainConversationWork>();
  const waitingWork = new Map<PublicMessage, MainConversationWork>();
  const workByLatestReply = new Map<PublicMessage, MainConversationWork>();
  const inputsWithWork = new Set<PublicMessage>();
  const trailingWork: MainConversationWork[] = [];
  const trailingWaits: MainConversationWork[] = [];
  const replyInput = (row?: PublicMessage) =>
    personal && row?.role === "assignment"
      ? inputsById.get(row.replyToMessageId ?? "")
      : row;
  const waitingForWork = new Set(
    personal?.waitingInputIds?.map((id) => replyInput(inputsById.get(id))),
  );
  for (const work of activeWork) {
    const { workChatId, sourceWakerId, executionId, inputMessageId } = work;
    if (!workChatId) continue;
    const candidate = inputMessageId
      ? inputsById.get(inputMessageId)
      : undefined;
    const input =
      candidate?.sourceChatId === workChatId ? candidate : undefined;
    const turn = turnKeys(
      workChatId,
      sourceWakerId,
      executionId,
      inputMessageId,
    );
    const exactReply = turn?.execution
      ? lastReplyByExecution.get(turn.execution)
      : undefined;
    if (exactReply) workByLatestReply.set(exactReply, work);
    if (!mainConversationWorkRequest(work)) {
      const waiting = replyInput(input);
      if (executionId && !work.hasPublicReply) {
        if (waiting) {
          waitingWork.set(waiting, work);
          if (waiting !== input) waitingForWork.add(waiting);
        } else if (
          !personal &&
          inputMessageId &&
          !visibleInputIds.has(inputMessageId)
        ) {
          trailingWaits.push(work);
        }
      }
      continue;
    }
    const fallbackReply = turn?.input
      ? (turn.execution ? lastLegacyReplyByInput : lastReplyByInput).get(
          turn.input,
        )
      : undefined;
    // 续跑报告可能指向原工单交办。只有缺少执行身份的记录按交办匹配。
    const anchor = exactReply ?? fallbackReply ?? input;
    if (anchor) inlineWork.set(anchor, work);
    else trailingWork.push(work);
    const waiting = replyInput(input);
    if (waiting) inputsWithWork.add(waiting);
  }

  const waitingReplies = new Map<PublicMessage, PublicMessage>();
  if (personal?.anchorWaitingToReply && waitingForWork.size > 0) {
    for (const [index, row] of messages.entries()) {
      const replyTo = turns[index]?.replyTo;
      const input = replyTo ? inputsById.get(replyTo) : undefined;
      if (
        row.role === "assistant" &&
        input &&
        input.sourceChatId === row.sourceChatId &&
        waitingForWork.has(input) &&
        !inputsWithWork.has(input)
      ) {
        waitingReplies.set(input, row);
      }
    }
  }
  const waitingReplyAnchors = new Set(waitingReplies.values());
  const canAwaitReply = (row: PublicMessage) =>
    row.role === "user" &&
    row.id &&
    !row.failureCode &&
    !handledInputs.has(row.id) &&
    !inputsWithWork.has(row);
  const waitingForReply = (row: PublicMessage) =>
    row.role === "user" &&
    !row.failureCode &&
    !inputsWithWork.has(row) &&
    !waitingReplies.has(row) &&
    waitingForWork.has(row);
  const pendingWaits = messages.filter(
    (row) => row.id && canAwaitReply(row) && pendingMainInputs?.has(row.id),
  );
  // 个人会话共用一条临时提示，团队按各自的交办显示待派发与运行中的成员。
  const queuedWaits = new Set(
    personal
      ? [...waitingWork.keys()].some(canAwaitReply) ||
        messages.some(waitingForReply)
        ? []
        : pendingWaits.slice(-1)
      : pendingWaits,
  );

  let previousTime: Date | undefined;
  let previousTurn: ReturnType<typeof turnKeys>;
  let avatarRow: PublicMessage | undefined;
  const workByAvatar = new Map<PublicMessage, MainConversationWork>();
  const waitingByAvatar = new Set<PublicMessage>();
  const groupInput = (turn: ReturnType<typeof turnKeys>) =>
    (turn?.execution && firstInputByExecution.get(turn.execution)) ||
    turn?.input;
  const rows = messages.map((row, index) => {
    const time = new Date(row.createdAt ?? 0);
    const timestamp = time.getTime();
    const validTime =
      Boolean(row.id) && row.role !== "assignment" && timestamp > 0;
    const startsTimeGroup =
      validTime &&
      (!previousTime ||
        timestamp - previousTime.getTime() > messageTimeGapMs ||
        (timestamp > previousTime.getTime() &&
          time.toDateString() !== previousTime.toDateString()));
    if (validTime) previousTime = time;
    const { turn, replyTo } = turns[index] ?? {};
    const previous = previousTurn;
    if (row.role !== "assignment") previousTurn = turn;
    const input = groupInput(turn);
    const sameExecution =
      turn?.execution && turn.execution === previous?.execution;
    // 自动续跑沿用交办。显式续办的报告可能回投原工单，身份仍沿用该执行先回应的输入。
    const sameTurn = Boolean(
      sameExecution || (input && input === groupInput(previous)),
    );
    // 固定主会话按用户发言分组。来源与执行只决定每条答复的操作和工作状态。
    if (
      row.role === "user" ||
      row.role === "contextReset" ||
      (row.id && row.id === layout.gapBeforeId)
    )
      avatarRow = undefined;
    const continued = Boolean(
      row.role === "assistant" &&
      row.id &&
      (layout.ordinary
        ? avatarRow && sameTurn && !startsTimeGroup
        : continuesMainReply(avatarRow, row, Boolean(personal))),
    );
    if (row.role === "assistant" && row.id && !continued) avatarRow = row;
    const avatarWork = workByLatestReply.get(row);
    if (
      avatarRow &&
      avatarWork &&
      (!mainConversationWorkRequest(workByAvatar.get(avatarRow)) ||
        mainConversationWorkRequest(avatarWork))
    ) {
      workByAvatar.set(avatarRow, avatarWork);
    }
    if (avatarRow && waitingReplyAnchors.has(row))
      waitingByAvatar.add(avatarRow);
    const workRecordFromMenu = Boolean(
      continued && turn?.execution && previous?.execution && !sameExecution,
    );
    const waiting = waitingWork.get(row);
    return {
      row,
      replyTo,
      timeDivider: startsTimeGroup ? time : undefined,
      continued,
      showWorkRecord: workRecordFromMenu,
      work: inlineWork.get(row),
      waitingWork: waiting,
      awaitingReply: Boolean(
        waitingForReply(row) ||
        (waiting && canAwaitReply(row)) ||
        queuedWaits.has(row),
      ),
    };
  });
  return {
    rows,
    tailAvatar: avatarRow,
    trailingWork,
    trailingWaits,
    workByAvatar,
    waitingByAvatar,
  };
}
