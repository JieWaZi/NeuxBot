"use client";

import {
  memo,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type MouseEventHandler,
  type SyntheticEvent,
} from "react";

import { IconButton } from "./icon-button-clean";
import { Link } from "react-router-dom";

// affectUI Command Menu Clean。宿主提供已排序的分组和真实路由，避免再按标题过滤服务端结果。
export type Command = {
  id: string;
  label: string;
  hint?: string;
  logo?: ReactNode;
  icon?: ReactNode;
  to: string;
  onClick: MouseEventHandler<HTMLAnchorElement>;
};
export type CommandGroup = { id: string; label: string; commands: Command[] };
export type CommandMenuProps = {
  groups: CommandGroup[];
  query: string;
  onQueryChange: (query: string) => void;
  placeholder: string;
  label: string;
  resultsLabel: string;
  jumpLabel: string;
  openLabel: string;
  moveLabel: string;
  clearLabel: string;
  icons?: { search: ReactNode; enter: ReactNode; clear: ReactNode };
  close: ReactNode;
  children: ReactNode;
};
/** Lowercase and without accents, so "munchen" finds "München" */
const fold = (s: string) =>
  s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
/** First whole letter or digit – no half emoji */
const initial = (s: string) =>
  (s.match(/[\p{L}\p{N}]/u)?.[0] ?? "").toUpperCase();

/** The typed text, bold where it matches */
function Highlight({ text, query }: { text: string; query: string }) {
  const folded = fold(text);
  const needle = fold(query);
  // Only mark when folding kept every character in place – otherwise the mark would land on the wrong letters
  const i =
    needle && folded.length === text.length ? folded.indexOf(needle) : -1;
  if (i < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, i)}
      <mark>{text.slice(i, i + needle.length)}</mark>
      {text.slice(i + needle.length)}
    </>
  );
}

/** A command with a key of its own, so duplicate or odd ids never collide */
type Row = Command & { key: string; n: number };

/** A broken image logo falls back to the command's first letter */
const onBroken = (e: SyntheticEvent<HTMLElement>) => {
  e.currentTarget.dataset.broken = "";
};

type ItemProps = {
  cmd: Row;
  domId: string;
  selected: boolean;

  mod: string;
  q: string;
  on: { current: { move: (cmd: Row) => void } };
};

/** One row – memoized, so moving the highlight through thousands of commands only redraws two rows */
const Item = memo(function Item({
  cmd,
  domId,
  selected,
  mod,
  q,
  on,
}: ItemProps) {
  const keys = cmd.n ? [mod, String(cmd.n)] : undefined;
  return (
    <Link
      id={domId}
      data-key={cmd.key}
      to={cmd.to}
      aria-label={cmd.label}
      aria-description={cmd.hint}
      data-selected={selected}
      className="ui-cmc__item"
      tabIndex={-1}
      onMouseMove={() => on.current.move(cmd)}
      onFocus={() => on.current.move(cmd)}
      onClick={cmd.onClick}
    >
      {cmd.logo ? (
        <span
          className="ui-cmc__logo"
          data-letter={initial(cmd.label)}
          onErrorCapture={onBroken}
        >
          {cmd.logo}
        </span>
      ) : (
        <span
          className="ui-cmc__icon"
          data-letter={initial(cmd.label)}
          onErrorCapture={onBroken}
        >
          {cmd.icon}
        </span>
      )}
      <span className="ui-cmc__text">
        <span className="ui-cmc__name" dir="auto" title={cmd.label}>
          <Highlight text={cmd.label} query={q} />
        </span>
        {cmd.hint && (
          <span className="ui-cmc__hint" dir="auto" title={cmd.hint}>
            <Highlight text={cmd.hint} query={q} />
          </span>
        )}
      </span>
      {keys && (
        <span className="ui-cmc__keys" aria-hidden="true">
          {keys.map((k, i) => (
            <kbd key={i}>{k}</kbd>
          ))}
        </span>
      )}
    </Link>
  );
});

