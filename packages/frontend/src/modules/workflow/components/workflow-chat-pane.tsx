import type { SendWorkflowCreationMessageData } from "@/shared/api/generated/types.gen";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  RetainedChatPageContent,
  type ChatWorkspaceEntry,
} from "@/modules/chat";
import { PERSONAL_ASSISTANT_WAKER_ID } from "@/modules/waker";
import { useTranslation } from "react-i18next";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsWorkflowCreationSession as ChatSession } from "@/shared/api/generated/types.gen";
import { applicationErrorKey } from "@/shared/api/error-presentation";
import { ApiError } from "@/shared/api/errors";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { withLocalErrorMutation } from "@/shared/api/local-error-surface";
import {
  sendWorkflowCreationMessageMutation,
  createWorkflowMutation,
  getWorkflowRunOptions,
} from "../api/workflow-queries";
import type { ExecutionDefaults } from "../model/types";
import { WorkflowIntro } from "./workflow-intro";

type CanvasReference = NonNullable<
  SendWorkflowCreationMessageData["body"]["canvasReferences"]
>[number] & { kind: "phase" | "node"; id: string; revisionId: string };
const referenceKey = (reference: CanvasReference) =>
  JSON.stringify([reference.revisionId, reference.kind, reference.id]);

function referenceFromKey(key: string): CanvasReference[] {
  try {
    const value: unknown = JSON.parse(key);
    if (
      !Array.isArray(value) ||
      value.length !== 3 ||
      typeof value[0] !== "string" ||
      (value[1] !== "phase" && value[1] !== "node") ||
      typeof value[2] !== "string"
    )
      return [];
    return [{ revisionId: value[0], kind: value[1], id: value[2] }];
  } catch {
    return [];
  }
}

