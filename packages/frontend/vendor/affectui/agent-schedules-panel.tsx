// affectUI · Agent Schedules, panel and prompt.
import { useState, useRef, useEffect, type ReactNode } from "react";

const tones = ["blue", "violet", "teal", "orange"] as const;
export function taskTone(id: string) {
  let hash = 0;
  for (const c of id) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
  return tones[hash % tones.length] ?? "blue";
}

export function SchedulePanel({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <div
      className="ui-ags-panel"
      style={{ ["--ags-tone" as string]: "var(--ags-c-" + taskTone(id) + ")" }}
    >
      <style href="ui-ags-panel" precedence="default">
        {css}
      </style>
      {children}
    </div>
  );
}
export function Prompt({
  text,
  labels,
}: {
  text: string;
  labels: { more: string; less: string };
}) {
  const [open, setOpen] = useState(false);
  const [long, setLong] = useState(false);
  const ref = useRef<HTMLQuoteElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || open) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <div className="ui-ags-prompt-wrap">
      <blockquote
        ref={ref}
        className="ui-ags-prompt"
        data-open={open || undefined}
        dir="auto"
      >
        {text}
      </blockquote>
      {(long || open) && (
        <button
          type="button"
          className="ui-ags-link"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
        >
          {open ? labels.less : labels.more}
        </button>
      )}
    </div>
  );
}

const css = /* css */ `
.ui-ags-panel {--ags-line:var(--aui-border);--ags-c-blue:var(--aui-blue,#0190fe);--ags-c-violet:var(--aui-purple,#a651f0);--ags-c-teal:var(--aui-teal,#13b3a0);--ags-c-orange:var(--aui-orange,#f28a2e);}
.ui-ags-panel__titles {flex:1}
.ui-ags-panel> * {flex-shrink:0}
.ui-ags-panel .ui-ags-prompt {white-space:pre-wrap}
.ui-ags-panel .ui-ags-panel__title {outline:none}
.ui-ags-label { margin: 0; font-size: 12px; font-weight: 500; line-height: 16px; color: var(--muted); }
.ui-ags-row__mark { flex: none; width: 8px; height: 8px; border-radius: 2px; background: var(--ags-tone); }
.ui-ags-panel { display: flex; flex-direction: column; gap: 22px; padding: 4px 4px 16px; }
.ui-ags-panel__head { display: flex; align-items: flex-start; gap: 10px; }
.ui-ags-panel__head .ui-ags-row__mark { margin-top: 7px; }
.ui-ags-panel__titles { display: grid; gap: 2px; min-width: 0; }
.ui-ags-panel__title { margin: 0; font-size: 15px; font-weight: 500; line-height: 22px; color: var(--ink); overflow-wrap: anywhere; }
.ui-ags-panel__sub { display: flex; align-items: center; gap: 5px; min-width: 0; font-size: 12px; line-height: 16px; color: var(--muted); }
.ui-ags-panel__sub > svg { flex: none; }
.ui-ags-panel__acts { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: -8px; }
.ui-ags-prompt-wrap { display: grid; justify-items: start; gap: 4px; }
.ui-ags-prompt-wrap .ui-ags-link { margin-left: 2px; }
.ui-ags-prompt:not([data-open]) { display: -webkit-box; overflow: hidden; -webkit-line-clamp: 6; -webkit-box-orient: vertical; }
.ui-ags-prompt { margin: 0; padding-left: 10px; box-shadow: inset 2px 0 0 var(--ags-line); font-size: 13px; line-height: 20px; color: var(--text); overflow-wrap: anywhere; }
.ui-ags-panel .ui-ags-card { margin: 0 -8px; }
.ui-ags-card.ui-ags-list, .ui-ags-card.ui-ags-history { padding: 2px 12px; }
.ui-ags-list li { display: flex; align-items: center; gap: 10px; min-height: 40px; font-size: 13px; }
.ui-ags-list li + li { box-shadow: inset 0 0.5px 0 var(--ags-line); }
.ui-ags-list__when { color: var(--ink); }
.ui-ags-link { display: inline-flex; flex: none; align-items: center; gap: 4px; height: 26px; padding: 0 8px; border-radius: calc(var(--aui-radius-sm, 5px) + 1px); font-size: 12px; color: var(--muted); transition: background-color 140ms ease, color 140ms ease; }
.ui-ags-link:hover { background: var(--chip); color: var(--ink); }
.ui-ags-history li { display: flex; align-items: center; gap: 10px; padding: 8px 0; }
.ui-ags-history li + li { box-shadow: inset 0 0.5px 0 var(--ags-line); }
.ui-ags-history__text { display: grid; flex: 1; min-width: 0; font-size: 12px; line-height: 16px; }
.ui-ags-history__summary { overflow: hidden; font-size: 13px; line-height: 20px; color: var(--ink); white-space: nowrap; text-overflow: ellipsis; }
`;
