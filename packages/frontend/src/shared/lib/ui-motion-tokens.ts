/** 将当前主题的布局动效 Token 转成帧动画和 Motion 可共同使用的参数，时长单位为秒。 */
export function readLayoutMotionTokens(durationToken = "--duration-layout") {
  const tokens = getComputedStyle(document.documentElement);
  const time = tokens.getPropertyValue(durationToken).trim();
  const value = Number.parseFloat(time);
  // 压缩器可以将 220ms 写为 .22s，两种 CSS 时间都要换算为秒。
  const duration = time.endsWith("ms")
    ? value / 1000
    : time.endsWith("s")
      ? value
      : 0;
  const [x1, y1, x2, y2] =
    tokens
      .getPropertyValue("--ease-ui")
      .match(/-?\d*\.?\d+/g)
      ?.map(Number) ?? [];
  const ease: [number, number, number, number] | undefined =
    x1 !== undefined && y1 !== undefined && x2 !== undefined && y2 !== undefined
      ? [x1, y1, x2, y2]
      : undefined;
  return {
    duration: Number.isFinite(duration) ? Math.max(0, duration) : 0,
    ease,
  };
}
