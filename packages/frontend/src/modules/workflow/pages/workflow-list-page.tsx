import { useInfiniteQuery } from "@tanstack/react-query";
import { Workflow } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { EmptyState } from "@/shared/ui/empty-state";
import { ResourceCardGrid } from "@/shared/ui/resource-page";
import { ResourceLoadingState } from "@/shared/ui/resource-loading-state";
import { QueryState } from "@/shared/ui/query-state";
import { WorkflowCard } from "../components/workflow-card";
import { WorkflowQueryError } from "../components/query-feedback";
import { listWorkflowsInfiniteOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { ResourceCatalogGroup } from "@/shared/ui/resource-catalog";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";

export function WorkflowResourceCollection({
  search,
  category,
}: {
  search: string;
  category: string | null;
}) {
  const { t } = useTranslation("workflow");
  const active = useRouteSceneActive();
  const filtersQuery = {
    search,
    limit: 24,
    ...(category === ""
      ? { uncategorized: true }
      : category
        ? { category }
        : {}),
  };
  const query = useInfiniteQuery({
    ...listWorkflowsInfiniteOptions({ query: filtersQuery }),
    enabled: active,
    subscribed: active,
    staleTime: 0,
    initialPageParam: { query: filtersQuery },
    getNextPageParam: (page) =>
      page.nextBefore && page.nextBeforeId
        ? {
            query: {
              ...filtersQuery,
              before: page.nextBefore,
              beforeId: page.nextBeforeId,
            },
          }
        : undefined,
  });
  const items = query.data?.pages.flatMap((page) => page.items ?? []) ?? [];
  const filtered = Boolean(search.trim()) || category !== null;
  const groups = new Map<string, typeof items>();
  for (const item of items) {
    for (const name of new Set(
      item.categories?.length ? item.categories : [""],
    )) {
      const group = groups.get(name) ?? [];
      group.push(item);
      groups.set(name, group);
    }
  }
  const rows = (definitions: typeof items, group?: string) => (
    <ResourceCardGrid appearance="catalog">
      {definitions.map((definition) => (
        <WorkflowCard
          key={definition.id}
          definition={definition}
          category={group}
        />
      ))}
    </ResourceCardGrid>
  );
  return (
    <div className="grid min-w-0 gap-8">
      {query.isError && !query.isFetchNextPageError ? (
        <WorkflowQueryError
          error={query.error}
          retrying={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      ) : null}
      {query.isPending ? (
        <ResourceLoadingState layout="catalog-rows" label={t("loading")} />
      ) : !query.data ? null : !items.length ? (
        filtered ? (
          <QueryState
            emptyLabel={t("plugin:noResults")}
            onRetry={() => void query.refetch()}
          />
        ) : (
          <EmptyState
            title={t("empty")}
            description={t("emptyHelp")}
            icon={Workflow}
          />
        )
      ) : category !== null ? (
        rows(items, category)
      ) : (
        [...groups]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([name, definitions]) => (
            <ResourceCatalogGroup
              key={name}
              title={name || t("skill:category.uncategorized")}
              aria-label={name || t("skill:category.uncategorized")}
            >
              {rows(definitions, name)}
            </ResourceCatalogGroup>
          ))
      )}
      <ResourceInfiniteScroll
        hasMore={active && Boolean(query.hasNextPage)}
        pending={query.isFetchingNextPage}
        error={query.isFetchNextPageError ? query.error : undefined}
        onLoadMore={() => void query.fetchNextPage()}
        showLoadMoreButton={false}
      />
    </div>
  );
}
