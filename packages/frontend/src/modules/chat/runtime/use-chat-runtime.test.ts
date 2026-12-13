import {
  dismissErrorNotice,
  runErrorNoticeAction,
  useErrorNotices,
  reportErrorNotice,
} from "@/shared/api/error-notices";
import type { AppendMessage, ExternalStoreAdapter } from "@assistant-ui/react";
import { act, render, renderHook, waitFor } from "@testing-library/react";
import { createElement, useLayoutEffect, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { chatMessagesKey, chatMessageSource } from "../api/chat-queries";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { toThreadMessage } from "./chat-projection";
import { useChatRuntime as useProductionChatRuntimeImpl } from "./use-chat-runtime";
import {
  ChatQueueProvider,
  useChatQueueStore,
  type ChatSubmissionPreparer,
} from "./chat-queue-store";
import { classifyChatSendFailure } from "./chat-send-failure";
import { conversationKeyOf } from "../model/conversation-identity";
import { ApiError, toApiError } from "@/shared/api/errors";
import { i18n } from "@/shared/i18n";
import {
  clearStableCreateRequest,
  withStableCreateRequest,
} from "@/shared/lib/create-request-idempotency";
import type { GithubComJieWaZiNeuxBotServerServicesExecutionAcceptedExecution as MessageResult } from "@/shared/api/generated/types.gen";
import type { ChatEvent } from "@/shared/api/events";

type TestRuntimeAdapter = ExternalStoreAdapter & {
  messages?: readonly unknown[];
  convertMessage?: (message: unknown, index: number) => unknown;
};

const {
  projectedMessages,
  runtimeAdapter,
  subscriptionOptions,
  subscribeChatMock,
} = vi.hoisted(() => ({
  projectedMessages: { current: [] as unknown[] },
  runtimeAdapter: { current: undefined as TestRuntimeAdapter | undefined },
  subscriptionOptions: {
    current: undefined as
      | {
          onEvent: (event: ChatEvent) => void;
          onReconnect?: () => void;
          onGap?: (expected: number, received: number) => void;
          onState?: (
            state:
              "connecting" | "open" | "reconnecting" | "unavailable" | "closed",
          ) => void;
          reconcileCursor?: (
            signal: AbortSignal,
          ) => Promise<number | undefined>;
          onUnavailable?: () => void;
        }
      | undefined,
  },
  subscribeChatMock: vi.fn(
    (
      _chatId: string,
      options: {
        onEvent: (event: ChatEvent) => void;
        onReconnect?: () => void;
        onUnavailable?: () => void;
        after?: number;
      },
    ) => {
      subscriptionOptions.current = options;
      return vi.fn();
    },
  ),
}));

vi.mock("@assistant-ui/react", () => ({
  useExternalStoreRuntime: (adapter: TestRuntimeAdapter) => {
    runtimeAdapter.current = adapter;

    return {};
  },
}));

vi.mock("@/shared/api/events", () => ({
  subscribeChat: subscribeChatMock,
}));

const queuedMessage: AppendMessage = {
  role: "user",
  content: [{ type: "text", text: "排队消息" }],
  attachments: [],
  createdAt: new Date(0),
  metadata: { custom: {} },
  parentId: null,
  sourceId: null,
  runConfig: undefined,
};

type RuntimeOptions = Omit<
  Parameters<typeof useProductionChatRuntime>[0],
  "prepareSubmission" | "messageSource"
> & {
  messages: Parameters<
    typeof useProductionChatRuntime
  >[0]["messageSource"]["snapshot"]["messages"];
  latestSequence: number;
  isHistoryReady: boolean;
  send: (
    text: string,
    chatId?: string,
    paths?: string[],
    selection?: Parameters<
      Parameters<typeof useProductionChatRuntime>[0]["prepareSubmission"]
    >[3],
  ) => Promise<MessageResult>;
};
function useProductionChatRuntime(
  options: Parameters<typeof useProductionChatRuntimeImpl>[0],
) {
  const runtime = useProductionChatRuntimeImpl(options);
  useLayoutEffect(() => {
    projectedMessages.current = runtime.messages.map((message) =>
      toThreadMessage(message, options.incompleteErrorText),
    );
  }, [runtime.messages, options.incompleteErrorText]);
  return runtime;
}

function useChatRuntime(options: RuntimeOptions) {
  const runtime = useProductionChatRuntime({
    ...options,
    messageSource: chatMessageSource(queryClient, options.chatId, {
      messages: options.messages,
      latestSequence: options.latestSequence,
      ready: options.isHistoryReady,
    }),
    prepareSubmission: (...args) => ({
      submissionId: `input:${options.queueKey}`,
      accept: () => options.send(...args),
    }),
  });
  return runtime;
}

function runtimeOptions(queueKey: string): RuntimeOptions {
  return {
    conversationKey: conversationKeyOf(`scope:${queueKey}`, queueKey),
    queueKey,
    chatId: queueKey,
    messages: [],
    latestSequence: 1,
    activeExecutionId: "execution-1" as string | undefined,
    isHistoryReady: true,
    isLoading: false,
    isSendDisabled: false,
    attachmentOnlyText: "请查看附件。",
    incompleteErrorText: "执行未完成",
    selection: {
      runtimeId: "codex",
      model: "gpt-5",
      reasoning: "high",
      permissionLevel: "auto",
    },
    send: vi.fn(),
    cancel: vi.fn(),
    onStarted: vi.fn(),
    onTerminal: vi.fn(),
  };
}

let queryClient: QueryClient;

function TestProviders({ children }: { children: ReactNode }) {
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(ChatQueueProvider, null, children),
  );
}

function RuntimeHarness({ options }: { options: RuntimeOptions }) {
  useChatRuntime(options);
  return null;
}

function RuntimeRemountHarness({
  hookKey,
  options,
}: {
  hookKey: string;
  options: RuntimeOptions;
}) {
  return createElement(
    TestProviders,
    null,
    createElement(RuntimeHarness, { key: hookKey, options }),
  );
}

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  runtimeAdapter.current = undefined;
  projectedMessages.current = [];
  subscriptionOptions.current = undefined;
  subscribeChatMock.mockClear();
  const notices = renderHook(useErrorNotices);
  act(() => {
    for (const notice of notices.result.current) dismissErrorNotice(notice.id);
  });
  notices.unmount();
});

