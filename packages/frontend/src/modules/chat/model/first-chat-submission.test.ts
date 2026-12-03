import { expect, it, vi } from "vitest";
import { ApiError } from "@/shared/api/errors";
import type { CreateChatData } from "@/shared/api/generated/types.gen";
import { prepareFirstChatSubmission } from "./first-chat-submission";

it("接纳未知时保留原请求，旧附件不可读取也不能创建替代请求", async () => {
  const body: CreateChatData["body"] = {
    clientRequestId: "original",
    wakerId: "partner",
    runtimeId: "codex",
    text: "整理文件",
    permissionLevel: "full-access",
    attachments: [{ sourcePath: "upload:example" }],
  };
  const finished = vi.fn();
  const send = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("network"))
    .mockRejectedValueOnce(new ApiError("附件失效", "BadRequest", 400))
    .mockResolvedValueOnce({ chat: { id: "accepted" } });
  const prepared = prepareFirstChatSubmission(body, send, finished);

  await expect(prepared.accept()).rejects.toThrow("network");
  await expect(prepared.accept()).rejects.toThrow("附件失效");
  expect(prepared.hasUnconfirmedReceipt?.()).toBe(true);
  expect(finished).not.toHaveBeenCalled();
  await expect(prepared.accept()).resolves.toMatchObject({
    chat: { id: "accepted" },
  });
  prepared.confirmAccepted?.();
  expect(finished).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.map(([request]) => request)).toEqual([
    body,
    body,
    body,
  ]);
});

it("确认停止后原传输的失败不再恢复首发待确认", async () => {
  const body: CreateChatData["body"] = {
    clientRequestId: "original",
    wakerId: "partner",
    runtimeId: "codex",
    permissionLevel: "default",
    text: "核对",
  };
  let fail!: (error: unknown) => void;
  const finished = vi.fn();
  const prepared = prepareFirstChatSubmission(
    body,
    () =>
      new Promise((_resolve, reject) => {
        fail = reject;
      }),
    finished,
  );
  const pending = prepared.accept();
  expect(
    prepared.confirmRejected?.(new ApiError("", "OperationCanceled", 408)),
  ).toBe(true);
  fail(new TypeError("network"));
  await expect(pending).rejects.toThrow("network");
  expect(prepared.hasUnconfirmedReceipt?.()).toBe(false);
  expect(finished).toHaveBeenCalledOnce();
});

it("本地等待截止时保留原接纳身份，旧传输的迟到错误不能退役它", async () => {
  const body: CreateChatData["body"] = {
    clientRequestId: "original",
    wakerId: "partner",
    runtimeId: "codex",
    text: "继续核对",
    permissionLevel: "default",
  };
  const deadline = new AbortController();
  let reject!: (reason: unknown) => void;
  const transport = new Promise<never>((_resolve, fail) => {
    reject = fail;
  });
  const finished = vi.fn();
  const send = vi
    .fn()
    .mockReturnValueOnce(transport)
    .mockResolvedValueOnce({
      chat: { id: "accepted" },
    });
  const prepared = prepareFirstChatSubmission(body, send, finished);
  const waiting = prepared.accept(undefined, deadline.signal);
  deadline.abort(new DOMException("Deadline expired", "TimeoutError"));
  expect(prepared.hasUnconfirmedReceipt?.()).toBe(true);

  const failure = new ApiError("旧运行时拒绝", "RuntimeUnavailable", 500);
  reject(failure);
  await expect(waiting).rejects.toBe(failure);
  expect(prepared.hasUnconfirmedReceipt?.()).toBe(true);
  expect(finished).not.toHaveBeenCalled();

  await expect(prepared.accept()).resolves.toMatchObject({
    chat: { id: "accepted" },
  });
  prepared.confirmAccepted?.();
  expect(send.mock.calls.map(([original]) => original)).toEqual([body, body]);
  expect(finished).toHaveBeenCalledOnce();
});

it("原生设置明确拒绝后结束原提交，允许修改配置", async () => {
  const body: CreateChatData["body"] = {
    clientRequestId: "original",
    wakerId: "partner",
    runtimeId: "codex",
    permissionLevel: "default",
    text: "整理文件",
  };
  const finished = vi.fn();
  const send = vi
    .fn()
    .mockRejectedValue(
      new ApiError("模型拒绝", "RuntimeModelSelectionFailed", 500),
    );
  const prepared = prepareFirstChatSubmission(body, send, finished);
  await expect(prepared.accept()).rejects.toThrow("模型拒绝");
  expect(prepared.hasUnconfirmedReceipt?.()).toBe(false);
  expect(finished).toHaveBeenCalledTimes(1);
});

it("缺少权威对话标识的成功响应仍需确认，原请求明确缺失附件时可结束", async () => {
  const body: CreateChatData["body"] = {
    clientRequestId: "original",
    wakerId: "partner",
    runtimeId: "codex",
    permissionLevel: "default",
    text: "整理文件",
  };
  const finished = vi.fn();
  const send = vi
    .fn()
    .mockResolvedValueOnce({})
    .mockRejectedValueOnce(new ApiError("附件已过期", "40000000017", 400));
  const prepared = prepareFirstChatSubmission(body, send, finished);
  await expect(prepared.accept()).rejects.toThrow();
  expect(prepared.hasUnconfirmedReceipt?.()).toBe(true);
  await expect(prepared.accept()).rejects.toThrow("附件已过期");
  expect(prepared.hasUnconfirmedReceipt?.()).toBe(false);
  expect(finished).toHaveBeenCalledTimes(1);
});

it.each(["WakerNotFound", "ProjectNotFound", "OperationCanceled"])(
  "回执未确认后收到 %s，允许重新选择伙伴或项目",
  async (code) => {
    const body: CreateChatData["body"] = {
      clientRequestId: "original",
      wakerId: "partner",
      projectId: "project",
      runtimeId: "codex",
      permissionLevel: "default",
      text: "整理文件",
    };
    const finished = vi.fn();
    const send = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("network"))
      .mockRejectedValueOnce(new ApiError("原目标已删除", code, 404));
    const prepared = prepareFirstChatSubmission(body, send, finished);

    await expect(prepared.accept()).rejects.toThrow("network");
    expect(prepared.hasUnconfirmedReceipt?.()).toBe(true);
    await expect(prepared.accept()).rejects.toThrow("原目标已删除");
    expect(prepared.hasUnconfirmedReceipt?.()).toBe(false);
    expect(finished).toHaveBeenCalledTimes(1);
  },
);
