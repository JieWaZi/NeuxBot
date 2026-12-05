import {
  InfiniteQueryObserver,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { chatListInfiniteOptions } from "@/modules/chat";
import type { NavigationEntity } from "./entity-navigation";
import { useSidebarConversationHistory } from "./use-sidebar-task-history";

it("一个主体的历史变化只替换对应结果，其他历史和普通重渲染不重读观察器", () => {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity } },
  });
  const owners: NavigationEntity[] = Array.from({ length: 40 }, (_, index) => {
    const id = String(index);
    client.setQueryData(chatListInfiniteOptions(id).queryKey, {
      pages: [{ resources: [{ id }] }],
      pageParams: [undefined],
    });
    return { id, key: `waker:${id}`, kind: "waker", waker: { id } };
  });
  const { result, rerender, unmount } = renderHook(
    () => useSidebarConversationHistory(owners),
    {
      wrapper: ({ children }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
  const before = result.current;
  const read = vi.spyOn(InfiniteQueryObserver.prototype, "getCurrentResult");
  try {
    rerender();
    expect(read).not.toHaveBeenCalled();
    act(() => {
      client.setQueryData(chatListInfiniteOptions("20").queryKey, {
        pages: [{ resources: [{ id: "new-chat" }] }],
        pageParams: [undefined],
      });
    });
    expect(result.current[20]?.result.data?.pages[0]?.resources?.[0]?.id).toBe(
      "new-chat",
    );
    expect(
      result.current.filter((entry, index) => entry !== before[index]),
    ).toHaveLength(1);
    expect(read.mock.calls.length).toBeLessThan(owners.length);
  } finally {
    read.mockRestore();
    unmount();
    client.clear();
  }
});
