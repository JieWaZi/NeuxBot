import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  useMainConversationDelegations,
  useWorkTicketActivity,
} from "./work-ticket-activity";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  events: vi.fn(),
}));

vi.mock("@/shared/api/generated/@tanstack/react-query.gen", () => ({
  listWorkTicketActivityOptions: (options: {
    query: { subjectType: string; subjectId: string };
  }) => ({
    queryKey: ["ticket-activity", options.query],
    queryFn: () => mocks.request(options.query),
  }),
}));
vi.mock("@/shared/api/use-query-events", () => ({
  useQueryEvents: mocks.events,
}));

function renderActivity(
  subjectType: "waker" | "team",
  subjectId?: string,
  selection?: { conversationId: string; ticketId: string },
) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return renderHook(
    () => useWorkTicketActivity(subjectType, subjectId, true, selection),
    {
      wrapper: ({ children }: PropsWithChildren) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    },
  );
}

afterEach(() => vi.clearAllMocks());

describe("work ticket activity", () => {
  it("uses the exact selected subject for the request and shared live refresh", async () => {
    mocks.request.mockResolvedValue([{ ticketId: "child" }]);
    const { result } = renderActivity("team", "team-1");
    await waitFor(() =>
      expect(result.current.data).toEqual([{ ticketId: "child" }]),
    );

    expect(mocks.request).toHaveBeenCalledWith({
      subjectType: "team",
      subjectId: "team-1",
    });
    expect(mocks.events).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: "main-conversations",
        resource: { kind: "team", id: "team-1" },
        eventTypes: ["main-conversations.changed"],
        enabled: true,
      }),
    );
  });

  it("does not fetch or subscribe without a selected subject", () => {
    renderActivity("waker");
    expect(mocks.request).not.toHaveBeenCalled();
    expect(mocks.events).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: false }),
    );
  });

  it("keeps an independent team's address on a delegation detail lookup", async () => {
    mocks.request.mockResolvedValue([{ ticketId: "child" }]);
    const selection = { conversationId: "b".repeat(32), ticketId: "child" };
    const { result } = renderActivity("team", "team-1", selection);
    await waitFor(() =>
      expect(result.current.data).toEqual([{ ticketId: "child" }]),
    );
    expect(mocks.request).toHaveBeenCalledWith({
      subjectType: "team",
      subjectId: "team-1",
      ...selection,
    });
  });

  it("keeps delegation rows and history indexing stable during local public conversation changes", async () => {
    const readRole = vi.fn(() => "user" as const);
    const subject = { subjectType: "team", subjectId: "team-1" } as const;
    const messages = Array.from({ length: 100 }, (_, index) => ({
      id: `message-${index}`,
      get role() {
        return readRole();
      },
    }));
    const pages = [{ messages }];
    const ticket = {
      ticketId: "child",
      parentTicketId: "parent",
      sourceMessageId: "message-0",
    };
    mocks.request.mockResolvedValue([ticket]);
    const client = new QueryClient();
    const { result, rerender } = renderHook(
      () => useMainConversationDelegations(subject, pages, true),
      {
        wrapper: ({ children }: PropsWithChildren) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() =>
      expect(result.current.get("message-0")).toEqual([ticket]),
    );
    readRole.mockClear();
    const before = result.current;
    for (let change = 0; change < 4; change += 1) rerender();
    expect(readRole.mock.calls.length).toBe(0);
    expect(result.current).toBe(before);
    expect(mocks.request).toHaveBeenCalledTimes(1);
  });
});
