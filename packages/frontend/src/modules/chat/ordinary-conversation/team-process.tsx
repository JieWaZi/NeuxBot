import { useContext, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ThinkingState,
  ThinkingSteps,
  type ThinkingStep,
} from "@/shared/ui/thinking-state-clean";
import { Skeleton } from "@/shared/ui/skeleton";
import { OrdinaryConversationContext } from "./context";
import {
  stepName,
  useExecutionTrace,
  type TraceSource,
} from "./trace/execution-trace";
import { useExecutionTraceLabels } from "./trace/labels";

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
  const steps: ThinkingStep[] = [];
  for (const span of query.data.spans ?? []) {
    if (
      !span.id ||
      span.kind === "runtime" ||
      span.parentId?.startsWith("member:")
    )
      continue;
    const label = stepName(span, labels);
    const last = steps.at(-1);
    if (last && last.label === label) {
      last.count = (last.count ?? 1) + 1;
      last.failed ||= span.status === "failed";
    } else steps.push({ id: span.id, label, failed: span.status === "failed" });
  }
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
