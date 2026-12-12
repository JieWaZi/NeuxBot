import { describe, expect, it } from "vitest";

import {
  appSceneReducer,
  initialAppSceneSnapshot,
} from "@/shared/workspace/app-scene-model";
import { withChatPanelOwner } from "@/shared/workspace/chat-panel-navigation";
import {
  routeSceneForLocation as resolveRouteScene,
  settingsSceneTab as createSettingsSceneTab,
  type RouteSceneLocation,
  type RouteSceneLabels,
} from "./app-route-scene-model";

const labels: RouteSceneLabels = {
  resources: "资源库",
  chat: "会话",
  detail: "详情",
  newChat: "新会话",
  page: "页面",
  partner: "伙伴",
  settings: "设置",
  team: "团队",
  teamChat: "团队会话",
};

const routeSceneForLocation = (location: RouteSceneLocation) =>
  resolveRouteScene(location, labels);
const settingsSceneTab = () => createSettingsSceneTab(labels.settings);

describe("应用 Scene 模型", () => {
  it("同一会话加入多个面板时复用 Scene，会话内跳转沿用打开时的面板", () => {
    const panelA = { kind: "waker", id: "a" } as const;
    const panelB = { kind: "team", id: "b" } as const;
    const owner = { kind: "waker", id: "c" } as const;
    const pathname = "/chat/main/waker/c";
    const source = routeSceneForLocation({
      pathname,
      search: "",
      state: withChatPanelOwner({ chatOpenToken: "read-1" }, panelA),
    });
    let snapshot = initialAppSceneSnapshot(source);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: routeSceneForLocation({ pathname, search: "?message=record" }),
    });
    expect(snapshot.tabs[0]).toMatchObject({
      chatOwner: owner,
      chatPanels: [panelA],
      href: `${pathname}?message=record`,
      navigationState: { chatPanelOwner: panelA },
    });
    expect(snapshot.tabs[0]?.navigationState).not.toHaveProperty(
      "chatOpenToken",
    );
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: {
        ...source,
        navigationState: withChatPanelOwner(undefined, panelB),
      },
    });
    expect(snapshot.tabs).toHaveLength(1);
    expect(snapshot.tabs[0]).toMatchObject({
      chatOwner: owner,
      chatPanels: [panelA, panelB],
      mountKey: source.id,
      navigationState: { chatPanelOwner: panelB },
    });
  });

  it.each([
    ["/resources", "", "suspend"],
    ["/resources/skills/new", "", "suspend"],
    ["/wakers/w1/projects", "", "suspend"],
    ["/wakers/new", "", "suspend"],
    ["/knowledge/library", "", "suspend"],
    ["/usage", "", "suspend"],
    ["/automatic-tasks/task", "", "suspend"],
    ["/chats/one", "", "preserve"],
    ["/chat", "?draftId=one", "preserve"],
    ["/teams/team/threads/thread", "", "preserve"],
    ["/workflows/workflow/runs/run", "", "preserve"],
    ["/work-board", "", "preserve"],
    ["/unknown", "", "preserve"],
  ])("%s 在注册时声明隐藏生命周期 %s", (pathname, search, background) => {
    expect(routeSceneForLocation({ pathname, search }).background).toBe(
      background,
    );
  });
  it.each([
    ["/wakers", ""],
    ["/wakers", "?tab=teams"],
    ["/teams", ""],
  ])(
    "旧目录 %s%s 转到聊天入口时复用同一个 Scene，不留下目录页签",
    (pathname, search) => {
      let snapshot = initialAppSceneSnapshot(
        routeSceneForLocation({ pathname, search }),
        1,
      );
      snapshot = appSceneReducer(snapshot, {
        type: "open",
        tab: routeSceneForLocation({ pathname: "/chat", search: "" }),
      });
      expect(snapshot.tabs).toHaveLength(1);
      expect(snapshot.tabs[0]?.id).toBe("chat-entry:default");
      expect(snapshot.tabs[0]?.href).toBe("/chat");
      snapshot = appSceneReducer(snapshot, {
        type: "open",
        replaceTemporary: true,
        tab: routeSceneForLocation({
          pathname: "/chats/latest",
          search: "?wakerId=w1",
        }),
      });
      expect(snapshot.tabs).toHaveLength(1);
      expect(snapshot.tabs[0]?.id).toBe("chat:latest");
    },
  );
  it.each(["/chat", "/wakers/new"])(
    "%s 转到主会话时释放入口，沿用已打开的主会话挂载与普通草稿",
    (entry) => {
      const main = routeSceneForLocation({
        pathname: "/chat/main/waker/w1",
        search: "",
      });
      const draft = routeSceneForLocation({
        pathname: "/chat",
        search: "?draftId=explicit&wakerId=w1",
      });
      let snapshot = initialAppSceneSnapshot(main, 1);
      snapshot = appSceneReducer(snapshot, { type: "open", tab: draft });
      snapshot = appSceneReducer(snapshot, {
        type: "open",
        tab: routeSceneForLocation({ pathname: entry, search: "" }),
      });
      snapshot = appSceneReducer(snapshot, {
        type: "open",
        tab: main,
        replaceTemporary: true,
      });
      expect(snapshot.activeTabId).toBe(main.id);
      expect(snapshot.tabs.map((tab) => tab.mountKey)).toEqual([
        main.mountKey,
        draft.mountKey,
      ]);
    },
  );
  it("旧 MCP 设置保留 Scene 身份并归一到服务详情 URL", () => {
    const scene = routeSceneForLocation({
      pathname: "/settings/integration-mcp",
      search: "?search=demo",
    });
    expect(scene.id).toBe("settings");
    expect(scene.mountKey).toBe("settings");
    expect(scene.href).toBe(
      "/settings/integrations?search=demo&tab=mcp&detail=service",
    );
  });

  it.each([
    ["/wakers/w1/projects/p1", "", "waker:w1:resources"],
    ["/teams/t1/threads/c1", "", "team:t1:thread:c1"],
    ["/resources/plugins/p1/skills/s1", "", "resources"],
    ["/resources/skills/new", "?source=zip", "resources"],
    ["/wakers/w1/resources/skills/new", "", "waker:w1:resources"],
    ["/wakers/w1/skills/new", "", "waker:w1:resources"],
    ["/resources", "?category=workflows&search=demo", "resources"],
    ["/workflows/f1/runs/r1", "?result=1", "workflow:f1"],
    ["/wakers/w1/automatic-tasks/t1", "", "automatic-tasks"],
    ["/unknown", "?search=demo", "route:/unknown"],
  ])("模块解析接入后 %s 保留 Scene 身份与完整 URL", (pathname, search, id) => {
    const scene = routeSceneForLocation({ pathname, search });
    expect(scene.id).toBe(id);
    expect(scene.mountKey).toBe(id);
    expect(scene.href).toBe(`${pathname}${search}`);
  });

  it("页签重命名在路由刷新及自动标题更新后保留，不修改原始标题", () => {
    let snapshot = initialAppSceneSnapshot({
      id: "chat:a",
      label: "原始标题",
      kind: "route",
      closeable: true,
    });
    snapshot = appSceneReducer(snapshot, {
      type: "rename-tab",
      tabId: "chat:a",
      label: "我的页签",
    });
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: { id: "chat:a", label: "刷新标题", kind: "route", closeable: true },
    });
    snapshot = appSceneReducer(snapshot, {
      type: "rename",
      tabId: "chat:a",
      label: "会话自动标题",
    });
    expect(snapshot.tabs[0]?.customLabel).toBe("我的页签");
    expect(snapshot.tabs[0]?.label).toBe("会话自动标题");
  });

  it("关闭其他保留右键目标，工作台目标同时保留所属会话", () => {
    const next = appSceneReducer(
      {
        activeTabId: "settings",
        tabs: [
          {
            id: "chat",
            kind: "route",
            label: "会话",
            closeable: true,
            lastUsed: 1,
          },
          {
            id: "file",
            kind: "workspace",
            ownerTabId: "chat",
            workspaceTabId: "file-1",
            label: "文件",
            closeable: true,
            lastUsed: 2,
          },
          {
            id: "settings",
            kind: "settings",
            label: "设置",
            closeable: true,
            lastUsed: 3,
          },
          {
            id: "other-file",
            kind: "workspace",
            ownerTabId: "chat",
            workspaceTabId: "file-2",
            label: "另一个文件",
            closeable: true,
            lastUsed: 4,
          },
        ],
      },
      { type: "close-others", tabId: "file" },
    );
    expect(next.tabs.map((tab) => tab.id)).toEqual(["chat", "file"]);
    expect(next.activeTabId).toBe("file");
  });

  it("工作流列表复用资源库标签，工作流编辑仍有独立标签", () => {
    const library = routeSceneForLocation({
      pathname: "/resources",
      search: "",
    });
    const workflows = routeSceneForLocation({
      pathname: "/resources",
      search: "?category=workflows",
    });
    const legacy = routeSceneForLocation({
      pathname: "/workflows",
      search: "?search=周会",
    });
    expect(workflows.id).toBe(library.id);
    expect(legacy.id).toBe(library.id);
    expect(workflows.label).toBe("资源库");
    expect(
      routeSceneForLocation({ pathname: "/workflows/flow", search: "" }).id,
    ).toBe("workflow:flow");
  });
  it("知识库详情独立标签，同库视图复用且不同连接互不覆盖", () => {
    const resolve = (pathname: string, search = "") =>
      resolveRouteScene(
        { pathname, search },
        { ...labels, knowledge: "知识库" },
      );
    const list = resolve("/knowledge");
    const first = resolve("/knowledge/research", "?title=研究资料");
    const wiki = resolve(
      "/knowledge/research",
      "?title=研究资料&view=wiki&page=one",
    );
    const graph = resolve("/knowledge/research", "?title=研究资料&view=graph");
    expect(first.id).not.toBe(list.id);
    expect(first.label).toBe("研究资料");
    expect(
      resolve("/knowledge", "?library=research&view=raw&title=研究资料").id,
    ).toBe(first.id);
    expect(wiki.id).toBe(first.id);
    expect(graph.mountKey).toBe(first.mountKey);
    const tabs = [
      first,
      wiki,
      graph,
      resolve("/knowledge/atlas", "?title=Atlas"),
      resolve("/knowledge/shared", "?backend=custom&connection=one"),
      resolve("/knowledge/shared", "?backend=custom&connection=two"),
    ];
    let snapshot = initialAppSceneSnapshot(list, 1);
    for (const tab of tabs)
      snapshot = appSceneReducer(snapshot, { type: "open", tab, now: 2 });
    expect(snapshot.tabs).toHaveLength(5);
    expect(snapshot.tabs.find((tab) => tab.id === list.id)?.href).toBe(
      "/knowledge",
    );
    expect(snapshot.tabs.find((tab) => tab.id === first.id)?.href).toContain(
      "view=graph",
    );
  });
  it("重新打开工作流时清理该流程遗留的独立运行标签", () => {
    const workflow = routeSceneForLocation({
      pathname: "/workflows/flow-1",
      search: "",
    });
    const original = initialAppSceneSnapshot(workflow, 1);
    const snapshot = appSceneReducer(
      {
        ...original,
        tabs: [
          ...original.tabs,
          {
            ...workflow,
            id: "workflow-run:run-1",
            href: "/workflows/flow-1/runs/run-1",
            lastUsed: 2,
          },
        ],
      },
      { type: "open", tab: workflow, now: 3 },
    );
    expect(snapshot.tabs).toHaveLength(1);
    expect(snapshot.tabs[0]?.mountKey).toBe(workflow.mountKey);
  });
  it("工作流、运行结果和优化沿用同一标签及挂载身份", () => {
    const workflow = routeSceneForLocation({
      pathname: "/workflows/flow-1",
      search: "",
    });
    let snapshot = initialAppSceneSnapshot(workflow, 1);
    for (const location of [
      { pathname: "/workflows/flow-1/runs/run-1", search: "?result=1" },
      {
        pathname: "/workflows/flow-1",
        search: "?tab=canvas&optimizeRun=run-1",
      },
    ]) {
      snapshot = appSceneReducer(snapshot, {
        type: "open",
        tab: routeSceneForLocation(location),
        now: 2,
      });
      expect(snapshot.tabs).toHaveLength(1);
      expect(snapshot.tabs[0]?.mountKey).toBe(workflow.mountKey);
    }
  });
  it("工作流首次发送后复用新建画布 Scene 和挂载身份", () => {
    const draft = routeSceneForLocation({
      pathname: "/workflows/new",
      search: "?draftId=meeting",
    });
    const saved = routeSceneForLocation({
      pathname: "/workflows/flow-1",
      search: "",
    });
    const snapshot = appSceneReducer(initialAppSceneSnapshot(draft, 1), {
      type: "open",
      replaceTemporary: true,
      tab: saved,
      now: 2,
    });
    expect(draft.id).toBe("workflow-draft:meeting");
    expect(snapshot.tabs).toHaveLength(1);
    expect(snapshot.tabs[0]?.id).toBe("workflow:flow-1");
    expect(snapshot.tabs[0]?.mountKey).toBe(draft.mountKey);
  });
  it("切换 Scene 只改变激活项，不移除已经打开的设置", () => {
    const chat = routeSceneForLocation({
      pathname: "/chats/chat-a",
      search: "?wakerId=waker-1",
    });
    let snapshot = initialAppSceneSnapshot(chat, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: settingsSceneTab(),
      now: 2,
    });
    snapshot = appSceneReducer(snapshot, {
      type: "select",
      tabId: chat.id,
      now: 3,
    });

    expect(snapshot.activeTabId).toBe(chat.id);
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual([chat.id, "settings"]);
  });

  it("同一伙伴的资源页面复用固定标题的详情 Scene", () => {
    const memory = routeSceneForLocation({
      pathname: "/wakers/waker-1/memory",
      search: "",
    });
    const skills = routeSceneForLocation({
      pathname: "/wakers/waker-1/skills",
      search: "",
    });
    let snapshot = initialAppSceneSnapshot(memory, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: skills,
      now: 2,
    });

    expect(memory.id).toBe(skills.id);
    expect(snapshot.tabs.map((tab) => tab.label)).toEqual(["详情"]);
    expect(snapshot.tabs[0]?.href).toBe("/wakers/waker-1/skills");
    expect(snapshot.activeTabId).toBe(skills.id);
  });

  it("真实会话就绪后替换解析中的会话入口 Scene", () => {
    const entry = routeSceneForLocation({
      pathname: "/chat",
      search: "?wakerId=waker-1",
    });
    const chat = routeSceneForLocation({
      pathname: "/chats/chat-a",
      search: "?wakerId=waker-1",
    });
    let snapshot = initialAppSceneSnapshot(entry, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      replaceTemporary: true,
      tab: chat,
      now: 2,
    });

    expect(snapshot.tabs.map((tab) => tab.id)).toEqual(["chat:chat-a"]);
    expect(snapshot.activeTabId).toBe("chat:chat-a");
  });

  it("真实会话就绪后替换当前伙伴的临时会话 Scene", () => {
    const draft = routeSceneForLocation({
      pathname: "/chat",
      search: "?draftId=draft-a&wakerId=waker-1",
    });
    const chat = routeSceneForLocation({
      pathname: "/chats/chat-a",
      search: "?wakerId=waker-1",
    });
    let snapshot = initialAppSceneSnapshot(draft, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      replaceTemporary: true,
      tab: chat,
      now: 2,
    });

    expect(snapshot.tabs.map((tab) => tab.id)).toEqual(["chat:chat-a"]);
    expect(snapshot.activeTabId).toBe("chat:chat-a");
    expect(snapshot.tabs[0]?.mountKey).toBe(draft.mountKey);
  });

  it("团队首发创建 Thread 后沿用草稿 Scene，不另开加载页", () => {
    const draft = routeSceneForLocation({
      pathname: "/teams/team-1",
      search: "?draftId=draft-a",
    });
    const thread = routeSceneForLocation({
      pathname: "/teams/team-1/threads/thread-1",
      search: "",
    });
    let snapshot = initialAppSceneSnapshot(draft, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      replaceTemporary: true,
      tab: thread,
      now: 2,
    });

    expect(draft.id).toBe("team-draft:team-1:draft-a");
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual([
      "team:team-1:thread:thread-1",
    ]);
    expect(snapshot.activeTabId).toBe("team:team-1:thread:thread-1");
    expect(snapshot.tabs[0]?.mountKey).toBe(draft.mountKey);
    expect(snapshot.tabs[0]?.href).toBe("/teams/team-1/threads/thread-1");
  });

  it("其他团队的 Thread 不替换当前团队草稿 Scene", () => {
    const draft = routeSceneForLocation({
      pathname: "/teams/team-1",
      search: "?draftId=draft-a",
    });
    const other = routeSceneForLocation({
      pathname: "/teams/team-2/threads/thread-2",
      search: "",
    });
    const snapshot = appSceneReducer(initialAppSceneSnapshot(draft, 1), {
      type: "open",
      tab: other,
      now: 2,
    });

    expect(snapshot.tabs.map((tab) => tab.id)).toEqual([
      draft.id,
      "team:team-2:thread:thread-2",
    ]);
    expect(snapshot.tabs[0]?.mountKey).toBe(draft.mountKey);
    expect(snapshot.tabs[1]?.mountKey).toBe(other.mountKey);
  });

  it("重新选择遗留的会话入口时清理已存在的重复 Scene", () => {
    const entry = routeSceneForLocation({
      pathname: "/chat",
      search: "?wakerId=waker-1",
    });
    const chat = routeSceneForLocation({
      pathname: "/chats/chat-a",
      search: "?wakerId=waker-1",
    });
    const snapshot = appSceneReducer(
      {
        activeTabId: entry.id,
        tabs: [
          { ...entry, lastUsed: 1 },
          { ...chat, label: "真实会话", lastUsed: 2 },
        ],
      },
      { type: "open", replaceTemporary: true, tab: chat, now: 3 },
    );

    expect(snapshot.tabs.map((tab) => tab.id)).toEqual(["chat:chat-a"]);
    expect(snapshot.activeTabId).toBe("chat:chat-a");
  });

  it("路由未变化时仍可通过 open 从设置切到自动任务", () => {
    const automaticTasks = routeSceneForLocation({
      pathname: "/automatic-tasks",
      search: "",
    });
    let snapshot = initialAppSceneSnapshot(automaticTasks, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: settingsSceneTab(),
      now: 2,
    });
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: automaticTasks,
      now: 3,
    });

    expect(snapshot.activeTabId).toBe("automatic-tasks");
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual([
      "automatic-tasks",
      "settings",
    ]);
  });

  it("关闭当前 Scene 后回到最近使用的保留 Scene", () => {
    const memory = routeSceneForLocation({
      pathname: "/wakers/waker-1/memory",
      search: "",
    });
    let snapshot = initialAppSceneSnapshot(memory, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "open",
      tab: settingsSceneTab(),
      now: 2,
    });
    snapshot = appSceneReducer(snapshot, { type: "close", tabId: "settings" });

    expect(snapshot.activeTabId).toBe(memory.id);
    expect(snapshot.tabs.map((tab) => tab.id)).toEqual([memory.id]);
  });

  it("把会话工作区内容合并到统一 Scene 列表并保留主会话", () => {
    const chat = routeSceneForLocation({
      pathname: "/chats/chat-a",
      search: "?wakerId=waker-1",
    });
    let snapshot = initialAppSceneSnapshot(chat, 1);
    snapshot = appSceneReducer(snapshot, {
      type: "sync-workspace",
      activeWorkspaceTabId: "terminal:chat-a",
      now: 2,
      ownerHref: chat.href,
      ownerTabId: chat.id,
      primaryWorkspaceTabId: "chat:chat-a",
      tabs: [
        { id: "chat:chat-a", label: "对话" },
        { id: "terminal:chat-a", label: "终端", closeable: true },
      ],
    });

    expect(snapshot.tabs.map((tab) => tab.label)).toEqual(["会话", "终端"]);
    expect(snapshot.activeTabId).toBe("workspace:chat:chat-a:terminal:chat-a");

    snapshot = appSceneReducer(snapshot, {
      type: "sync-workspace",
      activeWorkspaceTabId: "chat:chat-a",
      now: 3,
      ownerHref: chat.href,
      ownerTabId: chat.id,
      primaryWorkspaceTabId: "chat:chat-a",
      tabs: [{ id: "chat:chat-a", label: "对话" }],
    });

    expect(snapshot.tabs.map((tab) => tab.label)).toEqual(["会话"]);
    expect(snapshot.activeTabId).toBe(chat.id);
  });
});

