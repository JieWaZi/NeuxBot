import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation, useParams, useSearchParams } from "react-router-dom";

import {
  invalidatePartnerMemory,
  invalidateTeamMemory,
  removeMemoryFromGroup,
  usePartnerMemoryEvents,
} from "../api/memory-queries";
import { useSettingsPaneTransition } from "@/shared/hooks/use-settings-pane-transition";
import {
  deleteMemory as deletePartnerMemory,
  deleteTeamMemory,
  listMemories,
  listTeamMemories,
  setMemoryCore,
  setTeamMemoryCore,
} from "@/shared/api/generated/sdk.gen";
import {
  listMemoriesQueryKey,
  listTeamMemoriesQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { MemoryFormDialog } from "../components/memory-form-dialog";
import { MemoryGroup } from "../components/memory-group";
import { RouteSearchDraft } from "@/shared/ui/route-search-draft";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import type { MemoryResource } from "../model/types";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
  SettingsPaneSearch,
} from "@/shared/ui/settings-pane";
import { WakerDetailLayout } from "@/modules/waker";
import {
  localApiErrorMessage,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import {
  localDateRangeBounds,
  normalizeDateInput,
} from "@/shared/lib/local-date";
import { Button } from "@/shared/ui/button";
import { QueryState } from "@/shared/ui/query-state";
import { DateRangePicker } from "@/shared/ui/date-range-picker";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
} from "@/shared/ui/dialog";
import {
  PageAction,
  ResourcePageHeader,
  ResourcePageSearchField,
  ResourcePageSurface,
  ResourcePageToolbar,
} from "@/shared/ui/resource-page";

const PAGE_SIZE = 20;

function readPage(value: string | null) {
  const page = Number(value);
  return Number.isSafeInteger(page) && page >= 1 ? page : 1;
}

export function WakerMemoryPage() {
  const { wakerId = "" } = useParams();
  return (
    <WakerDetailLayout active="memory">
      <WakerMemoryPanel key={wakerId} wakerId={wakerId} />
    </WakerDetailLayout>
  );
}

export function TeamMemoryPanel({
  teamId,
  onBack,
  title,
}: {
  teamId: string;
  onBack: () => void;
  title: string;
}) {
  return (
    <WakerMemoryPanel teamId={teamId} embedded onBack={onBack} title={title} />
  );
}

