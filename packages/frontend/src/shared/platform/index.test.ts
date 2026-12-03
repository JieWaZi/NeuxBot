import { configurePlatform, type Platform } from "./provider";

function installServices(methods: Record<string, unknown>) {
  configurePlatform({
    kind: "desktop",
    getConnection: async () => ({
      baseUrl: "http://127.0.0.1:8080",
      token: "test",
    }),
    host: methods,
    workspace: methods,
    git: methods,
    browser: methods,
    terminal: methods,
  } as unknown as Platform);
}

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  controlBrowserView,
  createBrowserView,
  getCoreConnection,
  importDroppedWorkspaceFiles,
  normalizeBrowserURL,
  observeWorkspaceResource,
  readWorkspaceResource,
  sanitizeDownloadFileName,
  stageAttachment,
} from "./index";
import type {
  WorkspaceResourceChangeEvent,
  WorkspaceResourceRead,
} from "@neuxbot/platform-contracts/resources";
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("桌面桥接", () => {
  it("剪贴板附件向宿主交付文件名、原字节和截止信号", async () => {
    const stage_attachment = vi.fn(
      async () => "/tmp/bot-attachments/image.png",
    );
    installServices({ stage_attachment });
    await expect(
      stageAttachment(
        new File([new Uint8Array([0, 255])], "image.png", {
          type: "image/png",
        }),
      ),
    ).resolves.toBe("/tmp/bot-attachments/image.png");
    expect(stage_attachment).toHaveBeenCalledWith({
      name: "image.png",
      bytes: new Uint8Array([0, 255]),
      signal: expect.any(AbortSignal),
    });
  });
  it("附件字节读取超时，迟到字节不发起上传", async () => {
    const deadline = new AbortController();
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockReturnValue(deadline.signal);
    const stage_attachment = vi.fn();
    installServices({ stage_attachment });
    let release!: (value: ArrayBuffer) => void;
    const unread = new Promise<ArrayBuffer>((resolve) => {
      release = resolve;
    });
    const file = new File([new Uint8Array([1])], "image.png");
    Object.defineProperty(file, "arrayBuffer", { value: () => unread });
    try {
      const pending = stageAttachment(file);
      const reason = new DOMException("Deadline expired", "TimeoutError");
      const rejected = expect(pending).rejects.toBe(reason);
      deadline.abort(reason);
      await rejected;
      release(new ArrayBuffer(1));
      await unread;
      expect(stage_attachment).not.toHaveBeenCalled();
    } finally {
      release(new ArrayBuffer(0));
      timeout.mockRestore();
    }
  });
  it("不把内置浏览器命令转成任意脚本", async () => {
    const browser_control = vi.fn();
    installServices({ browser_control });
    await controlBrowserView("view", "back");
    expect(browser_control).toHaveBeenCalledWith({
      viewId: "view",
      action: "back",
    });
  });
  it("本地 HTML 预览传递授权根目录", async () => {
    const browser_create = vi.fn(async () => "view");
    installServices({ browser_create });
    await createBrowserView(
      "file:///work/a.html",
      { x: 0, y: 0, width: 800, height: 600 },
      "/work",
      "chat-id",
    );
    expect(browser_create).toHaveBeenCalledWith({
      url: "file:///work/a.html",
      x: 0,
      y: 0,
      width: 800,
      height: 600,
      localRoot: "/work",
      chatId: "chat-id",
    });
  });
  it("连接由注入的平台提供", async () => {
    installServices({});
    await expect(getCoreConnection()).resolves.toEqual({
      baseUrl: "http://127.0.0.1:8080",
      token: "test",
    });
  });
});

describe("sanitizeDownloadFileName", () => {
  it("preserves case while replacing path and system separators", () => {
    expect(sanitizeDownloadFileName("Waker-Alice:/Profile?.zip")).toBe(
      "Waker-Alice__Profile_.zip",
    );
  });
});

