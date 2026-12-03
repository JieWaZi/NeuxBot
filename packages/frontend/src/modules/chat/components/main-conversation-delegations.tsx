import { ChevronDown } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useId, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { listWakersOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { localizedDateTimeFormat } from "@/shared/i18n/format";
import { cn } from "@/shared/lib/cn";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import { QueryRefreshError } from "@/shared/ui/query-state";
import type { ConversationSubject } from "../api/main-conversation";
import {
  useWorkTicketActivity,
  type WorkTicketActivity,
} from "../api/work-ticket-activity";
import type { BotChatMessage } from "../runtime/chat-projection";
import { ChatTimelineMarker } from "./chat-timeline-marker";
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
  });
  return new Map(
    (wakers.data?.resources ?? []).flatMap(({ id, name, avatar }) =>
      id ? [[id, { name, avatar }] as const] : [],
    ),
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
  direction,
  partner,
  href,
  createdAt,
  state,
  detail,
}: {
  direction: "incoming" | "outgoing";
  partner?: DelegationPartner;
  href?: string;
  createdAt?: number;
  state?: string;
  detail?: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  const panelId = useId();
  const name = partner?.name ?? t("wakerFallback");
  return (
    <div className="min-w-0">
      <ChatTimelineMarker
        className={direction === "outgoing" ? "my-0" : undefined}
      >
        <span>
          {t(direction === "outgoing" ? "delegationSent" : "delegationFrom")}
        </span>
        {href ? (
          <TeamPartnerButton
            name={name}
            avatar={partner?.avatar}
            to={href}
            aria-label={t("team.openDelegationChat", { name })}
          />
        ) : (
          <TeamPartnerIdentity name={name} avatar={partner?.avatar} />
        )}
        <DelegationTime createdAt={createdAt} />
        {state && (
          <span
            aria-live="polite"
            className={cn(
              "shrink-0",
              state === "failed" && "text-status-danger-content",
            )}
          >
            {t(stateLabel(state))}
          </span>
        )}
        {detail && (
          <DelegationDisclosure
            panelId={panelId}
            expanded={expanded}
            label={t(expanded ? "delegationHideText" : "delegationShowText", {
              name,
            })}
            onToggle={() => setExpanded((current) => !current)}
          />
        )}
      </ChatTimelineMarker>
      {detail && (
        <div hidden={!expanded} id={panelId} className="px-6 pb-2">
          {expanded && detail}
        </div>
      )}
    </div>
  );
}

function DelegationText({ children }: { children: string }) {
  return (
    <p className="type-body text-content-primary bg-surface-panel mx-auto w-fit max-w-full rounded-lg px-3 py-2 wrap-anywhere whitespace-pre-wrap">
      {children}
    </p>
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
  preview: string;
  active: boolean;
}) {
  const detail = useWorkTicketActivity(
    subject.subjectType,
    subject.subjectId,
    active,
    { conversationId: subject.conversationId, ticketId },
  );
  const text = detail.data?.find(
    (entry) => entry.ticketId === ticketId,
  )?.content;
  const content = text || preview;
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
  const kind = item.workSubjectType;
  const href =
    item.workChatId &&
    item.workSubjectId &&
    (kind === "waker" || kind === "team")
      ? mainConversationHref({
          kind,
          id: item.workSubjectId,
          conversationId: item.workConversationId,
          workChatId: item.workChatId,
        })
      : undefined;
  const detail =
    href && item.ticketId ? (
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
      direction="outgoing"
      partner={partner}
      href={href}
      createdAt={item.createdAt}
      state={item.state}
      detail={detail}
    />
  );
}

export function ReceivedDelegation({
  item,
  sender,
  message,
}: {
  item: WorkTicketActivity;
  sender?: DelegationPartner;
  message: BotChatMessage;
}) {
  const href =
    item.senderWakerId &&
    item.sourceSubjectId === item.senderWakerId &&
    item.sourceSubjectType === "waker" &&
    item.sourceMessageId
      ? mainConversationHref({
          kind: "waker",
          id: item.senderWakerId,
          messageId: item.sourceMessageId,
        })
      : undefined;
  return (
    <DelegationMessageMarker
      direction="incoming"
      partner={sender}
      href={href}
      createdAt={item.createdAt ?? message.createdAt}
    />
  );
}

export function MainConversationDelegations({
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
  return (
    <div className="min-w-0">
      <ChatTimelineMarker className="my-0">
        <span>{t("delegationGroup", { count })}</span>
        {commonPartner?.name && (
          <TeamPartnerIdentity
            name={commonPartner.name}
            avatar={commonPartner.avatar}
          />
        )}
        <DelegationTime createdAt={sorted.at(-1)?.createdAt} />
        <DelegationDisclosure
          expanded={expanded}
          label={t(expanded ? "delegationHideGroup" : "delegationShowGroup")}
          onToggle={() => setExpanded((current) => !current)}
          panelId={panelId}
        />
      </ChatTimelineMarker>
      <div id={panelId} hidden={!expanded}>
        {expanded && sorted.map(renderItem)}
      </div>
    </div>
  );
}
