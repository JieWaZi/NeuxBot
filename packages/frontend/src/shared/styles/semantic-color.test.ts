import { describe, expect, it } from "vitest";

import indexStyles from "./index.css?raw";
import themeStyles from "./theme.css?raw";

import { contrast, resolveColor, themeTokens } from "@/test/theme-colors";

describe("语义主题", () => {
  it.each(["light", "dark"] as const)(
    "%s 主题中文件类型链接在普通和悬停表面均保持正文对比度",
    (theme) => {
      const tokens = themeTokens(theme);
      const hoverRule =
        indexStyles.match(/\.file-reference:hover\s*\{([^}]+)\}/)?.[1] ?? "";
      const hoverBackground =
        /background-color:\s*([^;]+);/.exec(hoverRule)?.[1] ?? "";
      const bubbleColor =
        /--file-reference-bubble-color:\s*([^;]+);/.exec(indexStyles)?.[1] ??
        "";
      const userBubbleRule =
        indexStyles.match(
          /\.bg-user-message-background \.file-reference\s*\{([^}]+)\}/,
        )?.[1] ?? "";
      const userBubbleColor =
        /--file-reference-bubble-color:\s*([^;]+);/.exec(userBubbleRule)?.[1] ??
        "";
      for (const tone of [
        "neutral",
        "blue",
        "cyan",
        "teal",
        "green",
        "lime",
        "amber",
        "orange",
        "red",
        "purple",
      ]) {
        const rule =
          indexStyles.match(
            new RegExp(
              `\\.file-reference\\[data-file-tone="${tone}"\\]\\s*\\{([^}]+)\\}`,
            ),
          )?.[1] ?? "";
        const color =
          /--file-reference-default-color:\s*([^;]+);/.exec(rule)?.[1] ?? "";
        for (const [context, contentColor, surfaces] of [
          [
            "body",
            color,
            ["--surface-scene", "--surface-panel", "--surface-tertiary"],
          ],
          ["user", userBubbleColor, ["--user-message-background"]],
          ["main", bubbleColor, ["--main-conversation-message-background"]],
        ] as const) {
          const referenceTokens = {
            ...tokens,
            "--file-reference-default-color": color,
            "--file-reference-color": contentColor,
            "--file-reference-hover": hoverBackground,
          };
          const foreground = resolveColor(
            "--file-reference-color",
            referenceTokens,
          );
          const hover = resolveColor("--file-reference-hover", referenceTokens);
          expect({ ...hover, a: foreground.a }).toEqual(foreground);
          expect(hover.a).toBeCloseTo(foreground.a * 0.1);
          for (const surface of surfaces) {
            expect(
              contrast("--file-reference-color", surface, referenceTokens),
              `${theme}/${tone}/${context}/${surface}`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(
              contrast(
                "--file-reference-color",
                "--file-reference-hover",
                referenceTokens,
                surface,
              ),
              `${theme}/${tone}/${context}/${surface}/hover`,
            ).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    },
  );
  it.each(["light", "dark"] as const)(
    "%s 主题的十种分类底色都能辨认白色图标",
    (theme) => {
      const tokens = themeTokens(theme);
      const categories = [
        "code",
        "design",
        "data",
        "writing",
        "research",
        "web",
        "automation",
        "business",
        "communication",
        "tools",
      ];
      for (const category of categories) {
        expect(
          contrast(
            "--resource-category-content",
            `--resource-category-${category}`,
            tokens,
          ),
        ).toBeGreaterThanOrEqual(3);
      }
    },
  );

  it.each([
    ["light", "#f8f8f8", "#fcfcfc", "#ffffff"],
    ["dark", "#0e0e10", "#111113", "#141416"],
  ] as const)(
    "%s 的图标栏、侧栏和正文使用 Agent Chat Rail 色阶",
    (theme, rail, sidebar, panel) => {
      const tokens = themeTokens(theme);
      expect(tokens["--surface-module-rail"]).toBe(rail);
      expect(tokens["--shell-surface-frame"]).toBe(sidebar);
      expect(tokens["--shell-surface-canvas"]).toBe(panel);
      expect(resolveColor("--surface-chrome", tokens)).toEqual(
        resolveColor("--shell-surface-frame", tokens),
      );
      for (const surface of [
        "--surface-canvas",
        "--surface-panel",
        "--surface-scene",
        "--surface-workbench",
        "--resource-canvas",
        "--message-card-background",
      ]) {
        expect(resolveColor(surface, tokens), surface).toEqual(
          resolveColor("--shell-surface-canvas", tokens),
        );
      }
      for (const [text, resource] of [
        ["--content-primary", "--resource-content"],
        ["--content-secondary", "--resource-secondary"],
        ["--content-muted", "--resource-muted"],
      ] as const) {
        expect(resolveColor(resource, tokens)).toEqual(
          resolveColor(text, tokens),
        );
        for (const surface of [
          "--surface-module-rail",
          "--shell-surface-frame",
          "--shell-surface-canvas",
          "--surface-raised",
          "--selection-surface",
        ]) {
          expect(
            contrast(text, surface, tokens),
            text + " / " + surface,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    },
  );

  it.each(["light", "dark"] as const)(
    "%s 的宿主与官方组件共用中性主操作和蓝色键盘焦点",
    (theme) => {
      const tokens = themeTokens(theme);
      for (const [host, source] of [
        ["--action-primary", "--aui-primary"],
        ["--control-highlight-background", "--aui-primary"],
        ["--content-primary", "--aui-ink"],
        ["--focus-ring", "--aui-focus"],
        ["--field-background", "--aui-surface"],
      ] as const) {
        expect(resolveColor(host, tokens)).toEqual(
          resolveColor(source, tokens),
        );
      }
      for (const state of ["success", "danger", "warning", "info"]) {
        expect(
          contrast(
            "--status-" + state + "-content",
            "--status-" + state + "-surface",
            tokens,
          ),
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(indexStyles).not.toMatch(/--aui-[a-z-]+\s*:/);
      expect(indexStyles).toContain(
        "--color-control-switch-track-checked: var(--control-switch-track-checked);",
      );
    },
  );

  it("同时定义 Scene、内容、边框、状态和组件语义接口", () => {
    for (const token of [
      "--surface-scene",
      "--content-primary",
      "--border-default",
      "--status-warning-emphasis",
      "--selection-surface",
      "--field-border-focus",
    ]) {
      for (const mode of ["light", "dark"] as const) {
        expect(resolveColor(token, themeTokens(mode)), token).toBeDefined();
      }
    }

    expect(indexStyles).toContain(
      "--color-surface-scene: var(--surface-scene);",
    );
    expect(indexStyles).toContain("--color-warning: var(--warning);");
    expect(themeStyles).toContain("--warning: var(--status-warning-content);");
  });

  it("折叠导航时为场景顶栏控制保留鼠标命中区域", () => {
    expect(indexStyles).toMatch(
      /\[data-navigation-collapsed\]\s+\[data-scene-tab-strip\]\s*\{[^}]*-webkit-app-region:\s*no-drag;/,
    );
  });

  it.each(["light", "dark"] as const)(
    "%s 主题的正文、辅助文案和操作文字达到 WCAG AA 对比度",
    (theme) => {
      const tokens = themeTokens(theme);
      const pairs = [
        ["--content-primary", "--surface-scene"],
        ["--content-secondary", "--surface-scene"],
        ["--content-muted", "--surface-scene"],
        ["--content-caption", "--surface-scene"],
        ["--field-placeholder", "--field-background"],
        ["--user-message-content", "--user-message-background"],
        ["--content-primary", "--main-conversation-message-background"],
        ["--accent-foreground", "--accent-default"],
        ["--control-highlight-content", "--control-highlight-background"],
        ["--link-default", "--surface-scene"],
        ["--destructive", "--surface-scene"],
        ["--success", "--surface-scene"],
        ["--warning", "--surface-scene"],
        ["--action-primary-content", "--action-primary"],
        ["--destructive-foreground", "--destructive"],
        ["--success-foreground", "--success"],
        ["--warning-foreground", "--warning"],
      ] as const;
      for (const [foreground, background] of pairs) {
        expect(
          contrast(foreground, background, tokens),
          `${theme}: ${foreground} / ${background}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      expect(
        contrast("--focus-ring", "--field-background", tokens),
      ).toBeGreaterThanOrEqual(3);
      expect(
        contrast("--focus-ring", "--surface-module-rail", tokens),
      ).toBeGreaterThanOrEqual(3);
    },
  );
});