describe("normalizeBrowserURL", () => {
  it("只接受 HTTP 和 HTTPS，并为地址栏域名补全 HTTPS", () => {
    expect(normalizeBrowserURL("example.com/path")).toBe(
      "https://example.com/path",
    );
    expect(normalizeBrowserURL("http://127.0.0.1:3000")).toBe(
      "http://127.0.0.1:3000/",
    );
    expect(normalizeBrowserURL("javascript:alert(1)")).toBeNull();
    expect(normalizeBrowserURL("file:///tmp/example.html")).toBeNull();
  });
});

describe("工作区资源 bridge", () => {
  it("拖入文件只发送 bytes 与 Chat scope，并逐项保留导入失败", async () => {
    const imported = vi.fn(async ({ name }: { name: string }) => {
      if (name === "已有.txt") throw new Error("文件已存在");
      return "资料/" + name;
    });
    installServices({
      open_workspace_scope: async () => ({ id: "scope", root: "/workspace" }),
      import_workspace_resource_bytes: imported,
    });
    const result = await importDroppedWorkspaceFiles(
      "chat-id",
      "资料",
      [new File(["hello"], "新文件.txt"), new File(["old"], "已有.txt")],
      "/workspace",
    );
    expect(result).toEqual({
      imported: ["资料/新文件.txt"],
      failed: [{ name: "已有.txt", message: "文件已存在" }],
    });
    expect(imported).toHaveBeenCalledWith({
      scopeId: "scope",
      directoryPath: "资料",
      root: "/workspace",
      name: "新文件.txt",
      bytes: new Uint8Array([104, 101, 108, 108, 111]),
    });
  });

  it("先监听后请求 ready，按序号保留 ready 期间到达的变化", async () => {
    let listener: ((event: WorkspaceResourceChangeEvent) => void) | undefined;
    let resolveReady!: (event: WorkspaceResourceChangeEvent) => void;
    const stopEvents = vi.fn();
    const unwatch_workspace_resource = vi.fn(async () => true);
    installServices({
      onWorkspaceResourceChange: (
        handler: (event: WorkspaceResourceChangeEvent) => void,
      ) => {
        listener = handler;
        return stopEvents;
      },
      watch_workspace_resource: () =>
        new Promise<WorkspaceResourceChangeEvent>((resolve) => {
          resolveReady = resolve;
        }),
      unwatch_workspace_resource,
    });
    const seen: number[] = [];
    const pending = observeWorkspaceResource("scope", "a.txt", (event) =>
      seen.push(event.sequence),
    );
    listener?.({ subscriptionId: "sub", sequence: 1, resource: null });
    resolveReady({ subscriptionId: "sub", sequence: 0, resource: null });
    const stop = await pending;
    expect(seen).toEqual([0, 1]);
    listener?.({ subscriptionId: "sub", sequence: 1, resource: null });
    expect(seen).toEqual([0, 1]);
    await stop();
    expect(stopEvents).toHaveBeenCalledOnce();
    expect(unwatch_workspace_resource).toHaveBeenCalledWith({
      scopeId: "scope",
      subscriptionId: "sub",
    });
  });

  it("read 发出后取消会通知 Main，迟到的 bytes 不回写", async () => {
    let finish!: (value: WorkspaceResourceRead) => void;
    let requestId = "";
    const read_workspace_resource = vi.fn(
      (request: {
        scopeId: string;
        relativePath: string;
        requestId: string;
      }) => {
        requestId = request.requestId;
        return new Promise<WorkspaceResourceRead>((resolve) => {
          finish = resolve;
        });
      },
    );
    const cancel_workspace_resource_read = vi.fn(async () => true);
    installServices({
      read_workspace_resource,
      cancel_workspace_resource_read,
    });
    const controller = new AbortController();
    const pending = readWorkspaceResource("scope", "a.txt", controller.signal);
    expect(requestId).toMatch(/^[0-9a-f-]{36}$/);
    controller.abort();
    finish({
      relativePath: "a.txt",
      size: 1,
      version: "1",
      modifiedAt: 0,
      mediaType: "text/plain",
      bytes: new Uint8Array([65]),
    });
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel_workspace_resource_read).toHaveBeenCalledWith({
      scopeId: "scope",
      requestId,
    });
  });
});
