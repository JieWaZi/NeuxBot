import "@neuxbot/frontend/shared/styles/index.css";
import { requestSession } from "./platform/session";

// 握手只需同源协议，可与 React 和宿主适配器的加载并行。
const [session, { enterWebApplication }] = await Promise.all([
  requestSession().catch(() => undefined),
  import("./web-application"),
]);
await enterWebApplication(session);
