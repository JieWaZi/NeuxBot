import { createContext } from "react";
import type { ChatSceneOwner } from "./app-scene-model";

/** null 表示从未选中伙伴或团队的面板打开。 */
export type ChatPanelOwner = ChatSceneOwner | null;

export const ChatPanelContext = createContext<ChatPanelOwner | undefined>(
  undefined,
);

export function sameChatOwner(
  left: ChatPanelOwner | undefined,
  right: ChatPanelOwner | undefined,
) {
  return (
    left === right ||
    Boolean(left && right && left.kind === right.kind && left.id === right.id)
  );
}

export function chatPanelOwnerFromState(
  state: unknown,
): ChatPanelOwner | undefined {
  if (!state || typeof state !== "object" || !("chatPanelOwner" in state))
    return;
  const owner = state.chatPanelOwner;
  if (owner === null || isChatOwner(owner)) return owner;
}

function isChatOwner(owner: unknown): owner is ChatSceneOwner {
  return Boolean(
    owner &&
    typeof owner === "object" &&
    "kind" in owner &&
    (owner.kind === "waker" || owner.kind === "team") &&
    "id" in owner &&
    typeof owner.id === "string" &&
    owner.id,
  );
}

export function withChatPanelOwner(
  state: unknown,
  owner: ChatPanelOwner | undefined,
) {
  if (
    owner === undefined ||
    sameChatOwner(chatPanelOwnerFromState(state), owner)
  )
    return state;
  return {
    ...(state && typeof state === "object" ? state : {}),
    chatPanelOwner: owner,
  };
}
