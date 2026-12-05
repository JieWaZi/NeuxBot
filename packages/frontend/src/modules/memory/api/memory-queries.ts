import type { QueryClient } from "@tanstack/react-query";
import {
  listMemoriesQueryKey,
  listTeamMemoriesOptions,
  listTeamMemoriesQueryKey,
  listTimelineQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import type { ListMemoriesResponse } from "@/shared/api/generated/types.gen";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";

export {
  createMemoryMutation,
  deleteMemoryMutation,
  deleteTeamMemoryMutation,
  getMemorySettingsOptions,
  getMemoryStatusOptions,
  listMemoriesOptions,
  listTeamMemoriesOptions,
  listTimelineOptions,
  reindexMemoryIndexMutation,
  setMemoryCoreMutation,
  setTeamMemoryCoreMutation,
  testMemoryEmbeddingMutation,
  updateMemoryMutation,
  updateMemorySettingsMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";

const memoryQueryIDs = new Set([
  "getMemorySettings",
  "getMemoryStatus",
  "listMemories",
  "listTeamMemories",
  "listTimeline",
]);

export async function invalidateMemoryQueries(queryClient: QueryClient) {
  await queryClient.invalidateQueries({
    predicate: (query) => {
      const descriptor = query.queryKey[0] as { _id?: string } | undefined;
      return Boolean(descriptor?._id && memoryQueryIDs.has(descriptor._id));
    },
  });
}

export function usePartnerMemoryEvents(wakerId: string) {
  const active = useRouteSceneActive();
  const path = { wakerId };
  useQueryEvents({
    topic: "resources",
    resource: { kind: "waker", id: wakerId },
    queryKeys: [listMemoriesQueryKey({ path }), listTimelineQueryKey({ path })],
    eventTypes: ["partner.memory.changed"],
    enabled: Boolean(wakerId),
    active,
  });
}

export function useTeamMemoryEvents(teamId: string, active: boolean) {
  useQueryEvents({
    topic: "entities",
    resource: { kind: "channel", id: teamId },
    queryKeys: [listTeamMemoriesQueryKey({ path: { teamId } })],
    eventTypes: ["team.memory.changed"],
    enabled: Boolean(teamId),
    active,
  });
}

export function teamMemorySummaryOptions(teamId: string) {
  return listTeamMemoriesOptions(
    withLocalErrorSurface({ path: { teamId }, query: { pageSize: 1 } }),
  );
}

export function invalidateTeamMemory(queryClient: QueryClient, teamId: string) {
  return queryClient.invalidateQueries({
    queryKey: listTeamMemoriesQueryKey({ path: { teamId } }),
  });
}

export async function invalidatePartnerMemory(
  queryClient: QueryClient,
  wakerId: string,
) {
  const path = { wakerId };
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: listMemoriesQueryKey({ path }) }),
    queryClient.invalidateQueries({ queryKey: listTimelineQueryKey({ path }) }),
  ]);
}

export async function removeMemoryFromGroup(
  queryClient: QueryClient,
  wakerId: string,
  memoryId: string,
  core: boolean,
  teamId?: string,
) {
  const key = (query?: { core: boolean }) =>
    teamId
      ? listTeamMemoriesQueryKey({ path: { teamId }, query })
      : listMemoriesQueryKey({ path: { wakerId }, query });
  const selection = {
    queryKey: key({ core }),
  };
  await queryClient.cancelQueries({
    queryKey: key(),
  });
  queryClient.setQueriesData<ListMemoriesResponse>(selection, (previous) => {
    const resources = previous?.resources?.filter(({ id }) => id !== memoryId);
    if (
      !previous ||
      !resources ||
      resources.length === previous.resources?.length
    )
      return previous;
    return {
      ...previous,
      resources,
      totalSize: Math.max(0, (previous.totalSize ?? 0) - 1),
    };
  });
}
