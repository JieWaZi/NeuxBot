import type { ConversationSubject } from "@/shared/lib/main-conversation-navigation";
import { createContext, useContext } from "react";

/** 默认会话复用普通聊天的展示，读取执行详情时仍须带上主会话主体。 */
export const OrdinaryConversationContext = createContext<{
  chatId?: string;
  defaultSubject?: ConversationSubject;
  conversationId?: string;
  teamId?: string;
  expansion?: Map<string, boolean>;
} | null>(null);

export function useOrdinaryConversation() {
  return useContext(OrdinaryConversationContext) !== null;
}