const isMac = () =>
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad/.test(navigator.platform);

export function CommandMenu({
  groups,
  query,
  onQueryChange,
  placeholder,
  label,
  resultsLabel,
  jumpLabel,
  openLabel,
  moveLabel,
  clearLabel,
  icons,
  close,
  children,
}: CommandMenuProps) {
  const id = "ui-cmc" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const input = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [listHeight, setListHeight] = useState(0);

  const [active, setActive] = useState<string | null>(null);

  const [pill, setPill] = useState<{ y: number; h: number } | null>(null);
  // The highlight shows while the pointer is over the list or the keyboard moves – leaving the list fades it out
  const [lit, setLit] = useState(true);
  const mod = isMac() ? "⌘" : "Ctrl";

  const q = query.trim();
  const shown = useMemo(() => {
    let position = 0;
    return groups
      .filter((group) => group.commands.length)
      .map((group) => ({
        ...group,
        key: group.id,
        commands: group.commands.map((cmd, index) => ({
          ...cmd,
          position: position++,
          key: cmd.id,
          n: group.id === "suggestions" && index < 5 ? index + 1 : 0,
        })),
      }));
  }, [groups]);
  const order = useMemo(
    () => shown.flatMap((group) => group.commands),
    [shown],
  );
  const suggestions = order.filter((cmd) => cmd.n);
  const current = order.find((cmd) => cmd.key === active) ?? order[0];
  const currentIndex = current?.position ?? -1;
  const rowAt = (index: number) =>
    listRef.current?.querySelectorAll<HTMLElement>(".ui-cmc__item")[index];
  // Keyboard moves keep the active row in view; the mouse never scrolls the list
  const byKeyboard = useRef(false);

  // The highlight glides to the active row
  useLayoutEffect(() => {
    const list = listRef.current;
    const row = rowAt(currentIndex);
    if (!list || !row) return setPill(null);
    setPill({ y: row.offsetTop, h: row.offsetHeight });
    if (!byKeyboard.current) return;
    byKeyboard.current = false;
    // Scroll only the list (never the page), keeping a little room and the group title above the first row in view
    const pad = 8;
    const label = row.previousElementSibling?.classList.contains(
      "ui-cmc__label",
    )
      ? (row.previousElementSibling as HTMLElement).offsetHeight
      : 0;
    const top = row.offsetTop - pad - label;
    const bottom = row.offsetTop + row.offsetHeight + pad;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight)
      list.scrollTop = bottom - list.clientHeight;
  }, [current?.key, currentIndex, order.length, shown.length]);

  // The list's height follows its rows (up to its max height), so searching makes the menu glide smaller, not jump
  useLayoutEffect(() => {
    const list = listRef.current;
    const inner = innerRef.current;
    if (!list || !inner) return;
    const measure = () => {
      const style = getComputedStyle(list);
      const pad =
        (parseFloat(style.paddingTop) || 0) +
        (parseFloat(style.paddingBottom) || 0);
      const max = parseFloat(style.maxHeight) || Infinity;
      setListHeight(Math.min(inner.offsetHeight + pad, max));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(inner);
    return () => ro.disconnect();
  }, []);

  const on = useRef({ move: (_: Row) => {} });
  on.current = {
    move: (cmd) => {
      setLit(true);
      setActive(cmd.key);
    },
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (
      (e.metaKey || e.ctrlKey) &&
      !e.altKey &&
      !e.shiftKey &&
      /^[1-5]$/.test(e.key)
    ) {
      const cmd = suggestions[Number(e.key) - 1];
      if (cmd) {
        e.preventDefault();
        rowAt(cmd.position)?.click();
      }
      return;
    }
    if (!current || e.target !== input.current) return;
    if (e.key === "Enter") {
      e.preventDefault();
      rowAt(currentIndex)?.click();
      return;
    }
    let next: Row | undefined;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const step = e.key === "ArrowDown" ? 1 : -1;
      next = order[(currentIndex + step + order.length) % order.length];
    } else if (e.key === "Tab" && shown.length > 1) {
      const g = shown.findIndex((group) => group.commands.includes(current));
      const dest = g + (e.shiftKey ? -1 : 1);
      // 分组末尾保留通向加载和重试按钮的键盘路径。
      if (
        (dest < 0 || dest >= shown.length) &&
        innerRef.current?.querySelector("button:enabled")
      )
        return;
      next = shown[(dest + shown.length) % shown.length]?.commands[0];
    }
    if (!next) return;
    e.preventDefault();
    byKeyboard.current = true;
    setLit(true);
    setActive(next.key);
  };
  return (
    <div className="ui-cmc" onKeyDown={onKeyDown}>
      {/* React 19 hoists this into <head> once, no matter how many instances render */}
      <style href="ui-command-menu-clean" precedence="default">
        {css}
      </style>

      <div className="ui-cmc__card">
        <div className="ui-cmc__search">
          {icons?.search ?? (
            <svg viewBox="0 0 16 16" aria-hidden="true">
              <circle cx="7.25" cy="7.25" r="4.75" />
              <path d="m13.5 13.5-2.9-2.9" />
            </svg>
          )}
          <input
            ref={input}
            value={query}
            dir="auto"
            placeholder={placeholder}
            aria-label={label}
            maxLength={120}
            role="searchbox"

            aria-controls={`${id}-list`}
            aria-activedescendant={
              current ? `${id}-${currentIndex}` : undefined
            }
            onChange={(e) => {
              onQueryChange(e.target.value);
              if (listRef.current) listRef.current.scrollTop = 0;
              setLit(true);
              setActive(null);
            }}
          />
          <kbd className="ui-cmc__enter" aria-hidden="true">
            {icons?.enter ?? (
              <svg viewBox="0 0 16 16">
                <path d="M12.5 4v3a2 2 0 0 1-2 2h-7M6 6.5 3.5 9 6 11.5" />
              </svg>
            )}
          </kbd>
          {query && (
            <IconButton
              label={clearLabel}
              size="sm"
              onClick={() => {
                onQueryChange("");
                setActive(null);
                setLit(true);
                if (listRef.current) listRef.current.scrollTop = 0;
                input.current?.focus();
              }}
              icon={
                icons?.clear ?? (
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor">
                    <path d="m4 4 8 8m0-8-8 8" />
                  </svg>
                )
              }
            />
          )}
        </div>

        <div
          ref={listRef}
          id={`${id}-list`}
          className="ui-cmc__list"
          role="region"
          aria-label={resultsLabel}
          style={listHeight ? { height: listHeight } : undefined}
          onMouseLeave={() => setLit(false)}
        >
          {pill && (
            <span
              className="ui-cmc__pill"
              data-lit={lit || undefined}
              style={{ transform: `translateY(${pill.y}px)`, height: pill.h }}
              aria-hidden="true"
            />
          )}
          <div ref={innerRef} className="ui-cmc__inner">
            {shown.map((group) => (
              <div
                key={group.key}
                role="group"
                aria-label={group.label}
                className="ui-cmc__group"
              >
                {group.label && (
                  <span className="ui-cmc__label" dir="auto">
                    {group.label}
                  </span>
                )}
                {group.commands.map((cmd) => (
                  <Item
                    key={cmd.key}
                    cmd={cmd}
                    domId={`${id}-${cmd.position}`}
                    selected={cmd.key === current?.key}

                    mod={mod}
                    q={q}
                    on={on}
                  />
                ))}
              </div>
            ))}
            {children}
          </div>
        </div>

        <footer className="ui-cmc__foot">
          <span className="ui-cmc__tip">
            {shown.length > 1 ? (
              <>
                <kbd>Tab</kbd>
                {jumpLabel}
              </>
            ) : (
              <>
                <kbd>↑</kbd>
                <kbd>↓</kbd>
                {moveLabel}
              </>
            )}
          </span>
          {close}
          <span className="ui-cmc__foot-right">
            <span className="ui-cmc__keys">
              <kbd>{mod}</kbd>
              <kbd>K</kbd>
            </span>
            {openLabel}
          </span>
        </footer>
      </div>
    </div>
  );
}
const css = /* css */ `
/* Colors and motion as variables – override them on .ui-cmc */
.ui-cmc {
  --ui-cmc-card: var(--aui-overlay, #ffffff);
  --ui-cmc-ink: var(--aui-ink, rgba(0, 0, 0, 0.88));
  --ui-cmc-strong: #000000;
  --ui-cmc-text: var(--aui-muted, rgba(0, 0, 0, 0.61));
  --ui-cmc-muted: var(--aui-muted, rgba(0, 0, 0, 0.45));
  --ui-cmc-faint: var(--aui-placeholder, rgba(0, 0, 0, 0.27));
  --ui-cmc-icon: var(--aui-muted, rgba(0, 0, 0, 0.447));
  --ui-cmc-line: var(--aui-border, rgba(0, 0, 0, 0.06));
  --ui-cmc-line-strong: var(--aui-border-strong, rgba(0, 0, 0, 0.1));
  --ui-cmc-active: var(--aui-subtle, rgba(0, 0, 0, 0.06));
  --ui-cmc-tile: #ffffff;
  --ui-cmc-tile-ring: rgba(0, 0, 0, 0.1);
  --ui-cmc-mark: rgba(0, 96, 226, 0.12);
  --ui-cmc-accent: rgba(0, 96, 226, 0.765);
  --ui-cmc-ok: var(--aui-success, #1e8a4f);
  /* Strokes are shadows: a 0.5px hairline plus a soft lift, like a popover */
  --ui-cmc-shadow: var(--aui-shadow-popover, 0 0 0 0.5px var(--aui-border, rgba(0, 0, 0, 0.08)), 0 12px 28px -10px rgba(0, 0, 0, 0.16), 0 1px 2px 0 rgba(0, 0, 0, 0.05));
  --ui-cmc-ease: var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1));
  box-sizing: border-box;
  container-type: inline-size;
  min-height:0; display:grid; grid-template-rows:minmax(0,1fr);
  /* One column that can shrink – a long confirmation never widens the menu */
  grid-template-columns: minmax(0, 1fr);
  width: 100%;
  max-width: 600px;
  font-family: var(--aui-font, "Inter", "InterVariable", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 20px;
  font-weight: 400;
  color: var(--ui-cmc-ink);
  -webkit-font-smoothing: antialiased;
}
.ui-cmc *, .ui-cmc *::before, .ui-cmc *::after { box-sizing: border-box; }
.ui-cmc__item:focus-visible {outline: 2px solid var(--aui-focus,var(--ui-cmc-accent));outline-offset:-2px;}
:where(.ui-cmc) svg { display: block; flex: none; }

/* One white panel: search, results and the last row – the edge is a shadow, not a border */
.ui-cmc__card { display:flex;flex-direction:column; overflow: hidden; border-radius: calc(var(--aui-radius-lg, 10px) + 2px); background: var(--ui-cmc-card); box-shadow: var(--ui-cmc-shadow); }

/* Search row */
.ui-cmc__search { flex:none; display: flex; align-items: center; gap: 12px; height: 48px; padding: 0 12px 0 14px; border-bottom: 0.5px solid var(--ui-cmc-line); cursor: text; }
.ui-cmc__search > svg { width: 16px; height: 16px; fill: none; stroke: var(--ui-cmc-icon); stroke-width: 1.1; stroke-linecap: round; }
.ui-cmc__search input { flex: 1; min-width: 0; height: 20px; padding: 0; border: 0; background: transparent; font: inherit; font-size: 13px; line-height: 20px; color: var(--ui-cmc-ink); caret-color: var(--ui-cmc-accent); outline: none; }
.ui-cmc__search input::placeholder { color: var(--ui-cmc-faint); }
.ui-cmc__search input:focus-visible { outline: none; }
.ui-cmc__enter svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 1.1; stroke-linecap: round; stroke-linejoin: round; }

/* Results */
.ui-cmc__list { position: relative; max-height: 360px; padding: 0 4px 4px; overflow-y: auto; scrollbar-width: thin; transition: height 320ms var(--ui-cmc-ease); }
.ui-cmc__group { display: flex; flex-direction: column; }
.ui-cmc__label { padding: 10px 8px 4px; overflow-wrap: anywhere; font-size: 11px; font-weight: 500; line-height: 16px; letter-spacing: 0.5px; text-transform: uppercase; color: var(--ui-cmc-muted); }
/* With text typed, the assistant row sits on top without a label */
.ui-cmc__group:first-child:not(:has(.ui-cmc__label)) { padding-top: 4px; }
/* The highlight follows the active row */
.ui-cmc__pill { pointer-events:none;
  position: absolute;
  top: 0;
  left: 4px;
  right: 4px;
  border-radius: calc(var(--aui-radius-sm, 5px) + 1px);
  background: var(--ui-cmc-active);
  opacity: 0;
  /* A short, crisp move between rows – no long glide; it fades out when the pointer leaves the list */
  transition: transform 90ms ease-out, height 90ms ease-out, opacity 140ms ease;
}
.ui-cmc__pill[data-lit] { opacity: 1; }
.ui-cmc__item { position: relative; display: flex; align-items: center; gap: 10px; height: 36px; padding: 0 8px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); text-align: start; }
.ui-cmc__logo {
  display: grid;
  place-items: center;
  flex: none;
  width: 20px;
  height: 20px;
  border-radius: 5px;
  background: var(--ui-cmc-tile);
  box-shadow: 0 0 0 0.5px var(--ui-cmc-tile-ring), 0 1px 1px -1px rgba(0, 0, 0, 0.1);
  color: var(--ui-cmc-strong);
}
.ui-cmc__logo svg { width: 12px; height: 12px; }
/* Image logos fit the tile; a broken one shows the command's first letter instead */
.ui-cmc__logo, .ui-cmc__icon { overflow: hidden; }
.ui-cmc__logo img { width: 12px; height: 12px; object-fit: contain; }

.ui-cmc__logo[data-broken] > *, .ui-cmc__icon[data-broken] > * { display: none; }
.ui-cmc__logo[data-broken]::after, .ui-cmc__icon[data-broken]::after { content: attr(data-letter); font-size: 11px; font-weight: 600; line-height: 1; color: var(--ui-cmc-text); }
.ui-cmc__icon { overflow:visible; display: grid; place-items: center; flex: none; width: 20px; height: 20px; color: var(--ui-cmc-icon); transition: color 140ms ease; }
.ui-cmc__glyph { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.1; stroke-linecap: round; stroke-linejoin: round; }
.ui-cmc__glyph path { vector-effect: non-scaling-stroke; }
.ui-cmc__item[data-selected="true"] .ui-cmc__icon { color: var(--ui-cmc-ink); }
.ui-cmc__text { display: flex; flex: 1; align-items: baseline; gap: 8px; min-width: 0; }
.ui-cmc__name { min-width:0; overflow: hidden; color: var(--ui-cmc-ink); white-space: nowrap; text-overflow: ellipsis; }
.ui-cmc__hint { max-width:45%; overflow: hidden; color: var(--ui-cmc-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-cmc mark { border-radius: 3px; background: var(--ui-cmc-mark); color: inherit; }

/* Keyboard hints: small chips with an inset hairline */
.ui-cmc__keys { display: inline-flex; flex: none; gap: 2px; }
.ui-cmc kbd {
  display: inline-grid;
  place-items: center;
  min-width: 20px;
  height: 20px;
  padding: 0 5px;
  border-radius: var(--aui-radius-sm, 5px);
  box-shadow: inset 0 0 0 0.5px var(--ui-cmc-line-strong);
  font-family: inherit;
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  color: var(--ui-cmc-muted);
  transition: color 140ms ease;
}
.ui-cmc__item[data-selected="true"] kbd { color: var(--ui-cmc-text); }
.ui-cmc__enter { padding: 0 4px; color: var(--ui-cmc-icon); }
/* A short press on the row that just ran */
.ui-cmc__item[data-ran] { animation: ui-cmc-ran 600ms var(--ui-cmc-ease); }
@keyframes ui-cmc-ran { 30% { transform: scale(0.985); } }

/* The last row of the panel */
.ui-cmc__foot {
  flex:none; display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: 40px;
  padding: 0 12px;
  border-top: 0.5px solid var(--ui-cmc-line);
  font-size: 12px;
  line-height: 16px;
  color: var(--ui-cmc-muted);
}
.ui-cmc__foot > span { display: inline-flex; align-items: center; gap: 6px; min-width: 0; white-space: nowrap; }
.ui-cmc__done { color: var(--ui-cmc-ink); animation: ui-cmc-in 260ms var(--ui-cmc-ease); }
.ui-cmc__done-text { overflow: hidden; text-overflow: ellipsis; }
.ui-cmc__done svg { width: 16px; height: 16px; fill: none; stroke: var(--ui-cmc-ok); stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
.ui-cmc__foot-right { flex: none; }
@keyframes ui-cmc-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }

/* Narrow (phones): no shortcut keys or hints – there's no keyboard to use them with */
@container (max-width: 480px) {
  .ui-cmc__item .ui-cmc__keys, .ui-cmc__foot > .ui-cmc__foot-right, .ui-cmc__foot > .ui-cmc__tip, .ui-cmc__enter, .ui-cmc__hint { display: none; }
  .ui-cmc__item { height: 40px; }
  .ui-cmc__list { max-height: 360px; }
  .ui-cmc__foot { justify-content:flex-end; }
}
/* Touch screens: taller rows */
@media (hover: none) and (pointer: coarse) {
  .ui-cmc__item { height: 44px; }
  .ui-cmc__search { height: 52px; }
}
@media (prefers-reduced-motion: reduce) {
  .ui-cmc *, .ui-cmc *::before, .ui-cmc *::after { animation: none !important; transition: none !important; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-cmc {
  --ui-cmc-card: var(--aui-overlay, #1c1c1e);
  --ui-cmc-ink: var(--aui-ink, rgba(255, 255, 255, 0.9));
  --ui-cmc-strong: #ffffff;
  --ui-cmc-text: var(--aui-muted, rgba(255, 255, 255, 0.62));
  --ui-cmc-muted: var(--aui-muted, rgba(255, 255, 255, 0.46));
  --ui-cmc-faint: var(--aui-placeholder, rgba(255, 255, 255, 0.3));
  --ui-cmc-icon: var(--aui-muted, rgba(255, 255, 255, 0.5));
  --ui-cmc-line: var(--aui-border, rgba(255, 255, 255, 0.08));
  --ui-cmc-line-strong: var(--aui-border-strong, rgba(255, 255, 255, 0.12));
  --ui-cmc-active: var(--aui-subtle, rgba(255, 255, 255, 0.08));
  --ui-cmc-tile: #2a2a2d;
  --ui-cmc-tile-ring: rgba(255, 255, 255, 0.12);
  --ui-cmc-mark: rgba(77, 141, 255, 0.24);
  --ui-cmc-accent: var(--aui-blue, #4fb0fe);
  --ui-cmc-ok: var(--aui-green, #5fc88a);
  --ui-cmc-shadow: var(--aui-shadow-popover, 0 0 0 0.5px var(--aui-border, rgba(255, 255, 255, 0.1)), 0 1px 2px 0 rgba(0, 0, 0, 0.4));
}
`;
