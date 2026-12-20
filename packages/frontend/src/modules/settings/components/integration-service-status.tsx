import { StatusPill } from "@/shared/ui/status-pill";
import { useIntegrationCopy } from "../use-integration-copy";
import type { IntegrationServiceRead } from "../api/integration-queries";

type Service = "api" | "mcp";

export function ServiceStatus({
  tab,
  service,
}: {
  tab: Service;
  service: IntegrationServiceRead;
}) {
  const t = useIntegrationCopy();
  const enabled =
    tab === "api" ? service.data?.enabled : service.data?.mcpEnabled;
  const effective = enabled === true && service.data?.enabled === true;
  const available = service.data?.available;
  if (
    service.error ||
    typeof enabled !== "boolean" ||
    typeof service.data?.enabled !== "boolean" ||
    (effective && typeof available !== "boolean")
  )
    return <StatusPill tone="idle">{t("mcp.statusUnknown")}</StatusPill>;
  if (!effective)
    return <StatusPill tone="unavailable">{t("statusDisabled")}</StatusPill>;
  return (
    <StatusPill tone={available ? "connected" : "attention"}>
      {t(available ? "statusAvailable" : "statusUnavailable")}
    </StatusPill>
  );
}
