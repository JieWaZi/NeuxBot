import { ChevronDown } from "lucide-react";
import {
  createContext,
  useContext,
  useId,
  useMemo,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import { ChatHistoryNavigationRow } from "@/modules/chat";
import {
  useWorkTicketActivity,
  type WorkTicketActivity,
} from "@/modules/chat/api/work-ticket-activity";
import { cn } from "@/shared/lib/cn";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { Button } from "@/shared/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { SidebarWorkLayout } from "./sidebar-work-motion";

const visibleWorkStates = new Set([
  "running",
  "waiting_approval",
  "waiting_input",
]);
const emptyActivity: WorkTicketActivity[] = [];

export const SidebarWorkScope = createContext<{
  active: boolean;
  captureLayout: () => (() => void) | undefined;
} | null>(null);

export function sidebarOwnsWork(
  row: WorkTicketActivity,
  kind: "waker" | "team",
  id: string,
) {
  if (!row.parentTicketId) return true;
  if (row.workSubjectId)
    return row.workSubjectType === kind && row.workSubjectId === id;
  return kind === "waker" && row.received && row.executorWakerId === id;
}

export function sidebarWorkHref(row: WorkTicketActivity) {
  const owner = row.workSubjectType;
  if (
    row.workChatId &&
    row.workSubjectId &&
    (owner === "waker" || owner === "team")
  ) {
    return mainConversationHref({
      kind: owner,
      id: row.workSubjectId,
      conversationId: row.workConversationId,
      workChatId: row.workChatId,
    });
  }
  const source = row.sourceSubjectType;
  if (
    !row.parentTicketId &&
    row.sourceMessageId &&
    row.sourceSubjectId &&
    (source === "waker" || source === "team")
  ) {
    return mainConversationHref({
      kind: source,
      id: row.sourceSubjectId,
      conversationId: row.sourceConversationId,
      messageId: row.sourceMessageId,
    });
  }
}

/** 地址变化只更新工单行的选中态。 */
function SidebarWorkNavigationRow(
  props: Omit<ComponentProps<typeof ChatHistoryNavigationRow>, "active">,
) {
  const { pathname, search } = useLocation();
  return (
    <ChatHistoryNavigationRow
      {...props}
      active={props.href === pathname + search}
    />
  );
}

export function SidebarWorkTree({
  kind,
  id,
  active: ownerActive = true,
  captureLayout,
  renderOwner,
  search = "",
  sourceName,
}: {
  kind: "waker" | "team";
  id: string;
  active?: boolean;
  captureLayout?: () => (() => void) | undefined;
  renderOwner?: (disclosure: ReactElement | null) => ReactElement;
  search?: string;
  sourceName?: (key: string) => string | undefined;
}) {
  const { t } = useTranslation("common");
  const scope = useContext(SidebarWorkScope);
  const active = ownerActive && (scope?.active ?? true);
  const { data = emptyActivity } = useWorkTicketActivity(kind, id, active, {
    sidebar: true,
  });
  const [collapsedTickets, setCollapsedTickets] =
    useState<ReadonlySet<string>>();
  const treeId = useId();
  const needle = search.trim().toLocaleLowerCase();
  const includesSearch = (value?: string) =>
    Boolean(value?.toLocaleLowerCase().includes(needle));
  const requesterName = (row: WorkTicketActivity) =>
    sourceName?.(
      row.parentTicketId && row.senderWakerId
        ? `waker:${row.senderWakerId}`
        : `${row.sourceSubjectType}:${row.sourceSubjectId}`,
    );
  const rows = data
    .filter((row) => {
      if (!row.ticketId || !row.state || !visibleWorkStates.has(row.state))
        return false;
      // 发出的委派由原交办时间线展示，左栏只在实际接收主体下挂一条工作记录。
      if (!sidebarOwnsWork(row, kind, id)) return false;
      return (
        !needle ||
        includesSearch(row.title) ||
        includesSearch(requesterName(row))
      );
    })
    .toSorted(
      (first, second) => (second.createdAt ?? 0) - (first.createdAt ?? 0),
    );
  const ticketIds = rows.flatMap(({ ticketId }) =>
    ticketId ? [ticketId] : [],
  );
  const opened =
    !collapsedTickets || ticketIds.some((id) => !collapsedTickets.has(id));
  if (collapsedTickets && opened) setCollapsedTickets(undefined);
  const showRows = !renderOwner || (opened && rows.length > 0);
  const animateEntry = renderOwner && active && showRows;
  const disclosureLabel = t(
    opened
      ? "partnerNavigation.collapseSidebarWork"
      : "partnerNavigation.expandSidebarWork",
  );
  const hasRows = rows.length > 0;
  const idleOwner = useMemo(
    () => (!hasRows ? renderOwner?.(null) : undefined),
    [hasRows, renderOwner],
  );
  if (!hasRows && !renderOwner) return null;
  const disclosure =
    renderOwner && hasRows ? (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={disclosureLabel}
            aria-expanded={opened}
            aria-controls={treeId}
            onClick={() =>
              setCollapsedTickets(opened ? new Set(ticketIds) : undefined)
            }
          >
            <ChevronDown
              aria-hidden="true"
              strokeWidth={1.5}
              className={cn(
                "duration-quick ease-ui transition-transform motion-reduce:transition-none",
                !opened && "-rotate-90",
              )}
            />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{disclosureLabel}</TooltipContent>
      </Tooltip>
    ) : null;
  return (
    <SidebarWorkLayout
      capture={captureLayout ?? scope?.captureLayout}
      visible={active && opened}
      ticketIds={ticketIds}
    >
      {renderOwner && (
        <div data-sidebar-work-motion-row>
          {disclosure ? renderOwner(disclosure) : idleOwner}
        </div>
      )}
      <div
        id={treeId}
        data-state={showRows ? "open" : "closed"}
        aria-hidden={!showRows}
        inert={!showRows}
        className={cn(
          "group/work-list duration-standard ease-ui grid min-w-0 transition-[grid-template-rows,opacity] motion-reduce:transition-none [&[inert]_[data-history-status]]:[animation-play-state:paused]",
          showRows
            ? "grid-rows-[1fr] opacity-100"
            : "grid-rows-[0fr] opacity-0",
        )}
      >
        {/* 展开后允许已有行从列表当前边界外的旧位置滑入。 */}
        <div
          data-sidebar-work-motion-list
          className="min-h-0 overflow-hidden group-data-[state=open]/work-list:overflow-visible motion-safe:transition-[overflow] motion-safe:transition-discrete motion-safe:duration-0 motion-safe:group-data-[state=open]/work-list:delay-(--duration-standard)"
        >
          <ul className={cn("space-y-0.5", renderOwner && "pt-1 pr-1 pl-4")}>
            {rows.map((row) => {
              const href = sidebarWorkHref(row);
              const label = row.title || t("chatNavigation.unnamedChat");
              const requester = row.parentTicketId
                ? requesterName(row)
                : undefined;
              return (
                <li
                  key={row.ticketId}
                  data-sidebar-work-motion-row
                  className={cn(
                    "grid grid-rows-[1fr]",
                    animateEntry &&
                      "duration-standard ease-ui motion-safe:transition-[grid-template-rows] motion-safe:starting:grid-rows-[0fr]",
                  )}
                >
                  <div
                    className={cn(
                      "min-h-0 overflow-hidden",
                      animateEntry &&
                        "duration-standard ease-ui origin-bottom-left motion-safe:transition-[opacity,translate,scale] motion-safe:starting:-translate-x-1 motion-safe:starting:translate-y-1 motion-safe:starting:scale-95 motion-safe:starting:opacity-0",
                    )}
                  >
                    <SidebarWorkNavigationRow
                      title={label}
                      href={href}
                      runtimeId={row.runtimeId}
                      status={row.state ?? "pending"}
                      description={
                        requester
                          ? t("partnerNavigation.sidebarReceived", {
                              name: requester,
                            })
                          : undefined
                      }
                    />
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
    </SidebarWorkLayout>
  );
}
