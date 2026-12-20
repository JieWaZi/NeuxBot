import { useResourceSelection } from "@/shared/hooks/use-resource-selection";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  ResourceSelection,
  ResourceSelectionActions,
} from "@/shared/ui/resource-selection";
import {
  ResourceBatchDeleteDialog,
  type ResourceDeleteTarget,
} from "@/shared/ui/resource-batch-delete-dialog";
import {
  PageAction,
  ResourceCardGrid,
  ResourcePageHeader,
  ResourcePageSearchField,
  ResourcePageSurface,
  ResourcePageToolbar,
} from "@/shared/ui/resource-page";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { withLocalErrorMutation } from "@/shared/api/local-error-surface";
import { Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";

import {
  deleteProjectMutation,
  listProjectsOptions,
  listProjectsQueryKey,
} from "../api/project-queries";
import { ProjectCard } from "../components/project-card";
import { ProjectFormDialog } from "../components/project-form-dialog";
import { WakerDetailLayout } from "@/modules/waker";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/empty-state";
import { Skeleton } from "@/shared/ui/skeleton";

export function ProjectListPage() {
  const { wakerId = "" } = useParams();
  return (
    <WakerDetailLayout active="projects">
      <WakerProjectList wakerId={wakerId} />
    </WakerDetailLayout>
  );
}

function WakerProjectList({ wakerId }: { wakerId: string }) {
  const { t } = useTranslation("project");
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const active = useRouteSceneActive();
  const search = searchParams.get("search") ?? "";
  const queryClient = useQueryClient();
  const deleteProject = useMutation(
    withLocalErrorMutation(deleteProjectMutation()),
  );
  const [batchTargets, setBatchTargets] = useState<ResourceDeleteTarget[]>([]);
  const [creating, setCreating] = useState(false);
  const query = useQuery({
    ...listProjectsOptions({
      query: { pageNum: 1, pageSize: 50, search: search || undefined },
    }),
    enabled: active,
    subscribed: active,
  });
  const projects = query.data?.resources ?? [];
  const selection = useResourceSelection(
    projects.flatMap((project) =>
      project.id ? [{ ...project, id: project.id }] : [],
    ),
    search,
  );

  const changeSearch = (value: string) =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (value) next.set("search", value);
        else next.delete("search");
        return next;
      },
      { replace: true },
    );
  const selectionControl = (
    <ResourceSelection
      checked={selection.checked}
      disabled={selection.disabled}
      onChange={selection.selectAll}
    />
  );
  const selectionActions = (
    <ResourceSelectionActions
      count={selection.selected.length}
      onClear={selection.clear}
      onDelete={() =>
        setBatchTargets(
          selection.selected.map((project) => ({
            id: project.id,
            name: project.name ?? "",
          })),
        )
      }
    />
  );

  const onCreated = (projectId: string) => {
    if (projectId) navigate(`/wakers/${wakerId}/projects/${projectId}`);
  };

  return (
    <>
      <ResourcePageSurface appearance="catalog">
        <ResourcePageHeader
          appearance="catalog"
          title={t("title")}
          description={t("description")}
        />
        <ResourcePageToolbar
          appearance="catalog"
          filters={
            <>
              <RouteSearchDraft
                value={search}
                routeKey={JSON.stringify([wakerId, search])}
                active={active}
                onCommit={changeSearch}
              >
                {(input) => (
                  <ResourcePageSearchField
                    appearance="catalog"
                    aria-label={t("search")}
                    placeholder={t("search")}
                    {...input}
                  />
                )}
              </RouteSearchDraft>
              <PageAction
                appearance="catalog"
                intent="primary"
                className="shrink-0 whitespace-nowrap"
                aria-label={t("newProject")}
                onClick={() => setCreating(true)}
              >
                <Plus />
                {t("newProject")}
              </PageAction>
            </>
          }
        >
          <h2 className="type-body font-medium">{t("allProjects")}</h2>
          <span className="text-muted-foreground type-caption">
            {t("count", { count: query.data?.totalSize ?? 0 })}
          </span>
          {selectionControl}
        </ResourcePageToolbar>
        {selectionActions}
        <div className="mt-5">
          {query.isPending ? (
            <ResourceCardGrid>
              <Skeleton className="h-44 rounded-lg" />
              <Skeleton className="h-44 rounded-lg" />
            </ResourceCardGrid>
          ) : query.isError ? (
            <EmptyState
              density="compact"
              title={t("loadError")}
              actions={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void query.refetch()}
                >
                  {t("retry")}
                </Button>
              }
            />
          ) : projects.length === 0 ? (
            <EmptyState
              density="compact"
              scene={search ? "search" : "projects"}
              title={search ? t("noResults") : t("emptyHint")}
            />
          ) : (
            <ResourceCardGrid>
              {projects.map((project) => (
                <ProjectCard
                  key={project.id}
                  project={project}
                  selected={selection.selectedIds.has(project.id ?? "")}
                  onSelectedChange={
                    project.id
                      ? (value) =>
                          selection.setSelected(project.id ?? "", value)
                      : undefined
                  }
                  wakerId={wakerId}
                />
              ))}
            </ResourceCardGrid>
          )}
        </div>
      </ResourcePageSurface>

      <ProjectFormDialog
        open={creating}
        onOpenChange={setCreating}
        onSaved={onCreated}
      />
      {batchTargets.length > 0 ? (
        <ResourceBatchDeleteDialog
          key={batchTargets.map((item) => item.id).join(":")}
          items={batchTargets}
          title={t("delete.batchTitle")}
          description={t("delete.description")}
          warning={t("delete.batchWarning")}
          onDelete={(projectId) =>
            deleteProject.mutateAsync({ path: { projectId } })
          }
          onDeleted={async (ids) => {
            selection.remove(ids);
            await queryClient.invalidateQueries({
              queryKey: listProjectsQueryKey(),
            });
          }}
          onOpenChange={(open) => {
            if (!open) setBatchTargets([]);
          }}
        />
      ) : null}
    </>
  );
}
