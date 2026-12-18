import {
  Brain,
  FilePenLine,
  FileSearch,
  FileText,
  FileX2,
  Globe,
  MoveRight,
  RefreshCw,
  SquareTerminal,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { TFunction } from "i18next";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsPendingApproval as PendingApproval } from "@/shared/api/generated/types.gen";
import {
  isPermissionRequest,
  type ApprovalResolution,
} from "../ordinary-conversation/controls/use-approval-presentation";
import { ApprovalControls } from "../ordinary-conversation/controls/approval";

export type ApprovalSubmissionState = "idle" | "submitting" | "confirming";

export function nextApprovalSeenIds(
  pending: readonly { approvalId?: string }[],
  seenIds: readonly string[],
): string[] {
  if (pending.length === 0) return [];
  const pendingIds = pending.flatMap((item) =>
    item.approvalId ? [item.approvalId] : [],
  );
  const related = pendingIds.some((id) => seenIds.includes(id));
  const next = related ? [...seenIds] : [];
  const seen = new Set(next);
  for (const id of pendingIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  return next;
}

export function approvalQueuePosition(
  approvalId: string | undefined,
  seenIds: readonly string[],
): { current: number; total: number } {
  const index = approvalId ? seenIds.indexOf(approvalId) : -1;
  return {
    current: index >= 0 ? index + 1 : 1,
    total: Math.max(seenIds.length, 1),
  };
}

type ChatApprovalCardProps = {
  approval: PendingApproval;
  resolution?: ApprovalResolution;
  current: number;
  total: number;
  queuedApproval?: PendingApproval;
  submissionState: ApprovalSubmissionState;
  disabled?: boolean;
  hotkeys?: boolean;
  onResolve: (approvalId: string, optionId: string) => void;
};

const approvalKindIcons: Record<string, LucideIcon> = {
  read: FileText,
  edit: FilePenLine,
  delete: FileX2,
  move: MoveRight,
  search: FileSearch,
  execute: SquareTerminal,
  command: SquareTerminal,
  think: Brain,
  fetch: Globe,
  network: Globe,
  switch_mode: RefreshCw,
  other: Wrench,
};

const allowCommandPrefixPattern =
  /^allow commands starting with(?:\s*:\s*|\s+)(.+)$/is;
const allowFuturePattern = /^Allow (.+) in the Future$/i;
const blockFuturePattern = /^Block (.+) in the Future$/i;

const approvalOptionNameKeys = {
  "allow for session": "allowSession",
  "allow root for session": "allowRootSession",
  "allow host for session": "allowHostSession",
  "allow and remember command pattern": "allowCommandPattern",
  "always allow": "allowAlways",
  "allow always": "allowAlways",
  "always reject": "rejectAlways",
  "reject always": "rejectAlways",
} as const;

const approvalOptionLabelKeys = {
  allowSession: "approval.option.allowSession",
  allowRootSession: "approval.option.allowRootSession",
  allowHostSession: "approval.option.allowHostSession",
  allowCommandPattern: "approval.option.allowCommandPattern",
  allowAlways: "approval.option.allowAlways",
  rejectAlways: "approval.option.rejectAlways",
} as const;

const approvalResultLabelKeys = {
  allowCommandPrefix: "toolApproval.allowedCommandPrefix",
  allowFuture: "toolApproval.allowedFuture",
  blockFuture: "toolApproval.blockedFuture",
  allowSession: "toolApproval.allowedSession",
  allowRootSession: "toolApproval.allowedRootSession",
  allowHostSession: "toolApproval.allowedHostSession",
  allowCommandPattern: "toolApproval.allowedCommandPattern",
  allowAlways: "toolApproval.allowedAlways",
  rejectAlways: "toolApproval.rejectedAlways",
} as const;

type ApprovalOptionNameKey =
  (typeof approvalOptionNameKeys)[keyof typeof approvalOptionNameKeys];

type ApprovalOptionMatch =
  | { type: "allowCommandPrefix"; command: string }
  | { type: "allowFuture"; target: string }
  | { type: "blockFuture"; target: string }
  | { type: "named"; key: ApprovalOptionNameKey }
  | { type: "custom"; name: string };

type ApprovalOptionLabelSource = {
  name?: string;
  kind?: string;
};

type ApprovalResultLabelSource = ApprovalOptionLabelSource & {
  result?: string;
};

function patternTarget(pattern: RegExp, value: string): string | undefined {
  return pattern.exec(value)?.[1];
}

export function matchApprovalOptionName(name: string): ApprovalOptionMatch {
  const trimmed = name.trim();
  const command = patternTarget(allowCommandPrefixPattern, trimmed);
  if (command)
    return {
      type: "allowCommandPrefix",
      command: command.replace(/^([`'"])(.+)\1$/s, "$2"),
    };
  const allowedTarget = patternTarget(allowFuturePattern, trimmed);
  if (allowedTarget) return { type: "allowFuture", target: allowedTarget };
  const blockedTarget = patternTarget(blockFuturePattern, trimmed);
  if (blockedTarget) return { type: "blockFuture", target: blockedTarget };
  const normalized = trimmed.toLowerCase();
  if (Object.hasOwn(approvalOptionNameKeys, normalized)) {
    const key =
      approvalOptionNameKeys[normalized as keyof typeof approvalOptionNameKeys];
    return { type: "named", key };
  }
  return { type: "custom", name: trimmed };
}

export function approvalHotkeysAllowed(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) return false;
  if (
    document.querySelector(
      "[role='dialog'][data-state='open'], [role='alertdialog'][data-state='open']",
    )
  ) {
    return false;
  }
  const target = event.target;
  if (
    target instanceof Element &&
    target.closest("[role='dialog'], [role='alertdialog']")
  ) {
    return false;
  }
  if (
    target instanceof HTMLElement &&
    target.closest("input, textarea, select, [contenteditable='true']") &&
    !target.closest("[data-chat-approval-card]")
  ) {
    return false;
  }
  return true;
}

export function approvalOptionLabel(
  option: ApprovalOptionLabelSource,
  t: TFunction<"chat">,
): string {
  const match = matchApprovalOptionName(option.name ?? "");
  switch (match.type) {
    case "allowCommandPrefix":
      return t("approval.option.allowCommandPrefix", {
        command: match.command,
      });
    case "allowFuture":
      return t("approval.option.allowFuture", { target: match.target });
    case "blockFuture":
      return t("approval.option.blockFuture", { target: match.target });
    case "named":
      return t(approvalOptionLabelKeys[match.key]);
    case "custom":
      return match.name;
  }
}

export function approvalResultLabel(
  result: ApprovalResultLabelSource,
  t: TFunction<"chat">,
): string {
  if (result.result === "invalidated") return t("toolApproval.invalidated");
  if (result.result === "cancelled") return t("toolApproval.cancelled");

  const match = matchApprovalOptionName(result.name ?? "");
  switch (match.type) {
    case "allowCommandPrefix":
      return t(approvalResultLabelKeys.allowCommandPrefix, {
        command: match.command,
      });
    case "allowFuture":
      return t(approvalResultLabelKeys.allowFuture, { target: match.target });
    case "blockFuture":
      return t(approvalResultLabelKeys.blockFuture, { target: match.target });
    case "named":
      return t(approvalResultLabelKeys[match.key]);
    case "custom":
      break;
  }
  if (result.kind === "reject_always") {
    return t("toolApproval.rejectedAlways");
  }
  if (result.kind?.startsWith("reject")) {
    return t("toolApproval.rejected");
  }
  if (result.kind === "allow_always") {
    return t("toolApproval.allowedAlways");
  }
  if (result.kind === "allow_once") {
    return t("toolApproval.allowedOnce");
  }
  return match.name || t("toolApproval.handled");
}

/** 收起动画期间状态列保持简短，完整范围由消息中的审批记录展示。 */
export function compactApprovalResultLabel(
  { result, optionName, optionKind }: ApprovalResolution & { result?: string },
  t: TFunction<"chat">,
): string {
  if (result === "invalidated") return t("toolApproval.invalidated");
  if (result === "cancelled") return t("toolApproval.cancelled");
  const match = matchApprovalOptionName(optionName ?? "");
  if (match.type === "allowCommandPrefix")
    return t("toolApproval.allowedCommandPattern");
  if (match.type === "named") return t(approvalResultLabelKeys[match.key]);
  if (match.type === "allowFuture") return t("toolApproval.approved");
  if (match.type === "blockFuture") return t("toolApproval.rejected");
  if (optionKind === "allow_always" && match.name)
    return t("toolApproval.approved");
  return approvalResultLabel({ kind: optionKind }, t);
}

export function ChatApprovalCard({
  approval,
  resolution,
  current,
  total,
  queuedApproval,
  submissionState,
  disabled = false,
  hotkeys = true,
  onResolve,
}: ChatApprovalCardProps) {
  const { t } = useTranslation("chat");
  const options = approval.options ?? [];
  const allowOnce = options.find((option) => option.kind === "allow_once");
  const rejectOnce = options.find((option) => option.kind === "reject_once");
  const extras = options.filter(
    (option) => option.id !== allowOnce?.id && option.id !== rejectOnce?.id,
  );
  const pending = submissionState !== "idle";
  const [remember, setRemember] = useState<{
    approvalId?: string;
    optionId: string;
  }>();
  if (remember && remember.approvalId !== approval.approvalId)
    setRemember(undefined);
  const remembered =
    allowOnce?.id && remember?.approvalId === approval.approvalId
      ? extras.find(
          (option) =>
            option.kind === "allow_always" && option.id === remember?.optionId,
        )
      : undefined;
  const grantId = remembered?.id ?? allowOnce?.id;
  const ApprovalIcon = approvalKindIcons[approval.kind ?? ""] ?? Wrench;
  const resolve = useCallback(
    (optionId?: string) => {
      if (
        disabled ||
        pending ||
        resolution ||
        !approval.approvalId ||
        !optionId
      )
        return;
      onResolve(approval.approvalId, optionId);
    },
    [approval.approvalId, disabled, onResolve, pending, resolution],
  );

  useEffect(() => {
    if (!hotkeys || disabled || resolution) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        pending ||
        event.repeat ||
        event.isComposing ||
        !approvalHotkeysAllowed(event)
      )
        return;
      const target = event.target;
      if (
        event.key === "Enter" &&
        target instanceof HTMLElement &&
        target.closest("button,[role=menuitem]")
      ) {
        return;
      }
      if (event.key === "Escape" && rejectOnce?.id) {
        event.preventDefault();
        resolve(rejectOnce.id);
      }
      if (
        event.key === "Enter" &&
        grantId &&
        (event.metaKey || event.ctrlKey)
      ) {
        event.preventDefault();
        resolve(grantId);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    disabled,
    grantId,
    hotkeys,
    pending,
    rejectOnce?.id,
    resolve,
    resolution,
  ]);

  const kind = approval.kind;
  // 原生工具可能只在标题提供命令，放入可换行的正文，避免被单行标题截断。
  const command =
    approval.command ||
    (kind === "command" || kind === "execute" ? approval.title : undefined);
  const title =
    approval.title && approval.title !== command
      ? approval.title
      : command
        ? t("approval.kind.execute")
        : t("approval.fallbackTitle");
  const resultLabel = resolution && compactApprovalResultLabel(resolution, t);
  const position =
    submissionState === "submitting"
      ? t("approval.submitting")
      : submissionState === "confirming"
        ? t("approval.confirming")
        : total > 1
          ? t("approval.position", { current, total })
          : t("waitingApproval");
  return (
    <section
      data-chat-approval-card
      className="w-full max-w-xl min-w-0"
      aria-label={resultLabel ?? t("approval.aria")}
      aria-busy={pending}
    >
      <ApprovalControls
        key={approval.approvalId}
        permission={isPermissionRequest(approval)}
        resultLabel={resultLabel}
        status={
          resolution
            ? resolution.optionKind?.startsWith("reject")
              ? "denied"
              : "approved"
            : "pending"
        }
        rememberedId={remembered?.id}
        onRemember={(optionId) =>
          setRemember(
            optionId
              ? { approvalId: approval.approvalId, optionId }
              : undefined,
          )
        }
        icon={<ApprovalIcon aria-hidden />}
        title={title}
        position={position}
        kind={
          kind && kind !== "permission"
            ? t(`approval.kind.${kind}`, { defaultValue: kind })
            : undefined
        }
        description={
          approval.summary !== title && approval.summary !== command
            ? approval.summary
            : undefined
        }
        command={command}
        locations={
          approval.locations?.flatMap(({ path, line }) =>
            path ? [line === undefined ? path : `${path}:${line}`] : [],
          ) ?? []
        }
        options={options.flatMap((option) => {
          if (!option.id) return [];
          const match = matchApprovalOptionName(option.name ?? "");
          const label =
            option === allowOnce
              ? t("approval.allowOnce")
              : option === rejectOnce
                ? t("approval.reject")
                : approvalOptionLabel(option, t) ||
                  (option.kind === "allow_always"
                    ? t("approval.option.allowAlways")
                    : option.kind === "reject_always"
                      ? t("approval.option.rejectAlways")
                      : option.kind || option.id);
          const shortLabel =
            match.type === "allowCommandPrefix"
              ? t("approval.option.commandPrefix")
              : undefined;
          return [{ id: option.id, label, kind: option.kind, shortLabel }];
        })}
        busy={disabled || pending || !approval.approvalId}
        hotkeys={hotkeys}
        onChoose={resolve}
      />
      {queuedApproval && (
        <p
          role="status"
          className="type-caption text-muted-foreground px-4 pb-3 wrap-anywhere"
        >
          {t("approval.waitingForTurn", {
            title: queuedApproval.title || t("approval.fallbackTitle"),
          })}
        </p>
      )}
    </section>
  );
}