describe("useChatRuntime queue", () => {
  const wrapper = TestProviders;

  it("保留原排队消息的引用目标并在出队时显示在乐观消息中", async () => {
    const replyTo = {
      messageId: "message-original",
      role: "assistant" as const,
      preview: "原消息",
    };
    const send = vi.fn(() => new Promise<MessageResult>(() => {}));
    const options = {
      ...runtimeOptions("chat-reply-queue"),
      selection: { ...runtimeOptions("chat-reply-queue").selection, replyTo },
      send,
    };
    const { result, rerender } = renderHook(useChatRuntime, {
      wrapper,
      initialProps: options,
    });
    act(() =>
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false }),
    );
    rerender({
      ...options,
      selection: {
        ...options.selection,
        replyTo: {
          messageId: "message-newer",
          role: "assistant",
          preview: "新版引用",
        },
      },
    });
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "execution.completed",
        message: {
          id: "execution-1",
          role: "assistant",
          executionId: "execution-1",
          status: "completed",
        },
      }),
    );
    await waitFor(() =>
      expect(
        result.current.messages.find((item) => item.optimistic),
      ).toMatchObject({
        role: "user",
        content: "排队消息",
        replyTo,
      }),
    );
  });

  it.each([false, true])(
    "明确拒绝引用回复时恢复空草稿或重试原来的输入，新草稿存在=%s",
    async (hasNewDraft) => {
      const replyTo = {
        messageId: "message-original",
        role: "assistant",
        preview: "原消息",
      } as const;
      const restore = vi.fn();
      const send = vi
        .fn()
        .mockRejectedValueOnce(
          new ApiError("引用消息不可用", "ChatReplyTargetUnavailable", 400),
        )
        .mockResolvedValueOnce({
          chat: { id: "chat-reply-rejected" },
          execution: { id: "accepted", status: "running" },
        });
      const options = {
        ...runtimeOptions("chat-reply-rejected"),
        activeExecutionId: undefined,
        captureReplyDraft: () => ({ isEmpty: () => !hasNewDraft, restore }),
        selection: {
          ...runtimeOptions("chat-reply-rejected").selection,
          replyTo,
        },
        send,
      };
      const { result } = renderHook(
        () => ({ chat: useChatRuntime(options), notices: useErrorNotices() }),
        { wrapper },
      );
      await act(async () => {
        await runtimeAdapter.current?.onNew?.(queuedMessage);
      });
      await waitFor(() => {
        expect(result.current.notices[0]?.action).toBe(
          hasNewDraft ? "retry" : undefined,
        );
        if (!hasNewDraft) expect(restore).toHaveBeenCalledOnce();
      });
      if (hasNewDraft) {
        expect(restore).not.toHaveBeenCalled();
        await act(async () => {
          const notice = result.current.notices[0];
          if (!notice) throw new Error("缺少回复发送失败提示");
          await runErrorNoticeAction(notice.id);
        });
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
        expect(
          result.current.chat.messages.find((item) => item.role === "user"),
        ).toMatchObject({ replyTo });
      }
    },
  );

  it("回执未知时对账后重试同一个引用请求", async () => {
    const options = runtimeOptions("chat-reply-unconfirmed");
    const replyTo = {
      messageId: "message-original",
      role: "assistant",
      preview: "原消息",
    } as const;
    const accept = vi
      .fn<() => Promise<MessageResult>>()
      .mockRejectedValueOnce(new ApiError("Failed to fetch", "NETWORK"))
      .mockResolvedValueOnce({
        chat: { id: options.chatId },
        execution: { id: "accepted", userMessageId: "sent-user" },
      });
    const prepareSubmission = vi.fn(() => ({
      submissionId: "reply-1",
      accept,
    }));
    const reconcile = vi.fn(async () => undefined);
    const { result } = renderHook(
      () => ({
        chat: useProductionChatRuntime({
          ...options,
          activeExecutionId: undefined,
          selection: { ...options.selection, replyTo },
          messageSource: {
            snapshot: { messages: [], latestSequence: 1, ready: true },
            commit: () => undefined,
            reconcile,
          },
          prepareSubmission,
        }),
        notices: useErrorNotices(),
      }),
      { wrapper },
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    const notice = result.current.notices[0];
    expect(notice?.action).toBe("retry");
    if (!notice) throw new Error("缺少回复发送提示");
    await act(async () => {
      await runErrorNoticeAction(notice.id);
    });
    expect(prepareSubmission).toHaveBeenCalledOnce();
    expect(accept).toHaveBeenCalledTimes(2);
    expect(reconcile).toHaveBeenCalledTimes(2);
    expect(result.current.notices).toHaveLength(0);
    expect(
      result.current.chat.messages.find((item) => item.id === "sent-user"),
    ).toMatchObject({ replyTo });
  });

  it.each(["rejected", "queued"] as const)(
    "较早的团队回复结算后，较晚的回执不会复活其占位消息：%s",
    async (outcome) => {
      const options = runtimeOptions("team-overlapping-replies");
      type Receipt = { queuedInput: { id: string; status: "pending" } };
      const requests: Array<{
        reject: (error: Error) => void;
        resolve: (value: Receipt) => void;
      }> = [];
      const { result } = renderHook(
        () =>
          useProductionChatRuntime({
            ...options,
            activeExecutionId: undefined,
            serverManagedQueue: true,
            selection: {
              ...options.selection,
              replyTo: {
                messageId: "original",
                role: "assistant",
                preview: "原消息",
              },
            },
            captureDraft: () => () => false,
            messageSource: {
              snapshot: { messages: [], latestSequence: 1, ready: true },
              commit: () => undefined,
              reconcile: async () => undefined,
            },
            prepareSubmission: () => ({
              submissionId: `overlap-${requests.length + 1}`,
              confirmRejected: () => true,
              accept: () =>
                new Promise<Receipt>((resolve, reject) => {
                  requests.push({ resolve, reject });
                }),
            }),
          }),
        { wrapper },
      );
      const enqueue = () =>
        runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
      await act(async () => enqueue());
      await act(async () => enqueue());
      const [first, second] = requests;
      if (!first || !second) throw new Error("缺少团队回复提交");
      await act(async () => {
        if (outcome === "rejected")
          first.reject(
            new ApiError("原消息不可用", "ChatReplyTargetUnavailable", 404),
          );
        else
          first.resolve({ queuedInput: { id: "queue-a", status: "pending" } });
      });
      await act(async () =>
        second.resolve({ queuedInput: { id: "queue-b", status: "pending" } }),
      );
      expect(result.current.messages).toEqual([]);
      expect(result.current.isRunning).toBe(false);
    },
  );

  it("团队引用回复排队回执保留原草稿结算，收到主聊天消息后才确认", async () => {
    const options = runtimeOptions("chat-team-queued-reply");
    const settle = vi.fn(() => false);
    const confirmAccepted = vi.fn();
    const submissionId = "queued-reply-submission";
    const accept = vi.fn(async () => ({
      queuedInput: { id: "lead-input-id", status: "pending" as const },
    }));
    renderHook(
      () =>
        useProductionChatRuntime({
          ...options,
          serverManagedQueue: true,
          selection: {
            ...options.selection,
            replyTo: {
              messageId: "original-message",
              role: "assistant",
              preview: "原引用消息",
            },
          },
          captureDraft: () => settle,
          messageSource: {
            snapshot: { messages: [], latestSequence: 1, ready: true },
            commit: () => undefined,
            reconcile: async () => undefined,
          },
          prepareSubmission: () => ({
            submissionId,
            confirmAccepted,
            accept,
          }),
        }),
      { wrapper },
    );

    await act(async () => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    expect(accept).toHaveBeenCalledOnce();
    expect(confirmAccepted).not.toHaveBeenCalled();
    expect(settle).not.toHaveBeenCalled();

    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "message.user_created",
        message: { id: "accepted-message", role: "user", submissionId },
      }),
    );
    expect(confirmAccepted).toHaveBeenCalledOnce();
    expect(settle).toHaveBeenCalledExactlyOnceWith(false);
  });

  it.each([undefined, "existing-chat"])(
    "仅新建会话的首次请求标记会话准备：%s",
    async (chatId) => {
      let finish: (value: MessageResult) => void = () => {};
      const options = {
        ...runtimeOptions(chatId ?? "draft:first-send"),
        chatId,
        activeExecutionId: undefined,
        send: () =>
          new Promise<MessageResult>((resolve) => {
            finish = resolve;
          }),
      };
      const { result } = renderHook(() => useChatRuntime(options), { wrapper });
      let submission: Promise<void> | void;
      act(() => {
        submission = runtimeAdapter.current?.onNew?.(queuedMessage);
      });
      expect(
        result.current.messages.find((message) => message.role === "assistant"),
      ).toMatchObject({
        status: "pending",
        preparingSession: !chatId,
      });
      await act(async () => {
        finish({
          chat: { id: chatId ?? "created-chat" },
          execution: { id: "first-execution", status: "running" },
        });
        await submission;
      });
      expect(
        result.current.messages.find((message) => message.role === "assistant"),
      ).toMatchObject({ status: "running", preparingSession: false });
    },
  );

  it.each(["completed", "failed", "canceled"] as const)(
    "断线后仅 REST %s 权威终态也能清除同次执行的运行占位",
    async (status) => {
      const options = runtimeOptions("chat-rest-terminal");
      const { result, rerender } = renderHook(
        (current: RuntimeOptions) => useChatRuntime(current),
        { wrapper, initialProps: options },
      );
      act(() =>
        subscriptionOptions.current?.onEvent({
          type: "assistant.message",
          sequence: 2,
          message: {
            id: "assistant-1",
            role: "assistant",
            executionId: "execution-1",
            status: "running",
            revision: 10,
          },
        }),
      );
      await waitFor(() => expect(projectedMessages.current).toHaveLength(1));
      act(() => subscriptionOptions.current?.onUnavailable?.());
      expect(result.current.isRunning).toBe(true);
      expect(options.cancel).not.toHaveBeenCalled();
      rerender({
        ...options,
        latestSequence: 3,
        messages: [
          {
            id: "assistant-1",
            role: "assistant",
            executionId: "execution-1",
            status,
            revision: 9,
          },
        ],
      });
      await waitFor(() => expect(result.current.isRunning).toBe(false));
      expect(projectedMessages.current).toEqual([
        expect.objectContaining({
          id: "assistant-1",
          status: expect.objectContaining({
            type: status === "completed" ? "complete" : "incomplete",
          }),
        }),
      ]);
    },
  );

  it("旧执行的 REST 终态保留摘要游标之后的新执行占位", async () => {
    const options = runtimeOptions("chat-new-execution");
    const { result, rerender } = renderHook(
      (current: RuntimeOptions) => useChatRuntime(current),
      { wrapper, initialProps: options },
    );
    act(() =>
      subscriptionOptions.current?.onEvent({
        type: "assistant.message",
        sequence: 10,
        message: {
          id: "assistant-new",
          role: "assistant",
          executionId: "execution-2",
          createdSequence: 10,
          status: "running",
          revision: 10,
        },
      }),
    );
    await waitFor(() => expect(projectedMessages.current).toHaveLength(1));
    rerender({
      ...options,
      activeExecutionId: undefined,
      lastEndedExecutionId: "execution-1",
      initialInteractionSequence: 9,
      latestSequence: 9,
      messages: [
        {
          id: "assistant-old",
          role: "assistant",
          executionId: "execution-1",
          status: "failed",
          revision: 9,
        },
      ],
    });
    expect(result.current.isRunning).toBe(true);
    expect(projectedMessages.current).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "assistant-new",
          status: { type: "running" },
        }),
      ]),
    );
  });

  it("隐藏会话暂停实时历史消费，重新可见时恢复原会话订阅", () => {
    const options = runtimeOptions("chat-hidden");
    const { rerender } = renderHook(
      ({ active }) => useChatRuntime({ ...options, queueActive: active }),
      { wrapper, initialProps: { active: false } },
    );
    expect(subscribeChatMock).not.toHaveBeenCalled();
    rerender({ active: true });
    expect(subscribeChatMock).toHaveBeenCalledTimes(1);
    const close = subscribeChatMock.mock.results[0]?.value;
    rerender({ active: false });
    expect(close).toHaveBeenCalledTimes(1);
    rerender({ active: true });
    expect(subscribeChatMock).toHaveBeenCalledTimes(2);
    expect(subscribeChatMock.mock.calls[1]?.[0]).toBe("chat-hidden");
  });

  it("事件到达后立即隐藏不会推进尚未投影的历史游标", () => {
    vi.useFakeTimers();
    const options = runtimeOptions("chat-batch-hidden");
    const { rerender, unmount } = renderHook(
      ({ active }) => useChatRuntime({ ...options, queueActive: active }),
      { wrapper, initialProps: { active: true } },
    );
    try {
      act(() => {
        subscriptionOptions.current?.onEvent({
          sequence: 2,
          type: "runtime.event",
          message: {
            id: "execution-1",
            executionId: "execution-1",
            role: "assistant",
            status: "running",
            content: "未提交批次",
            revision: 2,
          },
        });
      });
      rerender({ active: false });
      rerender({ active: true });
      expect(subscribeChatMock.mock.calls[1]?.[1].after).toBe(1);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("响应未知时只检查状态，不重新发送；后续发送成功清除发送错误", async () => {
    const invalidations = vi.spyOn(queryClient, "invalidateQueries");
    const send = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("Failed to fetch", "NETWORK"))
      .mockResolvedValue({
        chat: { id: "chat-unknown" },
        execution: { id: "new", status: "running" },
      });
    const options = {
      ...runtimeOptions("chat-unknown"),
      activeExecutionId: undefined,
      send,
    };
    const { result } = renderHook(
      () => ({ chat: useChatRuntime(options), notices: useErrorNotices() }),
      { wrapper },
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    await waitFor(() => expect(invalidations).toHaveBeenCalledTimes(1));
    const notice = result.current.notices[0];
    expect(notice).toMatchObject({
      message: expect.stringContaining("发送结果未知"),
      scope: "chat-unknown",
      action: "check",
    });
    expect(
      JSON.parse(localStorage.getItem("bot:error-notices") ?? "[]"),
    ).not.toContainEqual(expect.objectContaining({ id: notice?.id }));
    await act(async () => {
      if (!notice) throw new Error("发送错误提示缺失");
      await runErrorNoticeAction(notice.id);
    });
    expect(send).toHaveBeenCalledTimes(1);
    expect(result.current.notices).toHaveLength(1);
    act(() =>
      reportErrorNotice({
        messageSource: "public",
        id: "other-query",
        scope: "chat-unknown",
        operation: "query:chat-unknown",
        message: "查询失败",
      }),
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(result.current.notices.map((item) => item.id)).toEqual([
      "other-query",
    ]);
  });

  it("发送保留正文首尾的空白", async () => {
    const options = runtimeOptions("chat-original-text");
    const text = "    return value\n\n";
    renderHook(() => useChatRuntime(options), { wrapper });

    await act(async () => {
      await runtimeAdapter.current?.onNew?.({
        ...queuedMessage,
        content: [{ type: "text", text }],
      });
    });
    expect(options.send).toHaveBeenCalledWith(
      text,
      "chat-original-text",
      [],
      expect.anything(),
    );
  });

  it("发送中卸载后收到网络错误，不污染重新打开的聊天", async () => {
    let reject!: (error: Error) => void;
    const send = vi.fn(
      () =>
        new Promise<MessageResult>((_, fail) => {
          reject = fail;
        }),
    );
    const options = {
      ...runtimeOptions("chat-reloaded"),
      activeExecutionId: undefined,
      send,
    };
    const notices = renderHook(useErrorNotices);
    const original = renderHook(() => useChatRuntime(options), { wrapper });
    let pending: Promise<void> | void;
    act(() => {
      pending = runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    original.unmount();
    const reopened = renderHook(
      () =>
        useChatRuntime({
          ...options,
          messages: [
            {
              id: "accepted-answer",
              role: "assistant",
              status: "running",
              content: "已从 Core 恢复",
              executionId: "accepted-answer",
            },
          ],
          activeExecutionId: "accepted-answer",
        }),
      { wrapper },
    );
    await act(async () => {
      reject(new ApiError("Failed to fetch", "NETWORK"));
      await pending;
    });
    expect(notices.result.current).toEqual([]);
    expect(reopened.result.current.isRunning).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("原提交随后出现在持久历史时清除本次回执提示", async () => {
    const queue = "chat-late-confirmation";
    const options = {
      ...runtimeOptions(queue),
      activeExecutionId: undefined,
      send: vi
        .fn()
        .mockRejectedValue(new ApiError("Failed to fetch", "NETWORK")),
    };
    const { result } = renderHook(
      () => ({ chat: useChatRuntime(options), notices: useErrorNotices() }),
      { wrapper },
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    expect(result.current.chat.sendFailure.kind).toBe("unknown");
    expect(result.current.notices).toHaveLength(1);
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "message.user_created",
        message: {
          id: "confirmed-user",
          submissionId: `input:${queue}`,
          role: "user",
          content: "排队消息",
          revision: 2,
        },
      }),
    );
    expect(result.current.chat.sendFailure.kind).toBe("none");
    expect(result.current.notices).toEqual([]);
    expect(options.send).toHaveBeenCalledTimes(1);
  });

  it("流恢复成功只清理连接错误，其他操作错误继续保留", () => {
    const { result } = renderHook(
      () => ({
        chat: useChatRuntime(runtimeOptions("stream-chat")),
        notices: useErrorNotices(),
      }),
      { wrapper },
    );
    act(() => {
      subscriptionOptions.current?.onUnavailable?.();
      reportErrorNotice({
        messageSource: "public",
        id: "query-error",
        scope: "chat:stream-chat",
        operation: "query:stream-chat",
        message: "查询失败",
      });
    });
    expect(result.current.notices).toHaveLength(2);
    act(() => subscriptionOptions.current?.onReconnect?.());
    expect(result.current.notices.map((item) => item.id)).toEqual([
      "query-error",
    ]);
  });

  it("Codex 已丢失的会话给出恢复建议，不提供无效的状态检查", async () => {
    const raw = JSON.stringify({
      code: -32603,
      message: "Internal error",
      data: {
        error:
          "resuming codex thread abc: codex app-server error -32600: no rollout found for thread id abc",
      },
    });
    const options = {
      ...runtimeOptions("chat-missing-rollout"),
      send: vi.fn().mockRejectedValue(
        toApiError(
          {
            key: "RuntimeSessionNotFound",
            message: raw,
            messageSource: "localized",
          },
          500,
        ),
      ),
    };
    const { result } = renderHook(
      () => ({ chat: useChatRuntime(options), notices: useErrorNotices() }),
      { wrapper },
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    expect(result.current.notices[0]).toMatchObject({
      message: "智能体会话已失效，请新建对话后继续",
      errorCode: "RuntimeSessionNotFound",
      messageSource: "localized",
      action: undefined,
    });
    expect(options.onTerminal).not.toHaveBeenCalled();
  });

  it("明确的发送限流可重试，并保留原输入和选择", async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("请求过于频繁", "RateLimited", 429))
      .mockResolvedValue({
        chat: { id: "chat-rate" },
        execution: { id: "new", status: "running" },
      });
    const options = {
      ...runtimeOptions("chat-rate"),
      activeExecutionId: undefined,
      send,
    };
    const { result } = renderHook(
      () => ({ chat: useChatRuntime(options), notices: useErrorNotices() }),
      { wrapper },
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    expect(result.current.notices[0]?.action).toBe("retry");
    await act(async () => {
      const notice = result.current.notices[0];
      if (!notice) throw new Error("限流错误提示缺失");
      await runErrorNoticeAction(notice.id);
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    expect(result.current.notices).toHaveLength(0);
  });

  it("收到执行终态后立即结束运行状态", async () => {
    const { result } = renderHook(
      () => useChatRuntime(runtimeOptions("chat-1")),
      { wrapper },
    );
    expect(result.current.isRunning).toBe(true);

    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "execution.completed",
        message: {
          id: "assistant-1",
          role: "assistant",
          executionId: "execution-1",
          content: "",
          status: "completed",
          revision: 2,
        },
      });
    });

    await waitFor(() => expect(result.current.isRunning).toBe(false));
  });

  it("连续持久事件合并原历史缓存，终态只刷新摘要并保留旧分页", async () => {
    const options = runtimeOptions("chat-contiguous");
    const olderPage = {
      resources: [{ id: "old-user", role: "user", content: "更早输入" }],
      hasMore: true,
      nextBeforeSequence: 1,
    };
    queryClient.setQueryData(chatMessagesKey("chat-contiguous"), {
      pages: [
        {
          resources: [],
          latestSequence: 1,
          hasMore: true,
          nextBeforeSequence: 10,
        },
        olderPage,
      ],
      pageParams: [undefined, { beforeSequence: 10 }],
    });
    const { result, rerender } = renderHook(
      ({ executionId, active }) =>
        useChatRuntime({
          ...options,
          activeExecutionId: executionId,
          queueActive: active,
        }),
      { wrapper, initialProps: { executionId: "execution-1", active: true } },
    );
    act(() => {
      for (const event of [
        {
          sequence: 2,
          type: "user.message",
          message: { id: "user-1", role: "user", content: "输入", revision: 2 },
        },
        {
          sequence: 3,
          type: "execution.started",
          message: {
            id: "execution-1",
            role: "assistant",
            executionId: "execution-1",
            status: "running",
            revision: 3,
          },
        },
        {
          sequence: 4,
          type: "runtime.event",
          message: {
            id: "execution-1",
            role: "assistant",
            executionId: "execution-1",
            status: "running",
            revision: 4,
            displayParts: [
              { id: "tool-1", type: "tool", toolStatus: "completed" },
            ],
          },
        },
        {
          sequence: 5,
          type: "assistant.message",
          message: {
            id: "assistant-extra",
            role: "assistant",
            content: "过程消息",
            revision: 5,
          },
        },
        {
          sequence: 6,
          type: "execution.completed",
          message: {
            id: "execution-1",
            role: "assistant",
            executionId: "execution-1",
            status: "completed",
            revision: 6,
            displayParts: [
              { id: "tool-1", type: "tool", toolStatus: "completed" },
              { type: "text", text: "结果" },
            ],
          },
        },
      ] satisfies ChatEvent[])
        subscriptionOptions.current?.onEvent(event);
    });
    expect(result.current.isRunning).toBe(false);
    expect(
      queryClient.getQueryData(chatMessagesKey("chat-contiguous")),
    ).toMatchObject({
      pages: [
        {
          latestSequence: 6,
          hasMore: true,
          nextBeforeSequence: 10,
          resources: [
            { id: "user-1", content: "输入" },
            {
              id: "execution-1",
              status: "completed",
              displayParts: [
                { id: "tool-1", toolStatus: "completed" },
                { text: "结果" },
              ],
            },
            { id: "assistant-extra", content: "过程消息" },
          ],
        },
        olderPage,
      ],
      pageParams: [undefined, { beforeSequence: 10 }],
    });
    expect(options.onTerminal).toHaveBeenCalledExactlyOnceWith();
    rerender({ executionId: "execution-2", active: false });
    rerender({ executionId: "execution-2", active: true });
    expect(subscribeChatMock.mock.calls.at(-1)?.[1].after).toBe(6);
  });

  it("transient 的意外 sequence 也不推进持久历史游标", () => {
    vi.useFakeTimers();
    const options = runtimeOptions("chat-transient-cursor");
    const { rerender, unmount } = renderHook(
      ({ active }) => useChatRuntime({ ...options, queueActive: active }),
      { wrapper, initialProps: { active: true } },
    );
    try {
      act(() => {
        subscriptionOptions.current?.onEvent({
          transient: true,
          sequence: 99,
          type: "runtime.event",
          message: {
            id: "execution-1",
            role: "assistant",
            status: "running",
            revision: 99,
          },
        });
        vi.advanceTimersByTime(16);
      });
      rerender({ active: false });
      rerender({ active: true });
      expect(subscribeChatMock.mock.calls.at(-1)?.[1].after).toBe(1);
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("首发 handoff 已有执行身份时终态立即结束，不等待历史清除交接", async () => {
    const options = {
      ...runtimeOptions("chat-handoff-terminal"),
      activeExecutionId: undefined,
    };
    const { result } = renderHook(
      () => {
        const store = useChatQueueStore();
        useLayoutEffect(() => {
          store.setHandoff("chat-handoff-terminal", [
            {
              id: "user-1",
              role: "user",
              executionId: "execution-1",
            },
            {
              id: "execution-1",
              role: "assistant",
              executionId: "execution-1",
              status: "pending",
            },
          ]);
        }, [store]);
        return useChatRuntime(options);
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.isRunning).toBe(true));
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "execution.canceled",
        message: {
          id: "execution-1",
          role: "assistant",
          executionId: "execution-1",
          status: "canceled",
          revision: 2,
        },
      }),
    );
    expect(result.current.isRunning).toBe(false);
  });

  it("重连对账后接纳不连续持久游标的完整终态，丢弃更旧快照", () => {
    const options = runtimeOptions("chat-recover");
    queryClient.setQueryData(chatMessagesKey("chat-recover"), {
      pages: [{ resources: [], latestSequence: 1, hasMore: false }],
      pageParams: [undefined],
    });
    const { result } = renderHook(() => useChatRuntime(options), { wrapper });
    // 共享订阅在权威对账完成后才触发 onReconnect；领域持久游标允许间隔。
    act(() => subscriptionOptions.current?.onReconnect?.());
    expect(options.onTerminal).toHaveBeenLastCalledWith();
    const displayParts = [
      { id: "saved-result", type: "text" as const, text: "已持久保存的结果" },
    ];
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 8,
        type: "execution.failed",
        message: {
          id: "execution-1",
          executionId: "execution-1",
          role: "assistant",
          status: "failed",
          revision: 8,
          displayParts,
        },
      }),
    );
    expect(options.onTerminal).toHaveBeenLastCalledWith();
    expect(
      queryClient.getQueryData(chatMessagesKey("chat-recover")),
    ).toMatchObject({
      pages: [
        {
          latestSequence: 8,
          resources: [
            { id: "execution-1", status: "failed", revision: 8, displayParts },
          ],
        },
      ],
    });
    expect(result.current.messages).toContainEqual(
      expect.objectContaining({
        id: "execution-1",
        status: "failed",
        displayParts,
      }),
    );
    expect(result.current.isRunning).toBe(false);
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 4,
        type: "assistant.message",
        message: {
          id: "execution-1",
          executionId: "execution-1",
          role: "assistant",
          status: "running",
          revision: 4,
          displayParts: [],
        },
      }),
    );
    expect(
      queryClient.getQueryData(chatMessagesKey("chat-recover")),
    ).toMatchObject({
      pages: [
        {
          latestSequence: 8,
          resources: [
            { id: "execution-1", status: "failed", revision: 8, displayParts },
          ],
        },
      ],
    });
  });

  it("恢复快照后已收到的新持久批次不会在onReconnect中被丢弃", () => {
    vi.useFakeTimers();
    const options = runtimeOptions("chat-recovery-batch");
    queryClient.setQueryData(chatMessagesKey("chat-recovery-batch"), {
      pages: [{ resources: [], latestSequence: 1, hasMore: false }],
      pageParams: [undefined],
    });
    const { unmount } = renderHook(() => useChatRuntime(options), { wrapper });
    try {
      act(() => {
        subscriptionOptions.current?.onEvent({
          sequence: 2,
          type: "message.user_created",
          message: {
            id: "user-after-snapshot",
            role: "user",
            content: "恢复读取之后的新输入",
            revision: 2,
          },
        });
        subscriptionOptions.current?.onReconnect?.();
        vi.advanceTimersByTime(16);
      });
      expect(
        queryClient.getQueryData(chatMessagesKey("chat-recovery-batch")),
      ).toMatchObject({
        pages: [
          { latestSequence: 2, resources: [{ id: "user-after-snapshot" }] },
        ],
      });
      expect(projectedMessages.current).toContainEqual(
        expect.objectContaining({
          id: "user-after-snapshot",
          content: [{ type: "text", text: "恢复读取之后的新输入" }],
        }),
      );
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("空闲会话仍消费跨窗口消息，快速执行与终态不依赖详情查询再触发订阅", () => {
    const options = {
      ...runtimeOptions("chat-idle-stream"),
      activeExecutionId: undefined,
    };
    queryClient.setQueryData(chatMessagesKey("chat-idle-stream"), {
      pages: [{ resources: [], latestSequence: 1, hasMore: false }],
      pageParams: [undefined],
    });
    const { result } = renderHook(() => useChatRuntime(options), { wrapper });
    expect(subscribeChatMock).toHaveBeenCalledExactlyOnceWith(
      "chat-idle-stream",
      expect.objectContaining({ after: 1 }),
    );
    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "message.user_created",
        message: {
          id: "external-user",
          role: "user",
          submissionId: "external-input",
          revision: 2,
        },
      });
      subscriptionOptions.current?.onEvent({
        sequence: 3,
        type: "execution.completed",
        message: {
          id: "external-assistant",
          executionId: "external-assistant",
          role: "assistant",
          submissionId: "external-input",
          status: "completed",
          revision: 3,
          displayParts: [{ type: "text", text: "另一个窗口的结果" }],
        },
      });
    });
    expect(result.current.isRunning).toBe(false);
    expect(
      queryClient.getQueryData(chatMessagesKey("chat-idle-stream")),
    ).toMatchObject({
      pages: [
        {
          latestSequence: 3,
          resources: [
            { id: "external-user" },
            { id: "external-assistant", status: "completed" },
          ],
        },
      ],
    });
    expect(subscribeChatMock).toHaveBeenCalledTimes(1);
  });

  it("收到 transient 文本快照后立即更新运行中消息", async () => {
    renderHook(() => useChatRuntime(runtimeOptions("chat-1")), { wrapper });

    act(() => {
      subscriptionOptions.current?.onEvent({
        transient: true,
        type: "runtime.event",
        message: {
          id: "assistant-1",
          role: "assistant",
          executionId: "execution-1",
          status: "running",
          revision: 2,
          displayParts: [{ type: "text", text: "第一段增量" }],
        },
      });
    });

    await waitFor(() =>
      expect(projectedMessages.current).toContainEqual(
        expect.objectContaining({
          id: "assistant-1",
          status: { type: "running" },
          content: [{ type: "text", text: "第一段增量" }],
        }),
      ),
    );
  });

  it("终态事件即使 revision 落后也立即接管流式状态和完整内容", async () => {
    const { result } = renderHook(
      () => useChatRuntime(runtimeOptions("chat-1")),
      { wrapper },
    );

    act(() => {
      subscriptionOptions.current?.onEvent({
        transient: true,
        type: "runtime.event",
        message: {
          id: "assistant-1",
          executionId: "execution-1",
          role: "assistant",
          status: "running",
          revision: 6,
          displayParts: [
            { type: "text", text: "```mermaid\nsequenceDiagram\nA->>B: 请求" },
          ],
        },
      });
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "execution.completed",
        executionStatus: "completed",
        message: {
          id: "assistant-1",
          executionId: "execution-1",
          role: "assistant",
          status: "completed",
          revision: 5,
          displayParts: [
            {
              type: "text",
              text: "```mermaid\nsequenceDiagram\nA->>B: 请求\nB-->>A: 响应\n```",
            },
          ],
        },
      });
    });

    await waitFor(() => expect(result.current.isRunning).toBe(false));
    await waitFor(() =>
      expect(projectedMessages.current).toContainEqual(
        expect.objectContaining({
          id: "assistant-1",
          status: { type: "complete", reason: "stop" },
          content: [
            {
              type: "text",
              text: "```mermaid\nsequenceDiagram\nA->>B: 请求\nB-->>A: 响应\n```",
            },
          ],
        }),
      ),
    );
  });

  it("普通停止不会清空待发送队列", () => {
    renderHook(() => useChatRuntime(runtimeOptions("chat-1")), {
      wrapper,
    });

    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(1);

    act(() => {
      runtimeAdapter.current?.queue?.clear("cancel-run");
    });
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(1);
  });

  it("空闲时由 assistant-ui queue adapter 立即发送", async () => {
    const options = runtimeOptions("chat-1");
    const send = vi.fn().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: {
        id: "execution-1",
        userMessageId: "user-1",
        status: "pending",
      },
    });
    options.activeExecutionId = undefined;
    options.send = send;
    renderHook(() => useChatRuntime(options), { wrapper });

    await act(async () => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
      await Promise.resolve();
    });

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(0);
  });

  it("按 Chat 隔离并保留未发送队列", () => {
    const { rerender } = renderHook(
      ({ queueKey }: { queueKey: string }) =>
        useChatRuntime(runtimeOptions(queueKey)),
      { initialProps: { queueKey: "chat-1" }, wrapper },
    );

    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(1);

    rerender({ queueKey: "chat-2" });
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(0);

    rerender({ queueKey: "chat-1" });
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(1);
  });

  it("队列保留入队时的领域提交上下文，后续改选不会改写原请求", async () => {
    const sent: string[] = [];
    const { rerender } = renderHook(
      ({ reference, running }: { reference: string; running: boolean }) =>
        useChatRuntime({
          ...runtimeOptions("chat-frozen-context"),
          activeExecutionId: running ? "execution-1" : undefined,
          send: async () => {
            sent.push(reference);
            return {
              chat: { id: "chat-frozen-context" },
              execution: { id: "execution-2", status: "running" },
            };
          },
        }),
      { initialProps: { reference: "phase-A", running: true }, wrapper },
    );
    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    rerender({ reference: "phase-B", running: true });
    expect(sent).toEqual([]);
    rerender({ reference: "phase-B", running: false });
    await waitFor(() => expect(sent).toEqual(["phase-A"]));
  });

  it("保留的 Scene 隐藏后暂停出队，当前执行结束不取消运行，返回时只发送一次", async () => {
    const options = runtimeOptions("chat-hidden");
    options.send = vi.fn().mockResolvedValue({
      chat: { id: "chat-hidden" },
      execution: { id: "execution-2", status: "running" },
    });
    const { rerender } = renderHook(
      ({ visible, running }: { visible: boolean; running: boolean }) =>
        useChatRuntime({
          ...options,
          queueActive: visible,
          activeExecutionId: running ? "execution-1" : undefined,
        }),
      { initialProps: { visible: true, running: true }, wrapper },
    );
    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    rerender({ visible: false, running: true });
    expect(options.cancel).not.toHaveBeenCalled();
    rerender({ visible: false, running: false });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(options.send).not.toHaveBeenCalled();
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(1);
    rerender({ visible: true, running: false });
    await waitFor(() => expect(options.send).toHaveBeenCalledOnce());
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(0);
  });

  it("隐藏且空闲时入队也保留消息，返回后才开始执行", async () => {
    const options = runtimeOptions("chat-hidden-idle");
    options.activeExecutionId = undefined;
    options.send = vi.fn().mockResolvedValue({
      chat: { id: "chat-hidden-idle" },
      execution: { id: "execution-2", status: "running" },
    });
    const { rerender } = renderHook(
      ({ visible }: { visible: boolean }) =>
        useChatRuntime({ ...options, queueActive: visible }),
      { initialProps: { visible: false }, wrapper },
    );
    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    expect(options.send).not.toHaveBeenCalled();
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(1);
    rerender({ visible: true });
    await waitFor(() => expect(options.send).toHaveBeenCalledOnce());
  });

  it("切换团队成员后保留原成员队列，回到已结束执行的成员才恢复出队", async () => {
    const send = vi.fn().mockResolvedValue({
      chat: { id: "member-1" },
      execution: { id: "execution-2", status: "running" },
    });
    const { rerender } = renderHook(
      ({ member, running }: { member: string; running: boolean }) =>
        useChatRuntime({
          ...runtimeOptions(member),
          send,
          activeExecutionId: running ? "execution-1" : undefined,
        }),
      { initialProps: { member: "member-1", running: true }, wrapper },
    );
    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    rerender({ member: "member-2", running: false });
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 20));
    });
    expect(send).not.toHaveBeenCalled();
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(0);
    rerender({ member: "member-1", running: false });
    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(send).toHaveBeenCalledWith(
      "排队消息",
      "member-1",
      [],
      expect.objectContaining(runtimeOptions("member-1").selection),
    );
  });

  it("当前执行进入终态后自动发送队首消息", async () => {
    const options = runtimeOptions("chat-1");
    const send = vi.fn().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: {
        id: "execution-2",
        userMessageId: "user-2",
        status: "pending",
      },
    });
    options.send = send;
    const { rerender } = renderHook(
      ({ active }: { active: boolean }) =>
        useChatRuntime({
          ...options,
          activeExecutionId: active ? "execution-1" : undefined,
        }),
      { initialProps: { active: true }, wrapper },
    );

    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    rerender({ active: false });

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith("排队消息", "chat-1", [], {
      runtimeId: "codex",
      model: "gpt-5",
      reasoning: "high",
      permissionLevel: "auto",
    });
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(0);
  });

  it("切回空闲 Chat 后继续发送其队首消息", async () => {
    const options = runtimeOptions("chat-1");
    const send = vi.fn().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: {
        id: "execution-2",
        userMessageId: "user-2",
        status: "pending",
      },
    });
    options.send = send;
    const { rerender } = renderHook(
      ({ queueKey, active }: { queueKey: string; active: boolean }) =>
        useChatRuntime({
          ...options,
          queueKey,
          chatId: queueKey,
          activeExecutionId: active ? "execution-1" : undefined,
        }),
      {
        initialProps: { queueKey: "chat-1", active: true },
        wrapper,
      },
    );

    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    rerender({ queueKey: "chat-2", active: false });
    expect(send).not.toHaveBeenCalled();

    rerender({ queueKey: "chat-1", active: false });

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(0);
  });

  it("POST 返回前切换 Chat 不执行旧页面回调", async () => {
    let resolveSend: ((value: MessageResult) => void) | undefined;
    const send = vi.fn(
      () =>
        new Promise<MessageResult>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const firstStarted = vi.fn();
    const secondStarted = vi.fn();
    const { rerender } = renderHook(
      ({ queueKey }: { queueKey: string }) =>
        useChatRuntime({
          ...runtimeOptions(queueKey),
          activeExecutionId: undefined,
          send,
          onStarted: queueKey === "chat-1" ? firstStarted : secondStarted,
        }),
      {
        initialProps: { queueKey: "chat-1" },
        wrapper,
      },
    );

    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    rerender({ queueKey: "chat-2" });
    await act(async () => {
      resolveSend?.({
        chat: { id: "chat-1" },
        execution: {
          id: "execution-2",
          userMessageId: "user-2",
          status: "pending",
        },
      });
      await Promise.resolve();
    });

    expect(firstStarted).not.toHaveBeenCalled();
    expect(secondStarted).not.toHaveBeenCalled();
  });

  it("相同 Chat ID 切换 workspace scope 后忽略旧订阅的晚到交互事件", async () => {
    const { result, rerender } = renderHook(
      ({ scopeKey }: { scopeKey: string }) =>
        useChatRuntime({
          ...runtimeOptions("shared-chat"),
          conversationKey: conversationKeyOf(scopeKey, "shared-chat"),
        }),
      {
        initialProps: { scopeKey: "team:one:thread:one" },
        wrapper,
      },
    );
    const staleSubscription = subscriptionOptions.current;

    rerender({ scopeKey: "team:two:thread:two" });
    const currentSubscription = subscriptionOptions.current;
    expect(currentSubscription).not.toBe(staleSubscription);

    act(() => {
      currentSubscription?.onEvent({
        sequence: 2,
        type: "approval.requested",
        approvalRequest: {
          executionId: "execution-1",
          approvalId: "approval-current",
          toolCallId: "tool-current",
          title: "当前会话审批",
          options: [],
        },
      });
    });
    await waitFor(() =>
      expect(result.current.pendingApprovals).toHaveLength(1),
    );

    act(() => {
      staleSubscription?.onEvent({
        sequence: 3,
        type: "approval.resolved",
        approvalResolution: {
          approvalId: "approval-current",
          toolCallId: "tool-current",
          result: "selected",
        },
      });
      staleSubscription?.onEvent({
        sequence: 4,
        type: "elicitation.requested",
        elicitationRequest: {
          executionId: "execution-1",
          elicitationId: "elicitation-stale",
          message: "旧会话输入",
          mode: "form",
        },
      });
      staleSubscription?.onUnavailable?.();
    });

    expect(result.current.pendingApprovals).toEqual([
      expect.objectContaining({ approvalId: "approval-current" }),
    ]);
    expect(result.current.pendingElicitations).toEqual([]);
  });

  it("A 到 B 再回到 A 后拒绝第一轮订阅的晚到事件", async () => {
    const { result, rerender } = renderHook(
      ({ scopeKey }: { scopeKey: string }) =>
        useChatRuntime({
          ...runtimeOptions("shared-chat"),
          conversationKey: conversationKeyOf(scopeKey, "shared-chat"),
        }),
      {
        initialProps: { scopeKey: "team:one:thread:one" },
        wrapper,
      },
    );
    const staleSubscription = subscriptionOptions.current;

    rerender({ scopeKey: "team:two:thread:two" });
    rerender({ scopeKey: "team:one:thread:one" });
    const currentSubscription = subscriptionOptions.current;
    expect(currentSubscription).not.toBe(staleSubscription);

    act(() => {
      currentSubscription?.onEvent({
        sequence: 2,
        type: "approval.requested",
        approvalRequest: {
          executionId: "execution-1",
          approvalId: "approval-current",
          toolCallId: "tool-current",
          title: "当前会话审批",
          options: [],
        },
      });
    });
    await waitFor(() =>
      expect(result.current.pendingApprovals).toHaveLength(1),
    );

    act(() => {
      staleSubscription?.onEvent({
        sequence: 3,
        type: "approval.resolved",
        approvalResolution: {
          approvalId: "approval-current",
          toolCallId: "tool-current",
          result: "selected",
        },
      });
      staleSubscription?.onEvent({
        sequence: 4,
        type: "elicitation.requested",
        elicitationRequest: {
          executionId: "execution-1",
          elicitationId: "elicitation-stale",
          message: "旧会话输入",
          mode: "form",
        },
      });
      staleSubscription?.onUnavailable?.();
    });

    expect(result.current.pendingApprovals).toEqual([
      expect.objectContaining({ approvalId: "approval-current" }),
    ]);
    expect(result.current.pendingElicitations).toEqual([]);
  });

  it("草稿首发创建正式 Chat 后重挂载仍保留可见消息", async () => {
    const send = vi.fn().mockResolvedValue({
      chat: { id: "chat-1" },
      execution: {
        id: "execution-1",
        userMessageId: "user-1",
        status: "pending",
      },
    });
    const draftOptions: RuntimeOptions = {
      ...runtimeOptions("draft:waker-1"),
      chatId: undefined,
      activeExecutionId: undefined,
      isHistoryReady: true,
      send,
    };
    const { rerender } = render(
      createElement(RuntimeRemountHarness, {
        hookKey: "draft",
        options: draftOptions,
      }),
    );

    await act(async () => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
      await Promise.resolve();
    });

    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(projectedMessages.current).toContainEqual(
        expect.objectContaining({
          id: "user-1",
          content: [{ type: "text", text: "排队消息" }],
        }),
      ),
    );

    rerender(
      createElement(RuntimeRemountHarness, {
        hookKey: "chat-1",
        options: {
          ...runtimeOptions("chat-1"),
          activeExecutionId: "execution-1",
          isHistoryReady: false,
          messages: [],
        },
      }),
    );

    expect(projectedMessages.current).toContainEqual(
      expect.objectContaining({
        id: "user-1",
        content: [{ type: "text", text: "排队消息" }],
      }),
    );
    expect(projectedMessages.current).toContainEqual(
      expect.objectContaining({
        id: "execution-1",
        status: { type: "running" },
      }),
    );
  });

  it("草稿首发返回执行后在详情刷新前持续保持运行态", async () => {
    const send = vi.fn().mockResolvedValue({
      chat: { id: "chat-created" },
      execution: {
        id: "execution-created",
        userMessageId: "user-created",
        status: "pending",
      },
    });
    const options: RuntimeOptions = {
      ...runtimeOptions("draft:waker-1"),
      chatId: undefined,
      activeExecutionId: undefined,
      send,
    };
    const { result } = renderHook(() => useChatRuntime(options), { wrapper });

    await act(async () => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
      await Promise.resolve();
    });

    await waitFor(() => expect(send).toHaveBeenCalledOnce());
    expect(result.current.isRunning).toBe(true);
  });

  it.each(["主动续发", "队列出队"])(
    "终态先于POST回执时，%s相同正文也取得新输入身份与执行",
    async (mode) => {
      const chatId = `identity-${mode}`;
      const ids: string[] = [];
      const prepared = new Map<
        string,
        { resolve: (value: MessageResult) => void }
      >();
      const options = {
        ...runtimeOptions(chatId),
        activeExecutionId: undefined,
      };
      queryClient.setQueryData(chatMessagesKey(chatId), {
        pages: [{ resources: [], latestSequence: 1, hasMore: false }],
        pageParams: [undefined],
      });
      const { result } = renderHook(
        () =>
          useProductionChatRuntime({
            ...options,
            messageSource: chatMessageSource(queryClient, chatId, {
              messages: [],
              latestSequence: 1,
              ready: true,
            }),
            prepareSubmission: (text) => {
              const request = withStableCreateRequest(`send:${chatId}`, {
                text,
                runtimeId: "codex",
                model: "gpt-5",
                attachments: [],
              });
              const submissionId = request.clientRequestId;
              ids.push(submissionId);
              return {
                submissionId,
                confirmAccepted: () =>
                  clearStableCreateRequest(`send:${chatId}`, submissionId),
                accept: () =>
                  new Promise<MessageResult>((resolve) => {
                    prepared.set(submissionId, { resolve });
                  }),
              };
            },
          }),
        { wrapper },
      );
      act(() => {
        void runtimeAdapter.current?.onNew?.(queuedMessage);
      });
      if (mode === "队列出队")
        act(() =>
          runtimeAdapter.current?.queue?.enqueue(queuedMessage, {
            steer: false,
          }),
        );
      act(() => {
        subscriptionOptions.current?.onEvent({
          sequence: 2,
          type: "message.user_created",
          message: {
            id: "user-1",
            role: "user",
            submissionId: ids[0],
            content: "排队消息",
            revision: 2,
          },
        });
        subscriptionOptions.current?.onEvent({
          sequence: 3,
          type: "execution.created",
          message: {
            id: "exec-1",
            executionId: "exec-1",
            role: "assistant",
            submissionId: ids[0],
            status: "pending",
            revision: 3,
          },
        });
        subscriptionOptions.current?.onEvent({
          sequence: 4,
          type: "execution.completed",
          message: {
            id: "exec-1",
            executionId: "exec-1",
            role: "assistant",
            submissionId: ids[0],
            status: "completed",
            revision: 4,
          },
        });
      });
      expect(result.current.isRunning).toBe(false);
      if (mode === "主动续发")
        act(() => {
          void runtimeAdapter.current?.onNew?.(queuedMessage);
        });
      await waitFor(() => expect(ids).toHaveLength(2));
      expect(ids[1]).not.toBe(ids[0]);
      act(() => {
        subscriptionOptions.current?.onEvent({
          sequence: 5,
          type: "message.user_created",
          message: {
            id: "user-2",
            role: "user",
            submissionId: ids[1],
            content: "排队消息",
            revision: 5,
          },
        });
        subscriptionOptions.current?.onEvent({
          sequence: 6,
          type: "execution.created",
          message: {
            id: "exec-2",
            executionId: "exec-2",
            role: "assistant",
            submissionId: ids[1],
            status: "pending",
            revision: 6,
          },
        });
      });
      await waitFor(() =>
        expect(projectedMessages.current).toContainEqual(
          expect.objectContaining({
            id: "exec-2",
            status: { type: "running" },
          }),
        ),
      );
      expect(result.current.isRunning).toBe(true);
    },
  );

  it("早到持久user已证明接纳即可退役请求，旧HTTP成功不清后来准备记录", async () => {
    const chatId = "identity-user-first";
    const scope = `send:${chatId}`;
    const body = { text: "排队消息", runtimeId: "codex" };
    let accept!: (value: MessageResult) => void;
    let firstId = "";
    const options = { ...runtimeOptions(chatId), activeExecutionId: undefined };
    queryClient.setQueryData(chatMessagesKey(chatId), {
      pages: [{ resources: [], latestSequence: 1, hasMore: false }],
      pageParams: [undefined],
    });
    renderHook(
      () =>
        useProductionChatRuntime({
          ...options,
          messageSource: chatMessageSource(queryClient, chatId, {
            messages: [],
            latestSequence: 1,
            ready: true,
          }),
          prepareSubmission: () => {
            firstId = withStableCreateRequest(scope, body).clientRequestId;
            return {
              submissionId: firstId,
              confirmAccepted: () => clearStableCreateRequest(scope, firstId),
              accept: () =>
                new Promise<MessageResult>((resolve) => {
                  accept = resolve;
                }),
            };
          },
        }),
      { wrapper },
    );
    let pending: Promise<void> | void;
    act(() => {
      pending = runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "message.user_created",
        message: {
          id: "user-1",
          role: "user",
          submissionId: firstId,
          revision: 2,
        },
      }),
    );
    const next = withStableCreateRequest(scope, body);
    expect(next.clientRequestId).not.toBe(firstId);
    await act(async () => {
      accept({
        chat: { id: chatId },
        execution: { id: "exec-1", userMessageId: "user-1", status: "pending" },
      });
      await pending;
    });
    expect(withStableCreateRequest(scope, body).clientRequestId).toBe(
      next.clientRequestId,
    );
  });

  it("没有权威接纳事实的未知响应重试保留原输入身份", async () => {
    const chatId = "identity-unknown";
    const scope = `send:${chatId}`;
    const ids: string[] = [];
    const options = { ...runtimeOptions(chatId), activeExecutionId: undefined };
    renderHook(
      () =>
        useProductionChatRuntime({
          ...options,
          messageSource: chatMessageSource(queryClient, chatId, {
            messages: [],
            latestSequence: 1,
            ready: true,
          }),
          prepareSubmission: (text) => {
            const submissionId = withStableCreateRequest(scope, {
              text,
              runtimeId: "codex",
            }).clientRequestId;
            ids.push(submissionId);
            return {
              submissionId,
              confirmAccepted: () =>
                clearStableCreateRequest(scope, submissionId),
              accept: () =>
                Promise.reject(new ApiError("Failed to fetch", "NETWORK")),
            };
          },
        }),
      { wrapper },
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  });

  it.each(["成功", "失败"])(
    "A已由终态接纳后HTTP晚到%s不清除B输入状态或幂等身份",
    async (outcome) => {
      const chatId = `identity-late-${outcome}`;
      const scope = `send:${chatId}`;
      const body = (text: string) => ({ text, runtimeId: "codex" });
      const ids: string[] = [];
      let resolveA!: (value: MessageResult) => void;
      let rejectA!: (error: Error) => void;
      const options = {
        ...runtimeOptions(chatId),
        activeExecutionId: undefined,
      };
      queryClient.setQueryData(chatMessagesKey(chatId), {
        pages: [{ resources: [], latestSequence: 1, hasMore: false }],
        pageParams: [undefined],
      });
      const { result } = renderHook(
        () =>
          useProductionChatRuntime({
            ...options,
            messageSource: chatMessageSource(queryClient, chatId, {
              messages: [],
              latestSequence: 1,
              ready: true,
            }),
            prepareSubmission: (text) => {
              const submissionId = withStableCreateRequest(
                scope,
                body(text),
              ).clientRequestId;
              ids.push(submissionId);
              return {
                submissionId,
                confirmAccepted: () =>
                  clearStableCreateRequest(scope, submissionId),
                accept: () =>
                  ids.length === 1
                    ? new Promise<MessageResult>((resolve, reject) => {
                        resolveA = resolve;
                        rejectA = reject;
                      })
                    : new Promise<MessageResult>(() => {}),
              };
            },
          }),
        { wrapper },
      );
      let pendingA: Promise<void> | void;
      act(() => {
        pendingA = runtimeAdapter.current?.onNew?.(queuedMessage);
      });
      act(() =>
        subscriptionOptions.current?.onEvent({
          sequence: 2,
          type: "execution.completed",
          message: {
            id: "exec-1",
            executionId: "exec-1",
            role: "assistant",
            submissionId: ids[0],
            status: "completed",
            revision: 2,
          },
        }),
      );
      const second = {
        ...queuedMessage,
        content: [{ type: "text" as const, text: "第二轮仍未接纳" }],
      };
      act(() => {
        void runtimeAdapter.current?.onNew?.(second);
      });
      const secondMessages = projectedMessages.current.filter((item) =>
        (item as { content?: { text?: string }[] }).content?.some(
          (part) => part.text === "第二轮仍未接纳",
        ),
      );
      expect(secondMessages).toHaveLength(1);
      await act(async () => {
        if (outcome === "成功")
          resolveA({
            chat: { id: chatId },
            execution: {
              id: "exec-1",
              userMessageId: "user-1",
              status: "pending",
            },
          });
        else rejectA(new ApiError("Failed to fetch", "NETWORK"));
        await pendingA;
      });
      expect(result.current.isRunning).toBe(true);
      expect(result.current.sendFailure).toEqual({ kind: "none" });
      expect(projectedMessages.current).toEqual(
        expect.arrayContaining(secondMessages),
      );
      expect(
        withStableCreateRequest(scope, body("第二轮仍未接纳")).clientRequestId,
      ).toBe(ids[1]);
      act(() =>
        runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false }),
      );
      expect(ids).toHaveLength(2);
      expect(runtimeAdapter.current?.queue?.items).toHaveLength(1);
      await act(async () => {
        await runtimeAdapter.current?.onCancel?.();
      });
      expect(options.cancel).toHaveBeenCalledTimes(1);
      expect(options.cancel).toHaveBeenCalledWith({ submissionId: ids[1] });
    },
  );

  it("A错误安排的延后输入恢复不能在B开始后重放旧选择", async () => {
    vi.useFakeTimers();
    const chatId = "identity-delayed-restore";
    const onMessageRejected = vi.fn();
    let calls = 0;
    const options = {
      ...runtimeOptions(chatId),
      activeExecutionId: undefined,
      onMessageRejected,
    };
    const { result, unmount } = renderHook(
      () =>
        useProductionChatRuntime({
          ...options,
          messageSource: chatMessageSource(queryClient, chatId, {
            messages: [],
            latestSequence: 1,
            ready: true,
          }),
          prepareSubmission: (text) => {
            const submissionId = withStableCreateRequest(`send:${chatId}`, {
              text,
            }).clientRequestId;
            calls++;
            return {
              submissionId,
              confirmAccepted: () =>
                clearStableCreateRequest(`send:${chatId}`, submissionId),
              accept: () =>
                calls === 1
                  ? Promise.reject(new ApiError("Failed to fetch", "NETWORK"))
                  : new Promise<MessageResult>(() => {}),
            };
          },
        }),
      { wrapper },
    );
    try {
      await act(async () => {
        await runtimeAdapter.current?.onNew?.(queuedMessage);
      });
      act(() => {
        void runtimeAdapter.current?.onNew?.({
          ...queuedMessage,
          content: [{ type: "text", text: "B的新输入" }],
        });
      });
      act(() => vi.advanceTimersByTime(0));
      expect(result.current.isRunning).toBe(true);
      expect(result.current.sendFailure).toEqual({ kind: "none" });
      expect(onMessageRejected).not.toHaveBeenCalled();
    } finally {
      unmount();
      vi.useRealTimers();
    }
  });

  it("持久用户与助手先于接纳回执时按submissionId接管乐观行，终态无需等待POST", async () => {
    let accept!: (result: MessageResult) => void;
    const options = {
      ...runtimeOptions("chat-pre-receipt"),
      activeExecutionId: undefined,
      send: vi.fn(
        () =>
          new Promise<MessageResult>((resolve) => {
            accept = resolve;
          }),
      ),
    };
    queryClient.setQueryData(chatMessagesKey("chat-pre-receipt"), {
      pages: [{ resources: [], latestSequence: 1, hasMore: false }],
      pageParams: [undefined],
    });
    const { result } = renderHook(() => useChatRuntime(options), { wrapper });
    let pending: Promise<void> | void;
    act(() => {
      pending = runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "message.user_created",
        message: {
          id: "real-user",
          role: "user",
          submissionId: "input:chat-pre-receipt",
          content: "排队消息",
          revision: 2,
        },
      });
      subscriptionOptions.current?.onEvent({
        sequence: 3,
        type: "execution.created",
        message: {
          id: "real-assistant",
          executionId: "real-assistant",
          role: "assistant",
          submissionId: "input:chat-pre-receipt",
          status: "pending",
          revision: 3,
        },
      });
    });
    await waitFor(() =>
      expect(
        projectedMessages.current.map((item) => (item as { id: string }).id),
      ).toEqual(["real-user", "real-assistant"]),
    );
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 4,
        type: "execution.completed",
        message: {
          id: "real-assistant",
          executionId: "real-assistant",
          role: "assistant",
          submissionId: "input:chat-pre-receipt",
          status: "completed",
          revision: 4,
          displayParts: [{ type: "text", text: "已完成" }],
        },
      }),
    );
    expect(result.current.isRunning).toBe(false);
    await act(async () => {
      accept({
        chat: { id: "chat-pre-receipt" },
        execution: {
          id: "real-assistant",
          userMessageId: "real-user",
          status: "pending",
          submissionId: "input:chat-pre-receipt",
        },
      });
      await pending;
    });
    expect(result.current.isRunning).toBe(false);
    expect(
      projectedMessages.current.map((item) => (item as { id: string }).id),
    ).toEqual(["real-user", "real-assistant"]);
  });

  it("旧接纳回执晚于终态到达时保留完整结果和终态", async () => {
    let accept!: (result: MessageResult) => void;
    const options = {
      ...runtimeOptions("chat-late-receipt"),
      activeExecutionId: undefined,
      send: vi.fn(
        () =>
          new Promise<MessageResult>((resolve) => {
            accept = resolve;
          }),
      ),
    };
    const { result } = renderHook(() => useChatRuntime(options), { wrapper });
    let pending: Promise<void> | void;
    act(() => {
      pending = runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "execution.completed",
        message: {
          id: "execution-1",
          executionId: "execution-1",
          role: "assistant",
          status: "completed",
          revision: 6,
          displayParts: [{ type: "text", text: "先到达的完整结果" }],
        },
      }),
    );
    await act(async () => {
      accept({
        chat: { id: "chat-late-receipt" },
        execution: {
          id: "execution-1",
          userMessageId: "user-1",
          status: "pending",
        },
      });
      await pending;
    });
    expect(result.current.isRunning).toBe(false);
    expect(
      projectedMessages.current.filter(
        (item) => (item as { id: string }).id === "execution-1",
      ),
    ).toEqual([
      expect.objectContaining({
        id: "execution-1",
        status: { type: "complete", reason: "stop" },
        content: [{ type: "text", text: "先到达的完整结果" }],
      }),
    ]);
  });

  it("首发首次历史已包含终态且没有后续推送时也结束运行", async () => {
    const options: RuntimeOptions = {
      ...runtimeOptions("draft:already-finished"),
      chatId: undefined,
      activeExecutionId: undefined,
      send: vi.fn().mockResolvedValue({
        chat: { id: "chat-already-finished" },
        execution: {
          id: "execution-1",
          userMessageId: "user-1",
          status: "pending",
        },
      }),
    };
    const { result, rerender } = renderHook(
      ({ current }) => useChatRuntime(current),
      { wrapper, initialProps: { current: options } },
    );
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    expect(result.current.isRunning).toBe(true);
    rerender({
      current: {
        ...options,
        conversationKey: conversationKeyOf(
          "scope:finished",
          "chat-already-finished",
        ),
        queueKey: "chat-already-finished",
        chatId: "chat-already-finished",
        messages: [
          { id: "user-1", role: "user", content: "排队消息", revision: 2 },
          {
            id: "execution-1",
            role: "assistant",
            executionId: "execution-1",
            status: "completed",
            revision: 6,
          },
        ],
        latestSequence: 6,
      },
    });
    expect(result.current.isRunning).toBe(false);
  });

  it("等待审批时展示到达顺序并拒绝新增排队消息", async () => {
    const options = runtimeOptions("chat-1");
    const onApprovalRequested = vi.fn();
    options.onApprovalRequested = onApprovalRequested;
    const { result } = renderHook(() => useChatRuntime(options), {
      wrapper,
    });

    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        recordedAt: 200,
        type: "approval.requested",
        approvalRequest: {
          executionId: "execution-1",
          approvalId: "approval-1",
          toolCallId: "tool-1",
          command: "pnpm test",
          title: "执行命令",
          options: [
            { id: "allow-once", name: "Allow once", kind: "allow_once" },
            { id: "reject-once", name: "Reject", kind: "reject_once" },
          ],
        },
      });
    });

    expect(result.current.pendingApprovals).toEqual([
      expect.objectContaining({
        approvalId: "approval-1",
        toolCallId: "tool-1",
        command: "pnpm test",
        requestedAt: 200,
      }),
    ]);
    expect(onApprovalRequested).toHaveBeenCalledTimes(1);
    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    expect(options.send).not.toHaveBeenCalled();
    expect(runtimeAdapter.current?.queue?.items).toHaveLength(0);

    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 3,
        type: "approval.resolved",
        approvalResolution: {
          approvalId: "approval-1",
          toolCallId: "tool-1",
          result: "selected",
          optionId: "allow-once",
        },
      });
    });
    expect(result.current.pendingApprovals).toEqual([]);
  });

  it("执行进行中时等待历史就绪后再订阅 SSE", async () => {
    const options = runtimeOptions("chat-1");
    options.isHistoryReady = false;
    options.activeExecutionId = "execution-1";
    const { rerender } = renderHook(() => useChatRuntime(options), { wrapper });

    expect(subscribeChatMock).not.toHaveBeenCalled();

    options.isHistoryReady = true;
    rerender();

    await waitFor(() =>
      expect(subscribeChatMock).toHaveBeenCalledWith(
        "chat-1",
        expect.objectContaining({ after: 1 }),
      ),
    );
  });

  it("历史首屏读取失败时依靠摘要恢复交互与执行，历史修复后从原游标接续", async () => {
    const options = runtimeOptions("chat-history-unavailable");
    const reconcile = vi
      .fn<() => Promise<number | undefined>>()
      .mockRejectedValue(new ApiError("历史读取失败", "ChatLogCorrupted", 500));
    const reconcileLifecycle = vi.fn().mockResolvedValue(6);
    const commit = vi.fn();
    const { result, rerender } = renderHook(
      ({ ready }) =>
        useProductionChatRuntime({
          ...options,
          initialInteractionSequence: 3,
          messageSource: {
            snapshot: {
              messages: [],
              latestSequence: ready ? 4 : 0,
              ready,
              lifecycleSequence: ready ? undefined : 3,
            },
            commit,
            reconcile,
            reconcileLifecycle,
          },
          prepareSubmission: vi.fn(),
        }),
      { initialProps: { ready: false }, wrapper },
    );
    expect(subscribeChatMock).toHaveBeenLastCalledWith(
      options.chatId,
      expect.objectContaining({ after: 3 }),
    );
    const signal = new AbortController().signal;
    await expect(
      subscriptionOptions.current?.reconcileCursor?.(signal),
    ).resolves.toBe(6);
    expect(reconcileLifecycle).toHaveBeenCalledWith(signal);
    expect(reconcile).not.toHaveBeenCalled();

    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 7,
        type: "approval.requested",
        approvalRequest: {
          approvalId: "approval-1",
          executionId: "execution-1",
        },
      }),
    );
    expect(result.current.pendingApprovals).toHaveLength(1);
    act(() =>
      subscriptionOptions.current?.onEvent({
        sequence: 8,
        type: "execution.completed",
        message: {
          id: "assistant-1",
          role: "assistant",
          executionId: "execution-1",
          status: "completed",
          revision: 8,
        },
      }),
    );
    expect(result.current.isRunning).toBe(false);
    expect(result.current.pendingApprovals).toEqual([]);
    expect(commit).not.toHaveBeenCalled();

    rerender({ ready: true });
    expect(subscribeChatMock).toHaveBeenLastCalledWith(
      options.chatId,
      expect.objectContaining({ after: 4 }),
    );
  });

  it("SSE 重连或降级时清除仅由旧连接投影的结构化输入", async () => {
    const { result } = renderHook(
      () => useChatRuntime(runtimeOptions("chat-1")),
      { wrapper },
    );
    const request = () =>
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "elicitation.requested",
        elicitationRequest: {
          executionId: "execution-1",
          elicitationId: "elicitation-1",
          message: "请选择",
          mode: "form",
        },
      });

    act(request);
    await waitFor(() =>
      expect(result.current.pendingElicitations).toHaveLength(1),
    );
    act(() => {
      subscriptionOptions.current?.onState?.("reconnecting");
      subscriptionOptions.current?.onReconnect?.();
    });
    await waitFor(() => expect(result.current.pendingElicitations).toEqual([]));

    act(request);
    await waitFor(() =>
      expect(result.current.pendingElicitations).toHaveLength(1),
    );
    act(() => subscriptionOptions.current?.onUnavailable?.());
    await waitFor(() => expect(result.current.pendingElicitations).toEqual([]));
  });

  it("已提交的回答在重连时压过较旧详情中的待答状态", () => {
    const request = {
      elicitationId: "question-one",
      mode: "form" as const,
      message: "选择交付方式",
    };
    const options = runtimeOptions("chat-1");
    options.initialPendingElicitations = [request];
    const { result } = renderHook(() => useChatRuntime(options), { wrapper });
    expect(result.current.pendingElicitations).toHaveLength(1);

    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 3,
        type: "elicitation.resolved",
        elicitationResolution: {
          elicitationId: request.elicitationId,
          result: "accepted",
        },
        message: {
          id: request.elicitationId,
          role: "assistant",
          revision: 3,
          question: {
            ...request,
            result: "accepted",
            answers: { delivery: "file" },
          },
        },
      });
    });
    expect(result.current.pendingElicitations).toEqual([]);
    act(() => subscriptionOptions.current?.onState?.("reconnecting"));
    expect(result.current.pendingElicitations).toEqual([]);
    expect(result.current.messages[0]?.question?.answers).toEqual({
      delivery: "file",
    });
  });

  it("历史读取覆盖新提问事件时，旧详情仍能恢复待答卡", () => {
    const options = runtimeOptions("chat-1");
    options.initialInteractionSequence = 4;
    options.initialPendingElicitations = [];
    options.latestSequence = 5;
    options.messages = [
      {
        id: "question-new",
        role: "assistant",
        executionId: "execution-1",
        createdSequence: 5,
        revision: 5,
        question: {
          elicitationId: "question-new",
          mode: "form",
          message: "选择交付方式",
        },
      },
    ];
    const { result, rerender } = renderHook(() => useChatRuntime(options), {
      wrapper,
    });
    expect(subscribeChatMock).toHaveBeenCalledWith(
      "chat-1",
      expect.objectContaining({ after: 5 }),
    );
    expect(result.current.pendingElicitations).toEqual([
      expect.objectContaining({
        elicitationId: "question-new",
        requestedSequence: 5,
      }),
    ]);

    options.initialInteractionSequence = 6;
    rerender();
    expect(result.current.pendingElicitations).toEqual([]);
  });

  it("已有可见消息时报告 hasVisibleMessages", () => {
    const options = runtimeOptions("chat-1");
    options.isHistoryReady = false;
    options.messages = [
      {
        id: "message-1",
        role: "user",
        content: "历史消息",
        status: "completed",
      },
    ];
    const { result } = renderHook(() => useChatRuntime(options), { wrapper });

    expect(result.current.hasVisibleMessages).toBe(true);
  });

  it("权威历史首帧就绪后清除无稳定 ID 的 handoff", async () => {
    const handoffMessages = [
      {
        id: "optimistic:user",
        role: "user" as const,
        content: "首条消息",
        submissionId: "first-input",
        optimistic: true,
      },
      {
        id: "optimistic:assistant",
        role: "assistant" as const,
        submissionId: "first-input",
        optimistic: true,
        content: "",
        status: "pending" as const,
      },
    ];
    const options = runtimeOptions("chat-1");
    options.isHistoryReady = false;
    options.activeExecutionId = undefined;
    options.messages = [];

    const { rerender } = renderHook(
      ({
        runtimeOptions: currentOptions,
      }: {
        runtimeOptions: RuntimeOptions;
      }) => {
        const store = useChatQueueStore();
        useLayoutEffect(() => {
          store.setHandoff("chat-1", handoffMessages);
        }, [store]);
        return useChatRuntime(currentOptions);
      },
      {
        wrapper: TestProviders,
        initialProps: { runtimeOptions: options },
      },
    );

    rerender({
      runtimeOptions: {
        ...options,
        isHistoryReady: true,
        messages: [
          {
            id: "user-1",
            role: "user",
            content: "首条消息",
            submissionId: "first-input",
            status: "completed",
          },
          {
            id: "execution-1",
            role: "assistant",
            submissionId: "first-input",
            status: "completed",
          },
        ],
      },
    });

    await waitFor(() => expect(runtimeAdapter.current?.isRunning).toBe(false));
  });

  it("按下一帧提交增量，持久覆盖与断流恢复不重复正文，取消释放发布窗口", async () => {
    vi.useFakeTimers();
    const tool = {
      id: "tool",
      type: "tool" as const,
      toolStatus: "completed" as const,
    };
    const initial = {
      id: "live",
      executionId: "live",
      role: "assistant" as const,
      status: "running" as const,
      revision: 1,
      liveRevision: 1,
      content: "",
      displayParts: [tool],
    };
    const source = {
      snapshot: { messages: [initial], latestSequence: 1, ready: true },
      commit: vi.fn(() => 2),
      reconcile: vi.fn(async () => 8),
    };
    const { result, unmount } = renderHook(
      () =>
        useProductionChatRuntime({
          ...runtimeOptions("live-chat"),
          messageSource: source,
          prepareSubmission: () => ({ accept: async () => ({}) }),
        }),
      { wrapper },
    );
    const live = (
      sequence: number,
      base: number,
      text: string,
      generation = "one",
    ): ChatEvent => ({
      transient: true,
      type: "runtime.event",
      live: {
        generation,
        sequence,
        messageId: "live",
        executionId: "live",
        baseRevision: base,
        revision: base + 1,
        updates: [
          {
            baseRevision: base,
            revision: base + 1,
            updatedAt: sequence,
            parts: [
              { kind: "text_append", partId: "reply", partType: "text", text },
            ],
          },
        ],
      },
    });
    act(() => {
      subscriptionOptions.current?.onEvent(live(1, 1, "甲"));
      subscriptionOptions.current?.onEvent(live(2, 2, "乙"));
      vi.advanceTimersByTime(1);
    });
    expect(result.current.messages[0]?.content).toBe("");
    act(() => vi.advanceTimersToNextFrame());
    expect(result.current.messages[0]?.content).toBe("甲乙");
    expect(result.current.messages[0]?.displayParts?.[0]).toBe(tool);
    act(() => {
      subscriptionOptions.current?.onEvent(live(2, 2, "乙"));
      vi.advanceTimersByTime(48);
    });
    expect(result.current.messages[0]?.content).toBe("甲乙");
    // 恢复获得更完整正文；旧overlay不得成为新的流基线。
    source.snapshot.messages = [
      { ...initial, content: "甲乙丙", revision: 8, liveRevision: 8 },
    ];
    await act(async () => {
      subscriptionOptions.current?.onEvent(live(4, 3, "丢帧"));
      await Promise.resolve();
    });
    expect(source.reconcile).toHaveBeenCalledTimes(1);
    expect(subscribeChatMock).toHaveBeenCalledTimes(2);
    act(() => {
      subscriptionOptions.current?.onEvent(live(10, 8, "丁", "recovered"));
      vi.advanceTimersByTime(48);
    });
    expect(result.current.messages[0]?.content).toBe("甲乙丙丁");
    act(() => {
      subscriptionOptions.current?.onEvent(
        live(11, 9, "取消窗口", "recovered"),
      );
    });
    unmount();
    act(() => vi.advanceTimersByTime(64));
    vi.useRealTimers();
  });

  it.each(["下一帧", "重连"] as const)(
    "缺帧对账失败后允许%s恢复实时消费",
    async (recovery) => {
      vi.useFakeTimers();
      const initial = {
        id: "live",
        executionId: "live",
        role: "assistant" as const,
        status: "running" as const,
        revision: 1,
        liveRevision: 1,
        content: "",
        displayParts: [],
      };
      const source = {
        snapshot: { messages: [initial], latestSequence: 1, ready: true },
        commit: vi.fn(() => 1),
        reconcile: vi
          .fn(async () => 1)
          .mockRejectedValueOnce(new Error("temporary HTTP failure")),
      };
      const { result, unmount } = renderHook(
        () =>
          useProductionChatRuntime({
            ...runtimeOptions("live-chat"),
            messageSource: source,
            prepareSubmission: () => ({ accept: async () => ({}) }),
          }),
        { wrapper },
      );
      const live = (
        sequence: number,
        base: number,
        text: string,
        generation = "one",
      ): ChatEvent => ({
        transient: true,
        type: "runtime.event",
        live: {
          generation,
          sequence,
          messageId: "live",
          executionId: "live",
          baseRevision: base,
          revision: base + 1,
          updates: [
            {
              baseRevision: base,
              revision: base + 1,
              updatedAt: sequence,
              parts: [
                {
                  kind: "text_append",
                  partId: "reply",
                  partType: "text",
                  text,
                },
              ],
            },
          ],
        },
      });
      try {
        act(() => {
          subscriptionOptions.current?.onEvent(live(1, 1, "甲"));
          vi.advanceTimersToNextFrame();
        });
        expect(result.current.messages[0]?.content).toBe("甲");
        await act(async () => {
          subscriptionOptions.current?.onEvent(live(3, 3, "缺帧"));
          await Promise.resolve();
        });
        expect(result.current.streamState).toBe("unavailable");

        if (recovery === "下一帧") {
          source.snapshot.messages = [
            { ...initial, content: "甲乙丙丁", revision: 8, liveRevision: 8 },
          ];
          await act(async () => {
            subscriptionOptions.current?.onEvent(live(4, 4, "仍有缺口"));
            await Promise.resolve();
          });
          expect(subscribeChatMock).toHaveBeenCalledTimes(2);
          act(() => {
            subscriptionOptions.current?.onEvent(live(10, 8, "戊", "new"));
            vi.advanceTimersToNextFrame();
          });
          expect(result.current.messages[0]?.content).toBe("甲乙丙丁戊");
        } else {
          await act(async () => {
            await subscriptionOptions.current?.reconcileCursor?.(
              new AbortController().signal,
            );
            // 共享恢复先交付缓冲帧，再通知 onReconnect；新代次也必须能接续。
            subscriptionOptions.current?.onEvent(live(10, 2, "乙", "new"));
            subscriptionOptions.current?.onReconnect?.();
            subscriptionOptions.current?.onState?.("open");
          });
          act(() => vi.advanceTimersToNextFrame());
          expect(subscribeChatMock).toHaveBeenCalledTimes(1);
          expect(result.current.messages[0]?.content).toBe("甲乙");
        }
        expect(source.reconcile).toHaveBeenCalledTimes(2);
      } finally {
        unmount();
        vi.useRealTimers();
      }
    },
  );

  it("直接返回稳定领域消息，composer不复制消息正文", () => {
    const options = runtimeOptions("chat-1");
    const historicalMessage = {
      id: "message-stable",
      role: "user",
      content: "不会随流式回复变化的历史消息",
    } as const;
    options.messages = [historicalMessage];

    const { result } = renderHook(() => useChatRuntime(options), { wrapper });

    expect(result.current.messages[0]).toBe(historicalMessage);
    expect(runtimeAdapter.current?.messages).toEqual([]);
    expect(runtimeAdapter.current?.convertMessage).toBeTypeOf("function");
  });
  it("Scene恢复以新摘要移除已在别处处理的待办，保留摘要之后的新请求", async () => {
    const { result, rerender } = renderHook(
      ({
        active,
        snapshotSequence,
      }: {
        active: boolean;
        snapshotSequence: number;
      }) =>
        useChatRuntime({
          ...runtimeOptions("chat-1"),
          queueActive: active,
          initialInteractionSequence: snapshotSequence,
          initialPendingApprovals: [],
          initialPendingElicitations: [],
        }),
      { initialProps: { active: true, snapshotSequence: 1 }, wrapper },
    );
    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 2,
        type: "approval.requested",
        approvalRequest: {
          executionId: "execution-1",
          approvalId: "approval-old",
          title: "批准读取",
          options: [],
        },
      });
      subscriptionOptions.current?.onEvent({
        sequence: 3,
        type: "elicitation.requested",
        elicitationRequest: {
          executionId: "execution-1",
          elicitationId: "question-old",
          mode: "form",
          message: "选择来源",
        },
      });
    });
    expect(result.current.pendingApprovals).toHaveLength(1);
    expect(result.current.pendingElicitations).toHaveLength(1);
    rerender({ active: false, snapshotSequence: 1 });
    // 隐藏期间另一个窗口处理两项请求，恢复摘要已经包含其处理事实。
    rerender({ active: true, snapshotSequence: 5 });
    expect(result.current.pendingApprovals).toEqual([]);
    expect(result.current.pendingElicitations).toEqual([]);
    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 6,
        type: "elicitation.requested",
        elicitationRequest: {
          executionId: "execution-1",
          elicitationId: "question-new",
          mode: "form",
          message: "选择交付方式",
        },
      });
    });
    // 旧摘要不能吞掉其游标之后到达的问题。
    rerender({ active: true, snapshotSequence: 5 });
    expect(result.current.pendingElicitations).toEqual([
      expect.objectContaining({ elicitationId: "question-new" }),
    ]);
  });
});

