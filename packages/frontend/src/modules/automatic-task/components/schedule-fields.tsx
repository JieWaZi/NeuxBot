import { Skeleton } from "@/shared/ui/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useId } from "react";
import { ChevronDown, Clock3 } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  previewAutomaticSchedule,
  previewGlobalAutomaticSchedule,
} from "@/shared/api/generated/sdk.gen";
import {
  withLocalErrorSurface,
  localApiErrorMessage,
} from "@/shared/api/local-error-surface";
import { DatePicker, TimePicker } from "@/shared/ui/date-time-picker";
import { Button } from "@/shared/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/shared/ui/collapsible";
import { withScheduleTimezone } from "../model/schedule-defaults";
import { Input } from "@/shared/ui/input";
import { FieldLabel } from "@/shared/ui/field-label";
import { TimeZonePicker } from "@/shared/ui/time-zone-picker";
import { cn } from "@/shared/lib/cn";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import type { TaskSchedule } from "../model/types";
import { formatTime } from "./task-presentation";

export function SchedulePreview({
  wakerId,
  rule,
  surface = "form",
  nextRunAt,
}: {
  wakerId?: string;
  rule: TaskSchedule;
  surface?: "form" | "plain";
  nextRunAt?: number;
}) {
  const { t, i18n } = useTranslation("automaticTask");
  const schedule = withScheduleTimezone(rule);
  const ready = Boolean(
    rule.kind &&
    schedule.timezone &&
    (rule.kind === "once"
      ? rule.onceAt
      : rule.kind === "cron"
        ? rule.cron?.trim()
        : typeof rule.minute === "number" &&
          (rule.kind === "hourly" || typeof rule.hour === "number")),
  );
  const preview = useQuery({
    queryKey: ["automatic-task", "schedule-preview", wakerId, schedule],
    queryFn: async ({ signal }) => {
      const options = withLocalErrorSurface({
        body: schedule,
        signal,
        throwOnError: true as const,
      });
      const result = wakerId
        ? await previewAutomaticSchedule({ ...options, path: { wakerId } })
        : await previewGlobalAutomaticSchedule(options);
      return result.data;
    },
    retry: false,
    enabled: ready,
  });
  if (surface === "plain") {
    const previewTimes = preview.data?.nextRuns ?? [];
    // 已保存任务的下一次时间由调度器决定。规则预览只补齐后续时间。
    const times = nextRunAt
      ? [nextRunAt, ...previewTimes.filter((time) => time > nextRunAt)]
      : previewTimes;
    return (
      <section className="ui-ags-section" aria-live="polite">
        <h2 className="ui-ags-label flex flex-wrap items-center justify-between gap-1">
          {t("upcomingRuns")}
          <span className="type-caption">{schedule.timezone}</span>
        </h2>
        {times.length ? (
          <ul
            aria-label={t("upcomingRuns")}
            className="ui-ags-card ui-ags-list tabular-nums"
          >
            {times.slice(0, 3).map((time) => (
              <li className="ui-ags-list__when" key={time}>
                <time dateTime={new Date(time).toISOString()}>
                  {formatTime(time, schedule.timezone, i18n.language)}
                </time>
              </li>
            ))}
          </ul>
        ) : ready && preview.isPending ? (
          <Skeleton className="h-24 w-full" />
        ) : !preview.isError ? (
          <p className="type-body text-content-secondary">{t("noFuture")}</p>
        ) : null}
        {preview.isError ? (
          <p role="alert" className="type-ui text-destructive">
            {localApiErrorMessage(preview.error, t("actionFailed"))}
          </p>
        ) : null}
        {(preview.data?.runsIn24Hours ?? 0) >= 24 ? (
          <p className="text-warning type-ui mt-2">
            {t("highFrequency", { count: preview.data?.runsIn24Hours })}
          </p>
        ) : null}
      </section>
    );
  }
  if (!ready) return null;
  const [first, ...later] = preview.data?.nextRuns ?? [];
  return (
    <div
      className="type-ui text-content-secondary grid gap-1"
      aria-live="polite"
    >
      {preview.isPending ? (
        <Skeleton className="h-5 w-44" />
      ) : preview.isError ? (
        <p role="alert" className="text-destructive">
          {localApiErrorMessage(preview.error, t("actionFailed"))}
        </p>
      ) : first ? (
        <Collapsible>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              size="sm"
              variant="plain"
              className="group max-w-full px-0"
            >
              <Clock3 aria-hidden />
              {t("nextRun")}
              <time
                className="tabular-nums"
                dateTime={new Date(first).toISOString()}
              >
                {formatTime(first, schedule.timezone, i18n.language)}
              </time>
              <ChevronDown
                aria-hidden
                className="transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none"
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            {later.length > 0 && (
              <ul className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                {later.map((time) => (
                  <li key={time}>
                    {formatTime(time, schedule.timezone, i18n.language)}
                  </li>
                ))}
              </ul>
            )}
            <p className="mt-1">{t("scheduleHint")}</p>
          </CollapsibleContent>
        </Collapsible>
      ) : (
        <p>{t("noFuture")}</p>
      )}
      {(preview.data?.runsIn24Hours ?? 0) >= 24 && (
        <p className="text-warning">
          {t("highFrequency", { count: preview.data?.runsIn24Hours })}
        </p>
      )}
    </div>
  );
}

const frequencies = [
  "once",
  "hourly",
  "daily",
  "weekly",
  "monthly",
  "cron",
] as const;

