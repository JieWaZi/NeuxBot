import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Folder } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChatGroupHeader,
  ChatHistoryNavigationRow,
  ChatHistoryPanelSurface,
  ChatTaskDialog,
  getChatOptions,
} from "@/modules/chat";
import { ApiError } from "@/shared/api/errors";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import {
  refreshQueryFromEvent,
  useQueryEvents,
} from "@/shared/api/use-query-events";
import { Skeleton } from "@/shared/ui/skeleton";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import {
  listWorkflowChatHistoryOptions,
  listWorkflowChatHistoryQueryKey,
} from "../api/workflow-queries";
import { WorkflowQueryError } from "./query-feedback";

type HistoryAction = {
  mode: "rename" | "delete";
  sessionId: string;
  chatId: string;
  title: string;
};

/** 工作流拥有会话关系；列表行与修改/删除确认复用普通聊天。 */
export function WorkflowChatHistory({
  workflowId,
  knownChatIds,
  selectedId,
  onSelect,
  onDeleted,
  onDeletedRefresh,
}: {
  workflowId?: string;
  knownChatIds?: readonly (string | undefined)[];
  selectedId?: string;
  onSelect: (sessionId: string, chatId: string) => void;
  onDeleted: (sessionId: string, chatId: string) => void;
  onDeletedRefresh: () => Promise<void>;
}) {
  const { t } = useTranslation("workflow");
  const active = useRouteSceneActive();
  const client = useQueryClient();
  const [collapsed, setCollapsed] = useState(false);
  const [action, setAction] = useState<HistoryAction>();
  return (
    <>
      <ChatHistoryPanelSurface>
        <ChatGroupHeader
          icon={Folder}
          label={t("defaultDirectory")}
          collapsed={collapsed}
          onToggle={() => setCollapsed((value) => !value)}
        />
        {!collapsed && active ? (
          <div className="mt-1 grid gap-0.5 pl-2">
            {workflowId ? (
              <WorkflowChatHistoryRows
                workflowId={workflowId}
                knownChatIds={knownChatIds}
                selectedId={selectedId}
                onSelect={onSelect}
                onAction={setAction}
              />
            ) : (
              <p className="text-content-secondary type-body p-3">
                {t("noChats")}
              </p>
            )}
          </div>
        ) : null}
      </ChatHistoryPanelSurface>
      {action && workflowId ? (
        <ChatTaskDialog
          key={`${action.chatId}:${action.mode}`}
          chatId={action.chatId}
          mode={action.mode}
          title={action.title}
          open={active}
          onOpenChange={(open) => {
            if (!open) setAction(undefined);
          }}
          onChanged={async () => {
            await Promise.all([
              refreshQueryFromEvent(
                client,
                listWorkflowChatHistoryQueryKey({ path: { id: workflowId } }),
              ),
              action.mode === "delete"
                ? onDeletedRefresh()
                : refreshQueryFromEvent(
                    client,
                    getChatOptions({ path: { chatId: action.chatId } })
                      .queryKey,
                  ),
            ]);
          }}
          onDeleted={() => onDeleted(action.sessionId, action.chatId)}
        />
      ) : null}
    </>
  );
}

function WorkflowChatHistoryRows({
  workflowId,
  knownChatIds,
  selectedId,
  onSelect,
  onAction,
}: {
  workflowId: string;
  knownChatIds?: readonly (string | undefined)[];
  selectedId?: string;
  onSelect: (sessionId: string, chatId: string) => void;
  onAction: (action: HistoryAction) => void;
}) {
  const { t } = useTranslation("workflow");
  const input = { path: { id: workflowId } };
  const queryKey = listWorkflowChatHistoryQueryKey(input);
  const history = useQuery({
    ...listWorkflowChatHistoryOptions(withLocalErrorSurface(input)),
    queryKey,
    refetchOnMount: "always",
  });
  const items = history.data?.items ?? [];
  const accessRevoked =
    history.error instanceof ApiError &&
    [401, 403, 404].includes(history.error.status ?? 0);
  const linkedChats = new Set([
    ...(knownChatIds ?? []),
    ...items.map((item) => item.chatId),
  ]);
  useQueryEvents({
    topic: "workflow",
    resource: { kind: "workflow", id: workflowId },
    queryKeys: [queryKey],
    eventTypes: ["workflow.creation.changed"],
  });
  useQueryEvents({
    topic: "work-board",
    resource: { kind: "global" },
    queryKeys: [queryKey],
    eventTypes: ["work-board.changed"],
    eventFilter: ({ resource }) =>
      resource.kind === "chat" && linkedChats.has(resource.id),
  });
  if (history.isPending)
    return (
      <div
        role="status"
        aria-busy="true"
        aria-label={t("loading")}
        className="grid gap-2 p-3"
      >
        <Skeleton className="h-4 w-4/5" />
        <Skeleton className="h-4 w-3/5" />
      </div>
    );

  return (
    <>
      {history.isError ? (
        <WorkflowQueryError
          className="p-3"
          error={history.error}
          retrying={history.isFetching}
          onRetry={() => void history.refetch()}
        />
      ) : null}
      {!accessRevoked &&
        items.map((item) => {
          const { sessionId, chatId } = item;
          if (!sessionId || !chatId) return null;
          const title = item.title || t("untitledChat");
          return (
            <ChatHistoryNavigationRow
              key={sessionId}
              active={sessionId === selectedId}
              title={title}
              runtimeId={item.runtimeId}
              modelId={item.modelId}
              status={
                item.waiting ? "waiting" : item.running ? "running" : "idle"
              }
              onOpen={() => onSelect(sessionId, chatId)}
              onAction={(mode) => onAction({ mode, sessionId, chatId, title })}
            />
          );
        })}
      {!history.isError && !items.length ? (
        <p className="text-content-secondary type-body p-3">{t("noChats")}</p>
      ) : null}
    </>
  );
}
