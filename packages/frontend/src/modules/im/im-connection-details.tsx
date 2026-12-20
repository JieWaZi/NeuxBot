import { Pencil } from "lucide-react";
import { useId, useMemo, type ReactNode } from "react";
import { useWorkExecutors } from "@/shared/hooks/use-work-executors";
import { QueryState } from "@/shared/ui/query-state";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsEmptyState,
  SettingsDangerZone,
  SettingsRow,
  SettingsContentShell,
  SettingsFieldGroup,
  SettingsFieldRow,
  SettingsGroup,
} from "@/modules/settings";
import { BindingForm } from "./components/binding-form";
import { Button } from "@/shared/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";
import { Skeleton } from "@/shared/ui/skeleton";
import { ConnectionConversationsTable } from "./components/connection-conversations-table";
import { ConnectionStatus } from "./components/connection-status";
import { useIMBindings, useIMConnections } from "./queries";
import type { IMBinding, IMConnection } from "./types";

function emptyChatHint(connection: IMConnection) {
  if (!connection.enabled) return "empty.disabled";
  if (connection.state === "login_required") return "empty.loginRequired";
  if (connection.state !== "connected") return "empty.offline";
  if (connection.platform === "feishu") return "empty.feishuFirstMessage";
  if (connection.platform === "wecom") return "wecomFirstMessage";
  return "waitingForChat";
}

function BindingRows({
  bindings,
  actionId,
  title,
  editAction,
  editingBindingId,
  authorizationDisabled,
  manageAuthorization,
  closeEditor,
  refresh,
}: {
  bindings: IMBinding[];
  actionId: string;
  title: (binding: IMBinding) => string;
  editAction: (binding: IMBinding) => ReactNode;
  editingBindingId?: string;
  authorizationDisabled: boolean;
  manageAuthorization: boolean;
  closeEditor: (id?: string) => void;
  refresh: () => Promise<unknown>;
}) {
  const executors = useWorkExecutors();
  return bindings.map((binding) => (
    <article
      key={binding.id}
      aria-labelledby={`${actionId}-title-${binding.id}`}
      className="min-w-0"
    >
      <BindingForm
        title={title(binding)}
        titleId={`${actionId}-title-${binding.id}`}
        editAction={editAction(binding)}
        binding={binding}
        executors={executors}
        readOnly={!binding.id || editingBindingId !== binding.id}
        manageAuthorization={Boolean(binding.id && manageAuthorization)}
        authorizationDisabled={authorizationDisabled}
        onClose={() => closeEditor(binding.id)}
        refreshBindings={refresh}
      />
    </article>
  ));
}

type IMConnectionDetailsProps = {
  connectionId: string;
  initialBindingId?: string;
  conversationAction?: ReactNode;
  deleteAction?: ReactNode;
  configurationAction?: ReactNode;
  configurationContent?: ReactNode;
  editingBindingId?: string;
  onEditBinding?: (id: string | undefined) => void;
  editDisabled?: boolean;
};

export function IMConnectionDetails(props: IMConnectionDetailsProps) {
  const connections = useIMConnections();
  const bindings = useIMBindings(props.connectionId);
  return (
    <IMConnectionDetailsContent
      {...props}
      connectionsQuery={connections}
      bindingsQuery={bindings}
    />
  );
}

