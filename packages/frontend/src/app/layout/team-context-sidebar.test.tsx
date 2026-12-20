import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GlobalEventObserver } from "@/shared/api/global-events";
import { i18n } from "@/shared/i18n";
import type { ChatAttention } from "@/modules/workspaceattention";
import { teamChatListKey } from "@/shared/api/chat-list-key";

import type { PartnerNavigationPreferences } from "./partner-navigation-preferences";
import { TeamMemberMenu } from "./team-context-sidebar";
import { SidebarTaskList } from "./sidebar-task-list";
import {
  useSceneWorkspace,
  WorkspaceProvider,
} from "@/shared/workspace/workspace-context";

const fixture = vi.hoisted(() => ({
  activity: undefined as "running" | "waiting" | "idle" | undefined,
  observers: new Set<GlobalEventObserver>(),
  remove: vi.fn(async (request: { path: { chatId: string } }) => {
    void request;
    return {};
  }),
}));

vi.mock(import("@/shared/api/global-events"), async (importOriginal) => ({
  ...(await importOriginal()),
  subscribeGlobalEvents: (
    _topic: string,
    _resource: unknown,
    observer: GlobalEventObserver,
  ) => {
    fixture.observers.add(observer);
    return () => fixture.observers.delete(observer);
  },
}));

vi.mock("@/modules/team/api/channel-queries", () => ({
  getChannelOptions: () => ({
    queryKey: ["channel", "team-1"],
    queryFn: async () => ({
      channel: {
        id: "team-1",
        leadWakerId: "lead-1",
        name: "研发团队",
      },
      members: [
        { waker: { id: "lead-1", name: "负责人" } },
        { waker: { id: "member-2", name: "前端工程师" } },
      ],
    }),
  }),
  getChannelThreadOptions: () => ({
    queryKey: ["channel-thread", "thread-1"],
    queryFn: async () => ({
      memberActivities: [
        {
          chatId: "member-chat",
          executionId: "execution-1",
          state: "running",
          wakerId: "member-2",
        },
      ],
      members: [
        {
          chatId: "lead-chat",
          displayName: "负责人",
          isLead: true,
          position: 0,
          wakerId: "lead-1",
        },
        {
          chatId: "member-chat",
          displayName: "前端工程师",
          position: 1,
          wakerId: "member-2",
        },
      ],
      tasks: [
        {
          assigneeWakerId: "member-2",
          id: "task-1",
          status: "in_progress",
        },
      ],
      thread: {
        id: "thread-1",
        leadChatId: "lead-chat",
        leadWakerId: "lead-1",
        projectId: "project-1",
        projectName: "NeuxBot",
        title: "研发会话",
        updatedAt: Date.now(),
      },
    }),
  }),
  getChannelThreadQueryKey: ({
    path,
  }: {
    path: { channelId: string; threadId: string };
  }) => ["channel-thread", path.channelId, path.threadId],
  teamQueryKeys: {
    threads: (channelId: string) => ["channel-threads", channelId],
    timelinePages: (channelId: string, threadId: string) => [
      "channel-timeline",
      channelId,
      threadId,
    ],
  },
}));

vi.mock(import("@/modules/chat/api/chat-queries"), async (importOriginal) => ({
  ...(await importOriginal()),
  deleteChatMutation: () => ({ mutationFn: fixture.remove }),
}));

vi.mock(import("@/modules/chat"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    teamChatListInfiniteOptions: (teamId: string, query?: string) => ({
      ...actual.teamChatListInfiniteOptions(teamId, query),
      queryFn: async () => ({
        resources: [
          {
            id: "thread-temp-a",
            projectName: "workspace",
            workspaceDirectory: "/managed/a/workspace",
            additionalWorkingDirectories: ["/managed/a/workspace"],
            title: "临时团队甲",
          },
          {
            id: "thread-temp-b",
            workspaceDirectory: "C:\\managed\\b\\workspace",
            additionalWorkingDirectories: ["C:\\managed\\b\\workspace"],
            title: "临时团队乙",
          },
          { id: "thread-temp-empty", title: "无路径团队" },
          {
            id: "thread-1",
            activeExecutionId: fixture.activity ? "execution-1" : undefined,
            waitingElicitation: fixture.activity === "waiting",
            projectId: "project-1",
            projectName: "NeuxBot",
            title: "研发会话",
            updatedAt: Date.now(),
          },
        ].map((chat) => ({ ...chat, teamId, wakerId: "lead-1" })),
      }),
    }),
  };
});

const initialPreferences: PartnerNavigationPreferences = {
  collapsedGroups: {},
  contextSidebarWidth: 240,
  currentPartnerId: "",
  currentRailKey: "team:team-1",
  globalSidebarCollapsed: false,
  lastTeamThreads: {},
  railExpanded: false,
  railOrder: [],
};

