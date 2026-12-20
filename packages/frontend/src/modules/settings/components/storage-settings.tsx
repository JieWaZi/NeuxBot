import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import {
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { chatHref } from "@/shared/lib/chat-navigation";
import { Button } from "@/shared/ui/button";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { Avatar } from "@/shared/ui/avatar";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  loadMoreStorage,
  storageEntitiesOptions,
  storageKeys,
} from "../api/storage";
import { SettingsEmptyState } from "./settings-empty-state";
import { SettingsCard } from "./settings-section-layout";
import { StorageHistory, StorageHistoryRow } from "./storage-history";
import { StorageError, StorageLoading } from "./storage-feedback";
import { StorageCleanup } from "./storage-cleanup-dialog";
import { StorageRetentionSettings } from "./storage-retention-settings";
import { StoragePartnerDetails } from "./storage-files";
import { StorageOverview } from "./storage-overview";
import { StorageChatList } from "./storage-chat-list";

function StorageWakerList({
  active,
  offline,
  onOpenFiles,
}: {
  active: boolean;
  offline: boolean;
  onOpenFiles: (id: string) => void;
}) {
  const { t } = useTranslation("storage");
  const client = useQueryClient();
  const options = storageEntitiesOptions("wakers");
  const list = useInfiniteQuery({
    ...options,
    enabled: active,
  });
  const rows = (list.data?.pages ?? []).flatMap((page) => page.items ?? []);

  return (
    <>
      {list.isPending ? <StorageLoading history /> : null}
      {list.isError ? (
        <StorageError
          error={list.error}
          retry={() => void list.refetch()}
          stale={rows.length > 0}
        />
      ) : null}
      {rows.length ? (
        <StorageHistory
          label={t("wakers")}
          columns={[t("wakers"), t("files"), t("chatTab")]}
        >
          {rows.map((row) => {
            const title = row.title || t("wakerFallback");
            const id = row.id;
            return (
              <StorageHistoryRow
                key={id}
                title={title}
                icon={
                  <Avatar
                    name={title}
                    src={row.avatar}
                    size="xs"
                    animated={false}
                  />
                }
                second={t("fileCount", { count: row.fileCount ?? 0 })}
                third={t("chatCount", { count: row.chatCount ?? 0 })}
                bytes={row.bytes ?? 0}
                onOpen={id ? () => onOpenFiles(id) : undefined}
              />
            );
          })}
        </StorageHistory>
      ) : list.isSuccess && !list.hasNextPage ? (
        <SettingsCard>
          <SettingsEmptyState kind="partners" title={t("noPartners")} />
        </SettingsCard>
      ) : null}
      {list.hasNextPage ? (
        <div className="mt-3">
          <Button
            size="settings"
            variant="settings-outline"
            disabled={offline || list.isFetching}
            onClick={() => void loadMoreStorage(client, options.queryKey, list)}
          >
            {t("more")}
          </Button>
        </div>
      ) : null}
    </>
  );
}

export function StorageSettings({
  partnerId,
  showSceneChrome,
}: {
  partnerId?: string;
  showSceneChrome: boolean;
}) {
  const { t } = useTranslation("storage");
  const active = useRouteSceneActive();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const ranking = useRef<HTMLElement>(null);
  const tab = params.get("tab") === "chats" ? "chats" : "wakers";
  const kind = params.get("files");
  const id = params.get("owner");
  function openFiles(owner: string) {
    setParams(
      { files: "wakers", owner },
      { state: { fromStorageOverview: true } },
    );
  }
  const connection = useQueryEvents({
    topic: "storage",
    observeConnection: true,
    resource: { kind: "global" },
    active,
    enabled: active,
    queryKeys: Object.values(storageKeys),
    eventTypes: ["storage.changed"],
  });
  const offline =
    connection.state === "unavailable" || connection.state === "reconnecting";
  if (kind === "chats" && id) {
    return <Navigate to={chatHref(id, "")} replace />;
  }
  if (partnerId) {
    return (
      <StoragePartnerDetails
        key={partnerId}
        scope={{ kind: "wakers", id: partnerId }}
        active={active}
        disabled={offline}
        showSceneChrome={showSceneChrome}
        onBack={() => {
          if (location.state?.fromStorageOverview === true) navigate(-1);
          else setParams({}, { replace: true });
        }}
      />
    );
  }
  return (
    <>
      {offline ? (
        <p role="status" className="type-body text-content-secondary">
          {t("offline")}
        </p>
      ) : null}
      <StorageOverview active={active} />
      <header ref={ranking} className="ui-sb2-head ui-sb2-head--row">
        <h2>{t("ranking")}</h2>
        <SegmentedControl
          appearance="settings"
          ariaLabel={t("ranking")}
          options={[
            { value: "wakers", label: t("wakers") },
            { value: "chats", label: t("chatTab") },
          ]}
          value={tab}
          onValueChange={(value) => {
            const next = new URLSearchParams(params);
            if (value === "chats") next.set("tab", value);
            else next.delete("tab");
            setParams(next, { replace: true, state: location.state });
          }}
        />
      </header>
      {tab === "wakers" ? (
        <StorageWakerList
          active={active}
          offline={offline}
          onOpenFiles={openFiles}
        />
      ) : (
        <StorageChatList
          active={active}
          disabled={offline}
          fallbackFocus={() =>
            ranking.current?.querySelector<HTMLElement>(
              'button[role="radio"][aria-checked="true"]',
            ) ?? null
          }
        />
      )}
      <StorageRetentionSettings active={active} disabled={offline} />
      <StorageCleanup active={active} disabled={offline} />
    </>
  );
}
