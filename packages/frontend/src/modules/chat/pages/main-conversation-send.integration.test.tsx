import { createHash, webcrypto } from "node:crypto";
import {
  onlineManager,
  QueryClient,
  QueryObserver,
  QueryClientProvider,
} from "@tanstack/react-query";
import {
  act,
  fireEvent,
  isInaccessible,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import {
  MemoryRouter,
  Route,
  Routes,
  useNavigate,
  type NavigateFunction,
} from "react-router-dom";
import { useLayoutEffect } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  it,
  vi,
} from "vitest";
import type {
  GetMainConversationResponse,
  SendMainConversationMessageData,
  SendMainConversationMessageResponse,
} from "@/shared/api/generated/types.gen";
import {
  getChannelQueryKey,
  getWakerQueryKey,
  listAiAccountsQueryKey,
  listRuntimesQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type * as GlobalEvents from "@/shared/api/global-events";
import { appQueryClient } from "@/app/providers";
import { conversationReadingOptions } from "@/shared/api/reading-queries";
import { nativeModelCatalogQueryKey } from "@/shared/api/runtime-queries";
import { initializeApi } from "@/shared/api/runtime";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { WorkspaceProvider } from "@/shared/workspace/workspace-context";
import {
  ChatComposerProviders,
  seedChatComposerResources,
} from "@/test/chat-composer-fixture";
import { mockChatPresentation } from "@/test/chat-presentation-fixture";
import {
  captureConversationCommand,
  hasConversationCommandAccess,
  mainConversationOptions,
  sourceHistoryOptions,
  sourceScopeOptions,
} from "../api/main-conversation";
import { MainConversationPage } from "./main-conversation-page";

const subscribe = vi.hoisted(() =>
  vi.fn<typeof GlobalEvents.subscribeGlobalEvents>(),
);
vi.mock("@/shared/api/global-events", async (original) => ({
  ...(await original<typeof GlobalEvents>()),
  subscribeGlobalEvents: subscribe,
}));

const origin = "http://127.0.0.1:8080";
const subjectId = "a".repeat(32);
const conversationId = "b".repeat(32);
const workChatId = "c".repeat(32);
const messageText = "请检查今天的交付结果";
const profile = {
  id: subjectId,
  name: "交付伙伴",
  avatar: "bloub:plush:nuage:curieux:38bdf8",
};
const path = `${origin}/api/v1/main-conversations/waker/${subjectId}`;
const emptyTimeline = {
  id: conversationId,
  subjectType: "waker",
  subjectId,
  messages: [],
  activeWork: [],
  hasMore: false,
} satisfies GetMainConversationResponse;
const server = setupServer(
  http.get(path, () => HttpResponse.json(emptyTimeline)),
  http.get(`${origin}/api/v1/work-tickets`, () => HttpResponse.json([])),
  http.get(`${origin}/api/v1/work-tickets/activity`, () =>
    HttpResponse.json([]),
  ),
  http.get(`${origin}/api/v1/wakers/${subjectId}`, () =>
    HttpResponse.json(profile),
  ),
  http.get(
    `${origin}/api/v1/wakers/${subjectId}/automatic-tasks/attention`,
    () => HttpResponse.json({ runs: [], activeChats: [] }),
  ),
  http.get(`${origin}/api/v1/projects`, () =>
    HttpResponse.json({ resources: [] }),
  ),
  http.get(`${origin}/api/v1/ai-accounts`, () =>
    HttpResponse.json({ resources: [] }),
  ),
);
const originalScrollTo = HTMLElement.prototype.scrollTo;
beforeAll(() => {
  server.listen({ onUnhandledRequest: "error" });
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  HTMLElement.prototype.scrollTo = vi.fn();
});
beforeEach(async () => {
  subscribe.mockReset().mockReturnValue(() => {});
  await initializeApi();
});
afterEach(() => server.resetHandlers());
afterAll(() => {
  server.close();
  vi.unstubAllGlobals();
  HTMLElement.prototype.scrollTo = originalScrollTo;
});

function deferred<T = undefined>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

function committedInput(submissionId: string) {
  // Core derives the same public identity for each retry of this submission.
  const id = createHash("sha256")
    .update(JSON.stringify(["user", conversationId, submissionId]))
    .digest("hex")
    .slice(0, 32);
  return {
    id,
    conversationId,
    sequence: 1,
    role: "user",
    content: messageText,
    sourceChatId: workChatId,
    createdAt: 1795650000,
  };
}

function mainConversationObservers(subjectType: "waker" | "team" = "waker") {
  return subscribe.mock.calls
    .filter(
      ([topic, scope]) =>
        topic === "main-conversations" &&
        scope.kind === subjectType &&
        scope.id === subjectId,
    )
    .map(([, , listener]) => listener);
}

function mainConversationChanged(subjectType: "waker" | "team" = "waker") {
  act(() => {
    const event = {
      protocolVersion: 1,
      epoch: "test",
      connectionId: "test",
      deliverySequence: 1,
      topic: "main-conversations",
      type: "main-conversations.changed",
      resource: { kind: subjectType, id: subjectId },
      eventId: "1",
      payload: {},
    } as const;
    for (const listener of mainConversationObservers(subjectType))
      listener.onEvent(event);
  });
}

function mountMainConversation(
  search = "",
  setup?: (client: QueryClient) => void,
  subjectType: "waker" | "team" = "waker",
  selectedId?: string,
  onNavigate?: (navigate: NavigateFunction) => void,
) {
  const applicationDefaults = appQueryClient.getDefaultOptions();
  const client = new QueryClient({
    defaultOptions: {
      ...applicationDefaults,
      queries: {
        ...applicationDefaults.queries,
        retry: false,
        staleTime: Infinity,
      },
    },
  });
  seedChatComposerResources(client, subjectId, "交付伙伴");
  setup?.(client);
  client.setQueryData(
    getWakerQueryKey({ path: { wakerId: subjectId } }),
    profile,
  );
  const view = render(
    <QueryClientProvider client={client}>
      <ChatComposerProviders>
        <WorkspaceProvider>
          <TooltipProvider>
            <MemoryRouter
              initialEntries={[
                `/chat/main/${subjectType}/${subjectId}${selectedId ? `/${selectedId}` : ""}${search}`,
              ]}
            >
              {onNavigate && <CaptureNavigation attach={onNavigate} />}
              <Routes>
                <Route
                  path="/chat/main/:subjectType/:subjectId/:conversationId?"
                  element={<MainConversationPage />}
                />
              </Routes>
            </MemoryRouter>
          </TooltipProvider>
        </WorkspaceProvider>
      </ChatComposerProviders>
    </QueryClientProvider>,
  );
  return { client, ...view };
}

function CaptureNavigation({
  attach,
}: {
  attach: (navigate: NavigateFunction) => void;
}) {
  const navigate = useNavigate();
  useLayoutEffect(() => attach(navigate), [attach, navigate]);
  return null;
}

it.each([true, false])(
  "系统联网状态为 %s 时，主会话仍能通过本机 Core 读取并连续发送",
  async (online) => {
    const read = vi.fn();
    const send = vi.fn();
    server.use(
      http.get(path, () => {
        read();
        return HttpResponse.json(emptyTimeline);
      }),
      http.post(`${path}/messages`, async ({ request }) => {
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        const text = body.message?.text;
        send(text);
        return HttpResponse.json({
          queuedInput: { id: body.submissionId, content: text },
        });
      }),
    );
    const user = userEvent.setup();
    const wasOnline = onlineManager.isOnline();
    onlineManager.setOnline(online);
    const view = mountMainConversation();
    try {
      await waitFor(() => expect(read).toHaveBeenCalled());
      const input = await view.findByRole("textbox", { name: "输入消息" });
      for (const [index, message] of ["原问题", "继续聊天"].entries()) {
        await user.type(input, message);
        const button = view.getByRole("button", { name: "发送消息" });
        await waitFor(() => expect(button).toBeEnabled());
        await user.click(button);
        await waitFor(() =>
          expect(send).toHaveBeenNthCalledWith(index + 1, message),
        );
      }
      expect(onlineManager.isOnline()).toBe(online);
    } finally {
      view.unmount();
      onlineManager.setOnline(wasOnline);
    }
  },
);

it.each(["先返回", "后返回", "在默认历史提交前返回"])(
  "旧主会话的 401 %s时，更新的默认会话读取后仍然可以发送",
  async (order) => {
    const subject = { subjectType: "waker", subjectId } as const;
    const publicKey = mainConversationOptions(subject).queryKey;
    const defaultOptions = mainConversationOptions(subject, true);
    const defaultKey = defaultOptions.queryKey;
    const oldStarted = deferred();
    const finishOld = deferred();
    const defaultStarted = deferred();
    const finishDefault = deferred();
    const defaultResponse = deferred();
    const publishDefault = deferred();
    let step: "initial" | "overlap" | "recovered" = "initial";
    const input = {
      id: "record-input",
      sequence: 1,
      role: "user",
      content: "第一个问题",
    };
    const answer = {
      id: "record-answer",
      sequence: 2,
      role: "assistant",
      replyToMessageId: input.id,
      sourceWakerId: subjectId,
      content: "原始默认答复",
    };
    const updated = "重新授权的默认答复";
    const send = vi.fn();
    server.use(
      http.get(path, async ({ request }) => {
        const isDefault =
          new URL(request.url).searchParams.get("defaultConversation") ===
          "true";
        if (step === "overlap" && !isDefault) {
          oldStarted.resolve(undefined);
          await finishOld.promise;
          return HttpResponse.json({ code: "UNAUTHORIZED" }, { status: 401 });
        }
        if (step === "overlap" && isDefault) {
          defaultStarted.resolve(undefined);
          await finishDefault.promise;
        }
        return HttpResponse.json({
          ...emptyTimeline,
          messages: [
            input,
            isDefault && step !== "initial"
              ? { ...answer, content: updated }
              : answer,
          ],
        });
      }),
      http.post(`${path}/messages`, async ({ request }) => {
        send(await request.json());
        return HttpResponse.json({
          queuedInput: { id: "new-input", content: messageText },
        });
      }),
    );
    const user = userEvent.setup();
    const { client } = mountMainConversation(`?record=${answer.id}`);
    try {
      const initial = await screen.findByRole("region", { name: "默认会话" });
      await within(initial).findByText(answer.content);
      step = "overlap";
      let oldRead!: Promise<void>;
      let defaultRead!: Promise<unknown>;
      act(() => {
        oldRead = client.refetchQueries({ queryKey: publicKey, exact: true });
      });
      await oldStarted.promise;
      if (order === "在默认历史提交前返回") {
        const read = defaultOptions.queryFn;
        if (typeof read !== "function") throw new Error("缺少默认历史查询");
        act(() => {
          defaultRead = client.fetchInfiniteQuery({
            ...defaultOptions,
            staleTime: 0,
            async queryFn(context) {
              const page = await read(context);
              defaultResponse.resolve(undefined);
              await publishDefault.promise;
              return page;
            },
          });
        });
      } else {
        act(() => {
          defaultRead = client.refetchQueries({
            queryKey: defaultKey,
            exact: true,
          });
        });
      }
      await defaultStarted.promise;
      step = "recovered";
      if (order === "在默认历史提交前返回") {
        finishDefault.resolve(undefined);
        await defaultResponse.promise;
      }
      if (order !== "后返回") {
        await act(async () => {
          finishOld.resolve(undefined);
          await oldRead;
        });
        await waitFor(() => {
          expect(
            client.getQueryData(publicKey)?.pages[0]?.accessDenied?.status,
          ).toBe(401);
          expect(
            screen.queryByRole("textbox", { name: "输入消息" }),
          ).toBeNull();
        });
      }
      await act(async () => {
        finishDefault.resolve(undefined);
        publishDefault.resolve(undefined);
        await defaultRead;
      });
      if (order === "后返回") {
        await screen.findByText(updated);
        await act(async () => {
          finishOld.resolve(undefined);
          await oldRead;
        });
      }
      const region = within(
        await screen.findByRole("region", { name: "默认会话" }),
      );
      await region.findByText(updated);
      expect(
        client.getQueryData(publicKey)?.pages[0]?.accessDenied,
      ).toBeUndefined();
      await user.type(
        region.getByRole("textbox", { name: "输入消息" }),
        messageText,
      );
      await waitFor(() =>
        expect(region.getByRole("button", { name: "发送消息" })).toBeEnabled(),
      );
      await user.click(region.getByRole("button", { name: "发送消息" }));
      await waitFor(() =>
        expect(send).toHaveBeenCalledWith(
          expect.objectContaining({ defaultConversation: true }),
        ),
      );
    } finally {
      finishOld.resolve(undefined);
      finishDefault.resolve(undefined);
      publishDefault.resolve(undefined);
    }
  },
);

it.each(["迟到拒绝", "迟到成功", "更新历史仍在读取"])(
  "%s时来源摘要与历史按实际读取顺序处理授权",
  async (mode) => {
    const subject = { subjectType: "waker", subjectId } as const;
    const sourcePath = `${path}/sources/${workChatId}/messages`;
    const sourceKey = sourceHistoryOptions(subject, workChatId).queryKey;
    const scopeKey = sourceScopeOptions(subject, workChatId).queryKey;
    const summaryStarted = deferred<AbortSignal>();
    const releaseSummary = deferred();
    const historyStarted = deferred();
    const releaseHistory = deferred();
    const quoted = {
      id: "public-answer",
      role: "assistant",
      content: "公开答复",
      sequence: 1,
      sourceChatId: workChatId,
    };
    const sourceText = "重新授权后的来源正文";
    const chat = {
      id: workChatId,
      wakerId: subjectId,
      lastRuntimeId: "codex",
      lastAccountId: "system",
      lastModel: "gpt-5",
      workspaceDirectory: "/private/work",
    };
    const denied = () =>
      HttpResponse.json({ key: "AgentOperationForbidden" }, { status: 403 });
    server.use(
      http.get(path, () =>
        HttpResponse.json({ ...emptyTimeline, messages: [quoted] }),
      ),
      http.get(sourcePath, async ({ request }) => {
        if (new URL(request.url).searchParams.get("limit") === "1") {
          summaryStarted.resolve(request.signal);
          await releaseSummary.promise;
          return mode === "迟到成功" ? HttpResponse.json({ chat }) : denied();
        }
        historyStarted.resolve(undefined);
        if (mode === "更新历史仍在读取") await releaseHistory.promise;
        return mode === "迟到成功"
          ? denied()
          : HttpResponse.json({
              chat,
              conversationId,
              privateContinuation: true,
              latestSequence: 8,
              resources: [
                {
                  id: "work-input",
                  role: "user",
                  content: sourceText,
                  createdSequence: 1,
                },
              ],
            });
      }),
    );
    let navigate!: NavigateFunction;
    const { client } = mountMainConversation(
      "",
      undefined,
      "waker",
      undefined,
      (value) => {
        navigate = value;
      },
    );
    const user = userEvent.setup();
    let releaseScope: (() => void) | undefined;
    try {
      const row = (
        await screen.findByText(quoted.content)
      ).closest<HTMLElement>("[data-message-id]");
      if (!row) throw new Error("缺少公开答复");
      await user.click(within(row).getByRole("button", { name: "回复" }));
      const oldSignal = await summaryStarted.promise;
      if (mode === "更新历史仍在读取")
        releaseScope = new QueryObserver(
          client,
          sourceScopeOptions(subject, workChatId),
        ).subscribe(() => {});
      act(() => {
        void navigate(`/chat/main/waker/${subjectId}?source=${workChatId}`);
      });
      await historyStarted.promise;
      if (mode === "迟到成功") {
        await waitFor(() =>
          expect(client.getQueryState(sourceKey)?.error).toMatchObject({
            status: 403,
          }),
        );
        expect(oldSignal.aborted).toBe(true);
        releaseSummary.resolve(undefined);
        expect(
          client.getQueryData(scopeKey)?.workspaceDirectory,
        ).toBeUndefined();
        expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
        return;
      }
      if (mode === "迟到拒绝") await screen.findByText(sourceText);
      releaseSummary.resolve(undefined);
      await waitFor(() =>
        expect(client.getQueryState(scopeKey)?.fetchStatus).toBe("idle"),
      );
      if (mode === "更新历史仍在读取") {
        expect(client.getQueryState(scopeKey)?.error).toMatchObject({
          status: 403,
        });
        expect(client.getQueryState(sourceKey)?.fetchStatus).toBe("fetching");
        expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
        releaseHistory.resolve(undefined);
      }
      expect(await screen.findByText(sourceText)).toBeVisible();
      await user.type(
        await screen.findByRole("textbox", { name: "输入消息" }),
        "继续工作",
      );
      expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
    } finally {
      releaseScope?.();
      releaseSummary.resolve(undefined);
      releaseHistory.resolve(undefined);
    }
  },
);

it.each(["重新授权的工作记录", "重新授权的主会话", "未撤权的工作记录"])(
  "%s的新队列快照不接收旧回执",
  async (mode) => {
    const source = mode !== "重新授权的主会话";
    const revokes = mode !== "未撤权的工作记录";
    const subject = { subjectType: "waker", subjectId } as const;
    const route = source ? `${path}/sources/${workChatId}/messages` : path;
    const key = source
      ? sourceHistoryOptions(subject, workChatId).queryKey
      : mainConversationOptions(subject).queryKey;
    const posted = deferred();
    const finishPost = deferred();
    const old = "仍在等旧回执的输入";
    const current = "原会话新快照";
    const chat = {
      id: workChatId,
      wakerId: subjectId,
      lastRuntimeId: "codex",
      lastAccountId: "system",
      lastModel: "gpt-5",
    };
    let phase: "original" | "denied" | "current" | "offline" = "original";
    server.use(
      http.get(route, () => {
        if (phase === "denied")
          return HttpResponse.json(
            { key: "AgentOperationForbidden" },
            { status: 403 },
          );
        if (phase === "offline")
          return HttpResponse.json(
            { key: "ServiceUnavailable" },
            { status: 503 },
          );
        const row = {
          id: "input",
          role: "user",
          content: phase === "current" ? current : "原来已保存的消息",
        };
        return HttpResponse.json(
          source
            ? {
                chat,
                latestSequence: phase === "current" ? 8 : 1,
                privateContinuation: true,
                resources: [{ ...row, createdSequence: 1 }],
              }
            : { ...emptyTimeline, messages: [{ ...row, sequence: 1 }] },
        );
      }),
      http.post(source ? route : `${route}/messages`, async ({ request }) => {
        const input = (await request.json()) as { submissionId: string };
        posted.resolve(undefined);
        await finishPost.promise;
        return HttpResponse.json({
          queuedInput: {
            id: committedInput(input.submissionId).id,
            workChatId,
            sourceMessageId: "older-input",
            privateSource: source,
            content: old,
            createdAt: 3,
          },
        });
      }),
    );
    const { client } = mountMainConversation(
      source ? `?source=${workChatId}` : "",
    );
    const user = userEvent.setup();
    try {
      await screen.findByText("原来已保存的消息");
      await user.type(
        await screen.findByRole("textbox", { name: "输入消息" }),
        old,
      );
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await posted.promise;
      if (revokes) {
        phase = "denied";
        mainConversationChanged();
        await waitFor(() => {
          expect(client.getQueryState(key)?.error).toMatchObject({
            status: 403,
          });
          expect(
            screen.queryByRole("textbox", { name: "输入消息" }),
          ).toBeNull();
        });
      }
      phase = "current";
      mainConversationChanged();
      expect(await screen.findByText(current)).toBeVisible();
      if (revokes) {
        expect(screen.queryByText(old)).toBeNull();
        const editor = screen.getByRole("textbox", { name: "输入消息" });
        await user.type(editor, "新授权周期的新草稿");
        expect(screen.getByRole("button", { name: "发送消息" })).toBeEnabled();
      }
      phase = "offline";
      finishPost.resolve(undefined);
      await waitFor(() => {
        expect(client.isMutating()).toBe(0);
        expect(client.getQueryState(key)?.error).toMatchObject({ status: 503 });
      });
      expect(screen.queryByText(old)).toBeNull();
      expect(client.getQueryData(key)?.pages[0]?.pendingInputs).toBeUndefined();
      if (revokes)
        expect(
          screen.getByRole("textbox", { name: "输入消息" }),
        ).toHaveTextContent("新授权周期的新草稿");
    } finally {
      finishPost.resolve(undefined);
    }
  },
);

it("来源模型保存后在历史读回期间继续用新模型发送，旧历史和重开不会撤销切换", async () => {
  const sourcePath = `${path}/sources/${workChatId}`;
  const update = vi.fn();
  const sent = vi.fn();
  const revision = {
    sequence: 2,
    createdAt: 2000,
    actor: "user",
    fromModel: "gpt-5",
    toModel: "gpt-fast",
  };
  const refreshing = deferred();
  const releaseHistory = deferred();
  let holdOlderRead = true;
  let selectedModel: string | undefined;
  server.use(
    http.get(`${sourcePath}/messages`, async () => {
      const stale = Boolean(selectedModel && holdOlderRead);
      if (stale) {
        refreshing.resolve(undefined);
        await releaseHistory.promise;
      }
      const current = stale ? undefined : selectedModel;
      return HttpResponse.json({
        chat: {
          id: workChatId,
          wakerId: subjectId,
          lastRuntimeId: "codex",
          lastAccountId: "system",
          lastModel: "gpt-5",
        },
        privateContinuation: true,
        selectedModel: current,
        latestSequence: current ? 2 : 1,
        modelChanges: current ? [revision] : [],
        resources: [
          {
            id: "source-original-input",
            role: "user",
            content: "原工作",
            createdSequence: 1,
            createdAt: 1000,
          },
        ],
      });
    }),
    http.patch(`${sourcePath}/model`, async ({ request }) => {
      const body = (await request.json()) as { model: string };
      update(body);
      selectedModel = body.model;
      return HttpResponse.json({ selectedModel, change: revision });
    }),
    http.post(`${sourcePath}/messages`, async ({ request }) => {
      sent(await request.json());
      return HttpResponse.json({ executionId: "continued" });
    }),
  );
  const setup = (client: QueryClient) =>
    client.setQueryData(
      nativeModelCatalogQueryKey({ runtimeId: "codex", accountId: "system" }),
      {
        runtimeId: "codex",
        accountId: "system",
        state: "fresh",
        defaultModel: "gpt-5",
        models: [
          { id: "gpt-5", name: "GPT-5" },
          { id: "gpt-fast", name: "GPT Fast" },
        ],
      },
    );
  const route = "?source=" + workChatId;
  const source = mountMainConversation(route, setup);
  const user = userEvent.setup();
  const key = sourceHistoryOptions(
    { subjectId, subjectType: "waker" },
    workChatId,
  ).queryKey;
  let updatesBeforeOldRead = 0;
  try {
    await screen.findByText("原工作");
    await user.click(await screen.findByRole("button", { name: /GPT-5/ }));
    await user.click(await screen.findByRole("radio", { name: "GPT Fast" }));
    expect(
      screen.queryByRole("dialog", { name: "在当前聊天中继续" }),
    ).not.toBeInTheDocument();
    await refreshing.promise;
    expect(update).toHaveBeenCalledExactlyOnceWith({ model: "gpt-fast" });
    expect(
      await screen.findByText(/将下轮模型从 gpt-5 改为 gpt-fast/),
    ).toBeVisible();
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      messageText,
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          text: messageText,
          runtimeId: "codex",
          accountId: "system",
          model: "gpt-fast",
        }),
      ),
    );
    updatesBeforeOldRead =
      source.client.getQueryState(key)?.dataUpdateCount ?? 0;
  } finally {
    releaseHistory.resolve(undefined);
  }
  await waitFor(() => {
    const state = source.client.getQueryState(key);
    expect(state?.fetchStatus).toBe("idle");
    expect(state?.dataUpdateCount).toBeGreaterThan(updatesBeforeOldRead);
  });
  expect(source.client.getQueryData(key)?.pages[0]?.selectedModel).toBe(
    "gpt-fast",
  );
  expect(screen.getByRole("button", { name: /GPT Fast/ })).toBeVisible();
  holdOlderRead = false;
  source.unmount();
  mountMainConversation(route, setup);
  expect(
    await screen.findByText(/将下轮模型从 gpt-5 改为 gpt-fast/),
  ).toBeVisible();
  expect(await screen.findByRole("button", { name: /GPT Fast/ })).toBeVisible();
  expect(update).toHaveBeenCalledTimes(1);
});