function SidebarHarness({
  attention,
  threadId,
  view = "members",
}: {
  attention?: ChatAttention[];
  threadId?: string | null;
  view?: "chats" | "members";
} = {}) {
  const location = useLocation();
  const [preferences, setPreferences] = useState(initialPreferences);
  const resolvedThreadId =
    threadId === null ? undefined : (threadId ?? "thread-1");
  return (
    <>
      {view === "chats" ? (
        <SidebarTaskList
          owners={[
            {
              id: "team-1",
              key: "team:team-1",
              kind: "team",
              team: { channel: { id: "team-1" } },
              attention: { chats: attention },
            },
          ]}
          onPreferencesChange={setPreferences}
          collapsedTaskGroups={preferences.collapsedGroups.tasks}
          sidebarProjectIds={preferences.sidebarProjectIds}
          activeChatId={resolvedThreadId}
        />
      ) : (
        <TeamMemberMenu channelId="team-1" threadId={resolvedThreadId} />
      )}
      <output aria-label="location">{location.pathname}</output>
    </>
  );
}

function WorkspaceState({ scopeKey = "team:team-1:thread-1" }) {
  const workspace = useSceneWorkspace(scopeKey);
  const activeTab = workspace.snapshot.tabs.find(
    (tab) => tab.id === workspace.snapshot.activeTabId,
  );
  return (
    <output aria-label="workspace-state">
      {activeTab?.kind === "member" ? activeTab.wakerId : activeTab?.kind}
    </output>
  );
}

