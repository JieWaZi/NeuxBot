import { CircleDashed, Folder } from "lucide-react";
import { useId, type ReactNode } from "react";
import { ChatGroupHeader } from "@/modules/chat";
import type { Project } from "@/modules/project";
import { Skeleton } from "@/shared/ui/skeleton";

type SidebarTask = {
  id?: string;
  rowKey?: string;
  projectId?: string;
  projectName?: string;
  activityAt?: number;
};

type SidebarTaskGroupData<T> = {
  key: string;
  label: string;
  project: boolean;
  projects: Project[];
  tasks: T[];
};

export function sidebarProjectGroupKey(name: string) {
  return `project:${name.trim().toLowerCase()}`;
}

export function sidebarTaskGroupKey(
  task: SidebarTask,
  projects: ReadonlyMap<string, Project>,
  unnamedProject: string,
) {
  const projectId = task.projectId?.trim();
  return projectId
    ? sidebarProjectGroupKey(
        projects.get(projectId)?.name?.trim() ||
          task.projectName?.trim() ||
          unnamedProject,
      )
    : "folder:temporary";
}

export function SidebarTaskListSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className="space-y-0.5"
    >
      <div className="h-control-md flex items-center gap-2 px-2">
        <Skeleton className="size-icon-md shrink-0 rounded-full" />
        <Skeleton className="h-3 w-16" />
      </div>
      {["w-2/3", "w-1/2", "w-3/5"].map((width) => (
        <div
          key={width}
          className="h-control-md flex items-center gap-2.5 pr-2 pl-5"
        >
          <Skeleton className="size-icon-md shrink-0 rounded-sm" />
          <Skeleton className={`h-3 ${width}`} />
        </div>
      ))}
    </div>
  );
}

export function groupSidebarTasks<T extends SidebarTask>(
  tasks: readonly T[],
  projects: readonly Project[],
  addedProjectIds: readonly string[],
  labels: { noProject: string; unnamedProject: string },
  locale?: string,
) {
  const groups = new Map<string, SidebarTaskGroupData<T>>();
  const byId = new Map(projects.map((project) => [project.id ?? "", project]));
  const added = new Set(addedProjectIds);
  const visibleIds = new Set(tasks.map((task) => task.projectId));
  for (const project of projects) {
    if (!project.id || (!added.has(project.id) && !visibleIds.has(project.id)))
      continue;
    const label = project.name?.trim() || labels.unnamedProject;
    const key = sidebarProjectGroupKey(label);
    const group = groups.get(key) ?? {
      key,
      label,
      project: true,
      projects: [],
      tasks: [],
    };
    group.projects.push(project);
    groups.set(key, group);
  }
  for (const task of tasks) {
    if (!task.id) continue;
    const key = sidebarTaskGroupKey(task, byId, labels.unnamedProject);
    const group = groups.get(key);
    if (group) {
      group.tasks.push(task);
    } else {
      const project = Boolean(task.projectId?.trim());
      groups.set(key, {
        key,
        label: project
          ? task.projectName?.trim() || labels.unnamedProject
          : labels.noProject,
        project,
        projects: [],
        tasks: [task],
      });
    }
  }
  for (const { tasks } of groups.values()) {
    tasks.sort(
      (left, right) =>
        (right.activityAt ?? 0) - (left.activityAt ?? 0) ||
        (left.rowKey ?? left.id ?? "").localeCompare(
          right.rowKey ?? right.id ?? "",
        ),
    );
  }
  return [...groups.values()].sort(
    (left, right) =>
      Number(right.project) - Number(left.project) ||
      left.label.localeCompare(right.label, locale, { numeric: true }) ||
      left.key.localeCompare(right.key),
  );
}

export function SidebarTaskGroup<T extends SidebarTask>({
  group,
  collapsed,
  flat,
  onToggle,
  renderTask,
  action,
  emptyLabel,
}: {
  group: SidebarTaskGroupData<T>;
  collapsed: boolean;
  flat?: boolean;
  onToggle: () => void;
  renderTask: (task: T) => ReactNode;
  action?: ReactNode;
  emptyLabel?: string;
}) {
  const childrenId = useId();
  return (
    <div
      className="mb-0.5"
      data-sidebar-task-group={flat ? undefined : group.key}
    >
      {!flat && (
        <div className="flex min-w-0 items-center">
          <div className="min-w-0 flex-1">
            <ChatGroupHeader
              variant="task"
              collapsed={collapsed}
              controls={childrenId}
              icon={group.project ? Folder : CircleDashed}
              label={group.label}
              onToggle={onToggle}
            />
          </div>
          {action}
        </div>
      )}
      <ul id={childrenId} hidden={!flat && collapsed} className="space-y-0.5">
        {group.tasks.length === 0 && emptyLabel && (
          <li className="type-caption text-content-secondary py-1 pl-6">
            {emptyLabel}
          </li>
        )}
        {(flat || !collapsed) &&
          group.tasks.map((task) => (
            <li
              key={task.rowKey ?? task.id}
              className={flat ? undefined : "pl-3"}
            >
              {renderTask(task)}
            </li>
          ))}
      </ul>
    </div>
  );
}