it("迟到的无变更模型回执保持已经读到的更新选择", async () => {
  const sourcePath = `${path}/sources/${workChatId}`;
  const key = sourceHistoryOptions(
    { subjectType: "waker", subjectId },
    workChatId,
  ).queryKey;
  const saving = deferred();
  const finishSaving = deferred();
  const finishReading = deferred();
  const sent = vi.fn();
  let sequence = 1;
  let holdReadback = false;
  server.use(
    http.get(`${sourcePath}/messages`, async () => {
      if (holdReadback) await finishReading.promise;
      return HttpResponse.json({
        chat: {
          id: workChatId,
          wakerId: subjectId,
          lastRuntimeId: "codex",
          lastAccountId: "system",
          lastModel: "gpt-5",
        },
        privateContinuation: true,
        latestSequence: sequence,
        selectedModel: sequence === 3 ? "gpt-other" : undefined,
        modelChanges:
          sequence === 3
            ? [
                {
                  sequence,
                  actor: "user",
                  fromModel: "gpt-fast",
                  toModel: "gpt-other",
                  createdAt: 2000,
                },
              ]
            : [],
        resources: [
          { id: "input", role: "user", content: "原工作", createdSequence: 1 },
        ],
      });
    }),
    http.patch(`${sourcePath}/model`, async () => {
      saving.resolve(undefined);
      await finishSaving.promise;
      return HttpResponse.json({ selectedModel: "gpt-fast" });
    }),
    http.post(`${sourcePath}/messages`, async ({ request }) => {
      sent(await request.json());
      return HttpResponse.json({ executionId: "continued" });
    }),
  );
  const { client } = mountMainConversation(
    `?source=${workChatId}`,
    (client) => {
      client.setQueryData(
        nativeModelCatalogQueryKey({ runtimeId: "codex", accountId: "system" }),
        {
          runtimeId: "codex",
          accountId: "system",
          state: "fresh",
          defaultModel: "gpt-5",
          models: [
            { id: "gpt-5", name: "GPT-5" },
            { id: "gpt-fast", name: "GPT Fast" },
            { id: "gpt-other", name: "GPT Other" },
          ],
        },
      );
    },
  );
  const user = userEvent.setup();
  try {
    await screen.findByText("原工作");
    await user.click(await screen.findByRole("button", { name: /GPT-5/ }));
    await user.click(await screen.findByRole("radio", { name: "GPT Fast" }));
    await saving.promise;
    sequence = 3;
    mainConversationChanged();
    await waitFor(() =>
      expect(client.getQueryData(key)?.pages[0]?.selectedModel).toBe(
        "gpt-other",
      ),
    );
    holdReadback = true;
    finishSaving.resolve(undefined);
    await waitFor(() => expect(client.isMutating()).toBe(0));
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      messageText,
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ model: "gpt-other" }),
      ),
    );
  } finally {
    finishSaving.resolve(undefined);
    finishReading.resolve(undefined);
  }
});

