import { useContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { AIAnswer } from "@/shared/ui/ai-answer";
import {
  ThinkingState,
  type ThinkingStep,
} from "@/shared/ui/thinking-state-clean";
import {
  isTerminalMessage,
  type ChatMessageSegment,
  type ChatPartNode,
} from "../components/chat-message-nodes";
import { MessageApproval } from "./controls/approval-history";
import { AssistantMarkdown } from "../components/chat-message-content";
import type { BotChatMessage } from "../runtime/chat-projection";
import { OrdinaryConversationContext } from "./context";
import { ExecutionTraceButton } from "./trace";

function summarize(
  nodes: readonly ChatPartNode[],
  t: TFunction<"chat">,
  terminal: boolean,
) {
  const steps: ThinkingStep[] = [];
  for (const { part, key } of nodes) {
    if (part.type === "tool") {
      const category = part.toolCategory ?? "other";
      const failed = part.toolStatus === "failed";
      const active = !terminal && part.toolStatus !== "completed" && !failed;
      const interrupted =
        terminal && !failed && part.toolStatus !== "completed";
      const label = interrupted
        ? t("ordinary.interrupted", { action: t(`toolCategory.${category}`) })
        : t(
            `toolPhrase.${failed ? "failed" : active ? "running" : "completed"}.${category}`,
          );
      const previous = steps.at(-1);
      const summary = part.toolSafeSummary;
      const network =
        category === "network" ||
        part.toolAction === "search_web" ||
        part.toolAction === "fetch_web" ||
        Boolean(summary?.sources?.length);
      const step: ThinkingStep =
        previous?.label === label && previous.network === network
          ? previous
          : { id: key, label, failed, network };
      if (step === previous) step.count = (step.count ?? 1) + 1;
      else steps.push(step);
      if (network) {
        if (summary?.domain) (step.domains ??= []).push(summary.domain);
        if (summary?.sources?.length)
          (step.sources ??= []).push(...summary.sources);
      }
    } else if (part.text?.trim()) {
      steps.push({ id: key, label: part.text });
    }
  }
  return steps;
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
  duration,
}: {
  message: BotChatMessage;
  segments: readonly ChatMessageSegment[];
  leadingText?: string;
  interaction?: "waiting" | "stopping";
  expansion?: Map<string, boolean>;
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
  const steps = summarize(process, t, terminal);
  const waiting = !terminal && !!interaction;
  const streamingAnswer = !terminal && !waiting && answer.length > 0;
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
  const open = preference ?? (phase === "running" || phase === "waiting");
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
            : (!open &&
                !streamingAnswer &&
                process.at(-1)?.part.type === "tool" &&
                steps.at(-1)?.label) ||
              t("workProcess");
  return (
    <div className="min-w-0 space-y-2" data-ordinary-message="">
      {(steps.length > 0 || waiting || phase === "stopped") && (
        <ThinkingState
          steps={steps}
          phase={phase}
          streamingAnswer={streamingAnswer}
          label={label}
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
