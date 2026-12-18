/* affectUI / assistant-overview · NeuxAlly 使用主题令牌与真实工作数据。 */

export function OverviewStyle() {
  return (
    <style href="affectui-assistant-overview" precedence="default">
      {css}
    </style>
  );
}

const css = /* css */ `
/* The board under the composer: five quiet cards in a grid of four columns */
/* The board's blue – the activity squares and the usage bar */
.ui-ov {
  --ink: var(--aui-ink);
  --text: var(--aui-muted);
  --muted: var(--aui-placeholder);
  --panel: var(--surface-tertiary);
  --chip: var(--button-fill-background);
  --hover: var(--action-quiet-hover);
  --ov-blue: var(--aui-blue, #0190fe); --ui-ov-focus: var(--aui-focus, rgba(0, 96, 226, 0.7)); display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; width: 100%; }
.ui-ov-card { display: flex; flex-direction: column; gap: 8px; min-width: 0; padding: 10px 12px; border-radius: calc(var(--aui-radius-lg, 10px) + 2px); background: var(--panel); text-align: left; }
.ui-ov-card--activity, .ui-ov-card--recent, .ui-ov-card--files { grid-column: span 2; }
.ui-ov-head { display: flex; align-items: center; gap: 6px; margin: 0; font-size: 12px; font-weight: 500; line-height: 16px; color: var(--ink); }
.ui-ov-head svg { color: var(--muted); }
.ui-ov-muted { color: var(--muted); }
.ui-ov-small { margin: 0; font-size: 11.5px; line-height: 16px; }
.ui-ov-foot { display: flex; justify-content: space-between; gap: 8px; margin: auto 0 0; font-size: 11.5px; line-height: 16px; color: var(--text); font-variant-numeric: tabular-nums; }
.ui-ov-foot > span:first-child { min-width: 0; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }

/* Activity: a week per column, newest on the right – the weeks share the card's width, every day a square */
.ui-ov-heat { width: 100%; cursor: pointer; display: grid; grid-template-columns: repeat(40, minmax(0, 1fr)); gap: 2px; }
.ui-ov-heat__week { display: grid; grid-template-rows: repeat(7, auto); gap: 2px; }
.ui-ov-heat i { aspect-ratio: 1; border-radius: 2px; background: var(--chip); }
.ui-ov-heat i[data-level="1"] { background: color-mix(in srgb, var(--ov-blue) 22%, var(--panel)); }
.ui-ov-heat i[data-level="2"] { background: color-mix(in srgb, var(--ov-blue) 45%, var(--panel)); }
.ui-ov-heat i[data-level="3"] { background: color-mix(in srgb, var(--ov-blue) 70%, var(--panel)); }
.ui-ov-heat i[data-level="4"] { background: var(--ov-blue); }
/* Hovering a square: it gets a ring, the tip above it says how many chats on which day */
.ui-ov-card--activity { position: relative; }
.ui-ov-sr { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.ui-ov-heat { border-radius: 4px; }
.ui-ov-heat:focus { outline: none; }
.ui-ov-heat:focus-visible { outline: 2px solid var(--ui-ov-focus); outline-offset: 2px; }
.ui-ov-heat i[data-on] { box-shadow: 0 0 0 1.5px var(--panel), 0 0 0 2.5px var(--ink); }
.ui-ov-tip {
  position: absolute;
  z-index: 2;
  top: var(--tip-y);
  left: clamp(70px, var(--tip-x), calc(100% - 70px));
  translate: -50% calc(-100% - 6px);
  padding: 3px 8px;
  border-radius: 6px;
  background: var(--ink);
  font-size: 11px;
  line-height: 16px;
  color: var(--panel);
  white-space: nowrap;
  pointer-events: none;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 4px 12px -4px rgba(0, 0, 0, 0.25);
}
.ui-ov-tip b { font-weight: 500; }

/* Lists: chats and files – a line each, the rest behind "N more" in the card's head */
.ui-ov-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.ui-ov-list { display: grid; grid-template-columns: minmax(0, 1fr); gap: 2px; margin: 0 -6px; padding: 0; list-style: none; }
.ui-ov-row { display: flex; align-items: center; gap: 8px; width: 100%; min-width: 0; padding: 3px 6px; border-radius: calc(var(--aui-radius-sm, 5px) + 3px); text-align: left; transition: background-color 120ms ease; }
.ui-ov :is(button,a):focus-visible { outline: 2px solid var(--ui-ov-focus); outline-offset: 2px; }
.ui-ov-row:hover { background: var(--hover); }
.ui-ov-row__title--file { display: flex; }
.ui-ov-row__title--file > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.ui-ov-row__title { flex: 1; min-width: 0; overflow: hidden; font-size: 12.5px; line-height: 18px; color: var(--ink); white-space: nowrap; text-overflow: ellipsis; }
.ui-ov-row__meta { flex: none; font-size: 11px; line-height: 15px; color: var(--muted); white-space: nowrap; font-variant-numeric: tabular-nums; }
.ui-ov-more { flex: none; margin: -2px -6px -2px 0; padding: 2px 6px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); font-size: 11.5px; line-height: 16px; color: var(--text); transition: background-color 120ms ease, color 120ms ease; }
.ui-ov-more:hover { background: var(--hover); color: var(--ink); }

/* Usage: the number, a thin meter, when it starts over */
.ui-ov-big { margin: auto 0 0; font-size: 18px; font-weight: 500; line-height: 24px; letter-spacing: -0.01em; color: var(--ink); font-variant-numeric: tabular-nums; }
.ui-ov-big .ui-ov-muted { font-size: 12px; font-weight: 400; letter-spacing: 0; }
.ui-ov-meter { display: block; height: 4px; overflow: hidden; border-radius: 2px; background: var(--chip); }
.ui-ov-meter[data-over] i { background: var(--aui-danger, #c4320a); }
:where(.dark, [data-theme="dark"]) .ui-ov { --ui-ov-focus: var(--aui-focus, rgba(77, 141, 255, 0.8)); }
:where(.dark, [data-theme="dark"]) .ui-ov-meter[data-over] i { background: var(--aui-danger, #ff8a7a); }
.ui-ov-meter i { display: block; width: calc(var(--ov-share) * 100%); height: 100%; border-radius: inherit; background: var(--ov-blue); }

/* This month: two numbers, each with how it moved since last month – the only other color on the board */
.ui-ov-stats { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin: auto 0 0; }
.ui-ov-stats > div { min-width: 0; }
.ui-ov-stats dt { overflow: hidden; font-size: 11.5px; line-height: 16px; color: var(--muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-ov-stats dd { display: flex; flex-wrap: wrap; align-items: baseline; column-gap: 6px; margin: 2px 0 0; }
.ui-ov-stat { font-size: 18px; font-weight: 500; line-height: 24px; color: var(--ink); font-variant-numeric: tabular-nums; }
.ui-ov-delta { font-size: 11px; line-height: 16px; color: var(--muted); font-variant-numeric: tabular-nums; }
.ui-ov-delta[data-dir="up"] { color: var(--aui-success, #1e8a4f); }
.ui-ov-delta[data-dir="down"] { color: var(--aui-danger, #c4320a); }
:where(.dark, [data-theme="dark"]) .ui-ov-delta[data-dir="up"] { color: var(--aui-green, #5fc88a); }
:where(.dark, [data-theme="dark"]) .ui-ov-delta[data-dir="down"] { color: var(--aui-danger, #ff8a7a); }

/* Touch: rows and links big enough for a finger */
@media (pointer: coarse) {
  .ui-ov-row { min-height: 40px; }
  .ui-ov-more { min-height: 32px; margin-top: -8px; margin-bottom: -8px; }
}

/* Narrower: two columns – the wide cards stay wide, usage and this month share a row; a phone stacks them all.
   Measured on AI Chat / Start's column (ui-start), the board's parent – a container can't restyle itself */
@container ui-start (max-width: 640px) {
  .ui-ov { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .ui-ov-card--files { order: 1; }
}
@container ui-start (max-width: 420px) {
  .ui-ov { grid-template-columns: minmax(0, 1fr); }
  .ui-ov-card--activity, .ui-ov-card--recent, .ui-ov-card--files { grid-column: auto; }
}
`;