it.each(["主会话", "默认会话", "翻页", "工作记录", "排队回执", "模型回执"])(
  "%s 撤权后清除私有历史，只有成功回读可以恢复",
  async (mode) => {
    const source =
      mode === "工作记录" || mode === "排队回执" || mode === "模型回执";
    const defaultConversation = mode === "默认会话";
    const publicAnswer = {
      id: "default-answer",
      role: "assistant",
      content: "默认会话答复",
      sequence: 2,
      replyToMessageId: "resource",
    };
    const subject = { subjectType: "waker", subjectId } as const;
    const responsePath = source
      ? `${path}/sources/${workChatId}/messages`
      : path;
    const key = source
      ? sourceHistoryOptions(subject, workChatId).queryKey
      : mainConversationOptions(subject, defaultConversation).queryKey;
    const summaryKey = sourceScopeOptions(subject, workChatId).queryKey;
    const pending = deferred();
    const release = deferred();
    const original = "撤权前的私有消息";
    const restored = "重新授权后从权威读取的消息";
    const session = {
      id: workChatId,
      wakerId: subjectId,
      lastRuntimeId: "codex",
      lastAccountId: "system",
      lastModel: "gpt-5",
      workspaceDirectory: "/private/path",
    };
    const sent = vi.fn();
    let response: "original" | "revoked" | "unavailable" | "restored" =
      "original";
    server.use(
      http.get(responsePath, ({ request }) => {
        if (
          defaultConversation &&
          new URL(request.url).searchParams.get("defaultConversation") !==
            "true"
        )
          return HttpResponse.json({
            ...emptyTimeline,
            messages: [publicAnswer],
          });
        if (response === "revoked")
          return HttpResponse.json(
            { key: "AgentOperationForbidden" },
            { status: 403 },
          );
        if (response === "unavailable")
          return HttpResponse.json(
            { key: "ServiceUnavailable" },
            { status: 503 },
          );
        const content = response === "original" ? original : restored;
        return HttpResponse.json(
          source
            ? {
                chat: session,
                latestSequence: 2,
                privateContinuation: true,
                resources: [
                  { id: "resource", role: "user", content, createdSequence: 1 },
                ],
              }
            : {
                ...emptyTimeline,
                hasMore: mode === "翻页" && response === "original",
                nextBeforeSequence:
                  mode === "翻页" && response === "original" ? 1 : undefined,
                messages: [
                  { id: "resource", role: "user", content, sequence: 1 },
                  ...(defaultConversation ? [publicAnswer] : []),
                ],
              },
        );
      }),
      http.post(
        source ? responsePath : `${responsePath}/messages`,
        async () => {
          sent();
          if (response === "restored")
            return HttpResponse.json({ executionId: "continued" });
          pending.resolve(undefined);
          await release.promise;
          return HttpResponse.json({
            queuedInput: {
              id: "queued",
              sourceMessageId: "queued-source",
              privateSource: true,
              workChatId,
              content: "迟到的队列回执",
            },
          });
        },
      ),
      http.patch(`${path}/sources/${workChatId}/model`, async () => {
        pending.resolve(undefined);
        await release.promise;
        return HttpResponse.json({
          selectedModel: "gpt-fast",
          change: {
            sequence: 3,
            actor: "user",
            fromModel: "gpt-5",
            toModel: "gpt-fast",
            createdAt: 2000,
          },
        });
      }),
    );
    const { client } = mountMainConversation(
      source
        ? `?source=${workChatId}`
        : defaultConversation
          ? `?record=${publicAnswer.id}`
          : "",
      (client) => {
        if (source) client.setQueryData(summaryKey, session);
        client.setQueryData(
          nativeModelCatalogQueryKey({
            runtimeId: "codex",
            accountId: "system",
          }),
          {
            runtimeId: "codex",
            accountId: "system",
            state: "fresh",
            defaultModel: "gpt-5",
            models: [
              { id: "gpt-5", name: "GPT-5" },
              { id: "gpt-fast", name: "GPT Fast" },
            ],
          },
        );
      },
    );
    const user = userEvent.setup();
    try {
      await screen.findByText(original);
      if (mode === "排队回执") {
        await user.type(
          await screen.findByRole("textbox", { name: "输入消息" }),
          messageText,
        );
        await user.click(screen.getByRole("button", { name: "发送消息" }));
        await pending.promise;
      } else if (mode === "模型回执") {
        await user.click(await screen.findByRole("button", { name: /GPT-5/ }));
        await user.click(
          await screen.findByRole("radio", { name: "GPT Fast" }),
        );
        await pending.promise;
      }
      response = "revoked";
      if (mode === "翻页")
        await user.click(screen.getByRole("button", { name: "加载更早消息" }));
      else mainConversationChanged();
      await waitFor(() => {
        expect(client.getQueryState(key)?.error).toMatchObject({ status: 403 });
        expect(screen.queryByText(original)).toBeNull();
        expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
      });
      if (source)
        expect(
          client.getQueryData(summaryKey)?.workspaceDirectory,
        ).toBeUndefined();
      response = "unavailable";
      release.resolve(undefined);
      mainConversationChanged();
      await waitFor(() => {
        expect(client.isMutating()).toBe(0);
        expect(client.getQueryState(key)?.error).toMatchObject({ status: 503 });
      });
      expect(screen.queryByText(original)).toBeNull();
      expect(screen.queryByText("迟到的队列回执")).toBeNull();
      expect(screen.queryByRole("textbox", { name: "输入消息" })).toBeNull();
      const before = sent.mock.calls.length;
      response = "restored";
      mainConversationChanged();
      await screen.findByText(restored);
      await user.type(
        screen.getByRole("textbox", { name: "输入消息" }),
        "继续聊天",
      );
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(sent).toHaveBeenCalledTimes(before + 1));
    } finally {
      release.resolve(undefined);
    }
  },
);

it.each([503, 403])(
  "来源续聊管理目录首次读取失败 %i 时保留明确授权边界",
  async (status) => {
    const sourcePath = `${path}/sources/${workChatId}/messages`;
    const saved = {
      runtimeId: "codex",
      accountId: "managed-account",
      model: "gpt-5",
    };
    const sent = vi.fn();
    server.use(
      http.get(`${origin}/api/v1/ai-accounts`, () =>
        HttpResponse.json(
          { key: status === 403 ? "Forbidden" : "ServiceUnavailable" },
          { status },
        ),
      ),
      http.get(`${origin}/api/v1/runtimes`, () =>
        HttpResponse.json({ key: "ServiceUnavailable" }, { status: 503 }),
      ),
      http.get(sourcePath, () =>
        HttpResponse.json({
          chat: {
            id: workChatId,
            wakerId: subjectId,
            lastRuntimeId: saved.runtimeId,
            lastAccountId: saved.accountId,
            lastModel: saved.model,
          },
          privateContinuation: true,
          resources: [
            {
              id: "initial",
              role: "user",
              content: "原工作",
              createdSequence: 1,
            },
          ],
        }),
      ),
      http.post(sourcePath, async ({ request }) => {
        sent(await request.json());
        return HttpResponse.json({ executionId: "continued" });
      }),
    );
    const { client } = mountMainConversation(
      `?source=${workChatId}`,
      (client) => {
        client.removeQueries({
          queryKey: listAiAccountsQueryKey(),
          exact: true,
        });
        client.removeQueries({ queryKey: listRuntimesQueryKey(), exact: true });
      },
    );
    await screen.findByText("原工作");
    await waitFor(() => {
      expect(client.getQueryState(listAiAccountsQueryKey())?.status).toBe(
        "error",
      );
      expect(client.getQueryState(listRuntimesQueryKey())?.status).toBe(
        "error",
      );
    });
    const user = userEvent.setup();
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      messageText,
    );
    const send = screen.getByRole("button", { name: "发送消息" });
    if (status === 403) {
      expect(send).toBeDisabled();
      expect(sent).not.toHaveBeenCalled();
      return;
    }
    await user.click(send);
    await waitFor(() =>
      expect(sent).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ ...saved, text: messageText }),
      ),
    );
  },
);

it.each(["主会话", "工作记录"])(
  "%s 尾部推送的历史读取临时失败后自动补读",
  async (view) => {
    const source = view === "工作记录";
    const queryPath = source ? `${path}/sources/${workChatId}/messages` : path;
    const result = "这轮已完成";
    const request = "请检查连通性";
    const runningChat = {
      id: workChatId,
      wakerId: subjectId,
      activeExecutionId: "execute",
      lastRuntimeId: "codex",
      lastAccountId: "system",
      lastModel: "gpt-5",
    };
    const original = { id: "initial", role: "user", content: request };
    const read = vi.fn();
    server.use(
      http.get(queryPath, () => {
        read();
        if (read.mock.calls.length === 2)
          return HttpResponse.json(
            { key: "ServiceUnavailable" },
            { status: 503 },
          );
        const finished = read.mock.calls.length > 2;
        return HttpResponse.json(
          source
            ? {
                chat: {
                  ...runningChat,
                  activeExecutionId: finished
                    ? undefined
                    : runningChat.activeExecutionId,
                },
                privateContinuation: true,
                latestSequence: finished ? 2 : 1,
                resources: [
                  { ...original, createdSequence: 1 },
                  ...(finished
                    ? [
                        {
                          id: "finished",
                          role: "assistant",
                          status: "completed",
                          executionId: "execute",
                          createdSequence: 2,
                          displayParts: [{ type: "text", text: result }],
                        },
                      ]
                    : []),
                ],
              }
            : {
                ...emptyTimeline,
                messages: [
                  { ...original, sequence: 1, sourceChatId: workChatId },
                  ...(finished
                    ? [
                        {
                          id: "finished",
                          role: "assistant",
                          content: result,
                          replyToMessageId: original.id,
                          sequence: 2,
                        },
                      ]
                    : []),
                ],
                activeWork: finished
                  ? []
                  : [
                      {
                        workChatId,
                        executionId: "execute",
                        inputMessageId: original.id,
                        status: "running",
                        wakerId: subjectId,
                      },
                    ],
              },
        );
      }),
    );
    mountMainConversation(source ? `?source=${workChatId}` : "");
    await screen.findByText(request);
    if (source) {
      const listener = await waitFor(() => {
        const listener = subscribe.mock.calls.find(
          ([topic, scope]) => topic === "chat" && scope.id === workChatId,
        )?.[2];
        expect(listener).toBeDefined();
        return listener;
      });
      act(() =>
        listener?.onEvent({
          protocolVersion: 1,
          epoch: "test",
          connectionId: "test",
          deliverySequence: 1,
          topic: "chat",
          type: "chat.event",
          resource: { kind: "chat", id: workChatId },
          eventId: "2",
          payload: {
            sequence: 2,
            type: "execution.completed",
            executionId: "execute",
            executionStatus: "completed",
          },
        }),
      );
    } else mainConversationChanged();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    expect(
      await screen.findByText(result, undefined, { timeout: 3000 }),
    ).toBeVisible();
    expect(read).toHaveBeenCalledTimes(3);
  },
);

