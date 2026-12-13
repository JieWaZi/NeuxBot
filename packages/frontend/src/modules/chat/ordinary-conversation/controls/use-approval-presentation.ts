import { useEffect, useState } from "react";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsPendingApproval as PendingApproval } from "@/shared/api/generated/types.gen";
import type { ApprovalSubmissionState } from "../../components/chat-approval-card";
import type { BotChatMessage } from "../../runtime/chat-projection";

export type ApprovalResolution = {
  optionKind?: string;
  optionName?: string;
};

type PresentationProps = {
  pendingApprovals: readonly PendingApproval[];
  approvalSubmissionState: ApprovalSubmissionState;
  onResolveApproval: (approvalId: string, optionId: string) => void;
  messages: readonly BotChatMessage[];
  scopeKey: string;
};

type VisibleRequest = {
  scopeKey: string;
  approval: PendingApproval;
  selected?: ApprovalResolution;
  acknowledged?: boolean;
};

export function isPermissionRequest(approval: PendingApproval) {
  return (
    approval.kind === "permission" ||
    approval.kind === "network" ||
    approval.kind === "fetch"
  );
}

/** 只为刚离开队列的审批保留一次收起动画。队列和输入锁仍完全由服务端请求驱动。 */
export function useApprovalPresentation({
  pendingApprovals,
  approvalSubmissionState,
  onResolveApproval,
  messages,
  scopeKey,
}: PresentationProps) {
  const [last, setLast] = useState<VisibleRequest>();
  const current = pendingApprovals[0];
  if (current && current.approvalId && !isPermissionRequest(current)) {
    if (
      last?.scopeKey !== scopeKey ||
      last.approval.approvalId !== current.approvalId
    ) {
      setLast({ scopeKey, approval: current });
    } else if (
      last.selected &&
      !last.acknowledged &&
      approvalSubmissionState === "confirming"
    ) {
      setLast({ ...last, acknowledged: true });
    }
  } else if (last && (current || last.scopeKey !== scopeKey)) {
    setLast(undefined);
  }
  const leaving = !current && last?.scopeKey === scopeKey ? last : undefined;
  // 以对应工具的实际决定为准，不能把请求消失或失败重试当成同意。
  const toolCallId = leaving?.approval.toolCallId;
  const result = toolCallId
    ? messages
        .findLast(
          (message) =>
            message.role === "assistant" &&
            message.displayParts?.some(
              (part) => part.toolCallId === toolCallId,
            ),
        )
        ?.displayParts?.findLast((part) => part.toolCallId === toolCallId)
        ?.toolApprovalResult
    : undefined;
  // 原卡的高度过渡在 560ms 后结束，随后由工具记录接替。缺少记录时给回执留出补读时间。
  const hasReceipt = !!result;
  useEffect(() => {
    if (!leaving) return;
    const timeout = window.setTimeout(
      () => setLast(undefined),
      hasReceipt ? 640 : 1800,
    );
    return () => window.clearTimeout(timeout);
  }, [leaving, hasReceipt]);

  const choice = result
    ? result.result === "selected"
      ? result
      : undefined
    : leaving?.acknowledged
      ? leaving.selected
      : undefined;
  const approvalResolution =
    choice?.optionKind?.startsWith("allow") ||
    choice?.optionKind?.startsWith("reject")
      ? choice
      : undefined;
  return {
    pendingApprovals:
      leaving && approvalResolution ? [leaving.approval] : pendingApprovals,
    approvalResolution,
    onResolveApproval: (approvalId: string, optionId: string) => {
      if (!current || current.approvalId !== approvalId) return;
      const option = current.options?.find((item) => item.id === optionId);
      if (option && !isPermissionRequest(current)) {
        setLast({
          scopeKey,
          approval: current,
          selected: { optionKind: option.kind, optionName: option.name },
        });
      }
      onResolveApproval(approvalId, optionId);
    },
  };
}
