const mainConversationQueuedRuntimes = new Set(["cursor"]);

/** 这些 CLI 的主会话追加输入需要在前端排队。 */
export function mainConversationRequiresQueue(runtimeId?: string) {
  return mainConversationQueuedRuntimes.has(runtimeId ?? "");
}

/** 返回聊天中允许用户选择的、已启用的 Runtime。 */
export function selectableRuntimes<
  Runtime extends { enabled?: boolean; state?: string },
>(runtimes: readonly Runtime[]): Runtime[] {
  return runtimes.filter((runtime) => runtime.enabled);
}

export function runtimeMaySupportSteering(runtime?: {
  capabilities?: Record<string, boolean>;
}) {
  return Boolean(
    runtime && runtime.capabilities?.streaming_user_messages !== false,
  );
}