it("来源历史的旧拒绝不撤销更新的来源摘要", async () => {
  const subject = { subjectType: "waker", subjectId } as const;
  const older = sourceHistoryOptions(subject, workChatId);
  const newer = sourceScopeOptions(subject, workChatId);
  const started = deferred();
  const release = deferred();
  const chat = { id: workChatId, workspaceDirectory: "/private/current" };
  server.use(
    http.get(`${path}/sources/${workChatId}/messages`, async ({ request }) => {
      if (new URL(request.url).searchParams.get("limit") === "1")
        return HttpResponse.json({ chat });
      started.resolve(undefined);
      await release.promise;
      return HttpResponse.json(
        { key: "AgentOperationForbidden" },
        { status: 403 },
      );
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const reading = client.fetchInfiniteQuery(older).catch(() => undefined);
  try {
    await started.promise;
    await client.fetchQuery(newer);
    release.resolve(undefined);
    await reading;
    expect(client.getQueryData(newer.queryKey)).toMatchObject(chat);
    expect(
      client.getQueryData(older.queryKey)?.pages[0]?.accessDenied,
    ).toBeUndefined();
  } finally {
    release.resolve(undefined);
    await reading;
    client.clear();
  }
});

it("授权读取在提交缓存前遇到撤权时保留撤权周期", async () => {
  const subject = { subjectType: "waker", subjectId } as const;
  const summary = sourceScopeOptions(subject, workChatId);
  const history = sourceHistoryOptions(subject, workChatId);
  const read = history.queryFn;
  if (typeof read !== "function") throw new Error("缺少来源历史查询");
  const started = deferred();
  const releaseDenial = deferred();
  const responseReady = deferred();
  const publish = deferred();
  const chat = { id: workChatId, workspaceDirectory: "/private/current" };
  server.use(
    http.get(`${path}/sources/${workChatId}/messages`, async ({ request }) => {
      if (new URL(request.url).searchParams.get("limit") === "1") {
        started.resolve(undefined);
        await releaseDenial.promise;
        return HttpResponse.json(
          { key: "AgentOperationForbidden" },
          { status: 403 },
        );
      }
      return HttpResponse.json({ chat });
    }),
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const command = captureConversationCommand(client, history.queryKey);
  const denied = client.fetchQuery(summary).catch(() => undefined);
  try {
    await started.promise;
    const newer = client.fetchInfiniteQuery({
      ...history,
      async queryFn(context) {
        const result = await read(context);
        responseReady.resolve(undefined);
        // 固定查询函数返回后、TanStack 提交结果前的交错。
        await publish.promise;
        return result;
      },
    });
    await responseReady.promise;
    releaseDenial.resolve(undefined);
    await denied;
    expect(
      client.getQueryData(history.queryKey)?.pages[0]?.accessDenied?.status,
    ).toBe(403);
    publish.resolve(undefined);
    await newer;
    const head = client.getQueryData(history.queryKey)?.pages[0];
    expect(head?.chat).toMatchObject(chat);
    expect(head?.accessDenied).toBeUndefined();
    expect(hasConversationCommandAccess(head, command)).toBe(false);
  } finally {
    releaseDenial.resolve(undefined);
    publish.resolve(undefined);
    await denied;
    client.clear();
  }
});

it.each([
  {
    label: "默认会话（不接入旧工作会话）",
    quoteAfterSwitch: false,
    workView: false,
  },
  { label: "后来引用的独立来源", quoteAfterSwitch: true, workView: false },
  { label: "当前工作记录", quoteAfterSwitch: false, workView: true },
])(
  "伙伴主会话换账号时接续$label，取消切换保留草稿",
  async ({ quoteAfterSwitch, workView }) => {
    const defaultSource = {
      id: workChatId,
      lastRuntimeId: "codex",
      lastAccountId: "system",
    };
    const quotedSourceId = "d".repeat(32);
    const quoted = {
      id: "quote-work",
      conversationId,
      sequence: 1,
      role: "assistant",
      content: "独立工作回报",
      sourceChatId: quotedSourceId,
      sourceWakerId: subjectId,
      readable: true,
    };
    const post = vi.fn();
    server.use(
      http.get(path, () =>
        HttpResponse.json({
          ...emptyTimeline,
          defaultSource,
          messages: quoteAfterSwitch ? [quoted] : [],
        }),
      ),
      http.get(`${path}/reading`, () =>
        HttpResponse.json({ conversationId, complete: true }),
      ),
      http.get(`${path}/sources/${quotedSourceId}/messages`, () =>
        HttpResponse.json({
          chat: {
            ...defaultSource,
            id: quotedSourceId,
            wakerId: subjectId,
            lastModel: "gpt-5",
          },
          privateContinuation: workView,
          resources: [],
        }),
      ),
      http.post(
        `${path}/sources/${quotedSourceId}/messages`,
        async ({ request }) => {
          expect(new URL(request.url).searchParams.get("switchSession")).toBe(
            "true",
          );
          post(await request.json());
          return HttpResponse.json({});
        },
      ),
      http.post(`${path}/messages`, async ({ request }) => {
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        post(body);
        return HttpResponse.json({
          message: {
            ...committedInput(body.submissionId),
            sourceChatId: quoteAfterSwitch ? quotedSourceId : "",
          },
        });
      }),
    );
    const account = {
      id: "alternate",
      runtimeId: "codex",
      name: "备用账号",
      authMode: "api-key",
      hasCredential: true,
      endpoint: {
        protocol: "openai-responses",
        baseUrl: "https://api.openai.com/v1",
      },
      selectedModels: ["alternate-model"],
    };
    server.use(
      http.get(`${origin}/api/v1/ai-accounts`, () =>
        HttpResponse.json({ resources: [account] }),
      ),
      http.get(`${origin}/api/v1/runtimes/codex/models`, ({ request }) => {
        expect(new URL(request.url).searchParams.get("accountId")).toBe(
          account.id,
        );
        return HttpResponse.json({
          runtimeId: "codex",
          accountId: account.id,
          state: "fresh",
          defaultModel: "alternate-model",
          models: [{ id: "alternate-model", name: "备用模型" }],
        });
      }),
    );
    mountMainConversation(
      workView ? `?source=${quotedSourceId}` : "",
      (client) =>
        client.setQueryData(listAiAccountsQueryKey(), { resources: [account] }),
    );
    const user = userEvent.setup();
    await user.type(
      await screen.findByRole("textbox", { name: "输入消息" }),
      messageText,
    );
    const selectAlternate = async () => {
      if (!screen.queryByRole("combobox", { name: "账号" }))
        await user.click(screen.getByRole("button", { name: /GPT-5/ }));
      await user.click(await screen.findByRole("combobox", { name: "账号" }));
      await user.click(await screen.findByRole("option", { name: "备用账号" }));
      await user.click(await screen.findByRole("radio", { name: "备用模型" }));
    };
    if (!quoteAfterSwitch && !workView) {
      await selectAlternate();
      expect(
        screen.queryByRole("dialog", { name: "在当前聊天中继续" }),
      ).not.toBeInTheDocument();
      await user.keyboard("{Escape}");
      const send = screen.getByRole("button", { name: "发送消息" });
      await waitFor(() => expect(send).toBeEnabled());
      await user.click(send);
      await waitFor(() => expect(post).toHaveBeenCalledOnce());
      expect(post.mock.calls[0]?.[0]).not.toHaveProperty("historySourceChatId");
      expect(post.mock.calls[0]?.[0]).toMatchObject({
        message: { model: "alternate-model", accountId: account.id },
      });
      return;
    }
    if (quoteAfterSwitch) {
      const work = (
        await screen.findByText(quoted.content)
      ).closest<HTMLElement>("[data-message-id]");
      if (!work) throw new Error("缺少独立工作回报");
      await user.click(within(work).getByRole("button", { name: "回复" }));
    }
    await selectAlternate();
    const dialog = await screen.findByRole("dialog", {
      name: "在当前聊天中继续",
    });
    await user.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.getByRole("button", { name: /GPT-5/ })).toBeVisible();
    expect(screen.getByRole("textbox", { name: "输入消息" })).toHaveTextContent(
      messageText,
    );
    expect(post).not.toHaveBeenCalled();

    await selectAlternate();
    await user.click(screen.getByRole("radio", { name: "自动总结" }));
    const turns = screen.getByLabelText("总结不可用时携带的最近轮数");
    await user.clear(turns);
    await user.type(turns, "3");
    await user.click(screen.getByRole("button", { name: "确认切换并继续" }));
    expect(screen.getByRole("textbox", { name: "输入消息" })).toHaveTextContent(
      messageText,
    );
    const send = screen.getByRole("button", { name: "发送消息" });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    const configuration = {
      model: "alternate-model",
      accountId: account.id,
      startNewSession: true,
      historyMode: "summary",
      historyTurns: 3,
    };
    await waitFor(() =>
      expect(post).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining(
          workView
            ? configuration
            : {
                historySourceChatId: quoteAfterSwitch
                  ? quotedSourceId
                  : workChatId,
                ...(quoteAfterSwitch ? { replyToMessageId: quoted.id } : {}),
                message: expect.objectContaining(configuration),
              },
        ),
      ),
    );
  },
);

it("主会话新气泡入场并推移贴底旧消息，历史和恢复保持静态", async () => {
  const allowReceipt = deferred();
  const allowEarlier = deferred();
  const loadEarlier = vi.fn();
  let posted: ReturnType<typeof committedInput> | undefined;
  let accepted: GetMainConversationResponse["pendingInputs"];
  let height = 260;
  const existingTime = new Date(2026, 10, 27, 9).getTime();
  let messages: NonNullable<GetMainConversationResponse["messages"]> = [
    {
      id: "existing",
      sequence: 2,
      role: "user",
      content: "已读历史",
      createdAt: existingTime,
    },
  ];
  server.use(
    http.get(path, async ({ request }) => {
      if (new URL(request.url).searchParams.has("beforeSequence")) {
        loadEarlier();
        await allowEarlier.promise;
        return HttpResponse.json({
          ...emptyTimeline,
          messages: [
            { id: "paged", sequence: 1, role: "user", content: "翻页补入" },
          ],
        });
      }
      if (messages.some((row) => row.id === "live"))
        height = Math.max(height, 420);
      return HttpResponse.json({
        ...emptyTimeline,
        hasMore: true,
        nextBeforeSequence: 2,
        messages,
        pendingInputs: accepted,
      });
    }),
    http.post(`${path}/messages`, async ({ request }) => {
      const { submissionId } =
        (await request.json()) as SendMainConversationMessageData["body"];
      const message = { ...committedInput(submissionId), sequence: 7 };
      posted = message;
      await allowReceipt.promise;
      return HttpResponse.json({ message, executionId: message.id });
    }),
  );
  const originalResizeObserver = globalThis.ResizeObserver;
  let notifyViewportLayout: (() => void) | undefined;
  globalThis.ResizeObserver = class extends originalResizeObserver {
    constructor(private readonly callback: ResizeObserverCallback) {
      super(callback);
    }
    override observe(target: Element) {
      if (target.hasAttribute("data-chat-scroll-viewport"))
        notifyViewportLayout = () => this.callback([], this);
      super.observe(target);
    }
  };
  const view = mountMainConversation();
  const previous = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "animate",
  );
  const cancel = vi.fn();
  const animate = vi.fn(function (this: HTMLElement) {
    return { cancel, finished: new Promise(() => {}) };
  });
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    value: animate,
  });
  const root = document.documentElement;
  root.style.setProperty("--duration-layout", "220ms");
  root.style.setProperty("--duration-standard", "220ms");
  const media = window.matchMedia;
  let reduced = false;
  window.matchMedia = (query) => ({
    media: query,
    matches: query.includes("prefers-reduced-motion") && reduced,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => true,
  });
  const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  const hidden = vi.spyOn(document, "hidden", "get");
  const visibility = vi.spyOn(document, "visibilityState", "get");
  bounds.mockReturnValue(new DOMRect(0, 10, 320, 40));
  try {
    await screen.findByText("已读历史");
    expect(animate).not.toHaveBeenCalled();
    const viewport = view.container.querySelector<HTMLElement>(
      "[data-chat-scroll-viewport]",
    );
    if (!viewport) throw new Error("缺少主会话滚动区");
    const { queryKey } = mainConversationOptions({
      subjectType: "waker",
      subjectId,
    });
    const initialVersion =
      view.client.getQueryState(queryKey)?.dataUpdateCount ?? 0;
    await act(async () => {
      for (const listener of mainConversationObservers())
        listener.onResync?.("subscription_joined");
    });
    await waitFor(() =>
      expect(
        view.client.getQueryState(queryKey)?.dataUpdateCount,
      ).toBeGreaterThan(initialVersion),
    );
    Object.defineProperties(viewport, {
      clientHeight: { configurable: true, get: () => 100 },
      scrollHeight: { configurable: true, get: () => height },
    });
    viewport.getBoundingClientRect = () => new DOMRect(0, 0, 320, 100);
    viewport.scrollTop = 160;
    viewport.scrollTo = (options?: ScrollToOptions | number) => {
      if (typeof options !== "number") viewport.scrollTop = options?.top ?? 0;
    };
    act(() => notifyViewportLayout?.());
    const report = {
      id: "live",
      sequence: 3,
      role: "assistant",
      content: "实时回报",
      createdAt: existingTime + 16 * 60 * 1000,
      automaticTaskReceipts: [
        {
          receiptId: "live-receipt",
          taskId: "live-task",
          name: "实时回报任务",
          schedule: { kind: "once" as const, timezone: "Asia/Shanghai" },
        },
      ],
    };
    const earlier = screen.getByRole("button", { name: "加载更早消息" });
    fireEvent.click(earlier);
    await waitFor(() => expect(loadEarlier).toHaveBeenCalledOnce());
    messages = [...messages, report];
    mainConversationChanged();
    allowEarlier.resolve(undefined);
    await screen.findByText(report.content);
    expect(screen.getByText("翻页补入")).toBeVisible();
    expect(viewport.scrollTop).toBe(320);
    const reportTime = viewport.querySelector(
      '[data-chat-time-divider="live"]',
    );
    expect(reportTime).toBeVisible();
    expect(animate.mock.contexts).toEqual(
      expect.arrayContaining([
        view.container.querySelector('[data-message-id="existing"]'),
        view.container.querySelector('[data-message-id="live"]'),
        reportTime,
        screen.getByText("实时回报任务").closest("[data-chat-message-bubble]"),
        screen.getByText(report.content).closest("[data-chat-message-bubble]"),
      ]),
    );
    expect(animate).toHaveBeenCalledWith(
      [{ transform: "translateY(160px)" }, { transform: "translateY(0)" }],
      expect.objectContaining({ composite: "add" }),
    );
    expect(animate).toHaveBeenCalledWith(
      [
        expect.objectContaining({ opacity: 0, transformOrigin: "left bottom" }),
        expect.objectContaining({
          offset: 0.7,
          opacity: 1,
          transform: "translateY(0) scale(1.01)",
        }),
        expect.objectContaining({ opacity: 1, transformOrigin: "left bottom" }),
      ],
      expect.objectContaining({ duration: 220 }),
    );

    animate.mockClear();
    messages = messages.map((row) =>
      row.id === report.id ? { ...row, content: "实时回报已更新" } : row,
    );
    mainConversationChanged();
    await screen.findByText("实时回报已更新");
    expect(animate).not.toHaveBeenCalled();

    viewport.scrollTop = 100;
    fireEvent.scroll(viewport);
    expect(cancel).toHaveBeenCalled();
    messages = [
      { id: "older", sequence: 0, role: "user", content: "更早历史" },
      ...messages,
      { id: "recovered", sequence: 4, role: "assistant", content: "断线补读" },
    ];
    height = 480;
    await act(async () => {
      for (const listener of mainConversationObservers())
        listener.onResync?.("delivery_gap");
    });
    await screen.findByText("断线补读");
    expect(screen.getByText("更早历史")).toBeVisible();
    expect(screen.getByText("实时回报已更新")).toBeVisible();
    expect(animate).not.toHaveBeenCalled();
    expect(viewport.scrollTop).toBe(100);

    viewport.scrollTop = 380;
    fireEvent.scroll(viewport);
    reduced = true;
    messages = [
      ...messages,
      {
        id: "reduced",
        sequence: 5,
        role: "assistant",
        content: "减少动态效果",
      },
    ];
    height = 540;
    mainConversationChanged();
    await screen.findByText("减少动态效果");
    expect(viewport.scrollTop).toBe(440);
    expect(animate).not.toHaveBeenCalled();

    reduced = false;
    hidden.mockReturnValue(true);
    visibility.mockReturnValue("hidden");
    fireEvent(document, new Event("visibilitychange"));
    hidden.mockReturnValue(false);
    visibility.mockReturnValue("visible");
    fireEvent(document, new Event("visibilitychange"));
    const queued = { id: "remote-input", content: "另一窗口的排队消息" };
    accepted = [queued];
    mainConversationChanged();
    const queuedBubble = (await screen.findByText(queued.content)).closest(
      "[data-chat-message-bubble]",
    );
    expect(animate.mock.contexts).toEqual([queuedBubble]);
    const promoted = {
      ...queued,
      sequence: 6,
      role: "user",
      content: "排队消息已确认",
    };
    accepted = undefined;
    messages = [...messages, promoted];
    mainConversationChanged();
    await screen.findByText(promoted.content);
    expect(animate.mock.contexts).toEqual([queuedBubble]);
    animate.mockClear();

    const user = userEvent.setup();
    await user.type(
      screen.getByRole("textbox", { name: "输入消息" }),
      messageText,
    );
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    const sent = (await screen.findByText(messageText)).closest(
      "[data-chat-message-bubble]",
    );
    expect(animate.mock.contexts).toEqual([sent]);
    expect(animate).toHaveBeenCalledWith(
      [
        expect.objectContaining({ transformOrigin: "right bottom" }),
        expect.objectContaining({ transformOrigin: "right bottom" }),
        expect.objectContaining({ transformOrigin: "right bottom" }),
      ],
      expect.objectContaining({ duration: 220 }),
    );
    await waitFor(() => expect(posted).toBeDefined());
    if (!posted) throw new Error("缺少已提交的主会话消息");
    const directReply = {
      id: "direct-reply",
      sequence: 8,
      role: "assistant",
      content: "发送回执对账先读到的回复",
      replyToMessageId: posted.id,
    };
    messages = [...messages, posted, directReply];
    allowReceipt.resolve(undefined);
    const directBubble = (await screen.findByText(directReply.content)).closest(
      "[data-chat-message-bubble]",
    );
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expect(
      screen.getByText(messageText).closest("[data-chat-message-bubble]"),
    ).toBe(sent);
    expect(animate.mock.contexts).toEqual([sent, directBubble]);
    const version = view.client.getQueryState(queryKey)?.dataUpdateCount ?? 0;
    mainConversationChanged();
    await waitFor(() =>
      expect(
        view.client.getQueryState(queryKey)?.dataUpdateCount,
      ).toBeGreaterThan(version),
    );
    expect(animate.mock.contexts).toEqual([sent, directBubble]);
  } finally {
    allowEarlier.resolve(undefined);
    allowReceipt.resolve(undefined);
    view.unmount();
    globalThis.ResizeObserver = originalResizeObserver;
    bounds.mockRestore();
    hidden.mockRestore();
    visibility.mockRestore();
    window.matchMedia = media;
    root.style.removeProperty("--duration-layout");
    root.style.removeProperty("--duration-standard");
    if (previous)
      Object.defineProperty(HTMLElement.prototype, "animate", previous);
    else Reflect.deleteProperty(HTMLElement.prototype, "animate");
  }
});

async function sendFirstMessage() {
  const { client, container } = mountMainConversation();
  const column = container.querySelector<HTMLElement>(
    "[data-chat-message-column]",
  );
  if (!column) throw new Error("缺少主会话消息区");
  const editor = screen.getByRole("textbox", { name: "输入消息" });
  const button = screen.getByRole("button", { name: "发送消息" });
  const user = userEvent.setup();
  await user.type(editor, messageText);
  await waitFor(() => expect(button).toBeEnabled());
  expect(within(column).queryByText(messageText)).toBeNull();
  await user.click(button);
  return { client, timeline: within(column), editor };
}

