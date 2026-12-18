import { Select } from "@/shared/ui/select";
import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Navigate, useSearchParams } from "react-router-dom";
import { listResourceCategoriesOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { createPanelLoader } from "@/shared/hooks/create-panel-loader";
import { ResourceCatalogToolbar } from "@/shared/ui/resource-catalog";
import { ResourceLoadingState } from "@/shared/ui/resource-loading-state";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  WorkflowLoadingState,
  WorkflowQueryError,
} from "./components/query-feedback";

const useWorkflowDetail = createPanelLoader(
  () => import("./pages/workflow-detail-page"),
);
const useWorkflowCollection = createPanelLoader(
  () => import("./pages/workflow-list-page"),
);

export function WorkflowDetailPage() {
  const active = useRouteSceneActive();
  const Detail = useWorkflowDetail(active)?.WorkflowDetailPage;
  return Detail ? <Detail /> : <WorkflowLoadingState />;
}

/** 旧列表地址继续进入资源库，并保留搜索条件。 */
export function WorkflowListPage() {
  const [params] = useSearchParams();
  const next = new URLSearchParams(params);
  next.set("category", "workflows");
  return <Navigate replace to={`/resources?${next}`} />;
}

export function WorkflowResourceCollection({
  search,
  filters,
}: {
  search: string;
  filters: ReactNode;
}) {
  const { t } = useTranslation("workflow");
  const active = useRouteSceneActive();
  const [params, setParams] = useSearchParams();
  const category = params.get("workflowCategory");
  const categoryOptions = useQuery({
    ...listResourceCategoriesOptions(
      withLocalErrorSurface({ query: { type: "workflow" } }),
    ),
    enabled: active,
  });
  const categories = [
    ...new Set([
      ...(categoryOptions.data ?? []).flatMap((item) =>
        item.name ? [item.name] : [],
      ),
      ...(category ? [category] : []),
    ]),
  ].sort((a, b) => a.localeCompare(b));
  const Collection = useWorkflowCollection(active)?.WorkflowResourceCollection;
  return (
    <div className="grid min-w-0 gap-8">
      <ResourceCatalogToolbar>
        <Select
          variant="filter"
          size="catalog"
          ariaLabel={t("common:resourceCategory.label")}
          value={JSON.stringify(category)}
          options={[
            { value: "null", label: t("skill:category.allCategories") },
            {
              value: JSON.stringify(""),
              label: t("skill:category.uncategorized"),
            },
            ...categories.map((name) => ({
              value: JSON.stringify(name),
              label: name,
            })),
          ]}
          onValueChange={(value) =>
            setParams((previous) => {
              const next = new URLSearchParams(previous);
              if (value === "null") next.delete("workflowCategory");
              else {
                const name =
                  value === JSON.stringify("")
                    ? ""
                    : categories.find((name) => JSON.stringify(name) === value);
                if (name !== undefined) next.set("workflowCategory", name);
              }
              return next;
            })
          }
        />
        {filters}
      </ResourceCatalogToolbar>
      {categoryOptions.isError && (
        <WorkflowQueryError
          error={categoryOptions.error}
          retrying={categoryOptions.isFetching}
          onRetry={() => void categoryOptions.refetch()}
        />
      )}
      {Collection ? (
        <Collection search={search} category={category} />
      ) : (
        <ResourceLoadingState layout="catalog-rows" label={t("loading")} />
      )}
    </div>
  );
}
