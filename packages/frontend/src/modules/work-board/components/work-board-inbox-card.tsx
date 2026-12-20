import { ChevronRight } from "lucide-react";
import { motion } from "motion/react";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { ChatReadingLink } from "@/shared/api/chat-reading";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsWorkBoardAttention as Attention } from "@/shared/api/generated/types.gen";
import { localizedDateTimeFormat } from "@/shared/i18n/format";
import { cn } from "@/shared/lib/cn";

import { WorkBoardApproval } from "./work-board-approval";
import type { WorkBoardEntry as Entry } from "../api/queries";
import {
  mainConversationWorkOwner,
  workAttentionHref,
  workEntryHref,
} from "../model/navigation";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { WorkExecutorAvatar } from "./work-executor-avatar";

const compactTime = localizedDateTimeFormat({
  month: "numeric",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const fullTime = localizedDateTimeFormat({
  dateStyle: "medium",
  timeStyle: "short",
});

export function resultReadingTarget(entry: Entry) {
  const owner = mainConversationWorkOwner(entry);
  return owner
    ? {
        mainConversation: {
          subjectType: owner.kind,
          subjectId: owner.id,
          conversationId: entry.conversationId,
          observedGeneration: entry.unreadGeneration,
        },
      }
    : { chatId: entry.chatId };
}

export type InboxItem =
  | { lane: "attention"; entry: Attention }
  | { lane: "running" | "results"; entry: Entry };

export function workIdentity(entry: Entry | Attention) {
  return entry.ownerKind + ":" + entry.ownerId;
}

// 栏名已说明执行中和待查看。卡片仅补充具体请求或异常结果。
function itemStatus(item: InboxItem) {
  if (item.lane === "attention") {
    if (item.entry.kind === "approval") return "pendingApproval";
    if (item.entry.kind === "review") return "pendingReview";
    return "pendingInput";
  }
  if (item.lane === "results") {
    if (item.entry.lastStatus === "failed") return "failed";
    if (
      item.entry.lastStatus === "canceled" ||
      item.entry.lastStatus === "cancelled"
    )
      return "cancelled";
  }
}

export function WorkBoardInboxCard({
  item,
  layoutId,
  transition,
}: {
  item: InboxItem;
  layoutId?: string;
  transition?: ComponentProps<typeof motion.li>["transition"];
}) {
  const { t } = useTranslation("workBoard");
  const { entry, lane } = item;
  const action = lane === "attention";
  const result = lane === "results";
  const state = itemStatus(item);
  const title =
    entry.title?.trim() || (action && entry.workTitle?.trim()) || t("untitled");
  const actor = entry.runtimeId
    ? runtimeDisplayName({ id: entry.runtimeId })
    : (action ? entry.actorName : entry.executorName)?.trim();
  const context = action ? entry.workTitle?.trim() : undefined;
  const source =
    entry.source && (entry.source !== "chat" || !actor)
      ? t(entry.source)
      : undefined;
  const identity = [actor, source]
    .filter(
      (value, index, all) =>
        value &&
        value !== title &&
        value !== context &&
        all.indexOf(value) === index,
    )
    .join(" · ");
  const at = action ? entry.createdAt : entry.updatedAt;
  const target = action
    ? { to: workAttentionHref(entry) }
    : {
        to: workEntryHref(entry, result),
        ...resultReadingTarget(entry),
      };
  const executor = action
    ? entry.wakerId || entry.executorId || entry.workflowId || entry.channelId
    : entry.executorId || entry.wakerId || entry.channelId;
  const kind = action
    ? entry.wakerId
      ? "waker"
      : entry.workflowId
        ? "workflow"
        : undefined
    : entry.channelId
      ? "team"
      : entry.ownerKind === "automatic_run"
        ? entry.workflowId
          ? "workflow"
          : "waker"
        : mainConversationWorkOwner(entry)?.kind;

  return (
    <motion.li
      layout={layoutId ? "position" : false}
      layoutId={layoutId}
      transition={transition}
      className="ui-aic__card"
    >
      <ChatReadingLink {...target} className="ui-aic__card-main">
        <span className="flex min-w-0 items-start gap-2">
          <span aria-hidden="true" className="shrink-0">
            <WorkExecutorAvatar
              name={actor ?? ""}
              kind={kind}
              runtimeId={entry.runtimeId}
              ownerKind={entry.ownerKind}
              executorId={executor}
              size="xs"
            />
          </span>
          <span className="grid min-w-0 flex-1 grid-cols-1 gap-1">
            <span className="flex min-w-0 items-start gap-1">
              <span
                className={cn(
                  "type-label text-foreground min-w-0 flex-1 font-medium wrap-anywhere",
                  state !== "pendingApproval" && "line-clamp-2",
                )}
                dir="auto"
                title={title}
              >
                {title}
              </span>
              <ChevronRight
                aria-hidden
                className="size-icon-sm text-content-muted mt-0.5 shrink-0"
              />
            </span>
            {context && context !== title && (
              <span
                className={cn(
                  "type-ui text-content-secondary",
                  state === "pendingApproval" ? "wrap-anywhere" : "truncate",
                )}
                dir="auto"
                title={context}
              >
                {context}
              </span>
            )}
            <span className="ui-aic__agent flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {state && (
                <span
                  className={
                    state === "failed"
                      ? "text-status-danger-content"
                      : action
                        ? "text-status-warning-content"
                        : undefined
                  }
                >
                  {t(state)}
                </span>
              )}
              {identity && (
                <span
                  className="min-w-0 flex-1 truncate"
                  title={identity}
                  dir="auto"
                >
                  {identity}
                </span>
              )}
              {at ? (
                <time
                  className="ui-aic__time ml-auto tabular-nums"
                  title={fullTime.format(at)}
                  dateTime={new Date(at).toISOString()}
                >
                  {compactTime.format(at)}
                </time>
              ) : null}
            </span>
          </span>
        </span>
      </ChatReadingLink>
      {action && entry.kind === "approval" && (
        <WorkBoardApproval key={entry.id} entry={entry} />
      )}
    </motion.li>
  );
}
