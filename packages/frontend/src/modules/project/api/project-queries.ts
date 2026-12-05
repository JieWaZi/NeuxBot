export {
  createProjectMutation,
  deleteProjectMutation,
  getProjectOptions,
  getProjectQueryKey,
  listProjectsOptions,
  listProjectsQueryKey,
  setPartnerProjectSelectionMutation,
  setTeamProjectSelectionMutation,
  updateProjectMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { infiniteQueryOptions, useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { listProjectsQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import { listProjects } from "@/shared/api/generated/sdk.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import type { Project } from "../model/types";

export type ProjectSelectionOwner =
  | { wakerId: string; channelId?: never }
  | { channelId: string; wakerId?: never };

export function projectCatalogOptions(
  search: string,
  selection?: ProjectSelectionOwner & { selectedOnly: boolean },
) {
  const query = {
    search: search || undefined,
    pageSize: 50,
    selectionWakerId: selection?.wakerId,
    selectionTeamId: selection?.channelId,
    selectedOnly: selection?.selectedOnly || undefined,
  };
  return infiniteQueryOptions({
    queryKey: [...listProjectsQueryKey({ query }), "catalog"] as const,
    initialPageParam: 1,
    queryFn: async ({ pageParam, signal }) =>
      (
        await listProjects(
          withLocalErrorSurface({
            query: { ...query, pageNum: pageParam },
            signal,
            throwOnError: true as const,
          }),
        )
      ).data,
    getNextPageParam: (page, _pages, current) =>
      current * (page.pageSize ?? query.pageSize) < (page.totalSize ?? 0)
        ? current + 1
        : undefined,
  });
}

/** 项目选择器从共享目录按页补齐候选。 */
export function useWorkspaceProjects(
  enabled: boolean,
  selection?: ProjectSelectionOwner,
) {
  const query = useInfiniteQuery({
    ...projectCatalogOptions(
      "",
      selection && { ...selection, selectedOnly: true },
    ),
    enabled,
    subscribed: enabled,
  });
  const { fetchNextPage, hasNextPage, isError, isFetching } = query;
  const pageCount = query.data?.pages.length ?? 0;
  useEffect(() => {
    if (enabled && pageCount > 0 && hasNextPage && !isFetching && !isError) {
      void fetchNextPage({ cancelRefetch: false });
    }
  }, [enabled, fetchNextPage, hasNextPage, isError, isFetching, pageCount]);

  const projects = useMemo(() => {
    const projectsById = new Map<string, Project>();
    for (const page of query.data?.pages ?? []) {
      for (const project of page.resources ?? []) {
        if (project.id) projectsById.set(project.id, project);
      }
    }
    return [...projectsById.values()];
  }, [query.data]);
  return {
    projects,
    isFetching,
    error: query.error,
    retry: query.isFetchNextPageError ? fetchNextPage : query.refetch,
  };
}
