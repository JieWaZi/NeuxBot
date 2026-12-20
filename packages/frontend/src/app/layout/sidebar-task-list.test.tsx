import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import type * as Router from "react-router-dom";
import {
  HashRouter,
  MemoryRouter,
  useLocation,
  type LinkProps,
} from "react-router-dom";
import { expect, it, vi } from "vitest";
import "@/shared/i18n";
import { ChatPanelContext } from "./use-chat-panel-navigation";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { NavigationEntity } from "./entity-navigation";
import {
  readPartnerNavigationPreferences,
  type PartnerNavigationPreferences,
} from "./partner-navigation-preferences";
import { SidebarTaskList } from "./sidebar-task-list";
import { groupSidebarTasks } from "./sidebar-task-group";
import type * as PartnerTask from "./sidebar-partner-task";

const counts = vi.hoisted(() => ({
  link: vi.fn(),
  owner: vi.fn(),
  row: vi.fn(),
}));

vi.mock("react-router-dom", async (original) => {
  const router = await original<typeof Router>();
  return {
    ...router,
    Link(props: LinkProps) {
      counts.link(props.to);
      return <router.Link {...props} />;
    },
  };
});
vi.mock("@/modules/chat", async () => ({
  ...(await import("@/modules/chat/components/chat-group-header")),
  ...(await import("@/modules/chat/components/chat-history-navigation")),
  ...(await import("@/modules/chat/model/selectable-runtimes")),
  ChatTaskDialog: ({
    onDeleted,
    chatId,
  }: {
    onDeleted: (id: string) => void;
    chatId: string;
  }) => <button onClick={() => onDeleted(chatId)}>确认删除</button>,
  ChatForkMenuItem: () => null,
}));
vi.mock("@/shared/api/runtime-queries", () => ({
  listRuntimesOptions: () => ({
    queryKey: ["runtimes"],
    queryFn: async () => ({ resources: [] }),
  }),
}));
vi.mock("@/modules/chat/api/main-conversation", () => ({}));
vi.mock("@/modules/work-board", () => ({
  waitingConversations: () => [],
}));
vi.mock("@/shared/api/use-query-events", () => ({
  useQueryEvents: () => undefined,
}));
vi.mock("./sidebar-partner-task", async (original) => {
  const task = await original<typeof PartnerTask>();
  return {
    SidebarPartnerTask(props: ComponentProps<typeof task.SidebarPartnerTask>) {
      counts.row(props.chat.id);
      return <task.SidebarPartnerTask {...props} />;
    },
  };
});
vi.mock("./use-sidebar-task-history", () => {
  const projects = [
    { id: "one", name: "项目甲", available: true },
    { id: "two", name: "项目乙", available: true },
  ];
  const histories = [
    {
      id: "waker-1",
      key: "waker:waker-1",
      owner: "waker",
      queryKey: ["sidebar-histories"],
      result: {
        data: {
          pages: [
            {
              resources: projects.flatMap(({ id }) =>
                Array.from({ length: 24 }, (_, index) => ({
                  id: `${id}-${index}`,
                  title: `${id}-${index}`,
                  projectId: id,
                })),
              ),
            },
          ],
        },
      },
    },
  ];
  return {
    useSidebarConversationHistory: (owners: NavigationEntity[]) =>
      owners.length
        ? histories
        : [
            {
              id: "",
              key: "cli",
              owner: "cli",
              queryKey: ["native"],
              result: {
                data: {
                  pages: [
                    {
                      resources: [
                        {
                          id: "native",
                          title: "原生测试",
                          chatMode: "cli",
                          lastRuntimeId: "codex",
                        },
                      ],
                    },
                  ],
                },
              },
            },
          ],
    useSidebarProjects: () => ({ projects, projectsPending: false }),
  };
});

const owners: NavigationEntity[] = Array.from({ length: 10 }, (_, index) => ({
  id: `waker-${index + 1}`,
  key: `waker:waker-${index + 1}`,
  kind: "waker",
  waker: {
    get name() {
      counts.owner();
      return `伙伴 ${index + 1}`;
    },
  },
}));
const startTask = vi.fn();
const client = new QueryClient();

it("同名的本地目录按完整路径分组，并保留已登记项目的归属", () => {
  const groups = groupSidebarTasks(
    [
      { id: "first", additionalWorkingDirectories: ["/a/site"], activityAt: 1 },
      { id: "later", additionalWorkingDirectories: ["/a/site"], activityAt: 2 },
      { id: "other", additionalWorkingDirectories: ["/b/site"] },
      {
        id: "native",
        chatMode: "cli",
        workspaceDirectory: "/a/site",
        additionalWorkingDirectories: ["/a/site"],
        activityAt: 3,
      },
      {
        id: "named",
        projectId: "site",
        additionalWorkingDirectories: ["/a/site"],
      },
      {
        id: "managed",
        workspaceDirectory: "/managed/space",
        additionalWorkingDirectories: ["/managed/space"],
      },
    ],
    [{ id: "site", name: "site" }],
    [],
    { noProject: "未归类", unnamedProject: "未命名项目" },
  );
  expect(
    groups.map(({ key, tasks }) => [key, tasks.map(({ id }) => id)]),
  ).toEqual([
    ["directory:/a/site", ["native", "later", "first"]],
    ["directory:/b/site", ["other"]],
    ["project:site", ["named"]],
    ["folder:temporary", ["managed"]],
  ]);
});

