import { useTranslation } from "react-i18next";
import { SettingsRow } from "@/modules/settings";
import { Button } from "@/shared/ui/button";
import { StatusPill } from "@/shared/ui/status-pill";
import type { IMConnection } from "../types";
import { ConnectionStatus } from "./connection-status";

export function ConnectionSettingsRow({
  connection,
  pendingAuthorization,
  stale,
  onView,
}: {
  connection: IMConnection;
  pendingAuthorization: boolean;
  stale: boolean;
  onView: () => void;
}) {
  const { t } = useTranslation("im");
  const name = connection.name || connection.appId || t("connectionDetail");
  return (
    <SettingsRow
      grouped
      className="ui-sm-model"
      title={name}
      description={
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {connection.name ? (
            <span className="break-all select-text">
              {connection.appId || t("notConnected")}
            </span>
          ) : null}
          <ConnectionStatus
            connection={connection}
            stale={stale}
            appearance="inline"
          />
        </span>
      }
    >
      {pendingAuthorization ? (
        <StatusPill tone="attention">{t("pendingAuthorization")}</StatusPill>
      ) : null}
      <Button
        type="button"
        size="settings"
        variant="settings-outline"
        aria-label={t("manageNamedConnection", { name })}
        onClick={onView}
      >
        {t("manageConnection")}
      </Button>
    </SettingsRow>
  );
}
