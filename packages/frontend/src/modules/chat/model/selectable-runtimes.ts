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
