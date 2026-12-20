import { lazy, Suspense, useCallback, useRef, type ReactNode } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { Skeleton } from "@/shared/ui/skeleton";
import { integrationTabOf, type IntegrationTab } from "../settings-navigation";
import { useIntegrationCopy } from "../use-integration-copy";
import { useIntegrationService } from "../api/integration-queries";
import { SettingsContentShell } from "./settings-section-layout";

const APIIntegrationSection = lazy(() =>
  import("./api-integration-section").then((module) => ({
    default: module.APIIntegrationSection,
  })),
);
const MCPIntegrationSection = lazy(() =>
  import("./mcp-integration-section").then((module) => ({
    default: module.MCPIntegrationSection,
  })),
);

/** 两个配置区共享同一次读取。旧链接只定位分组，不再挂载单独的详情页。 */
function PublishedServices({ tab }: { tab: IntegrationTab }) {
  const service = useIntegrationService();
  const api = useRef<HTMLDivElement>(null);
  const mcp = useRef<HTMLDivElement>(null);
  const openEditor = useRef<(() => void) | null>(null);
  const positioned = useRef<IntegrationTab>("im");
  // 密钥列表可能把 MCP 区推到视口外。等首屏数据渲染后定位一次，分页不再跳转。
  const positionService = useCallback(() => {
    if (positioned.current === tab) return;
    positioned.current = tab;
    if (tab === "im") return;
    const target = tab === "mcp" ? mcp : api;
    target.current?.scrollIntoView?.({ block: "start" });
  }, [tab]);

  function focusAPI() {
    api.current?.scrollIntoView?.({ block: "start" });
    openEditor.current?.();
  }

  return (
    <SettingsContentShell showHeader={false}>
      <div ref={api} data-service="api">
        <APIIntegrationSection
          service={service}
          onReady={positionService}
          editorRef={openEditor}
        />
      </div>
      <div ref={mcp} data-service="mcp">
        <MCPIntegrationSection service={service} onOpenAPI={focusAPI} />
      </div>
    </SettingsContentShell>
  );
}

export function IntegrationsSection({
  imContent,
  services = false,
}: {
  imContent?: ReactNode;
  services?: boolean;
}) {
  const t = useIntegrationCopy();
  const location = useLocation();
  const [params] = useSearchParams();
  const tab = integrationTabOf(location.pathname, params);
  if (!services && tab === "im") return imContent;
  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-busy="true"
          aria-label={t(tab === "mcp" ? "mcp.loading" : "serviceStatus")}
        >
          <Skeleton className="h-40 w-full" />
        </div>
      }
    >
      <PublishedServices tab={tab} />
    </Suspense>
  );
}
