export type ChatPrimaryAction = "send" | "stop" | "steer" | "queue";

/** 把 Chat 与团队工作状态合并为输入框唯一主操作。 */
export function chatPrimaryAction({
  isComposerEmpty,
  isRunning,
  isWorkRunning,
  canSteer = false,
}: {
  isComposerEmpty: boolean;
  isRunning: boolean;
  isWorkRunning: boolean;
  canSteer?: boolean;
}): ChatPrimaryAction {
  if (!isRunning && !isWorkRunning) return "send";
  if (isComposerEmpty) return "stop";
  return isRunning && canSteer ? "steer" : "queue";
}