describe("chat send failure", () => {
  it("发送失败后切换到新草稿不会泄漏旧对话 overlay", async () => {
    const send = vi
      .fn()
      .mockRejectedValue(
        new ApiError(
          "原生 Runtime 会话已失效，请新建会话后继续",
          "RuntimeSessionNotFound",
          500,
        ),
      );
    const authoritativeMessages = [
      {
        id: "message-history",
        role: "user" as const,
        content: "旧对话历史",
      },
    ];
    const { rerender } = render(
      createElement(RuntimeRemountHarness, {
        hookKey: "chat-1",
        options: {
          ...runtimeOptions("chat-1"),
          messages: authoritativeMessages,
          send,
        },
      }),
    );

    await act(async () => {
      await runtimeAdapter.current?.onNew?.({
        ...queuedMessage,
        content: [{ type: "text", text: "继续发送" }],
      });
    });
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(projectedMessages.current.length).toBeGreaterThan(0);

    rerender(
      createElement(RuntimeRemountHarness, {
        hookKey: "draft-1",
        options: {
          ...runtimeOptions("draft-1"),
          conversationKey: conversationKeyOf("scope:draft-1", undefined),
          chatId: undefined,
          messages: [],
          activeExecutionId: undefined,
          send,
        },
      }),
    );

    expect(projectedMessages.current).toEqual([]);
  });

  it("区分明确业务拒绝和无法判断是否已提交", () => {
    expect(
      classifyChatSendFailure(
        new ApiError("当前对话已有运行中的执行", "ChatHasActiveExecution", 409),
      ),
    ).toEqual({
      kind: "active-execution",
      message: "当前对话已有运行中的执行",
      errorCode: "ChatHasActiveExecution",
      errorParams: undefined,
      messageSource: undefined,
    });
    expect(
      classifyChatSendFailure(new ApiError("Failed to fetch", "NETWORK")),
    ).toEqual({ kind: "unknown" });
    expect(
      classifyChatSendFailure(new ApiError("响应解析失败", "UNKNOWN", 500)),
    ).toEqual({
      kind: "unknown",
      message: "响应解析失败",
      errorCode: "UNKNOWN",
      errorParams: undefined,
      messageSource: undefined,
    });
    expect(
      classifyChatSendFailure(
        new ApiError("对话仍在创建", "CreateRequestInProgress", 409),
      ),
    ).toEqual({
      kind: "create-request-in-progress",
      message: "对话仍在创建",
      errorCode: "CreateRequestInProgress",
      errorParams: undefined,
      messageSource: undefined,
    });
    expect(
      classifyChatSendFailure(
        new ApiError("发送标识已用于其他内容", "CreateRequestConflict", 409),
      ),
    ).toEqual({
      kind: "create-request-conflict",
      message: "发送标识已用于其他内容",
      errorCode: "CreateRequestConflict",
      errorParams: undefined,
      messageSource: undefined,
    });
  });

  it.each(["RuntimeUnavailable", "SkillUnavailable"])(
    "把 Prepare 前置失败 %s 识别为明确拒绝",
    (code) => {
      expect(
        classifyChatSendFailure(new ApiError("消息尚未提交", code, 500)),
      ).toEqual({
        kind: "rejected",
        message: "消息尚未提交",
        errorCode: code,
        errorParams: undefined,
        messageSource: undefined,
      });
    },
  );
});

