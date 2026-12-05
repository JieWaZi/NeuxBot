import {
  mainConversationAddress,
  mainConversationDefaultView,
  mainConversationHref,
  teamConversationTabId,
} from "@/shared/lib/main-conversation-navigation";
import type {
  AppSceneTab,
  ChatSceneOwner,
} from "@/shared/workspace/app-scene-model";
import type { RouteSceneLocation } from "./app-route-scene-model";

export const mainConversationPath =
  "chat/main/:subjectType/:subjectId/:conversationId?";

export { mainConversationHref };

export function mainConversationOwner(
  pathname: string,
): ChatSceneOwner | undefined {
  const address = mainConversationAddress(pathname);
  return address && { kind: address.kind, id: address.id };
}

/** 默认会话按所属公开会话复用独立页签与挂载身份。 */
export function mainConversationScene(
  location: RouteSceneLocation,
  label: string,
  independentLabel = label,
  defaultLabel = label,
): Omit<AppSceneTab, "lastUsed"> | undefined {
  const address = mainConversationAddress(location.pathname);
  if (!address) return;
  const { conversationId, ...owner } = address;
  const tab = mainConversationTab(owner, label, location);
  if (
    mainConversationDefaultView(
      owner.kind,
      new URLSearchParams(location.search),
    )
  ) {
    const id = `default:${conversationId ? teamConversationTabId(conversationId) : tab.id}`;
    return { ...tab, id, mountKey: id, label: defaultLabel };
  }
  if (!conversationId) return tab;
  const id = teamConversationTabId(conversationId);
  return { ...tab, id, mountKey: id, label: independentLabel };
}

export function mainConversationTab(
  owner: ChatSceneOwner,
  label: string,
  location: RouteSceneLocation = {
    pathname: mainConversationHref(owner),
    search: "",
  },
): Omit<AppSceneTab, "lastUsed"> {
  const id = `main:${owner.kind}:${owner.id}`;
  return {
    id,
    kind: "route",
    mountKey: id,
    href: location.pathname + location.search,
    navigationState: location.state,
    chatOwner: owner,
    label,
    closeable: true,
    background: "preserve",
  };
}
