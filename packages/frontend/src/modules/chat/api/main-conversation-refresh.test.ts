import { InfiniteQueryObserver, QueryClient } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useChatHistoryWindow } from "../components/use-chat-history-window";
import {
  locatedMainConversationOptions,
  mainConversationOptions,
  refreshMainConversationHistory,
} from "./main-conversation";

it("定位页使用目标两端的游标，翻页保留最新时间线与其他授权窗口", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const subject = { subjectType: "team", subjectId: "team" } as const;
  const head = mainConversationOptions(subject);
  const headPage = { messages: [{ id: "recent", sequence: 2400 }] };
  client.setQueryData(head.queryKey, {
    pages: [headPage],
    pageParams: [undefined],
  });
  const options = locatedMainConversationOptions(subject, "reply", 0);
  const read = vi.fn();
  options.queryFn = async ({ pageParam }) => {
    read(pageParam);
    if ("aroundMessageId" in pageParam) {
      return {
        hasMore: true,
        nextBeforeSequence: 26,
        hasNewer: true,
        nextAfterSequence: 75,
      };
    }
    if ("afterSequence" in pageParam)
      return { hasMore: true, nextBeforeSequence: 76, hasNewer: false };
    return { hasMore: false, hasNewer: true, nextAfterSequence: 25 };
  };
  const observer = new InfiniteQueryObserver(client, {
    ...options,
    staleTime: Infinity,
  });
  const dispose = observer.subscribe(() => {});
  try {
    await observer.refetch();
    await observer.fetchPreviousPage();
    await observer.fetchNextPage();
    expect(read.mock.calls).toEqual([
      [{ aroundMessageId: "reply" }],
      [{ afterSequence: 75 }],
      [{ beforeSequence: 26 }],
    ]);
    expect(observer.getCurrentResult().hasNextPage).toBe(false);
    expect(observer.getCurrentResult().hasPreviousPage).toBe(false);
    expect(client.getQueryData(head.queryKey)?.pages).toEqual([headPage]);
    expect(
      client.getQueryData(
        locatedMainConversationOptions(subject, "reply", 1).queryKey,
      ),
    ).toBeUndefined();
  } finally {
    dispose();
    client.clear();
  }
});

function eightLoadedPages() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const before = [undefined, 451, 401, 351, 301, 251, 201, 151];
  function page(cursor?: number) {
    const first = (cursor ?? 501) - 50;
    return {
      messages: Array.from({ length: 50 }, (_, index) => ({
        id: String(first + index),
        sequence: first + index,
      })),
      hasMore: first > 1,
      nextBeforeSequence: first,
    };
  }
  const read = vi.fn(async (before?: number) => page(before));
  const options = mainConversationOptions({
    subjectType: "waker",
    subjectId: "partner",
  });
  options.queryFn = ({ pageParam }) => read(pageParam);
  client.setQueryData(options.queryKey, {
    pages: before.map(page),
    pageParams: before,
  });
  const observer = new InfiniteQueryObserver(client, {
    ...options,
    staleTime: Infinity,
  });
  const dispose = observer.subscribe(() => {});
  return { client, options, read, before, observer, dispose };
}

it("回到底部后一次权威读取释放屏外旧页，仍能用新游标向前翻页", async () => {
  const { client, options, read, observer, dispose } = eightLoadedPages();
  const viewport = document.body.appendChild(document.createElement("section"));
  const first = viewport.appendChild(document.createElement("p"));
  first.dataset.messageId = "451";
  vi.spyOn(viewport, "clientHeight", "get").mockReturnValue(300);
  vi.spyOn(viewport, "scrollHeight", "get").mockReturnValue(1200);
  vi.spyOn(viewport, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 400, 300),
  );
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, -480, 400, 80),
  );
  const window = renderHook(() => useChatHistoryWindow(() => viewport));
  try {
    viewport.scrollTop = 890;
    expect(window.result.current("451")).toBe(false);
    viewport.scrollTop = 900;
    expect(window.result.current("missing")).toBe(false);
    await refreshMainConversationHistory(
      client,
      options,
      () => undefined,
      window.result.current,
    );
    expect(read.mock.calls).toEqual([[undefined]]);
    expect(client.getQueryData(options.queryKey)?.pages).toHaveLength(1);
    expect(observer.getCurrentResult().hasNextPage).toBe(true);
    await observer.fetchNextPage();
    expect(read.mock.calls).toEqual([[undefined], [451]]);
    expect(client.getQueryData(options.queryKey)?.pages).toHaveLength(2);
  } finally {
    window.unmount();
    viewport.remove();
    dispose();
    client.clear();
  }
});

it("读取期间上翻时保留全部八页，失败时也保留上次成功的窗口", async () => {
  const { client, options, read, before, dispose } = eightLoadedPages();
  try {
    let atBottom = true;
    const reading = refreshMainConversationHistory(
      client,
      options,
      () => undefined,
      () => atBottom,
    );
    atBottom = false;
    await reading;
    expect(read.mock.calls.map(([cursor]) => cursor)).toEqual(before);
    const previous = client.getQueryData(options.queryKey);
    read.mockRejectedValueOnce(new Error("offline"));
    await expect(
      refreshMainConversationHistory(
        client,
        options,
        () => undefined,
        () => true,
      ),
    ).rejects.toThrow("offline");
    expect(client.getQueryData(options.queryKey)).toBe(previous);
  } finally {
    dispose();
    client.clear();
  }
});
