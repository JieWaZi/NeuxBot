"use client";

// affectUI Chat Composer Clean. See THIRD_PARTY_NOTICES.md.
// The host owns the rich editor, file picker, runtime selection, and run actions.
// Keep menus on the original section so editor clipping never cuts them off.
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import * as ApprovalPopover from "@radix-ui/react-popover";
import { menuFillFade, menuFillGlide } from "./menu-fill-motion";

const Body = createContext<HTMLElement | null>(null);

export function ChatComposer({
  label,
  children,
  above,
  foot,
  expanded,
}: {
  label: string;
  children: ReactNode;
  above?: ReactNode;
  foot?: ReactNode;
  expanded?: boolean;
}) {
  const [body, setBody] = useState<HTMLElement | null>(null);
  const focusMessage = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.target as Node)) return;
    if (
      (event.target as HTMLElement).closest(
        "button, textarea, input, a, [contenteditable], [role=button]",
      )
    )
      return;
    event.preventDefault();
    event.currentTarget
      .querySelector<HTMLElement>('[contenteditable="true"]')
      ?.focus();
  };
  return (
    <div className="ui-ccc" data-tray={foot || above ? undefined : "off"}>
      <style href="ui-chat-composer-clean" precedence="default">
        {css}
      </style>
      <section
        ref={setBody}
        className="ui-ccc__body"
        role="group"
        aria-label={label}
        data-chat-composer-stack=""
        data-chat-composer-frame={foot || above ? true : undefined}
      >
        <Body value={body}>
          {above}
          <div
            className="ui-ccc__write"
            onPointerDown={focusMessage}
            data-chat-composer-surface=""
            data-expanded={expanded || undefined}
          >
            {children}
          </div>
          {foot && (
            <div className="ui-ccc__foot" data-chat-composer-context-bar="">
              {foot}
            </div>
          )}
        </Body>
      </section>
    </div>
  );
}

export function ComposerField({
  children,
  size,
}: {
  children: ReactNode;
  size?: "default" | "compact" | "tall";
}) {
  return (
    <div
      className="ui-ccc__field"
      data-chat-composer-input-body=""
      data-ordinary-input=""
      data-composer-compact={size === "compact" || undefined}
    >
      {children}
    </div>
  );
}

export function ComposerTools({
  leading,
  children,
}: {
  leading: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="ui-ccc__tools">
      <div className="ui-ccc__group">{leading}</div>
      <div className="ui-ccc__swap">
        <div className="ui-ccc__group ui-ccc__group--end">{children}</div>
      </div>
    </div>
  );
}

function useMenu(disabled?: boolean) {
  const container = useContext(Body);
  const anchor = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  if (open && disabled) setOpen(false);
  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) anchor.current?.focus();
  };
  const button = {
    ref: anchor,
    disabled,
    "aria-expanded": open && !disabled,
    onClick: () => setOpen((value) => !value),
    onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => {
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      e.preventDefault();
      setOpen(true);
    },
  };
  const popup = (
    props: Omit<
      ComponentProps<typeof PopMenu>,
      "open" | "container" | "anchor" | "onClose"
    >,
  ) =>
    container &&
    createPortal(
      <PopMenu
        {...props}
        open={open && !disabled}
        anchor={anchor}
        container={container}
        onClose={close}
        onPick={(id) => {
          close(true);
          props.onPick(id);
        }}
      />,
      container,
    );
  return { button, popup };
}

export function ComposerAdd({
  label,
  disabled,
  files,
  apps,
  references,
  onAttach,
  onReference,
}: {
  label: string;
  disabled?: boolean;
  files: string;
  apps?: Pick<ComponentProps<typeof ComposerApps>, "sections" | "onPick">;
  references: Partial<Record<"@" | "/" | "#", string>>;
  onAttach: () => void;
  onReference: (id: "@" | "/" | "#") => void;
}) {
  const { button, popup } = useMenu(disabled);
  const rows: MenuRow[] = [
    { id: "files", label: files, icon: <PaperclipIcon /> },
  ];
  const icons = { "@": FolderLineIcon, "/": RecordIcon, "#": BulbIcon };
  for (const id of ["@", "/", "#"] as const) {
    const name = references[id];
    const Icon = icons[id];
    if (name) rows.push({ id, label: name, description: id, icon: <Icon /> });
  }
  return (
    <>
      <button
        type="button"
        {...button}
        className="ui-ccc__icon-btn"
        aria-label={label}
        title={label}
        aria-haspopup="menu"
      >
        <PlusIcon />
      </button>
      {popup({
        role: "menu",
        label,
        inline: true,
        wide: true,
        sections: [{ title: label, rows }, ...(apps?.sections ?? [])],
        onPick: (id) => {
          if (id === "files") onAttach();
          else if (id === "@" || id === "/" || id === "#") onReference(id);
          else apps?.onPick(id);
        },
      })}
    </>
  );
}

type ApprovalMode = "ask" | "auto" | "full";
type ApprovalChoice = { id: ApprovalMode; label: string; description: string };

export function ComposerApproval({
  mode,
  choices,
  label,
  triggerLabel = label,
  note,
  disabled,
  iconOnly,
  comfortable,
  triggerClassName,
  align = "start",
  overlay,
  onApprovalChange,
}: {
  mode: { id?: ApprovalMode; label: string };
  choices: ApprovalChoice[];
  label: string;
  triggerLabel?: string;
  note?: string;
  disabled?: boolean;
  iconOnly?: boolean;
  comfortable?: boolean;
  triggerClassName?: string;
  align?: "start" | "end";
  overlay?: ReactNode;
  onApprovalChange: (id: ApprovalMode) => void;
}) {
  const anchor = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [approvalMorph, setApprovalMorph] = useState(false);
  const unavailable = disabled || !choices.length;
  if (open && unavailable) setOpen(false);
  const expanded = open && !unavailable;
  const close = (refocus: boolean) => {
    if (refocus) anchor.current?.focus({ preventScroll: true });
    setOpen(false);
  };
  const approvalIcons = { ask: HandIcon, auto: AutoIcon, full: ShieldIcon };
  const Icon = approvalIcons[mode.id ?? "ask"];
  return (
    <>
      <style href="ui-chat-composer-clean" precedence="default">
        {css}
      </style>
      <ApprovalPopover.Root open={expanded} onOpenChange={setOpen}>
        <ApprovalPopover.Trigger asChild>
          <button
            ref={anchor}
            type="button"
            className={
              triggerClassName
                ? `ui-ccc__approval ${triggerClassName}`
                : "ui-ccc__approval"
            }
            data-testid="composer-permission-control"
            disabled={unavailable}
            aria-label={triggerLabel}
            aria-description={note}
            title={note || triggerLabel}
            data-tone={mode.id === "full" ? "alert" : undefined}
            data-icon-only={iconOnly || undefined}
            data-comfortable={comfortable || undefined}
            aria-haspopup="listbox"
            aria-controls={expanded ? listId : undefined}
            onKeyDown={(event) => {
              if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
              event.preventDefault();
              setOpen(true);
            }}
          >
            <span
              className="ui-ccc__approval-face"
              key={mode.id}
              data-morph={approvalMorph || undefined}
            >
              <span className="ui-ccc__approval-icon" aria-hidden="true">
                <Icon />
              </span>
              <span className="ui-ccc__approval-text" aria-live="polite">
                {mode.label}
              </span>
            </span>
          </button>
        </ApprovalPopover.Trigger>
        <ApprovalPopover.Portal>
          <ApprovalPopover.Content
            className="ui-ccc__approval-popup"
            role="presentation"
            side="top"
            align={align}
            collisionPadding={8}
            sideOffset={4}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              if (event.target instanceof HTMLElement) {
                event.target
                  .querySelector<HTMLElement>("[role=listbox]")
                  ?.focus({ preventScroll: true });
              }
            }}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              event.stopPropagation();
              close(true);
            }}
          >
            {expanded && overlay}
            <PopMenu
              open={expanded}
              anchor={anchor}
              listId={listId}
              label={label}
              head={<span>{note || label}</span>}
              sections={[
                {
                  rows: choices.map((choice) => {
                    const Face = approvalIcons[choice.id];
                    return {
                      ...choice,
                      icon: <Face />,
                      tone: choice.id === "full" ? "alert" : undefined,
                      checked: choice.id === mode.id,
                    };
                  }),
                },
              ]}
              onClose={close}
              onPick={(id) => {
                const choice = choices.find((item) => item.id === id);
                if (!choice) return;
                close(true);
                setApprovalMorph(true);
                onApprovalChange(choice.id);
              }}
            />
          </ApprovalPopover.Content>
        </ApprovalPopover.Portal>
      </ApprovalPopover.Root>
    </>
  );
}

