import { beforeEach, expect, it, vi } from "vitest";
import type { WebSession } from "./platform/session";

const boot = vi.hoisted(() => ({
  session: vi.fn<() => Promise<WebSession>>(),
  hostLoaded: vi.fn(),
  enter: vi.fn(),
}));
vi.mock("./platform/session", () => ({ requestSession: boot.session }));
vi.mock("@neuxbot/frontend/shared/styles/index.css", () => ({}));
vi.mock("./web-application", () => {
  boot.hostLoaded();
  return { enterWebApplication: boot.enter };
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});

it("会话握手与宿主模块并行，各自就绪后只进入一次", async () => {
  const session = {
    protocolVersion: 1,
    csrfToken: "test",
    expiresAt: 123,
    capabilities: { workspace: true, git: true, terminal: false },
  };
  let completeHandshake = () => {};
  boot.session.mockImplementation(
    () =>
      new Promise((resolve) => {
        completeHandshake = () => resolve(session);
      }),
  );
  const hostReady = new Promise<void>((resolve) => {
    boot.hostLoaded.mockImplementation(resolve);
  });
  const main = import("./main");
  await hostReady;
  expect(boot.session).toHaveBeenCalledOnce();
  expect(boot.enter).not.toHaveBeenCalled();
  completeHandshake();
  await main;
  expect(boot.enter).toHaveBeenCalledExactlyOnceWith(session);
});

it("握手失败时进入连接页且入口不自动重复请求", async () => {
  boot.session.mockRejectedValue(new Error("offline"));
  await import("./main");
  expect(boot.enter).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(boot.session).toHaveBeenCalledOnce();
});
