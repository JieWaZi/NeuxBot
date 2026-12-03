import { ArrowUpRight, CalendarDays, Clock3 } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";

import {
  formatTime,
  scheduleSummary,
} from "@/shared/lib/automatic-task-schedule";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { Card, CardTitle } from "@/shared/ui/card";

import type { BotChatMessage } from "../runtime/chat-projection";

type TaskReceipt = NonNullable<BotChatMessage["automaticTaskReceipts"]>[number];

export function AutomaticTaskReceiptCard({
  task,
  className,
  messageAuthorName,
  readingMessageId,
  readingSequence,
}: {
  task: TaskReceipt;
  className: string;
  messageAuthorName?: string;
  readingMessageId?: string;
  readingSequence?: number;
}) {
  const { t, i18n } = useTranslation("automaticTask");
  const schedule = task.schedule;
  const timezone = schedule?.timezone;
  if (!task.taskId || !schedule || !timezone) return null;
  const nextRun = task.nextRunAt ? new Date(task.nextRunAt) : undefined;
  const once = schedule.kind === "once" && nextRun;
  const executorName =
    task.workflowName ||
    (task.wakerName !== messageAuthorName ? task.wakerName : undefined);

  return (
    <Card
      asChild
      variant="section"
      className={cn(
        "bg-message-card-background from-accent-surface-subtle grid w-full max-w-xl gap-3 bg-linear-to-br to-transparent to-65% data-[chat-message-located]:bg-[color-mix(in_srgb,var(--message-card-background),var(--accent-default)_12%)]",
        className,
      )}
    >
      <article
        tabIndex={-1}
        data-chat-message-card
        data-chat-message-bubble
        data-chat-readable-body=""
        data-chat-reading-message-id={readingMessageId}
        data-chat-readable-sequence={readingSequence}
      >
        <header className="flex items-start gap-3">
          <span className="size-control-md bg-accent text-accent-foreground grid shrink-0 place-items-center rounded-lg">
            <Clock3 aria-hidden className="size-icon-lg" />
          </span>
          <div className="min-w-0">
            <CardTitle className="wrap-anywhere">{task.name}</CardTitle>
            <div className="type-ui text-content-secondary mt-0.5 flex flex-wrap gap-x-2 gap-y-1 wrap-anywhere">
              <span className="text-accent-content font-medium">
                {once ? t("kinds.once") : scheduleSummary(schedule, t)}
              </span>
              <span>{timezone}</span>
              {executorName && executorName !== task.name && (
                <span>{executorName}</span>
              )}
              {task.enabled === false && <span>{t("disabled")}</span>}
            </div>
          </div>
        </header>
        {task.instructionPreview && (
          <p className="type-body wrap-anywhere whitespace-pre-wrap">
            {task.instructionPreview}
          </p>
        )}
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-2">
          {nextRun && Number.isFinite(nextRun.getTime()) && (
            <div className="type-ui text-content-secondary flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 wrap-anywhere">
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays
                  aria-hidden
                  className="size-icon-sm text-accent-content shrink-0"
                />
                {t(task.updated ? "nextRun" : "firstRun")}
              </span>
              <time
                className="text-foreground font-medium tabular-nums"
                dateTime={nextRun.toISOString()}
              >
                {formatTime(task.nextRunAt, timezone, i18n.language)}
              </time>
            </div>
          )}
          <Button
            asChild
            variant="accent"
            size="md"
            className="active:text-foreground ms-auto shrink-0"
          >
            <Link to={`/automatic-tasks/${encodeURIComponent(task.taskId)}`}>
              {t("viewTask")}
              <ArrowUpRight aria-hidden />
            </Link>
          </Button>
        </footer>
      </article>
    </Card>
  );
}