it("停止原提交即释放下一条排队输入，迟到失败不会接管新提交", async () => {
  const options = {
    ...runtimeOptions("stop-before-receipt"),
    activeExecutionId: undefined,
    cancel: vi.fn(async () => {}),
  };
  let rejectFirst!: (error: unknown) => void;
  let settleSecond!: (result: MessageResult) => void;
  const first = new Promise<MessageResult>((_resolve, reject) => {
    rejectFirst = reject;
  });
  const second = new Promise<MessageResult>((resolve) => {
    settleSecond = resolve;
  });
  const accept = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
  const { result, unmount } = renderHook(
    () =>
      useProductionChatRuntime({
        ...options,
        messageSource: chatMessageSource(queryClient, options.chatId, {
          messages: [],
          latestSequence: 1,
          ready: true,
        }),
        prepareSubmission: () => ({
          submissionId: `input-${accept.mock.calls.length + 1}`,
          accept,
        }),
      }),
    { wrapper: TestProviders },
  );
  try {
    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    });
    await waitFor(() => expect(accept).toHaveBeenCalledOnce());
    await act(async () => {
      await runtimeAdapter.current?.onCancel?.();
    });
    expect(options.cancel).toHaveBeenCalledWith({ submissionId: "input-1" });
    await waitFor(() => expect(accept).toHaveBeenCalledTimes(2));
    expect(accept.mock.calls[0]?.[1]?.aborted).toBe(true);
    expect(accept.mock.calls[1]?.[1]?.aborted).toBe(false);
    await act(async () => {
      rejectFirst(new ApiError("旧连接失败", "NETWORK"));
      await first.catch(() => {});
    });
    expect(result.current.isRunning).toBe(true);
    expect(result.current.sendFailure.kind).toBe("none");
    expect(accept.mock.calls[1]?.[1]?.aborted).toBe(false);
  } finally {
    settleSecond({});
    unmount();
  }
});

