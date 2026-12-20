import { useTranslation } from "react-i18next";
import { useLocation, useSearchParams } from "react-router-dom";
import { SceneBreadcrumbs } from "@/shared/ui/scene-breadcrumbs";
import { integrationTabOf, imOverviewParams } from "../settings-navigation";

/** 平台仅为总览中的展开状态；连接管理是唯一保留的子页面。 */
export function IntegrationBreadcrumbs({
  connection,
}: {
  connection?: { name?: string; platform?: string };
}) {
  const { t } = useTranslation(["appSettings", "im"]);
  const location = useLocation();
  const [params] = useSearchParams();
  const services =
    integrationTabOf(location.pathname, params) !== "im" ||
    location.pathname.endsWith("/services");
  const title = t(services ? "sections.services" : "sections.integrations");
  const parent = imOverviewParams(params, connection?.platform);
  return (
    <SceneBreadcrumbs
      ariaLabel={t("sceneLabel")}
      items={
        !services && params.has("connection")
          ? [
              {
                label: title,
                href: `/settings/integrations${parent.size ? `?${parent}` : ""}`,
              },
              { label: connection?.name || t("im:connectionDetail") },
            ]
          : [{ label: title }]
      }
    />
  );
}
