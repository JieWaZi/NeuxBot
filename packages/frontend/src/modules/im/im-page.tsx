import { Info, Plus } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  supportedIMPlatforms,
  imPlatformOf,
  imOverviewParams,
  SettingsContentShell,
  SettingsGroup,
  SettingsEmptyState,
  SettingsDisclosure,
} from "@/modules/settings";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { StatusPill } from "@/shared/ui/status-pill";
import { Skeleton } from "@/shared/ui/skeleton";
import { ConnectionDialog } from "./components/connection-dialog";
import { ConnectionSettingsRow } from "./components/connection-settings-row";
import { PlatformIcon } from "./components/platform-icon";
import { IMConnectionDetailPage } from "./im-connection-detail-page";
import { useIMBindings, useIMConnections } from "./queries";
import type { IMPlatform } from "./types";

export function IMPage() {
  const { t } = useTranslation("im");
  const query = useIMConnections();
  const [params, setParams] = useSearchParams();
  const requested = params.get("platform");
  const selectedPlatform =
    imPlatformOf(requested) ??
    query.data?.resources?.find((item) => item.id === params.get("connection"))
      ?.platform;
  const selected = imPlatformOf(selectedPlatform);
  const [collapsed, setCollapsed] = useState(false);
  const active = selected ?? (collapsed ? undefined : supportedIMPlatforms[0]);
  // 只有当前展开的平台有连接时才需要读取授权状态，多个连接共用一次读取。
  const needsBindings =
    !params.has("connection") &&
    Boolean(
      active && query.data?.resources?.some((item) => item.platform === active),
    );
  const bindings = useIMBindings("", needsBindings);
  const pendingAuthorization = useMemo(
    () =>
      new Set(
        (bindings.data ?? []).flatMap((binding) =>
          binding.connectionId && binding.state !== "approved"
            ? [binding.connectionId]
            : [],
        ),
      ),
    [bindings.data],
  );
  useEffect(() => {
    if (!requested && selected && params.has("connection")) {
      const next = new URLSearchParams(params);
      next.set("platform", selected);
      setParams(next, { replace: true });
    }
  }, [params, requested, selected, setParams]);
  function togglePlatform(item: IMPlatform, open: boolean) {
    const next = new URLSearchParams(params);
    if (open) next.set("platform", item);
    else next.delete("platform");
    setCollapsed(!open);
    setParams(next, { replace: true, preventScrollReset: true });
  }
  function openConnection(platform: IMPlatform, id: string) {
    const next = new URLSearchParams(params);
    next.set("tab", "im");
    next.set("platform", platform);
    next.set("connection", id);
    setParams(next);
  }
  const [platform, setPlatform] = useState<IMPlatform>();

  function addConnection(item: IMPlatform) {
    return (
      <Button
        type="button"
        variant="settings-outline"
        size="settings"
        aria-label={t("addPlatformBot", { platform: t(item) })}
        onClick={() => setPlatform(item)}
      >
        <Plus strokeWidth={1.5} aria-hidden="true" />
        {t("addConnection")}
      </Button>
    );
  }

  if (params.has("connection"))
    return (
      <IMConnectionDetailPage
        connectionId={params.get("connection") || ""}
        initialBindingId={
          params.get("binding") || params.get("chat") || undefined
        }
        onBack={(parent) => setParams(imOverviewParams(params, parent))}
      />
    );

  return (
    <SettingsContentShell showHeader={false}>
      {query.error ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="type-body text-destructive">
            {localApiErrorMessage(query.error, t("operationFailed"))}
          </p>
          <Button
            size="settings"
            variant="settings-outline"
            onClick={() => void query.refetch()}
          >
            {t("reload")}
          </Button>
        </div>
      ) : null}
      {query.isPending ? (
        <span
          className="sr-only"
          role="status"
          aria-busy="true"
          aria-label={t("loading")}
        />
      ) : null}
      <SettingsGroup title={t("platforms")}>
        {supportedIMPlatforms.map((item) => {
          const items =
            query.data?.resources?.filter(
              (connection) => connection.platform === item,
            ) ?? [];
          const name = t(item);
          const empty = query.isSuccess && !items.length;
          const title = t("connectPlatform", { platform: name });
          const description = t("platformDescription." + item);
          return (
            <SettingsDisclosure
              key={item}
              title={name}
              visual={<PlatformIcon platform={item} compact />}
              status={
                query.isPending ? (
                  <Skeleton className="h-4 w-16" />
                ) : query.isError ? (
                  <StatusPill tone="attention">{t("statusStale")}</StatusPill>
                ) : (
                  <StatusPill tone={items.length ? "connected" : "idle"}>
                    {items.length
                      ? t("connectionCount", { count: items.length })
                      : t("noConnections")}
                  </StatusPill>
                )
              }
              open={active === item}
              onOpenChange={(open) => togglePlatform(item, open)}
            >
              {items.map((connection) => (
                <ConnectionSettingsRow
                  key={connection.id}
                  connection={connection}
                  stale={query.isError}
                  pendingAuthorization={
                    active === item &&
                    pendingAuthorization.has(connection.id || "")
                  }
                  onView={() => openConnection(item, connection.id || "")}
                />
              ))}
              {/* 首次读取结束时保留同一添加按钮，避免丢失进行中的点击及键盘焦点。 */}
              <div
                className={
                  empty || query.isPending
                    ? "ui-sm-model flex min-w-0 items-center pe-3"
                    : "ui-sm-model ui-sg-row"
                }
              >
                <div
                  className={
                    empty || query.isPending ? "min-w-0 flex-1" : "ui-sg-label"
                  }
                >
                  {query.isPending ? (
                    <Skeleton className="m-3 h-24" />
                  ) : empty ? (
                    <SettingsEmptyState
                      kind="connection"
                      title={title}
                      description={description}
                    />
                  ) : (
                    <>
                      <b>{title}</b>
                      <small>{description}</small>
                    </>
                  )}
                </div>
                <div className="ui-sg-control">{addConnection(item)}</div>
              </div>
            </SettingsDisclosure>
          );
        })}
        <p className="ui-spf-note">
          <Info strokeWidth={1.5} aria-hidden="true" className="size-icon-sm" />
          {t("authorizationNote")}
        </p>
      </SettingsGroup>
      {needsBindings && bindings.error ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p role="alert" className="type-body text-destructive">
            {localApiErrorMessage(bindings.error, t("authorizationReadFailed"))}
          </p>
          <Button
            size="settings"
            variant="settings-outline"
            onClick={() => void bindings.refetch()}
          >
            {t("reload")}
          </Button>
        </div>
      ) : null}
      {platform ? (
        <ConnectionDialog
          platform={platform}
          onClose={() => setPlatform(undefined)}
          onSaved={() => {
            void query.refresh();
          }}
        />
      ) : null}
    </SettingsContentShell>
  );
}