export function ScheduleFields({
  wakerId,
  rule,
  onChange,
}: {
  wakerId?: string;
  rule: TaskSchedule;
  onChange: (value: TaskSchedule) => void;
}) {
  const { t } = useTranslation("automaticTask");
  const id = useId();
  const schedule = withScheduleTimezone(rule);
  const set = (values: Partial<TaskSchedule>) =>
    onChange(withScheduleTimezone({ ...rule, ...values }));
  const { kind } = schedule;
  const [date, onceTime] = rule.onceAt?.split("T") ?? [];
  const hour = rule.hour ?? 9;
  const minute = rule.minute ?? 0;
  const time = [hour, minute]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
  const dayField = kind === "weekly" || kind === "monthly";
  const numeric = (key: "minute" | "dayOfMonth", min: number, max: number) => (
    <div className="grid min-w-0 gap-2">
      <FieldLabel required htmlFor={`${id}-${key}`}>
        {t(key)}
      </FieldLabel>
      <Input
        id={`${id}-${key}`}
        size="md"
        aria-label={t(key)}
        type="number"
        min={min}
        max={max}
        required
        value={rule[key] ?? min}
        onChange={(e) => set({ [key]: Number(e.target.value) })}
      />
    </div>
  );
  return (
    <div className="@container/schedule grid min-w-0 gap-2">
      <div
        className={cn(
          "grid min-w-0 items-end gap-3 @min-[23rem]/schedule:grid-cols-2",
          !dayField && kind !== "once" && "@min-[34rem]/schedule:grid-cols-3",
          (dayField || kind === "once") && "@min-[40rem]/schedule:grid-cols-4",
        )}
      >
        <div className="grid min-w-0 gap-2">
          <FieldLabel required htmlFor={`${id}-kind`}>
            {t("repeat")}
          </FieldLabel>
          <Select
            value={kind}
            onValueChange={(value) => {
              const next = frequencies.find((item) => item === value);
              if (!next || next === kind) return;
              set({
                kind: next,
                hour,
                minute,
                ...(next === "weekly" ? { weekday: rule.weekday ?? 1 } : {}),
                ...(next === "cron" && !rule.cron
                  ? { cron: `${minute} ${hour} * * *` }
                  : {}),
                ...(next === "monthly"
                  ? { dayOfMonth: rule.dayOfMonth || 1 }
                  : {}),
              });
            }}
          >
            <SelectTrigger
              id={`${id}-kind`}
              aria-label={t("repeat")}
              aria-required
              size="md"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {frequencies.map((item) => (
                <SelectItem key={item} value={item}>
                  {t(`kinds.${item}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {kind === "once" && (
          <div className="grid min-w-0 gap-2">
            <FieldLabel required htmlFor={`${id}-once`}>
              {t("onceAt")}
            </FieldLabel>
            <DatePicker
              required
              id={`${id}-once`}
              aria-label={t("onceAt")}
              value={date ?? ""}
              onChange={(value) =>
                set({ onceAt: value ? `${value}T${onceTime || time}` : "" })
              }
            />
          </div>
        )}
        {kind === "weekly" && (
          <div className="grid min-w-0 gap-2">
            <FieldLabel required htmlFor={`${id}-weekday`}>
              {t("weekday")}
            </FieldLabel>
            <Select
              value={String(rule.weekday ?? 1)}
              onValueChange={(day) => set({ weekday: Number(day) })}
            >
              <SelectTrigger
                id={`${id}-weekday`}
                aria-label={t("weekday")}
                aria-required
                size="md"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Array.from({ length: 7 }, (_, day) => (
                  <SelectItem key={day} value={String(day)}>
                    {t(`weekdays.${day}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        {kind === "monthly" && numeric("dayOfMonth", 1, 31)}
        {kind === "cron" ? (
          <div className="grid min-w-0 gap-2">
            <FieldLabel required htmlFor={`${id}-cron`}>
              {t("cron")}
            </FieldLabel>
            <Input
              size="md"
              id={`${id}-cron`}
              aria-label={t("cron")}
              required
              maxLength={120}
              placeholder="0 9 * * 1-5"
              value={rule.cron ?? ""}
              onChange={(e) => set({ cron: e.target.value })}
            />
          </div>
        ) : kind === "hourly" ? (
          numeric("minute", 0, 59)
        ) : (
          <div className="grid min-w-0 gap-2">
            <FieldLabel required htmlFor={`${id}-time`}>
              {t("runAt")}
            </FieldLabel>
            <TimePicker
              required
              id={`${id}-time`}
              aria-label={t("runAt")}
              value={kind === "once" ? onceTime || time : time}
              disabled={kind === "once" && !date}
              onChange={(value) => {
                if (kind === "once") {
                  if (date) set({ onceAt: `${date}T${value}` });
                  return;
                }
                const [hour, minute] = value.split(":").map(Number);
                set({ hour, minute });
              }}
            />
          </div>
        )}
        <div className="grid min-w-0 gap-2">
          <FieldLabel htmlFor={`${id}-timezone`}>{t("timezone")}</FieldLabel>
          <TimeZonePicker
            id={`${id}-timezone`}
            aria-label={t("timezone")}
            value={schedule.timezone ?? ""}
            onChange={(timezone) => set({ timezone })}
          />
        </div>
      </div>
      {kind === "monthly" || kind === "cron" ? (
        <p className="text-content-secondary type-caption">
          {t(kind === "monthly" ? "monthHint" : "cronHint")}
        </p>
      ) : null}
      <SchedulePreview wakerId={wakerId} rule={rule} />
    </div>
  );
}
