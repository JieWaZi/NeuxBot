import { AnimatePresence, usePresence } from "motion/react";
import {
  createContext,
  useContext,
  useId,
  useImperativeHandle,
  useEffect,
  useMemo,
  useRef,
  type Ref,
  useState,
  type ComponentProps,
  type ReactElement,
} from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router-dom";
import {
  ChatHistoryNavigationRow,
  chatHistoryStatusColor,
} from "@/modules/chat";
import {
  useWorkTicketActivity,
  type WorkTicketActivity,
} from "@/modules/chat/api/work-ticket-activity";
import type { ChatAttention } from "@/modules/workspaceattention";
import {
  prefersReducedMotion,
  subscribeReducedMotion,
  useReducedMotionPreference,
} from "@/shared/hooks/use-reduced-motion-preference";
import { observeScrollFade } from "@/shared/hooks/use-scroll-fade";
import { useContentVisibility } from "@/shared/lib/content-presentation";
import { chatHref } from "@/shared/lib/chat-navigation";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";
import { cn } from "@/shared/lib/cn";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import { SidebarWorkLayout } from "./sidebar-work-motion";

const completedWindow = 20 * 60_000;
const terminalStates = new Set(["completed", "failed", "cancelled"]);
const activeStates = new Set([
  "queued",
  "pending",
  "waiting_delegation",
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

type LedgerItem = Pick<
  ComponentProps<typeof ChatHistoryNavigationRow>,
  "title" | "status" | "href" | "runtimeId" | "description"
> & {
  id: string;
  roundStartedAt?: number;
  createdAt: number;
  endedAt?: number;
};

function sidebarStatus(state: string) {
  return state === "canceled" ? "cancelled" : state;
}

function observeWorkScroll(list: HTMLUListElement | null) {
  if (!list) return;
  const stop = observeScrollFade(list);
  return () => {
    stop();
    list.removeAttribute("data-scroll-before");
    list.removeAttribute("data-scroll-after");
  };
}

/** 执行结束后不会在保留期结束时再次推送。每组只需在最近一次到期时更新。 */
function useRecentWork(entries: LedgerItem[], active: boolean) {
  const [now, setNow] = useState(Date.now);
  let deadline = Infinity;
  const rows: LedgerItem[] = [];
  for (const row of entries) {
    if (terminalStates.has(row.status)) {
      if (!row.endedAt) continue;
      const expires = row.endedAt + completedWindow;
      if (expires <= now) continue;
      deadline = Math.min(deadline, expires);
    }
    rows.push(row);
  }
  useEffect(() => {
    if (!active || !Number.isFinite(deadline)) return;
    const timer = window.setTimeout(
      () => setNow(Date.now()),
      Math.max(0, deadline - Date.now()),
    );
    return () => window.clearTimeout(timer);
  }, [active, deadline]);
  return rows;
}

type WorkBranch = {
  index: number;
  last: boolean;
  lastRunning: number;
};

const workRowHeight = 28;
const workTrunk = `M2 0V${workRowHeight}`;
const workTrunkEnd = "M2 0V4";
const workBend = "M2 4C2 11 7 14 15 14";
const flowRowMs = 600;
const flowLength = 20;

/** 对角渐变让光头沿主干向下、沿弯道向右。两条路径的投影都接近一行高。 */
function SidebarWorkFlow({
  branch,
  running,
}: {
  branch: WorkBranch;
  running: boolean;
}) {
  const gradient = useRef<SVGLinearGradientElement>(null);
  const id = useId();
  const reduced = useReducedMotionPreference(true);
  const { index, lastRunning } = branch;
  useEffect(() => {
    const node = gradient.current;
    if (!node || reduced) return;
    // 可见区最多四行，额外留一行让光尾收完。共用帧时间，滚动后仍与上行衔接。
    const periodRows = Math.min(5, lastRunning + 2);
    const delay = index % periodRows;
    let previous: number | undefined;
    let frame: number;
    const move = (now: number) => {
      const phase = (now / flowRowMs + periodRows - delay) % periodRows;
      // 光尾离开本行后停止更新 SVG，直到下一轮进入。
      const offset = Math.min(
        workRowHeight,
        phase * workRowHeight - flowLength,
      );
      if (offset !== previous) {
        node.setAttribute("gradientTransform", `translate(0 ${offset})`);
        previous = offset;
      }
      frame = requestAnimationFrame(move);
    };
    frame = requestAnimationFrame(move);
    return () => cancelAnimationFrame(frame);
  }, [index, lastRunning, reduced]);
  if (reduced) return null;
  const trunk = index < lastRunning ? workTrunk : workTrunkEnd;
  return (
    <>
      <defs>
        <linearGradient
          ref={gradient}
          id={id}
          gradientUnits="userSpaceOnUse"
          gradientTransform={`translate(0 -${flowLength})`}
          x1="2"
          y1="0"
          x2={2 + flowLength / 2}
          y2={flowLength / 2}
        >
          <stop offset="0" stopColor="currentColor" stopOpacity="0" />
          <stop offset="0.84" stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path
        data-sidebar-work-flow=""
        d={running ? trunk + workBend : trunk}
        stroke={`url(#${id})`}
        strokeWidth="2"
        strokeLinecap="round"
      />
    </>
  );
}

/** 退出只保留绘制，立即退出布局、键盘导航和既有行位移测量。 */
function SidebarWorkNavigationRow({
  item,
  animate,
  initial,
  branch,
  active,
  ref,
}: {
  item: LedgerItem;
  animate: boolean;
  initial: boolean;
  branch?: WorkBranch;
  active: boolean;
  ref?: Ref<HTMLLIElement | null>;
}) {
  const { pathname, search } = useLocation();
  const [present, remove] = usePresence();
  const node = useRef<HTMLLIElement>(null);
  const visible = useContentVisibility(node, active && present, "viewport");
  const [enter] = useState(animate && !initial);
  useImperativeHandle<HTMLLIElement | null, HTMLLIElement | null>(
    ref,
    () => node.current,
    [],
  );
  useEffect(() => {
    if (present || !remove) return;
    const row = node.current;
    if (
      !animate ||
      !row?.offsetHeight ||
      !row.animate ||
      document.hidden ||
      prefersReducedMotion()
    ) {
      remove();
      return;
    }
    const { duration, ease } = readLayoutMotionTokens("--duration-quick");
    const exit = row.animate(
      [{ opacity: 1 }, { opacity: 0, transform: "translateY(-4px)" }],
      {
        duration: duration * 1000,
        easing: ease ? `cubic-bezier(${ease.join(",")})` : undefined,
        fill: "forwards",
      },
    );
    const finishIfHidden = () => {
      if (document.hidden || prefersReducedMotion()) remove();
    };
    const unsubscribe = subscribeReducedMotion(finishIfHidden);
    document.addEventListener("visibilitychange", finishIfHidden);
    exit.onfinish = remove;
    return () => {
      unsubscribe();
      document.removeEventListener("visibilitychange", finishIfHidden);
      exit.onfinish = null;
      exit.cancel();
    };
  }, [animate, present, remove]);
  const { title, href, status, runtimeId, description } = item;
  const carriesFlow = branch && branch.index <= branch.lastRunning;
  const dot = status === "running" || status === "completed";
  return (
    <li
      ref={node}
      data-sidebar-work-motion-row={present || undefined}
      inert={!present}
      aria-hidden={!present}
      data-sidebar-work-enter={enter || undefined}
      data-sidebar-work-visible={visible}
      className="grid min-w-0 grid-rows-[1fr]"
    >
      <div
        className={cn("relative min-h-0 overflow-hidden", branch && "pl-10")}
      >
        {branch && (
          <svg
            aria-hidden="true"
            data-sidebar-work-branch={branch.last ? "last" : "middle"}
            className={cn(
              "h-control-sm pointer-events-none absolute top-0 left-8 w-5",
              chatHistoryStatusColor(carriesFlow ? "running" : status),
            )}
            viewBox={`0 0 20 ${workRowHeight}`}
            fill="none"
            strokeWidth="1.5"
          >
            {/* 同级工作各自从头像下方分出，末行主干在弯道起点收住。 */}
            <path
              d={branch.last ? workTrunkEnd : workTrunk}
              stroke="currentColor"
              strokeOpacity="0.4"
            />
            <path
              pathLength={1}
              stroke="currentColor"
              strokeLinecap="round"
              strokeOpacity="0.5"
              className={chatHistoryStatusColor(status)}
              d={dot ? workBend : "M2 4C2 10 6 14 12 14"}
            />
            {visible && carriesFlow && (
              <SidebarWorkFlow branch={branch} running={status === "running"} />
            )}
          </svg>
        )}
        <ChatHistoryNavigationRow
          variant="ledger"
          ledgerVisible={visible}
          timestamp={item.endedAt || item.roundStartedAt || undefined}
          title={title}
          href={href}
          runtimeId={runtimeId}
          description={description}
          status={status}
          active={href === pathname + search}
        />
      </div>
    </li>
  );
}

export type SidebarWorkDisclosure = {
  "aria-expanded": boolean;
  "aria-controls": string;
  onClick: () => void;
};

export function SidebarWorkTree({
  kind,
  id,
  active: ownerActive = true,
  chats,
  captureLayout,
  renderOwner,
  search = "",
  sourceName,
}: {
  kind: "waker" | "team";
  id: string;
  active?: boolean;
  chats?: readonly ChatAttention[];
  captureLayout?: () => (() => void) | undefined;
  renderOwner?: (disclosure?: SidebarWorkDisclosure) => ReactElement;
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
  const entries: LedgerItem[] = [];
  const workChats = new Set<string>();
  for (const row of data) {
    if (!row.ticketId || !row.state) continue;
    const status = sidebarStatus(row.state);
    if (!activeStates.has(status) && !terminalStates.has(status)) continue;
    if (!sidebarOwnsWork(row, kind, id)) continue;
    if (row.workChatId) workChats.add(row.workChatId);
    const requester = row.parentTicketId ? requesterName(row) : undefined;
    entries.push({
      id: row.ticketId,
      createdAt: row.createdAt ?? 0,
      roundStartedAt: row.roundStartedAt,
      endedAt: row.completedAt,
      title: row.title || t("chatNavigation.unnamedChat"),
      href: sidebarWorkHref(row),
      runtimeId: row.runtimeId,
      status,
      description: requester
        ? t("partnerNavigation.sidebarReceived", { name: requester })
        : row.parentTicketId
          ? t("partnerNavigation.sidebarDelegated")
          : renderOwner
            ? undefined
            : t("partnerNavigation.sidebarAssigned"),
    });
  }
  for (const chat of chats ?? []) {
    const work = chat.sidebarChat;
    if (kind !== "waker" || !work || !chat.chatId || workChats.has(chat.chatId))
      continue;
    const request =
      chat.requests?.find(({ kind }) => kind === "input") ?? chat.requests?.[0];
    const href = chatHref(chat.chatId, id);
    entries.push({
      id: `chat:${chat.chatId}`,
      createdAt: work.createdAt ?? 0,
      roundStartedAt: work.roundStartedAt,
      endedAt: work.endedAt,
      title: work.name || chat.title || t("chatNavigation.unnamedChat"),
      description: work.automaticRunId
        ? t("partnerNavigation.sidebarAutomatic")
        : undefined,
      runtimeId: work.runtimeId,
      status: work.endedAt
        ? sidebarStatus(chat.lastStatus ?? "completed")
        : request?.kind === "approval"
          ? "waiting_approval"
          : request?.kind === "input"
            ? "waiting_input"
            : chat.activity === "waiting"
              ? "waiting"
              : "running",
      href: request?.requestId
        ? `${href}&request=${encodeURIComponent(request.requestId)}`
        : href,
    });
  }
  const rows = useRecentWork(entries, active)
    .filter(
      (row) =>
        !needle || includesSearch(row.title) || includesSearch(row.description),
    )
    .sort(
      (first, second) =>
        (second.roundStartedAt ?? second.createdAt) -
        (first.roundStartedAt ?? first.createdAt),
    );
  const ticketIds = rows.map((row) => row.id);
  const lastRunning = rows.findLastIndex((row) => row.status === "running");
  const [initialIds] = useState(() => new Set(ticketIds));
  const opened =
    !collapsedTickets || ticketIds.some((id) => !collapsedTickets.has(id));
  if (collapsedTickets && opened) setCollapsedTickets(undefined);
  const showRows = !renderOwner || (opened && rows.length > 0);
  const animateEntry = Boolean(renderOwner && active && showRows);
  const hasRows = rows.length > 0;
  const scrollable = Boolean(renderOwner && rows.length > 4);
  const idleOwner = useMemo(
    () => (!hasRows ? renderOwner?.() : undefined),
    [hasRows, renderOwner],
  );
  if (!hasRows && !renderOwner) return null;
  return (
    <SidebarWorkLayout
      capture={captureLayout ?? scope?.captureLayout}
      visible={active && opened}
      ticketIds={ticketIds}
    >
      {renderOwner && (
        <div data-sidebar-work-motion-row>
          {hasRows
            ? renderOwner({
                "aria-expanded": opened,
                "aria-controls": treeId,
                onClick: () =>
                  setCollapsedTickets(opened ? new Set(ticketIds) : undefined),
              })
            : idleOwner}
        </div>
      )}
      <div
        id={treeId}
        data-state={showRows ? "open" : "closed"}
        aria-hidden={!showRows}
        inert={!showRows}
        data-sidebar-work-panel=""
        className={cn(
          "grid min-w-0",
          opened ? "grid-rows-[1fr]" : "grid-rows-[0fr]",
        )}
      >
        {/* 最后一项退出时保留越界绘制，避免零高度列表裁掉淡出。 */}
        <div
          data-sidebar-work-motion-list
          className={cn("min-h-0", hasRows && "overflow-hidden")}
        >
          <ul
            ref={
              scrollable && active && showRows ? observeWorkScroll : undefined
            }
            className={cn(
              "relative grid min-w-0 auto-rows-max",
              scrollable &&
                "scrollbar-hidden max-h-sidebar-work overflow-y-auto",
            )}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              {rows.map((item, index) => (
                <SidebarWorkNavigationRow
                  key={item.id}
                  item={item}
                  animate={animateEntry}
                  active={active && showRows}
                  initial={initialIds.has(item.id)}
                  branch={
                    renderOwner
                      ? { index, last: index === rows.length - 1, lastRunning }
                      : undefined
                  }
                />
              ))}
            </AnimatePresence>
          </ul>
        </div>
      </div>
    </SidebarWorkLayout>
  );
}
