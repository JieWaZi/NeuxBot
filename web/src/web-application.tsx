import { i18n, initializeLanguage } from "@/shared/i18n";
import { createCoreWorkspaceServices } from "@neuxbot/frontend/core-workspace";
import { createCoreTerminalService } from "@neuxbot/frontend/core-terminal";
import { createRoot } from "react-dom/client";
import { configurePlatform } from "@neuxbot/frontend/platform";
import { startApplication } from "@neuxbot/frontend/start";
import { initializeTheme, ThemeProvider } from "@/shared/theme";
import { webHost } from "./platform/host";
import type { WebSession } from "./platform/session";

initializeTheme();
const stopLanguage = initializeLanguage();
configurePlatform({
  kind: "web",
  host: webHost,
  async getConnection() {
    throw new Error(i18n.t("common:serviceOffline"));
  },
});
window.addEventListener(
  "bot:web-session-expired",
  () => window.location.reload(),
  { once: true },
);
function connect(session: WebSession) {
  stopLanguage();
  const getConnection = async () => ({
    baseUrl: window.location.origin,
    credentials: "same-origin" as const,
    csrfToken: session.csrfToken,
  });
  const services = createCoreWorkspaceServices(webHost);
  configurePlatform({
    kind: "web",
    host: webHost,
    workspace: session.capabilities.workspace ? services.workspace : undefined,
    git: session.capabilities.git ? services.git : undefined,
    terminal: session.capabilities.terminal
      ? createCoreTerminalService(getConnection)
      : undefined,
    getConnection,
  });
  // 到期只重载当前页面，Core 中已接纳的工作继续运行。
  window.setTimeout(
    () => window.location.reload(),
    Math.max(0, session.expiresAt - Date.now()),
  );
  startApplication();
}
export async function enterWebApplication(session: WebSession | undefined) {
  if (session) {
    try {
      connect(session);
      return;
    } catch {
      // 首次装配失败同样允许从连接页重新建立本机会话。
    }
  }
  const { ConnectionScreen } = await import("./shell/connection-screen");
  const container = document.getElementById("root");
  if (!container) throw new Error(i18n.t("common:errors.rootMissing"));
  const root = createRoot(container);
  root.render(
    <ThemeProvider>
      <ConnectionScreen
        onConnected={(session) => {
          root.unmount();
          connect(session);
        }}
      />
    </ThemeProvider>,
  );
}
