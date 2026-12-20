import { useTranslation } from "react-i18next";

import { EmptyState } from "./empty-state";

/** 目录工具栏已有搜索、清除与创建入口。插画只说明当前列表为何为空。 */
export function ResourceCatalogEmpty({
  kind,
  search,
  category,
  installed,
}: {
  kind: "skills" | "plugins" | "connectors" | "workflow";
  search?: boolean;
  category?: boolean;
  installed?: boolean;
}) {
  const { t } = useTranslation("plugin");
  const filtered = search || category;
  const title = filtered
    ? t("noResults")
    : kind === "workflow"
      ? t("workflow:empty")
      : installed
        ? t(`${kind}InstalledEmpty`)
        : t(`${kind}Empty`);
  const description = search
    ? t("searchEmpty")
    : category
      ? t("categoryEmpty")
      : kind === "workflow"
        ? t("workflow:emptyHelp")
        : installed
          ? t("installedEmpty")
          : t(`${kind}EmptyHelp`);
  return (
    <EmptyState
      role="status"
      density={installed ? "compact" : "default"}
      scene={filtered ? "search" : kind}
      previewOnly={!installed && !filtered}
      title={title}
      description={description}
    />
  );
}
