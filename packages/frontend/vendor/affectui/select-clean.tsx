// components/ui/select-clean.tsx
"use client";

import { Check, ChevronDown } from "lucide-react";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";

/*
 * Select – clean style.
 * Pick one option from a list: a field in the Text Field's look that opens a list under it (or above, when there is
 * no room), options with an icon and a quiet second line, a check on the chosen one and a soft highlight that glides
 * to where the pointer or the arrow keys are. Typing a letter jumps to the option. The list sits in the top layer,
 * so a card's overflow never cuts it. Styles are bundled with the other controls in shared/styles/index.css.
 */

export type SelectOption = {
  value: string;
  label: string;
  /** A quiet second line under the label */
  description?: string;
  /** A 16px icon before the label, e.g. an inline SVG */
  icon?: ReactNode;
  disabled?: boolean;
};

export type SelectProps = {
  options: SelectOption[];
  /** The chosen value – makes it controlled */
  value?: string | null;
  defaultValue?: string | null;
  /** Start loading dynamic options only when the list is opened. */
  onOpen?: () => void;
  onChange?: (value: string, option: SelectOption) => void;
  /** Shown while nothing is chosen */
  placeholder?: string;
  /** Shown above the field and tied to it */
  label?: ReactNode;
  /** A quiet line under the field – the error takes its place while there is one */
  hint?: ReactNode;
  /** Marks the field invalid and shows this under it, in place of the hint */
  error?: ReactNode;
  /** "Optional" next to the label */
  optional?: boolean;
  /** sm 28 · md 32 · lg 36 high */
  size?: "sm" | "md" | "lg";
  disabled?: boolean;
  /** Sends the value with a form, through a hidden input */
  name?: string;
  required?: boolean;
  id?: string;
  className?: string;
  "aria-label"?: string;
  ref?: Ref<HTMLButtonElement>;
};