export function ComposerFolder({
  folder,
  label,
  title,
  disabled,
  sections,
  onFolderChange,
}: {
  folder: string;
  label: string;
  title: string;
  disabled?: boolean;
  sections: { title?: string; rows: MenuRow[] }[];
  onFolderChange: (id: string) => void;
}) {
  const { button, popup } = useMenu(disabled);
  const content = (
    <>
      <span className="ui-ccc__folder" aria-hidden="true">
        <FolderIcon />
      </span>
      <span className="ui-ccc__row-label" aria-live="polite" dir="auto">
        {folder}
      </span>
    </>
  );
  const row = {
    className: "ui-ccc__row ui-ccc__row--folder",
    "data-testid": "composer-workspace-control",
    title,
  };
  if (disabled) {
    return (
      <span {...row} aria-label={folder}>
        {content}
      </span>
    );
  }
  return (
    <>
      <button type="button" {...button} {...row} aria-haspopup="listbox">
        {content}
      </button>
      {popup({
        label,
        align: "start",
        sections: sections.map((s) => ({
          ...s,
          rows: s.rows.map((row) => ({ ...row, icon: <FolderLineIcon /> })),
        })),
        onPick: onFolderChange,
      })}
    </>
  );
}

export function ComposerApps({
  label,
  disabled,
  sections,
  onPick,
}: {
  label: string;
  disabled?: boolean;
  sections: { title?: string; rows: MenuRow[] }[];
  onPick: (id: string) => void;
}) {
  const { button, popup } = useMenu(disabled);
  const apps = sections.flatMap((section) =>
    section.rows.filter((row) => row.checked !== undefined),
  );
  return (
    <>
      <button
        {...button}
        type="button"
        className="ui-ccc__row ui-ccc__row--apps"
        aria-haspopup="menu"
      >
        {label}
        {apps.length > 0 && (
          <span className="ui-ccc__logos" aria-hidden="true">
            {apps.slice(0, 3).map((app) => (
              <span key={app.id} className="ui-ccc__logo">
                {app.icon}
              </span>
            ))}
          </span>
        )}
      </button>
      {popup({ role: "menu", label, sections, onPick })}
    </>
  );
}

export function ComposerModel({
  model,
  logo,
  ...props
}: ComponentProps<"button"> & { model: string; logo: ReactNode }) {
  const [picked, setPicked] = useState(false);
  return (
    <button
      type="button"
      className="ui-ccc__model"
      onClickCapture={() => setPicked(true)}
      {...props}
    >
      <span
        className="ui-ccc__model-face"
        key={model}
        data-morph={picked || undefined}
      >
        {logo && (
          <span className="ui-ccc__model-logo" aria-hidden="true">
            {logo}
          </span>
        )}
        <span
          className="ui-ccc__model-name"
          aria-live="polite"
          title={model}
          dir="auto"
        >
          {model}
        </span>
      </span>
      <span className="ui-ccc__chevron" aria-hidden="true">
        <ChevronIcon />
      </span>
    </button>
  );
}

export function ComposerSend({ children, ...props }: ComponentProps<"button">) {
  return (
    <button type="button" {...props} className="ui-ccc__send">
      {children ?? <ArrowUpIcon />}
    </button>
  );
}

/** The rectangle the menu has to stay in: the nearest ancestor that clips, otherwise the viewport */
function clippingFrame(from: HTMLElement) {
  for (
    let el = from.parentElement;
    el && el !== document.body;
    el = el.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(el);
    if (overflowX !== "visible" || overflowY !== "visible") {
      // …and never past the edge of the window
      const r = el.getBoundingClientRect();
      return {
        top: Math.max(r.top, 0),
        left: Math.max(r.left, 0),
        right: Math.min(r.right, window.innerWidth),
        bottom: Math.min(r.bottom, window.innerHeight),
      };
    }
  }
  return {
    top: 0,
    left: 0,
    right: window.innerWidth,
    bottom: window.innerHeight,
  };
}

/* ---------- Menus: open upward, or downward when there is no room above ---------- */

type MenuRow = {
  id: string;
  label: string;
  description?: string;
  icon?: ReactNode;
  tone?: "alert";
  checked?: boolean;
  disabled?: boolean;
};

