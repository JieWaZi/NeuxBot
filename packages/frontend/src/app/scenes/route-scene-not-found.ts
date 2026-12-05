import {
  matchQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import { useMemo } from "react";

import { mainConversationOptions } from "@/modules/chat/api/main-conversation";
import {
  conversationSubject,
  mainConversationAddress,
} from "@/shared/lib/main-conversation-navigation";
import { useMissingQueries } from "@/shared/api/use-missing-queries";
import {
  getChannelQueryKey,
  getChannelThreadQueryKey,
  getChatQueryKey,
  getGlobalAutomaticTaskQueryKey,
  getProjectQueryKey,
  getWakerConnectorQueryKey,
  getWakerQueryKey,
  getWakerSkillQueryKey,
  getWorkflowQueryKey,
  getWorkflowRunQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type { AppSceneTab } from "@/shared/workspace/app-scene-model";

/** 只匹配页面自身及所属身份，关联资源或弹窗查询失败不使整个页面失效。 */
function routeSceneQueryKeys(href: string): QueryKey[] {
  const [pathname = "", search] = href.split("?");
  const owner = mainConversationAddress(pathname);
  if (owner) {
    return [
      mainConversationOptions(conversationSubject(owner)).queryKey,
      owner.kind === "waker"
        ? getWakerQueryKey({ path: { wakerId: owner.id } })
        : getChannelQueryKey({ path: { channelId: owner.id } }),
    ];
  }
  const segments = pathname.split("/").slice(1);
  const [kind, id, section, resourceId] = segments;
  if (!id) return [];
  if (kind === "chats") return [getChatQueryKey({ path: { chatId: id } })];
  if (kind === "automatic-tasks")
    return [getGlobalAutomaticTaskQueryKey({ path: { taskId: id } })];
  if (kind === "workflows") {
    if (id === "new") return [];
    const keys: QueryKey[] = [
      getWorkflowQueryKey({
        path: { id },
        query: {
          revisionId: new URLSearchParams(search).get("revision") || undefined,
        },
      }),
    ];
    if (section === "runs" && resourceId)
      keys.push(getWorkflowRunQueryKey({ path: { id, runId: resourceId } }));
    return keys;
  }
  if (kind === "teams") {
    const keys: QueryKey[] = [getChannelQueryKey({ path: { channelId: id } })];
    if (section === "threads" && resourceId)
      keys.push(
        getChannelThreadQueryKey({
          path: { channelId: id, threadId: resourceId },
        }),
      );
    return keys;
  }
  if (kind !== "wakers") return [];
  const keys: QueryKey[] = [getWakerQueryKey({ path: { wakerId: id } })];
  if (resourceId) {
    if (section === "projects")
      keys.push(getProjectQueryKey({ path: { projectId: resourceId } }));
    if (section === "skills")
      keys.push(
        getWakerSkillQueryKey({ path: { wakerId: id, skillId: resourceId } }),
      );
    if (section === "connectors")
      keys.push(
        getWakerConnectorQueryKey({
          path: { wakerId: id, connectorId: resourceId },
        }),
      );
  }
  return keys;
}

/** 标签状态直接读取查询缓存，成功刷新或切换资源后自动恢复，不另存服务端事实。 */
export function useRouteSceneNotFound(tabs: readonly AppSceneTab[]) {
  const cache = useQueryClient().getQueryCache();
  const missingQueries = useMissingQueries();
  return useMemo(() => {
    if (!missingQueries.size) return "0".repeat(tabs.length);
    const missing = Array.from(missingQueries, (hash) => cache.get(hash));
    return tabs
      .map((tab) => {
        const notFound =
          tab.kind === "route" &&
          tab.href &&
          routeSceneQueryKeys(tab.href).some((queryKey) =>
            missing.some((query) => query && matchQuery({ queryKey }, query)),
          );
        return notFound ? "1" : "0";
      })
      .join("");
  }, [cache, missingQueries, tabs]);
}
