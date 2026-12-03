import { mainConversationOwner } from "../scenes/main-conversation-route";
import type {
  AppSceneTab,
  ChatSceneOwner,
} from "@/shared/workspace/app-scene-model";
import {
  sameChatOwner,
  type ChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";

export { sameChatOwner };

/** Query 贡献优先于 URL 提示；尚未解析的裸 Chat 深链不猜测身份。 */
export function chatOwnerForScene(
  tab: AppSceneTab | undefined,
): ChatSceneOwner | undefined {
  if (tab?.kind !== "route" || !tab.href) return undefined;
  const [pathname = "", search = ""] = tab.href.split("?");
  const main = mainConversationOwner(pathname);
  if (main) return main;
  if (tab.id.startsWith("waker:") && tab.id.endsWith(":overview"))
    return tab.chatOwner;
  const team = /^\/teams\/([^/]+)(?:\/threads\/[^/]+)?$/.exec(pathname);
  if (team?.[1]) return { kind: "team", id: team[1] };
  if (
    pathname !== "/" &&
    pathname !== "/chat" &&
    !/^\/chats\/[^/]+$/.test(pathname)
  )
    return undefined;
  if (tab.chatOwner) return tab.chatOwner;
  const params = new URLSearchParams(search);
  const teamId = params.get("teamId")?.trim();
  if (teamId) return { kind: "team", id: teamId };
  const id = params.get("wakerId")?.trim();
  return id ? { kind: "waker", id } : undefined;
}

export function chatScenesForOwner(
  tabs: readonly AppSceneTab[],
  owner: ChatSceneOwner | undefined,
) {
  return owner
    ? tabs.filter(
        (tab) =>
          !tab.id.startsWith("chat-entry:") &&
          sameChatOwner(chatOwnerForScene(tab), owner),
      )
    : [];
}

export function chatScenesForPanel(
  tabs: readonly AppSceneTab[],
  panel: ChatPanelOwner,
) {
  return tabs.filter(
    (tab) =>
      tab.kind === "route" &&
      !tab.id.startsWith("chat-entry:") &&
      ((panel !== null && sameChatOwner(chatOwnerForScene(tab), panel)) ||
        tab.chatPanels?.some((entry) => sameChatOwner(entry, panel))),
  );
}

/** 未提交会话复用已有 Scene，保留输入与工作区；已落库会话不按标题判断。 */
export function unsentChatSceneForOwner(
  tabs: readonly AppSceneTab[],
  owner: ChatSceneOwner | undefined,
): AppSceneTab | undefined {
  return chatScenesForOwner(tabs, owner)
    .filter((tab) => !tab.notFound && tab.id.startsWith("chat-draft:"))
    .sort((left, right) => right.lastUsed - left.lastUsed)[0];
}
