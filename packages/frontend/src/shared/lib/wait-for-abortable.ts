/** 传递取消信号，并在底层忽略取消时释放上层等待。 */
export async function waitForAbortable<T>(
  signal: AbortSignal,
  run: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let abort!: () => void;
  const interrupted = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([interrupted, (async () => run())()]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
