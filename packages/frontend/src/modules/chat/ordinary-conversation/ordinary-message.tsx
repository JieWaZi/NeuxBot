import { useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { AIAnswer } from "@/shared/ui/ai-answer";
import { ThinkingState } from "@/shared/ui/thinking-state-clean";
import { createToolSummary } from "./tool-summary";
import {
  isTerminalMessage,
  type ChatMessageSegment,
  type ChatPartNode,
} from "../components/chat-message-nodes";
import { ThinkingPreview } from "../components/thinking-preview";
import { MessageApproval } from "./controls/approval-history";
import { AssistantMarkdown } from "../components/chat-message-content";
import type { BotChatMessage } from "../runtime/chat-projection";
import { OrdinaryConversationContext } from "./context";
import { ExecutionTraceButton } from "./trace";

function summarize(
  nodes: readonly ChatPartNode[],
  t: TFunction<"chat">,
  terminal: boolean,
  liveKey?: string,
) {
  const summary = createToolSummary(t);
  for (const { part, key } of nodes) {
    if (part.type === "tool") {
      const status =
        part.toolStatus === "failed" || part.toolStatus === "completed"
          ? part.toolStatus
          : terminal
            ? "interrupted"
            : "running";
      summary.addTool({
        id: key,
        status,
        category: part.toolCategory,
        action: part.toolAction,
        summary: part.toolSafeSummary,
      });
    } else if (part.text?.trim()) {
      summary.addStep({
        id: key,
        label: part.text,
        content: (
          <ThinkingPreview
            key={key}
            text={part.text}
            streaming={key === liveKey}
          />
        ),
      });
    }
  }
  return summary.finish();
}

export function TraceAction({
  chatId,
  executionId,
}: {
  chatId?: string;
  executionId?: string;
}) {
  const scope = useContext(OrdinaryConversationContext);
  const source = chatId ?? scope?.chatId;
  if (!source || !executionId || !scope) return null;
  return (
    <ExecutionTraceButton
      chatId={source}
      executionId={executionId}
      conversationId={scope.conversationId}
      defaultSubject={scope.defaultSubject}
    />
  );
}

export function OrdinaryAnswer({
  text,
  streaming,
  leadingText,
}: {
  text: string;
  streaming: boolean;
  leadingText?: string;
}) {
  return (
    <AIAnswer
      streaming={streaming}
      answer={
        <AssistantMarkdown
          text={text}
          leadingText={leadingText}
          answerCitations
          isTerminal={!streaming}
        />
      }
    />
  );
}

/** 正文与过程共享节点标识。后台更新不能覆盖用户主动展开或折叠的选择。 */
export function OrdinaryMessage({
  message,
  segments,
  leadingText,
  interaction,
  expansion,
  headerAction,
  duration,
}: {
  message: BotChatMessage;
  segments: readonly ChatMessageSegment[];
  leadingText?: string;
  interaction?: "waiting" | "stopping";
  expansion?: Map<string, boolean>;
  headerAction?: ReactNode;
  duration?: string;
}) {
  const { t } = useTranslation("chat");
  const key = "ordinary:" + (message.id ?? message.executionId);
  const [preference, setPreference] = useState(() => expansion?.get(key));
  const terminal = isTerminalMessage(message);
  // 工具执行期间的文字先留在过程内，其余尾部文字直接流式渲染。
  // 后续事件仍可把它归入过程，因此尾段出现与否不能决定过程何时结束。
  const runningTool =
    !terminal &&
    message.displayParts?.some(
      (part) => part.type === "tool" && part.toolStatus === "running",
    );
  const start = runningTool
    ? segments.length
    : segments.findLastIndex(
        (segment) => "kind" in segment || segment.part.type !== "text",
      ) + 1;
  const process: ChatPartNode[] = [];
  const answer: ReactNode[] = [];
  for (const [index, segment] of segments.entries()) {
    if ("kind" in segment) {
      for (const node of segment.nodes) {
        if ("kind" in node) process.push(...node.nodes);
        else process.push(node);
      }
    } else if (index < start) process.push(segment);
    else
      answer.push(
        <div key={segment.key} data-chat-node-id={segment.key}>
          <AssistantMarkdown
            text={segment.part.text ?? ""}
            isTerminal={terminal}
            answerCitations
            leadingText={index === start ? leadingText : undefined}
          />
        </div>,
      );
  }
  const waiting = !terminal && !!interaction;
  const streamingAnswer = !terminal && !waiting && answer.length > 0;
  // 只有仍在追加的末段跟随尾部。工具或答案开始后，前一段立刻回到开头。
  const liveKey =
    !terminal && !waiting && !answer.length ? process.at(-1)?.key : undefined;
  const { steps, currentLabel } = summarize(process, t, terminal, liveKey);
  const phase =
    message.status === "completed"
      ? "done"
      : message.status === "failed"
        ? "failed"
        : message.status === "canceled"
          ? "stopped"
          : waiting
            ? "waiting"
            : "running";
  const open =
    preference ??
    ((phase === "running" && !streamingAnswer) ||
      phase === "waiting" ||
      (phase !== "done" &&
        !streamingAnswer &&
        process.some(
          ({ part }) => part.type === "reasoning" && part.text?.trim(),
        )));
  const label =
    phase === "done"
      ? t("ordinary.done")
      : phase === "failed"
        ? t("failed")
        : phase === "stopped"
          ? t("canceled")
          : phase === "waiting"
            ? interaction === "stopping"
              ? t("ordinary.stopping")
              : t("ordinary.waiting")
            : (!open && !streamingAnswer && currentLabel) || t("workProcess");
  return (
    <div className="min-w-0 space-y-2" data-ordinary-message="">
      {(steps.length > 0 || waiting || phase === "stopped") && (
        <ThinkingState
          steps={steps}
          phase={phase}
          streamingAnswer={streamingAnswer}
          label={label}
          headerAction={headerAction}
          open={open}
          onOpenChange={(next) => {
            expansion?.set(key, next);
            setPreference(next);
          }}
          startedAt={message.runMetrics?.startedAt}
          duration={terminal ? duration : undefined}
        />
      )}
      <MessageApproval id={message.id} nodes={process} />
      {answer.length > 0 && (
        <AIAnswer streaming={streamingAnswer} answer={answer} />
      )}
    </div>
  );
}
