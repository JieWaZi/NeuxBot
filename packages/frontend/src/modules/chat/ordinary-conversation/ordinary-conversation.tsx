import { useMemo, type ReactNode } from "react";
import { OrdinaryConversationContext } from "./context";
import { ExecutionTraceProvider } from "./trace";
import "./ordinary-conversation.css";

/** 用同一套视图承接 Chat 与独立团队的公开消息，保留宿主的草稿和滚动容器。 */
export function OrdinaryConversation({
  enabled,
  chatId,
  conversationId,
  teamId,
  children,
}: {
  enabled: boolean;
  chatId?: string;
  conversationId?: string;
  teamId?: string;
  children: ReactNode;
}) {
  const scope = useMemo(
    () => ({
      chatId,
      conversationId,
      teamId,
      expansion: new Map<string, boolean>(),
    }),
    [chatId, conversationId, teamId],
  );
  if (!enabled) return children;
  return (
    <OrdinaryConversationContext value={scope}>
      <ExecutionTraceProvider
        teamId={teamId}
        scopeId={conversationId ?? chatId}
      >
        <div
          data-ordinary-conversation=""
          className="ui-th relative flex min-h-0 min-w-0 flex-1 flex-col"
        >
          {children}
        </div>
      </ExecutionTraceProvider>
    </OrdinaryConversationContext>
  );
}
