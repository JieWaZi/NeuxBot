import {
  Check,
  CircleDot,
  Copy,
  Ellipsis,
  History,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
  type Ref,
} from "react";
import {
  MessageActions,
  MessageActionButton,
} from "#affectui/message-actions-clean";
import { MessageReplyAction } from "./chat-message-reply";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";

type CopyProps = {
  getText: () => string;
  label: string;
  onError?: () => void;
};

export function ChatMessageActionBar({
  copy,
  onReply,
  replyFirst = false,
  children,
}: {
  copy?: CopyProps;
  onReply?: () => void;
  replyFirst?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  if (ordinary) {
    return (
      <MessageActions
        quiet={false}
        actions={copy ? ["copy"] : []}
        copyLabel={copy?.label}
        label={t("messageActions.group")}
        copiedLabel={t("copied")}
        onCopy={
          copy
            ? async () => {
                try {
                  await navigator.clipboard.writeText(copy.getText());
                  return true;
                } catch {
                  copy.onError?.();
                  return false;
                }
              }
            : undefined
        }
      >
        {onReply && (
          <MessageActionButton
            icon="reply"
            label={t("reply")}
            onClick={onReply}
          />
        )}
        {children}
      </MessageActions>
    );
  }
  const reply = onReply && (
    <MessageReplyAction label={t("reply")} onSelect={onReply} />
  );
  return (
    <>
      {replyFirst && reply}
      {copy && <ChatMessageCopyButton {...copy} />}
      {!replyFirst && reply}
      {children}
    </>
  );
}

function ChatMessageCopyButton({ getText, label, onError }: CopyProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="ghost"
      title={label}
      aria-label={label}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(getText());
          setCopied(true);
        } catch {
          setCopied(false);
          onError?.();
        }
      }}
    >
      {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </Button>
  );
}

export function MessageMoreButton({
  label,
  ...props
}: ComponentProps<"button"> & { label: string }) {
  const ordinary = useOrdinaryConversation();
  return ordinary ? (
    <MessageActionButton icon="more" label={label} {...props} />
  ) : (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      title={label}
      aria-label={label}
      {...props}
    >
      <Ellipsis aria-hidden="true" />
    </Button>
  );
}

type ChatMessageMenuActions = {
  onOpenWorkRecord?: (trigger: HTMLButtonElement) => void;
  forkItem?: ReactNode;
  onMarkUnread?: () => void;
  onDelete?: (trigger: HTMLButtonElement) => void;
};

