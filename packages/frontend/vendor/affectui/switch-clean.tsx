// affectUI Switch Clean · 保留宿主按钮的 Enter 激活与独立命中区。
export function SwitchTrack({
  track,
  thumb,
}: {
  track: string;
  thumb: string;
}) {
  return (
    <>
      <style href="ui-switch-clean" precedence="default">
        {css}
      </style>
      <span
        aria-hidden="true"
        data-slot="switch-track"
        className={"ui-swc__track " + track}
      >
        <span data-slot="switch-thumb" className={"ui-swc__thumb " + thumb} />
      </span>
    </>
  );
}

const css = `
@layer components {
.ui-swc__track {
  position: relative;
  display: block;
  width: 32px;
  height: 20px;
  border-radius: 999px;
  pointer-events: none;
  transition: background-color 200ms ease;
}
.ui-swc__thumb {
  position: absolute;
  top: 2px;
  left: 2px;
  width: calc(20px - 4px);
  height: calc(20px - 4px);
  border-radius: 999px;
  transition: transform 260ms var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1)), width 160ms var(--aui-ease, cubic-bezier(0.22, 1, 0.36, 1));
}
.ui-swc__thumb:dir(rtl) { left: auto; right: 2px; }
[aria-checked="true"] > .ui-swc__track .ui-swc__thumb { transform: translateX(12px); }
[aria-checked="true"] > .ui-swc__track .ui-swc__thumb:dir(rtl) { transform: translateX(-12px); }
@media (prefers-reduced-motion: no-preference) {
  :enabled:active > .ui-swc__track .ui-swc__thumb { width: 21px; }
  :enabled:active[aria-checked="true"] > .ui-swc__track .ui-swc__thumb { transform: translateX(7px); }
  :enabled:active[aria-checked="true"] > .ui-swc__track .ui-swc__thumb:dir(rtl) { transform: translateX(-7px); }
}
@media (prefers-reduced-motion: reduce) {
  .ui-swc__track, .ui-swc__thumb { transition: none; }
}
}
`;
