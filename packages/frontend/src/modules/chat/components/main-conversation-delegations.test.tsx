import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  useInfiniteQuery,
} from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import "@/app/workspace-i18n";
import type * as SDK from "@/shared/api/generated/sdk.gen";
import { sourceHistoryOptions } from "../api/main-conversation";
import type { WorkTicketActivity } from "../api/work-ticket-activity";
import {
  MainConversationDelegations,
  PublishedPartnerMessageReceipt,
  ReceivedDelegation,
} from "./main-conversation-delegations";

const readActivity = vi.hoisted(() => vi.fn());
const readSource = vi.hoisted(() => vi.fn());
vi.mock("../api/work-ticket-activity", () => ({
  useWorkTicketActivity: readActivity,
}));
vi.mock("@/shared/api/generated/sdk.gen", async (original) => ({
  ...(await original<typeof SDK>()),
  getMainConversationSource: readSource,
}));

const client = new QueryClient({
  defaultOptions: { queries: { retry: false, staleTime: Infinity } },
});
const subject = { subjectType: "waker", subjectId: "requester" } as const;
const executor = { name: "小豆" };
const partners = new Map([["b", executor]]);
const sentAt = Date.UTC(2026, 10, 15, 14, 15);
const item: WorkTicketActivity = {
  ticketId: "a",
  title: "Compare release notes…",
  state: "active",
  createdAt: sentAt,
  executorWakerId: "b",
  workChatId: "b-work",
  workSubjectType: "waker",
  workSubjectId: "b",
};

function sent(entries: WorkTicketActivity[]) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <MainConversationDelegations
          entries={entries}
          active
          partners={partners}
          subject={subject}
        />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

afterEach(() => {
  readActivity.mockReset();
  readSource.mockReset();
  client.clear();
});

it("keeps the same link as a sent delegation updates and reads its body only when opened", async () => {
  const user = userEvent.setup();
  readActivity.mockReturnValue({
    data: [
      { ticketId: "a", content: "Compare release notes with the changelog." },
    ],
  });
  const { rerender } = render(sent([item]));
  const link = screen.getByRole("link", { name: "打开小豆的会话" });
  expect(link).toHaveAttribute("href", "/chat/main/waker/b");
  expect(screen.getByText("发送消息给")).toBeVisible();
  expect(link.parentElement?.querySelector("time")).toHaveAttribute(
    "datetime",
    new Date(sentAt).toISOString(),
  );
  expect(readActivity).not.toHaveBeenCalled();
  expect(screen.queryByText("Compare release notes…")).not.toBeInTheDocument();
  rerender(sent([{ ...item, state: "completed" }]));
  expect(screen.getByRole("link", { name: "打开小豆的会话" })).toBe(link);
  expect(screen.getByText("已完成")).toBeVisible();
  const toggle = screen.getByRole("button", { name: "展开给小豆的消息" });
  const panel = document.getElementById(
    toggle.getAttribute("aria-controls") ?? "",
  );
  expect(panel).not.toBeVisible();
  toggle.focus();
  await user.keyboard("{Enter}");
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(panel).toBeVisible();
  expect(readActivity).toHaveBeenCalledWith("waker", "requester", true, {
    ticketId: "a",
  });
  expect(
    screen.getByText("Compare release notes with the changelog."),
  ).toBeVisible();
  await user.keyboard(" ");
  expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(panel).not.toBeVisible();
  expect(
    screen.queryByText("Compare release notes with the changelog."),
  ).not.toBeInTheDocument();
});

it("groups outgoing messages from one request and keeps unavailable work unlinked", async () => {
  const user = userEvent.setup();
  const unavailable = {
    ticketId: "private",
    title: "Private metadata",
    state: "waiting_approval",
    workChatId: "not-authorized",
    executorWakerId: "b",
  };
  render(sent([item, unavailable]));
  expect(screen.getByText("已发送 2 条消息")).toBeVisible();
  expect(screen.getByText("小豆")).toBeVisible();
  expect(screen.getByRole("link")).toHaveAttribute(
    "href",
    "/chat/main/waker/b",
  );
  await user.click(screen.getByRole("button", { name: "展开已发送的消息" }));
  expect(screen.getAllByRole("link")).toHaveLength(2);
  const blocked = screen.getByText("已阻塞");
  expect(blocked).toBeVisible();
  if (!blocked.parentElement) throw new Error("Missing delegation marker");
  await user.click(
    within(blocked.parentElement).getByRole("button", {
      name: "展开给小豆的消息",
    }),
  );
  expect(screen.getByText("Private metadata")).toBeVisible();
  expect(readActivity).not.toHaveBeenCalled();
});

