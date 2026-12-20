import { Pencil, Plus } from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import { SettingsContentShell } from "@/modules/settings";
import { PageHeader } from "@/shared/ui/page-header";
import { Button } from "@/shared/ui/button";
import { SettingsDangerButton } from "@/shared/ui/settings-danger-button";
import { ConnectionConfigurationForm } from "./components/connection-dialog";
import { ConnectionNewConversationDialogContent } from "./components/connection-new-conversation-dialog";
import { ConnectionDeleteDialog } from "./components/connection-delete-dialog";
import { IMConnectionDetailsContent } from "./im-connection-details";
import { useIMBindings, useIMConnections } from "./queries";
import type { IMPlatform } from "./types";

export function IMConnectionDetailPage({
  connectionId: suppliedId,
  initialBindingId: suppliedBinding,
  onBack,
}: {
  connectionId?: string;
  initialBindingId?: string;
  onBack?: (platform?: IMPlatform) => void;
}) {
  const route = useParams();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const connectionId = suppliedId || route.connectionId || "";
  return (
    <ConnectionPage
      key={connectionId}
      connectionId={connectionId}
      initialBindingId={
        suppliedBinding ||
        params.get("binding") ||
        params.get("chat") ||
        undefined
      }
      onBack={
        onBack ||
        ((platform) => navigate(platform ? `/im?platform=${platform}` : "/im"))
      }
    />
  );
}

function ConnectionPage({
  connectionId,
  initialBindingId,
  onBack,
}: {
  connectionId: string;
  initialBindingId?: string;
  onBack: (platform?: IMPlatform) => void;
}) {
  const { t } = useTranslation("im");
  const query = useIMConnections();
  const bindingQuery = useIMBindings(connectionId);
  const newConversationHintId = useId();
  const hasAuthorizedChat =
    bindingQuery.data?.some((item) => item.id && item.state === "approved") &&
    !bindingQuery.isError;
  const editTriggerId = useId();
  const connection = query.data?.resources?.find(
    (item) => item.id === connectionId,
  );
  const [action, setAction] = useState<"edit" | "new" | "delete">();
  const [editingBindingId, setEditingBindingId] = useState<string>();
  const editing = action === "edit" || Boolean(editingBindingId);
  const refresh = () => {
    void query.refresh();
  };
  const back = () => onBack(connection?.platform || undefined);
  return (
    <SettingsContentShell showHeader={false}>
      {connection ? (
        <PageHeader
          appearance="compact"
          layout="detail"
          title={connection.name || t("connectionDetail")}
          description={t("connectionDetailDescription")}
          backAction={{
            label: t("backToIntegrations"),
            onClick: back,
          }}
        />
      ) : null}
      <IMConnectionDetailsContent
        connectionId={connectionId}
        connectionsQuery={query}
        bindingsQuery={bindingQuery}
        initialBindingId={initialBindingId}
        editingBindingId={editingBindingId}
        onEditBinding={setEditingBindingId}
        editDisabled={editing}
        configurationContent={
          connection && action === "edit" ? (
            <ConnectionConfigurationForm
              connection={connection}
              statusStale={query.isError}
              onSaved={refresh}
              onClose={() => {
                setAction(undefined);
                requestAnimationFrame(() =>
                  document.getElementById(editTriggerId)?.focus(),
                );
              }}
            />
          ) : undefined
        }
        configurationAction={
          connection && !editing ? (
            <Button
              id={editTriggerId}
              variant="settings-outline"
              size="settings"
              onClick={() => setAction("edit")}
            >
              <Pencil strokeWidth={1.5} aria-hidden="true" />
              {t("editConnection")}
            </Button>
          ) : undefined
        }
        conversationAction={
          <Button
            variant="settings-outline"
            size="settings"
            disabled={editing || !hasAuthorizedChat}
            aria-describedby={
              !hasAuthorizedChat ? newConversationHintId : undefined
            }
            onClick={() => setAction("new")}
          >
            <Plus strokeWidth={1.5} aria-hidden="true" />
            {t("newConversation")}
          </Button>
        }
        deleteAction={
          <SettingsDangerButton
            disabled={editing}
            onClick={() => setAction("delete")}
          >
            {t("delete")}
          </SettingsDangerButton>
        }
      />
      {!hasAuthorizedChat ? (
        <span id={newConversationHintId} className="sr-only">
          {t("noAuthorizedChats")}
        </span>
      ) : null}
      {action === "new" ? (
        <ConnectionNewConversationDialogContent
          bindingsQuery={bindingQuery}
          onSaved={refresh}
          onClose={() => setAction(undefined)}
        />
      ) : null}
      {action === "delete" && connection ? (
        <ConnectionDeleteDialog
          connection={connection}
          onClose={() => setAction(undefined)}
          onDeleted={() => {
            refresh();
            back();
          }}
        />
      ) : null}
    </SettingsContentShell>
  );
}
