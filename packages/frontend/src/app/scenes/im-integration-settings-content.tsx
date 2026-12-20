import { useSearchParams } from "react-router-dom";
import { IntegrationBreadcrumbs, imOverviewParams } from "@/modules/settings";
import { IMConnectionDetailPage, IMPage, useIMConnections } from "@/modules/im";

/** 连接深链在消息接入页直接打开连接详情，返回时展开所属平台。 */
export function IMIntegrationSettingsContent() {
  const [params, setParams] = useSearchParams();
  const connectionId = params.get("connection");
  return connectionId ? (
    <IMConnectionDetailPage
      connectionId={connectionId}
      initialBindingId={
        params.get("binding") || params.get("chat") || undefined
      }
      onBack={(platform) => setParams(imOverviewParams(params, platform))}
    />
  ) : (
    <IMPage />
  );
}

export function IMIntegrationBreadcrumbs() {
  const [params] = useSearchParams();
  return params.has("connection") ? (
    <ConnectionBreadcrumbs />
  ) : (
    <IntegrationBreadcrumbs />
  );
}

function ConnectionBreadcrumbs() {
  const [params] = useSearchParams();
  const connections = useIMConnections();
  return (
    <IntegrationBreadcrumbs
      connection={connections.data?.resources?.find(
        (item) => item.id === params.get("connection"),
      )}
    />
  );
}
