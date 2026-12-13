import { useEffect, useMemo, useState } from "react";
import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { getChatExecutionTraceQueryKey } from "@/shared/api/generated/@tanstack/react-query.gen";
import { getChatExecutionTrace } from "@/shared/api/generated/sdk.gen";
import type { GetChatExecutionTraceResponse } from "@/shared/api/generated/types.gen";
import { subscribeChat, type StreamState } from "@/shared/api/events";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import {
  refreshQueryFromEvent,
  trackQueryEventRefresh,
  useQueryEvents,
} from "@/shared/api/use-query-events";
import { useVisibleScene } from "@/shared/api/chat-reading";
import type {
  NetworkCall,
  NetworkCallStatus,
  NetworkAgent,
} from "#affectui/tool-calls-network-clean";
import { conversationAccessError } from "../../api/main-conversation";
import type { ExecutionTraceLabels } from "./labels";

export type TraceSource = {
  chatId: string;
  executionId: string;
  conversationId?: string;
};
type Trace = GetChatExecutionTraceResponse;
type Step = NonNullable<Trace["spans"]>[number];

function traceStatus(status?: string): NetworkCallStatus {
  switch (status) {
    case "completed":
      return "done";
    case "running":
    case "waiting":
    case "canceled":
    case "failed":
    case "interrupted":
      return status;
    default:
      return "unknown";
  }
}

export function stepName(step: Step, labels: ExecutionTraceLabels) {
  if (step.kind === "tool")
    return (
      labels.toolNames[step.title ?? ""] ?? (step.title || labels.kind.tool)
    );
  return labels.phases[step.kind ?? ""] ?? (step.title || labels.kind.stage);
}

/** 仅从已授权轨迹推导成员归属，不把阶段伪装成模型或工具调用。 */
export function traceNetwork(trace: Trace, labels: ExecutionTraceLabels) {
  const { executionId, startedAt, endedAt, spans } = trace;
  if (!executionId || !startedAt || !spans?.length || trace.coverage === "none")
    return;
  const agents: NetworkAgent[] = [{ id: executionId, name: labels.run }];
  const calls: NetworkCall[] = [];
  const byId = new Map(spans.map((s) => [s.id, s]));
  const agentFor = (step: Step) => {
    const visited = new Set<string>();
    let parent = step.parentId;
    while (parent && !visited.has(parent)) {
      visited.add(parent);
      const node = byId.get(parent);
      if (node?.kind === "subagent") return parent;
      parent = node?.parentId;
    }
    return executionId;
  };
  for (const step of byId.values()) {
    if (!step.id || !step.startedAt || step.startedAt < startedAt) continue;
    const status = traceStatus(step.status);
    const unfinished = status === "running" || status === "waiting";
    const end = step.endedAt || (unfinished ? endedAt : undefined);
    if ((!unfinished && !end) || (end && end < step.startedAt)) continue;
    const name = stepName(step, labels);
    if (step.kind === "subagent") agents.push({ id: step.id, name });
    calls.push({
      id: step.id,
      name,
      agent: agentFor(step),
      kind:
        step.kind === "tool" || step.kind === "subagent" ? step.kind : "stage",
      status: unfinished && end ? "interrupted" : status,
      start: step.startedAt - startedAt,
      end: end ? end - startedAt : undefined,
      detail: status === "failed" ? undefined : step.summary,
      error: status === "failed" ? step.summary : undefined,
      request: step.kind === "tool" ? step.toolInput : undefined,
      response: step.kind === "tool" ? step.toolOutput : undefined,
    });
  }
  if (!calls.length) return;
  return {
    calls,
    agents,
    startedAt,
    runStatus: traceStatus(trace.status),
    live:
      !endedAt && (trace.status === "running" || trace.status === "waiting"),
    duration: endedAt && endedAt >= startedAt ? endedAt - startedAt : undefined,
    totalTokens: trace.tokenUsage?.totalWithCacheRead ?? undefined,
  };
}

function traceOptions({ chatId, executionId, conversationId }: TraceSource) {
  const request = {
    path: { chatId, executionId },
    ...(conversationId ? { query: { conversationId } } : {}),
  };
  return queryOptions({
    queryKey: getChatExecutionTraceQueryKey(request),
    queryFn: async ({ signal }) => {
      try {
        const { data } = await getChatExecutionTrace({
          ...withLocalErrorSurface(request),
          signal,
          throwOnError: true,
        });
        return data.executionId === executionId ? data : null;
      } catch (error) {
        // 撤权以空快照替换已缓存内容，普通传输失败继续展示上次成功的读取。
        if (conversationAccessError(undefined, error)) return null;
        throw error;
      }
    },
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
}

export function useExecutionTrace(
  { chatId, executionId, conversationId }: TraceSource,
  teamId?: string,
) {
  const active = useVisibleScene();
  const client = useQueryClient();
  const options = useMemo(
    () => traceOptions({ chatId, executionId, conversationId }),
    [chatId, executionId, conversationId],
  );
  const query = useQuery({ ...options, enabled: active });
  // 同一主题由工作台共享连接。子单可能晚于父执行结案，仍按团队公开交办的变化重新核验。
  useQueryEvents({
    topic: "main-conversations",
    resource: { kind: "team", id: teamId ?? "" },
    eventTypes: ["main-conversations.changed"],
    queryKeys: [options.queryKey],
    enabled: !!teamId && !!conversationId,
    active,
  });
  const [connection, setConnection] = useState<StreamState>("connecting");
  const live =
    query.data?.status === "running" || query.data?.status === "waiting";
  useEffect(() => {
    if (!live || !active) return;
    const head = () => client.getQueryData(options.queryKey);
    const read = () => client.fetchQuery({ ...options, staleTime: 0 });
    const refresh = trackQueryEventRefresh(
      client,
      options.queryKey,
      read,
      undefined,
    );
    const stop = subscribeChat(chatId, {
      after: head()?.revision,
      isTerminal: () => Boolean(head()?.endedAt),
      onState: setConnection,
      onEvent: (event) => {
        if (
          event.transient ||
          !event.sequence ||
          event.sequence <= (head()?.revision ?? 0)
        )
          return;
        if (
          event.message?.executionId &&
          event.message.executionId !== executionId
        )
          return;
        refresh.invalidate();
      },
      reconcileCursor: async (signal) => {
        await refreshQueryFromEvent(client, options.queryKey, read, 0, signal);
        return head()?.revision;
      },
    });
    return () => {
      stop();
      refresh.close();
    };
  }, [active, live, chatId, executionId, client, options]);
  return {
    query,
    offline:
      live && (connection === "unavailable" || connection === "reconnecting"),
  };
}