export function WakerMemoryPanel({
  wakerId = "",
  teamId,
  embedded = false,
  onBack,
  title,
}: {
  wakerId?: string;
  teamId?: string;
  embedded?: boolean;
  onBack?: () => void;
  title?: string;
}) {
  const { t } = useTranslation("memory");
  const [params, setParams] = useSearchParams();
  const queryClient = useQueryClient();
  const search = params.get("search") ?? "";
  const { key: routeKey } = useLocation();
  const active = useRouteSceneActive();
  const from = normalizeDateInput(params.get("from"));
  const to = normalizeDateInput(params.get("to"));
  const range = localDateRangeBounds(from, to);
  const corePage = readPage(params.get("corePage"));
  const regularPage = readPage(params.get("regularPage"));
  const queryEnabled = active && Boolean(wakerId || teamId) && range.valid;
  const sharedQuery = {
    pageSize: PAGE_SIZE,
    query: search || undefined,
    updatedAtEnd: range.end,
    updatedAtStart: range.start,
  };
  const options = (core: boolean, pageNum: number) => {
    const query = { ...sharedQuery, core, pageNum };
    const partner = withLocalErrorSurface({ path: { wakerId }, query });
    const team = teamId
      ? withLocalErrorSurface({ path: { teamId }, query })
      : undefined;
    return {
      queryKey: team
        ? listTeamMemoriesQueryKey(team)
        : listMemoriesQueryKey(partner),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const response = team
          ? await listTeamMemories({ ...team, signal, throwOnError: true })
          : await listMemories({ ...partner, signal, throwOnError: true });
        return response.data;
      },
      enabled: queryEnabled,
      subscribed: active,
    };
  };
  const core = useQuery(options(true, corePage));
  const regular = useQuery(options(false, regularPage));
  usePartnerMemoryEvents(wakerId);

  const coreLastPage = Math.max(
    1,
    Math.ceil((core.data?.totalSize ?? Infinity) / PAGE_SIZE),
  );
  const regularLastPage = Math.max(
    1,
    Math.ceil((regular.data?.totalSize ?? Infinity) / PAGE_SIZE),
  );
  useLayoutEffect(() => {
    if (!active || (corePage <= coreLastPage && regularPage <= regularLastPage))
      return;
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, page, lastPage] of [
          ["corePage", corePage, coreLastPage],
          ["regularPage", regularPage, regularLastPage],
        ] as const) {
          if (page <= lastPage) continue;
          if (lastPage === 1) next.delete(key);
          else next.set(key, String(lastPage));
        }
        return next;
      },
      { replace: true },
    );
  }, [active, coreLastPage, corePage, regularLastPage, regularPage, setParams]);

  const [formTarget, setFormTarget] = useState<
    MemoryResource | null | undefined
  >(undefined);
  const [deleteTarget, setDeleteTarget] = useState<MemoryResource | null>(null);
  useSettingsPaneTransition(embedded && formTarget !== undefined);
  const [focusTarget, setFocusTarget] = useState<{
    core: boolean;
    id: string;
  }>();
  const coreGroup = useRef<HTMLElement>(null);
  const regularGroup = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (!focusTarget) return;
    const group = (focusTarget.core ? coreGroup : regularGroup).current;
    const action = Array.from(
      group?.querySelectorAll<HTMLButtonElement>("[data-memory-core-action]") ??
        [],
    ).find((button) => button.dataset.memoryCoreAction === focusTarget.id);
    (action ?? group?.querySelector("h2"))?.focus();
  }, [focusTarget]);

  const refresh = () =>
    teamId
      ? invalidateTeamMemory(queryClient, teamId)
      : invalidatePartnerMemory(queryClient, wakerId);
  const setCore = useMutation({
    mutationFn: async ({
      memoryId,
      core,
    }: {
      memoryId: string;
      core: boolean;
    }) => {
      const body = { core };
      const request = { body, throwOnError: true } as const;
      if (teamId) {
        await setTeamMemoryCore(
          withLocalErrorSurface({ ...request, path: { teamId, memoryId } }),
        );
      } else {
        await setMemoryCore(
          withLocalErrorSurface({ ...request, path: { wakerId, memoryId } }),
        );
      }
    },
    onSuccess: async (_data, { memoryId, core }) => {
      await removeMemoryFromGroup(
        queryClient,
        wakerId,
        memoryId,
        !core,
        teamId,
      );
      await refresh();
      setFocusTarget({ core, id: memoryId });
    },
  });
  const deleteMemory = useMutation({
    mutationFn: async (memoryId: string) => {
      if (teamId) {
        await deleteTeamMemory(
          withLocalErrorSurface({
            path: { teamId, memoryId },
            throwOnError: true,
          }),
        );
      } else {
        await deletePartnerMemory(
          withLocalErrorSurface({
            path: { wakerId, memoryId },
            throwOnError: true,
          }),
        );
      }
    },
    onSuccess: refresh,
  });
  const toggleCore = (memory: MemoryResource) => {
    if (!memory.id || setCore.isPending) return;
    setCore.mutate({ memoryId: memory.id, core: !memory.core });
  };

  const coreItems = core.data?.resources ?? [];
  const showCoreGroup =
    coreItems.length > 0 || (core.data?.totalSize ?? 0) > 0 || core.isError;
  const coreIds = new Set(coreItems.map(({ id }) => id));
  const regularItems = (regular.data?.resources ?? []).filter(
    ({ id }) => !coreIds.has(id),
  );
  const updateFilters = (updates: Record<string, string>) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      next.delete("corePage");
      next.delete("regularPage");
      for (const [key, value] of Object.entries(updates)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });
  };
  const searchField = (
    <RouteSearchDraft
      active={active}
      routeKey={routeKey}
      value={search}
      delay={300}
      onCommit={(search) => updateFilters({ search })}
    >
      {(input) =>
        embedded && onBack ? (
          <SettingsPaneSearch
            aria-label={t("search")}
            placeholder={t("search")}
            {...input}
          />
        ) : (
          <ResourcePageSearchField
            appearance="catalog"
            aria-label={t("search")}
            placeholder={t("search")}
            {...input}
          />
        )
      }
    </RouteSearchDraft>
  );
  const changePage = (key: "corePage" | "regularPage", page: number) => {
    setParams((current) => {
      const next = new URLSearchParams(current);
      if (page > 1) next.set(key, String(page));
      else next.delete(key);
      return next;
    });
  };
  const groupActions = {
    pending: setCore.isPending,
    changingId: setCore.variables?.memoryId,
    error: setCore.isError ? setCore.error : undefined,
    deleting: deleteMemory.isPending,
    onToggleCore: toggleCore,
    onEdit: setFormTarget,
    onDelete: (memory: MemoryResource) => {
      deleteMemory.reset();
      setDeleteTarget(memory);
    },
  };
  const filtered = Boolean(search || from || to);
  const empty =
    !showCoreGroup &&
    !regularItems.length &&
    core.isSuccess &&
    regular.isSuccess;

  const dateRange = (
    <DateRangePicker
      appearance={embedded ? "icon" : "field"}
      from={from}
      labels={{
        clear: t("range.clear"),
        empty: t("range.allTime"),
        help: t("range.help"),
        title: t("range.title"),
        trigger: t("range.trigger"),
      }}
      to={to}
      onChange={(nextFrom, nextTo) =>
        updateFilters({ from: nextFrom, to: nextTo })
      }
    />
  );
  const groups = (
    <div className="grid min-w-0 gap-4">
      {showCoreGroup ? (
        <MemoryGroup
          {...groupActions}
          compact={embedded}
          sectionRef={coreGroup}
          title={t("core.title")}
          empty={t("manager.noResults")}
          items={coreItems}
          query={core}
          page={corePage}
          pageSize={PAGE_SIZE}
          onPageChange={(page) => changePage("corePage", page)}
        />
      ) : null}
      <MemoryGroup
        {...groupActions}
        compact={embedded}
        sectionRef={regularGroup}
        title={t("regular.title")}
        empty={t(filtered ? "manager.noResults" : "regular.empty")}
        items={regularItems}
        query={regular}
        page={regularPage}
        pageSize={PAGE_SIZE}
        onPageChange={(page) => changePage("regularPage", page)}
      />
    </div>
  );
  const editor =
    formTarget !== undefined ? (
      <MemoryFormDialog
        key={formTarget?.id ?? "create"}
        memory={formTarget}
        open
        layout={embedded ? "pane" : "dialog"}
        wakerId={wakerId}
        teamId={teamId}
        onOpenChange={(open) => {
          if (!open) setFormTarget(undefined);
        }}
      />
    ) : null;

  if (embedded && editor) return editor;
  return (
    <>
      {embedded && onBack ? (
        <>
          <SettingsPaneHeader
            title={title ?? t("title")}
            onBack={onBack}
            secondaryAction={dateRange}
            action={{
              label: t("addAction"),
              icon: Plus,
              onClick: () => setFormTarget(null),
            }}
          />
          <SettingsPaneBody>
            <div className="grid min-w-0 gap-4">
              {searchField}
              {empty ? (
                <QueryState
                  dense
                  emptyLabel={t(
                    filtered ? "manager.noResults" : "manager.empty",
                  )}
                  onRetry={() => {
                    void core.refetch();
                    void regular.refetch();
                  }}
                />
              ) : (
                groups
              )}
            </div>
          </SettingsPaneBody>
        </>
      ) : (
        <ResourcePageSurface appearance="catalog">
          <ResourcePageHeader
            appearance="catalog"
            title={t("title")}
            description={undefined}
          />
          <ResourcePageToolbar
            appearance="catalog"
            filters={
              <>
                {dateRange}
                {searchField}
                <PageAction
                  appearance="catalog"
                  intent="primary"
                  className="shrink-0 whitespace-nowrap"
                  onClick={() => setFormTarget(null)}
                >
                  <Plus />
                  {t("addAction")}
                </PageAction>
              </>
            }
          />

          <div className="mt-5">{groups}</div>
        </ResourcePageSurface>
      )}
      {editor}
      <Dialog
        open={Boolean(deleteTarget)}
        onOpenChange={(open) => {
          if (!open) setDeleteTarget(null);
        }}
      >
        <DialogContent
          description={t("delete.question")}
          size="sm"
          title={t("delete.title")}
        >
          {!teamId || deleteMemory.isError ? (
            <div className="px-6 pb-5">
              {!teamId ? (
                <p className="text-muted-foreground type-body">
                  {t("delete.description")}
                </p>
              ) : null}
              {deleteMemory.isError ? (
                <p role="alert" className="text-destructive type-body mt-3">
                  {localApiErrorMessage(deleteMemory.error, t("delete.failed"))}
                </p>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button disabled={deleteMemory.isPending} variant="secondary">
                {t("delete.cancel")}
              </Button>
            </DialogClose>
            <Button
              disabled={!deleteTarget?.id}
              loading={deleteMemory.isPending}
              variant="danger"
              onClick={() => {
                if (!deleteTarget?.id) return;
                deleteMemory.mutate(deleteTarget.id, {
                  onSuccess: () => setDeleteTarget(null),
                });
              }}
            >
              {deleteMemory.isPending
                ? t("delete.pending")
                : t("delete.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
