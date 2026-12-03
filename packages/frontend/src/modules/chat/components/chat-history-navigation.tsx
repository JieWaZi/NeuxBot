import {
  ConversationAttentionMark,
  conversationAttentionMark,
  type ConversationMark,
} from "@/shared/ui/conversation-attention";
import {
  Check,
  CircleAlert,
  CircleMinus,
  Clock3,
  Hourglass,
  LoaderCircle,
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
import { Link } from "react-router-dom";
import { useChatProtection } from "@/shared/api/chat-protection";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import { cn } from "@/shared/lib/cn";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { Button } from "@/shared/ui/button";
import { ConversationTimestamp } from "@/shared/ui/conversation-timestamp";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

export const ChatHistoryContentContext = createContext<ReactNode>(null);

export function ChatHistoryPanelSurface({ children }: { children: ReactNode }) {
  return (
    <div
      className="scrollbar-hidden flex h-full min-h-0 flex-col overflow-y-auto overscroll-contain p-2"
      data-chat-history-list
    >
      {children}
    </div>
  );
}

const historyStatusIcons = new Map(
  Object.entries({
    active: Clock3,
    running: LoaderCircle,
    pending: Clock3,
    queued: Clock3,
    waiting: Clock3,
    waiting_delegation: Hourglass,
    waiting_approval: ShieldCheck,
    waiting_input: MessageCircleQuestionMark,
    failed: CircleAlert,
    blocked: CircleAlert,
    completed: Check,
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

function ChatHistoryRowStatus({
  status,
  mark,
}: {
  status: string;
  mark?: ConversationMark;
}) {
  const { t } = useTranslation("common");
  if (mark?.kind === "action") return <ConversationAttentionMark mark={mark} />;
  const icon = historyStatusIcons.get(status);
  if (!icon) return null;
  const label = t(`partnerNavigation.sidebarWorkStates.${status}`, {
    defaultValue: status,
  });
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-history-status={status}
      className={cn(
        "text-content-muted size-icon-sm grid shrink-0 place-items-center",
        status === "running" &&
          "text-accent-secondary motion-safe:animate-spin",
        (status === "failed" || status === "blocked") &&
          "text-status-danger-content",
        (status === "waiting_approval" || status === "waiting_input") &&
          "text-status-warning-content",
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
  description,
  timestamp,
  requestKinds,
  unreadCount,
  href,
  onOpen,
  onPrefetch,
  onAction,
  allowRename = true,
  metadata,
  extraMenu,
  protection,
  variant = "default",
}: {
  active: boolean;
  title: string;
  status: string;
  runtimeId?: string;
  modelId?: string;
  description?: string;
  timestamp?: number;
  requestKinds?: readonly string[];
  unreadCount?: number;
  href?: string;
  onOpen?: (event: MouseEvent<HTMLElement>) => void;
  onPrefetch?: () => void;
  onAction?: (mode: "rename" | "delete") => void;
  allowRename?: boolean;
  metadata?: ReactNode;
  protection?: ProtectionChoice;
  extraMenu?: (open: boolean) => ReactNode;
  variant?: "default" | "task";
}) {
  const { t } = useTranslation("common");
  const [menuOpen, setMenuOpen] = useState(false);
  const titleId = useId();
  const timeId = useId();
  const descriptionId = useId();
  const model = modelId?.trim();
  const runtime = runtimeId?.trim();
  const modelLabel =
    model || (runtime ? runtimeDisplayName({ id: runtime }) : undefined);
  const accessibleDescription = [description, modelLabel]
    .filter(Boolean)
    .join(" · ");
  const mark = conversationAttentionMark({
    requestKinds,
    unread: unreadCount,
  });
  const contents = (
    <>
      {modelLabel || variant === "task" ? (
        <span
          aria-hidden="true"
          className={cn(
            "grid shrink-0 place-items-center",
            variant === "task" ? "size-icon-md" : "size-icon-sm",
          )}
          title={modelLabel}
        >
          {modelLabel ? (
            <RuntimeCliIcon
              runtimeId={runtime}
              size={variant === "task" ? 16 : 14}
              className={variant === "task" ? "size-icon-md" : "size-icon-sm"}
            />
          ) : (
            <MessagesSquare
              className="size-icon-md text-content-muted"
              strokeWidth={1.5}
            />
          )}
        </span>
      ) : null}
      <span
        id={timestamp ? titleId : undefined}
        className={cn("min-w-0 flex-1 truncate", active && "font-medium")}
      >
        {title}
      </span>
      <ChatHistoryRowStatus status={status} mark={mark} />
      {metadata || mark?.kind === "unread" ? (
        <span className="flex shrink-0 items-center gap-1.5">
          <ConversationAttentionMark
            mark={mark?.kind === "unread" ? mark : undefined}
          />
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
  const props = {
    onClick: onOpen,
    onFocus: onPrefetch,
    onMouseEnter: onPrefetch,
    title: description ? `${title}\n${description}` : title,
    "aria-current": active ? ("page" as const) : undefined,
    "aria-labelledby": timestamp ? titleId : undefined,
    "aria-describedby": timestamp
      ? accessibleDescription
        ? `${descriptionId} ${timeId}`
        : timeId
      : undefined,
    "aria-description":
      !timestamp && accessibleDescription ? accessibleDescription : undefined,
    className: cn(
      "focus-visible:ring-ring type-label flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset",
      variant === "task" ? "min-h-control-md" : "min-h-row-compact",
    ),
  };
  return (
    <div
      className={cn(
        "group/chat grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center rounded-md pr-0.5",
        active
          ? "bg-action-quiet-pressed text-foreground"
          : (href || onOpen) && "hover:bg-action-quiet-hover",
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
      {href ? (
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
      {timestamp || onAction ? (
        <div className="grid items-center justify-items-end">
          {timestamp ? (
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
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  className="col-start-1 row-start-1 opacity-0 transition-colors group-hover/chat:opacity-100 group-has-[:focus-visible]/chat:opacity-100 hover:bg-transparent data-[state=open]:bg-transparent data-[state=open]:opacity-100"
                  aria-label={t("partnerNavigation.chatMenu", { title })}
                >
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {extraMenu?.(menuOpen)}
                {protection && menuOpen ? (
                  <ChatProtectionMenuItem
                    choice={protection}
                    onDone={() => setMenuOpen(false)}
                  />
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
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      ) : null}
    </div>
  );
}
