// 沿用 Chat Composer Clean 的悬停动效。首次进入时原地淡入，换行时才移动底色。
const slide = "190ms cubic-bezier(0.25, 1, 0.3, 1)";
export const menuFillFade = "opacity 160ms ease-out";
export const menuFillGlide = `transform ${slide}, height ${slide}, ${menuFillFade}`;