function ChatMessageMenuItems({
  onOpenWorkRecord,
  forkItem,
  onMarkUnread,
  onDelete,
  handOff,
}: ChatMessageMenuActions & {
  handOff: (action: (trigger: HTMLButtonElement) => void) => void;
}) {
  const { t } = useTranslation("chat");
  const hasOtherActions = Boolean(onOpenWorkRecord || forkItem || onMarkUnread);
  return (
    <>
      {onOpenWorkRecord && (
        <DropdownMenuItem onSelect={() => handOff(onOpenWorkRecord)}>
          <History aria-hidden="true" />
          {t("openConversation")}
        </DropdownMenuItem>
      )}
      {forkItem}
      {onMarkUnread && (
        <DropdownMenuItem onSelect={onMarkUnread}>
          <CircleDot aria-hidden="true" />
          {t("reading.markUnread")}
        </DropdownMenuItem>
      )}
      {onDelete && (
        <>
          {hasOtherActions && <DropdownMenuSeparator />}
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => handOff(onDelete)}
          >
            <Trash2 aria-hidden="true" />
            {t("common:delete")}
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}

export function ChatMessageActions({
  getLabel,
  deferMenu,
  ...actions
}: ChatMessageMenuActions & { getLabel: () => string; deferMenu?: boolean }) {
  if (!(
    actions.onOpenWorkRecord ||
    actions.forkItem ||
    actions.onMarkUnread ||
    actions.onDelete
  ))
    return null;
  const Menu = deferMenu ? DeferredMessageMenu : MessageMenu;
  return <Menu label={getLabel()} {...actions} />;
}

function MessageMenu({
  label,
  ...actions
}: ChatMessageMenuActions & { label: string }) {
  const trigger = useRef<HTMLButtonElement>(null);
  const focusMoved = useRef(false);
  const handOff = (action: (button: HTMLButtonElement) => void) => {
    if (!trigger.current) return;
    focusMoved.current = true;
    action(trigger.current);
  };
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger ref={trigger} asChild>
        <MessageMoreButton label={label} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        onCloseAutoFocus={(event) => {
          if (focusMoved.current) event.preventDefault();
          focusMoved.current = false;
        }}
      >
        <ChatMessageMenuItems {...actions} handOff={handOff} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 让按需挂载的菜单复用原来的可聚焦触发器和定位锚点。 */
function MessageMenuAnchor({
  button,
  closeOnHide,
  ref,
}: {
  button: HTMLButtonElement;
  closeOnHide: (button: HTMLButtonElement) => void;
  ref?: Ref<HTMLButtonElement>;
}) {
  useImperativeHandle(ref, () => button, [button]);
  const attached = useRef(false);
  useEffect(() => {
    attached.current = true;
    return () => {
      attached.current = false;
      // Scene 隐藏会停止效果。StrictMode 立即恢复和已移除的消息不需要重置。
      queueMicrotask(() => {
        if (!attached.current && button.isConnected) closeOnHide(button);
      });
    };
  }, [button, closeOnHide]);
  return null;
}

function DeferredMessageMenu({
  label,
  ...actions
}: ChatMessageMenuActions & { label: string }) {
  const triggerId = useId();
  const menuId = `${triggerId}-menu`;
  const focusMoved = useRef(false);
  const [menu, setMenu] = useState<{
    button: HTMLButtonElement;
    keyboard: boolean;
    open: boolean;
  }>();
  const open = menu?.open ?? false;
  const showMenu = (button: HTMLButtonElement, keyboard: boolean) =>
    setMenu({ button, keyboard, open: true });
  const closeMenu = () =>
    setMenu((current) =>
      current?.open ? { ...current, open: false } : current,
    );
  const closeOnHide = useCallback((button: HTMLButtonElement) => {
    setMenu((current) => (current?.button === button ? undefined : current));
  }, []);

  return (
    <>
      <MessageMoreButton
        id={triggerId}
        label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        data-state={open ? "open" : "closed"}
        onPointerDown={(event) => {
          if (event.button !== 0 || event.ctrlKey) return;
          if (open) closeMenu();
          else {
            event.preventDefault();
            showMenu(event.currentTarget, false);
          }
        }}
        onKeyDown={(event) => {
          if (!["Enter", " ", "ArrowDown"].includes(event.key)) return;
          event.preventDefault();
          if (open && event.key !== "ArrowDown") closeMenu();
          else showMenu(event.currentTarget, true);
        }}
        onClick={(event) => {
          if (event.detail === 0 && !open) showMenu(event.currentTarget, true);
        }}
      />
      {menu && (
        <DropdownMenu
          modal={false}
          open={open}
          onOpenChange={(next) => {
            if (!next) closeMenu();
          }}
        >
          <DropdownMenuTrigger asChild>
            <MessageMenuAnchor button={menu.button} closeOnHide={closeOnHide} />
          </DropdownMenuTrigger>
          <DropdownMenuContent
            id={menuId}
            aria-labelledby={triggerId}
            align="start"
            onFocus={(event) => {
              const container = event.currentTarget;
              if (!menu.keyboard || event.target !== container) return;
              const first = container.querySelector<HTMLElement>(
                '[role="menuitem"]:not([data-disabled])',
              );
              queueMicrotask(() => {
                if (container.ownerDocument.activeElement === container)
                  first?.focus({ preventScroll: true });
              });
            }}
            onCloseAutoFocus={(event) => {
              if (focusMoved.current) event.preventDefault();
              focusMoved.current = false;
              setMenu((current) => (current?.open ? current : undefined));
            }}
          >
            <ChatMessageMenuItems
              {...actions}
              handOff={(action) => {
                focusMoved.current = true;
                action(menu.button);
              }}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </>
  );
}
