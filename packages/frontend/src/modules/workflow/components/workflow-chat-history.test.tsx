import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import "@/shared/i18n";
import { client } from "@/shared/api/generated/client.gen";
import type {
  GlobalEventObserver,
  GlobalEventTopic,
} from "@/shared/api/global-events";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { listWorkflowChatHistoryQueryKey } from "../api/workflow-queries";
import { WorkflowChatHistory } from "./workflow-chat-history";

const listeners = vi.hoisted(
  () => new Map<GlobalEventTopic, GlobalEventObserver>(),
);
vi.mock("@/shared/api/global-events", () => ({
  registerCoreConnectionRecovery: () => () => {},
  subscribeGlobalEvents: (
    topic: GlobalEventTopic,
    _resource: unknown,
    observer: GlobalEventObserver,
  ) => {
    listeners.set(topic, observer);
    return () => listeners.delete(topic);
  },
}));

const origin = "http://workflow-chat-history.test";
const historyPath = `${origin}/api/v1/workflows/flow/chat-history`;
const server = setupServer();
beforeAll(() => {
  client.setConfig({ baseUrl: origin });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

it("展开三十条会话只读一个摘要，折叠后释放查询和实时消费", async () => {
  const historyKey = listWorkflowChatHistoryQueryKey({ path: { id: "flow" } });
  const reads = vi.fn();
  const chatReads = vi.fn();
  const items = Array.from({ length: 30 }, (_, index) => ({
    sessionId: `session-${index}`,
    chatId: `chat-${index}`,
    title: `会话 ${index}`,
    waiting: index === 0,
    runtimeId: "codex",
    modelId: "fixture-model",
  }));
  server.use(
    http.get(historyPath, () => {
      reads();
      return HttpResponse.json({ items });
    }),
    http.get(`${origin}/api/v1/chats/:chatId`, () => {
      chatReads();
      return HttpResponse.json({});
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onSelect = vi.fn();
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WorkflowChatHistory
          workflowId="flow"
          selectedId="session-0"
          onSelect={onSelect}
          onDeleted={vi.fn()}
          onDeletedRefresh={vi.fn()}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const row = await screen.findByRole("button", { name: "会话 29" });
  expect(row).toHaveAccessibleDescription("fixture-model");
  expect(screen.getByRole("img")).toHaveAttribute(
    "data-history-status",
    "waiting",
  );
  expect(reads).toHaveBeenCalledOnce();
  expect(chatReads).not.toHaveBeenCalled();
  const query = queryClient.getQueryCache().find({ queryKey: historyKey });
  expect(query?.getObserversCount()).toBe(1);
  await user.click(row);
  expect(onSelect).toHaveBeenCalledWith("session-29", "chat-29");

  const emit = (id: string) =>
    listeners.get("work-board")?.onEvent({
      protocolVersion: 1,
      epoch: "test",
      connectionId: "test",
      deliverySequence: 1,
      topic: "work-board",
      type: "work-board.changed",
      resource: { kind: "chat", id },
      eventId: id,
      payload: {},
    });
  items[1]!.title = "改名后的会话";
  act(() => {
    emit("an-unrelated-chat");
    emit("chat-1");
  });
  await screen.findByRole("button", { name: "改名后的会话" });
  expect(reads).toHaveBeenCalledTimes(2);
  const group = screen.getByRole("button", { name: "默认" });
  await user.click(group);
  expect(query?.getObserversCount()).toBe(0);
  expect(listeners.size).toBe(0);
  expect(screen.queryByRole("button", { name: "改名后的会话" })).toBeNull();
  act(() => emit("chat-1"));
  expect(reads).toHaveBeenCalledTimes(2);
  await user.click(group);
  await waitFor(() => expect(reads).toHaveBeenCalledTimes(3));
  expect(chatReads).not.toHaveBeenCalled();
});

it("重命名和删除使用行的真实聊天标识，并重新读取工作流摘要", async () => {
  const item = { sessionId: "session", chatId: "chat", title: "原会话" };
  let deleted = false;
  const rename = vi.fn();
  const onDeleted = vi.fn();
  const onDeletedRefresh = vi.fn(async () => {});
  server.use(
    http.get(historyPath, () =>
      HttpResponse.json({ items: deleted ? [] : [item] }),
    ),
    http.put(`${origin}/api/v1/chats/chat`, async ({ request }) => {
      const input = await request.json();
      rename(input);
      item.title = "改名后的会话";
      return HttpResponse.json({});
    }),
    http.delete(`${origin}/api/v1/chats/chat`, () => {
      deleted = true;
      return HttpResponse.json({});
    }),
  );
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const user = userEvent.setup();
  render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WorkflowChatHistory
          workflowId="flow"
          onSelect={vi.fn()}
          onDeleted={onDeleted}
          onDeletedRefresh={onDeletedRefresh}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const openMenu = async () =>
    user.click(await screen.findByRole("button", { name: /^会话“.*”操作$/ }));
  await openMenu();
  await user.click(screen.getByRole("menuitem", { name: "重命名" }));
  const input = screen.getByRole("textbox", { name: "对话标题" });
  await user.clear(input);
  await user.type(input, "改名后的会话");
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(rename).toHaveBeenCalledWith({ title: "改名后的会话" });
  expect(screen.getByRole("button", { name: "改名后的会话" })).toBeVisible();
  expect(onDeletedRefresh).not.toHaveBeenCalled();

  await openMenu();
  await user.click(screen.getByRole("menuitem", { name: "删除" }));
  await user.click(screen.getByRole("button", { name: "删除对话" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(onDeleted).toHaveBeenCalledWith("session", "chat");
  expect(onDeletedRefresh).toHaveBeenCalledOnce();
  expect(screen.queryByRole("button", { name: "改名后的会话" })).toBeNull();
});
