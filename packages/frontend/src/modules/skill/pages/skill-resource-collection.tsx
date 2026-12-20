import { InstalledResourceGroup } from "@/modules/settings";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { listLibrarySkillsQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  withLocalErrorSurface,
  withLocalErrorMutation,
  localApiErrorMessage,
} from "@/shared/api/local-error-surface";
import { listLibrarySkills } from "@/shared/api/generated/sdk.gen";
import { ResourceCatalogEmpty } from "@/shared/ui/resource-catalog-empty";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import { ResourceCatalogToolbar } from "@/shared/ui/resource-catalog";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { useResourceWindow } from "@/shared/hooks/use-resource-window";
import {
  listWakerSkillsOptions,
  setWakerSkillEnabledMutation,
  invalidateVisibleSkillQueries,
} from "../api/skill-queries";
import { SkillCatalog } from "../components/skill-catalog";
import { SkillCard } from "../components/skill-card";
import { toSkillSummary } from "../model/skill-view";

function skillLibraryKey(search: string) {
  return [
    ...listLibrarySkillsQueryKey({ query: { query: search, pageSize: 100 } }),
    "catalog",
  ];
}

function matchingSkills(
  items: Parameters<typeof toSkillSummary>[0][],
  search: string,
) {
  const needle = search.trim().toLocaleLowerCase();
  return items.flatMap((item) => {
    const skill = toSkillSummary(item);
    return skill &&
      (!needle ||
        `${skill.name} ${skill.description}`
          .toLocaleLowerCase()
          .includes(needle))
      ? [skill]
      : [];
  });
}

export function usePartnerSkillResources(wakerId: string, search = "") {
  const active = useRouteSceneActive();
  const options = listWakerSkillsOptions(
    withLocalErrorSurface({ path: { wakerId }, query: { query: search } }),
  );
  const installed = useQuery({
    ...options,
    enabled: active && Boolean(wakerId),
  });
  const skills = useMemo(
    () => matchingSkills(installed.data ?? [], search),
    [installed.data, search],
  );
  useQueryEvents({
    topic: "resources",
    resource: { kind: "global" },
    queryKeys: [skillLibraryKey(search), options.queryKey],
    active,
  });
  return { ...installed, skills };
}

function useSkillSwitch(wakerId: string) {
  const { t } = useTranslation("plugin");
  const client = useQueryClient();
  const toggle = useMutation({
    ...withLocalErrorMutation(setWakerSkillEnabledMutation()),
    onSuccess: () => invalidateVisibleSkillQueries(client),
  });
  const setEnabled = (skillId: string, enabled: boolean) =>
    toggle.mutate({ path: { wakerId, skillId }, body: { enabled } });
  const toggleError = toggle.error && (
    <p role="alert" className="text-destructive type-body">
      {localApiErrorMessage(toggle.error, t("skill:toggleFailed"))}
    </p>
  );
  return { toggle, setEnabled, toggleError };
}

export function InstalledSkillSection({
  wakerId,
  installed,
}: {
  wakerId: string;
  installed: ReturnType<typeof usePartnerSkillResources>;
}) {
  const { t } = useTranslation("plugin");
  const active = useRouteSceneActive();
  const { skills } = installed;
  const { toggle, setEnabled, toggleError } = useSkillSwitch(wakerId);
  const window = useResourceWindow(skills, wakerId, 24);
  return (
    <InstalledResourceGroup
      title={t("skills")}
      empty={skills.length === 0}
      pending={installed.isPending}
      refreshing={installed.isFetching}
      error={installed.error}
      onRetry={() => void installed.refetch()}
    >
      {window.visible.map((skill) => (
        <SkillCard
          key={skill.id}
          skill={skill}
          wakerId={wakerId}
          headingLevel={4}
          disabled={toggle.isPending}
          onEnabledChange={(enabled) => setEnabled(skill.id, enabled)}
        />
      ))}
      {toggleError}
      <ResourceInfiniteScroll
        showLoadMoreButton={false}
        hasMore={active && window.hasMore}
        onLoadMore={window.loadMore}
      />
    </InstalledResourceGroup>
  );
}

/** 分类概览只读取独立技能摘要；插件技能由所属插件展示。 */
export function SkillResourceCollection({
  wakerId = "",
  search = "",
  filters,
  category = null,
  onCategoryChange,
  onInstall,
}: {
  wakerId?: string;
  search?: string;
  filters?: ReactNode;
  category?: string | null;
  onCategoryChange?: (category: string | null) => void;
  onInstall?: (id: string, name: string) => void;
}) {
  const { t } = useTranslation("plugin");
  const active = useRouteSceneActive();
  const libraryKey = skillLibraryKey(search);
  const library = useQuery({
    queryKey: libraryKey,
    queryFn: async ({ signal }) => {
      const items = [];
      for (let pageNum = 1; ; pageNum++) {
        const { data } = await listLibrarySkills(
          withLocalErrorSurface({
            query: { query: search, pageNum, pageSize: 100 },
            signal,
            throwOnError: true as const,
          }),
        );
        const page = data.resources ?? [];
        items.push(...page);
        if (items.length >= (data.totalSize ?? 0) || page.length === 0)
          return items;
      }
    },
    enabled: active && !wakerId,
  });
  const installed = usePartnerSkillResources(wakerId, search);
  const query = wakerId ? installed : library;
  const librarySkills = useMemo(
    () => (wakerId ? [] : matchingSkills(library.data ?? [], search)),
    [library.data, search, wakerId],
  );
  const skills = wakerId ? installed.skills : librarySkills;
  const { toggle, setEnabled, toggleError } = useSkillSwitch(wakerId);
  const count = useMemo(
    () =>
      !wakerId || category === null
        ? skills.length
        : skills.filter((skill) =>
            category === ""
              ? !skill.categories?.length
              : skill.categories?.includes(category),
          ).length,
    [category, skills, wakerId],
  );
  return (
    <div className="grid min-w-0 gap-8">
      <ResourceCatalogToolbar>{filters}</ResourceCatalogToolbar>
      <div className="grid min-w-0 gap-3">
        {wakerId && query.data !== undefined && (
          <p className="type-resource-body text-resource-muted">
            {t("skill:count", { count })}
          </p>
        )}
        {skills.length === 0 ? (
          <QueryState
            loadingLayout="catalog-rows"
            pending={query.isPending}
            error={query.error}
            emptyState={
              <ResourceCatalogEmpty
                kind="skills"
                search={Boolean(search)}
                category={category !== null}
                installed={Boolean(wakerId)}
              />
            }
            onRetry={() => void query.refetch()}
          />
        ) : (
          <SkillCatalog
            skills={skills}
            wakerId={wakerId}
            paginationKey={JSON.stringify([wakerId, search, category])}
            category={category}
            hasSearch={Boolean(search)}
            onCategoryChange={onCategoryChange}
            disabled={toggle.isPending}
            onEnabledChange={(skill, enabled) => setEnabled(skill.id, enabled)}
            onInstall={onInstall}
          />
        )}
      </div>
      {skills.length > 0 && query.error && (
        <QueryRefreshError
          error={query.error}
          pending={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      {toggleError}
    </div>
  );
}
