import { settingsSectionOf, type SettingsSection } from "@/modules/settings";

/** 旧 IM 深链继续定位连接与聊天授权，统一交给唯一设置 Scene 展示。 */
export function legacyIMSettingsHref(pathname: string, search: string) {
  const match = /^\/im(?:\/([^/]+))?$/.exec(pathname);
  if (!match) return undefined;
  const params = new URLSearchParams(search);
  if (match[1]) {
    let connectionId = match[1];
    try {
      connectionId = decodeURIComponent(connectionId);
    } catch {
      // 保留旧链接中的原始标识，由详情请求按普通无效记录处理。
    }
    params.set("connection", connectionId);
  }
  if (params.has("chat")) {
    params.set("binding", params.get("chat") || "");
    params.delete("chat");
  }
  params.set("tab", "im");
  return `/settings/integrations?${params}`;
}

export function settingsSectionFromPath(
  pathname: string,
  search = "",
): SettingsSection | undefined {
  if (/^\/im(?:\/[^/]+)?$/.test(pathname)) return "integrations";
  const match = /^\/settings(?:\/([^/]+))?$/.exec(pathname);
  if (!match) return undefined;
  const params = new URLSearchParams(search);
  // 旧分享链接仍携带拆分前的父页面，先按详情参数定位新分区。
  if (
    match[1] === "agents" &&
    (params.get("detail") === "partner-review" ||
      (!params.has("agent") && params.has("wakerId")) ||
      params.get("semanticSearch") === "1")
  )
    return "memory";
  if (
    match[1] === "integrations" &&
    ["api", "mcp"].includes(params.get("tab") ?? "")
  )
    return "services";
  return settingsSectionOf(match[1]);
}

/** 重选当前分区保留原位编辑和查询条件，有独立详情时仍可回到列表。 */
export function isCurrentSettingsOverview(
  location: { pathname: string; search: string },
  section: SettingsSection,
) {
  if (location.pathname !== `/settings/${section}`) return false;
  const params = new URLSearchParams(location.search);
  if (section === "agents") return !params.get("agent");
  if (section === "integrations") return !params.get("connection");
  if (section === "storage")
    return params.get("files") !== "wakers" || !params.get("owner");
  return true;
}

/** 将旧发布集成路径归一到集成 Scene，保留原查询条件。 */
export function integrationSettingsHref(pathname: string, search: string) {
  const legacy = /^\/settings\/integration-(im|api|mcp)$/.exec(pathname);
  if (!legacy) return undefined;
  const params = new URLSearchParams(search);
  if (!params.has("tab")) params.set("tab", legacy[1] ?? "im");
  if (params.get("detail") === "service") params.delete("detail");
  const section = params.get("tab") === "im" ? "integrations" : "services";
  return `/settings/${section}?${params}`;
}

/** 旧详情直接定位列表，保留伙伴、平台、服务分组和分页等查询条件。 */
export function legacySettingsHref(pathname: string, search: string) {
  const legacy =
    legacyIMSettingsHref(pathname, search) ??
    integrationSettingsHref(pathname, search);
  if (legacy) return legacy;
  const section = settingsSectionFromPath(pathname, search);
  if (section !== "memory" && section !== "services") return undefined;
  const params = new URLSearchParams(search);
  const removedDetail = section === "memory" ? "partner-review" : "service";
  if (params.get("detail") === removedDetail) params.delete("detail");
  else if (pathname === `/settings/${section}`) return undefined;
  return `/settings/${section}${params.size ? `?${params}` : ""}`;
}