it.each(["team", "publication"] as const)(
  "starts exactly one authorized %s read before the destination route mounts",
  async (kind) => {
    const conversationId = "a".repeat(32);
    const selected =
      kind === "team"
        ? { subjectType: "team" as const, subjectId: "crew", conversationId }
        : subject;
    const publicationId = kind === "publication" ? "reply" : undefined;
    const destination = vi.fn();
    let finish!: () => void;
    const response = new Promise<void>((resolve) => {
      finish = resolve;
    });
    readSource.mockImplementation(async () => {
      expect(destination).not.toHaveBeenCalled();
      await response;
      return { data: { chat: { id: "b-work" } } };
    });
    function SourceRoute() {
      destination();
      const history = useInfiniteQuery(
        sourceHistoryOptions(selected, "b-work", publicationId),
      );
      return <output>{history.data?.pages[0]?.chat?.id}</output>;
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <Routes>
            <Route
              path="/"
              element={
                kind === "team" ? (
                  <MainConversationDelegations
                    entries={[
                      {
                        ...item,
                        workSubjectType: "team",
                        workSubjectId: "crew",
                        workConversationId: conversationId,
                      },
                    ]}
                    active
                    partners={partners}
                    subject={subject}
                  />
                ) : (
                  <PublishedPartnerMessageReceipt
                    subject={subject}
                    row={{ id: publicationId, sourceChatId: "b-work" }}
                    partner={executor}
                  />
                )
              }
            />
            <Route
              path="/chat/main/:subjectType/:subjectId/:conversationId?"
              element={<SourceRoute />}
            />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const link = screen.getByRole("link");
    expect(link).toHaveAttribute(
      "href",
      kind === "team"
        ? `/chat/main/team/crew/${conversationId}?source=b-work`
        : "/chat/main/waker/requester?source=b-work&publication=reply",
    );
    fireEvent.mouseOver(link);
    expect(readSource).not.toHaveBeenCalled();
    fireEvent.click(link);
    expect(readSource).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        path: {
          subjectType: selected.subjectType,
          subjectId: selected.subjectId,
          workChatId: "b-work",
        },
        query: expect.objectContaining(
          kind === "team" ? { conversationId } : { publicationId },
        ),
      }),
    );
    finish();
    expect(await screen.findByText("b-work")).toBeVisible();
    expect(readSource).toHaveBeenCalledOnce();
  },
);

it("keeps canceled clicks, modifier clicks, cached sources and public origins from starting another read", () => {
  const { unmount } = render(sent([item]));
  const link = screen.getByRole("link");
  const canceled = new MouseEvent("click", { bubbles: true, cancelable: true });
  canceled.preventDefault();
  fireEvent(link, canceled);
  document.addEventListener("click", preventBrowserNavigation, { once: true });
  fireEvent.click(link, { metaKey: true });
  expect(readSource).not.toHaveBeenCalled();

  const key = sourceHistoryOptions(
    { subjectType: "waker", subjectId: "b" },
    "b-work",
  ).queryKey;
  client.setQueryData(key, { pages: [], pageParams: [] });
  fireEvent.click(link);
  expect(readSource).not.toHaveBeenCalled();
  unmount();

  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ReceivedDelegation
          item={{
            ...item,
            senderWakerId: "sender",
            sourceSubjectId: "sender",
            sourceSubjectType: "waker",
            sourceMessageId: "original",
          }}
          sender={executor}
          message={{ id: "received", role: "user" }}
          subject={subject}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const publicOrigin = screen.getByRole("link");
  expect(publicOrigin).toHaveAttribute(
    "href",
    "/chat/main/waker/sender?message=original",
  );
  fireEvent.click(publicOrigin);
  expect(readSource).not.toHaveBeenCalled();
});

function preventBrowserNavigation(event: MouseEvent) {
  event.preventDefault();
}
