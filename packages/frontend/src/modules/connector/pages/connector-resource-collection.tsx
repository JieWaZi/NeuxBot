import { InstalledResourceGroup } from "@/modules/settings";
import { type ReactNode } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { listLibraryConnectorsQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import { listLibraryConnectors } from "@/shared/api/generated/sdk.gen";
import {
  withLocalErrorSurface,
  withLocalErrorMutation,
  localApiErrorMessage,
} from "@/shared/api/local-error-surface";
import { ResourceCardGrid } from "@/shared/ui/resource-page";
import {
  ResourceCatalogGroup,
  ResourceCatalogToolbar,
} from "@/shared/ui/resource-catalog";
import { useResourcePages } from "@/shared/hooks/use-resource-pages";
import { useResourceWindow } from "@/shared/hooks/use-resource-window";
import { ResourceInfiniteScroll } from "@/shared/ui/resource-infinite-scroll";
import { ResourceCatalogEmpty } from "@/shared/ui/resource-catalog-empty";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import {
  listWakerConnectorsOptions,
  setWakerConnectorEnabledMutation,
  invalidateVisibleConnectorQueries,
} from "../api/connector-queries";
import { ConnectorCard } from "../components/connector-card";
import { toConnectorSummary } from "../model/connector-view";
import type { ConnectorSummary } from "../model/types";

function connectorLibraryKey(search: string) {
  return listLibraryConnectorsQueryKey({
    query: { query: search, pageSize: 24 },
  });
}

export function usePartnerConnectorResources(wakerId: string, search = "") {
  const active = useRouteSceneActive();
  const options = listWakerConnectorsOptions(
    withLocalErrorSurface({ path: { wakerId }, query: { query: search } }),
  );
  const installed = useQuery({
    ...options,
    enabled: active && Boolean(wakerId),
  });
  useQueryEvents({
    topic: "resources",
    resource: { kind: "global" },
    queryKeys: [[...connectorLibraryKey(search), "infinite"], options.queryKey],
    active,
  });
  const connectors = (installed.data ?? []).flatMap(
    (item) => toConnectorSummary(item) ?? [],
  );
  return {
    ...installed,
    connectors,
    installedConnectors: connectors.filter(
      (connector) => connector.scope !== "built_in",
    ),
  };
}

function useConnectorSwitch(wakerId: string) {
  const { t } = useTranslation("plugin");
  const client = useQueryClient();
  const toggle = useMutation({
    ...withLocalErrorMutation(setWakerConnectorEnabledMutation()),
    onSuccess: () => invalidateVisibleConnectorQueries(client),
  });
  const toggleError = toggle.error && (
    <p role="alert" className="text-destructive type-body">
      {localApiErrorMessage(toggle.error, t("failed"))}
    </p>
  );
  const setEnabled = (connectorId: string, enabled: boolean) =>
    toggle.mutate({ path: { wakerId, connectorId }, body: { enabled } });
  return { toggle, toggleError, setEnabled };
}

export function InstalledConnectorSection({
  wakerId,
  installed,
}: {
  wakerId: string;
  installed: ReturnType<typeof usePartnerConnectorResources>;
}) {
  const { t } = useTranslation("plugin");
  const active = useRouteSceneActive();
  const { toggle, toggleError, setEnabled } = useConnectorSwitch(wakerId);
  const window = useResourceWindow(installed.installedConnectors, wakerId, 24);
  return (
    <InstalledResourceGroup
      title={t("connectors")}
      empty={window.visible.length === 0}
      pending={installed.isPending}
      refreshing={installed.isFetching}
      error={installed.error}
      onRetry={() => void installed.refetch()}
    >
      {window.visible.map((connector) => (
        <ConnectorCard
          key={connector.id}
          connector={connector}
          wakerId={wakerId}
          headingLevel={4}
          disabled={toggle.isPending}
          onEnabledChange={(enabled) => setEnabled(connector.id, enabled)}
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

export function ConnectorResourceCollection({
  wakerId = "",
  search = "",
  filters,
  onInstall,
}: {
  wakerId?: string;
  search?: string;
  filters?: ReactNode;
  onInstall?: (id: string, name: string) => void;
}) {
  const { t } = useTranslation("plugin");
  const active = useRouteSceneActive();
  const libraryKey = connectorLibraryKey(search);
  const library = useResourcePages({
    queryKey: libraryKey,
    fetchPage: async (pageNum, signal) => {
      const { data } = await listLibraryConnectors(
        withLocalErrorSurface({
          query: { query: search, pageNum, pageSize: 24 },
          signal,
          throwOnError: true as const,
        }),
      );
      return { items: data.resources ?? [], total: data.totalSize ?? 0 };
    },
    enabled: active && !wakerId,
  });
  const installed = usePartnerConnectorResources(wakerId, search);
  const query = wakerId ? installed : library;
  const connectors = wakerId
    ? installed.connectors
    : library.items.flatMap((item) => toConnectorSummary(item) ?? []);
  const window = useResourceWindow(
    connectors,
    JSON.stringify([wakerId, search]),
    24,
  );
  const visible = wakerId ? window.visible : connectors;
  const { toggle, toggleError, setEnabled } = useConnectorSwitch(wakerId);
  const mine = wakerId
    ? []
    : visible.filter(({ affectedWakerCount }) => affectedWakerCount > 0);
  const other = mine.length
    ? visible.filter(({ affectedWakerCount }) => affectedWakerCount === 0)
    : visible;
  const countsReady = !wakerId && library.items.length >= library.total;
  const myTitle = t("connector:myConnectors");
  const otherTitle = t("connector:otherConnectors");
  const rows = (items: ConnectorSummary[]) => (
    <ResourceCardGrid appearance="catalog">
      {items.map((connector) => (
        <ConnectorCard
          key={connector.id}
          connector={connector}
          wakerId={wakerId}
          disabled={toggle.isPending}
          onEnabledChange={(enabled) => setEnabled(connector.id, enabled)}
          onInstall={
            onInstall &&
            !wakerId &&
            connector.scope === "public" &&
            !connector.ownerWakerId
              ? () => onInstall(connector.id, connector.name)
              : undefined
          }
        />
      ))}
    </ResourceCardGrid>
  );
  return (
    <div className="grid min-w-0 gap-8">
      <ResourceCatalogToolbar>{filters}</ResourceCatalogToolbar>
      <div className="grid min-w-0 gap-3">
        {wakerId && query.data !== undefined && (
          <p className="type-resource-body text-resource-muted">
            {t("connector:count", { count: connectors.length })}
          </p>
        )}
        {query.isPending ||
        (query.isError && visible.length === 0) ||
        visible.length === 0 ? (
          <QueryState
            loadingLayout="catalog-rows"
            pending={query.isPending}
            error={query.error}
            emptyState={
              <ResourceCatalogEmpty
                kind="connectors"
                search={Boolean(search)}
                installed={Boolean(wakerId)}
              />
            }
            onRetry={() => void query.refetch()}
          />
        ) : null}
        {mine.length > 0 ? (
          <div className="grid min-w-0 gap-8">
            <ResourceCatalogGroup
              title={myTitle}
              aria-label={myTitle}
              count={countsReady ? mine.length : undefined}
            >
              {rows(mine)}
            </ResourceCatalogGroup>
            {other.length > 0 && (
              <ResourceCatalogGroup
                title={otherTitle}
                aria-label={otherTitle}
                count={countsReady ? other.length : undefined}
              >
                {rows(other)}
              </ResourceCatalogGroup>
            )}
          </div>
        ) : other.length > 0 ? (
          rows(other)
        ) : null}
        {visible.length > 0 &&
          query.isError &&
          (Boolean(wakerId) || !library.isFetchNextPageError) && (
            <QueryRefreshError
              error={query.error}
              pending={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          )}
        {toggleError}
        <ResourceInfiniteScroll
          showLoadMoreButton={false}
          hasMore={
            active &&
            (wakerId
              ? window.hasMore
              : Boolean(library.hasNextPage) && !library.isRefetchError)
          }
          pending={!wakerId && library.isFetching}
          error={
            !wakerId && library.isFetchNextPageError ? library.error : undefined
          }
          onLoadMore={
            wakerId ? window.loadMore : () => void library.fetchNextPage()
          }
        />
      </div>
    </div>
  );
}
