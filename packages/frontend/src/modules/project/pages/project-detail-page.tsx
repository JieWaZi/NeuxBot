import { resourceListBack } from "@/shared/lib/resource-navigation";
import { useQuery } from "@tanstack/react-query";
import { Pencil, Trash2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useNavigate, useParams } from "react-router-dom";

import { getProjectOptions } from "../api/project-queries";
import {
  ProjectFormDialog,
  ProjectFormPane,
} from "../components/project-form-dialog";
import { WakerDetailLayout } from "@/modules/waker";
import {
  SettingsCard,
  SettingsDangerZone,
  SettingsGroup,
  SettingsRow,
} from "@/modules/settings";
import { PageHeader } from "@/shared/ui/page-header";
import { PageAction } from "@/shared/ui/resource-page";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
} from "@/shared/ui/settings-pane";
import { QueryState } from "@/shared/ui/query-state";
import { ResourcePageSurface } from "@/shared/ui/resource-page";
import { ProjectDeleteDialog } from "../components/project-delete-dialog";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";

export function ProjectDetailPage() {
  const { projectId = "", wakerId = "" } = useParams();
  return <ProjectDetail wakerId={wakerId} projectId={projectId} />;
}

export function ProjectDetail({
  wakerId,
  projectId,
  onBack,
  editable = true,
}: {
  wakerId?: string;
  projectId: string;
  onBack?: () => void;
  editable?: boolean;
}) {
  const { t } = useTranslation("project");
  const active = useRouteSceneActive();
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const projectBack = resourceListBack(
    (location.state as { projectBack?: string } | null)?.projectBack,
    `/wakers/${wakerId}/projects`,
  );
  const query = useQuery({
    ...getProjectOptions(withLocalErrorSurface({ path: { projectId } })),
    enabled: active && Boolean(projectId),
    subscribed: active,
  });
  const project = query.data;

  const back = onBack ?? (() => navigate(`/wakers/${wakerId}/projects`));
  if (onBack && editable && editing && project) {
    return (
      <ProjectFormPane project={project} onClose={() => setEditing(false)} />
    );
  }

  const actions = editable && (
    <>
      <PageAction
        disabled={!project}
        intent="edit"
        label={t("editProject")}
        onClick={() => setEditing(true)}
      >
        <Pencil />
      </PageAction>
      <PageAction
        intent="delete"
        disabled={!project}
        label={t("deleteProject")}
        onClick={() => setDeleting(true)}
      >
        <Trash2 />
      </PageAction>
    </>
  );
  const details = (
    <div className="grid min-w-0 gap-4">
      {!project ? (
        <QueryState
          pending={query.isPending}
          error={query.error}
          emptyLabel={t("notFound")}
          onRetry={() => void query.refetch()}
        />
      ) : (
        <>
          {query.isError ? (
            <QueryState
              error={query.error}
              onRetry={() => void query.refetch()}
            />
          ) : null}
          {!project.available ? (
            <div className="bg-destructive/8 text-destructive type-body flex gap-2 rounded-md p-3">
              <TriangleAlert className="size-icon-md mt-0.5 shrink-0" />
              <p>{t("unavailableWarning")}</p>
            </div>
          ) : null}

          {project.sources?.length ? (
            <SettingsGroup title={t("directoriesTitle")}>
              <SettingsCard>
                {(project.sources ?? []).map((source) => (
                  <SettingsRow
                    key={source.id}
                    grouped
                    title={
                      <span className="[overflow-wrap:anywhere]">
                        {source.name}
                      </span>
                    }
                    description={
                      <span className="[overflow-wrap:anywhere]">
                        {source.path}
                      </span>
                    }
                    content={
                      <div className="mt-2 flex flex-wrap items-center gap-2">
                        {source.isDefault ? (
                          <Badge>{t("defaultDirectory")}</Badge>
                        ) : null}
                        <span className="text-muted-foreground type-caption whitespace-nowrap">
                          {source.loadInstructions
                            ? t("instructionsEnabled")
                            : t("instructionsDisabled")}
                        </span>
                        {!source.available ? (
                          <span className="text-destructive type-caption whitespace-nowrap">
                            {t("sourceUnavailable")}
                          </span>
                        ) : null}
                      </div>
                    }
                  />
                ))}
              </SettingsCard>
            </SettingsGroup>
          ) : null}
        </>
      )}
    </div>
  );
  const content = (
    <>
      {onBack ? (
        <>
          <SettingsPaneHeader
            title={project?.name ?? t("title")}
            onBack={back}
            action={
              editable && project
                ? {
                    label: t("editProject"),
                    icon: Pencil,
                    onClick: () => setEditing(true),
                  }
                : undefined
            }
          />
          <SettingsPaneBody className="grid content-start gap-4">
            {project?.brief?.trim() ? (
              <p className="type-resource-body text-content-secondary min-w-0 [overflow-wrap:anywhere]">
                {project.brief}
              </p>
            ) : null}
            {details}
            {editable && project ? (
              <SettingsDangerZone
                title={t("delete.sectionTitle")}
                actionTitle={t("deleteProject")}
                description={t("delete.sectionDescription")}
                action={
                  <Button
                    variant="catalog-danger"
                    size="settings"
                    onClick={() => setDeleting(true)}
                  >
                    {t("common:delete")}
                  </Button>
                }
              />
            ) : null}
          </SettingsPaneBody>
        </>
      ) : (
        <ResourcePageSurface>
          <PageHeader
            layout="detail"
            backAction={{
              label: t("backToList"),
              onClick: back,
            }}
            title={
              <span className="[overflow-wrap:anywhere]">
                {project?.name ?? t("title")}
              </span>
            }
            description={project ? project.brief || t("noBrief") : undefined}
            actions={actions}
          />

          <div className="mt-6">{details}</div>
        </ResourcePageSurface>
      )}

      {editable && project ? (
        <ProjectDeleteDialog
          open={deleting}
          onOpenChange={setDeleting}
          project={project}
          onDeleted={back}
        />
      ) : null}
      {!onBack && editable && project ? (
        <ProjectFormDialog
          open={editing}
          onOpenChange={setEditing}
          project={project}
        />
      ) : null}
    </>
  );
  return onBack ? (
    content
  ) : (
    <WakerDetailLayout
      active="projects"
      breadcrumbItems={[
        { label: t("title"), href: projectBack },
        { label: project?.name || t("title") },
      ]}
    >
      {content}
    </WakerDetailLayout>
  );
}