it("同一执行的持久终态清除过时的审批，后续执行仍可等待审批", async () => {
  const options = {
    ...runtimeOptions("terminal-approval"),
    initialInteractionSequence: 2,
    initialPendingApprovals: [{ approvalId: "old-approval" }],
  };
  const { result, rerender } = renderHook(
    (current: RuntimeOptions) => useChatRuntime(current),
    {
      wrapper: TestProviders,
      initialProps: options,
    },
  );
  expect(
    result.current.pendingApprovals.map(({ approvalId }) => approvalId),
  ).toEqual(["old-approval"]);
  const messages: RuntimeOptions["messages"] = [
    {
      id: "execution-1",
      role: "assistant",
      executionId: "execution-1",
      status: "completed",
    },
  ];
  rerender({ ...options, messages, latestSequence: 6 });
  expect(result.current.pendingApprovals).toEqual([]);
  expect(runtimeAdapter.current?.isSendDisabled).toBe(false);
  rerender({
    ...options,
    messages,
    latestSequence: 6,
    activeExecutionId: "next-execution",
    initialInteractionSequence: 9,
    initialPendingApprovals: [{ approvalId: "new-approval" }],
  });
  expect(
    result.current.pendingApprovals.map(({ approvalId }) => approvalId),
  ).toEqual(["new-approval"]);
  expect(runtimeAdapter.current?.isSendDisabled).toBe(true);
});

