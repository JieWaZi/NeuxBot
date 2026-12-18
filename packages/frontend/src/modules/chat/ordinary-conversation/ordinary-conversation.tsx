import { useMemo, type ReactNode } from "react";
import type { ConversationSubject } from "@/shared/lib/main-conversation-navigation";
import { OrdinaryConversationContext } from "./context";
import { ExecutionTraceProvider } from "./trace";
import "./ordinary-conversation.css";

/** 用同一套视图承接 Chat 与独立团队的公开消息，保留宿主的草稿和滚动容器。 */
export function OrdinaryConversation({
  enabled,
  defaultSubject,
  chatId,
  conversationId,
  teamId,
  children,
}: {
  enabled: boolean;
  defaultSubject?: ConversationSubject;
  chatId?: string;
  conversationId?: string;
  teamId?: string;
  children: ReactNode;
}) {
  const scope = useMemo(
    () => ({
      chatId,
      defaultSubject,
      conversationId,
      teamId,
      expansion: new Map<string, boolean>(),
    }),
    [chatId, conversationId, teamId, defaultSubject],
  );
  if (!enabled) return children;
  return (
    <OrdinaryConversationContext value={scope}>
      <ExecutionTraceProvider
        teamId={teamId}
        scopeId={
          defaultSubject
            ? JSON.stringify([
                defaultSubject.subjectType,
                defaultSubject.subjectId,
                defaultSubject.conversationId,
                chatId,
              ])
            : (conversationId ?? chatId)
        }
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
