// affectUI App Shell Flat / WorkspacePanel，来源与授权见 THIRD_PARTY_NOTICES.md。
// 宿主提供地址提交、可用工具与最近记录，外层页签和分屏继续由工作台管理。
import type {
  ComponentProps,
  ComponentType,
  FormEventHandler,
  ReactNode,
} from "react";
import { ArrowUpRight01Icon, Search01Icon } from "./app-shell-icons";
import { menuFillFade, menuFillGlide } from "./menu-fill-motion";

export type WorkspaceTool = {
  id: string;
  label: string;
  icon: ComponentType<{ size?: number }>;
  shortcut?: { label: string; keys: string };
  onOpen: () => void;
};

export type WorkspaceSource = {
  id: string;
  title: string;
  source: string;
  mark?: string;
  onOpen: () => void;
};

type WorkspacePanelProps = {
  address: ComponentProps<"input">;
  onSubmit: FormEventHandler<HTMLFormElement>;
  error?: string;
  close?: ReactNode;
  listFill: ReactNode;
  toolsLabel: string;
  tools: WorkspaceTool[];
  sourcesLabel: string;
  sources: WorkspaceSource[];
};

const segmenter =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null;

function firstChar(text: string) {
  const value = text.trim();
  return (
    segmenter?.segment(value).containing(0)?.segment ??
    Array.from(value)[0] ??
    ""
  ).toUpperCase();
}

