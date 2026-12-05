import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";

import { StartupScreen, type StartupStage } from "@/app/startup-screen";
import { prepareWelcomeAssets } from "@/app/welcome/welcome-brand";
import { logger } from "@/shared/diagnostics/logger";
import { observeReactPerformanceMeasures } from "@/shared/diagnostics/react-performance-measures";
import { initializeApi } from "@/shared/api/runtime";
import { i18n, initializeLanguage } from "@/shared/i18n";
import { isDesktopRuntime } from "@/shared/platform";
import { initializeTheme, ThemeProvider } from "@/shared/theme";

let activeRoot: Root | undefined;
let stopPerformanceMeasures: (() => void) | undefined;
let stopLanguage: (() => void) | undefined;

export function startApplication(): void {
  stopLanguage?.();
  stopLanguage = initializeLanguage();
  initializeTheme();
  const startupStarted = performance.now();
  const startupTimings: Record<string, number> = {};
  const noteStartup = (phase: string) => {
    startupTimings[phase] = Math.round(performance.now() - startupStarted);
    performance.mark?.(`bot.startup.${phase}`);
  };
  noteStartup("entry");
  const container = document.getElementById("root");
  if (!container) throw new Error(i18n.t("common:errors.rootMissing"));
  stopPerformanceMeasures?.();
  stopPerformanceMeasures = observeReactPerformanceMeasures();
  const root = createRoot(container);
  activeRoot = root;

  let attempt = 0;
  let welcomeCompleted = false;
  let completeWelcome: () => void;
  const welcomeFinished = new Promise<void>((resolve) => {
    completeWelcome = () => {
      if (welcomeCompleted) return;
      welcomeCompleted = true;
      noteStartup("welcomeComplete");
      resolve();
    };
  });

  async function start() {
    const attemptId = ++attempt;
    const isCurrent = () => attemptId === attempt && activeRoot === root;
    let stage: StartupStage = "connection";
    const showStartup = (error?: string) =>
      root.render(
        <StrictMode>
          <ThemeProvider>
            <StartupScreen
              stage={stage}
              intro={!welcomeCompleted}
              onIntroComplete={completeWelcome}
              error={error}
              onRetry={() => {
                void start();
              }}
            />
          </ThemeProvider>
        </StrictMode>,
      );
    showStartup();
    // 品牌代码先准备，随后在欢迎播放和服务连接期间加载工作区；预先接住模块失败。
    const workspace = prepareWelcomeAssets()
      .then(() => {
        if (isCurrent()) noteStartup("brandAssetsReady");
        return import("@/app/workspace");
      })
      .then(
        (module) => {
          if (isCurrent()) noteStartup("workspaceModuleReady");
          return { ok: true as const, module };
        },
        (error: unknown) => ({ ok: false as const, error }),
      );
    try {
      // 连接 Core 期间加载查询代码，让目录请求赶在工作台首帧之前发出。
      const [, { prepareWorkspace }] = await Promise.all([
        initializeApi().then(() => {
          if (!isCurrent()) return;
          noteStartup("coreReady");
          stage = "workspace";
          showStartup();
        }),
        import("@/app/workspace-query-client"),
      ]);
      if (!isCurrent()) return;
      // Core 已连接即可读取准入快照，与工作台代码并行准备，沿用工作台的同一个 Query Cache。
      const snapshot = prepareWorkspace(
        isDesktopRuntime() ? isCurrent : undefined,
      ).then(() => {
        if (isCurrent()) noteStartup("runtimesReady");
      });
      const [workspaceModule] = await Promise.all([
        workspace.then((result) => {
          if (!result.ok) throw result.error;
          return result.module;
        }),
        welcomeFinished,
        snapshot,
      ]);
      if (!isCurrent()) return;
      for (const phase of ["characterReady", "logoReady"]) {
        const mark = performance
          .getEntriesByName?.(`bot.startup.${phase}`, "mark")
          .at(-1);
        if (mark)
          startupTimings[phase] = Math.round(mark.startTime - startupStarted);
      }
      noteStartup("handoffRequested");
      logger.info("startup renderer phases", {
        attempt: attemptId,
        milliseconds: { ...startupTimings },
      });
      workspaceModule.renderWorkspace(root);
    } catch (error) {
      if (!isCurrent()) return;
      showStartup(
        error instanceof Error
          ? error.message
          : typeof error === "string"
            ? error
            : i18n.t("startup.unknownError"),
      );
    }
  }

  void start();
}

/** 登录失效或退出时释放界面、请求和事件，保留 Core 已接纳工作。 */
export async function resetApplicationSession(): Promise<void> {
  activeRoot?.unmount();
  stopLanguage?.();
  activeRoot = undefined;
  stopPerformanceMeasures?.();
  stopPerformanceMeasures = undefined;
  const [{ appQueryClient }, { resetGlobalEvents }, { resetApiConnection }] =
    await Promise.all([
      import("@/app/workspace-query-client"),
      import("@/shared/api/global-events"),
      import("@/shared/api/runtime"),
    ]);
  await appQueryClient.cancelQueries();
  appQueryClient.clear();
  await resetGlobalEvents();
  resetApiConnection();
}