function expectSingleMessage(timeline: ReturnType<typeof within>) {
  const matches = timeline.queryAllByText(messageText);
  expect(matches).toHaveLength(1);
  const bubble = matches[0]?.closest(
    "[data-role=user] [data-chat-message-bubble]",
  );
  if (!bubble) throw new Error("正文没有出现在用户气泡内");
  expect(bubble).toBeVisible();
  return bubble;
}

it("主会话历史读取暂时失败时仍能提交新消息", async () => {
  let sent: ReturnType<typeof committedInput> | undefined;
  server.use(
    http.get(path, () =>
      sent
        ? HttpResponse.json({ ...emptyTimeline, messages: [sent] })
        : HttpResponse.json({ message: "Unavailable" }, { status: 503 }),
    ),
    http.post(`${path}/messages`, async ({ request }) => {
      const body =
        (await request.json()) as SendMainConversationMessageData["body"];
      sent = committedInput(body.submissionId);
      return HttpResponse.json({ message: sent });
    }),
  );
  const view = mountMainConversation();
  const user = userEvent.setup();
  await screen.findByRole("button", { name: "重试" });
  await user.type(
    screen.getByRole("textbox", { name: "输入消息" }),
    messageText,
  );
  const send = screen.getByRole("button", { name: "发送消息" });
  expect(send).toBeEnabled();
  await user.click(send);
  await waitFor(() => expect(sent?.content).toBe(messageText));
  await waitFor(() =>
    expect(
      view.client.getQueryData(
        mainConversationOptions({ subjectType: "waker", subjectId }).queryKey,
      )?.pages[0]?.messages,
    ).toEqual([sent]),
  );
});

it("公开引用的来源摘要暂时不可用时仍能回复原消息", async () => {
  const quoted = {
    id: "quoted-work-result",
    conversationId,
    role: "assistant",
    sequence: 1,
    content: "独立工作的公开结论",
    sourceWakerId: subjectId,
    sourceChatId: workChatId,
  };
  const sourceRead = vi.fn();
  const post = vi.fn();
  server.use(
    http.get(path, () =>
      HttpResponse.json({ ...emptyTimeline, messages: [quoted] }),
    ),
    http.get(`${path}/sources/${workChatId}/messages`, () => {
      sourceRead();
      return HttpResponse.json({ message: "Unavailable" }, { status: 503 });
    }),
    http.post(`${path}/messages`, async ({ request }) => {
      const body =
        (await request.json()) as SendMainConversationMessageData["body"];
      post(body);
      return HttpResponse.json({ message: committedInput(body.submissionId) });
    }),
  );
  mountMainConversation();
  const result = (await screen.findByText(quoted.content)).closest<HTMLElement>(
    "[data-message-id]",
  );
  if (!result) throw new Error("缺少公开结论");
  const user = userEvent.setup();
  await user.click(within(result).getByRole("button", { name: "回复" }));
  await waitFor(() => expect(sourceRead).toHaveBeenCalledOnce());
  await user.type(
    screen.getByRole("textbox", { name: "输入消息" }),
    messageText,
  );
  const send = screen.getByRole("button", { name: "发送消息" });
  expect(send).toBeEnabled();
  await user.click(send);
  await waitFor(() =>
    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({ replyToMessageId: quoted.id }),
    ),
  );
});

it.each([
  { subjectType: "waker" as const, selectedId: undefined },
  { subjectType: "team" as const, selectedId: conversationId },
])(
  "在 $subjectType 原会话的直答记录引用追问，并等待公开答复",
  async ({ subjectType, selectedId }) => {
    const route = `${origin}/api/v1/main-conversations/${subjectType}/${subjectId}`;
    const mount = (search: string) =>
      mountMainConversation(
        search,
        (client) => {
          if (subjectType === "team")
            client.setQueryData(
              getChannelQueryKey({ path: { channelId: subjectId } }),
              {
                channel: { id: subjectId, leadWakerId: subjectId },
                members: [
                  {
                    waker: profile,
                    runtimeId: "codex",
                    model: "gpt-5",
                    permissionLevel: "auto",
                  },
                ],
              },
            );
        },
        subjectType,
        selectedId,
      );
    const original = {
      id: "question",
      sequence: 1,
      role: "user",
      content: "上次讨论了什么？",
    };
    const answer = {
      id: "direct-answer",
      sequence: 2,
      role: "assistant",
      content: "上次讨论了发版安排。",
      replyToMessageId: original.id,
      sourceWakerId: subjectId,
    };
    const unrelated = {
      id: "unrelated",
      sequence: 3,
      role: "assistant",
      content: "一个独立话题",
    };
    const nextAuthor = subjectType === "team" ? "new-team-lead" : subjectId;
    let accepted:
      | NonNullable<GetMainConversationResponse["pendingInputs"]>[number]
      | undefined;
    let settled = false;
    server.use(
      http.get(`${origin}/api/v1/wakers/${nextAuthor}`, () =>
        HttpResponse.json(
          nextAuthor === subjectId
            ? profile
            : { id: nextAuthor, name: "新的团队负责人" },
        ),
      ),
      http.get(route, ({ request }) => {
        const query = new URL(request.url).searchParams;
        if (query.get("conversationId") !== (selectedId ?? null))
          return HttpResponse.json({
            ...emptyTimeline,
            subjectType,
            messages: [unrelated],
          });
        const isDefault = query.get("defaultConversation") === "true";
        return HttpResponse.json({
          ...emptyTimeline,
          subjectType,
          pendingInputs: isDefault && accepted && !settled ? [accepted] : [],
          messages: [
            original,
            answer,
            ...(!isDefault ? [unrelated] : []),
            ...(accepted && settled
              ? [
                  ...(isDefault
                    ? [{ ...accepted, role: "user", sequence: 4 }]
                    : []),
                  {
                    id: "follow-up-answer",
                    sequence: 5,
                    role: "assistant",
                    content: "我们接着整理发版清单。",
                    replyToMessageId: accepted.id,
                    sourceWakerId: nextAuthor,
                  },
                ]
              : []),
          ],
        });
      }),
      http.post(`${route}/messages`, async ({ request }) => {
        expect(new URL(request.url).searchParams.get("conversationId")).toBe(
          selectedId ?? null,
        );
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        expect(body.replyToMessageId).toBe(answer.id);
        expect(body.defaultConversation).toBe(true);
        const input = committedInput(body.submissionId);
        accepted = {
          id: input.id,
          replyToMessageId: body.replyToMessageId,
          content: input.content,
          createdAt: input.createdAt,
        };
        return HttpResponse.json({ queuedInput: accepted });
      }),
    );
    const search = `?record=${answer.id}`;
    const view = mount(search);
    const record = within(
      await screen.findByRole("region", { name: "默认会话" }),
    );
    const answerRow = (
      await record.findByText(answer.content)
    ).closest<HTMLElement>("[data-message-id]");
    if (!answerRow) throw new Error("缺少默认会话原答复");
    expect(answerRow).toBeVisible();
    expect(record.queryByText(unrelated.content)).toBeNull();
    const editor = record.getByRole("textbox", { name: "输入消息" });
    const user = userEvent.setup();
    await user.click(within(answerRow).getByRole("button", { name: "回复" }));
    await user.type(editor, messageText);
    const send = record.getByRole("button", { name: "发送消息" });
    await waitFor(() => expect(send).toBeEnabled());
    await user.click(send);
    await waitFor(() => expect(accepted).toBeDefined());
    await waitFor(() => expect(view.client.isMutating()).toBe(0));
    expectSingleMessage(record);
    expect(record.getByText("正在等待回复")).toBeVisible();
    view.unmount();

    mount(search);
    const reopened = within(
      await screen.findByRole("region", { name: "默认会话" }),
    );
    expect(await reopened.findByText("正在等待回复")).toBeVisible();
    expectSingleMessage(reopened);
    settled = true;
    mainConversationChanged(subjectType);
    expect(await reopened.findByText("我们接着整理发版清单。")).toBeVisible();
    expectSingleMessage(reopened);
    expect(reopened.queryByText("正在等待回复")).toBeNull();
    expect(reopened.queryByText(unrelated.content)).toBeNull();
  },
);

it("独立团队工作记录读取并续发同一会话", async () => {
  const teamPath = `${origin}/api/v1/main-conversations/team/${subjectId}`;
  const sourcePath = `${teamPath}/sources/${workChatId}/messages`;
  const sent = vi.fn();
  server.use(
    http.get(teamPath, () =>
      HttpResponse.json({ ...emptyTimeline, subjectType: "team" }),
    ),
    http.get(sourcePath, ({ request }) => {
      if (
        new URL(request.url).searchParams.get("conversationId") !==
        conversationId
      )
        return HttpResponse.json({ message: "ChatNotFound" }, { status: 404 });
      return HttpResponse.json({
        chat: { id: workChatId, wakerId: subjectId },
        resources: [
          {
            id: "original-source-input",
            role: "user",
            content: "独立工作上下文",
            createdSequence: 1,
          },
        ],
      });
    }),
    http.post(sourcePath, async ({ request }) => {
      const body = await request.json();
      sent(new URL(request.url).searchParams.get("conversationId"), body);
      return HttpResponse.json({ executionId: "source-execution" });
    }),
  );
  mountMainConversation(
    `?source=${workChatId}`,
    (client) => {
      client.setQueryData(
        getChannelQueryKey({ path: { channelId: subjectId } }),
        {
          channel: { id: subjectId, leadWakerId: subjectId },
          members: [
            {
              waker: profile,
              runtimeId: "codex",
              model: "gpt-5",
              permissionLevel: "auto",
            },
          ],
        },
      );
    },
    "team",
    conversationId,
  );
  expect(await screen.findByText("独立工作上下文")).toBeVisible();
  const user = userEvent.setup();
  await user.type(
    await screen.findByRole("textbox", { name: "输入消息" }),
    messageText,
  );
  const send = screen.getByRole("button", { name: "发送消息" });
  await waitFor(() => expect(send).toBeEnabled());
  await user.click(send);
  await waitFor(() =>
    expect(sent).toHaveBeenCalledWith(
      conversationId,
      expect.objectContaining({ text: messageText }),
    ),
  );
});

it.each(["main", "source"])(
  "在 %s 接纳同一工作的新交办，重新打开后恢复并由真实消息接管",
  async (viewName) => {
    const sourcePath = path + "/sources/" + workChatId + "/messages";
    const search = viewName === "source" ? "?source=" + workChatId : "";
    const sourceMessageId = "native-queued-user";
    const sourceChat = { id: workChatId, wakerId: subjectId };
    let phase: "running" | "queued" | "handoff" = "running";
    const allowHistory = deferred();
    let original: ReturnType<typeof committedInput> | undefined;
    const queuedInput = () =>
      original && {
        id: original.id,
        workChatId,
        sourceMessageId,
        content: messageText,
        createdAt: 1795650000,
      };
    server.use(
      http.get(path, async () => {
        if (phase === "queued") await allowHistory.promise;
        return HttpResponse.json({
          ...emptyTimeline,
          messages: phase === "handoff" && original ? [original] : [],
          pendingInputs:
            phase === "queued" || phase === "handoff" ? [queuedInput()] : [],
        });
      }),
      http.get(sourcePath, () =>
        HttpResponse.json({
          chat: {
            ...sourceChat,
            activeExecutionId: phase === "handoff" ? "" : "running-work",
          },
          resources:
            phase === "handoff"
              ? [
                  {
                    id: sourceMessageId,
                    role: "user",
                    content: messageText,
                    createdSequence: 1,
                  },
                ]
              : [],
        }),
      ),
      http.post(
        viewName === "source" ? sourcePath : path + "/messages",
        async ({ request }) => {
          const body =
            (await request.json()) as SendMainConversationMessageData["body"];
          original = committedInput(body.submissionId);
          phase = "queued";
          return HttpResponse.json({ queuedInput: queuedInput() });
        },
      ),
    );
    const visibleInputs = () =>
      screen
        .queryAllByText(messageText)
        .filter((node) => !isInaccessible(node));
    const visibleUserRow = () =>
      visibleInputs()[0]?.closest<HTMLElement>("[data-role=user]");
    const view = mountMainConversation(search);
    try {
      const editor = await screen.findByRole("textbox", { name: "输入消息" });
      const user = userEvent.setup();
      await user.type(editor, messageText);
      const send = screen.getByRole("button", { name: "发送消息" });
      expect(send).toBeEnabled();
      await user.click(send);
      await waitFor(() => expect(phase).toBe("queued"));
      await waitFor(() => expect(view.client.isMutating()).toBe(0));
      await waitFor(() => expect(visibleInputs()).toHaveLength(1));
      expect(screen.queryByText("正在等待回复")).toBeNull();
      expect(visibleUserRow()).toHaveAttribute(
        "data-message-id",
        viewName === "source" ? sourceMessageId : original?.id,
      );
    } finally {
      allowHistory.resolve(undefined);
      view.unmount();
    }

    const reopened = mountMainConversation(search);
    try {
      await waitFor(() => expect(visibleInputs()).toHaveLength(1));
      phase = "handoff";
      mainConversationChanged();
      const subject = { subjectType: "waker", subjectId } as const;
      await waitFor(() => {
        if (viewName === "source") {
          const { queryKey } = sourceHistoryOptions(subject, workChatId);
          expect(
            reopened.client.getQueryData(queryKey)?.pages[0]?.resources,
          ).toEqual([expect.objectContaining({ id: sourceMessageId })]);
        } else {
          const { queryKey } = mainConversationOptions(subject);
          expect(
            reopened.client.getQueryData(queryKey)?.pages[0]?.messages,
          ).toEqual([expect.objectContaining({ id: original?.id })]);
        }
      });
      expect(visibleInputs()).toHaveLength(1);
      expect(visibleUserRow()).toHaveAttribute(
        "data-message-id",
        viewName === "source" ? sourceMessageId : original?.id,
      );
    } finally {
      reopened.unmount();
    }
  },
);

