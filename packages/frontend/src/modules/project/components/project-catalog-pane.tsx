import {
  useInfiniteQuery,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";
import { Folder, FolderInput, Plus } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsPaneTransition } from "@/shared/hooks/use-settings-pane-transition";
import {
  SettingsCard,
  SettingsGroup,
  SettingsNavigationRow,
} from "@/modules/settings";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/empty-state";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
  SettingsPaneSearch,
} from "@/shared/ui/settings-pane";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import {
  listProjectsQueryKey,
  projectCatalogOptions,
  setPartnerProjectSelectionMutation,
  setTeamProjectSelectionMutation,
  type ProjectSelectionOwner,
} from "../api/project-queries";
import { ProjectDetail } from "../pages/project-detail-page";
import { ProjectFormPane } from "./project-form-dialog";

type Props = {
  onBack: () => void;
  searchControl?: { value: string; onChange: (value: string) => void };
} & (
  | {
      onAdd: (projectId: string, name: string) => void;
      addedProjectIds: readonly string[];
      selection?: never;
    }
  | {
      selection: ProjectSelectionOwner & {
        title: string;
        openPicker?: () => void;
        openProject?: (id: string) => void;
      };
      onAdd?: never;
      addedProjectIds?: never;
    }
);

export function ProjectCatalogPane({
  onBack,
  onAdd,
  addedProjectIds,
  selection,
  searchControl,
}: Props) {
  const { t } = useTranslation("project");
  const sceneActive = useRouteSceneActive();
  const [localSearch, setLocalSearch] = useState("");
  const search = searchControl?.value ?? localSearch;
  const setSearch = searchControl?.onChange ?? setLocalSearch;
  const [creating, setCreating] = useState(false);
  const [detail, setDetail] = useState<string>();
  useSettingsPaneTransition(creating || Boolean(detail));
  const active = sceneActive && !creating && !detail;
  const queryClient = useQueryClient();
  const updateSelection = useMutation({
    ...withLocalErrorMutation(setPartnerProjectSelectionMutation()),
    onSuccess: async (_result, { path }) => {
      await queryClient.invalidateQueries({
        queryKey: listProjectsQueryKey({
          query: { selectionWakerId: path.wakerId },
        }),
      });
    },
  });
  const updateTeamSelection = useMutation({
    ...withLocalErrorMutation(setTeamProjectSelectionMutation()),
    onSuccess: async (_result, { path }) => {
      await queryClient.invalidateQueries({
        queryKey: listProjectsQueryKey({
          query: { selectionTeamId: path.channelId },
        }),
      });
    },
  });
  const selectionError = updateTeamSelection.error ?? updateSelection.error;
  const selectedOnly = Boolean(selection?.openPicker);
  const canCreate = Boolean(onAdd || selectedOnly);
  const query = useInfiniteQuery({
    ...projectCatalogOptions(
      search.trim(),
      selection && { ...selection, selectedOnly },
    ),
    enabled: active,
    subscribed: active,
  });
  const projects = useMemo(
    () => query.data?.pages.flatMap((page) => page.resources ?? []) ?? [],
    [query.data?.pages],
  );
  if (creating && canCreate) {
    return (
      <ProjectFormPane
        onClose={() => setCreating(false)}
        selectionWakerId={selection?.wakerId}
        selectionTeamId={selection?.channelId}
        submitLabel={t(
          selection ? "selection.createAndUse" : "catalog.createAndAdd",
        )}
        onSaved={(id, name) => {
          if (id && onAdd) onAdd(id, name);
          if (id && selection) setDetail(id);
        }}
      />
    );
  }
  if (detail) {
    return (
      <ProjectDetail
        projectId={detail}
        editable={!selection}
        onBack={() => setDetail(undefined)}
      />
    );
  }
  return (
    <>
      <SettingsPaneHeader
        title={selection?.title ?? t("catalog.title")}
        onBack={onBack}
        action={
          canCreate
            ? {
                icon: Plus,
                label: t("createProjectAction"),
                onClick: () => setCreating(true),
              }
            : undefined
        }
        secondaryAction={
          selection?.openPicker ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={t("selection.chooseExisting")}
                  onClick={selection.openPicker}
                >
                  <FolderInput />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{t("selection.chooseExisting")}</TooltipContent>
            </Tooltip>
          ) : undefined
        }
      />
      <SettingsPaneBody>
        <div className="grid min-w-0 gap-4">
          <RouteSearchDraft
            value={search}
            routeKey={JSON.stringify([
              selection?.wakerId,
              selection?.channelId,
              selectedOnly,
              search,
            ])}
            active={active}
            onCommit={setSearch}
          >
            {(input) => (
              <SettingsPaneSearch
                autoFocus={!selectedOnly}
                aria-label={t("search")}
                placeholder={t("search")}
                {...input}
              />
            )}
          </RouteSearchDraft>
          {selectionError ? (
            <p role="alert" className="text-destructive type-resource-body">
              {localApiErrorMessage(selectionError, t("selection.failed"))}
            </p>
          ) : null}
          {query.isError && projects.length ? (
            <QueryRefreshError
              error={query.error}
              pending={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          ) : null}
          {!projects.length && (
            <QueryState
              dense
              pending={query.isPending}
              error={query.error}
              emptyState={
                <EmptyState
                  density="compact"
                  scene={search.trim() ? "search" : "projects"}
                  title={
                    search.trim()
                      ? t("noResults")
                      : t(
                          selectedOnly
                            ? selection?.channelId
                              ? "selection.teamEmpty"
                              : "selection.empty"
                            : selection
                              ? "emptyProjects"
                              : "emptyHint",
                        )
                  }
                />
              }
              onRetry={() => void query.refetch()}
            />
          )}
          {[false, true].map((shared) => {
            const items = projects.filter(
              (project) => Boolean(project.shared) === shared && project.id,
            );
            if (!items.length) return null;
            return (
              <SettingsGroup
                key={String(shared)}
                title={t(shared ? "catalog.shared" : "catalog.personal")}
              >
                <SettingsCard navigation={items.length > 1}>
                  {items.map((project) => {
                    const { id = "", name = "" } = project;
                    const added = selection
                      ? Boolean(project.selected)
                      : Boolean(addedProjectIds?.includes(id));
                    const label = selection
                      ? selectedOnly
                        ? "selection.remove"
                        : added
                          ? "selection.selected"
                          : "selection.use"
                      : added
                        ? "catalog.added"
                        : "catalog.add";
                    const directory = project.sources?.find(
                      (source) => source.isDefault,
                    );
                    return (
                      <div
                        key={id}
                        className="border-border-subtle flex min-w-0 items-center gap-1 border-t pr-3 first:border-t-0"
                      >
                        <SettingsNavigationRow
                          density="compact"
                          ariaLabel={t("viewProject", { name })}
                          title={<span className="block truncate">{name}</span>}
                          description={
                            <span
                              className="block truncate"
                              title={directory?.path}
                            >
                              {project.available
                                ? directory?.path
                                : t("sourceUnavailable")}
                            </span>
                          }
                          visual={
                            <Folder className="text-content-secondary size-icon-md shrink-0" />
                          }
                          onClick={() =>
                            (selection?.openProject ?? setDetail)(id)
                          }
                        />
                        <Button
                          variant="ghost"
                          size="settings"
                          className="shrink-0"
                          disabled={
                            (!selectedOnly && added) ||
                            updateSelection.isPending ||
                            updateTeamSelection.isPending
                          }
                          aria-label={t(`${label}Named`, { name })}
                          onClick={() => {
                            if (selection?.channelId) {
                              updateTeamSelection.mutate({
                                path: {
                                  channelId: selection.channelId,
                                  projectId: id,
                                },
                                body: { selected: !selectedOnly },
                              });
                            } else if (selection?.wakerId) {
                              updateSelection.mutate({
                                path: {
                                  wakerId: selection.wakerId,
                                  projectId: id,
                                },
                                body: { selected: !selectedOnly },
                              });
                            } else {
                              onAdd?.(id, name);
                            }
                          }}
                        >
                          {t(label)}
                        </Button>
                      </div>
                    );
                  })}
                </SettingsCard>
              </SettingsGroup>
            );
          })}
          <ResourceInfiniteScroll
            hasMore={active && query.hasNextPage}
            pending={query.isFetching}
            error={query.isFetchNextPageError ? query.error : undefined}
            onLoadMore={() => void query.fetchNextPage()}
          />
        </div>
      </SettingsPaneBody>
    </>
  );
}