it.each(["approval", "elicitation"] as const)(
  "终态结束推送登记的 %s，保留后续执行的交互",
  async (kind) => {
    const options = {
      ...runtimeOptions("stream-interaction-terminal"),
      initialInteractionSequence: 1,
    };
    const { result, rerender } = renderHook(
      (current: RuntimeOptions) => useChatRuntime(current),
      { wrapper: TestProviders, initialProps: options },
    );
    const request = (executionId: string, id: string, sequence: number) => {
      act(() => {
        subscriptionOptions.current?.onEvent(
          kind === "approval"
            ? {
                sequence,
                type: "approval.requested",
                approvalRequest: { approvalId: id, executionId },
              }
            : {
                sequence,
                type: "elicitation.requested",
                elicitationRequest: { elicitationId: id, executionId },
              },
        );
      });
    };
    const pendingIds = () =>
      kind === "approval"
        ? result.current.pendingApprovals.map(({ approvalId }) => approvalId)
        : result.current.pendingElicitations.map(
            ({ elicitationId }) => elicitationId,
          );

    request("execution-1", "old", 2);
    expect(pendingIds()).toEqual(["old"]);
    expect(runtimeAdapter.current?.isSendDisabled).toBe(true);
    const terminal = {
      ...options,
      latestSequence: 6,
      messages: [
        {
          id: "execution-1",
          executionId: "execution-1",
          role: "assistant",
          status: "canceled",
        },
      ],
    } satisfies RuntimeOptions;
    rerender({ ...terminal, queueActive: false });
    rerender({ ...terminal, queueActive: true });
    expect(result.current.isRunning).toBe(false);
    expect(pendingIds()).toEqual([]);
    expect(runtimeAdapter.current?.isSendDisabled).toBe(false);

    request("execution-1", "old", 2);
    expect(pendingIds()).toEqual([]);
    request("execution-2", "next", 8);
    expect(pendingIds()).toEqual(["next"]);
    expect(runtimeAdapter.current?.isSendDisabled).toBe(true);
    act(() => {
      subscriptionOptions.current?.onEvent({
        sequence: 9,
        type: "execution.canceled",
        message: {
          id: "execution-1",
          executionId: "execution-1",
          role: "assistant",
          status: "canceled",
        },
      });
    });
    expect(pendingIds()).toEqual(["next"]);
  },
);