it("主会话接纳无工作来源的澄清，用户可引用澄清继续发送", async () => {
  const input = "帮我核对项目的交付结果";
  const followUp = "核对项目 A";
  const clarification = "你想核对哪个项目的交付结果？";
  const replyId = "d".repeat(32);
  const send = vi.fn();
  const messages: NonNullable<GetMainConversationResponse["messages"]> = [];
  server.use(
    http.get(path, () => HttpResponse.json({ ...emptyTimeline, messages })),
    http.get(path + "/reading", () =>
      HttpResponse.json({ conversationId, complete: true }),
    ),
    http.post(path + "/messages", async ({ request }) => {
      const body =
        (await request.json()) as SendMainConversationMessageData["body"];
      const content = body.message?.text;
      if (!content) throw new Error("缺少公开输入正文");
      send(body);
      const first = messages.length === 0;
      const message = {
        ...committedInput(body.submissionId),
        content,
        sequence: messages.length + 1,
        sourceChatId: "",
        replyToMessageId: body.replyToMessageId,
      };
      messages.push(message);
      if (first)
        messages.push({
          id: replyId,
          conversationId,
          sequence: 2,
          role: "assistant",
          content: clarification,
          sourceChatId: "",
          sourceWakerId: subjectId,
          replyToMessageId: message.id,
          readable: true,
        });
      return HttpResponse.json({
        message,
        executionId: "",
      } satisfies SendMainConversationMessageResponse);
    }),
  );
  const { client } = mountMainConversation();
  const user = userEvent.setup();
  const editor = screen.getByRole("textbox", { name: "输入消息" });
  const button = screen.getByRole("button", { name: "发送消息" });
  await user.type(editor, input);
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);

  const answer = await screen.findByText(clarification);
  const answerRow = answer.closest<HTMLElement>("[data-message-id]");
  if (!answerRow) throw new Error("缺少伙伴澄清消息");
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(screen.getByText(input)).toBeVisible();
  expect(screen.queryByText("正在等待回复")).toBeNull();
  expect(
    within(answerRow).queryByRole("button", { name: "打开会话" }),
  ).toBeNull();
  const actions = within(answerRow);
  expect(actions.getByRole("button", { name: "复制消息" })).toBeVisible();
  await user.click(actions.getByRole("button", { name: "更多操作" }));
  const menu = within(await screen.findByRole("menu"));
  expect(menu.queryByRole("menuitem", { name: "复制消息" })).toBeNull();
  expect(menu.getByRole("menuitem", { name: "打开会话" })).toBeVisible();
  await user.keyboard("{Escape}");
  await user.click(within(answerRow).getByRole("button", { name: "回复" }));
  await user.type(editor, followUp);
  await waitFor(() => expect(button).toBeEnabled());
  await user.click(button);
  await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
  expect(send.mock.calls[1]?.[0]).toMatchObject({
    replyToMessageId: replyId,
    message: { text: followUp },
  });
  expect(
    await screen.findByText(followUp, { selector: "[data-message-id] p" }),
  ).toBeVisible();
});

it("只将聚焦窗口中已经呈现的主会话公开正文标为已读", async () => {
  const own = {
    id: "own",
    sequence: 1,
    role: "user",
    content: "用户自己的提问",
    sourceChatId: workChatId,
  };
  const first = {
    id: "first-report",
    sequence: 2,
    role: "assistant",
    content: "第一条可读公开回报",
    readable: true,
  };
  const next = {
    id: "next-report",
    sequence: 3,
    role: "assistant",
    content: "下一条可读公开回报",
    readable: true,
  };
  const write = vi.fn();
  const read = vi.fn();
  let messages = [own, first];
  let throughSequence = 0;
  let unreadGeneration = 4;
  let holdUnread = false;
  server.use(
    http.get(path, () =>
      HttpResponse.json({
        ...emptyTimeline,
        messages,
        activeWork: [
          {
            workChatId,
            executionId: "pending-run",
            sourceWakerId: subjectId,
            inputMessageId: own.id,
            hasPublicReply: true,
            waitingApproval: true,
          },
        ],
      }),
    ),
    http.get(path + "/sources/" + workChatId + "/messages", () =>
      HttpResponse.json({
        chat: {
          id: workChatId,
          wakerId: subjectId,
          activeExecutionId: "pending-run",
          pendingApprovals: [
            {
              approvalId: "approval",
              kind: "execute",
              message: "批准后继续后台工作",
              options: [{ id: "allow", name: "允许" }],
            },
          ],
        },
        resources: [],
      }),
    ),
    http.get(path + "/reading", () => {
      read();
      return HttpResponse.json({
        conversationId,
        throughSequence,
        unreadGeneration,
        holdUnread,
        latestReadableMessageID: messages.at(-1)?.id,
        complete: true,
        epoch: "test",
      });
    }),
    http.post(path + "/reading", async ({ request }) => {
      const body = (await request.json()) as { throughMessageID?: string };
      write(body);
      throughSequence = body.throughMessageID === first.id ? 2 : 3;
      return HttpResponse.json({});
    }),
  );
  const presentation = mockChatPresentation(false);
  const { focus, present } = presentation;
  const view = mountMainConversation();
  try {
    expect(await screen.findByText(first.content)).toBeVisible();
    const approval = await screen.findByRole("region", {
      name: "等待工具审批",
    });
    expect(approval).toBeVisible();
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    present(first.id);
    expect(write).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    act(() => window.dispatchEvent(new Event("focus")));
    await waitFor(() =>
      expect(write).toHaveBeenCalledExactlyOnceWith({
        intent: "automatic",
        observedUnreadGeneration: 4,
        throughMessageID: first.id,
      }),
    );
    present(own.id);
    expect(write).toHaveBeenCalledOnce();
    messages = [...messages, next];
    mainConversationChanged();
    expect(await screen.findByText(next.content)).toBeVisible();
    expect(write).toHaveBeenCalledOnce();

    const resource = { kind: "main_conversation", id: conversationId } as const;
    const observer = subscribe.mock.calls.find(
      ([topic, scope]) =>
        topic === "reading" &&
        scope.kind === resource.kind &&
        scope.id === resource.id,
    )?.[2];
    if (!observer) throw new Error("没有订阅读取状态");
    const { queryKey } = conversationReadingOptions({
      subjectType: "waker",
      subjectId,
    });
    unreadGeneration = 5;
    holdUnread = true;
    act(() =>
      observer.onEvent({
        protocolVersion: 1,
        epoch: "test",
        connectionId: "test",
        deliverySequence: 1,
        topic: "reading",
        type: "reading.changed",
        resource,
        eventId: "seen-in-other-window",
        payload: {},
      }),
    );
    await waitFor(() =>
      expect(view.client.getQueryData(queryKey)).toMatchObject({
        unreadGeneration: 5,
        holdUnread: true,
      }),
    );
    present(next.id);
    expect(write).toHaveBeenCalledOnce();

    unreadGeneration = 6;
    holdUnread = false;
    await act(async () => observer.onResync?.("delivery_gap"));
    await waitFor(() =>
      expect(view.client.getQueryData(queryKey)).toMatchObject({
        unreadGeneration: 6,
        holdUnread: false,
      }),
    );
    present(next.id);
    await waitFor(() =>
      expect(write).toHaveBeenLastCalledWith({
        intent: "automatic",
        observedUnreadGeneration: 6,
        throughMessageID: next.id,
      }),
    );
    expect(write).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("region", { name: "等待工具审批" })).toBeVisible();
  } finally {
    view.unmount();
    presentation.restore();
  }
});

it("从结果深链进入时先加载并定位原话，再确认可见的阅读边界", async () => {
  const older = {
    id: "pinned-result",
    sequence: 6,
    role: "assistant",
    content: "从看板选中的原回报",
    readable: true,
  };
  const latest = {
    id: "recent-result",
    sequence: 12,
    role: "assistant",
    content: "原回报仍在载入时最新的发言",
    readable: true,
  };
  const pageStarted = vi.fn();
  const releasePage = deferred();
  const write = vi.fn();
  server.use(
    http.get(path, async ({ request }) => {
      if (new URL(request.url).searchParams.has("beforeSequence")) {
        pageStarted();
        await releasePage.promise;
        return HttpResponse.json({ ...emptyTimeline, messages: [older] });
      }
      return HttpResponse.json({
        ...emptyTimeline,
        hasMore: true,
        nextBeforeSequence: latest.sequence,
        messages: [latest],
      });
    }),
    http.get(path + "/reading", () =>
      HttpResponse.json({
        conversationId,
        throughSequence: 1,
        unreadGeneration: 1,
        holdUnread: false,
        latestReadableMessageID: latest.id,
        complete: true,
      }),
    ),
    http.post(path + "/reading", async ({ request }) => {
      write(await request.json());
      return HttpResponse.json({});
    }),
  );
  const presentation = mockChatPresentation();
  const jump = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
  const view = mountMainConversation("?message=" + older.id);
  try {
    await screen.findByText(latest.content);
    await waitFor(() => expect(pageStarted).toHaveBeenCalledOnce());
    presentation.present(latest.id);
    expect(write).not.toHaveBeenCalled();
    releasePage.resolve(undefined);
    const content = await screen.findByText(older.content);
    await waitFor(() =>
      expect(jump.mock.contexts).toContain(
        content.closest("[data-message-id]"),
      ),
    );
    await waitFor(() => {
      presentation.present(older.id);
      expect(write).toHaveBeenCalledExactlyOnceWith({
        intent: "automatic",
        observedUnreadGeneration: 1,
        throughMessageID: older.id,
      });
    });
  } finally {
    releasePage.resolve(undefined);
    view.unmount();
    jump.mockRestore();
    presentation.restore();
  }
});

it.each(["main", "source"])(
  "%s 的执行失败只显示在 Composer，等再次发送被接纳后清除",
  async (view) => {
    const atSource = view === "source";
    const release = deferred();
    const sent = vi.fn();
    const failed = {
      id: "failed-public-input",
      role: "user",
      conversationId,
      sequence: 2,
      sourceChatId: workChatId,
      content: "原交办仍保留",
      failureCode: "RuntimeQuotaExhausted",
    };
    server.use(
      http.get(path, () =>
        HttpResponse.json({
          ...emptyTimeline,
          messages: [
            {
              ...failed,
              sequence: 1,
              id: "earlier-failure",
              content: "上一次交办",
            },
            failed,
          ],
        }),
      ),
      http.get(path + "/sources/" + workChatId + "/messages", () =>
        HttpResponse.json({
          chat: { id: workChatId, wakerId: subjectId },
          resources: [
            {
              id: "earlier-source-failure",
              role: "assistant",
              status: "failed",
              errorCode: "RuntimeQuotaExhausted",
              createdSequence: 1,
            },
            {
              id: "source-input",
              role: "user",
              content: failed.content,
              createdSequence: 2,
            },
            {
              id: "latest-source-failure",
              role: "assistant",
              status: "failed",
              errorCode: "RuntimeQuotaExhausted",
              createdSequence: 3,
            },
          ],
        }),
      ),
      http.post(
        (atSource ? path + "/sources/" + workChatId : path) + "/messages",
        async ({ request }) => {
          const { submissionId } =
            (await request.json()) as SendMainConversationMessageData["body"];
          sent();
          await release.promise;
          return HttpResponse.json(
            atSource
              ? { execution: { id: "accepted-source" } }
              : { message: { ...committedInput(submissionId), sequence: 3 } },
          );
        },
      ),
    );
    const { client } = mountMainConversation(
      atSource ? "?source=" + workChatId : "",
    );
    try {
      const original = (await screen.findAllByText(failed.content)).find(
        (node) => !node.closest("[hidden]"),
      );
      expect(original).toBeVisible();
      const timeline = original?.closest("[data-chat-scroll-viewport]");
      expect(timeline).toBeInTheDocument();
      const editor = await screen.findByRole("textbox", { name: "输入消息" });
      const reason =
        "当前账号的模型额度已用尽。请等额度恢复，或在模型菜单中切换到仍有额度的账号再试。";
      const warning = await screen.findByRole("alert");
      expect(warning).toHaveTextContent(reason);
      expect(editor.closest("[data-chat-composer-frame]")).toContainElement(
        warning,
      );
      expect(timeline).not.toHaveTextContent("执行失败");
      expect(timeline).not.toHaveTextContent(reason);
      expect(
        timeline?.querySelector('[data-message-id="earlier-source-failure"]'),
      ).toBeNull();
      expect(
        timeline?.querySelector('[data-message-id="latest-source-failure"]'),
      ).toBeNull();

      const user = userEvent.setup();
      await user.type(editor, messageText);
      await user.click(screen.getByRole("button", { name: "发送消息" }));
      await waitFor(() => expect(sent).toHaveBeenCalledOnce());
      expect(warning).toBeVisible();
      release.resolve(undefined);
      await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expect(original).toBeVisible();
    } finally {
      release.resolve(undefined);
    }
  },
);

it("工作记录在输入框顶栏显示最新执行失败，关闭后保留草稿", async () => {
  server.use(
    http.get(path + "/sources/" + workChatId + "/messages", () =>
      HttpResponse.json({
        chat: { id: workChatId, wakerId: subjectId },
        resources: [
          {
            id: "failed-answer",
            executionId: "failed-source-run",
            role: "assistant",
            status: "failed",
            errorCode: "RuntimeExecutionFailed",
            displayParts: [{ type: "text", text: "已经生成的答复" }],
          },
        ],
      }),
    ),
  );
  mountMainConversation("?source=" + workChatId);

  const answer = await screen.findByText("已经生成的答复");
  const editor = await screen.findByRole("textbox", { name: "输入消息" });
  const error = screen.getByText(
    "智能体未完成这轮处理。请先查看这轮是否已有回复或执行结果，确认后再决定是否重试。",
  );
  const frame = editor.closest("[data-chat-composer-frame]");
  expect(frame).not.toBeNull();
  expect(frame).toContainElement(error);
  expect(error.closest("[data-chat-composer-context-bar]")).toHaveClass(
    "bg-status-danger-surface",
  );
  expect(frame?.querySelector(".ui-ccc__foot")).toBeNull();
  expect(screen.queryByRole("button", { name: "连接应用" })).toBeNull();
  expect(answer.closest("[data-chat-scroll-viewport]")).not.toContainElement(
    error,
  );

  const user = userEvent.setup();
  await user.type(editor, "下一条草稿");
  await user.click(screen.getByRole("button", { name: "关闭错误提示" }));
  expect(
    screen.queryByText(
      "智能体未完成这轮处理。请先查看这轮是否已有回复或执行结果，确认后再决定是否重试。",
    ),
  ).toBeNull();
  expect(screen.getByRole("textbox", { name: "输入消息" })).toBe(editor);
  expect(editor).toHaveTextContent("下一条草稿");
  expect(screen.getByRole("button", { name: "连接应用" })).toBeVisible();
});

