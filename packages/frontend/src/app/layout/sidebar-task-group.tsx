import { CircleDashed, Folder, FolderOpen } from "lucide-react";
import { useId, type ReactNode } from "react";
import { ChatGroupHeader } from "@/modules/chat";
import type { Project } from "@/modules/project";
import { Collapsible, CollapsibleContent } from "@/shared/ui/collapsible";
import { Skeleton } from "@/shared/ui/skeleton";
import { fileName } from "@/shared/workspace/file-reference";

type SidebarTask = {
  id?: string;
  rowKey?: string;
  chatMode?: string;
  projectId?: string;
  projectName?: string;
  additionalWorkingDirectories?: readonly string[];
  workspaceDirectory?: string;
  activityAt?: number;
};

type SidebarTaskGroupData<T> = {
  key: string;
  label: string;
  kind: "project" | "directory" | "ungrouped";
  directory?: string;
  projects: Project[];
  tasks: T[];
};

export function sidebarProjectGroupKey(name: string) {
  return `project:${name.trim().toLowerCase()}`;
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
      kind: "project" as const,
      projects: [],
      tasks: [],
    };
    group.projects.push(project);
    groups.set(key, group);
  }
  for (const task of tasks) {
    if (!task.id) continue;
    const projectId = task.projectId?.trim();
    const primaryDirectory = task.additionalWorkingDirectories?.[0];
    // 默认会话会把受管空间保存在同一个字段中。
    const directory =
      !projectId &&
      (task.chatMode === "cli" || primaryDirectory !== task.workspaceDirectory)
        ? primaryDirectory
        : undefined;
    const label = projectId
      ? byId.get(projectId)?.name?.trim() ||
        task.projectName?.trim() ||
        labels.unnamedProject
      : directory
        ? task.projectName?.trim() || fileName(directory)
        : labels.noProject;
    const key = projectId
      ? sidebarProjectGroupKey(label)
      : directory
        ? `directory:${directory}`
        : "folder:temporary";
    const group = groups.get(key);
    if (group) {
      group.tasks.push(task);
    } else {
      groups.set(key, {
        key,
        label,
        kind: projectId ? "project" : directory ? "directory" : "ungrouped",
        directory,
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
      Number(left.kind === "ungrouped") - Number(right.kind === "ungrouped") ||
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
    <Collapsible
      open={flat || !collapsed}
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
              icon={
                group.kind === "project"
                  ? Folder
                  : group.kind === "directory"
                    ? FolderOpen
                    : CircleDashed
              }
              label={group.label}
              title={group.directory}
              onToggle={onToggle}
            />
          </div>
          {action}
        </div>
      )}
      <CollapsibleContent id={childrenId} asChild>
        <ul className="space-y-0.5">
          {group.tasks.length === 0 && emptyLabel && (
            <li className="type-caption text-content-secondary py-1 pl-6">
              {emptyLabel}
            </li>
          )}
          {group.tasks.map((task) => (
            <li
              key={task.rowKey ?? task.id}
              className={flat ? undefined : "pl-3"}
            >
              {renderTask(task)}
            </li>
          ))}
        </ul>
      </CollapsibleContent>
    </Collapsible>
  );
}
