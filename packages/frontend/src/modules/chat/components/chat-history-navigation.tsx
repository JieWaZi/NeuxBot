import {
  ConversationAttentionMark,
  ConversationUnreadDot,
  conversationAttentionMark,
  type ConversationMark,
} from "@/shared/ui/conversation-attention";
import { HoverListFill } from "@/shared/ui/hover-list-fill";
import {
  CircleAlert,
  CircleMinus,
  Clock3,
  Hourglass,
  MessageCircleQuestionMark,
  MessagesSquare,
  MoreHorizontal,
  Pencil,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import {
  createContext,
  createElement,
  useId,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import type { TFunction } from "i18next";
import { Link } from "react-router-dom";
import { useChatProtection } from "@/shared/api/chat-protection";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { cn } from "@/shared/lib/cn";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { buttonVariants } from "@/shared/ui/button";
import {
  ConversationTimestamp,
  RelativeConversationTimestamp,
} from "@/shared/ui/conversation-timestamp";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

export const ChatHistoryContentContext = createContext<ReactNode>(null);
const chatHistoryMenuTriggerClass = cn(
  buttonVariants({ size: "icon-sm", variant: "ghost" }),
  "col-start-1 row-start-1 opacity-0 transition-colors group-hover/chat:opacity-100 group-has-[:focus-visible]/chat:opacity-100 hover:bg-transparent data-[state=open]:bg-transparent data-[state=open]:opacity-100",
);
const chatHistoryMenuIcon = <MoreHorizontal aria-hidden="true" />;

export function ChatHistoryPanelSurface({ children }: { children: ReactNode }) {
  return (
    <div
      className="hover-list scrollbar-hidden flex h-full min-h-0 flex-col overflow-y-auto overscroll-contain p-2"
      data-chat-history-list
    >
      <HoverListFill />
      {children}
    </div>
  );
}

const historyStatusIcons = new Map(
  Object.entries({
    active: Clock3,
    pending: Clock3,
    queued: Clock3,
    waiting: Clock3,
    waiting_delegation: Hourglass,
    waiting_approval: ShieldCheck,
    waiting_input: MessageCircleQuestionMark,
    failed: CircleAlert,
    blocked: CircleAlert,
    stopped: CircleMinus,
    cancelled: CircleMinus,
  }).map(([status, icon]) => [
    status,
    createElement(icon, {
      "aria-hidden": true,
      className: "size-icon-xs",
      strokeWidth: 1.5,
    }),
  ]),
);

function historyStatusIcon(status: string) {
  if (status !== "running" && status !== "completed")
    return historyStatusIcons.get(status);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 14 14"
      className="size-icon-sm"
      fill="currentColor"
    >
      <circle cx="7" cy="7" r="3.5" />
      {status === "running" && (
        <path
          d="M7 1.5A5.5 5.5 0 0 1 12.5 7"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          opacity="0.55"
        />
      )}
    </svg>
  );
}

export function chatHistoryStatusColor(status: string) {
  if (status === "running") return "text-status-info-content";
  if (status === "completed") return "text-status-success-content";
  if (status.startsWith("waiting")) return "text-status-warning-content";
  if (status === "failed" || status === "blocked")
    return "text-status-danger-content";
  return "text-content-muted";
}

function ChatHistoryRowStatus({
  status,
  mark,
  t,
}: {
  status: string;
  mark?: ConversationMark;
  t: TFunction<"common">;
}) {
  const request = mark?.kind === "action" ? mark.request : undefined;
  if (
    mark?.kind === "action" &&
    request !== "input" &&
    request !== "approval"
  ) {
    return <ConversationAttentionMark mark={mark} />;
  }
  const state = request ? `waiting_${request}` : status;
  const icon = historyStatusIcon(state);
  if (!icon) return null;
  const label = request
    ? t(`partnerNavigation.request.${request}`)
    : t(`partnerNavigation.sidebarWorkStates.${state}`, {
        defaultValue: state,
      });
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-conversation-attention={request ? "action" : undefined}
      data-history-status={request ? undefined : state}
      className={cn(
        "size-icon-sm duration-quick grid shrink-0 place-items-center motion-safe:transition-colors",
        chatHistoryStatusColor(state),
        state === "running" && "motion-safe:animate-spin",
      )}
    >
      {icon}
    </span>
  );
}

type ProtectionChoice = { chatId: string; wakerId: string; protected: boolean };

function ChatProtectionMenuItem({
  choice,
  onDone,
}: {
  choice: ProtectionChoice;
  onDone: () => void;
}) {
  const { t } = useTranslation("storage");
  const mutation = useChatProtection();
  return (
    <>
      <DropdownMenuItem
        disabled={mutation.isPending}
        onSelect={(event) => {
          event.preventDefault();
          mutation.mutate(
            { ...choice, protected: !choice.protected },
            { onSuccess: onDone },
          );
        }}
      >
        <ShieldCheck />
        {t(choice.protected ? "unprotect" : "protect")}
      </DropdownMenuItem>
      {mutation.isError ? (
        <p role="alert" className="type-ui text-danger px-2 py-1">
          {localApiErrorMessage(mutation.error, t("actionFailed"))}
        </p>
      ) : null}
    </>
  );
}

