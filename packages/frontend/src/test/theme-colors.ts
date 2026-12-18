import themeStyles from "@/shared/styles/theme.css?raw";

type Color = { r: number; g: number; b: number; a: number };

function declarations(source: string) {
  return Object.fromEntries(
    [...source.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [
      match[1],
      match[2]?.trim() ?? "",
    ]),
  );
}

export function themeTokens(theme: "light" | "dark") {
  const lightStart = themeStyles.indexOf(':root,\n[data-theme="light"] {');
  const darkStart = themeStyles.indexOf('[data-theme="dark"] {', lightStart);
  const aliasesStart = themeStyles.indexOf("/* 组件层语义接口");
  const darkOverridesStart = themeStyles.lastIndexOf('[data-theme="dark"] {');
  const references = declarations(themeStyles.slice(0, lightStart));
  const aliases = declarations(
    themeStyles.slice(aliasesStart, darkOverridesStart),
  );
  const themeValues = declarations(
    theme === "light"
      ? themeStyles.slice(lightStart, darkStart)
      : themeStyles.slice(darkStart, aliasesStart),
  );
  const overrides =
    theme === "dark" ? declarations(themeStyles.slice(darkOverridesStart)) : {};
  return { ...references, ...themeValues, ...aliases, ...overrides };
}

function mix(first: Color, second: Color, firstWeight: number): Color {
  // CSS color-mix 在预乘透明度的颜色空间中插值。
  const alpha = first.a * firstWeight + second.a * (1 - firstWeight);
  if (!alpha) return { r: 0, g: 0, b: 0, a: 0 };
  const weight = (first.a * firstWeight) / alpha;
  const secondWeight = 1 - weight;
  return {
    r: first.r * weight + second.r * secondWeight,
    g: first.g * weight + second.g * secondWeight,
    b: first.b * weight + second.b * secondWeight,
    a: alpha,
  };
}

export function resolveColor(
  token: string,
  tokens: Record<string, string>,
  resolving = new Set<string>(),
): Color {
  if (resolving.has(token)) throw new Error(`颜色 Token 循环引用：${token}`);
  const value = tokens[token]?.replace(/\s+/g, " ").trim();
  if (!value) throw new Error(`颜色 Token 未定义：${token}`);
  const nextResolving = new Set(resolving).add(token);
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  const variable = /^var\((--[\w-]+)\)$/.exec(value);
  if (variable?.[1]) return resolveColor(variable[1], tokens, nextResolving);
  const hex = /^#([\da-f]{6})$/i.exec(value)?.[1];
  if (hex) {
    return {
      r: Number.parseInt(hex.slice(0, 2), 16),
      g: Number.parseInt(hex.slice(2, 4), 16),
      b: Number.parseInt(hex.slice(4, 6), 16),
      a: 1,
    };
  }
  const rgba = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(value);
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] === undefined ? 1 : Number(rgba[4]),
    };
  }
  const transparentMix =
    /^color-mix\(\s*in srgb, var\((--[\w-]+)\) ([\d.]+)%, transparent\s*\)$/.exec(
      value,
    );
  if (transparentMix?.[1] && transparentMix[2]) {
    const color = resolveColor(transparentMix[1], tokens, nextResolving);
    return { ...color, a: (color.a * Number(transparentMix[2])) / 100 };
  }
  const colorMix =
    /^color-mix\(\s*in srgb, var\((--[\w-]+)\) ([\d.]+)%, var\((--[\w-]+)\)\s*\)$/.exec(
      value,
    );
  if (colorMix?.[1] && colorMix[2] && colorMix[3]) {
    return mix(
      resolveColor(colorMix[1], tokens, nextResolving),
      resolveColor(colorMix[3], tokens, nextResolving),
      Number(colorMix[2]) / 100,
    );
  }
  throw new Error(`暂不支持的颜色表达式：${token} = ${value}`);
}

function composite(foreground: Color, background: Color): Color {
  const alpha = foreground.a + background.a * (1 - foreground.a);
  return {
    r:
      (foreground.r * foreground.a +
        background.r * background.a * (1 - foreground.a)) /
      alpha,
    g:
      (foreground.g * foreground.a +
        background.g * background.a * (1 - foreground.a)) /
      alpha,
    b:
      (foreground.b * foreground.a +
        background.b * background.a * (1 - foreground.a)) /
      alpha,
    a: alpha,
  };
}

function luminance(color: Color) {
  return [color.r, color.g, color.b]
    .map((channel) => channel / 255)
    .map((channel) =>
      channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4,
    )
    .reduce(
      (total, channel, index) =>
        total + channel * ([0.2126, 0.7152, 0.0722][index] ?? 0),
      0,
    );
}

export function contrast(
  foregroundToken: string,
  backgroundToken: string,
  tokens: Record<string, string>,
  surfaceToken = "--surface-scene",
) {
  const scene = composite(
    resolveColor(surfaceToken, tokens),
    resolveColor("--surface-scene", tokens),
  );
  const background = composite(resolveColor(backgroundToken, tokens), scene);
  const foreground = composite(
    resolveColor(foregroundToken, tokens),
    background,
  );
  const foregroundLuminance = luminance(foreground);
  const backgroundLuminance = luminance(background);
  return (
    (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
    (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
  );
}
