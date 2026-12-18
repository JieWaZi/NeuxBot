import { ChevronDown } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useId, useMemo, useState, type ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { listWakersOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { localizedDateTimeFormat } from "@/shared/i18n/format";
import { cn } from "@/shared/lib/cn";
import {
  conversationAddress,
  conversationSubject,
  mainConversationHref,
  type ConversationDestination,
} from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import { QueryRefreshError } from "@/shared/ui/query-state";
import {
  chatPanelOwnerFromState,
  withChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import {
  conversationAccessError,
  sourceHistoryOptions,
  type ConversationSubject,
  type PublicMessage,
} from "../api/main-conversation";
import {
  useWorkTicketActivity,
  type WorkTicketActivity,
} from "../api/work-ticket-activity";
import { partnerReplyAuthorId } from "../model/main-conversation-message-data";
import type { mainConversationMessageGroups } from "../model/main-conversation-message-group";
import type { BotChatMessage } from "../runtime/chat-projection";
import { ChatTimelineMarker } from "./chat-timeline-marker";
import type { ChatTimelineEvent } from "./chat-thread";
import { TeamPartnerButton, TeamPartnerIdentity } from "./team-partner-button";

type DelegationPartner = { name?: string; avatar?: string };

const delegationTime = localizedDateTimeFormat({
  dateStyle: "medium",
  timeStyle: "short",
});

export function useDelegationPartners(enabled: boolean) {
  const wakers = useQuery({
    ...listWakersOptions({ query: { pageNum: 1, pageSize: 100 } }),
    enabled,
    subscribed: enabled,
  });
  const resources = wakers.data?.resources;
  return useMemo(
    () =>
      new Map(
        (resources ?? []).flatMap(({ id, name, avatar }) =>
          id ? [[id, { name, avatar }] as const] : [],
        ),
      ),
    [resources],
  );
}

/** 宿主续办、私有答复和移交都使用相同 actor，只有派单的首次输入复用子单身份。 */
export function isDelegationInput(
  message: BotChatMessage,
  delegation?: WorkTicketActivity,
) {
  return Boolean(
    delegation?.ticketId &&
    message.actor === "work-ticket" &&
    !message.inherited &&
    message.submissionId === delegation.ticketId,
  );
}

function stateLabel(state?: string) {
  switch (state) {
    case "active":
    case "running":
      return "delegationRunning";
    case "waiting":
    case "waiting_delegation":
    case "waiting_input":
      return "delegationWaiting";
    case "waiting_approval":
    case "waiting-approval":
    case "blocked":
      return "delegationBlocked";
    case "completed":
    case "succeeded":
      return "delegationCompleted";
    case "failed":
      return "delegationFailed";
    case "stopped":
    case "canceled":
    case "cancelled":
      return "delegationStopped";
    default:
      return "delegationQueued";
  }
}

function DelegationTime({ createdAt }: { createdAt?: number }) {
  if (!createdAt) return null;
  const time = new Date(createdAt);
  if (!Number.isFinite(time.getTime())) return null;
  return (
    <time dateTime={time.toISOString()} className="shrink-0 tabular-nums">
      {delegationTime.format(time)}
    </time>
  );
}

function DelegationDisclosure({
  label,
  panelId,
  expanded,
  onToggle,
}: {
  label: string;
  panelId: string;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <Button
      aria-controls={panelId}
      aria-expanded={expanded}
      aria-label={label}
      onClick={onToggle}
      size="icon"
      title={label}
      type="button"
      variant="plain"
    >
      <ChevronDown
        aria-hidden="true"
        className={cn(
          "duration-quick transition-transform motion-reduce:transition-none",
          expanded && "rotate-180",
        )}
      />
    </Button>
  );
}

function DelegationMessageMarker({
  subject,
  direction,
  personal,
  partner,
  destination,
  sourceAnchorId,
  createdAt,
  state,
  detail,
  executing = false,
}: {
  subject: ConversationSubject;
  direction: "incoming" | "outgoing";
  personal: boolean;
  partner?: DelegationPartner;
  destination?: ConversationDestination;
  sourceAnchorId?: string;
  createdAt?: number;
  state?: string;
  detail?: ReactNode;
  executing?: boolean;
}) {
  const { t } = useTranslation("chat");
  const client = useQueryClient();
  const panelOwner = chatPanelOwnerFromState(useLocation().state);
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const name = partner?.name ?? t("wakerFallback");
  const activity = executing ? "working" : undefined;
  const incoming = direction === "incoming";
  const receipt = personal && incoming;
  const workChatId = destination?.workChatId;
  const sourceLabel = t(
    receipt
      ? workChatId
        ? "partnerMessageOpenSource"
        : "partnerMessageOpenMain"
      : "team.openDelegationChat",
    { name },
  );
  const source = destination && (
    <TeamPartnerButton
      name={name}
      avatar={partner?.avatar}
      identityReady={Boolean(partner)}
      activity={activity}
      linkAvatarOnly={receipt}
      to={mainConversationHref(destination)}
      linkState={
        workChatId
          ? withChatPanelOwner(
              undefined,
              panelOwner === undefined
                ? conversationAddress(subject)
                : panelOwner,
            )
          : undefined
      }
      sourceAnchorId={workChatId ? sourceAnchorId : undefined}
      onClick={
        workChatId
          ? (event) => {
              if (
                event.defaultPrevented ||
                event.button !== 0 ||
                event.altKey ||
                event.ctrlKey ||
                event.metaKey ||
                event.shiftKey
              )
                return;
              const options = sourceHistoryOptions(
                conversationSubject(destination),
                workChatId,
                destination.publicationId,
              );
              // 冷点击在路由提交前启动授权读取，目标页复用同一个进行中的请求。
              if (!client.getQueryData(options.queryKey))
                void client.prefetchInfiniteQuery({ ...options, retry: false });
            }
          : undefined
      }
      aria-label={sourceLabel}
      title={receipt ? sourceLabel : undefined}
    />
  );
  const identity = source ?? (
    <TeamPartnerIdentity
      name={name}
      avatar={partner?.avatar}
      identityReady={Boolean(partner)}
      activity={activity}
    />
  );
  return (
    <div className="min-w-0">
      <ChatTimelineMarker
        className={direction === "outgoing" ? "my-0" : undefined}
      >
        {receipt ? (
          <Trans
            t={t}
            i18nKey="partnerMessageReceived"
            components={{ partner: identity }}
          />
        ) : (
          <>
            <span>
              {t(
                incoming
                  ? "delegationFrom"
                  : personal
                    ? "partnerMessageSent"
                    : "delegationSent",
              )}
            </span>
            {identity}
          </>
        )}
        <DelegationTime createdAt={createdAt} />
        {state && (
          <span
            aria-live="polite"
            className={cn(
              "shrink-0",
              (state === "failed" || state === "replyFailed") &&
                "text-status-danger-content",
            )}
          >
            {t(
              state === "replyFailed"
                ? "partnerReplyFailed"
                : stateLabel(state),
            )}
          </span>
        )}
        {!incoming && detail && (
          <DelegationDisclosure
            panelId={panelId}
            expanded={expanded}
            label={t(
              personal
                ? expanded
                  ? "partnerMessageHideSent"
                  : "partnerMessageShowSent"
                : expanded
                  ? "delegationHideText"
                  : "delegationShowText",
              { name },
            )}
            onToggle={() => setExpanded((current) => !current)}
          />
        )}
      </ChatTimelineMarker>
      {!incoming && detail && (
        <div
          hidden={!expanded}
          id={panelId}
          className="type-body mx-auto w-full max-w-xl min-w-0 px-6 pt-1 pb-2"
        >
          {expanded && detail}
        </div>
      )}
    </div>
  );
}

function DelegationText({ children }: { children: string }) {
  return (
    <p className="text-content-primary bg-surface-subtle rounded-lg px-4 py-3 text-start wrap-anywhere whitespace-pre-wrap">
      {children}
    </p>
  );
}

/** 两侧都只定位对方公开的对应消息，发件正文已随时间线加载。 */
export function PartnerInboxMarker({
  executing,
  subject,
  row,
  partner,
}: {
  subject: ConversationSubject;
  row: PublicMessage;
  executing?: boolean;
  partner?: DelegationPartner;
}) {
  const id = row.partnerWakerId ?? partnerReplyAuthorId(subject, row);
  if (!id) return null;
  const sent = row.role === "partnerSent";
  return (
    <DelegationMessageMarker
      subject={subject}
      direction={sent ? "outgoing" : "incoming"}
      personal
      partner={partner}
      destination={{ kind: "waker", id, messageId: row.partnerMessageId }}
      executing={sent && executing}
      state={sent && row.failureCode ? "replyFailed" : undefined}
      createdAt={row.createdAt}
      detail={
        sent && row.content && <DelegationText>{row.content}</DelegationText>
      }
    />
  );
}

function DelegationRequestBody({
  subject,
  ticketId,
  preview,
  active,
}: {
  subject: ConversationSubject;
  ticketId: string;
  preview?: string;
  active: boolean;
}) {
  const detail = useWorkTicketActivity(
    subject.subjectType,
    subject.subjectId,
    active,
    { conversationId: subject.conversationId, ticketId },
  );
  const entry = conversationAccessError(undefined, detail.error)
    ? undefined
    : detail.data?.find((row) => row.ticketId === ticketId);
  const content = entry?.content || preview;
  return (
    <div className="space-y-2" aria-busy={detail.isFetching || undefined}>
      {content && <DelegationText>{content}</DelegationText>}
      {active && detail.isError && (
        <QueryRefreshError
          error={detail.error}
          pending={detail.isFetching}
          onRetry={() => void detail.refetch()}
        />
      )}
    </div>
  );
}

function delegationDestination(
  item: WorkTicketActivity,
): ConversationDestination | undefined {
  const kind = item.workSubjectType;
  if (kind === "waker" && item.workSubjectId)
    return { kind, id: item.workSubjectId };
  return item.workChatId && item.workSubjectId && kind === "team"
    ? {
        kind,
        id: item.workSubjectId,
        conversationId: item.workConversationId,
        workChatId: item.workChatId,
      }
    : undefined;
}

function SentDelegation({
  item,
  partner,
  subject,
  active,
}: {
  item: WorkTicketActivity;
  partner?: DelegationPartner;
  subject: ConversationSubject;
  active: boolean;
}) {
  const destination = delegationDestination(item);
  const personal = subject.subjectType === "waker";
  const detail =
    destination && item.workChatId && item.ticketId ? (
      <DelegationRequestBody
        subject={subject}
        ticketId={item.ticketId}
        preview={item.title ?? ""}
        active={active}
      />
    ) : item.title ? (
      <DelegationText>{item.title}</DelegationText>
    ) : undefined;
  return (
    <DelegationMessageMarker
      subject={subject}
      direction="outgoing"
      personal={personal}
      partner={partner}
      destination={destination}
      sourceAnchorId={item.ticketId ? `sent:${item.ticketId}` : undefined}
      createdAt={item.createdAt}
      state={personal && item.replyId ? undefined : item.state}
      detail={detail}
      executing={personal && item.state === "running"}
    />
  );
}

export function ReceivedDelegation({
  item,
  sender,
  message,
  subject,
}: {
  item: WorkTicketActivity;
  sender?: DelegationPartner;
  message: BotChatMessage;
  subject: ConversationSubject;
}) {
  const destination: ConversationDestination | undefined =
    item.senderWakerId &&
    item.sourceSubjectId === item.senderWakerId &&
    item.sourceSubjectType === "waker" &&
    item.sourceMessageId
      ? {
          kind: "waker",
          id: item.senderWakerId,
          messageId: item.sourceMessageId,
        }
      : undefined;
  return (
    <DelegationMessageMarker
      subject={subject}
      direction="incoming"
      personal={subject.subjectType === "waker"}
      partner={sender}
      destination={destination}
      createdAt={item.createdAt ?? message.createdAt}
    />
  );
}

function PartnerMessageReceipt({
  subject,
  partner,
  destination,
  replyId,
  createdAt,
}: {
  subject: ConversationSubject;
  partner?: DelegationPartner;
  destination?: ConversationDestination;
  replyId?: string;
  createdAt?: number;
}) {
  return (
    <DelegationMessageMarker
      subject={subject}
      direction="incoming"
      personal
      partner={partner}
      destination={destination}
      sourceAnchorId={replyId ? `reply:${replyId}` : undefined}
      createdAt={createdAt}
    />
  );
}

export function PublishedPartnerMessageReceipt({
  subject,
  row,
  partner,
}: {
  subject: ConversationSubject;
  row: PublicMessage;
  partner?: DelegationPartner;
}) {
  if (partnerReplyAuthorId(subject, row))
    return <PartnerInboxMarker subject={subject} row={row} partner={partner} />;
  const destination: ConversationDestination | undefined =
    row.sourceChatId && row.id
      ? {
          ...conversationAddress(subject),
          workChatId: row.sourceChatId,
          publicationId: row.id,
        }
      : undefined;
  return (
    <PartnerMessageReceipt
      subject={subject}
      partner={partner}
      destination={destination}
      replyId={row.id}
      createdAt={row.createdAt}
    />
  );
}

export function partnerRepliesByMessage({
  entries,
  subject,
  partners,
  profiles,
  rows,
}: {
  entries: ReadonlyMap<string, readonly WorkTicketActivity[]>;
  subject: ConversationSubject;
  partners: ReadonlyMap<string, DelegationPartner>;
  profiles: ReadonlyMap<string, DelegationPartner | undefined>;
  rows: ReturnType<typeof mainConversationMessageGroups>["rows"];
}): ReadonlyMap<string, ChatTimelineEvent[]> {
  const byMessage = new Map<string, ChatTimelineEvent[]>();
  if (subject.subjectType !== "waker") return byMessage;
  const published = new Map(rows.map(({ row }) => [row.id, row]));
  const events: (ChatTimelineEvent & { afterMessageId: string })[] = [];
  const anchors = new Map<string, string>();
  for (const [anchor, items] of entries) {
    if (published.get(anchor)?.role !== "user") continue;
    for (const item of items) {
      const { ticketId, replyId, replyAt, executorWakerId } = item;
      if (!ticketId || !replyId || !replyAt || anchors.has(replyId)) continue;
      anchors.set(replyId, anchor);
      if (published.has(replyId)) continue;
      events.push({
        id: `partner-reply:${replyId}`,
        createdAt: replyAt,
        afterMessageId: anchor,
        content: (
          <PartnerMessageReceipt
            subject={subject}
            partner={partners.get(executorWakerId ?? "")}
            destination={delegationDestination(item)}
            replyId={replyId}
            createdAt={replyAt}
          />
        ),
      });
    }
  }
  let groupEnd: string | undefined;
  let nextContinues = false;
  for (const { row, replyTo, continued, timeDivider } of rows.toReversed()) {
    if (!row.id || (row.role !== "user" && row.role !== "assistant")) continue;
    if (!groupEnd || !nextContinues) groupEnd = row.id;
    nextContinues = continued && !timeDivider;
    const author = partnerReplyAuthorId(subject, row);
    // 主会话直接收到的回信与收件行一起渲染，跨页时也跟随这条回信。
    if (!author || row.partnerMessageId) continue;
    const origin = published.get(replyTo);
    // 旧回件可以引用独立派工行，发件仍跟随最初的用户消息。
    const input =
      origin?.role === "assignment"
        ? published.get(origin.replyToMessageId)
        : origin;
    const inputId = input?.role === "user" ? input.id : undefined;
    events.push({
      id: `partner-reply:${row.id}`,
      createdAt: row.createdAt ?? 0,
      // 原发件未加载时，收件行跟随完整的历史答复组。
      afterMessageId: anchors.get(row.id) ?? inputId ?? groupEnd,
      content: (
        <PublishedPartnerMessageReceipt
          subject={subject}
          row={row}
          partner={profiles.get(author)}
        />
      ),
    });
  }
  events.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  for (const event of events) {
    const group = byMessage.get(event.afterMessageId);
    if (group) group.push(event);
    else byMessage.set(event.afterMessageId, [event]);
  }
  return byMessage;
}

export const MainConversationDelegations = memo(
  function MainConversationDelegations({
    entries,
    partners,
    subject,
    active,
  }: {
    entries: readonly WorkTicketActivity[];
    partners?: ReadonlyMap<string, DelegationPartner>;
    subject: ConversationSubject;
    active: boolean;
  }) {
    const { t } = useTranslation("chat");
    const [expanded, setExpanded] = useState(false);
    const panelId = useId();
    const renderItem = (item: WorkTicketActivity) => (
      <SentDelegation
        key={item.ticketId}
        item={item}
        partner={partners?.get(item.executorWakerId ?? "")}
        subject={subject}
        active={active}
      />
    );
    const first = entries[0];
    if (!first) return null;
    if (entries.length === 1) return renderItem(first);
    const sorted = entries.toSorted(
      (left, right) => (left.createdAt ?? 0) - (right.createdAt ?? 0),
    );
    const partnerId = first.executorWakerId;
    const commonPartner =
      partnerId && entries.every((item) => item.executorWakerId === partnerId)
        ? partners?.get(partnerId)
        : undefined;
    const count = sorted.length;
    const personal = subject.subjectType === "waker";
    return (
      <div className="min-w-0">
        <ChatTimelineMarker className="my-0">
          <span>
            {t(personal ? "partnerMessageGroup" : "delegationGroup", { count })}
          </span>
          {commonPartner?.name && partnerId && (
            <TeamPartnerButton
              name={commonPartner.name}
              avatar={commonPartner.avatar}
              to={mainConversationHref({ kind: "waker", id: partnerId })}
              aria-label={t("team.openDelegationChat", {
                name: commonPartner.name,
              })}
            />
          )}
          <DelegationTime createdAt={sorted.at(-1)?.createdAt} />
          <DelegationDisclosure
            expanded={expanded}
            label={t(
              personal
                ? expanded
                  ? "partnerMessageHideGroup"
                  : "partnerMessageShowGroup"
                : expanded
                  ? "delegationHideGroup"
                  : "delegationShowGroup",
            )}
            onToggle={() => setExpanded((current) => !current)}
            panelId={panelId}
          />
        </ChatTimelineMarker>
        <div id={panelId} hidden={!expanded}>
          {expanded && sorted.map(renderItem)}
        </div>
      </div>
    );
  },
);