export function WorkspacePanel({
  address,
  onSubmit,
  error,
  close,
  listFill,
  toolsLabel,
  tools,
  sourcesLabel,
  sources,
}: WorkspacePanelProps) {
  return (
    <div className="ui-asw-panel">
      <style href="ui-app-shell-workspace" precedence="default">
        {panelCss + workspaceCss}
      </style>
      <div className="ui-asw">
        <div className="ui-asw__section">
          <form className="ui-asw__form" onSubmit={onSubmit}>
            <label className="ui-asw__address">
              <Search01Icon size={14} />
              <input {...address} aria-invalid={Boolean(error)} />
            </label>
            {close}
          </form>
          {error && (
            <p className="ui-asw__error" role="alert">
              {error}
            </p>
          )}
        </div>
        {tools.length > 0 && (
          <section className="ui-asw__section" aria-label={toolsLabel}>
            <h2 className="ui-asw__label">{toolsLabel}</h2>
            <div className="ui-asw__list hover-list">
              {listFill}
              {tools.map(({ id, label, icon: Icon, onOpen, shortcut }) => (
                <div key={id} className="ui-asw__row" data-hover-row="">
                  <button
                    type="button"
                    className="ui-asw__open"
                    aria-keyshortcuts={shortcut?.keys}
                    onClick={onOpen}
                  >
                    <span className="ui-asw__tile">
                      <Icon size={15} />
                    </span>
                    <span className="ui-asw__name" title={label}>
                      {label}
                    </span>
                    {shortcut && (
                      <kbd className="ui-asw__kbd" aria-hidden="true">
                        {shortcut.label}
                      </kbd>
                    )}
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}
        {sources.length > 0 && (
          <section className="ui-asw__section" aria-label={sourcesLabel}>
            <h2 className="ui-asw__label">{sourcesLabel}</h2>
            <div className="ui-asw__list hover-list">
              {listFill}
              {sources.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  className="ui-asw__row ui-asw__open ui-asw__source"
                  data-hover-row=""
                  aria-label={`${item.title} ${item.source}`}
                  onClick={item.onOpen}
                >
                  <span className="ui-asw__tile ui-asw__tile--mark" aria-hidden>
                    {firstChar(item.mark || item.title)}
                  </span>
                  <span className="ui-asw__text">
                    <span className="ui-asw__name" title={item.title}>
                      {item.title}
                    </span>
                    <span className="ui-asw__meta" title={item.source}>
                      {item.source}
                    </span>
                  </span>
                  <span className="ui-asw__go">
                    <ArrowUpRight01Icon size={14} />
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

// App Shell 作用域内的默认色值和尺寸。宿主的同名主题变量不能改变原版的字色和圆角。
const panelCss = /* css */ `
.ui-asw-panel {
  --card: #ffffff;
  --line-soft: rgba(0, 0, 0, 0.04);
  --ink: rgba(0, 0, 0, 0.88);
  --text: rgba(0, 0, 0, 0.61);
  --muted: rgba(0, 0, 0, 0.45);
  --faint: rgba(0, 0, 0, 0.27);
  --placeholder: rgba(0, 0, 0, 0.27);
  --chip: rgba(0, 0, 0, 0.04);
  --hover: rgba(0, 0, 0, 0.03);
  --shadow: 0 1px 1px -1px rgba(0, 0, 0, 0.1), 0 1px 2px 0 rgba(0, 0, 0, 0.05);
  --line-strong: rgba(0, 0, 0, 0.1);
  --ease: cubic-bezier(0.22, 1, 0.36, 1);
  --font: var(--aui-font, "Inter", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  --aui-radius: 7px;
  --aui-radius-sm: 5px;
  --aui-radius-lg: 10px;
  min-height: 100%;
  padding: 16px 14px 14px;
  background: var(--card);
  font-family: var(--font);
  font-size: 13px;
  color: var(--text);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}
:where(.dark, [data-theme="dark"]) .ui-asw-panel {
  --card: #1b1b1e;
  --line-soft: rgba(255, 255, 255, 0.05);
  --ink: rgba(255, 255, 255, 0.9);
  --text: rgba(255, 255, 255, 0.62);
  --muted: rgba(255, 255, 255, 0.45);
  --faint: rgba(255, 255, 255, 0.28);
  --placeholder: rgba(255, 255, 255, 0.28);
  --chip: rgba(255, 255, 255, 0.06);
  --hover: rgba(255, 255, 255, 0.05);
  --shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
  --line-strong: rgba(255, 255, 255, 0.14);
  color-scheme: dark;
}
:where(.ui-asw__list) button {
  appearance: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: none;
  font: inherit;
  color: inherit;
  cursor: pointer;
}
/* 每组独立移动一块底色，避免滑过标题或与行内的悬停底色叠加。 */
.ui-asw__list > .ui-asw__row:hover { background: transparent; }
.ui-asw__list > .hover-list-fill {
  --picker-glide: ${menuFillGlide};
  background: var(--hover);
  border-radius: calc(var(--aui-radius-sm, 5px) + 3px);
}
.ui-asw__list > .hover-list-fill[data-glide="false"] { transition: ${menuFillFade}; }
.ui-asw__list > .hover-list-fill[hidden] {
  opacity: 0;
  transition: ${menuFillFade}, display 160ms allow-discrete;
}
/* 只有真实的更多操作才能替换快捷键，否则保留行尾提示。 */
.ui-asw__row:not(:has(.ui-asw__more)):is(:hover, :focus-within) .ui-asw__kbd { opacity: 1; }
:where(.ui-asw) svg { display: block; flex: none; }
.ui-asw__form { display: flex; align-items: center; gap: 8px; }
.ui-asw__form .ui-asw__address { flex: 1; min-width: 0; }
.ui-asw__form .ui-asw__address:has([aria-invalid="true"]) { box-shadow: inset 0 0 0 1px var(--status-danger-content), var(--shadow); }
.ui-asw__error { margin: 0; padding: 0 4px; font-size: 12px; line-height: 16px; color: var(--status-danger-content); }
.ui-asw__open:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -2px; }
.ui-asw__source:focus-visible .ui-asw__go { opacity: 1; translate: 0 0; }
@media (prefers-reduced-motion: reduce) {
  .ui-asw :is(.ui-asw__row, .ui-asw__open, .ui-asw__go, .ui-asw__kbd) { transition: none; }
}
`;

// affectUI App Shell · workspaceCss
const workspaceCss = /* css */ `
.ui-asw { display: flex; flex-direction: column; gap: 22px; padding: 0 2px; }

/* Address field: a white pill with a hairline, like the search fields in the screens */
.ui-asw__address {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 34px;
  padding: 0 12px;
  border-radius: calc(var(--aui-radius, 7px) + 3px);
  background: var(--card);
  box-shadow: inset 0 0 0 0.5px var(--line-strong), var(--shadow);
  color: var(--faint);
  cursor: text;
}
.ui-asw__address:focus-within { box-shadow: inset 0 0 0 1px var(--line-strong), var(--shadow); }
.ui-asw__address input {
  flex: 1;
  min-width: 0;
  border: 0;
  outline: 0;
  background: transparent;
  font: inherit;
  font-size: 13px;
  color: var(--ink);
}
.ui-asw__address input::placeholder { color: var(--placeholder); }

.ui-asw__section { display: flex; flex-direction: column; gap: 8px; }
.ui-asw__label { margin: 0; padding: 0 4px; font-size: 12px; line-height: 16px; font-weight: 500; color: var(--muted); }

/* Rows sit on one white card, split by hairlines – the same card style as the screens */
.ui-asw__list {
  display: flex;
  flex-direction: column;
  padding: 4px;
  border-radius: calc(var(--aui-radius-lg, 10px) + 2px);
  background: var(--card);
  box-shadow: inset 0 0 0 0.5px var(--line-strong), var(--shadow);
}
.ui-asw__row { position: relative; display: flex; align-items: center; border-radius: calc(var(--aui-radius-sm, 5px) + 3px); transition: background-color 140ms ease; }
.ui-asw__row + .ui-asw__row::before {
  content: "";
  position: absolute;
  top: -0.5px;
  left: 44px;
  right: 8px;
  height: 1px;
  background: var(--line-soft);
}
.ui-asw__open {
  display: flex;
  flex: 1;
  min-width: 0;
  align-items: center;
  gap: 10px;
  height: 40px;
  padding: 0 8px;
  border-radius: calc(var(--aui-radius-sm, 5px) + 3px);
  text-align: left;
  transition: background-color 140ms ease;
}
/* The hover fills the whole row, the ⋯ button at its end included */
.ui-asw__row:hover { background: var(--hover); }
.ui-asw__source { height: 48px; flex: none; }

.ui-asw__tile {
  display: grid;
  flex: none;
  place-items: center;
  width: 26px;
  height: 26px;
  border-radius: 7px;
  background: var(--chip);
  color: var(--text);
}
.ui-asw__tile--mark { font-size: 11.5px; font-weight: 500; color: var(--muted); }

.ui-asw__text { display: flex; flex: 1; min-width: 0; flex-direction: column; }
.ui-asw__name { overflow: hidden; font-size: 13px; line-height: 18px; font-weight: 450; color: var(--ink); white-space: nowrap; text-overflow: ellipsis; }
.ui-asw__open > .ui-asw__name { flex: 1; }
.ui-asw__meta { overflow: hidden; font-size: 12px; line-height: 16px; color: var(--muted); white-space: nowrap; text-overflow: ellipsis; }
.ui-asw__empty { margin: 0; padding: 0 4px; font-size: 13px; line-height: 18px; color: var(--faint); }

.ui-asw__kbd {
  flex: none;
  padding: 1px 6px;
  border-radius: calc(var(--aui-radius-sm, 5px) + 1px);
  background: var(--chip);
  font: inherit;
  font-size: 11px;
  line-height: 18px;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  transition: opacity 140ms ease;
}
/* The shortcut sits flush right; on hover the ⋯ button takes its place */
.ui-asw__more {
  position: absolute;
  top: 50%;
  right: 6px;
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  border-radius: calc(var(--aui-radius-sm, 5px) + 2px);
  color: var(--faint);
  opacity: 0;
  translate: 0 -50%;
  transition: opacity 140ms ease, background-color 140ms ease;
}
.ui-asw__row:is(:hover, :focus-within) .ui-asw__more { opacity: 1; }
.ui-asw__row:is(:hover, :focus-within) .ui-asw__kbd { opacity: 0; }
.ui-asw__more:hover { background: var(--hover); color: var(--text); }
.ui-asw__go { flex: none; color: var(--faint); opacity: 0; translate: -2px 0; transition: opacity 140ms ease, translate 200ms var(--ease); }
.ui-asw__source:hover .ui-asw__go { opacity: 1; translate: 0 0; }
`;