describe("团队导航菜单", () => {
  beforeEach(() => fixture.remove.mockClear());

  it("团队任务打开独立团队时间线", async () => {
    const conversationId = "c".repeat(32);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    queryClient.setQueryData(teamChatListKey("team-1"), {
      pageParams: [undefined],
      pages: [
        {
          resources: [
            {
              id: conversationId,
              teamId: "team-1",
              teamConversation: true,
              title: "独立团队会话",
            },
          ],
        },
      ],
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/chat/main/team/team-1"]}>
          <SidebarHarness view="chats" threadId={null} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const link = await screen.findByRole("link", { name: "独立团队会话" });
    const href = `/chat/main/team/team-1/${conversationId}`;
    expect(link).toHaveAttribute("href", href);
    await userEvent.setup().click(link);
    expect(screen.getByLabelText("location")).toHaveTextContent(href);
  });

  it.each([
    ["zh-CN", "未归类"],
    ["en-US", "Ungrouped"],
  ])("%s 团队临时会话共用一个分组", async (language, label) => {
    await i18n.changeLanguage(language);
    try {
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter>
            <SidebarHarness view="chats" threadId={null} />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      const group = await screen.findByRole("button", { name: label });
      expect(screen.getAllByRole("button", { name: label })).toHaveLength(1);
      expect(screen.getByText("临时团队甲")).toBeVisible();
      expect(screen.getByText("临时团队乙")).toBeVisible();
      expect(screen.getByText("无路径团队")).toBeVisible();
      await userEvent.setup().click(group);
      expect(screen.queryByText("临时团队甲")).toBeNull();
      expect(screen.queryByText("临时团队乙")).toBeNull();
      expect(screen.queryByText("无路径团队")).toBeNull();
      expect(screen.getByText("研发会话")).toBeVisible();
    } finally {
      await i18n.changeLanguage("zh-CN");
    }
  });

  it("确认后永久删除当前团队会话并返回团队草稿", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={["/chats/thread-1?wakerId=lead-1&teamId=team-1"]}
        >
          <SidebarHarness view="chats" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole(
        "button",
        { name: "会话“研发会话”操作" },
        { timeout: 5_000 },
      ),
    );
    await user.click(screen.getByRole("menuitem", { name: "删除" }));
    expect(screen.getByRole("dialog")).toHaveTextContent(
      "将永久删除“研发会话”的消息、执行记录和受管文件。",
    );
    await user.click(
      screen.getByRole("button", { name: i18n.t("chat:deleteTask") }),
    );

    await waitFor(() =>
      expect(fixture.remove).toHaveBeenCalledWith(
        expect.objectContaining({
          path: { chatId: "thread-1" },
        }),
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(screen.getByLabelText("location")).toHaveTextContent(
        /^\/chat\/main\/team\/team-1\/[0-9a-f]{32}$/,
      ),
    );
  });

  it("团队历史按同一团队的活动变化刷新会话状态图标", async () => {
    fixture.activity = "running";
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={["/chats/thread-1?wakerId=lead-1&teamId=team-1"]}
        >
          <SidebarHarness view="chats" />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    try {
      const link = await screen.findByRole("link", { name: /研发会话/ });
      const dot = () => link.querySelector("[data-history-status]");
      expect(dot()).toHaveAttribute("data-history-status", "running");
      fixture.activity = "waiting";
      act(() => {
        for (const observer of fixture.observers)
          observer.onEvent({
            protocolVersion: 1,
            epoch: "core",
            connectionId: "connection",
            deliverySequence: 1,
            topic: "entities",
            type: "entities.activity.changed",
            resource: { kind: "channel", id: "team-1" },
            eventId: "updated",
            payload: { kind: "chat", id: "thread-1" },
          });
      });
      expect(await screen.findByRole("img", { name: "待输入" })).toBeVisible();
    } finally {
      view.unmount();
      fixture.activity = undefined;
    }
  });

  it("团队历史优先显示提问，处理后在原位显示未读点，已读后清除", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const sidebar = (requestKinds: string[], unreadMessageCount = 2) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={["/chats/thread-1?wakerId=lead-1&teamId=team-1"]}
        >
          <SidebarHarness
            view="chats"
            attention={[
              {
                work: { id: "thread-1" },
                requestKinds,
                unreadMessageCount,
                requests: requestKinds.map((kind) => ({
                  kind,
                  ownerKind: "chat" as const,
                  ownerId: "thread-1",
                  channelId: "team-1",
                  chatId: "thread-1",
                  requestId: `request-${kind}`,
                  requestSequence: kind === "approval" ? 1 : 2,
                })),
              },
            ]}
          />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(sidebar(["approval", "input"]));
    const row = await screen.findByRole("link", { name: /研发会话/ });
    expect(
      row.querySelector(".lucide-message-circle-question-mark"),
    ).toBeInTheDocument();
    expect(row).not.toHaveTextContent("2");
    const slot = row.firstElementChild;
    expect(slot).toContainElement(
      row.querySelector(".lucide-message-circle-question-mark"),
    );
    expect(
      row.querySelector("[data-conversation-attention=unread]"),
    ).toBeNull();
    expect(row).toHaveAttribute(
      "href",
      expect.stringContaining("request=request-input"),
    );
    view.rerender(sidebar([]));
    const dot = row.querySelector<HTMLElement>(
      "[data-conversation-attention=unread]",
    );
    expect(dot).toBeEmptyDOMElement();
    expect(slot).toContainElement(dot);
    expect(row).toHaveAccessibleDescription(/未读消息/);
    view.rerender(sidebar([], 0));
    expect(row.firstElementChild).toBe(slot);
    expect(slot).not.toBeEmptyDOMElement();
    expect(row.querySelector("[data-conversation-attention]")).toBeNull();
    expect(row).not.toHaveAccessibleDescription(/未读消息/);
  });

  it("菜单只展示成员列表，并从侧栏打开成员 Tab", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>
          <MemoryRouter initialEntries={["/teams/team-1/threads/thread-1"]}>
            <SidebarHarness />
            <WorkspaceState />
          </MemoryRouter>
        </WorkspaceProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();

    const memberNavigation = await screen.findByRole("navigation", {
      name: "团队成员会话",
    });
    expect(memberNavigation).not.toHaveClass("bg-surface", "border-b");
    expect(screen.queryByText("研发团队")).toBeNull();
    expect(screen.queryByRole("button", { name: "置顶" })).toBeNull();
    expect(screen.queryByRole("link", { name: /研发会话/ })).toBeNull();
    const memberButton = await screen.findByRole("button", {
      name: "打开 前端工程师 的会话，当前状态：执行中",
    });
    expect(memberButton).toBeVisible();
    expect(memberButton).toHaveClass("hover:bg-action-quiet-hover");

    await user.click(
      screen.getByRole("button", { name: /打开 前端工程师 的会话/ }),
    );
    expect(screen.getByLabelText("workspace-state")).toHaveTextContent(
      "member-2",
    );
  });

  it("新团队对话可在首次发送前打开成员草稿 Tab", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <WorkspaceProvider>
          <MemoryRouter initialEntries={["/teams/team-1?draftId=draft-1"]}>
            <SidebarHarness threadId={null} />
            <WorkspaceState scopeKey="team:team-1:draft:draft-1" />
          </MemoryRouter>
        </WorkspaceProvider>
      </QueryClientProvider>,
    );
    const user = userEvent.setup();

    await user.click(
      await screen.findByRole("button", {
        name: /打开 前端工程师 的会话/,
      }),
    );

    expect(screen.getByLabelText("workspace-state")).toHaveTextContent(
      "member-2",
    );
  });
});