function PopMenu({
  open,
  role = "listbox",
  listId,
  label,
  head,
  sections,
  anchor,
  container,
  align = "end",
  width = 260,
  wide = false,
  inline = false,
  onPick,
  onClose,
}: {
  open: boolean;
  /** A listbox picks one row (with a check); a menu runs actions */
  role?: "listbox" | "menu";
  listId?: string;
  label: string;
  /** A line on top, e.g. a question and a link */
  head?: ReactNode;
  sections: { title?: string; rows: MenuRow[] }[];
  anchor: RefObject<HTMLButtonElement | null>;
  /** Portaled popovers handle placement and outside dismissal themselves. */
  container?: HTMLElement;
  /** Which edge of the button the menu lines up with */
  align?: "start" | "end";
  width?: number;
  /** As wide as the composer, above it */
  wide?: boolean;
  /** Descriptions next to the names instead of under them */
  inline?: boolean;
  onPick: (id: string) => void;
  onClose: (refocus: boolean) => void;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const flat = sections.flatMap((section) => section.rows);
  const initiallyActive = Math.max(
    0,
    flat.findIndex((row) => row.checked),
  );
  const [active, setActive] = useState(initiallyActive);
  const [place, setPlace] = useState({
    top: 0,
    left: 0,
    width,
    up: true,
    fromTop: 0,
    fromLeft: 0,
    fromRadius: 0,
  });
  const [fill, setFill] = useState({ y: 0, h: 0, glide: false });
  // The fill only shows while the pointer is over a row (or the keyboard moves through the list)
  const [shown, setShown] = useState(false);
  const wasShown = useRef(false);

  // The menu opens in two steps: first the closed shape moves to the button, then it morphs open.
  // In one step the very first opening had no start shape and just appeared.
  const [placed, setPlaced] = useState(false);
  const visible = container ? placed : open;
  const [placing, setPlacing] = useState(false);
  // More rows below the visible ones: the list fades out at its lower edge
  const [more, setMore] = useState(false);
  const checkMore = () => {
    const el = panel.current;
    if (el) setMore(el.scrollTop + el.clientHeight < el.scrollHeight - 2);
  };
  // Closed and done animating, the menu leaves the layout – so it never makes the page around it scroll
  const [parked, setParked] = useState(true);

  if (!open && placed) setPlaced(false);
  if (container && open && parked) setParked(false);

  // Place the menu next to its button, always inside the visible frame (the nearest clipping ancestor, or the viewport), and focus it
  useLayoutEffect(() => {
    if (!container) return;
    if (!open) {
      const park = window.setTimeout(() => setParked(true), 320);
      return () => clearTimeout(park);
    }
    if (!anchor.current || !panel.current) return;
    const button = anchor.current.getBoundingClientRect();
    const box = container.getBoundingClientRect();
    const frame = clippingFrame(container);
    // Inside a scaled preview (a CSS transform) the measured pixels are scaled too – work in those, then scale back
    const scale = box.width / (container.offsetWidth || box.width) || 1;
    // Never wider than the visible frame
    const layoutWidth = Math.min(
      wide ? container.offsetWidth : width,
      (frame.right - frame.left) / scale - 16,
    );
    panel.current.style.width = `${layoutWidth}px`;
    panel.current.style.maxHeight = "";
    const menuWidth = layoutWidth * scale;
    const natural = panel.current.offsetHeight * scale;
    const gap = 8 * scale;
    // Above the composer the plus menu ends a small gap above it, like Codex's
    const tuck = wide ? -6 * scale : 0;
    const inset = 8 * scale;
    // A wide menu sits right above the whole composer, the others next to their button
    const edge = wide ? box : button;

    const roomAbove = edge.top + tuck - (frame.top + inset);
    const roomBelow = frame.bottom - inset - (edge.bottom + gap);
    // The plus menu stays above the composer while a few rows fit there; the others take the side with more room
    const up = wide
      ? roomAbove >= Math.min(natural, 160 * scale) || roomAbove >= roomBelow
      : roomAbove >= natural || roomAbove >= roomBelow;
    // Too long for its side: it ends before the frame's edge and scrolls inside
    const height = Math.min(natural, Math.max(0, up ? roomAbove : roomBelow));
    const clamp = (value: number, min: number, max: number) =>
      Math.max(min, Math.min(value, max));
    const top = clamp(
      up ? edge.top + tuck - height : edge.bottom + gap,
      frame.top + inset,
      frame.bottom - inset - height,
    );
    const left = clamp(
      wide
        ? box.left
        : align === "start"
          ? button.left
          : button.right - menuWidth,
      frame.left + inset,
      frame.right - inset - menuWidth,
    );

    // The morph starts as a button-sized piece in the corner closest to the button
    const fromLeft = clamp(button.left - left, 0, menuWidth - 1) / scale;
    const fromTop =
      (up ? clamp(height - button.height, 0, height - 1) : 0) / scale;
    panel.current.style.maxHeight = `${height / scale}px`;
    setPlace({
      top: (top - box.top) / scale,
      left: (left - box.left) / scale,
      width: layoutWidth,
      up,
      fromTop,
      fromLeft,
      fromRadius: 6,
    });
    setActive(initiallyActive);
    setShown(false);
    setPlacing(true);
  }, [open, parked, anchor, container, wide, width, initiallyActive, align]);

  // Once the closed shape sits at the button, apply it, then open – so the browser has a start shape to morph from
  useLayoutEffect(() => {
    if (!open || !placing || visible || !panel.current) return;
    void getComputedStyle(panel.current).clipPath;
    setPlacing(false);
    setPlaced(true);
  }, [place, open, visible, placing]);

  useEffect(() => {
    if (visible && container) {
      panel.current?.focus({ preventScroll: true });
      // Opened from the keyboard: the active row shows right away, so it's clear where the arrows start
      if (panel.current?.matches(":focus-visible")) setShown(true);
    }
    checkMore();
  }, [container, visible]);

  // One fill glides between rows; when it first appears it fades in on the spot
  useLayoutEffect(() => {
    const row = rows.current[active];
    if (row)
      setFill({
        y: row.offsetTop,
        h: row.offsetHeight,
        glide: wasShown.current && shown,
      });
    // A long list scrolls – keep the active row in view while the keyboard moves
    const list = panel.current;
    if (row && list && open) {
      if (row.offsetTop < list.scrollTop) list.scrollTop = row.offsetTop - 4;
      else if (
        row.offsetTop + row.offsetHeight >
        list.scrollTop + list.clientHeight
      )
        list.scrollTop =
          row.offsetTop + row.offsetHeight - list.clientHeight + 4;
    }
    wasShown.current = shown;
  }, [active, open, shown]);

  // Click outside closes
  useEffect(() => {
    if (!container || !open) return;
    const away = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (panel.current?.contains(target) || anchor.current?.contains(target))
        return;
      onClose(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [container, open, onClose, anchor]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented) return;
    // A link in the head (e.g. Learn more) is the menu's one other stop: Tab reaches it from the list, Shift+Tab goes back
    const onList = event.target === panel.current;
    const link = panel.current?.querySelector<HTMLElement>(
      ".ui-ccc__menu-head :is(a, button)",
    );
    if (event.key === "Tab" && link && onList !== event.shiftKey) {
      event.preventDefault();
      (onList ? link : panel.current)?.focus({ preventScroll: true });
      return;
    }
    // On the link only Tab and Escape belong to the menu – Enter and Space press the link itself
    if (!onList && event.key !== "Tab" && event.key !== "Escape") return;
    const last = flat.length - 1;
    const moves: Record<string, number> = {
      ArrowDown: Math.min(last, active + 1),
      ArrowUp: Math.max(0, active - 1),
      Home: 0,
      End: last,
    };
    if (event.key in moves) {
      event.preventDefault();
      setActive(moves[event.key] ?? 0);
      setShown(true);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      const item = flat[active];
      if (item && !item.disabled) onPick(item.id);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose(true);
    } else if (event.key === "Tab") {
      // Leaves from the menu's button, so Tab goes on to the control after it (Shift+Tab to the one before)
      anchor.current?.focus({ preventScroll: true });
      onClose(false);
    }
  };

  if (container && parked) return null;
  let index = -1;
  return (
    <div
      className="ui-ccc__menu"
      data-open={visible}
      data-placing={container ? placing : undefined}
      data-up={container ? place.up : undefined}
      data-inline={inline || undefined}
      data-above={(wide && place.up) || undefined}
      style={
        container
          ? ({
              top: place.top,
              left: place.left,
              width: place.width,
              "--from-top": `${place.fromTop}px`,
              "--from-left": `${place.fromLeft}px`,
              "--from-bottom": place.up
                ? "0px"
                : `calc(100% - ${place.fromRadius * 2}px)`,
              "--from-radius": `${place.fromRadius}px`,
            } as CSSProperties)
          : undefined
      }
      inert={!visible}
    >
      <div
        ref={panel}
        id={listId}
        className="ui-ccc__menu-panel"
        role={role}
        tabIndex={-1}
        aria-label={label}
        aria-activedescendant={`${id}-${active}`}
        onFocus={
          container
            ? undefined
            : (event) => {
                if (event.currentTarget.matches(":focus-visible"))
                  setShown(true);
              }
        }
        onKeyDown={onKeyDown}
        onPointerLeave={() => setShown(false)}
        onScroll={checkMore}
        data-more={more || undefined}
      >
        <span
          className="ui-ccc__menu-fill"
          aria-hidden="true"
          data-glide={fill.glide}
          style={{
            transform: `translateY(${fill.y}px)`,
            height: fill.h,
            opacity: shown ? 1 : 0,
          }}
        />
        {head && <div className="ui-ccc__menu-head">{head}</div>}
        {sections.map((section, si) => (
          <div
            key={si}
            className="ui-ccc__menu-section"
            role="group"
            aria-label={section.title}
          >
            {section.title && (
              <div className="ui-ccc__menu-title" aria-hidden="true">
                {section.title}
              </div>
            )}
            {section.rows.map((row) => {
              const i = ++index;
              return (
                <div
                  key={row.id}
                  ref={(el) => {
                    rows.current[i] = el;
                  }}
                  id={`${id}-${i}`}
                  role={
                    role === "listbox"
                      ? "option"
                      : row.checked === undefined
                        ? "menuitem"
                        : "menuitemcheckbox"
                  }
                  aria-selected={role === "listbox" ? !!row.checked : undefined}
                  aria-checked={
                    role === "menu" && row.checked !== undefined
                      ? row.checked
                      : undefined
                  }
                  data-checked={row.checked || undefined}
                  data-tone={row.tone}
                  className="ui-ccc__option"
                  onPointerEnter={() => {
                    setActive(i);
                    setShown(true);
                  }}
                  aria-disabled={row.disabled || undefined}
                  onClick={() => !row.disabled && onPick(row.id)}
                >
                  <span className="ui-ccc__option-logo" aria-hidden="true">
                    {row.icon}
                  </span>
                  <span className="ui-ccc__option-text">
                    <span
                      className="ui-ccc__option-name"
                      title={row.label}
                      dir="auto"
                    >
                      {row.label}
                    </span>
                    {row.description && (
                      <span className="ui-ccc__option-desc" dir="auto">
                        {row.description}
                      </span>
                    )}
                  </span>
                  <span className="ui-ccc__option-check" aria-hidden="true">
                    <TickIcon />
                  </span>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------- Icons: 16px, thin lines and solid shapes ---------- */

const PlusIcon = () => (
  <svg viewBox="0 0 16 16" aria-hidden="true">
    <path d="M8 2.5c.28 0 .5.22.5.5v4.5H13a.5.5 0 0 1 0 1H8.5V13a.5.5 0 0 1-1 0V8.5H3a.5.5 0 0 1 0-1h4.5V3c0-.28.22-.5.5-.5Z" />
  </svg>
);

const AutoIcon = () => (
  <svg viewBox="0 0 24 24" {...line} aria-hidden="true">
    <circle cx="12" cy="12" r="9" />
    <path d="M8.5 12.5L10.8 14.8L15.5 9.8" />
  </svg>
);

const PaperclipIcon = () => (
  <svg viewBox="0 0 24 24" {...line} aria-hidden="true">
    <path d="M19.5 12.5L12.6 19.4C10.6 21.4 7.4 21.4 5.4 19.4C3.4 17.4 3.4 14.2 5.4 12.2L12.8 4.8C14.1 3.5 16.2 3.5 17.6 4.8C18.9 6.2 18.9 8.3 17.6 9.6L10.4 16.8C9.7 17.5 8.6 17.5 7.9 16.8C7.2 16.1 7.2 15 7.9 14.3L14.5 7.7" />
  </svg>
);

const FolderLineIcon = () => (
  <svg viewBox="0 0 24 24" {...line} aria-hidden="true">
    <path d="M3 7.5C3 6.1 4.1 5 5.5 5H9.2C9.9 5 10.5 5.3 11 5.8L12.2 7H18.5C19.9 7 21 8.1 21 9.5V16.5C21 17.9 19.9 19 18.5 19H5.5C4.1 19 3 17.9 3 16.5V7.5Z" />
    <path d="M3 10H21" />
  </svg>
);

const BulbIcon = () => (
  <svg viewBox="0 0 24 24" {...line} aria-hidden="true">
    <path d="M9 18H15M10 21H14M12 3C8.7 3 6 5.6 6 8.9C6 11.1 7.2 12.6 8.4 13.8C9 14.4 9.4 15.2 9.4 16V16.5H14.6V16C14.6 15.2 15 14.4 15.6 13.8C16.8 12.6 18 11.1 18 8.9C18 5.6 15.3 3 12 3Z" />
  </svg>
);

const RecordIcon = () => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <circle
      cx="12"
      cy="12"
      r="8.2"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
    />
    <circle cx="12" cy="12" r="4.6" fill="currentColor" />
  </svg>
);

const HandIcon = () => (
  <svg viewBox="0 0 68.155 68.155" fill="none" aria-hidden="true">
    <path
      d="M52.5305 32.6557V24.8463C52.5305 22.1016 54.7555 19.8766 57.5001 19.8766C60.2448 19.8766 62.4698 22.1016 62.4698 24.8463V42.027C62.4698 53.3194 53.3154 62.4735 42.0233 62.4735H34.2388M22.7127 39.7552L15.94 31.8537C14.8314 30.5602 13.2129 29.8159 11.5094 29.8159H11.1235C8.11379 29.8159 5.67395 32.2558 5.67395 35.2655C5.67395 36.3412 5.99241 37.393 6.58919 38.2881L16.4118 53.0221C20.3482 58.9269 26.9753 62.4735 34.0719 62.4735"
      stroke="currentColor"
      strokeWidth="4.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M52.534 24.1378V16.3284C52.534 13.5837 50.3091 11.3588 47.5644 11.3588C44.8197 11.3588 42.5948 13.5837 42.5948 16.3284V29.8174"
      stroke="currentColor"
      strokeWidth="4.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M42.5958 29.8198V10.6513C42.5958 7.90661 40.3708 5.68163 37.6262 5.68163C34.8815 5.68163 32.6565 7.90661 32.6565 10.6513V28.4"
      stroke="currentColor"
      strokeWidth="4.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M32.6576 28.3975V16.3284C32.6576 13.5837 30.4326 11.3588 27.6879 11.3588C24.9433 11.3588 22.7183 13.5837 22.7183 16.3284V39.7567"
      stroke="currentColor"
      strokeWidth="4.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const ShieldIcon = () => (
  <svg viewBox="0 0 66.543 66.543" fill="none" aria-hidden="true">
    <path
      d="M33.2482 22.1795V33.27"
      stroke="currentColor"
      strokeWidth="4.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M33.5966 43.67H33.2501M33.9432 43.67C33.9432 44.0529 33.633 44.3631 33.2501 44.3631C32.8672 44.3631 32.5569 44.0529 32.5569 43.67C32.5569 43.2871 32.8672 42.9768 33.2501 42.9768C33.633 42.9768 33.9432 43.2871 33.9432 43.67Z"
      stroke="currentColor"
      strokeWidth="4.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M58.202 31.0087V22.9595C58.202 18.4124 58.202 16.1389 57.0816 14.6555C55.9612 13.1722 53.4278 12.452 48.3612 11.0118C44.8995 10.0278 41.848 8.84228 39.41 7.76002C36.0859 6.28445 34.4237 5.54666 33.2484 5.54666C32.0728 5.54666 30.4109 6.28445 27.0868 7.76002C24.6487 8.84228 21.5973 10.0278 18.1357 11.0118C13.069 12.452 10.5356 13.1722 9.4152 14.6555C8.29475 16.1389 8.29475 18.4124 8.29475 22.9595V31.0087C8.29475 46.605 22.3319 55.9626 29.3498 59.6666C31.0331 60.5549 31.8748 60.9991 33.2484 60.9991C34.622 60.9991 35.4635 60.5549 37.1467 59.6666C44.1648 55.9626 58.202 46.605 58.202 31.0087Z"
      stroke="currentColor"
      strokeWidth="4.6"
      strokeLinecap="round"
    />
  </svg>
);

const ChevronIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M18 9.00005C18 9.00005 13.5811 15 12 15C10.4188 15 6 9 6 9"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

const ArrowUpIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path
      d="M12 5.5V19"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M18 11C18 11 13.5811 5.00001 12 5C10.4188 4.99999 6 11 6 11"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);

/* A folder in two blues – its tab on top, the open front below – for "Work in a folder" */
const FolderIcon = () => (
  <svg viewBox="0 0 67 67" fill="none" aria-hidden="true">
    <path
      d="M11.17 15.35v15.36h44.67v-6.98c0-3.86-3.13-6.98-6.98-6.98H33.5l-3.93-5.89a5.58 5.58 0 0 0-4.64-2.49h-6.78c-3.86 0-6.98 3.13-6.98 6.98Z"
      fill="#00A1FF"
    />
    <path
      d="M33.5 16.75l-3.93-5.89a5.58 5.58 0 0 0-4.64-2.49h-6.78c-3.86 0-6.98 3.13-6.98 6.98v15.36h44.67v-6.98c0-3.86-3.13-6.98-6.98-6.98H33.5Zm0 0h-9.77"
      stroke="#00A1FF"
      strokeWidth="4.19"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M6.59 42.38c-1.05-5.26-1.57-7.89-.08-9.67l.31-.34c1.66-1.66 4.59-1.66 10.45-1.66h32.46c5.86 0 8.79 0 10.45 1.66l.31.34c1.49 1.78.97 4.41-.08 9.67-1.51 7.56-2.26 11.34-5.1 13.66l-.6.46c-3.01 2.13-7.23 2.13-15.66 2.13h-11.1c-8.43 0-12.64 0-15.66-2.13l-.6-.46c-2.84-2.32-3.6-6.1-5.1-13.66Z"
      fill="#3CC7FF"
      stroke="#3CC7FF"
      strokeWidth="4.19"
    />
  </svg>
);

/* Line icons that follow the text color */
const line = {
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

const TickIcon = () => (
  <svg viewBox="0 0 24 24" {...line} strokeWidth={2} aria-hidden="true">
    <path d="M5 14L8.5 17.5L19 6.5" />
  </svg>
);

const css = /* css */ `
/* Colors and motion as variables – include the approval control and its portaled panel. */
:is(.ui-ccc, .ui-ccc__approval, .ui-ccc__approval-popup) {
  --ui-ccc-card: var(--aui-surface, #ffffff);
  --ui-ccc-strong: #000000;
  --ui-ccc-ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --ui-ccc-text: var(--aui-muted, rgba(0, 0, 0, 0.61));
  --ui-ccc-muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --ui-ccc-faint: var(--aui-placeholder, rgba(0, 0, 0, 0.27));
  /* The placeholder: lighter than the controls, darker than faint lines */
  --ui-ccc-hint: var(--aui-placeholder, rgba(0, 0, 0, 0.36));
  --ui-ccc-icon: var(--aui-muted, rgba(0, 0, 0, 0.447));
  --ui-ccc-line: var(--aui-border, rgba(0, 0, 0, 0.06));
  --ui-ccc-fill: rgba(0, 0, 0, 0.06);
  --ui-ccc-wash: rgba(0, 0, 0, 0.03);
  /* The last row's gray layer under the white writing area */
  --ui-ccc-tray: #f5f5f5;
  --ui-ccc-tray-hover: rgba(0, 0, 0, 0.04);
  --ui-ccc-solid: var(--aui-primary, rgba(0, 0, 0, 0.88));
  --ui-ccc-on-solid: var(--aui-on-primary, #fcfcfc);
  --ui-ccc-accent: rgba(0, 96, 226, 0.765);
  --ui-ccc-alert: var(--aui-danger, #c4320a);
  --ui-ccc-alert-wash: color-mix(in srgb, var(--aui-red, #f04438) 8%, transparent);
  /* Strokes are shadows: a 0.5px hairline plus a soft lift */
  --ui-ccc-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.06), 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --ui-ccc-shadow-pop: 0 0 0 0.5px rgba(0, 0, 0, 0.08), 0 12px 28px -10px rgba(0, 0, 0, 0.16), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --ui-ccc-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  --ui-ccc-ease: cubic-bezier(0.22, 1, 0.36, 1);
  --ui-ccc-ease-pop: cubic-bezier(0.34, 1.5, 0.64, 1);
}
.ui-ccc {
  position: relative;
  container-type: inline-size;
  width: 100%;
  max-width: 560px;
}

.ui-ccc__body {
  position: relative;
  border-radius: 16px;
  background: var(--ui-ccc-tray);
  box-shadow: var(--ui-ccc-shadow);
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  color: var(--ui-ccc-text);
  -webkit-font-smoothing: antialiased;
  -webkit-tap-highlight-color: transparent;
}
.ui-ccc__body *, .ui-ccc__body *::before, .ui-ccc__body *::after { box-sizing: border-box; }
:where(.ui-ccc__body) button, :where(.ui-ccc__approval) {
  appearance: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.ui-ccc__body svg { display: block; flex: none; max-width: none; }
.ui-ccc__body button:focus-visible, .ui-ccc__approval:focus-visible { outline: 2px solid var(--ui-ccc-focus); outline-offset: 2px; }

/* ---------- Writing area ---------- */
/* The white writing area on the gray layer, rounded all round */
.ui-ccc__write { position: relative; z-index: 2; padding: 14px 10px 10px; border-radius: calc(var(--aui-radius, 7px) + 9px); background: var(--ui-ccc-card); box-shadow: 0 0 0 0.5px var(--ui-ccc-line), 0 1px 2px 0 rgba(0, 0, 0, 0.04); cursor: text; }
.ui-ccc__field { position: relative; padding: 0 4px; }
.ui-ccc__message,
.ui-ccc__draft {
  display: block;
  width: 100%;
  height: calc(var(--ui-ccc-lines, 2) * 20px);
  margin: 0;
  padding: 0;
  border: 0;
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  color: var(--ui-ccc-strong);
  white-space: pre-wrap;
  overflow-wrap: break-word;
  text-align: start;
}
.ui-ccc__message {
  outline: 0;
  background: transparent;
  resize: none;
  overflow-y: auto;
  scrollbar-width: none;
  caret-color: var(--ui-ccc-accent);
  transition: height 260ms var(--ui-ccc-ease);
}
.ui-ccc__message::-webkit-scrollbar { display: none; }
.ui-ccc__message::placeholder { color: var(--ui-ccc-hint); opacity: 1; }
.ui-ccc__message:focus-visible { outline: none; }
.ui-ccc__draft { position: absolute; inset: 0 4px; width: auto; overflow: hidden; pointer-events: none; visibility: hidden; }
.ui-ccc__heard { color: var(--ui-ccc-faint); }
.ui-ccc__body[data-recording="true"] .ui-ccc__draft { visibility: visible; }
.ui-ccc__body[data-recording="true"] .ui-ccc__message { color: transparent; caret-color: transparent; }
.ui-ccc__body[data-recording="true"] .ui-ccc__message::placeholder { color: transparent; }

/* ---------- Tools under the message ---------- */
.ui-ccc__tools { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-top: 14px; }
.ui-ccc__group { display: flex; align-items: center; gap: 4px; min-width: 0; }
.ui-ccc__swap { display: grid; justify-items: end; min-width: 0; }
.ui-ccc__swap > * { grid-area: 1 / 1; max-width: 100%; }

/* Ghost icon buttons: 28px, icon in the gray of the reference */
.ui-ccc__icon-btn {
  display: grid;
  flex: none;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  color: var(--ui-ccc-icon);
  transition: background-color 160ms ease, color 160ms ease, transform 160ms var(--ui-ccc-ease);
}
.ui-ccc__icon-btn svg { width: 16px; height: 16px; }
.ui-ccc__icon-btn svg:not([fill="none"]) { fill: currentColor; }
.ui-ccc__icon-btn:hover { background: var(--ui-ccc-wash); color: var(--ui-ccc-ink); }
.ui-ccc__icon-btn:active { transform: scale(0.94); }

/* Approval: a quiet button with the picked mode – it opens the approval menu */
.ui-ccc__approval {
  position: relative;
  display: inline-flex;
  flex: none;
  align-items: center;
  height: 28px;
  padding: 0 10px 0 8px;
  overflow: clip;
  border-radius: 8px;
  font-family: var(--aui-font, inherit);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  white-space: nowrap;
  color: var(--ui-ccc-muted);
  transition: background-color 200ms ease, color 160ms ease, transform 160ms var(--ui-ccc-ease);
}
.ui-ccc__approval:enabled:hover,
.ui-ccc__approval[aria-expanded="true"] { background: var(--ui-ccc-wash); color: var(--ui-ccc-ink); }
.ui-ccc__approval:enabled:active { transform: scale(0.97); }
.ui-ccc__approval:disabled { cursor: default; opacity: 0.55; }
.ui-ccc__approval-face { display: inline-flex; align-items: center; gap: 6px; }
.ui-ccc__approval-face[data-morph] { animation: ui-ccc-model-in 460ms cubic-bezier(0.25, 1, 0.5, 1) both; }
.ui-ccc__approval-face[data-morph] .ui-ccc__approval-icon { animation: ui-ccc-logo-in 520ms cubic-bezier(0.25, 1, 0.5, 1) both; }
.ui-ccc__approval-icon { display: grid; flex: none; place-items: center; width: 16px; height: 16px; color: var(--ui-ccc-icon); }
.ui-ccc__approval-icon svg { display: block; width: 100%; height: 100%; }
/* Full access warns in red */
.ui-ccc__approval[data-tone="alert"],
.ui-ccc__approval[data-tone="alert"] .ui-ccc__approval-icon { color: var(--ui-ccc-alert); }
.ui-ccc__approval[data-tone="alert"]:is(:enabled:hover, [aria-expanded="true"]) { background: var(--ui-ccc-alert-wash); }
.ui-ccc__icon-btn[aria-expanded="true"] { background: var(--ui-ccc-wash); color: var(--ui-ccc-ink); }

/* Model: a quiet button – logo, name and a small chevron */
.ui-ccc__model {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  min-width: 0;
  max-width: 100%;
  padding: 0 6px 0 8px;
  overflow: clip;
  border-radius: 8px;
  font-weight: 400;
  white-space: nowrap;
  color: var(--ui-ccc-ink);
  transition: background-color 160ms ease, color 160ms ease, transform 160ms var(--ui-ccc-ease);
}
.ui-ccc__model:hover,
.ui-ccc__model[aria-expanded="true"] { background: var(--ui-ccc-wash); color: var(--ui-ccc-ink); }
.ui-ccc__model:active { transform: scale(0.97); }
.ui-ccc__model-face { display: inline-flex; align-items: center; gap: 6px; min-width: 0; }
.ui-ccc__model-name { max-width: 160px; overflow: hidden; text-overflow: ellipsis; }
.ui-ccc__model-face[data-morph] { animation: ui-ccc-model-in 460ms cubic-bezier(0.25, 1, 0.5, 1) both; }
.ui-ccc__model-face[data-morph] .ui-ccc__model-logo { animation: ui-ccc-logo-in 520ms cubic-bezier(0.25, 1, 0.5, 1) both; }
.ui-ccc__model-logo { display: grid; flex: none; place-items: center; width: 14px; height: 14px; color: var(--ui-ccc-strong); }
.ui-ccc__model-logo svg, .ui-ccc__option-logo svg { width: 100%; height: 100%; }
.ui-ccc__chevron { display: grid; flex: none; place-items: center; width: 16px; height: 16px; color: var(--ui-ccc-icon); }
.ui-ccc__chevron svg { width: 14px; height: 14px; transition: transform 220ms var(--ui-ccc-ease); }
.ui-ccc__model[aria-expanded="true"] .ui-ccc__chevron svg { transform: rotate(180deg); }

/* Send: the dark chip of the reference; empty, it falls back to a gray tile */
.ui-ccc__send {
  display: grid;
  place-items: center;
  flex: none;
  width: 28px;
  height: 28px;
  margin-left: 2px;
  border-radius: 8px;
  background: var(--ui-ccc-solid) !important;
  color: var(--ui-ccc-on-solid);
  transition: background-color 200ms ease, color 200ms ease, transform 160ms var(--ui-ccc-ease);
}
.ui-ccc__send svg { width: 16px; height: 16px; }
.ui-ccc__send:disabled { background: var(--ui-ccc-fill) !important; color: var(--ui-ccc-faint); cursor: default; }
.ui-ccc__send:not(:disabled):active { transform: scale(0.94); }

/* Recording: the trace, discard and keep take the place of the right group */
.ui-ccc__group--end { transition: opacity 220ms ease-out, transform 320ms var(--ui-ccc-ease); }
.ui-ccc__group--voice { gap: 6px; opacity: 0; transform: translateY(6px); pointer-events: none; }
.ui-ccc__body[data-recording="true"] .ui-ccc__group--end:not(.ui-ccc__group--voice) { opacity: 0; transform: translateY(-6px); pointer-events: none; }
.ui-ccc__body[data-recording="true"] .ui-ccc__group--voice { opacity: 1; transform: none; pointer-events: auto; }
.ui-ccc__trace { display: flex; align-items: center; gap: 3px; height: 20px; margin-right: 6px; }
.ui-ccc__trace > span { flex: none; width: 2px; border-radius: 1px; background: var(--ui-ccc-accent); transition: height 110ms ease-out; }
/* Discard: the white button with the hairline shadow */
.ui-ccc__button {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--ui-ccc-card) !important;
  box-shadow: var(--ui-ccc-shadow);
  color: var(--ui-ccc-ink);
  transition: background-color 160ms ease, transform 160ms var(--ui-ccc-ease);
}
.ui-ccc__button:hover { background: #fafafa !important; }
.ui-ccc__button:active { transform: scale(0.94); }
.ui-ccc__button svg { width: 16px; height: 16px; }

/* ---------- Last row: a folder to work in on the left, apps on the right – on a gray layer under the writing area ---------- */
.ui-ccc__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 36px;
  padding: 0 6px;
}
/* No tray: once a chat is under way, only the white writing area */
.ui-ccc[data-tray="off"] .ui-ccc__body { background: var(--ui-ccc-card); }
.ui-ccc[data-tray="off"] .ui-ccc__write { box-shadow: none; }
/* Your own last row: it lays itself out */
.ui-ccc__foot[data-custom] { display: block; height: auto; padding: 0; }
.ui-ccc__row {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  height: 26px;
  padding: 0 8px 0 7px;
  border-radius: 8px;
  font-size: 12px;
  line-height: 16px;
  white-space: nowrap;
  color: var(--ui-ccc-muted);
  transition: background-color 160ms ease, color 160ms ease, transform 160ms var(--ui-ccc-ease);
}
.ui-ccc__row:not(span):hover,
.ui-ccc__row[aria-expanded="true"] { background: var(--ui-ccc-tray-hover); color: var(--ui-ccc-ink); }
.ui-ccc__row:active { transform: scale(0.97); }
/* Narrow: the folder's name shortens first, the apps keep their size */
.ui-ccc__row--folder { flex: 0 1 auto; }
.ui-ccc__row-label { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ui-ccc__row--apps { flex: none; gap: 10px; margin-left: auto; }
.ui-ccc__logos { display: flex; align-items: center; gap: 6px; }
.ui-ccc__logo { display: grid; place-items: center; width: 13px; height: 13px; }
.ui-ccc__logo svg { width: 13px; height: 13px; }
.ui-ccc__folder { flex: none; width: 16px; height: 16px; }
.ui-ccc__folder svg { width: 100%; height: 100%; }
/* The logos and the folder sit a quarter pixel higher, so their middle meets the middle of the capitals */
.ui-ccc__row > :is(.ui-ccc__logos, .ui-ccc__folder) { translate: 0 -0.25px; }

/* ---------- Menus: grow out of the corner next to their button ---------- */
.ui-ccc__menu {
  --morph: 380ms cubic-bezier(0.32, 0.72, 0, 1);
  position: absolute;
  z-index: 5;
  width: 260px;
  transition: visibility 0s linear 0s;
}
.ui-ccc__menu[data-open="false"] { visibility: hidden; pointer-events: none; transition: visibility 0s linear 300ms; }
.ui-ccc__menu-panel {
  position: relative;
  display: flex;
  flex-direction: column;
  padding: 4px;
  border-radius: 10px;
  background: var(--ui-ccc-card);
  box-shadow: var(--ui-ccc-shadow-pop);
  outline: none;
  clip-path: inset(-40px -40px -40px -40px round 10px);
  transition: clip-path var(--morph);
  /* A long list scrolls inside the panel */
  max-height: 340px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.ui-ccc__menu[data-placing="true"] .ui-ccc__menu-panel { transition: none !important; }
.ui-ccc__menu[data-open="false"] .ui-ccc__menu-panel {
  clip-path: inset(var(--from-top) 0 var(--from-bottom) var(--from-left) round var(--from-radius));
  transition: clip-path 260ms cubic-bezier(0.4, 0, 0.2, 1);
}
.ui-ccc__menu-panel > * { transition: opacity 220ms ease-out 100ms, transform 360ms var(--ui-ccc-ease) 60ms; }
.ui-ccc__menu[data-open="false"] .ui-ccc__menu-panel > * { opacity: 0; transition: opacity 120ms ease-in; }
.ui-ccc__menu[data-open="false"] .ui-ccc__option { transform: translateY(4px); }
.ui-ccc__menu[data-open="false"][data-up="false"] .ui-ccc__option { transform: translateY(-4px); }
.ui-ccc__menu-panel:focus-visible { outline: none; }
/* Use the same menu in forms and dialogs, with collision bounds from the portal. */
.ui-ccc__approval-popup {
  z-index: 50;
  width: min(468px, var(--radix-popover-content-available-width, calc(100vw - 16px)));
  font-family: var(--aui-font, inherit);
  --approval-morph-x: 0;
  --approval-morph-top: 0;
  --approval-morph-bottom: calc(100% - var(--radix-popover-trigger-height, 28px));
}
.ui-ccc__approval-popup[data-align="end"] {
  --approval-morph-x: calc(100% - var(--radix-popover-trigger-width, 28px));
}
.ui-ccc__approval-popup[data-side="top"] {
  --approval-morph-top: calc(100% - var(--radix-popover-trigger-height, 28px));
  --approval-morph-bottom: 0;
}
.ui-ccc__approval-popup .ui-ccc__menu { position: relative; width: 100%; }
.ui-ccc__approval-popup .ui-ccc__menu-panel {
  max-height: min(340px, var(--radix-popover-content-available-height, 340px));
  --approval-clip: inset(var(--approval-morph-top) 0 var(--approval-morph-bottom) var(--approval-morph-x) round 6px);
  --from-top: var(--approval-morph-top);
  --from-bottom: var(--approval-morph-bottom);
  --from-left: var(--approval-morph-x);
  --from-radius: 6px;
}
.ui-ccc__approval-popup[data-state="open"] .ui-ccc__menu-panel { animation: ui-ccc-approval-in var(--morph); }
.ui-ccc__approval-popup[data-state="closed"] { animation: ui-ccc-approval-out 260ms ease both; }
@keyframes ui-ccc-approval-in { from { clip-path: var(--approval-clip); } }
@keyframes ui-ccc-approval-out { to { opacity: 0; } }
/* The plus menu above the composer: as round as it, the composer's own hairline instead of a lifted shadow,
   and the list fades out toward its lower edge */
.ui-ccc__menu[data-above] .ui-ccc__menu-panel { border-radius: 16px; box-shadow: var(--ui-ccc-shadow); }
.ui-ccc__menu[data-above]:not([data-open="false"]) .ui-ccc__menu-panel { clip-path: inset(-2px round 16px); }
.ui-ccc__menu[data-above] .ui-ccc__menu-panel[data-more]::after {
  content: "";
  position: sticky;
  bottom: -4px;
  flex: none;
  height: 28px;
  margin: -28px -4px -4px;
  background: linear-gradient(to bottom, color-mix(in srgb, var(--ui-ccc-card) 0%, transparent), var(--ui-ccc-card) 90%);
  pointer-events: none;
}
.ui-ccc__menu-fill {
  position: absolute;
  left: 4px;
  right: 4px;
  top: 0;
  border-radius: 6px;
  background: var(--ui-ccc-fill);
  pointer-events: none;
  transition: ${menuFillGlide};
}
.ui-ccc__menu-fill[data-glide="false"] { transition: ${menuFillFade}; }
.ui-ccc__option { position: relative; display: flex; align-items: flex-start; gap: 10px; padding: 6px 8px; border-radius: 6px; cursor: pointer; }
.ui-ccc__option-logo { display: grid; place-items: center; flex: none; width: 16px; height: 16px; margin-top: 2px; color: var(--ui-ccc-icon); }
.ui-ccc__option-text { display: flex; flex-direction: column; flex: 1; min-width: 0; }
/* Names in the body text: 13px regular in the ink gray – the picked one in medium and full black */
.ui-ccc__option-name { overflow: hidden; text-align: start; font-size: 13px; font-weight: 400; line-height: 20px; white-space: nowrap; text-overflow: ellipsis; color: var(--ui-ccc-ink); }
.ui-ccc__option[aria-selected="true"] .ui-ccc__option-name { color: var(--ui-ccc-strong); }
.ui-ccc__option-desc { text-align: start; font-size: 12px; line-height: 16px; color: var(--ui-ccc-hint); }
.ui-ccc__option-check { flex: none; width: 16px; height: 16px; margin-top: 2px; color: var(--ui-ccc-ink); opacity: 0; transform: scale(0.6); transition: opacity 160ms ease-out, transform 260ms var(--ui-ccc-ease-pop); }
.ui-ccc__option-check svg { width: 100%; height: 100%; }
.ui-ccc__option[data-checked] .ui-ccc__option-check { opacity: 1; transform: none; }
/* Full access: only its icon and name in red, the line under it stays gray */
.ui-ccc__option[data-tone="alert"] :is(.ui-ccc__option-logo, .ui-ccc__option-name) { color: var(--ui-ccc-alert); }
/* The plus menu: one line per row, the description beside the name */
.ui-ccc__menu[data-inline] .ui-ccc__option-text { flex-direction: row; align-items: baseline; gap: 8px; }
.ui-ccc__menu[data-inline] .ui-ccc__option-desc { overflow: hidden; font-size: 13px; line-height: 20px; white-space: nowrap; text-overflow: ellipsis; }
/* A question with a link on top, titles over the sections */
.ui-ccc__menu-head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; padding: 6px 8px 4px; font-size: 12px; line-height: 16px; color: var(--ui-ccc-hint); }
.ui-ccc__menu-link { flex: none; font-size: 12px; color: var(--ui-ccc-muted) !important; transition: color 140ms ease; }
.ui-ccc__menu-link:hover { color: var(--ui-ccc-ink) !important; text-decoration: underline; text-underline-offset: 3px; }
.ui-ccc__menu-section { display: flex; flex-direction: column; }
.ui-ccc__menu-section + .ui-ccc__menu-section { margin-top: 4px; }
.ui-ccc__menu-title { padding: 6px 8px 2px; font-size: 12px; line-height: 16px; color: var(--ui-ccc-muted); }

.ui-ccc__sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; border: 0; }

@keyframes ui-ccc-model-in { from { opacity: 0; filter: blur(3px); transform: translateY(30%); } }
@keyframes ui-ccc-logo-in { from { opacity: 0; transform: scale(0.6) rotate(-12deg); } }

/* Narrow containers: the approval button keeps just its icon */
.ui-ccc__approval[data-icon-only] { padding: 0; width: 28px; justify-content: center; }
.ui-ccc__approval[data-icon-only] .ui-ccc__approval-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@container (max-width: 400px) {
  .ui-ccc .ui-ccc__approval { padding: 0; width: 28px; justify-content: center; }
  .ui-ccc .ui-ccc__approval-text { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
}
/* Touch screens: taller hit targets */
@media (pointer: coarse) {
  .ui-ccc__icon-btn, .ui-ccc__send, .ui-ccc__button { width: 34px; height: 34px; }
  .ui-ccc__model, .ui-ccc__approval { height: 34px; }
  .ui-ccc__foot { height: 42px; }
  .ui-ccc__row { height: 32px; }
}
@media (pointer: coarse) {
  .ui-ccc__approval[data-icon-only] { width: 34px; }
  @container (max-width: 400px) { .ui-ccc .ui-ccc__approval { width: 34px; } }
}
.ui-ccc__approval[data-comfortable] { height: 36px; }
.ui-ccc__approval[data-comfortable][data-icon-only] { width: 36px; }
@media (prefers-reduced-motion: reduce) {
  .ui-ccc *, .ui-ccc *::after, .ui-ccc__approval, .ui-ccc__approval *, .ui-ccc__approval-popup, .ui-ccc__approval-popup * { animation: none !important; transition-duration: 1ms !important; transition-delay: 0ms !important; }
}

/* Text fields: no focus box while typing – also against global :focus-visible rules of the host page */
.ui-ccc textarea:focus-visible { outline: none; }

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) :is(.ui-ccc, .ui-ccc__approval, .ui-ccc__approval-popup) {
  --ui-ccc-card: var(--aui-surface, #1c1c1e);
  --ui-ccc-strong: #ffffff;
  --ui-ccc-ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --ui-ccc-text: var(--aui-muted, rgba(255, 255, 255, 0.62));
  --ui-ccc-muted: var(--aui-muted, rgba(255, 255, 255, 0.46));
  --ui-ccc-faint: var(--aui-placeholder, rgba(255, 255, 255, 0.3));
  --ui-ccc-hint: var(--aui-placeholder, rgba(255, 255, 255, 0.36));
  --ui-ccc-icon: var(--aui-muted, rgba(255, 255, 255, 0.5));
  --ui-ccc-line: var(--aui-border, rgba(255, 255, 255, 0.08));
  --ui-ccc-fill: rgba(255, 255, 255, 0.08);
  --ui-ccc-wash: rgba(255, 255, 255, 0.04);
  --ui-ccc-tray: #161618;
  --ui-ccc-tray-hover: rgba(255, 255, 255, 0.05);
  --ui-ccc-solid: var(--aui-primary, rgba(255, 255, 255, 0.92));
  --ui-ccc-on-solid: var(--aui-on-primary, #161618);
  --ui-ccc-accent: var(--aui-blue, #4fb0fe);
  --ui-ccc-alert: var(--aui-danger, #ff8a7a);
  --ui-ccc-alert-wash: color-mix(in srgb, var(--aui-red, #ff6b5f) 14%, transparent);
  --ui-ccc-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.4);
  --ui-ccc-shadow-pop: 0 0 0 0.5px rgba(255, 255, 255, 0.12), 0 12px 28px -10px rgba(0, 0, 0, 0.6);
  --ui-ccc-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
}
:where(.dark, [data-theme="dark"]) .ui-ccc__button:hover { background: #232326 !important; }
`;
