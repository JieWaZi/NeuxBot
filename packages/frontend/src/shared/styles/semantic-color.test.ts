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
        indexStyles.match(
          /:root\[data-theme="dark"\]\s+\[data-main-conversation\]\s+\[data-chat-message-bubble\]\s+\.file-reference\s*\{\s*--file-reference-color:([^;]+);/,
        )?.[1] ?? "";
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
        const userColor =
          /--file-reference-user-color:\s*([^;]+);/.exec(rule)?.[1] ?? "";
        for (const [context, contentColor, surfaces] of [
          [
            "body",
            color,
            ["--surface-scene", "--surface-panel", "--surface-tertiary"],
          ],
          ["user", userColor, ["--user-message-background"]],
          [
            "main",
            bubbleColor,
            [
              "--main-conversation-message-background",
              ...(theme === "dark"
                ? ["--main-conversation-user-background"]
                : []),
            ],
          ],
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
          expect({ ...hover, a: 1 }).toEqual(foreground);
          expect(hover.a).toBeCloseTo(0.1);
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

  it("浅色窗口、工作台和资源库共用中性灰外框与纯白内容底色", () => {
    const tokens = themeTokens("light");
    const frame = { r: 237, g: 236, b: 237, a: 1 };
    const sheet = { r: 255, g: 255, b: 255, a: 1 };
    expect(
      resolveColor("--main-conversation-message-background", tokens),
    ).toEqual({ r: 237, g: 235, b: 233, a: 1 });
    expect(resolveColor("--user-message-background", tokens)).toEqual({
      r: 0,
      g: 0,
      b: 0,
      a: 1,
    });
    expect(resolveColor("--user-message-content", tokens)).toEqual({
      r: 255,
      g: 255,
      b: 255,
      a: 1,
    });
    expect(indexStyles).toMatch(
      /:root\[data-theme="dark"\]\s+\[data-main-conversation\]\s+\[data-chat-message-bubble\]\.bg-user-message-background\s*\{/,
    );
    for (const surface of ["--shell-surface-frame", "--surface-chrome"]) {
      expect(resolveColor(surface, tokens), surface).toEqual(frame);
    }
    for (const surface of [
      "--shell-surface-canvas",
      "--surface-canvas",
      "--surface-panel",
      "--surface-scene",
      "--surface-workbench",
      "--resource-canvas",
      "--message-card-background",
    ]) {
      expect(resolveColor(surface, tokens), surface).toEqual(sheet);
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
        "--shell-surface-frame",
        "--shell-surface-canvas",
        "--surface-raised",
      ]) {
        expect(
          contrast(text, surface, tokens),
          text + " / " + surface,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it("使用 NeuxBot 主题绿统一亮暗主题与控件交互强调色", () => {
    expect(themeStyles).toContain(
      "--ref-bot-green-light: oklch(84.92% 0.127 150);",
    );
    expect(themeStyles).toContain("--ref-bot-green-dark: oklch(72% 0.13 150);");
    expect(themeStyles).toMatch(
      /\[data-theme="light"\][\s\S]*--accent-default: var\(--ref-bot-green-light\)/,
    );
    expect(themeStyles).toMatch(
      /\[data-theme="dark"\][\s\S]*--accent-default: var\(--ref-bot-green-dark\)/,
    );
    expect(
      themeStyles.match(
        /^\s+--control-highlight-background: var\(--accent-default\);/gm,
      ),
    ).toHaveLength(2);
    expect(indexStyles).toContain(
      "--color-control-switch-track-checked: var(--control-switch-track-checked);",
    );
  });

  it("同时定义 Scene、内容、边框、状态和组件语义接口", () => {
    for (const token of [
      "--surface-scene",
      "--content-primary",
      "--border-default",
      "--status-warning-emphasis",
      "--selection-surface",
      "--field-border-focus",
    ]) {
      expect(
        themeStyles.match(new RegExp(`^\\s+${token}:`, "gm")),
      ).toHaveLength(2);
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
        ...(theme === "dark"
          ? ([
              ["--content-primary", "--main-conversation-user-background"],
            ] as const)
          : []),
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
      // 基础主题不写入 affectUI 专用变量，窗口只映射中性色。
      expect(themeStyles).not.toMatch(/--aui-[a-z-]+\s*:/);
    },
  );
});
