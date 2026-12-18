import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  localizedDateTimeFormat,
  localizedRelativeTimeFormat,
} from "@/shared/i18n/format";

const timeFormat = localizedDateTimeFormat({ timeStyle: "short" });
const dateFormat = localizedDateTimeFormat({ month: "short", day: "numeric" });
const yearFormat = localizedDateTimeFormat({
  year: "numeric",
  month: "short",
  day: "numeric",
});
const fullFormat = localizedDateTimeFormat({
  dateStyle: "medium",
  timeStyle: "short",
});

export function ConversationTimestamp({
  value,
  id,
  label,
}: {
  value?: number;
  id?: string;
  label?: string;
}) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const now = new Date();
  const format =
    date.toDateString() === now.toDateString()
      ? timeFormat
      : date.getFullYear() === now.getFullYear()
        ? dateFormat
        : yearFormat;

  return (
    <time
      id={id}
      dateTime={date.toISOString()}
      title={fullFormat.format(date)}
      className="type-caption text-content-secondary shrink-0 whitespace-nowrap tabular-nums"
    >
      {label ?? format.format(date)}
    </time>
  );
}

const relativeTime = localizedRelativeTimeFormat({ style: "narrow" });
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

function relativeUnit(elapsed: number) {
  if (elapsed < minute) return { step: 1000, unit: "second" } as const;
  if (elapsed < hour) return { step: minute, unit: "minute" } as const;
  if (elapsed < day) return { step: hour, unit: "hour" } as const;
  return { step: day, unit: "day" } as const;
}

export function RelativeConversationTimestamp({
  value,
  id,
  visible,
}: {
  value: number;
  id: string;
  visible: boolean;
}) {
  const { t } = useTranslation("common");
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!visible) return;
    let timer: number | undefined;
    // 只在下一次文案变化时唤醒。滚回视区后直接按真实时间校准。
    function update() {
      const current = Date.now();
      setNow(current);
      const elapsed = current - value;
      if (elapsed >= 30 * day || elapsed <= -minute) return;
      const { step } = relativeUnit(elapsed);
      timer = window.setTimeout(
        update,
        elapsed < 10_000 ? 10_000 - elapsed : step - (elapsed % step),
      );
    }
    update();
    return () => window.clearTimeout(timer);
  }, [value, visible]);
  const elapsed = now - value;
  const { step, unit } = relativeUnit(elapsed);
  const label =
    elapsed >= 30 * day || elapsed <= -minute
      ? undefined
      : elapsed < 10_000
        ? t("justNow")
        : relativeTime.format(-Math.floor(elapsed / step), unit);
  return <ConversationTimestamp id={id} value={value} label={label} />;
}
