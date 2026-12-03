import { localizedDateTimeFormat } from "@/shared/i18n/format";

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
}: {
  value?: number;
  id?: string;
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
      {format.format(date)}
    </time>
  );
}
