import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { chatHref } from "@/shared/lib/chat-navigation";
import { Button } from "@/shared/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import {
  loadMoreStorage,
  storageEntitiesOptions,
  storageKeys,
} from "../api/storage";
import { SettingsEmptyState } from "./settings-empty-state";
import { SettingsCard } from "./settings-section-layout";
import { StorageHistory, StorageHistoryRow } from "./storage-history";
import { StorageError, StorageLoading } from "./storage-feedback";
import { useStorageDeleteFocus } from "./storage-delete-focus";

const ChatTaskDialog = lazy(() =>
  import("@/modules/chat").then((module) => ({
    default: module.ChatTaskDialog,
  })),
);

export function StorageChatList({
  active,
  disabled,
  wakerId,
  wakerName,
  fallbackFocus,
}: {
  active: boolean;
  disabled: boolean;
  wakerId?: string;
  wakerName?: string;
  fallbackFocus: () => HTMLElement | null;
}) {
  const { t } = useTranslation(["storage", "chat", "common"]);
  const navigate = useNavigate();
  const client = useQueryClient();
  const [selected, setSelected] = useState<{ id: string; title: string }>();
  const chatList = useRef<HTMLDivElement>(null);
  const deleteFocus = useStorageDeleteFocus(fallbackFocus);
  const options = storageEntitiesOptions("chats", wakerId);
  const list = useInfiniteQuery({
    ...options,
    enabled: active,
  });
  const pages = list.data?.pages ?? [];
  const results = wakerId
    ? pages.flatMap((page) => page.items ?? [])
    : (pages[0]?.items ?? []).slice(0, 10);
  const rows = results.filter((row): row is typeof row & { id: string } =>
    Boolean(row.id),
  );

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
        <TooltipProvider>
          <StorageHistory
            ref={chatList}
            label={t(wakerId ? "chatTab" : "chats")}
            columns={[t("chatTab"), t("attachments"), t("wakers")]}
          >
            {rows.map((row) => {
              const id = row.id;
              const title = row.title || t("chatFallback");
              const attachments = t("attachmentCount", {
                count: row.fileCount ?? 0,
              });
              const ownerId = row.wakerId || wakerId || "";
              const ownerName = ownerId
                ? row.wakerName || wakerName
                : t("common:partnerNavigation.nativeChat");
              return (
                <StorageHistoryRow
                  key={id}
                  title={title}
                  second={attachments}
                  third={ownerName || t("wakerFallback")}
                  bytes={row.bytes ?? 0}
                  sizeHint={t("chatSizeScope")}
                  onOpen={() => navigate(chatHref(id, ownerId))}
                  action={
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="danger-quiet"
                          disabled={disabled}
                          aria-label={t("deleteChat", { title })}
                          data-storage-delete-action={id}
                          onClick={() => {
                            deleteFocus.capture(chatList.current, id);
                            setSelected({ id, title });
                          }}
                        >
                          <Trash2 strokeWidth={1.5} aria-hidden />
                        </Button>
                      </TooltipTrigger>
                      <TooltipContent>{t("chat:deleteTask")}</TooltipContent>
                    </Tooltip>
                  }
                />
              );
            })}
          </StorageHistory>
        </TooltipProvider>
      ) : list.isSuccess && !list.hasNextPage ? (
        <SettingsCard>
          <SettingsEmptyState kind="history" title={t("noChats")} />
        </SettingsCard>
      ) : null}
      {wakerId && list.hasNextPage ? (
        <div className="mt-3">
          <Button
            type="button"
            size="settings"
            variant="settings-outline"
            disabled={disabled || list.isFetching}
            onClick={() => void loadMoreStorage(client, options.queryKey, list)}
          >
            {t("more")}
          </Button>
        </div>
      ) : null}
      {selected ? (
        <Suspense fallback={null}>
          <ChatTaskDialog
            key={selected.id}
            chatId={selected.id}
            mode="delete"
            open
            title={selected.title}
            returnFocusTo={deleteFocus.target}
            disabled={disabled}
            onOpenChange={(open) => {
              if (!open) setSelected(undefined);
            }}
            onDeleted={() => {
              deleteFocus.markRemoved();
              for (const queryKey of [
                storageKeys.usage,
                storageKeys.entities,
                storageKeys.files,
              ]) {
                void client.invalidateQueries({ queryKey });
              }
            }}
          />
        </Suspense>
      ) : null}
    </>
  );
}
