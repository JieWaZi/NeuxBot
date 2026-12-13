import { createContext, useContext } from "react";

/** 只由普通会话入口提供。独立团队会话通过公开消息的来源定位实际执行。 */
export const OrdinaryConversationContext = createContext<{
  chatId?: string;
  conversationId?: string;
  teamId?: string;
  hasAcceptedMessages?: boolean;
  expansion?: Map<string, boolean>;
} | null>(null);

export function useOrdinaryConversation() {
  return useContext(OrdinaryConversationContext) !== null;
}
