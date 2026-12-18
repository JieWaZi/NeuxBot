import { useLayoutEffect, useRef, type RefObject } from "react";
import type { NavigationType } from "react-router-dom";
import { usePageMotion } from "@/shared/hooks/use-page-motion";
import { pluginBrowseCategoryFromParam } from "@/modules/plugin";
import { integrationTabOf } from "@/modules/settings";
import { isPartnerReviewDetail } from "@/shared/lib/partner-review-settings";
import { resourceCategoryFromParams } from "../pages/resources-navigation";
import {
  resolveAppNavigation,
  type AppNavigationLocation,
} from "./app-navigation-model";

function settingsPage(group: string, params: URLSearchParams) {
  let page = "";
  if (group === "/settings/agents") {
    page = isPartnerReviewDetail(params)
      ? "partner-review"
      : params.get("agent") || "";
  } else if (group === "/settings/integrations") {
    const tab = integrationTabOf(group, params);
    const connection = params.get("connection");
    if (tab === "im" && connection)
      return { group, page: connection, depth: 2 };
    if (tab === "im") page = params.get("platform") || "";
    else if (params.get("detail") === "service") page = tab;
  } else if (
    group === "/settings/storage" &&
    params.get("files") === "wakers"
  ) {
    page = params.get("owner") || "";
  }
  return { group, page, depth: page ? 1 : 0 };
}

// 只识别会改变整页内容的地址。搜索、分页、锚点及会话内导航不参与转场。
function pageForLocation(location: AppNavigationLocation) {
  const { pathname, search } = location;
  const { moduleId, parentHref } = resolveAppNavigation(location);
  const params = new URLSearchParams(search);
  if (moduleId === "settings") return settingsPage(parentHref, params);
  if (moduleId === "partners" && !pathname.startsWith("/wakers/")) {
    return { group: moduleId, page: "chat", depth: 0 };
  }
  if (pathname === "/resources") {
    const category = resourceCategoryFromParams(params);
    const child =
      category === "skills"
        ? params.get("skillCategory")
        : category === "plugins"
          ? pluginBrowseCategoryFromParam(params.get("pluginCategory"))
          : null;
    return {
      group: moduleId,
      page: child == null ? category : `${category}/${child}`,
      depth: child == null ? 0 : 1,
    };
  }
  if (moduleId === "knowledge") {
    const library =
      pathname.split("/")[2] ||
      (params.get("view") !== "library" && params.get("library")) ||
      "";
    return { group: moduleId, page: library, depth: library ? 1 : 0 };
  }
  return {
    group: moduleId,
    page: pathname,
    depth: pathname.split("/").length - 2,
  };
}

/** 历史前进、后退按实际游标判断。面包屑和页内返回也可能使用 PUSH 或 REPLACE。 */
export function usePageTransition(
  contentRef: RefObject<HTMLElement | null> | undefined,
  { pathname, search }: AppNavigationLocation,
  action: NavigationType,
  index: number,
) {
  const previous = useRef<{
    page: ReturnType<typeof pageForLocation>;
    index: number;
  } | null>(null);
  const play = usePageMotion(contentRef);
  useLayoutEffect(() => {
    const last = previous.current;
    const to = pageForLocation({ pathname, search });
    previous.current = { page: to, index };
    if (!last) return;
    const from = last.page;
    const sameGroup = from.group === to.group;
    // 同页补齐 URL 时保留正在播放的入场，真正换页才打断它。
    if (sameGroup && from.depth === to.depth && from.page === to.page) return;
    if (action === "POP") {
      play(index - last.index);
      return;
    }
    // 跨模块和同级菜单按前进入场，只有回到同组上级页面时反向播放。
    play(sameGroup && to.depth < from.depth ? -1 : 1);
  }, [action, index, pathname, play, search]);
}
