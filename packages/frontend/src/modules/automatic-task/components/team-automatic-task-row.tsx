import { Clock3 } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router-dom";
import { Switch } from "@/shared/ui/switch";
import { automaticRunHref } from "../model/task-navigation";
import type { TaskView } from "../model/types";
import { RunState, scheduleSummary } from "./task-presentation";

export function TeamAutomaticTaskRow({
  task,
  onOpen,
  togglePending,
  onToggle,
  actions,
}: {
  task: TaskView;
  onOpen: () => void;
  togglePending: boolean;
  onToggle: () => void;
  actions: ReactNode;
}) {
  const { t } = useTranslation("automaticTask");
  const summaryId = useId();
  const name = task.name || t("viewTask");
  const trigger =
    task.trigger === "api"
      ? t("api")
      : task.trigger === "event"
        ? task.event?.repository || t("event")
        : scheduleSummary(task.schedule, t);

  return (
    <li className="bg-surface-panel hover:bg-action-quiet-hover has-[button[aria-expanded=true]]:bg-action-quiet-hover duration-quick relative isolate grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1 gap-y-2 rounded-lg px-3 py-2 transition-colors motion-reduce:transition-none">
      <button
        type="button"
        onClick={onOpen}
        className="focus-visible:after:ring-ring flex min-w-0 cursor-pointer items-center gap-3 text-left outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-inset"
        aria-label={name}
        aria-describedby={summaryId}
      >
        <Clock3
          className="text-content-secondary size-icon-md shrink-0"
          aria-hidden="true"
        />
        <span className="min-w-0">
          <span
            className="text-content-primary type-label block truncate font-medium"
            title={name}
          >
            {name}
          </span>
          <span
            className="text-content-secondary type-body block truncate"
            id={summaryId}
          >
            {trigger}
          </span>
        </span>
      </button>
      <div className="relative z-10 flex items-center gap-1">
        <Switch
          aria-label={t("toggle", { name })}
          hitArea="comfortable"
          checked={Boolean(task.enabled)}
          disabled={togglePending || task.revision === undefined}
          onClick={onToggle}
        />
        {actions}
      </div>
      {task.lastRun?.state ? (
        <Link
          className="text-content-secondary hover:text-link focus-visible:ring-ring type-caption relative z-10 col-span-full inline-flex w-fit items-center gap-2 rounded-sm outline-none focus-visible:ring-2"
          to={automaticRunHref(task.lastRun)}
        >
          <span>{t("lastRun")}</span>
          <RunState state={task.lastRun.state} />
        </Link>
      ) : null}
      {task.configurationError ? (
        <span className="text-destructive type-caption col-span-full">
          {t("configurationInvalid")}
        </span>
      ) : null}
    </li>
  );
}