function TaskList() {
  const [preferences, setPreferences] = useState<PartnerNavigationPreferences>({
    ...readPartnerNavigationPreferences(),
    globalSidebarCollapsed: false,
    collapsedGroups: { tasks: ["project:项目甲"] },
    railOrder: [],
    currentRailKey: "",
  });
  return (
    <>
      <button
        type="button"
        onClick={() =>
          setPreferences((current) => ({
            ...current,
            globalSidebarCollapsed: true,
          }))
        }
      >
        收起左栏
      </button>
      <SidebarTaskList
        owners={owners}
        collapsedTaskGroups={preferences.collapsedGroups.tasks}
        sidebarProjectIds={preferences.sidebarProjectIds}
        onPreferencesChange={setPreferences}
        onStartProjectTask={startTask}
      />
    </>
  );
}

it("项目组展开及左栏偏好变化时，已显示的会话行和关闭菜单保持稳定", () => {
  vi.clearAllMocks();
  render(
    <MemoryRouter basename="/bot" initialEntries={["/bot/chat"]}>
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <TaskList />
        </TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  expect(screen.getAllByRole("link")).toHaveLength(24);
  counts.link.mockClear();
  counts.row.mockClear();
  const unaffected = screen.getByRole("link", { name: "two-0" });
  fireEvent.click(screen.getByRole("button", { name: "项目甲" }));
  expect(screen.getAllByRole("link")).toHaveLength(48);
  expect(screen.getByRole("link", { name: "two-0" })).toBe(unaffected);
  expect(screen.getByRole("link", { name: "one-0" })).toHaveAttribute(
    "href",
    "/bot/chats/one-0?wakerId=waker-1",
  );
  const expandedRouterLinks = counts.link.mock.calls.length;
  const expandedRows = counts.row.mock.calls.length;
  counts.link.mockClear();
  counts.row.mockClear();
  counts.owner.mockClear();
  fireEvent.click(screen.getByRole("button", { name: "收起左栏" }));
  expect({
    collapseOwnerReads: counts.owner.mock.calls.length,
    expandedRouterLinks,
    expandedRows,
    collapseRows: counts.row.mock.calls.length,
  }).toEqual({
    collapseOwnerReads: 0,
    expandedRouterLinks: 0,
    expandedRows: 24,
    collapseRows: 0,
  });

  const group = unaffected.closest("[data-sidebar-task-group]");
  if (!(group instanceof HTMLElement)) throw new Error("缺少项目分组");
  const add = within(group).getByRole("button", { name: /新建|New task/ });
  fireEvent.keyDown(add, { key: "Enter" });
  const menu = screen.getByRole("menu");
  fireEvent.click(within(menu).getByRole("menuitem", { name: "伙伴 2" }));
  expect(startTask).toHaveBeenCalledWith(owners[1], "two");
});

it("原生会话链接保留 HashRouter 的基路径", () => {
  const previous = window.location.href;
  const previousState = window.history.state;
  window.history.replaceState(null, "", "#/bot/chat");
  try {
    const { unmount } = render(
      <HashRouter basename="/bot">
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <TaskList />
          </TooltipProvider>
        </QueryClientProvider>
      </HashRouter>,
    );
    expect(screen.getByRole("link", { name: "two-0" })).toHaveAttribute(
      "href",
      "#/bot/chats/two-0?wakerId=waker-1",
    );
    unmount();
  } finally {
    window.history.replaceState(previousState, "", previous);
  }
});

it.each([null, { kind: "team" as const, id: "team" }])(
  "删除当前原生会话后新草稿留在原页签栏 %j",
  async (panel) => {
    function Location() {
      const location = useLocation();
      return (
        <output data-state={JSON.stringify(location.state)}>
          {location.pathname + location.search}
        </output>
      );
    }
    render(
      <MemoryRouter initialEntries={["/chats/native?chatMode=cli"]}>
        <QueryClientProvider client={client}>
          <TooltipProvider>
            <ChatPanelContext.Provider value={panel}>
              <Location />
              <SidebarTaskList
                owners={[]}
                activeChatId="native"
                onPreferencesChange={vi.fn()}
              />
            </ChatPanelContext.Provider>
          </TooltipProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    fireEvent.keyDown(screen.getByRole("button", { name: /原生测试/ }), {
      key: "Enter",
    });
    fireEvent.click(screen.getByRole("menuitem", { name: "删除" }));
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));
    const route = screen.getByRole("status");
    expect(route).toHaveTextContent(/chatMode=cli&runtimeId=codex/);
    expect(route).toHaveAttribute(
      "data-state",
      JSON.stringify({ chatPanelOwner: panel }),
    );
  },
);
