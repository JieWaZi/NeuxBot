import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import { ThinkingState, ThinkingSteps } from "@/shared/ui/thinking-state-clean";
import { Skeleton } from "@/shared/ui/skeleton";
import { OrdinaryConversationContext } from "./context";
import type { ToolAction } from "../runtime/chat-projection";
import { createToolSummary } from "./tool-summary";
import {
  stepName,
  useExecutionTrace,
  type TraceSource,
} from "./trace/execution-trace";
import { useExecutionTraceLabels } from "./trace/labels";

// 团队轨迹只提供规范化的工具标题，不从参数或返回内容猜测动作。
const traceActions = new Map<string, ToolAction>([
  ["Read file", "read_file"],
  ["Edit file", "modify_file"],
  ["Search", "search_files"],
  ["Run command", "execute_command"],
  ["Fetch web page", "fetch_web"],
  ["Use tool", "other"],
]);

// 公开消息只含来源标识。仅在展开期间订阅同一份轨迹，消息内不回显工具参数和结果。
function TeamSteps({
  source,
  teamId,
}: {
  source: TraceSource;
  teamId?: string;
}) {
  const { query } = useExecutionTrace(source, teamId);
  const labels = useExecutionTraceLabels();
  const { t } = useTranslation("chat");
  if (query.isPending) return <Skeleton className="my-2 h-4 w-1/3" />;
  if (query.isError)
    return (
      <button
        type="button"
        className="focus-visible:ring-ring rounded-sm outline-none focus-visible:ring-2"
        onClick={() => void query.refetch()}
      >
        {labels.retry}
      </button>
    );
  if (!query.data) return <span>{labels.unavailable}</span>;
  const summary = createToolSummary(t);
  let lastStage: string | undefined;
  for (const span of query.data.spans ?? []) {
    if (
      !span.id ||
      span.kind === "runtime" ||
      span.parentId?.startsWith("member:")
    )
      continue;
    const action = span.kind === "tool" && traceActions.get(span.title ?? "");
    if (action) {
      const status = span.status;
      if (
        status === "completed" ||
        status === "failed" ||
        status === "running" ||
        status === "interrupted" ||
        status === "canceled"
      ) {
        summary.addTool({
          id: span.id,
          action,
          status:
            status === "canceled" ||
            (status === "running" && query.data.endedAt)
              ? "interrupted"
              : status,
        });
        lastStage = undefined;
        continue;
      }
    }
    const label = stepName(span, labels);
    if (label !== lastStage) summary.addStep({ id: span.id, label });
    lastStage = label;
  }
  const { steps } = summary.finish();
  return steps.length ? (
    <ThinkingSteps steps={steps} running={query.data.status === "running"} />
  ) : (
    <span>{labels.empty}</span>
  );
}

export function TeamProcess({
  chatId,
  executionId,
  activeLabel,
  paused,
  failed,
}: {
  chatId: string;
  executionId: string;
  activeLabel?: string;
  paused?: boolean;
  failed?: boolean;
}) {
  const { t } = useTranslation("chat");
  const scope = useContext(OrdinaryConversationContext);
  const [preference, setPreference] = useState(() =>
    scope?.expansion?.get(executionId),
  );
  if (!scope?.conversationId) return null;
  const source = { chatId, executionId, conversationId: scope.conversationId };
  const open = preference ?? !!activeLabel;
  return (
    <ThinkingState
      phase={
        failed
          ? "failed"
          : activeLabel
            ? paused
              ? "waiting"
              : "running"
            : "answering"
      }
      steps={[]}
      label={failed ? t("failed") : activeLabel || t("workProcess")}
      open={open}
      onOpenChange={(value) => {
        scope.expansion?.set(executionId, value);
        setPreference(value);
      }}
      details={
        <>{open && <TeamSteps source={source} teamId={scope.teamId} />}</>
      }
    />
  );
}
