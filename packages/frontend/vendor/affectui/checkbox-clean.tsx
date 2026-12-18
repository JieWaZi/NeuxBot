// affectUI Checkbox Clean · 宿主 Radix Root 提供受控、半选与表单语义。
export function CheckboxMark() {
  return (
    <>
      <style href="ui-checkbox-clean" precedence="default">
        {css}
      </style>
      <svg
        aria-hidden="true"
        className="ui-chkc__mark"
        viewBox="0 0 16 16"
        width="16"
        height="16"
      >
        <path
          className="ui-chkc__tick"
          d="M4 8.5 6.75 11.25 12 5"
          pathLength={1}
        />
        <path className="ui-chkc__dash" d="M4.5 8h7" pathLength={1} />
      </svg>
    </>
  );
}
const css = `
@layer components {
.ui-chkc__mark { display: block; width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.ui-chkc__tick, .ui-chkc__dash { stroke-dasharray: 1; stroke-dashoffset: 1; }
[data-state="checked"] > .ui-chkc__mark .ui-chkc__tick { stroke-dashoffset: 0; transition: stroke-dashoffset 260ms 40ms var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1)); }
[data-state="indeterminate"] > .ui-chkc__mark .ui-chkc__dash { stroke-dashoffset: 0; transition: stroke-dashoffset 200ms var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1)); }


@media (prefers-reduced-motion: reduce) {
  .ui-chkc__tick, .ui-chkc__dash { transition: none !important; }
}
}
`;