it("工作记录里的发布回放不会推进公开主会话的阅读边界", async () => {
  const read = vi.fn();
  server.use(
    http.get(path, () =>
      HttpResponse.json({
        ...emptyTimeline,
        messages: [
          {
            id: "public-result",
            sequence: 2,
            role: "assistant",
            content: "未在公开主会话中阅读的发言",
            readable: true,
          },
        ],
      }),
    ),
    http.get(path + "/sources/" + workChatId + "/messages", () =>
      HttpResponse.json({
        chat: { id: workChatId, wakerId: subjectId },
        resources: [
          {
            id: "work-result",
            executionId: "result-run",
            role: "assistant",
            status: "completed",
            displayParts: [{ type: "reasoning", text: "工作记录过程" }],
          },
        ],
        publishedMessages: [
          {
            id: "public-result",
            executionId: "result-run",
            content: "未在公开主会话中阅读的发言",
          },
        ],
      }),
    ),
    http.all(path + "/reading", () => {
      read();
      return HttpResponse.json({});
    }),
  );
  const presentation = mockChatPresentation();
  const view = mountMainConversation("?source=" + workChatId);
  try {
    await waitFor(() =>
      expect(
        screen
          .getAllByText("未在公开主会话中阅读的发言")
          .filter((node) => !node.closest("[hidden]")),
      ).toHaveLength(1),
    );
    presentation.present("work-result");
    presentation.present("public-result");
    expect(read).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    presentation.restore();
  }
});

it("已显示的交办被另一窗口删除后，发送回执不会将它重新补到主会话", async () => {
  let snapshot: GetMainConversationResponse = emptyTimeline;
  server.use(
    http.get(path, () => HttpResponse.json(snapshot)),
    http.post(`${path}/messages`, async ({ request }) => {
      const body =
        (await request.json()) as SendMainConversationMessageData["body"];
      const message = committedInput(body.submissionId);
      snapshot = { ...emptyTimeline, messages: [message] };
      return HttpResponse.json({ message, executionId: message.id });
    }),
  );

  const { client, timeline } = await sendFirstMessage();
  await waitFor(() => expect(client.isMutating()).toBe(0));
  expect(timeline.getByText(messageText)).toBeVisible();
  snapshot = emptyTimeline;
  mainConversationChanged();
  await waitFor(() => expect(timeline.queryByText(messageText)).toBeNull());
});

it("另一窗口在发送回执到达前删除已呈现的交办时不会恢复临时气泡", async () => {
  let snapshot: GetMainConversationResponse = emptyTimeline;
  const submitted = deferred<ReturnType<typeof committedInput>>();
  const release = deferred();
  server.use(
    http.get(path, () => HttpResponse.json(snapshot)),
    http.post(`${path}/messages`, async ({ request }) => {
      const { submissionId } =
        (await request.json()) as SendMainConversationMessageData["body"];
      const message = committedInput(submissionId);
      snapshot = { ...emptyTimeline, messages: [message] };
      submitted.resolve(message);
      await release.promise;
      return HttpResponse.json({ message, executionId: message.id });
    }),
  );
  try {
    const { client, timeline } = await sendFirstMessage();
    const message = await submitted.promise;
    mainConversationChanged();
    const queryKey = ["main-conversation", "waker", subjectId];
    const savedMessage = () =>
      client.getQueryData<{ pages: GetMainConversationResponse[] }>(queryKey)
        ?.pages[0]?.messages?.[0];
    await waitFor(() => expect(savedMessage()?.id).toBe(message.id));
    expect(timeline.getByText(messageText)).toBeVisible();

    snapshot = emptyTimeline;
    mainConversationChanged();
    await waitFor(() => expect(savedMessage()).toBeUndefined());
    await waitFor(() => expect(timeline.queryByText(messageText)).toBeNull());

    release.resolve(undefined);
    await waitFor(() => expect(client.isMutating()).toBe(0));
    expect(timeline.queryByText(messageText)).toBeNull();
  } finally {
    release.resolve(undefined);
  }
});

it.each([
  { chooseProject: true, expectedScope: { projectId: "team-project" } },
  { chooseProject: false, expectedScope: { useManagedWorkspace: true } },
])(
  "独立团队会话提交所选权限和工作范围 $expectedScope",
  async ({ chooseProject, expectedScope }) => {
    const teamPath = `${origin}/api/v1/main-conversations/team/${subjectId}`;
    const submit =
      vi.fn<(body: SendMainConversationMessageData["body"]) => void>();
    server.use(
      http.get(teamPath, () =>
        HttpResponse.json({ ...emptyTimeline, subjectType: "team" }),
      ),
      http.get(`${origin}/api/v1/projects`, () =>
        HttpResponse.json({
          resources: [
            {
              id: "team-project",
              name: "团队交付项目",
              available: true,
              sources: [{ path: "/tmp/team-project", available: true }],
            },
          ],
        }),
      ),
      http.post(`${teamPath}/messages`, async ({ request }) => {
        expect(new URL(request.url).searchParams.get("conversationId")).toBe(
          conversationId,
        );
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        submit(body);
        return HttpResponse.json({
          message: committedInput(body.submissionId),
        });
      }),
    );
    const view = mountMainConversation(
      "",
      (client) => {
        client.setQueryData(
          getChannelQueryKey({ path: { channelId: subjectId } }),
          {
            channel: { id: subjectId, leadWakerId: subjectId },
            members: [
              {
                waker: profile,
                runtimeId: "codex",
                model: "gpt-5",
                permissionLevel: "auto",
              },
            ],
          },
        );
      },
      "team",
      conversationId,
    );
    const user = userEvent.setup();
    const workspace = view.getByTestId("composer-workspace-control");
    expect(workspace).toHaveTextContent("默认");
    if (chooseProject) {
      await user.click(workspace);
      await user.click(
        await view.findByRole("option", { name: /团队交付项目/ }),
      );
      expect(workspace).toHaveTextContent("团队交付项目");
    }
    const permission = await view.findByRole("button", {
      name: "执行权限：自动审批",
    });
    if (chooseProject) {
      await user.click(permission);
      await user.click(screen.getByRole("option", { name: /完全访问/ }));
    } else {
      // 等待本次打开会话时 TipTap 完成首次自动聚焦，再从编辑器移到权限模式。
      await waitFor(() =>
        expect(view.getByRole("textbox", { name: "输入消息" })).toHaveFocus(),
      );
      permission.focus();
      await user.keyboard("{ArrowDown}");
      expect(
        await screen.findByRole("listbox", { name: "执行权限：自动审批" }),
      ).toHaveFocus();
      await user.keyboard("{End}{Enter}");
      expect(permission).toHaveFocus();
    }
    expect(permission.querySelector(".ui-ccc__approval-face")).toHaveAttribute(
      "data-morph",
    );
    expect(
      view.getByRole("button", { name: "执行权限：完全访问" }),
    ).toBeEnabled();
    await user.type(
      view.getByRole("textbox", { name: "输入消息" }),
      messageText,
    );
    await user.click(view.getByRole("button", { name: "发送消息" }));
    await waitFor(() =>
      expect(submit).toHaveBeenCalledWith(
        expect.objectContaining({
          ...expectedScope,
          message: expect.objectContaining({
            text: messageText,
            permissionLevel: "full-access",
          }),
        }),
      ),
    );
  },
);

it.each([
  { label: "团队主会话", selectedId: undefined },
  { label: "独立团队会话", selectedId: conversationId },
])(
  "$label 点名在草稿、待派发及历史中显示成员，并等待该成员回复",
  async ({ selectedId }) => {
    const subject = {
      subjectType: "team",
      subjectId,
      ...(selectedId ? { conversationId: selectedId } : {}),
    } as const;
    const teamPath = `${origin}/api/v1/main-conversations/team/${subjectId}`;
    const member = {
      id: "d".repeat(32),
      name: "lumi",
      avatar: "bloub:plush:cercle:neutre:8b5cf6",
    };
    const mount = () =>
      mountMainConversation(
        "",
        (client) => {
          seedChatComposerResources(client, member.id, member.name);
          client.setQueryData(
            getWakerQueryKey({ path: { wakerId: member.id } }),
            member,
          );
          client.setQueryData(
            getChannelQueryKey({ path: { channelId: subjectId } }),
            {
              channel: { id: subjectId, leadWakerId: subjectId },
              members: [profile, member].map((waker) => ({
                waker,
                runtimeId: "codex",
                model: "gpt-5",
              })),
            },
          );
        },
        "team",
        selectedId,
      );
    const submission = deferred<SendMainConversationMessageData["body"]>();
    const releaseReceipt = deferred();
    let snapshot: GetMainConversationResponse = {
      ...emptyTimeline,
      ...subject,
    };
    server.use(
      http.get(teamPath, ({ request }) => {
        expect(new URL(request.url).searchParams.get("conversationId")).toBe(
          selectedId ?? null,
        );
        return HttpResponse.json(snapshot);
      }),
      http.get(`${origin}/api/v1/projects`, () =>
        HttpResponse.json({ resources: [] }),
      ),
      http.post(`${teamPath}/messages`, async ({ request }) => {
        expect(new URL(request.url).searchParams.get("conversationId")).toBe(
          selectedId ?? null,
        );
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        submission.resolve(body);
        await releaseReceipt.promise;
        return HttpResponse.json({
          queuedInput: snapshot.pendingInputs?.[0],
        } satisfies SendMainConversationMessageResponse);
      }),
    );
    const expectMemberWaiting = async (view: ReturnType<typeof mount>) => {
      const waiting = await view.findByText("正在等待回复");
      if (selectedId) {
        const row = waiting.closest("[data-ui-message]");
        expect(row).toHaveTextContent(member.name);
        expect(row?.querySelector("[data-companion-avatar]")).toBeNull();
        expect(waiting.matches(".ui-tlc__shine, .ui-thinkc__shimmer")).toBe(
          true,
        );
        return;
      }
      expect(waiting).toHaveAttribute("data-running-shimmer", "true");
      expect(
        waiting
          .closest("[data-role=assistant]")
          ?.querySelector("[data-companion-avatar]"),
      ).toHaveAttribute("data-shape", "cercle");
    };
    const view = mount();
    const user = userEvent.setup();
    try {
      const editor = await view.findByRole("textbox", { name: "输入消息" });
      await user.type(editor, "@lumi");
      await user.click(await view.findByRole("option", { name: member.name }));
      const mention = editor.querySelector("[data-chat-composer-member]");
      expect(mention).toHaveTextContent(`@${member.name}`);
      expect(mention?.querySelector("svg")).toBeNull();
      await user.type(editor, messageText);
      await user.click(view.getByRole("button", { name: "发送消息" }));
      const body = await submission.promise;
      expect(body).toMatchObject({
        memberWakerId: member.id,
        message: { text: messageText },
      });
      const message = {
        ...committedInput(body.submissionId),
        memberWakerId: member.id,
      };
      const expectMention = async (view: ReturnType<typeof mount>) => {
        const bubble = (await view.findByText(messageText)).closest(
          "[data-chat-message-bubble]",
        );
        expect(bubble).toHaveTextContent(`@${member.name}`);
        expect(bubble?.querySelector("svg")).toBeNull();
      };
      await expectMention(view);
      await expectMemberWaiting(view);
      snapshot = {
        ...snapshot,
        pendingInputs: [
          {
            id: message.id,
            memberWakerId: member.id,
            fromMain: true,
            workChatId,
            sourceMessageId: "input",
            content: messageText,
            createdAt: message.createdAt,
          },
        ],
      };
      releaseReceipt.resolve(undefined);
      await waitFor(() => expect(view.client.isMutating()).toBe(0));
      await expectMention(view);
      await expectMemberWaiting(view);

      view.unmount();
      snapshot = {
        ...snapshot,
        pendingInputs: undefined,
        messages: [message],
        activeWork: [
          {
            workChatId,
            executionId: message.id,
            sourceWakerId: member.id,
            inputMessageId: message.id,
            hasPublicReply: false,
          },
        ],
      };
      const reopened = mount();
      await expectMention(reopened);
      await expectMemberWaiting(reopened);
    } finally {
      releaseReceipt.resolve(undefined);
    }
  },
);

it.each(["接纳回执先到", "活动事件先到", "活动先到且回执丢失"])(
  "主会话首条气泡即时出现，%s时回读保持单条消息",
  async (order) => {
    const submission = deferred<SendMainConversationMessageData["body"]>();
    const releaseReceipt = deferred();
    const readStarted = deferred();
    const releaseRead = deferred();
    let snapshot: GetMainConversationResponse | undefined;
    const receiptFirst = order === "接纳回执先到";
    let timeOut = receiptFirst;
    server.use(
      http.post(`${path}/messages`, async ({ request }) => {
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        submission.resolve(body);
        await releaseReceipt.promise;
        if (order === "活动先到且回执丢失")
          return HttpResponse.json({ message: "回执超时" }, { status: 504 });
        const message = committedInput(body.submissionId);
        return HttpResponse.json({
          message,
          executionId: message.id,
        } satisfies SendMainConversationMessageResponse);
      }),
      http.get(path, async () => {
        if (!snapshot) return HttpResponse.json(emptyTimeline);
        readStarted.resolve(undefined);
        await releaseRead.promise;
        if (timeOut) {
          timeOut = false;
          return HttpResponse.json(
            { message: "主会话回读超时" },
            { status: 504 },
          );
        }
        return HttpResponse.json(snapshot);
      }),
    );

    try {
      const { client, timeline } = await sendFirstMessage();
      const body = await submission.promise;
      expect(body).toMatchObject({
        submissionId: expect.any(String),
        message: { text: messageText },
      });
      await timeline.findByText(messageText);
      expectSingleMessage(timeline);
      const waiting = timeline.getByText("正在等待回复");
      expect(waiting).toBeVisible();
      await waitFor(() =>
        expect(
          waiting
            .closest("[data-role=assistant]")
            ?.querySelector("[data-companion-avatar]"),
        ).toHaveAttribute("data-shape", "nuage"),
      );
      expect(timeline.queryByRole("button", { name: "打开会话" })).toBeNull();

      const message = committedInput(body.submissionId);
      snapshot = {
        ...emptyTimeline,
        messages: [message],
        activeWork: [
          {
            workChatId,
            executionId: message.id,
            sourceWakerId: subjectId,
            inputMessageId: message.id,
            hasPublicReply: false,
          },
        ],
      };
      if (receiptFirst) releaseReceipt.resolve(undefined);
      else mainConversationChanged();
      await readStarted.promise;
      expectSingleMessage(timeline);
      expect(timeline.getByText("正在等待回复")).toBeVisible();

      releaseRead.resolve(undefined);
      if (receiptFirst) {
        await waitFor(() => expect(client.isMutating()).toBe(0));
        expectSingleMessage(timeline);
      }
      const user = userEvent.setup();
      const waitRow = (
        await timeline.findByText("正在等待回复", {}, { timeout: 3000 })
      ).closest<HTMLElement>("[data-role=assistant]");
      if (!waitRow) throw Error("缺少等待行");
      await user.click(
        await within(waitRow).findByRole(
          "button",
          { name: "更多操作" },
          { timeout: 3000 },
        ),
      );
      expect(screen.getByRole("menuitem", { name: "打开会话" })).toBeVisible();
      await user.keyboard("{Escape}");
      expect(
        timeline.getByText(messageText).closest("[data-message-id]"),
      ).toHaveAttribute("data-message-id", message.id);

      releaseReceipt.resolve(undefined);
      await waitFor(() => expect(client.isMutating()).toBe(0));
      expectSingleMessage(timeline);
      expect(timeline.getByText("正在等待回复")).toBeVisible();
      expect(screen.queryByRole("button", { name: "重试原发送" })).toBeNull();

      const firstReply = "交付结果已核对";
      snapshot = {
        ...snapshot,
        messages: [
          message,
          {
            id: "first-reply",
            sequence: 2,
            role: "assistant",
            content: firstReply,
            sourceChatId: workChatId,
            sourceWakerId: subjectId,
            replyToMessageId: message.id,
          },
        ],
      };
      mainConversationChanged();
      expect(await timeline.findByText(firstReply)).toBeVisible();
      expect(timeline.queryByText("正在等待回复")).toBeNull();
    } finally {
      releaseReceipt.resolve(undefined);
      releaseRead.resolve(undefined);
    }
  },
);

