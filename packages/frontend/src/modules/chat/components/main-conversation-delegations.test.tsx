import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import "@/app/workspace-i18n";
import type { WorkTicketActivity } from "../api/work-ticket-activity";
import { MainConversationDelegations } from "./main-conversation-delegations";

const readActivity = vi.hoisted(() => vi.fn());
vi.mock("../api/work-ticket-activity", () => ({
  useWorkTicketActivity: readActivity,
}));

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
    <MemoryRouter>
      <MainConversationDelegations
        entries={entries}
        active
        partners={partners}
        subject={subject}
      />
    </MemoryRouter>
  );
}

afterEach(() => readActivity.mockReset());

it("keeps the same link as a sent delegation updates and reads its body only when opened", async () => {
  const user = userEvent.setup();
  readActivity.mockReturnValue({
    data: [
      { ticketId: "a", content: "Compare release notes with the changelog." },
    ],
  });
  const { rerender } = render(sent([item]));
  const link = screen.getByRole("link", { name: "打开小豆的会话" });
  expect(link).toHaveAttribute("href", "/chat/main/waker/b?source=b-work");
  expect(screen.getByText("已发消息给")).toBeVisible();
  expect(link.parentElement?.querySelector("time")).toHaveAttribute(
    "datetime",
    new Date(sentAt).toISOString(),
  );
  expect(readActivity).not.toHaveBeenCalled();
  expect(screen.queryByText("Compare release notes…")).not.toBeInTheDocument();
  rerender(sent([{ ...item, state: "completed" }]));
  expect(screen.getByRole("link", { name: "打开小豆的会话" })).toBe(link);
  expect(screen.getByText("已完成")).toBeVisible();
  const toggle = screen.getByRole("button", { name: "展开与小豆的委派消息" });
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "true");
  expect(readActivity).toHaveBeenCalledWith("waker", "requester", true, {
    ticketId: "a",
  });
  expect(
    screen.getByText("Compare release notes with the changelog."),
  ).toBeVisible();
  await user.click(toggle);
  expect(toggle).toHaveAttribute("aria-expanded", "false");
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
  expect(screen.getByText("已发送 2 条委派消息")).toBeVisible();
  expect(screen.getByText("小豆")).toBeVisible();
  expect(screen.queryByRole("link")).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "展开委派消息" }));
  expect(screen.getAllByRole("link")).toHaveLength(1);
  const blocked = screen.getByText("已阻塞");
  expect(blocked).toBeVisible();
  if (!blocked.parentElement) throw new Error("Missing delegation marker");
  await user.click(
    within(blocked.parentElement).getByRole("button", {
      name: "展开与小豆的委派消息",
    }),
  );
  expect(screen.getByText("Private metadata")).toBeVisible();
  expect(readActivity).not.toHaveBeenCalled();
});