export function Select({
  options,
  value: valueProp,
  defaultValue = null,
  onOpen,
  onChange,
  placeholder = "Choose…",
  label,
  hint,
  error,
  optional = false,
  size = "md",
  disabled = false,
  name,
  required,
  id,
  className,
  "aria-label": ariaLabel,
  ref,
}: SelectProps) {
  const autoId = useId();
  const triggerId = id ?? `${autoId}-trigger`;
  const listId = `${autoId}-list`;
  const labelId = `${autoId}-label`;
  const messageId = `${autoId}-message`;
  const optionId = (i: number) => `${autoId}-option-${i}`;

  const [own, setOwn] = useState<string | null>(defaultValue);
  const value = valueProp !== undefined ? valueProp : own;
  const chosen = options.find((o) => o.value === value) ?? null;

  const [open, setOpen] = useState(false);
  if (open && disabled) setOpen(false);
  // 目录异步返回时排序可能变化，键盘焦点始终跟随选项的实际值。
  const [activeValue, setActiveValue] = useState<string>();
  const active = options.findIndex((option) => option.value === activeValue);
  const setActive = (index: number) => setActiveValue(options[index]?.value);
  const [place, setPlace] = useState<{
    offset: number;
    left: number;
    width: number;
    maxHeight: number;
    up: boolean;
  } | null>(null);
  const [glow, setGlow] = useState<{ top: number; height: number } | null>(
    null,
  );

  const trigger = useRef<HTMLButtonElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const typed = useRef({ text: "", at: 0 });

  const invalid = Boolean(error);
  const message = shows(error) ? error : shows(hint) ? hint : null;
  const scale = SIZES.includes(size) ? size : "md";
  const enabled = (i: number) => Boolean(options[i] && !options[i].disabled);

  const first = () => options.findIndex((o) => !o.disabled);
  const last = () => {
    for (let i = options.length - 1; i >= 0; i--) if (enabled(i)) return i;
    return -1;
  };
  const step = (from: number, dir: 1 | -1) => {
    for (let i = from + dir; i >= 0 && i < options.length; i += dir)
      if (enabled(i)) return i;
    return from;
  };

  const show = () => {
    if (disabled || !options.length) return;
    onOpen?.();
    setActiveValue(value ?? options[first()]?.value);
    setOpen(true);
  };
  const hide = (focusBack = true) => {
    setOpen(false);
    setGlow(null);
    setPlace(null);
    if (focusBack) trigger.current?.focus({ preventScroll: true });
  };
  const pick = (i: number) => {
    const o = options[i];
    if (disabled || !o || o.disabled) return;
    if (valueProp === undefined) setOwn(o.value);
    if (o.value !== value) onChange?.(o.value, o);
    hide();
  };

  // Where the list goes: under the field, or above it when there is more room there; as wide as the field
  const measure = () => {
    const t = trigger.current;
    if (!t) return;
    const r = t.getBoundingClientRect();
    // 客户区坐标已包含界面缩放，浮层的 fixed 偏移量仍用布局像素。
    const zoom = t.currentCSSZoom || 1;
    const viewportWidth = window.innerWidth / zoom;
    const viewportHeight = window.innerHeight / zoom;
    const gap = 4;
    const edge = 8;
    const below = viewportHeight - r.bottom / zoom - gap - edge;
    const above = r.top / zoom - gap - edge;
    const want = Math.min(list.current?.scrollHeight ?? 280, 288);
    const up = below < Math.min(want, 160) && above > below;
    const width = Math.min(
      Math.max(r.width / zoom, 180),
      Math.max(0, viewportWidth - 2 * edge),
    );
    const left = Math.min(
      Math.max(edge, r.left / zoom),
      viewportWidth - width - edge,
    );
    setPlace({
      offset: up ? viewportHeight - r.top / zoom + gap : r.bottom / zoom + gap,
      left,
      width,
      maxHeight: Math.max(0, Math.min(288, up ? above : below)),
      up,
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    const el = list.current;
    // The top layer, so no overflow cuts it and no z-index fights it
    if (el && "showPopover" in el && !el.matches(":popover-open"))
      el.showPopover();
    const update = (event: Event) => {
      if (event.target !== el) measure();
    };
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
      if (el && "hidePopover" in el && el.matches(":popover-open"))
        el.hidePopover();
    };
  }, [open]);

  useLayoutEffect(() => {
    if (open) measure();
  }, [open, options.length]);

  // A press anywhere else closes it, without taking the focus back
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (trigger.current?.contains(target) || list.current?.contains(target))
        return;
      hide(false);
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [open]);

  // The highlight glides to the active option, and the list scrolls it into view
  useLayoutEffect(() => {
    if (!open || active < 0) return;
    const row = list.current?.querySelector<HTMLElement>(
      `[data-index="${active}"]`,
    );
    if (!row) return;
    setGlow({ top: row.offsetTop, height: row.offsetHeight });
    row.scrollIntoView?.({ block: "nearest" });
  }, [active, open, place]);

  // Typing letters jumps to the next option that starts with them, like a native select
  const typeahead = (key: string) => {
    const now = Date.now();
    typed.current.text =
      now - typed.current.at > 700 ? key : typed.current.text + key;
    typed.current.at = now;
    const q = typed.current.text.toLowerCase();
    const start = open ? active : options.findIndex((o) => o.value === value);
    const order = [...options.keys()].map(
      (k) =>
        (k + start + (q.length === 1 ? 1 : 0) + options.length) %
        options.length,
    );
    const hit = order.find(
      (i) => enabled(i) && options[i]?.label.toLowerCase().startsWith(q),
    );
    if (hit === undefined) return;
    if (open) setActive(hit);
    else pick(hit);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (!open) {
      if (
        e.key === "ArrowDown" ||
        e.key === "ArrowUp" ||
        e.key === "Enter" ||
        e.key === " "
      ) {
        e.preventDefault();
        show();
      } else if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey)
        typeahead(e.key);
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActive(step(active, 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActive(active < 0 ? last() : step(active, -1));
        break;
      case "Home":
      case "PageUp":
        e.preventDefault();
        setActive(first());
        break;
      case "End":
      case "PageDown":
        e.preventDefault();
        setActive(last());
        break;
      case "Enter":
      case " ":
        e.preventDefault();
        if (e.key === " " && Date.now() - typed.current.at < 700)
          typeahead(" ");
        else pick(active);
        break;
      case "Escape":
        e.preventDefault();
        hide();
        break;
      case "Tab":
        hide(false);
        break;
      default:
        if (e.key.length === 1 && !e.metaKey && !e.ctrlKey && !e.altKey)
          typeahead(e.key);
    }
  };

  return (
    <div
      className={["ui-settings-select", className].filter(Boolean).join(" ")}
      data-size={scale}
      data-open={open || undefined}
      data-invalid={invalid || undefined}
      data-disabled={disabled || undefined}
    >
      {/* React 19 hoists this into <head> once, no matter how many selects render */}
      {label != null && (
        <div className="ui-settings-select__head">
          <label
            className="ui-settings-select__label"
            id={labelId}
            htmlFor={triggerId}
          >
            {label}
          </label>
          {optional && (
            <span className="ui-settings-select__optional">Optional</span>
          )}
        </div>
      )}
      <button
        ref={(el) => {
          trigger.current = el;
          if (typeof ref === "function") ref(el);
          else if (ref) ref.current = el;
        }}
        id={triggerId}
        type="button"
        className="ui-settings-select__field"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          open && active >= 0 ? optionId(active) : undefined
        }
        aria-label={ariaLabel}
        aria-labelledby={
          ariaLabel
            ? undefined
            : label != null
              ? `${labelId} ${triggerId}`
              : undefined
        }
        aria-describedby={message ? messageId : undefined}
        aria-invalid={invalid || undefined}
        aria-required={required || undefined}
        disabled={disabled}
        onClick={() => (open ? hide() : show())}
        onKeyDown={onKeyDown}
      >
        {chosen?.icon && (
          <span className="ui-settings-select__icon" aria-hidden="true">
            {chosen.icon}
          </span>
        )}
        <span
          className="ui-settings-select__value"
          data-empty={chosen ? undefined : ""}
          title={chosen?.label}
        >
          {chosen ? chosen.label : placeholder}
        </span>
        <span className="ui-settings-select__chevron" aria-hidden="true">
          <ChevronDown size={14} strokeWidth={1.5} aria-hidden />
        </span>
      </button>
      {name && <input type="hidden" name={name} value={value ?? ""} />}
      {open && (
        <div
          ref={list}
          id={listId}
          className="ui-settings-select__list"
          role="listbox"
          aria-labelledby={label != null ? labelId : undefined}
          aria-label={label == null ? (ariaLabel ?? placeholder) : undefined}
          popover={
            typeof HTMLElement !== "undefined" &&
            "showPopover" in HTMLElement.prototype
              ? "manual"
              : undefined
          }
          data-up={place?.up || undefined}
          style={
            place
              ? {
                  top: place.up ? undefined : place.offset,
                  bottom: place.up ? place.offset : undefined,
                  left: place.left,
                  width: place.width,
                  maxHeight: place.maxHeight,
                }
              : undefined
          }
          onPointerLeave={() => setActive(-1)}
        >
          {glow && active >= 0 && (
            <span
              className="ui-settings-select__glow"
              aria-hidden="true"
              style={{
                transform: `translateY(${glow.top}px)`,
                height: glow.height,
              }}
            />
          )}
          {options.map((o, i) => (
            <div
              key={o.value}
              id={optionId(i)}
              className="ui-settings-select__option"
              role="option"
              data-index={i}
              title={o.label}
              aria-selected={o.value === value}
              aria-disabled={o.disabled || undefined}
              data-active={i === active || undefined}
              onPointerMove={() => o.disabled || i === active || setActive(i)}
              onPointerDown={(e) => e.preventDefault()}
              onClick={() => pick(i)}
            >
              {o.icon && (
                <span className="ui-settings-select__icon" aria-hidden="true">
                  {o.icon}
                </span>
              )}
              <span className="ui-settings-select__text">
                <span className="ui-settings-select__option-label">
                  {o.label}
                </span>
                {o.description && (
                  <span className="ui-settings-select__option-hint">
                    {o.description}
                  </span>
                )}
              </span>
              <span className="ui-settings-select__check" aria-hidden="true">
                {o.value === value && (
                  <Check size={14} strokeWidth={1.5} aria-hidden />
                )}
              </span>
            </div>
          ))}
        </div>
      )}
      {message && (
        <p
          className="ui-settings-select__message"
          id={messageId}
          key={shows(error) ? "error" : "hint"}
          aria-live={shows(error) ? "polite" : undefined}
        >
          {message}
        </p>
      )}
    </div>
  );
}

const SIZES = ["sm", "md", "lg"];
/** Text or an element – not true, false, null or an empty string */
const shows = (v: ReactNode) => v != null && typeof v !== "boolean" && v !== "";