export function ChatHistoryNavigationRow({
  active,
  title,
  status,
  runtimeId,
  modelId,
  avatar,
  nativeChat,
  description,
  timestamp,
  requestKinds,
  unreadCount,
  href,
  resolvedHref,
  onOpen,
  onPrefetch,
  onAction,
  allowRename = true,
  metadata,
  extraMenu,
  protection,
  variant = "default",
  ledgerVisible = false,
}: {
  active: boolean;
  title: string;
  status: string;
  runtimeId?: string;
  modelId?: string;
  avatar?: ReactNode;
  nativeChat?: boolean;
  description?: string;
  timestamp?: number;
  requestKinds?: readonly string[];
  unreadCount?: number;
  href?: string;
  /** 调用方已通过当前路由生成地址，并使用 onOpen 处理站内导航。 */
  resolvedHref?: string;
  onOpen?: (event: MouseEvent<HTMLElement>) => void;
  onPrefetch?: () => void;
  onAction?: (mode: "rename" | "delete") => void;
  allowRename?: boolean;
  metadata?: ReactNode;
  protection?: ProtectionChoice;
  extraMenu?: (open: boolean) => ReactNode;
  variant?: "default" | "task" | "ledger";
  ledgerVisible?: boolean;
}) {
  const { t } = useTranslation("common");
  const [menuOpen, setMenuOpen] = useState(false);
  const titleId = useId();
  const timeId = useId();
  const descriptionId = useId();
  const model = modelId?.trim();
  const runtime = runtimeId?.trim();
  const runtimeLabel = runtime
    ? runtimeDisplayName({ id: runtime })
    : undefined;
  const modelLabel = model || runtimeLabel;
  const ledger = variant === "ledger";
  const task = variant === "task";
  const mark = conversationAttentionMark({
    requestKinds,
    unread: unreadCount,
  });
  const unread = mark?.kind === "unread" ? mark : undefined;
  const unreadLabel =
    task && unread ? t("partnerNavigation.unread") : undefined;
  const trailingUnread = task ? undefined : unread;
  const statusLabel = ledger
    ? t(`partnerNavigation.sidebarWorkStates.${status}`, {
        defaultValue: status,
      })
    : undefined;
  const accessibleDescription = [
    statusLabel,
    unreadLabel,
    description,
    avatar && model ? runtimeLabel : undefined,
    modelLabel,
  ]
    .filter(Boolean)
    .join(" · ");
  const leadingIcon = avatar ? (
    <span
      aria-hidden="true"
      className="relative isolate inline-flex shrink-0"
      title={description}
    >
      {avatar}
      {runtime ? (
        <span
          className="bg-surface-raised ring-surface-raised size-icon-md absolute -right-0.5 -bottom-0.5 z-10 grid place-items-center overflow-hidden rounded-full ring-1"
          data-history-runtime={runtime}
          title={modelLabel}
        >
          <RuntimeCliIcon
            runtimeId={runtime}
            size={16}
            className="size-icon-md"
          />
        </span>
      ) : null}
    </span>
  ) : ledger ? (
    <ChatHistoryRowStatus status={status} t={t} />
  ) : modelLabel || task ? (
    <span
      aria-hidden="true"
      className="grid shrink-0 place-items-center"
      title={modelLabel}
    >
      {modelLabel ? (
        <RuntimeCliIcon
          runtimeId={runtime}
          resolveProfile={nativeChat}
          size={nativeChat ? 24 : task ? 16 : 14}
          className={
            nativeChat ? "size-icon-xl" : task ? "size-icon-md" : "size-icon-sm"
          }
        />
      ) : (
        <MessagesSquare
          className="size-icon-md text-content-muted"
          strokeWidth={1.5}
        />
      )}
    </span>
  ) : null;
  const contents = (
    <>
      {task ? (
        <span className="size-avatar-sm relative isolate grid shrink-0 place-items-center">
          {leadingIcon}
          <span className="bg-surface-raised size-icon-sm absolute -top-0.5 -left-0.5 z-10 grid place-items-center rounded-full empty:hidden">
            {unreadLabel && status === "idle" ? (
              <ConversationUnreadDot
                label={unreadLabel}
                className="bg-status-info-content"
              />
            ) : (
              <ChatHistoryRowStatus status={status} mark={mark} t={t} />
            )}
          </span>
        </span>
      ) : (
        leadingIcon
      )}
      <span
        id={ledger || timestamp ? titleId : undefined}
        className={cn(
          "min-w-0 flex-1",
          ledger
            ? "type-ui overflow-hidden [mask-image:linear-gradient(to_right,black_calc(100%_-_0.375rem),transparent)] pr-1.5 font-medium whitespace-nowrap"
            : "truncate",
          active && "font-medium",
        )}
      >
        {title}
      </span>
      {ledger && timestamp ? (
        <RelativeConversationTimestamp
          id={timeId}
          value={timestamp}
          visible={ledgerVisible}
        />
      ) : null}
      {variant === "default" && (
        <ChatHistoryRowStatus status={status} mark={mark} t={t} />
      )}
      {metadata || trailingUnread ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <ConversationAttentionMark mark={trailingUnread} />
          {metadata}
        </span>
      ) : null}
      {timestamp && accessibleDescription ? (
        <span id={descriptionId} className="sr-only">
          {accessibleDescription}
        </span>
      ) : null}
    </>
  );
  const details = ledger
    ? [description, modelLabel].filter(Boolean).join(" · ")
    : description;
  const props = {
    onClick: onOpen,
    onFocus: onPrefetch,
    onMouseEnter: onPrefetch,
    title: details ? `${title}\n${details}` : title,
    "aria-current": active ? ("page" as const) : undefined,
    "aria-labelledby": ledger || timestamp ? titleId : undefined,
    "aria-describedby": timestamp
      ? accessibleDescription
        ? `${descriptionId} ${timeId}`
        : timeId
      : undefined,
    "aria-description":
      !timestamp && accessibleDescription ? accessibleDescription : undefined,
    className: cn(
      "focus-visible:ring-ring type-label flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
      ledger
        ? "h-control-sm gap-1.5 px-1 py-0"
        : task
          ? "min-h-control-md"
          : "min-h-row-compact",
    ),
  };
  return (
    <div
      data-hover-row={
        !ledger && (resolvedHref || href || onOpen) ? "" : undefined
      }
      className={cn(
        "group/chat grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center rounded-md pr-0.5",
        ledger
          ? active
            ? "text-link"
            : (resolvedHref || href || onOpen) &&
              "text-content-secondary hover:text-link focus-within:text-link"
          : active
            ? "bg-action-quiet-pressed text-foreground"
            : (resolvedHref || href || onOpen) && "hover:bg-action-quiet-hover",
        "duration-quick transition-colors motion-reduce:transition-none",
      )}
      onContextMenu={
        onAction &&
        ((event) => {
          event.preventDefault();
          setMenuOpen(true);
        })
      }
    >
      {resolvedHref ? (
        <a href={resolvedHref} {...props}>
          {contents}
        </a>
      ) : href ? (
        <Link to={href} {...props}>
          {contents}
        </Link>
      ) : onOpen ? (
        <button type="button" {...props}>
          {contents}
        </button>
      ) : (
        <div
          className={props.className}
          title={props.title}
          aria-description={props["aria-description"]}
        >
          {contents}
        </div>
      )}
      {(!ledger && timestamp) || onAction ? (
        <div className="grid items-center justify-items-end">
          {!ledger && timestamp ? (
            <span
              className={cn(
                "col-start-1 row-start-1 px-1.5",
                onAction &&
                  "pointer-events-none group-hover/chat:opacity-0 group-has-[:focus-visible]/chat:opacity-0",
                menuOpen && "opacity-0",
              )}
            >
              <ConversationTimestamp id={timeId} value={timestamp} />
            </span>
          ) : null}
          {onAction && (
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger
                className={chatHistoryMenuTriggerClass}
                aria-label={t("partnerNavigation.chatMenu", { title })}
              >
                {chatHistoryMenuIcon}
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <ChatHistoryRowMenuActions
                  open={menuOpen}
                  extraMenu={extraMenu}
                  protection={protection}
                  allowRename={allowRename}
                  onAction={onAction}
                  onClose={() => setMenuOpen(false)}
                  t={t}
                />
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ) : null}
    </div>
  );
}

function ChatHistoryRowMenuActions({
  open,
  extraMenu,
  protection,
  allowRename,
  onAction,
  onClose,
  t,
}: {
  open: boolean;
  extraMenu?: (open: boolean) => ReactNode;
  protection?: ProtectionChoice;
  allowRename: boolean;
  onAction: (mode: "rename" | "delete") => void;
  onClose: () => void;
  t: TFunction<"common">;
}) {
  return (
    <>
      {extraMenu?.(open)}
      {protection && open ? (
        <ChatProtectionMenuItem choice={protection} onDone={onClose} />
      ) : null}
      {allowRename ? (
        <DropdownMenuItem onSelect={() => onAction("rename")}>
          <Pencil />
          {t("partnerNavigation.renameChat")}
        </DropdownMenuItem>
      ) : null}
      <DropdownMenuItem
        variant="destructive"
        onSelect={() => onAction("delete")}
      >
        <Trash2 />
        {t("partnerNavigation.deleteChat")}
      </DropdownMenuItem>
    </>
  );
}