it("用量筛选保存在同一个场景的 URL 中", () => {
  const first = resolveRouteScene(
    { pathname: "/usage", search: "?groupBy=model" },
    { ...labels, usage: "用量统计" },
  );
  const next = resolveRouteScene(
    { pathname: "/usage", search: "?groupBy=waker" },
    { ...labels, usage: "用量统计" },
  );
  expect(first.id).toBe("usage");
  expect(next.id).toBe(first.id);
  expect(next.href).toBe("/usage?groupBy=waker");
  expect(next.label).toBe("用量统计");
});

describe("关闭包含活跃内容的owner", () => {
  const tabs = [
    {
      id: "owner-one",
      kind: "route" as const,
      label: "会话一",
      closeable: true,
      lastUsed: 1,
    },
    {
      id: "file-one",
      kind: "workspace" as const,
      ownerTabId: "owner-one",
      workspaceTabId: "file",
      label: "文件一",
      closeable: true,
      lastUsed: 5,
    },
    {
      id: "owner-two",
      kind: "route" as const,
      label: "会话二",
      closeable: true,
      lastUsed: 2,
    },
    {
      id: "file-two",
      kind: "workspace" as const,
      ownerTabId: "owner-two",
      workspaceTabId: "file",
      label: "文件二",
      closeable: true,
      lastUsed: 4,
    },
  ];
  it("活跃子项被移除时回退最近使用的另一owner工作台", () => {
    const next = appSceneReducer(
      { activeTabId: "file-one", tabs },
      { type: "close", tabId: "owner-one" },
    );
    expect(next.activeTabId).toBe("file-two");
    expect(next.tabs.map((tab) => tab.id)).toEqual(["owner-two", "file-two"]);
  });
  it("关闭非活动owner保留当前项，不按最近时间乱跳", () => {
    const next = appSceneReducer(
      { activeTabId: "owner-two", tabs },
      { type: "close", tabId: "owner-one" },
    );
    expect(next.activeTabId).toBe("owner-two");
    expect(next.tabs.map((tab) => tab.id)).toEqual(["owner-two", "file-two"]);
  });
  it("最后owner关闭后清除子项的活跃身份", () => {
    const next = appSceneReducer(
      { activeTabId: "file-one", tabs: tabs.slice(0, 2) },
      { type: "close", tabId: "owner-one" },
    );
    expect(next.tabs).toEqual([]);
    expect(next.activeTabId).toBeUndefined();
  });
});

it("关闭当前身份其他聊天保留其他伙伴、团队、资源和设置", () => {
  const snapshot = {
    activeTabId: "chat:a",
    tabs: [
      {
        id: "chat:a",
        kind: "route" as const,
        label: "甲",
        closeable: true,
        lastUsed: 1,
      },
      {
        id: "chat:a2",
        kind: "route" as const,
        label: "甲2",
        closeable: true,
        lastUsed: 2,
      },
      {
        id: "file",
        kind: "workspace" as const,
        ownerTabId: "chat:a2",
        label: "文件",
        closeable: true,
        lastUsed: 3,
      },
      ...["chat:b", "team", "resources", "settings"].map((id) => ({
        id,
        kind: "route" as const,
        label: id,
        closeable: true,
        lastUsed: 4,
      })),
    ],
  };
  const next = appSceneReducer(snapshot, {
    type: "close-others",
    tabId: "chat:a",
    candidateTabIds: ["chat:a", "chat:a2"],
  });
  expect(next.tabs.map((tab) => tab.id)).toEqual([
    "chat:a",
    "chat:b",
    "team",
    "resources",
    "settings",
  ]);
});
