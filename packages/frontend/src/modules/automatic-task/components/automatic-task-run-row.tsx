import { useTranslation } from "react-i18next";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/shared/ui/button";
import { automaticRunHref } from "../model/task-navigation";
import type { RunView } from "../model/types";
import { formatTime, RunState } from "./task-presentation";

export function AutomaticTaskRunRow({
  entry,
  timezone,
  error,
}: {
  entry: RunView;
  timezone?: string;
  error?: string;
}) {
  const { t, i18n } = useTranslation("automaticTask");
  const [, setParams] = useSearchParams();
  const source =
    entry.source === "schedule" ||
    entry.source === "event" ||
    entry.source === "api"
      ? entry.source
      : entry.source === "event_test"
        ? "eventTest"
        : "manual";
  const canOpen =
    (entry.workflowRunId &&
      entry.configuration?.workflowId &&
      entry.errorCode !== "WorkflowNotFound") ||
    (entry.chatId && entry.errorCode !== "ChatNotFound");
  const showFailure =
    entry.id &&
    entry.errorCode &&
    !entry.chatId &&
    !entry.threadId &&
    !entry.workflowRunId &&
    (entry.admission === "failed" || entry.admission === "interrupted");
  const canceled = entry.state === "canceled";
  const report =
    entry.reportState === "quiet"
      ? "reportQuiet"
      : entry.reportState === "pending"
        ? "reportPending"
        : entry.reportState === "unavailable" && !canceled
          ? "reportUnavailable"
          : undefined;
  const when = formatTime(entry.createdAt, timezone, i18n.language);
  const openLabel = t(entry.workflowRunId ? "openWorkflowRun" : "openChat");
  return (
    <li>
      <div className="ui-ags-history__text">
        {canOpen ? (
          <Link
            to={automaticRunHref(entry)}
            className="ui-ags-history__summary tabular-nums hover:underline"
            aria-label={openLabel}
            aria-description={when}
            title={openLabel}
          >
            {when}
          </Link>
        ) : (
          <span className="ui-ags-history__summary tabular-nums" title={when}>
            {when}
          </span>
        )}
        <div className="text-content-secondary flex flex-wrap items-center gap-x-2">
          <span>{t(source)}</span>
          {entry.reportHref ? (
            <Link className="text-link hover:underline" to={entry.reportHref}>
              {t("reportOpen")}
            </Link>
          ) : null}
          {!entry.reportHref && report ? <span>{t(report)}</span> : null}
          {showFailure ? (
            <Button
              variant="link"
              size="sm"
              onClick={() =>
                setParams(
                  (current) => {
                    const next = new URLSearchParams(current);
                    next.set("run", entry.id ?? "");
                    return next;
                  },
                  { replace: true },
                )
              }
            >
              {t("openRunResult")}
            </Button>
          ) : null}
        </div>
        {error && !(canceled && entry.errorCode === "OperationCanceled") ? (
          <p className="text-destructive">{error}</p>
        ) : null}
      </div>
      <RunState state={entry.state} />
    </li>
  );
}
