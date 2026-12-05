import { useTranslation } from "react-i18next";
import {
  WorkExecutorAvatar,
  automaticTaskExecutorRef,
} from "@/modules/work-board";
import { Switch } from "@/shared/ui/switch";
import { TableCell, TableRow } from "@/shared/ui/table";
import type { TaskView } from "../model/types";
import { AutomaticTaskActions } from "./automatic-task-actions";
import { formatTime, RunState, scheduleSummary } from "./task-presentation";

export function AutomaticTaskTableRow({
  task,
  taskId,
  onOpen,
  togglePending,
  onToggle,
  onDeleted,
}: {
  task: TaskView;
  taskId: string;
  onOpen: () => void;
  togglePending: boolean;
  onToggle: () => void;
  onDeleted: () => void;
}) {
  const { t, i18n } = useTranslation("automaticTask");
  const timezone = task.schedule?.timezone;

  return (
    <TableRow
      tabIndex={0}
      className="hover:bg-muted/50 focus-visible:ring-ring cursor-pointer outline-none focus-visible:ring-2 focus-visible:ring-inset"
      onClick={(event) => {
        const target = event.target;
        if (
          target instanceof Element &&
          event.currentTarget.contains(target) &&
          !target.closest("button, a")
        ) {
          onOpen();
        }
      }}
      onKeyDown={(event) => {
        if (
          event.target === event.currentTarget &&
          (event.key === "Enter" || event.key === " ")
        ) {
          event.preventDefault();
          onOpen();
        }
      }}
    >
      <TableCell>
        <span className="font-medium">{task.name}</span>
        {task.configurationError ? (
          <p className="text-destructive type-caption mt-1">
            {t("configurationInvalid")}
          </p>
        ) : null}
      </TableCell>
      <TableCell>
        <WorkExecutorAvatar
          {...automaticTaskExecutorRef(task)}
          name={task.executorName || t("configurationInvalid")}
        />
      </TableCell>
      <TableCell>
        <p>
          {task.trigger === "api"
            ? t("api")
            : task.trigger === "event"
              ? task.event?.repository || t("event")
              : scheduleSummary(task.schedule, t)}
        </p>
        {task.trigger === "schedule" ? (
          <p className="text-content-secondary type-caption mt-1">{timezone}</p>
        ) : null}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {task.trigger === "schedule"
          ? formatTime(task.nextRunAt, timezone, i18n.language)
          : "—"}
      </TableCell>
      <TableCell className="whitespace-nowrap">
        {formatTime(task.lastRun?.createdAt, timezone, i18n.language)}
      </TableCell>
      <TableCell>{t("countRuns", { count: task.runCount || 0 })}</TableCell>
      <TableCell>
        <RunState state={task.lastRun?.state} />
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <Switch
            aria-label={t("toggle", { name: task.name })}
            checked={Boolean(task.enabled)}
            disabled={togglePending || task.revision === undefined}
            onClick={onToggle}
          />
          <span className="type-ui whitespace-nowrap">
            {t(task.enabled ? "enabled" : "disabled")}
          </span>
          <AutomaticTaskActions
            task={task}
            taskId={taskId}
            wakerId={task.wakerId || ""}
            onDeleted={onDeleted}
          />
        </div>
      </TableCell>
    </TableRow>
  );
}
