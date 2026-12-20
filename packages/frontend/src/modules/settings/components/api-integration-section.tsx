import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { useEffect, useId, useMemo, useRef, useState, type Ref } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound, Pencil, Plus } from "lucide-react";
import { deleteIntegrationKey } from "@/shared/api/integration-service";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsIntegrationKey as APIKey } from "@/shared/api/generated/types.gen";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { SettingsDangerButton } from "@/shared/ui/settings-danger-button";
import { SettingsInlineConfirmation } from "@/shared/ui/settings-inline-confirmation";
import { Pagination } from "@/shared/ui/pagination";
import { StatusPill } from "@/shared/ui/status-pill";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  apiKeysOptions,
  apiKeysQueryKey,
  type IntegrationServiceRead,
} from "../api/integration-queries";
import {
  SettingsCard,
  SettingsContentShell,
  SettingsGroup,
} from "./settings-section-layout";
import { APIServiceSettings } from "./api-service-settings";
import { useIntegrationCopy } from "../use-integration-copy";
import { SettingsEmptyState } from "./settings-empty-state";
import { APIKeyDialog } from "./api-key-dialog";

function APIKeyItem({
  entry,
  checkedAt,
  date,
  onEdit,
  fallbackFocus,
}: {
  entry: APIKey;
  checkedAt: number;
  date: (value: number | undefined) => string;
  onEdit: () => void;
  fallbackFocus: () => HTMLElement | null;
}) {
  const t = useIntegrationCopy();
  const id = useId();
  const client = useQueryClient();
  const deleteButton = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  // 确认期间即使列表刷新也只提交用户看到的那一版密钥。
  const [pendingDelete, setPendingDelete] = useState<APIKey>();
  const deletion = useMutation({
    retry: false,
    mutationFn: (target: APIKey) =>
      deleteIntegrationKey(target.id ?? "", target.revision ?? 0),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: apiKeysQueryKey() });
      setPendingDelete(undefined);
    },
  });
  function cancelDelete() {
    if (deletion.isPending) return;
    setPendingDelete(undefined);
    deletion.reset();
  }
  const status = entry.revokedAt
    ? "revoked"
    : entry.expiresAt && entry.expiresAt <= checkedAt
      ? "expired"
      : entry.enabled === false
        ? "inactive"
        : entry.enabled === true
          ? "active"
          : "unknownValue";
  return (
    <li aria-label={entry.name} className="min-w-0">
      <div className="ui-sg-row ui-ss-domain">
        <span className="ui-ss-domain__name">
          <span className="ui-ss-tile">
            <KeyRound className="size-icon-sm" aria-hidden="true" />
          </span>
          <b title={entry.name}>{entry.name}</b>
          <StatusPill
            tone={
              status === "active"
                ? "connected"
                : status === "expired"
                  ? "attention"
                  : "unavailable"
            }
          >
            {t(status)}
          </StatusPill>
        </span>
        <Button
          type="button"
          size="settings"
          variant="settings-outline"
          aria-expanded={expanded}
          aria-controls={expanded ? id : undefined}
          disabled={deletion.isPending}
          onClick={() => {
            setExpanded(!expanded);
            cancelDelete();
          }}
        >
          {t(expanded ? "collapse" : "details")}
        </Button>
      </div>
      {expanded ? (
        <div className="ui-ss-rise" id={id}>
          <div className="ui-sg-row ui-sm-model">
            <div className="ui-sg-label">
              <b>
                <code className="select-text">{entry.displayPrefix}…</code>
              </b>
              <dl className="type-caption text-content-secondary flex flex-wrap gap-x-4 gap-y-1">
                {(
                  [
                    ["created", date(entry.createdAt) || "—"],
                    ["lastUsed", date(entry.lastUsedAt) || t("neverUsed")],
                    ["expires", date(entry.expiresAt) || t("noExpiry")],
                  ] as const
                ).map(([label, value]) => (
                  <div key={label} className="flex min-w-0 flex-wrap gap-x-2">
                    <dt>{t(label)}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </div>
            <div className="ui-sg-control">
              {!entry.revokedAt ? (
                <Button
                  type="button"
                  variant="settings-outline"
                  size="settings"
                  disabled={Boolean(pendingDelete)}
                  onClick={onEdit}
                >
                  <Pencil aria-hidden="true" />
                  {t("edit")}
                </Button>
              ) : null}
              <SettingsDangerButton
                ref={deleteButton}
                disabled={Boolean(pendingDelete)}
                onClick={() => setPendingDelete(entry)}
              >
                {t("delete")}
              </SettingsDangerButton>
            </div>
          </div>
          {pendingDelete ? (
            <SettingsInlineConfirmation
              title={t("deleteTitle")}
              description={
                <>
                  <b>{pendingDelete.name}</b>
                  <small>{t("deleteHelp")}</small>
                </>
              }
              cancel={t("cancel")}
              confirm={t("confirmDelete")}
              pending={deletion.isPending}
              error={
                deletion.error ? (
                  <p role="alert" className="type-body text-destructive">
                    {localApiErrorMessage(deletion.error, t("failed"))}
                  </p>
                ) : null
              }
              onClose={cancelDelete}
              onConfirm={() => deletion.mutate(pendingDelete)}
              returnFocusTo={() => deleteButton.current ?? fallbackFocus()}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

export function APIIntegrationSection({
  service,
  editorRef,
  onReady,
}: {
  service?: IntegrationServiceRead;
  editorRef?: Ref<() => void>;
  onReady?: () => void;
} = {}) {
  const t = useIntegrationCopy();
  const { i18n } = useTranslation();
  const [params, setParams] = useSearchParams();
  const createButton = useRef<HTMLButtonElement>(null);
  const page = Math.max(1, Number(params.get("keysPage")) || 1);
  const requestedSize = Number(params.get("keysPageSize"));
  const size = [10, 30, 50].includes(requestedSize) ? requestedSize : 10;
  const query = useQuery(apiKeysOptions(page, size));
  useEffect(() => {
    if (!query.isPending && !service?.isPending) onReady?.();
  }, [onReady, query.isPending, service?.isPending]);
  const [openedAt] = useState(Date.now);
  const checkedAt = Math.max(openedAt, query.dataUpdatedAt);
  const entries = query.data?.resources ?? [];
  const [dialog, setDialog] = useState<{
    action: "edit" | "create";
    entry?: APIKey;
  }>();
  const formatter = useMemo(
    () =>
      new Intl.DateTimeFormat(i18n.resolvedLanguage, {
        dateStyle: "medium",
        timeStyle: "short",
      }),
    [i18n.resolvedLanguage],
  );
  const date = (value: number | undefined) =>
    value ? formatter.format(value) : "";
  function pagination(patch: Record<string, string>) {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(patch)) next.set(key, value);
    setParams(next);
  }
  return (
    <SettingsContentShell showHeader={false}>
      <APIServiceSettings service={service} editorRef={editorRef} />
      <SettingsGroup
        title={t("keys")}
        trailing={
          <Button
            ref={createButton}
            type="button"
            size="settings"
            variant="settings-outline"
            onClick={() => setDialog({ action: "create" })}
          >
            <Plus aria-hidden="true" />
            {t("create")}
          </Button>
        }
      >
        <SettingsCard data-od-id="api-keys-list">
          {query.isPending ? (
            <div
              role="status"
              aria-busy="true"
              aria-label={t("keys")}
              className="grid gap-3 px-4 py-3"
            >
              <Skeleton className="h-row-detail w-full" />
              <Skeleton className="h-row-detail w-full" />
            </div>
          ) : query.error && !query.data ? (
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <p role="alert" className="type-resource-body text-destructive">
                {localApiErrorMessage(query.error, t("readFailed"))}
              </p>
              <Button
                type="button"
                size="settings"
                variant="settings-outline"
                onClick={() => void query.refetch()}
              >
                {t("retry")}
              </Button>
            </div>
          ) : (
            <>
              {!entries.length ? (
                query.error ? null : query.data?.totalSize ? (
                  <p className="type-resource-body text-content-secondary px-4 py-3">
                    {t("emptyPage")}
                  </p>
                ) : (
                  <div data-od-id="api-keys-empty">
                    <SettingsEmptyState
                      kind="credential"
                      title={t("empty")}
                      description={t("emptyHelp")}
                    />
                  </div>
                )
              ) : (
                <ul
                  aria-label={t("keys")}
                  className="divide-border-subtle divide-y"
                >
                  {entries.map((entry) => (
                    <APIKeyItem
                      key={entry.id}
                      entry={entry}
                      checkedAt={checkedAt}
                      date={date}
                      onEdit={() => setDialog({ action: "edit", entry })}
                      fallbackFocus={() => createButton.current}
                    />
                  ))}
                </ul>
              )}
              {(query.data?.totalSize ?? 0) > 0 && (
                <div className="min-w-0 overflow-x-auto px-4 py-3">
                  <Pagination
                    labels={{
                      navigation: t("pagination.navigation"),
                      previous: t("pagination.previous"),
                      next: t("pagination.next"),
                      page: (page) => t("pagination.page", { page }),
                      pageSize: (count) => t("pagination.pageSize", { count }),
                      pageSizeSelection: t("pagination.pageSizeSelection"),
                      total: (count) => t("pagination.total", { count }),
                    }}
                    page={page}
                    pageSize={size}
                    pageSizeOptions={[10, 30, 50]}
                    totalItems={query.data?.totalSize ?? 0}
                    pending={query.isFetching}
                    onPageChange={(page) =>
                      pagination({ keysPage: String(page) })
                    }
                    onPageSizeChange={(size) =>
                      pagination({ keysPage: "1", keysPageSize: String(size) })
                    }
                  />
                </div>
              )}
              {query.error ? (
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <p
                    role="alert"
                    className="type-resource-body text-destructive"
                  >
                    {localApiErrorMessage(query.error, t("readFailed"))}
                  </p>
                  <Button
                    type="button"
                    size="settings"
                    variant="settings-outline"
                    disabled={query.isFetching}
                    onClick={() => void query.refetch()}
                  >
                    {t("retry")}
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </SettingsCard>
      </SettingsGroup>
      {(dialog?.action === "create" || dialog?.action === "edit") && (
        <APIKeyDialog
          entry={dialog.entry}
          onClose={() => setDialog(undefined)}
        />
      )}
    </SettingsContentShell>
  );
}
