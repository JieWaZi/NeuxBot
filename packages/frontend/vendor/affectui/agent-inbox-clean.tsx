/* affectUI / agent-inbox-clean · NeuxAlly 使用共享按钮与真实工作数据。 */
export const Spark = () => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path
      d="M7 1.2c.4 2.9 1.9 4.4 4.8 4.8-2.9.4-4.4 1.9-4.8 4.8C6.6 7.9 5.1 6.4 2.2 6 5.1 5.6 6.6 4.1 7 1.2Z"
      fill="currentColor"
    />
    <circle cx="11.6" cy="11.4" r="1.1" fill="currentColor" opacity="0.55" />
  </svg>
);

export function InboxStyle() {
  return (
    <style href="affectui-agent-inbox-clean" precedence="default">
      {css}
    </style>
  );
}

const css = /* css */ `
.ui-aic {
  --ui-aic-lane: var(--aui-subtle, #f4f4f5);
  --ui-aic-card: var(--aui-surface, #ffffff);
  --ui-aic-text: var(--aui-muted, #55555c);
  --ui-aic-muted: var(--aui-muted, #8e8e96);
  --ui-aic-faint: #b4b4bb;
  --ui-aic-blue: var(--aui-blue, #4fb0fe);
  --ui-aic-focus: var(--aui-focus, rgba(0, 96, 226, 0.7));
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  container-type: inline-size;
  font-family: var(--aui-font, "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  font-size: 13px;
  line-height: 20px;
  color: var(--ui-aic-text);
  text-align: left;
  -webkit-font-smoothing: antialiased;
}
.ui-aic *, .ui-aic *::before, .ui-aic *::after { box-sizing: border-box; }
:where(.ui-aic) .ui-aic__card-main { margin: 0; padding: 0; border: 0; background: none; font: inherit; color: inherit; text-align: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
.ui-aic__card-main:focus-visible { outline: 2px solid var(--ui-aic-focus); outline-offset: 2px; }
.ui-aic ul, .ui-aic ol { margin: 0; padding: 0; list-style: none; }
.ui-aic svg { display: block; flex: none; }

/* ----- Columns ----- */
.ui-aic__lanes { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; align-items: start; }
.ui-aic__lane { min-width: 0; padding: 4px; border-radius: calc(var(--aui-radius-lg, 10px) + 4px); background: var(--ui-aic-lane); }
.ui-aic__lane-head { display: grid; grid-template-columns: 20px 1fr minmax(20px, auto); align-items: center; height: 34px; padding: 0 8px 0 10px; }
.ui-aic__lane-spark { color: var(--ui-aic-blue); opacity: 0.7; }
.ui-aic__lane-name { overflow: hidden; font-size: 11px; font-weight: 500; letter-spacing: 0.08em; text-align: center; text-transform: uppercase; color: var(--ui-aic-muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-aic__count { display: grid; place-items: center; min-width: 20px; height: 18px; padding: 0 5px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); background: color-mix(in srgb, var(--aui-purple, #a651f0) 6%, transparent); font-size: 11px; font-weight: 500; color: var(--ui-aic-text); font-variant-numeric: tabular-nums; }
.ui-aic__cards { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
.ui-aic__empty { padding: 18px 0 20px; font-size: 12.5px; text-align: center; color: var(--aui-placeholder, var(--ui-aic-faint)); }

/* ----- A card ----- */
.ui-aic__card { position: relative; min-width: 0; border-radius: var(--aui-radius-lg, 10px); background: var(--ui-aic-card); transition: box-shadow 200ms ease; }
.ui-aic__card:hover { box-shadow: 0 0 0 1px #dcdce1, 0 4px 14px -6px color-mix(in srgb, var(--aui-purple, #a651f0) 12%, transparent); }
.ui-aic__card-main { display: grid; gap: 6px; width: 100%; padding: 12px 14px 12px 12px; border-radius: var(--aui-radius-lg, 10px); grid-template-columns: minmax(0, 1fr); }
.ui-aic__time { flex: none; }
.ui-aic__agent { font-size: 12px; color: var(--ui-aic-muted); }
.ui-aic__lane-header { background: var(--ui-aic-lane); }
/* ----- List layout: the columns stack, one after another ----- */
.ui-aic[data-view="list"] .ui-aic__lanes { grid-template-columns: minmax(0, 1fr); }
.ui-aic[data-view="list"] .ui-aic__lane-head { grid-template-columns: 20px auto 1fr; gap: 4px; }
.ui-aic[data-view="list"] .ui-aic__lane-name { text-align: left; }
.ui-aic[data-view="list"] .ui-aic__count { justify-self: start; }
.ui-aic__lanes { animation: ui-aic-in 320ms ease both; }

@keyframes ui-aic-in { from { opacity: 0.4; } }

/* Narrow containers: always the list, without the switch */
@container (max-width: 620px) {
  .ui-aic .ui-aic__lanes { grid-template-columns: minmax(0, 1fr); }
  .ui-aic .ui-aic__lane-head { grid-template-columns: 20px auto 1fr; gap: 4px; }
  .ui-aic .ui-aic__lane-name { text-align: left; }
  .ui-aic .ui-aic__count { justify-self: start; }
}
@media (prefers-reduced-motion: reduce) {
  .ui-aic *, .ui-aic *::before, .ui-aic *::after { animation: none !important; transition: none !important; }
}

/* Dark mode: follows a .dark class or data-theme="dark" on any ancestor, e.g. <html> */
:where(.dark, [data-theme="dark"]) .ui-aic {
  --ui-aic-lane: var(--aui-subtle, #161618);
  --ui-aic-card: var(--aui-surface, #1e1e21);
  --ui-aic-text: var(--aui-muted, #b6b6bd);
  --ui-aic-muted: var(--aui-muted, #85858d);
  --ui-aic-faint: #5c5c63;
  --ui-aic-blue: var(--aui-blue, #4fb0fe);
  --ui-aic-focus: var(--aui-focus, rgba(77, 141, 255, 0.8));
}
:where(.dark, [data-theme="dark"]) .ui-aic__card:hover { box-shadow: 0 0 0 1px #3a3a40, 0 6px 18px -8px rgba(0, 0, 0, 0.6); }
:where(.dark, [data-theme="dark"]) .ui-aic__count { background: rgba(255, 255, 255, 0.07); }
`;