/** 工作流只负责 scoped 发送；对话界面完整复用普通 Chat。 */
export function WorkflowChatPane({
  id,
  draftId,
  onCreated,
  session,
  closedChatIds,
  conversationKey,
  onSession,
  mainContent,
  history,
  onNewChat,
  wakerId,
  draft,
  optimizeRunId,
  canvasReferences = [],
  canvasReferenceLabels = {},
  onCanvasReferencesChange,
  onCanvasReferencesSent,
  emptyState,
  isHistoryLoading = false,
  onConfigurationChange,
  onRunningChange,
  onFirstMessageSubmitted,
}: {
  id: string;
  draftId?: string;
  onCreated?: (id: string) => void;
  session?: ChatSession;
  closedChatIds?: readonly string[];
  conversationKey?: string;
  onSession?: (sessionId: string) => void;
  mainContent: ChatWorkspaceEntry["mainContent"];
  history?: ReactNode;
  onNewChat: () => void;
  wakerId?: string;
  draft?: string;
  optimizeRunId?: string;
  canvasReferences?: CanvasReference[];
  canvasReferenceLabels?: Record<string, string>;
  onCanvasReferencesChange?: (targets: CanvasReference[]) => void;
  onCanvasReferencesSent?: () => void;
  emptyState?: ChatWorkspaceEntry["emptyState"];
  isHistoryLoading?: boolean;
  onConfigurationChange?: (defaults: ExecutionDefaults | undefined) => void;
  onRunningChange?: (running: boolean) => void;
  onFirstMessageSubmitted?: () => void;
}) {
  const { t } = useTranslation("workflow");
  const canvasReferenceKey = JSON.stringify(canvasReferences);
  const visibleCanvasReferenceKey = useRef(canvasReferenceKey);
  useLayoutEffect(() => {
    visibleCanvasReferenceKey.current = canvasReferenceKey;
  }, [canvasReferenceKey]);
  const send = useMutation(
    withLocalErrorMutation(sendWorkflowCreationMessageMutation()),
  );
  const create = useMutation(withLocalErrorMutation(createWorkflowMutation()));
  const definitionRequest = useRef(draftId || crypto.randomUUID());
  const createdDefinition = useRef<string | undefined>(undefined);
  const requests = useRef(new Map<string, string>());
  const acceptedSessions = useRef(new Map<string, string>());
  const [draftScopeId] = useState(() => draftId ?? id);
  const [firstMessageSubmitted, setFirstMessageSubmitted] = useState(false);
  const [promptHost, setPromptHost] = useState<HTMLDivElement | null>(null);
  const [draftBinding, setDraftBinding] = useState<{
    scopeKey: string;
    chatId: string;
  }>();
  const active = useRouteSceneActive();
  const hasRunReference = active && Boolean(optimizeRunId) && id !== "new";
  const reference = useQuery({
    ...getWorkflowRunOptions({ path: { id, runId: optimizeRunId ?? "" } }),
    enabled: hasRunReference,
    subscribed: hasRunReference,
  });
  const sourceRun = reference.data?.run;
  const runReference =
    optimizeRunId && sourceRun?.id === optimizeRunId
      ? {
          runId: optimizeRunId,
          revisionId: sourceRun.revisionId,
        }
      : undefined;
  const scopeKey = session?.chatId
    ? `chat:${session.chatId}`
    : `draft:workflow:${draftScopeId}:${conversationKey ?? "default"}`;
  const currentScope = useRef({
    key: scopeKey,
    active,
    chatId: session?.chatId,
  });
  const pendingAccepted = useRef<
    { scopeKey: string; chatId: string; sessionId?: string } | undefined
  >(undefined);
  useLayoutEffect(() => {
    currentScope.current = { key: scopeKey, active, chatId: session?.chatId };
    const pending = pendingAccepted.current;
    if (!active || pending?.scopeKey !== scopeKey) return;
    pendingAccepted.current = undefined;
    setDraftBinding({ scopeKey, chatId: pending.chatId });
    if (pending.sessionId && pending.chatId !== session?.chatId)
      onSession?.(pending.sessionId);
    if (id === "new" && createdDefinition.current)
      onCreated?.(createdDefinition.current);
  }, [active, scopeKey, session?.chatId, id, onSession, onCreated]);

  return (
    <RetainedChatPageContent
      draftBinding={draftBinding}
      closedChatIds={closedChatIds}
      chatId={session?.chatId || undefined}
      entry={{
        scopeKey,
        wakerId: wakerId || PERSONAL_ASSISTANT_WAKER_ID,
        defaults: session?.defaults,
        directoryLabel: t("defaultDirectory"),
        mainContent,
        canvasInput:
          id === "new" && !firstMessageSubmitted
            ? {
                placeholder: t("createPlaceholder"),
                hostRef: setPromptHost,
                preview: (
                  <WorkflowIntro active={active} composer={promptHost} />
                ),
              }
            : false,
        showSummary: false,
        showFileChanges: false,
        history,
        onNewChat,
        onAccepted: (result) => {
          const chatId = result.chat?.id;
          if (!chatId) return;
          const sessionId = acceptedSessions.current.get(chatId);
          if (scopeKey !== currentScope.current.key) return;
          if (!currentScope.current.active) {
            pendingAccepted.current = { scopeKey, chatId, sessionId };
            return;
          }
          setDraftBinding({ scopeKey, chatId });
          if (sessionId && chatId !== currentScope.current.chatId)
            onSession?.(sessionId);
          if (id === "new" && createdDefinition.current)
            onCreated?.(createdDefinition.current);
        },
        draft,
        isSendDisabled: Boolean(optimizeRunId && !runReference),
        composerReferences: canvasReferences.map((reference) => ({
          id: referenceKey(reference),
          label:
            canvasReferenceLabels[`${reference.kind}:${reference.id}`] ??
            reference.id,
        })),
        onComposerReferencesChange: (ids) => {
          const remaining = new Set(ids);
          if (
            remaining.size === canvasReferences.length &&
            canvasReferences.every((reference) =>
              remaining.has(referenceKey(reference)),
            )
          )
            return;
          onCanvasReferencesChange?.(ids.flatMap(referenceFromKey));
        },
        emptyState,
        isHistoryLoading,
        onConfigurationChange,
        onRunningChange,
        prepareSubmission: (message, targetChatId) => {
          const {
            text,
            runtimeId,
            accountId,
            model,
            reasoning,
            permissionLevel,
            ...input
          } = message;
          const body = {
            ...input,
            sessionId: targetChatId
              ? (acceptedSessions.current.get(targetChatId) ??
                (session?.chatId === targetChatId ? session.id : undefined))
              : session?.id,
            content: text,
            runReference,
            canvasReferences: canvasReferences.length
              ? canvasReferences
              : undefined,
            defaults: {
              runtimeId,
              accountId,
              model,
              reasoning,
              permissionLevel,
            },
          };
          const signature = JSON.stringify([scopeKey, body]);
          const requestId =
            requests.current.get(signature) ?? crypto.randomUUID();
          requests.current.set(signature, requestId);
          const retire = () => {
            if (requests.current.get(signature) === requestId)
              requests.current.delete(signature);
          };
          let confirmed = false;
          return {
            submissionId: requestId,
            confirmAccepted: () => {
              if (confirmed) return;
              confirmed = true;
              if (
                currentScope.current.key === scopeKey &&
                visibleCanvasReferenceKey.current === canvasReferenceKey
              )
                onCanvasReferencesSent?.();
              retire();
            },
            confirmRejected: (error) => {
              if (
                !(error instanceof ApiError) ||
                applicationErrorKey(error.code) !== "OperationCanceled"
              )
                return false;
              retire();
              return true;
            },
            accept: async (_message, signal) => {
              setFirstMessageSubmitted(true);
              onFirstMessageSubmitted?.();
              let definitionId = id;
              if (id === "new") {
                if (!createdDefinition.current) {
                  const definition = await create.mutateAsync({
                    body: { requestId: definitionRequest.current },
                    signal,
                  });
                  signal?.throwIfAborted();
                  if (!definition.id) throw new Error("workflow_not_created");
                  createdDefinition.current = definition.id;
                }
                definitionId = createdDefinition.current;
              }
              const accepted = await send.mutateAsync({
                path: { id: definitionId },
                body: { ...body, requestId },
                signal,
              });
              signal?.throwIfAborted();
              if (!accepted.chatId || !accepted.acceptedExecutionId)
                throw new Error("workflow_conversation_not_accepted");
              if (accepted.id)
                acceptedSessions.current.set(accepted.chatId, accepted.id);
              // 交付已接纳的权威快照，由共享 Chat 查询按持久序号接纳。
              return {
                chat: accepted.chat,
                execution: accepted.execution,
              };
            },
          };
        },
      }}
    />
  );
}
