import { localizedNumberFormat } from "@/shared/i18n/format";

const second = 1_000;
const minute = 60 * second;
const hour = 60 * minute;
const day = 24 * hour;
const secondsFormat = localizedNumberFormat({
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

/** 运行时只显示已走完的整秒，结束后保留短任务的毫秒或十分之一秒精度。 */
export function formatRunDuration(
  durationMs: number,
  phase: "running" | "finished" = "finished",
) {
  const ms = Number.isFinite(durationMs) ? Math.max(0, durationMs) : 0;
  if (phase === "finished" && ms < second) return `${Math.round(ms)}ms`;
  const elapsed =
    phase === "finished" && ms < hour ? Math.round(ms / 100) * 100 : ms;
  const hours = Math.floor(elapsed / hour);
  if (elapsed >= day) return `${Math.floor(elapsed / day)}d ${hours % 24}h`;
  const minutes = Math.floor(elapsed / minute);
  if (hours) return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
  const seconds = (elapsed % minute) / second;
  const label =
    phase === "running"
      ? String(Math.floor(seconds)).padStart(minutes ? 2 : 1, "0")
      : secondsFormat.format(seconds);
  return minutes ? `${minutes}m ${label}s` : `${label}s`;
}

/** 长任务只在显示的最小单位变化时刷新。 */
export function nextRunDurationDelay(elapsedMs: number) {
  const step = elapsedMs >= day ? hour : elapsedMs >= hour ? minute : second;
  return step - (elapsedMs % step);
}