it.each([
  {
    scenario: "网络断开",
    failure: () => HttpResponse.error(),
    reason: "首条消息尚未确认，将使用原伙伴、模型和权限重试。",
  },
  {
    scenario: "API 给出公开原因",
    failure: () =>
      HttpResponse.json(
        { message: "服务器未能返回发送回执", messageSource: "public" },
        { status: 503 },
      ),
    reason: "服务器未能返回发送回执",
  },
  {
    scenario: "API 给出会话创建失败的稳定错误码",
    canEdit: true,
    failure: () =>
      HttpResponse.json(
        {
          key: "RuntimeSessionStartFailed",
          code: 50000000054,
          message: "internal worker endpoint",
        },
        { status: 500 },
      ),
    reason: "无法新建智能体会话，请重试",
  },
  {
    scenario: "API 仅含内部诊断",
    failure: () =>
      HttpResponse.json(
        { message: "internal worker endpoint" },
        { status: 503 },
      ),
    reason: "首条消息尚未确认，将使用原伙伴、模型和权限重试。",
  },
])(
  "主会话首发回执不明（$scenario）时显示原因并可原样重试",
  async ({ failure, reason, canEdit }) => {
    const inputs: SendMainConversationMessageData["body"][] = [];
    let message: ReturnType<typeof committedInput> | undefined;
    server.use(
      http.post(`${path}/messages`, async ({ request }) => {
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        inputs.push(body);
        if (inputs.length === 1) return failure();
        message = committedInput(body.submissionId);
        return HttpResponse.json({
          message,
          executionId: message.id,
        } satisfies SendMainConversationMessageResponse);
      }),
      http.get(path, () =>
        HttpResponse.json({
          ...emptyTimeline,
          messages: message ? [message] : [],
        }),
      ),
    );

    const { client, timeline } = await sendFirstMessage();
    const retry = await screen.findByRole("button", { name: "重试原发送" });
    const alert = retry.closest('[role="alert"]');
    expect(alert).toHaveTextContent(reason);
    expect(alert).not.toHaveTextContent("internal worker endpoint");
    expect(screen.getByText(reason)).toHaveClass("text-destructive");
    expect(alert?.closest("[data-chat-composer-context-bar]")).toHaveClass(
      "bg-status-danger-surface",
    );
    expect(retry).toHaveClass("ml-auto", "shrink-0");
    if (canEdit) {
      expect(screen.getByRole("button", { name: "返回编辑" })).toBeEnabled();
    } else {
      expect(screen.queryByRole("button", { name: "返回编辑" })).toBeNull();
    }
    await userEvent.click(retry);
    await waitFor(() => {
      expect(inputs).toHaveLength(2);
      expect(client.isMutating()).toBe(0);
      expect(screen.queryByRole("button", { name: "重试原发送" })).toBeNull();
    });
    expect(inputs[1]).toEqual(inputs[0]);
    expectSingleMessage(timeline);
  },
);

it("主会话重试原输入仍保留不明回执，用户可以发送另一条消息", async () => {
  const inputs: SendMainConversationMessageData["body"][] = [];
  server.use(
    http.post(`${path}/messages`, async ({ request }) => {
      inputs.push(
        (await request.json()) as SendMainConversationMessageData["body"],
      );
      if (inputs.length === 1) return HttpResponse.error();
      if (inputs.length === 2) {
        return HttpResponse.json(
          { key: "RuntimeSessionStartFailed" },
          { status: 500 },
        );
      }
      return HttpResponse.json(
        { message: "输入未通过本次校验", messageSource: "public" },
        { status: 400 },
      );
    }),
  );
  const { editor } = await sendFirstMessage();
  const retry = await screen.findByRole("button", { name: "重试原发送" });
  expect(screen.queryByRole("button", { name: "返回编辑" })).toBeNull();
  await userEvent.click(retry);
  expect(await screen.findByText("无法新建智能体会话，请重试")).toBeVisible();
  expect(screen.queryByRole("button", { name: "返回编辑" })).toBeNull();
  await userEvent.click(retry);
  const reason = await screen.findByText("输入未通过本次校验");
  expect(reason.closest('[role="alert"]')).toContainElement(retry);
  expect(screen.queryByRole("button", { name: "返回编辑" })).toBeNull();
  expect(editor).toHaveAttribute("contenteditable", "true");
  expect(inputs).toEqual([inputs[0], inputs[0], inputs[0]]);
  const nextMessage = "这是另一条交办";
  await userEvent.type(editor, nextMessage);
  await userEvent.click(screen.getByRole("button", { name: "发送消息" }));
  await waitFor(() => expect(inputs).toHaveLength(4));
  expect(inputs[3]?.message?.text).toBe(nextMessage);
  expect(inputs[3]?.submissionId).not.toBe(inputs[0]?.submissionId);
});

it("多个不明回执按原输入辨认并各自重试", async () => {
  const inputs: SendMainConversationMessageData["body"][] = [];
  server.use(
    http.post(`${path}/messages`, async ({ request }) => {
      inputs.push(
        (await request.json()) as SendMainConversationMessageData["body"],
      );
      return HttpResponse.json({}, { status: 504 });
    }),
  );
  const { editor } = await sendFirstMessage();
  await screen.findByRole("button", { name: "重试原发送" });
  const nextMessage = "复核另一份文档";
  const user = userEvent.setup();
  await user.type(editor, nextMessage);
  await user.click(screen.getByRole("button", { name: "发送消息" }));
  const first = await screen.findByRole("button", {
    name: `重试原发送 · ${messageText}`,
  });
  const second = screen.getByRole("button", {
    name: `重试原发送 · ${nextMessage}`,
  });
  expect(first.closest('[role="alert"]')).toHaveTextContent(messageText);
  expect(second.closest('[role="alert"]')).toHaveTextContent(nextMessage);
  await user.click(second);
  await waitFor(() => expect(inputs).toHaveLength(3));
  expect(inputs[2]).toEqual(inputs[1]);
  expect(inputs[2]?.submissionId).not.toBe(inputs[0]?.submissionId);
});

it.each([true, false])(
  "公开回执晚于 POST 失败时按同一提交接管（已知会话 %s）",
  async (opened) => {
    const posted = deferred<SendMainConversationMessageData["body"]>();
    const send = vi.fn();
    const observed: { publication?: ReturnType<typeof committedInput> } = {};
    server.use(
      http.post(`${path}/messages`, async ({ request }) => {
        const body =
          (await request.json()) as SendMainConversationMessageData["body"];
        send(body);
        posted.resolve(body);
        return HttpResponse.json({}, { status: 504 });
      }),
      http.get(path, () =>
        opened || observed.publication
          ? HttpResponse.json({
              ...emptyTimeline,
              messages: observed.publication ? [observed.publication] : [],
            })
          : HttpResponse.json({}, { status: 503 }),
      ),
    );
    const { timeline, editor } = await sendFirstMessage();
    await screen.findByRole("button", { name: "重试原发送" });
    const publication = committedInput((await posted.promise).submissionId);
    observed.publication = publication;
    mainConversationChanged();
    expect(
      (await timeline.findByText(messageText)).closest("[data-message-id]"),
    ).toHaveAttribute("data-message-id", publication.id);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "重试原发送" })).toBeNull(),
    );
    expect(editor).toHaveAttribute("contenteditable", "true");
    expect(send).toHaveBeenCalledTimes(1);
  },
);

it.each([false, true])(
  "从深链打开工作记录时，确认晚到输入并清除原重试（仍在排队 %s）",
  async (queued) => {
    const sourcePath = `${path}/sources/${workChatId}/messages`;
    const posted = deferred<SendMainConversationMessageData["body"]>();
    const observed: { submissionId?: string } = {};
    const publicRead = vi.fn();
    server.use(
      http.get(path, () => {
        publicRead();
        return HttpResponse.json(emptyTimeline);
      }),
      http.post(sourcePath, async ({ request }) => {
        posted.resolve(
          (await request.json()) as SendMainConversationMessageData["body"],
        );
        return HttpResponse.json({}, { status: 504 });
      }),
      http.get(sourcePath, () =>
        HttpResponse.json({
          chat: {
            id: workChatId,
            wakerId: subjectId,
            lastRuntimeId: "codex",
            lastAccountId: "system",
            lastModel: "gpt-5",
          },
          conversationId,
          privateContinuation: true,
          pendingInputs:
            observed.submissionId && queued
              ? [
                  {
                    ...committedInput(observed.submissionId),
                    privateSource: true,
                    workChatId,
                  },
                ]
              : [],
          resources:
            observed.submissionId && !queued
              ? [
                  {
                    id: "source-user",
                    role: "user",
                    content: messageText,
                    submissionId: observed.submissionId,
                  },
                ]
              : [],
        }),
      ),
    );
    mountMainConversation(`?source=${workChatId}`);
    const user = userEvent.setup();
    const editor = await screen.findByRole("textbox", { name: "输入消息" });
    await user.type(editor, messageText);
    await user.click(screen.getByRole("button", { name: "发送消息" }));
    await screen.findByRole("button", { name: "重试原发送" });
    observed.submissionId = (await posted.promise).submissionId;
    mainConversationChanged();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "重试原发送" })).toBeNull(),
    );
    expect(editor).toHaveAttribute("contenteditable", "true");
    expect(publicRead).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "工作记录明确拒绝后保留原草稿或当前的新草稿（新草稿 %s）",
  async (hasNewDraft) => {
    const sourcePath = `${path}/sources/${workChatId}/messages`;
    const posted = deferred();
    const reject = deferred();
    server.use(
      http.get(sourcePath, () =>
        HttpResponse.json({
          chat: {
            id: workChatId,
            wakerId: subjectId,
            lastRuntimeId: "codex",
            lastAccountId: "system",
            lastModel: "gpt-5",
          },
          privateContinuation: true,
          resources: [],
        }),
      ),
      http.post(sourcePath, async () => {
        posted.resolve(undefined);
        await reject.promise;
        return HttpResponse.json(
          {
            key: "BadRequest",
            message: "来源输入被拒绝",
            messageSource: "public",
          },
          { status: 400 },
        );
      }),
    );
    const address = `/chat/main/waker/${subjectId}`;
    const sourceAddress = `${address}?source=${workChatId}`;
    let navigate!: NavigateFunction;
    const { client } = mountMainConversation(
      `?source=${workChatId}`,
      undefined,
      "waker",
      undefined,
      (value) => {
        navigate = value;
      },
    );
    const user = userEvent.setup();
    try {
      const editor = await screen.findByRole("textbox", { name: "输入消息" });
      await user.type(editor, messageText);
      const send = screen.getByRole("button", { name: "发送消息" });
      await waitFor(() => expect(send).toBeEnabled());
      await user.click(send);
      await posted.promise;
      act(() => {
        void navigate(address);
      });
      await waitFor(() => expect(editor).not.toBeInTheDocument());
      if (hasNewDraft) {
        // 先结束不明回执以外的请求，再返回主动编辑另一份草稿。
        act(() => {
          void navigate(sourceAddress);
        });
        expect(
          await screen.findByRole("textbox", { name: "输入消息" }),
        ).not.toBe(editor);
        const activeEditor = screen.getByRole("textbox", { name: "输入消息" });
        await user.type(activeEditor, "新的草稿");
        expect(activeEditor).toHaveTextContent("新的草稿");
      }
      reject.resolve(undefined);
      await waitFor(() => expect(client.isMutating()).toBe(0));
      if (!hasNewDraft)
        act(() => {
          void navigate(sourceAddress);
        });
      const reopened = await screen.findByRole("textbox", { name: "输入消息" });
      await waitFor(() =>
        expect(reopened).toHaveTextContent(
          hasNewDraft ? "新的草稿" : messageText,
        ),
      );
      if (hasNewDraft) {
        const edit = screen.getByRole("button", { name: "返回编辑" });
        expect(edit).toBeDisabled();
        await user.clear(reopened);
        await waitFor(() => expect(edit).toBeEnabled());
        await user.click(edit);
        await waitFor(() => expect(reopened).toHaveTextContent(messageText));
      }
    } finally {
      reject.resolve(undefined);
    }
  },
);

it("主会话首条消息被明确拒绝后显示原因、撤回气泡并恢复原草稿", async () => {
  const releaseReceipt = deferred();
  server.use(
    http.post(`${path}/messages`, async () => {
      await releaseReceipt.promise;
      return HttpResponse.json(
        {
          key: "BadRequest",
          code: 40000000001,
          message: "输入无效",
          messageSource: "public",
        },
        { status: 400 },
      );
    }),
  );
  try {
    const { timeline, editor } = await sendFirstMessage();
    await timeline.findByText(messageText);
    expectSingleMessage(timeline);
    expect(timeline.getByText("正在等待回复")).toBeVisible();
    releaseReceipt.resolve(undefined);
    await waitFor(() => {
      expect(timeline.queryByText(messageText)).toBeNull();
      expect(timeline.queryByText("正在等待回复")).toBeNull();
      expect(editor).toHaveTextContent(messageText);
    });
    const reason = await screen.findByText("输入无效");
    expect(reason.closest('[role="alert"]')).toBeVisible();
    expect(reason.closest("[data-chat-composer-context-bar]")).toHaveClass(
      "bg-status-danger-surface",
    );
    expect(screen.queryByRole("button", { name: "重试原发送" })).toBeNull();
  } finally {
    releaseReceipt.resolve(undefined);
  }
});