it("按原首发提交停止，并恢复被明确取消的草稿", async () => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const options = runtimeOptions("first-send-stop");
  let rejectSend!: (error: unknown) => void;
  let submitted: Promise<unknown> | undefined;
  const firstStop = vi.fn(async () => {});
  const settleDraft = vi.fn(() => false);
  const { result } = renderHook(
    () =>
      useProductionChatRuntime({
        ...options,
        chatId: undefined,
        activeExecutionId: undefined,
        messageSource: chatMessageSource(queryClient, undefined, {
          messages: [],
          latestSequence: 0,
          ready: true,
        }),
        captureDraft: () => settleDraft,
        prepareSubmission: () => ({
          submissionId: "first-input",
          cancel: firstStop,
          accept: () =>
            new Promise((_resolve, reject) => {
              rejectSend = reject;
            }),
        }),
      }),
    { wrapper: TestProviders },
  );

  act(() => {
    submitted = runtimeAdapter.current?.onNew?.(
      queuedMessage,
    ) as Promise<unknown>;
  });
  expect(result.current.isRunning).toBe(true);
  await act(async () => {
    await runtimeAdapter.current?.onCancel?.();
    rejectSend(new ApiError("已取消", "OperationCanceled", 408));
    await submitted;
  });
  expect(firstStop).toHaveBeenCalledOnce();
  expect(options.cancel).not.toHaveBeenCalled();
  expect(settleDraft).toHaveBeenCalledWith(true);
  expect(result.current.isRunning).toBe(false);
  expect(result.current.sendFailure.kind).toBe("none");
});

