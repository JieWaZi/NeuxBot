import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Suspense } from "react";
import { useTranslation } from "react-i18next";
import { WorkflowOperationRequestCard } from "@/modules/workflow";
import {
  resolveApproval,
  resolveMainConversationSourceApproval,
} from "@/shared/api/generated/sdk.gen";
import {
  localApiErrorMessage,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { refreshQueryFromEvent } from "@/shared/api/use-query-events";
import {
  conversationRequest,
  conversationSubject,
} from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { workBoardKeys } from "../api/queries";
import {
  mainConversationWorkOwner,
  type WorkAttentionTarget,
} from "../model/navigation";

export function WorkBoardApproval({ entry }: { entry: WorkAttentionTarget }) {
  const client = useQueryClient();
  const { t } = useTranslation("chat");
  const { chatId, requestId, approval, operation, workflowId, runId } = entry;
  const owner = mainConversationWorkOwner(entry);
  const refresh = () => {
    void refreshQueryFromEvent(client, workBoardKeys.summary).catch(() => {});
  };

  if (entry.kind !== "approval" || !requestId || !entry.executionId)
    return null;
  if (
    !chatId &&
    entry.ownerKind === "workflow_run" &&
    workflowId &&
    runId &&
    runId === entry.executionId &&
    operation?.id === requestId &&
    operation.runId === runId &&
    operation.status === "waiting" &&
    operation.descriptorDigest &&
    operation.descriptor
  ) {
    return (
      <div className="px-3 pb-3">
        <Suspense
          fallback={
            <div role="status" aria-busy="true" aria-label={t("approval.aria")}>
              <Skeleton className="h-button-sm w-full" />
            </div>
          }
        >
          <WorkflowOperationRequestCard
            inbox
            id={workflowId}
            runId={runId}
            operation={operation}
            onSettled={refresh}
          />
        </Suspense>
      </div>
    );
  }
  if (
    !chatId ||
    approval?.approvalId !== requestId ||
    (entry.ownerKind !== "chat" &&
      entry.ownerKind !== "workflow_run" &&
      entry.ownerKind !== "main_conversation") ||
    (entry.ownerKind === "chat" && entry.ownerId !== chatId) ||
    (entry.ownerKind === "main_conversation" && !owner)
  )
    return null;
  // 只提供原请求明确给出的单次决定。长期授权及自定义选项留在完整审批页。
  const choices = approval.options ?? [];
  const single = (kind: string) => {
    const matches = choices.filter((option) => option.kind === kind);
    const id = matches[0]?.id;
    return id &&
      matches.length === 1 &&
      choices.filter((option) => option.id === id).length === 1
      ? id
      : undefined;
  };
  const allow = single("allow_once");
  const deny = single("reject_once");
  if (!allow && !deny) return null;
  const title = entry.title?.trim();
  const command = approval.command?.trim();
  const summary = approval.summary?.trim();
  const locations =
    approval.locations?.flatMap(({ path, line }) =>
      path ? [line == null ? path : `${path}:${line}`] : [],
    ) ?? [];
  const details = [...new Set([summary, command, ...locations])].filter(
    (line) => line && line !== title && line !== entry.workTitle?.trim(),
  );
  const submit = async (optionId: string) => {
    const body = { optionId };
    if (owner) {
      const request = conversationRequest(conversationSubject(owner));
      await resolveMainConversationSourceApproval(
        withLocalErrorSurface({
          ...request,
          path: { ...request.path, workChatId: chatId, approvalId: requestId },
          body,
          throwOnError: true,
        }),
      );
    } else {
      await resolveApproval(
        withLocalErrorSurface({
          path: { chatId, approvalId: requestId },
          body,
          throwOnError: true,
        }),
      );
    }
  };
  return (
    <div
      className="grid min-w-0 gap-2 px-3 pb-3"
      role="group"
      aria-label={title || t("approval.aria")}
    >
      {details.length > 0 && (
        <div className="bg-muted type-ui max-h-40 min-w-0 overflow-auto rounded-md p-2 wrap-anywhere whitespace-pre-wrap">
          {details.map((line) =>
            line === command ? (
              <code className="block" key={line}>
                {line}
              </code>
            ) : (
              <p key={line}>{line}</p>
            ),
          )}
        </div>
      )}
      <ApprovalActions
        allow={allow}
        deny={deny}
        submit={submit}
        refresh={refresh}
      />
    </div>
  );
}

function ApprovalActions({
  allow,
  deny,
  submit,
  refresh,
}: {
  allow?: string;
  deny?: string;
  submit: (optionId: string) => Promise<void>;
  refresh: () => void;
}) {
  const { t } = useTranslation("chat");
  const mutation = useMutation({
    mutationFn: submit,
    retry: false,
    onSettled: refresh,
  });
  if (mutation.isSuccess)
    return (
      <p className="type-ui text-content-secondary text-right" role="status">
        {t(
          mutation.variables === allow
            ? "toolApproval.allowedOnce"
            : "toolApproval.rejected",
        )}
      </p>
    );
  return (
    <>
      {mutation.isError && (
        <p role="alert" className="text-destructive type-ui wrap-anywhere">
          {localApiErrorMessage(mutation.error, t("errorActionFailed"))}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {deny && (
          <Button
            size="sm"
            variant="ghost"
            disabled={mutation.isPending}
            loading={mutation.isPending && mutation.variables === deny}
            onClick={() => mutation.mutate(deny)}
          >
            {t("approval.reject")}
          </Button>
        )}
        {allow && (
          <Button
            size="sm"
            disabled={mutation.isPending}
            loading={mutation.isPending && mutation.variables === allow}
            onClick={() => mutation.mutate(allow)}
          >
            {t("approval.allowOnce")}
          </Button>
        )}
      </div>
    </>
  );
}
