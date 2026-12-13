import { Check, Minus, X } from "lucide-react";
import { createContext, useContext, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { approvalResultLabel } from "../../components/chat-approval-card";
import type { ChatPartNode } from "../../components/chat-message-nodes";

export const InlineApproval = createContext<{
  messageId: string;
  foldingToolId?: string;
  card: ReactNode;
} | null>(null);

/** 同一工具的收起动画和历史记录共用一个位置。历史只读取消息里的安全摘要。 */
export function MessageApproval({
  id,
  nodes = [],
}: {
  id?: string;
  nodes?: readonly ChatPartNode[];
}) {
  const { t } = useTranslation("chat");
  const current = useContext(InlineApproval);
  const live = current?.messageId === id ? current : null;
  const folding = live?.foldingToolId
    ? nodes.findLast(({ part }) => part.toolCallId === live.foldingToolId)
    : undefined;
  return (
    <>
      {nodes.map((node) => {
        const { part, key } = node;
        const decision = part.toolApprovalResult;
        if (!decision || node === folding) return null;
        const {
          result,
          optionKind: kind,
          optionName: name,
          command,
        } = decision;
        const approved = result === "selected" && kind?.startsWith("allow");
        const denied = result === "selected" && kind?.startsWith("reject");
        const Icon = approved ? Check : denied ? X : Minus;
        const summary = part.toolSafeSummary;
        const target =
          command ||
          summary?.path ||
          summary?.domain ||
          summary?.files
            ?.map((file) => file.path)
            .filter(Boolean)
            .join(", ");
        const action = t(`toolCategory.${part.toolCategory ?? "other"}`);
        return (
          <div
            key={key}
            data-approval-receipt=""
            className="bg-message-card-background type-body flex max-w-xl min-w-0 items-start gap-2 rounded-xl px-4 py-3"
          >
            <span
              aria-hidden
              className={
                approved
                  ? "bg-success/12 text-success grid size-5 shrink-0 place-items-center rounded-full"
                  : "bg-muted text-muted-foreground grid size-5 shrink-0 place-items-center rounded-full"
              }
            >
              <Icon className="size-icon-sm" strokeWidth={1.5} />
            </span>
            <div className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              {target ? (
                <code
                  aria-label={action}
                  className="min-w-0 font-mono wrap-anywhere whitespace-pre-wrap"
                >
                  {target}
                </code>
              ) : (
                <span className="text-muted-foreground">{action}</span>
              )}
              <span className="text-muted-foreground wrap-anywhere whitespace-pre-wrap">
                {approvalResultLabel({ result, kind, name }, t)}
              </span>
            </div>
          </div>
        );
      })}
      {live?.card}
    </>
  );
}
