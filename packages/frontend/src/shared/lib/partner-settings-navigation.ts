import type { ComponentType } from "react";

import { mainConversationHref } from "./main-conversation-navigation";

const partnerSettingsSections = [
  "profile",
  "memory",
  "projects",
  "resources",
  "automaticTasks",
  "models",
  "permissions",
  "advanced",
] as const;

export type PartnerSettingsSection = (typeof partnerSettingsSections)[number];

export type EmbeddedPartnerSettingsSection = Extract<
  PartnerSettingsSection,
  "memory" | "projects" | "resources" | "automaticTasks"
>;

export type PartnerSettingsPaneComponent = ComponentType<{
  section: EmbeddedPartnerSettingsSection;
  wakerId: string;
  title: string;
  onBack: () => void;
}>;

export function partnerSettingsSection(search: URLSearchParams) {
  return partnerSettingsSections.find(
    (section) => section === search.get("partnerSettings"),
  );
}

export function withPartnerSettingsSection(
  search: URLSearchParams,
  section?: PartnerSettingsSection,
) {
  const next = new URLSearchParams(search);
  if (section) next.set("partnerSettings", section);
  else next.delete("partnerSettings");
  for (const key of [
    "projectId",
    "search",
    "from",
    "to",
    "corePage",
    "regularPage",
    "category",
    "skillCategory",
  ])
    next.delete(key);
  return next;
}

/** 伙伴管理旧地址保留原对象和列表筛选，打开对应右栏内容。 */
export function legacyPartnerSettingsHref(pathname: string, search: string) {
  const match =
    /^\/wakers\/([^/]+)\/(memory|projects|resources|plugins|skills|automatic-tasks)(?:\/([^/]+))?$/.exec(
      pathname,
    );
  const [, id, page, item] = match ?? [];
  if (!id || !page || (item && page !== "projects")) return undefined;
  const params = new URLSearchParams(search);
  params.delete("source");
  if (page === "projects" && item) params.set("projectId", item);
  const section =
    page === "automatic-tasks"
      ? "automaticTasks"
      : page === "memory" || page === "projects"
        ? page
        : "resources";
  if (section === "resources") {
    params.delete("category");
    params.delete("skillCategory");
    params.delete("search");
  }
  params.set("partnerSettings", section);
  return `${mainConversationHref({ kind: "waker", id })}?${params}`;
}
