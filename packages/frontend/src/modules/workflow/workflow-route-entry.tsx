import type { ComponentProps } from "react";
import { Navigate, useSearchParams } from "react-router-dom";
import { createPanelLoader } from "@/shared/hooks/create-panel-loader";
import { ResourceLoadingState } from "@/shared/ui/resource-loading-state";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { WorkflowLoadingState } from "./components/query-feedback";
import type { WorkflowResourceCollection as WorkflowCollectionBody } from "./pages/workflow-list-page";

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

export function WorkflowResourceCollection(
  props: ComponentProps<typeof WorkflowCollectionBody>,
) {
  const active = useRouteSceneActive();
  const Collection = useWorkflowCollection(active)?.WorkflowResourceCollection;
  return Collection ? (
    <Collection {...props} />
  ) : (
    <ResourceLoadingState layout="rows" />
  );
}
