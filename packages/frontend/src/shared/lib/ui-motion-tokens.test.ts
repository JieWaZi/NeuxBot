import { afterEach, expect, it } from "vitest";

import { readLayoutMotionTokens } from "./ui-motion-tokens";

afterEach(() => {
  document.documentElement.style.removeProperty("--duration-layout");
});

it.each([
  ["220ms", 0.22],
  [".22s", 0.22],
  ["1s", 1],
  ["0s", 0],
  ["", 0],
] as const)("将布局动效时长 %s 读取为 %s 秒", (token, duration) => {
  document.documentElement.style.setProperty("--duration-layout", token);
  expect(readLayoutMotionTokens().duration).toBe(duration);
});
