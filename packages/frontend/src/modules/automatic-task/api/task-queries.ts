export {
  createAutomaticTaskMutation,
  createWorkflowAutomaticTaskMutation,
  updateWorkflowAutomaticTaskMutation,
  deleteAutomaticTaskMutation,
  getAutomaticTaskOptions,
  getAutomaticTaskQueryKey,
  listAutomaticTasksOptions,
  listTeamAutomaticTasksOptions,
  listAutomaticTasksQueryKey,
  listAutomaticRunsOptions,
  listAutomaticRunsQueryKey,
  listTeamAutomaticTasksQueryKey,
  getGlobalAutomaticTaskQueryKey,
  setAutomaticTaskEnabledMutation,
  triggerAutomaticTaskMutation,
  updateAutomaticTaskMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";

import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import type { QueryClient } from "@tanstack/react-query";
import {
  getGlobalAutomaticTaskOptions,
  getAutomaticTaskQueryKey,
  listAutomaticTasksQueryKey,
  listAutomaticRunsQueryKey,
  getGlobalAutomaticTaskQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";

export const taskCalendarKey = [{ _id: "getAutomaticTaskCalendar" }] as const;

export function taskDetailOptions(taskId: string) {
  return getGlobalAutomaticTaskOptions(
    withLocalErrorSurface({ path: { taskId } }),
  );
}

export async function refreshAutomaticTasks(
  client: QueryClient,
  wakerId: string,
  taskId?: string,
) {
  await Promise.all([
    client.invalidateQueries({ queryKey: taskCalendarKey }),
    client.invalidateQueries({ queryKey: [{ _id: "listTeamAutomaticTasks" }] }),
    client.invalidateQueries({
      queryKey: listAutomaticTasksQueryKey({ path: { wakerId } }),
    }),
    ...(taskId
      ? [
          client.invalidateQueries({
            queryKey: getGlobalAutomaticTaskQueryKey({ path: { taskId } }),
          }),
          client.invalidateQueries({
            queryKey: getAutomaticTaskQueryKey({ path: { wakerId, taskId } }),
          }),
          client.invalidateQueries({
            queryKey: listAutomaticRunsQueryKey({ path: { wakerId, taskId } }),
          }),
        ]
      : []),
  ]);
}