export function IMConnectionDetailsContent({
  connectionId,
  initialBindingId,
  conversationAction,
  deleteAction,
  configurationAction,
  configurationContent,
  editingBindingId,
  onEditBinding,
  editDisabled,
  connectionsQuery: query,
  bindingsQuery,
}: IMConnectionDetailsProps & {
  connectionsQuery: ReturnType<typeof useIMConnections>;
  bindingsQuery: ReturnType<typeof useIMBindings>;
}) {
  const bindingActionId = useId();
  const closeBindingEditor = (id?: string) => {
    onEditBinding?.(undefined);
    requestAnimationFrame(() =>
      document.getElementById(`${bindingActionId}-${id}`)?.focus(),
    );
  };
  const { t, i18n } = useTranslation("im");
  const bindings = useMemo(
    () =>
      initialBindingId
        ? [...(bindingsQuery.data ?? [])].sort(
            (left, right) =>
              Number(right.id === initialBindingId) -
              Number(left.id === initialBindingId),
          )
        : (bindingsQuery.data ?? []),
    [bindingsQuery.data, initialBindingId],
  );
  const connection = query.data?.resources?.find(
    (item) => item.id === connectionId,
  );
  const chatTitle = (binding: IMBinding) =>
    binding.name?.replace(/\s+/g, " ").trim() ||
    binding.externalChatId ||
    t("chatAccess");
  const chatTitleCounts = new Map<string, number>();
  for (const binding of bindings) {
    const title = chatTitle(binding);
    chatTitleCounts.set(title, (chatTitleCounts.get(title) ?? 0) + 1);
  }
  const chatLabel = (binding: IMBinding) => {
    const title = chatTitle(binding);
    const externalId = binding.externalChatId;
    return (chatTitleCounts.get(title) ?? 0) > 1 &&
      externalId &&
      externalId !== title
      ? `${title} · ${externalId}`
      : title;
  };
  const bindingEditAction = (binding: IMBinding) => {
    const id = binding.id;
    if (!id || !onEditBinding) return null;
    const label = t("editNamedChat", {
      name: chatLabel(binding),
    });
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              id={`${bindingActionId}-${id}`}
              size="icon"
              variant="plain"
              aria-label={label}
              disabled={editDisabled || bindingsQuery.isError}
              onClick={() => onEditBinding(id)}
            >
              <Pencil strokeWidth={1.5} aria-hidden="true" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>{t("editConnection")}</TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  };
  return (
    <SettingsContentShell showHeader={false}>
      {!connection && query.isPending ? (
        <ConnectionDetailSkeleton label={t("loading")} />
      ) : !connection && query.isError ? (
        <QueryState error={query.error} onRetry={() => void query.refetch()} />
      ) : !connection ? (
        <SettingsCard>
          <SettingsEmptyState
            kind="connection"
            title={t("connectionNotFound")}
          />
        </SettingsCard>
      ) : (
        <>
          <SettingsGroup
            title={t("connectionInformation")}
            trailing={configurationAction}
          >
            <SettingsCard>
              {query.isError ? (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <p role="alert" className="type-body text-destructive">
                    {localApiErrorMessage(query.error, t("operationFailed"))}
                  </p>
                  <Button
                    variant="settings-outline"
                    size="settings"
                    disabled={query.isFetching}
                    onClick={() => void query.refetch()}
                  >
                    {t("reload")}
                  </Button>
                </div>
              ) : null}
              {configurationContent || (
                <SettingsRow
                  grouped
                  title={
                    connection.platform
                      ? t(connection.platform)
                      : t("connectionDetail")
                  }
                  description={
                    <>
                      <span>
                        {t(
                          connection.platform === "wecom"
                            ? "wecomBotId"
                            : connection.platform === "feishu"
                              ? "appId"
                              : "botAccount",
                        )}
                      </span>{" "}
                      <span className="break-all select-text">
                        {connection.appId || t("notConnected")}
                      </span>
                      {connection.createdAt ? (
                        <>
                          {" · "}
                          {t("createdAt")}{" "}
                          <time
                            dateTime={new Date(
                              connection.createdAt,
                            ).toISOString()}
                          >
                            {new Intl.DateTimeFormat(i18n.resolvedLanguage, {
                              dateStyle: "medium",
                              timeStyle: "short",
                            }).format(new Date(connection.createdAt))}
                          </time>
                        </>
                      ) : null}
                    </>
                  }
                >
                  <ConnectionStatus
                    connection={connection}
                    stale={query.isError}
                    appearance="pill"
                  />
                </SettingsRow>
              )}
              {connection.errorCode ? (
                <p
                  role="alert"
                  className="text-destructive type-body px-4 py-3"
                >
                  {t("errors." + connection.errorCode, {
                    defaultValue: t("needsAttention"),
                  })}
                </p>
              ) : null}
            </SettingsCard>
          </SettingsGroup>
          <SettingsGroup title={t("chatAccess")}>
            <SettingsCard className="divide-border-subtle divide-y">
              {bindingsQuery.isError ? (
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <p role="alert" className="type-body text-destructive">
                    {localApiErrorMessage(
                      bindingsQuery.error,
                      t("authorizationReadFailed"),
                    )}
                  </p>
                  <Button
                    variant="settings-outline"
                    size="settings"
                    disabled={bindingsQuery.isFetching}
                    onClick={() => void bindingsQuery.refetch()}
                  >
                    {t("reload")}
                  </Button>
                </div>
              ) : null}
              {bindingsQuery.isPending ? (
                <ConnectionDetailSkeleton label={t("loading")} />
              ) : bindings.length ? (
                <BindingRows
                  bindings={bindings}
                  actionId={bindingActionId}
                  title={chatLabel}
                  editAction={bindingEditAction}
                  editingBindingId={editingBindingId}
                  authorizationDisabled={bindingsQuery.isError}
                  manageAuthorization={Boolean(onEditBinding)}
                  closeEditor={closeBindingEditor}
                  refresh={bindingsQuery.refresh}
                />
              ) : !bindingsQuery.isError ? (
                <SettingsEmptyState
                  kind="inbox"
                  title={t("empty.bindings")}
                  description={
                    query.isError ? undefined : t(emptyChatHint(connection))
                  }
                />
              ) : null}
            </SettingsCard>
          </SettingsGroup>
          <ConnectionConversationsTable
            trailing={conversationAction}
            connectionId={connectionId}
            bindings={bindings}
            chatLabel={chatLabel}
            ready={!bindingsQuery.isPending && !bindingsQuery.isError}
            sourceError={bindingsQuery.error}
            onRetrySource={() => void bindingsQuery.refetch()}
          />
          {deleteAction ? (
            <SettingsDangerZone
              title={t("dangerZone")}
              actionTitle={t("deleteConnection")}
              description={t("deleteConnectionHint", { name: connection.name })}
              action={deleteAction}
            />
          ) : null}
        </>
      )}
    </SettingsContentShell>
  );
}

function ConnectionDetailSkeleton({ label }: { label: string }) {
  return (
    <div
      role="status"
      aria-busy="true"
      aria-label={label}
      className="grid gap-3"
    >
      <Skeleton className="h-4 w-24" />
      <SettingsFieldGroup>
        {["account", "status", "created"].map((field) => (
          <SettingsFieldRow
            key={field}
            label={<Skeleton className="h-4 w-20" />}
          >
            <Skeleton className="h-4 w-2/3" />
          </SettingsFieldRow>
        ))}
      </SettingsFieldGroup>
    </div>
  );
}