it.each(["enqueue", "promote"] as const)(
  "%s 将追加引导送到原执行，保留队列身份和原助手消息",
  async (mode) => {
    const options = runtimeOptions("chat-steer");
    options.supportsNativeSteering = true;
    options.messages = [
      {
        id: "assistant-old",
        executionId: "execution-1",
        role: "assistant",
        status: "running",
      },
    ];
    let acceptSteer!: (result: MessageResult) => void;
    options.send = vi.fn().mockImplementation(
      () =>
        new Promise<MessageResult>((resolve) => {
          acceptSteer = resolve;
        }),
    );
    const { result, rerender } = renderHook(() => useChatRuntime(options), {
      wrapper: TestProviders,
    });
    act(() => {
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
      runtimeAdapter.current?.queue?.enqueue(
        { ...queuedMessage, content: [{ type: "text", text: "修正当前任务" }] },
        { steer: mode === "enqueue" },
      );
    });
    const queued = runtimeAdapter.current?.queue?.items ?? [];
    expect(queued.map((item) => item.prompt)).toEqual([
      "排队消息",
      "修正当前任务",
    ]);
    if (mode === "promote") {
      const item = queued[1];
      if (!item) throw new Error("missing queued input");
      act(() => runtimeAdapter.current?.queue?.steer(item.id));
    }
    await waitFor(() => expect(options.send).toHaveBeenCalledTimes(1));
    expect(options.send).toHaveBeenCalledWith(
      "修正当前任务",
      "chat-steer",
      [],
      expect.objectContaining({
        nativeSteer: true,
        steerExecutionId: "execution-1",
      }),
    );
    expect(runtimeAdapter.current?.queue?.items).toEqual(queued);
    expect([...result.current.queuedSteering]).toEqual([
      [queued[0]?.id, undefined],
      [queued[1]?.id, "sending"],
    ]);
    expect(options.cancel).not.toHaveBeenCalled();
    expect(result.current.messages).toHaveLength(1);
    options.messages = [
      ...options.messages,
      {
        id: "steered-input",
        role: "user",
        content: "修正当前任务",
        executionId: "execution-1",
        submissionId: "input:chat-steer",
      },
    ];
    rerender();
    expect(runtimeAdapter.current?.queue?.items).toEqual(queued);
    expect(result.current.messages.map(({ id }) => id)).toEqual([
      "assistant-old",
    ]);
    await act(async () =>
      acceptSteer({ execution: { id: "execution-1", status: "running" } }),
    );
    expect(runtimeAdapter.current?.queue?.items).toEqual([queued[0]]);
    expect([...result.current.queuedSteering.keys()]).toEqual([queued[0]?.id]);
    expect(result.current.messages.map(({ id }) => id)).toEqual([
      "assistant-old",
      "steered-input",
    ]);
  },
);

it("原生引导不支持时保留队列顺序，原回合结束后才正常发送", async () => {
  const options = runtimeOptions("chat-steer-unsupported");
  options.supportsNativeSteering = true;
  options.send = vi
    .fn()
    .mockRejectedValueOnce(
      new ApiError("不支持引导", "RuntimeSteeringUnsupported", 422),
    )
    .mockResolvedValue({ execution: { id: "execution-2", status: "running" } });
  const { result, rerender } = renderHook(() => useChatRuntime(options), {
    wrapper: TestProviders,
  });
  act(() => {
    runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: false });
    runtimeAdapter.current?.queue?.enqueue(
      { ...queuedMessage, content: [{ type: "text", text: "需要的新消息" }] },
      { steer: true },
    );
  });
  await waitFor(() => expect(options.send).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(result.current.deferredSteeringIds).toEqual(
      runtimeAdapter.current?.queue?.items?.map(({ id }) => id),
    ),
  );
  act(() => {
    runtimeAdapter.current?.queue?.enqueue(
      { ...queuedMessage, content: [{ type: "text", text: "同一轮继续排队" }] },
      { steer: true },
    );
  });
  expect(
    runtimeAdapter.current?.queue?.items?.map((item) => item.prompt),
  ).toEqual(["排队消息", "需要的新消息", "同一轮继续排队"]);
  expect(options.send).toHaveBeenCalledTimes(1);
  expect(options.cancel).not.toHaveBeenCalled();
  options.activeExecutionId = undefined;
  rerender();
  await waitFor(() => expect(options.send).toHaveBeenCalledTimes(2));
  expect(options.send).toHaveBeenNthCalledWith(
    2,
    "排队消息",
    "chat-steer-unsupported",
    [],
    expect.not.objectContaining({ nativeSteer: true }),
  );
});

it("恢复队列时已切换执行配置，让未发送的引导回到普通排队", async () => {
  const options = runtimeOptions("chat-steer-config-changed");
  options.supportsNativeSteering = true;
  options.queueActive = false;
  options.send = vi.fn().mockResolvedValue({
    execution: { id: "execution-2", status: "running" },
  });
  const { rerender } = renderHook(() => useChatRuntime(options), {
    wrapper: TestProviders,
  });
  act(() =>
    runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: true }),
  );
  expect(options.send).not.toHaveBeenCalled();
  options.supportsNativeSteering = false;
  options.queueActive = true;
  options.activeExecutionId = undefined;
  rerender();
  await waitFor(() => expect(options.send).toHaveBeenCalledOnce());
  expect(options.send).toHaveBeenCalledWith(
    "排队消息",
    "chat-steer-config-changed",
    [],
    expect.not.objectContaining({ nativeSteer: true }),
  );
  expect(options.cancel).not.toHaveBeenCalled();
});

it.each(["NETWORK", "CreateRequestInProgress"])(
  "引导结果 %s 不确定时后续消息继续，并可用原提交对账",
  async (code) => {
    const options = runtimeOptions("chat-steer-uncertain");
    const accept = vi
      .fn()
      .mockRejectedValueOnce(new ApiError("匹配原生回执", code))
      .mockResolvedValue({
        execution: { id: "execution-1", status: "completed" },
      });
    const nextAccept = vi.fn().mockResolvedValue({
      execution: { id: "execution-2", status: "completed" },
    });
    const prepareSubmission = vi.fn<ChatSubmissionPreparer>(
      (_prompt, _chatId, _attachments, selection) =>
        selection?.nativeSteer
          ? { submissionId: "stable-steer", accept }
          : { submissionId: "next-submission", accept: nextAccept },
    );
    const { rerender } = renderHook(
      () =>
        useProductionChatRuntime({
          ...options,
          supportsNativeSteering: true,
          messageSource: chatMessageSource(queryClient, options.chatId, {
            messages: options.messages,
            latestSequence: options.latestSequence,
            ready: true,
          }),
          prepareSubmission,
        }),
      { wrapper: TestProviders },
    );
    act(() =>
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, { steer: true }),
    );
    await waitFor(() => expect(accept).toHaveBeenCalledOnce());
    options.activeExecutionId = undefined;
    rerender();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(prepareSubmission).toHaveBeenCalledOnce();
    const id = runtimeAdapter.current?.queue?.items?.[0]?.id;
    if (!id) throw new Error("missing queued input");
    await act(async () => {
      await runtimeAdapter.current?.onNew?.({
        ...queuedMessage,
        content: [{ type: "text", text: "随后发送的消息" }],
      });
    });
    await waitFor(() => expect(nextAccept).toHaveBeenCalledOnce());
    act(() => runtimeAdapter.current?.queue?.clear("edit"));
    expect(
      runtimeAdapter.current?.queue?.items?.map((item) => item.id),
    ).toEqual([id]);
    act(() => runtimeAdapter.current?.queue?.steer(id));
    await waitFor(() =>
      expect(runtimeAdapter.current?.queue?.items).toHaveLength(0),
    );
    expect(accept).toHaveBeenCalledTimes(2);
    expect(prepareSubmission).toHaveBeenCalledTimes(2);
    expect(options.cancel).not.toHaveBeenCalled();
  },
);

it.each(["enqueue", "promote", "stale-enqueue", "stale-promote"] as const)(
  "%s 在原输入取得执行 ID 前等它接纳",
  async (mode) => {
    const options = runtimeOptions("chat-steer-pending");
    options.supportsNativeSteering = true;
    options.activeExecutionId = mode.startsWith("stale")
      ? "stale-prior"
      : undefined;
    options.messages = [
      {
        id: "previous",
        executionId: "stale-prior",
        role: "assistant",
        status: "completed",
      },
    ];
    let acceptFirst!: (result: MessageResult) => void;
    const firstReceipt = new Promise<MessageResult>((resolve) => {
      acceptFirst = resolve;
    });
    options.send = vi
      .fn()
      .mockReturnValueOnce(firstReceipt)
      .mockResolvedValue({
        execution: { id: "accepted-run", status: "running" },
      });
    renderHook(() => useChatRuntime(options), { wrapper: TestProviders });
    act(() => {
      void runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    act(() =>
      runtimeAdapter.current?.queue?.enqueue(queuedMessage, {
        steer: mode.endsWith("enqueue"),
      }),
    );
    if (mode.endsWith("promote")) {
      const id = runtimeAdapter.current?.queue?.items?.[0]?.id;
      if (!id) throw new Error("missing queued input");
      act(() => runtimeAdapter.current?.queue?.steer(id));
    }
    expect(options.send).toHaveBeenCalledOnce();
    expect(options.cancel).not.toHaveBeenCalled();
    await act(async () => {
      acceptFirst({
        chat: { id: "chat-steer-pending" },
        execution: { id: "accepted-run", status: "running" },
      });
    });
    await waitFor(() => expect(options.send).toHaveBeenCalledTimes(2));
    expect(options.send).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      "chat-steer-pending",
      [],
      expect.objectContaining({
        nativeSteer: true,
        steerExecutionId: "accepted-run",
      }),
    );
    expect(options.cancel).not.toHaveBeenCalled();
  },
);

it("真实发送失败通知保留应用参数并随当前语言重绘", async () => {
  await i18n.changeLanguage("zh-CN");
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const options = {
    ...runtimeOptions("chat-error-contract"),
    activeExecutionId: undefined,
    send: vi.fn().mockRejectedValue(
      toApiError(
        {
          key: "RuntimeWorkspaceScopeUnsupported",
          message: "server cached language",
          params: { MaxDirectories: 2 },
          messageSource: "localized",
        },
        400,
      ),
    ),
  };
  const notices = renderHook(useErrorNotices);
  act(() => {
    for (const notice of notices.result.current) dismissErrorNotice(notice.id);
  });
  notices.unmount();
  const { result, unmount } = renderHook(
    () => ({ chat: useChatRuntime(options), notices: useErrorNotices() }),
    { wrapper: TestProviders },
  );
  try {
    await act(async () => {
      await runtimeAdapter.current?.onNew?.(queuedMessage);
    });
    expect(options.send).toHaveBeenCalledTimes(1);
    expect(result.current.notices[0]).toMatchObject({
      errorCode: "RuntimeWorkspaceScopeUnsupported",
      errorParams: { MaxDirectories: 2 },
      messageSource: "localized",
      message: "当前智能体最多支持 2 个项目目录，请调整工作范围",
    });
    await act(() => i18n.changeLanguage("en-US"));
    expect(result.current.notices[0]?.message).toBe(
      "the selected agent supports up to 2 project directories; adjust the workspace scope",
    );
  } finally {
    act(() => {
      for (const notice of result.current.notices)
        dismissErrorNotice(notice.id);
    });
    unmount();
    queryClient.clear();
    await i18n.changeLanguage("zh-CN");
  }
});
