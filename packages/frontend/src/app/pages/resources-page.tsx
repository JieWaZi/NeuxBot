import { PartnerPicker, WakerDetailLayout } from "@/modules/waker";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Package, Sparkles, Cable, Plus } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  PLUGIN_CATEGORY_LABELS,
  PluginResourceCollection,
  pluginBrowseCategoryFromParam,
  type PluginBrowseCategory,
} from "@/modules/plugin";
import { SkillResourceCollection } from "@/modules/skill";
import { WorkflowResourceCollection } from "@/modules/workflow";
import { ConnectorResourceCollection } from "@/modules/connector";
import {
  ResourcePageSurface,
  ResourcePageHeader,
} from "@/shared/ui/resource-page";
import { SearchField } from "@/shared/ui/search-field";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { SceneBreadcrumbs } from "@/shared/ui/scene-breadcrumbs";
import { StatusNotice } from "@/shared/ui/status-notice";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import {
  getLibraryConnectorOptions,
  getLibrarySkillOptions,
  installLibrarySkillMutation,
  installLibraryConnectorMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  withLocalErrorSurface,
  withLocalErrorMutation,
  localApiErrorMessage,
} from "@/shared/api/local-error-surface";

import {
  changeResourceCategory,
  resourceCategoryFromParams,
} from "./resources-navigation";

type Installation = { kind: "skill" | "connector"; id: string; name: string };
export function ResourcesPage() {
  const { wakerId = "" } = useParams();
  return <ResourcesContent wakerId={wakerId} />;
}

function ResourcesContent({ wakerId }: { wakerId: string }) {
  const { t } = useTranslation("plugin");
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const active = useRouteSceneActive();
  const category = resourceCategoryFromParams(params, wakerId);
  const search = params.get("search") ?? "";
  const skillCategory = params.get("skillCategory");
  const skillCategoryName = skillCategory || t("skill:category.uncategorized");
  const skillSearchLabel =
    skillCategory === null
      ? t("skill:search")
      : t("skill:category.searchIn", { name: skillCategoryName });
  const skillLibraryParams = new URLSearchParams(params);
  skillLibraryParams.delete("skillCategory");
  skillLibraryParams.delete("source");
  const skillLibraryPath = wakerId
    ? `/wakers/${wakerId}/resources`
    : "/resources";
  const skillLibraryHref = `${skillLibraryPath}?${skillLibraryParams}`;
  const pluginCategory =
    category === "plugins" && !wakerId
      ? pluginBrowseCategoryFromParam(params.get("pluginCategory"))
      : undefined;
  const pluginCategoryName = pluginCategory
    ? t(PLUGIN_CATEGORY_LABELS[pluginCategory])
    : undefined;
  const pluginCategoryHref = (value?: PluginBrowseCategory) => {
    const next = new URLSearchParams(params);
    next.set("category", "plugins");
    next.delete("source");
    if (value) next.set("pluginCategory", value);
    else next.delete("pluginCategory");
    return `${location.pathname}?${next}`;
  };
  const [installation, setInstallation] = useState<Installation | null>(null);
  const commitSearch = (value: string) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (value) next.set("search", value);
      else next.delete("search");
      next.delete("page");
      next.delete("componentPage");
      next.delete("source");
      return next;
    });

  const searchLabel =
    category === "plugins"
      ? pluginCategoryName
        ? t("categorySearch", { name: pluginCategoryName })
        : t("searchPlugins")
      : category === "skills"
        ? skillSearchLabel
        : category === "connectors"
          ? t("connector:search")
          : t("workflow:search");
  const searchField = (
    <RouteSearchDraft
      active={active}
      routeKey={location.key}
      value={search}
      onCommit={commitSearch}
    >
      {(input) => (
        <SearchField
          appearance="catalog"
          size="md"
          width="full"
          aria-label={searchLabel}
          clearLabel={t("clearSearch")}
          placeholder={searchLabel}
          {...input}
        />
      )}
    </RouteSearchDraft>
  );
  const addResourceAction = (kind: "skills" | "connectors") => (
    <Button
      variant="catalog-primary"
      size="catalog"
      className="shrink-0 whitespace-nowrap"
      onClick={() =>
        navigate(
          `${wakerId ? `/wakers/${wakerId}/resources` : "/resources"}/${kind}/new?${new URLSearchParams({ returnTo: location.pathname + location.search })}`,
        )
      }
    >
      <Plus />
      {t(kind === "skills" ? "addSkill" : "addConnector")}
    </Button>
  );
  const workflowCreateAction = (
    <Button
      variant="catalog-primary"
      size="catalog"
      className="shrink-0 whitespace-nowrap"
      onClick={() =>
        navigate(`/workflows/new?draftId=${crypto.randomUUID()}`, {
          state: { resourceBack: location.pathname + location.search },
        })
      }
    >
      <Plus />
      {t("workflow:create")}
    </Button>
  );
  const targetPartner = params.get("partner") || undefined;
  const resourceTitle = t(
    category === "workflows" ? "workflow:title" : category,
  );
  const grouping = pluginCategoryName
    ? { label: pluginCategoryName, parentHref: pluginCategoryHref() }
    : category === "skills" && skillCategory !== null
      ? { label: skillCategoryName, parentHref: skillLibraryHref }
      : undefined;
  const collections = (
    <>
      <div key={category} className="space-y-5">
        {category === "plugins" ? (
          <PluginResourceCollection
            wakerId={wakerId}
            targetPartnerId={targetPartner}
            category={pluginCategory}
            categoryHref={pluginCategoryHref}
            searchField={searchField}
            search={search}
          />
        ) : category === "skills" ? (
          <SkillResourceCollection
            wakerId={wakerId}
            search={search}
            filters={
              <>
                <div className="basis-field-search-min min-w-0 grow">
                  {searchField}
                </div>
                {skillCategory === null && addResourceAction("skills")}
              </>
            }
            category={skillCategory}
            onCategoryChange={(value) =>
              setParams((current) => {
                const next = new URLSearchParams(current);
                next.delete("source");
                if (value === null) next.delete("skillCategory");
                else next.set("skillCategory", value);
                return next;
              })
            }
            onInstall={(id, name) =>
              setInstallation({ kind: "skill", id, name })
            }
          />
        ) : category === "workflows" ? (
          <WorkflowResourceCollection
            search={search}
            filters={
              <>
                <div className="basis-field-search-min min-w-0 grow">
                  {searchField}
                </div>
                {workflowCreateAction}
              </>
            }
          />
        ) : (
          <ConnectorResourceCollection
            wakerId={wakerId}
            search={search}
            filters={
              <>
                <div className="basis-field-search-min min-w-0 grow">
                  {searchField}
                </div>
                {addResourceAction("connectors")}
              </>
            }
            onInstall={(id, name) =>
              setInstallation({ kind: "connector", id, name })
            }
          />
        )}
      </div>
      {installation && (
        <IndependentInstallDialog
          resource={installation}
          targetPartner={targetPartner}
          onClose={() => setInstallation(null)}
        />
      )}
    </>
  );
  const content = (
    <>
      {(!wakerId || grouping) && (
        <SceneBreadcrumbs
          ariaLabel={resourceTitle}
          items={
            grouping
              ? [
                  { label: resourceTitle, href: grouping.parentHref },
                  { label: grouping.label },
                ]
              : [{ label: resourceTitle }]
          }
        />
      )}
      <ResourcePageSurface key={pluginCategory} appearance="catalog">
        <ResourcePageHeader
          appearance="catalog"
          backAction={
            pluginCategory
              ? {
                  label: t("back"),
                  onClick: () => navigate(pluginCategoryHref()),
                }
              : undefined
          }
          title={
            grouping?.label ?? (wakerId ? t("partnerResources") : resourceTitle)
          }
          description={
            category === "plugins"
              ? grouping
                ? undefined
                : t("browseDescription")
              : category === "skills"
                ? skillCategory === null
                  ? t("skill:libraryDescription")
                  : undefined
                : category === "connectors"
                  ? t(
                      wakerId
                        ? "connector:description"
                        : "connector:libraryDescription",
                    )
                  : t("workflow:subtitle")
          }
        />
        {wakerId ? (
          <div className="mb-5">
            <SegmentedControl
              appearance="resources"
              ariaLabel={t("title")}
              value={category}
              options={[
                {
                  value: "plugins",
                  label: t("plugins"),
                  icon: <Package />,
                  description: t("pluginsHelp"),
                },
                {
                  value: "skills",
                  label: t("skills"),
                  icon: <Sparkles />,
                  description: t("skillsHelp"),
                },
                {
                  value: "connectors",
                  label: t("connectors"),
                  icon: <Cable />,
                  description: t("connectorsHelp"),
                },
              ]}
              onValueChange={(value) =>
                setParams((current) => {
                  const next = changeResourceCategory(current, value);
                  return next;
                })
              }
            />
          </div>
        ) : null}
        {collections}
      </ResourcePageSurface>
    </>
  );
  return (
    <WakerDetailLayout
      active="resources"
      showBreadcrumbs={Boolean(wakerId) && !grouping}
      breadcrumbItems={[{ label: resourceTitle }]}
    >
      {content}
    </WakerDetailLayout>
  );
}
function IndependentInstallDialog({
  resource,
  targetPartner,
  onClose,
}: {
  resource: Installation;
  targetPartner?: string;
  onClose: () => void;
}) {
  const { t } = useTranslation("plugin");
  const client = useQueryClient();
  const [selected, setSelected] = useState<string[]>(
    targetPartner ? [targetPartner] : [],
  );
  const [done, setDone] = useState(false);
  const isSkill = resource.kind === "skill";
  const skillDetail = useQuery({
    ...getLibrarySkillOptions(
      withLocalErrorSurface({ path: { skillId: resource.id } }),
    ),
    enabled: isSkill && !done,
    refetchOnMount: "always",
  });
  const connectorDetail = useQuery({
    ...getLibraryConnectorOptions(
      withLocalErrorSurface({ path: { connectorId: resource.id } }),
    ),
    enabled: !isSkill && !done,
    refetchOnMount: "always",
  });
  const detail = isSkill ? skillDetail : connectorDetail;
  const skill = useMutation(
    withLocalErrorMutation(installLibrarySkillMutation()),
  );
  const connector = useMutation(
    withLocalErrorMutation(installLibraryConnectorMutation()),
  );
  const pending = skill.isPending || connector.isPending;
  const error = skill.error ?? connector.error;
  const installed = isSkill
    ? (skillDetail.data?.installedPartners?.flatMap(({ id }) =>
        id ? [id] : [],
      ) ?? [])
    : (connectorDetail.data?.installedPartnerIds ?? []);
  const wakerIds = selected.filter((id) => !installed.includes(id));
  const hasPartnerStatus =
    detail.isFetchedAfterMount && detail.data !== undefined;
  const canChoosePartners =
    !pending &&
    hasPartnerStatus &&
    !detail.isError &&
    detail.fetchStatus === "idle";
  const canInstall = canChoosePartners && wakerIds.length > 0;
  const install = async () => {
    if (!canInstall) return;
    try {
      if (isSkill)
        await skill.mutateAsync({
          path: { skillId: resource.id },
          body: { wakerIds },
        });
      else
        await connector.mutateAsync({
          path: { connectorId: resource.id },
          body: { wakerIds },
        });
      await client.invalidateQueries({
        predicate: (query) =>
          /Skill|Connector/.test(
            (query.queryKey[0] as { _id?: string } | undefined)?._id ?? "",
          ),
      });
      setDone(true);
    } catch {
      /* 错误由安装对话框就近显示。 */
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value && !pending) onClose();
      }}
    >
      <DialogContent
        title={t("installIndependent")}
        description={resource.name}
      >
        <div className="min-h-0 space-y-4 overflow-y-auto px-6 pb-5">
          {done ? (
            <StatusNotice tone="success">{t("succeeded")}</StatusNotice>
          ) : !hasPartnerStatus ? (
            <QueryState
              loadingLayout="content"
              pending={!detail.isFetchedAfterMount || detail.isPending}
              error={detail.error}
              onRetry={() => void detail.refetch()}
            />
          ) : (
            <>
              <PartnerPicker
                selected={wakerIds}
                onChange={setSelected}
                onlyPartner={targetPartner}
                installed={installed}
                disabled={!canChoosePartners}
              />
              {detail.isError && (
                <QueryRefreshError
                  error={detail.error}
                  pending={detail.isFetching}
                  onRetry={() => void detail.refetch()}
                />
              )}
            </>
          )}
          {error && (
            <p role="alert" className="type-body text-destructive">
              {localApiErrorMessage(error, t("failed"))}
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={onClose}>
            {t(done ? "close" : "cancel")}
          </Button>
          {!done && (
            <Button
              disabled={!canInstall}
              loading={pending}
              onClick={() => void install()}
            >
              {t("install")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
