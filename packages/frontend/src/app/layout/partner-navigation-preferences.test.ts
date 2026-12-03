import { beforeEach, describe, expect, it } from "vitest";

import {
  clampContextSidebarWidth,
  pinnedAppModules,
  forgetTeamThread,
  moveItem,
  readPartnerNavigationPreferences,
  rememberTeamThread,
  reconcilePartnerOrder,
  writePartnerNavigationPreferences,
  type PartnerNavigationPreferences,
} from "./partner-navigation-preferences";

const preferences: PartnerNavigationPreferences = {
  collapsedGroups: {},
  contextSidebarWidth: 240,
  currentPartnerId: "",
  currentRailKey: "",
  globalSidebarCollapsed: false,
  lastTeamThreads: {},
  railExpanded: false,
  railOrder: [],
};

describe("partner navigation preferences", () => {
  beforeEach(() => window.localStorage.clear());

  it("恢复左侧会话视图并对旧偏好使用伙伴视图", () => {
    expect(
      readPartnerNavigationPreferences().conversationSidebarView,
    ).toBeUndefined();
    writePartnerNavigationPreferences({
      ...preferences,
      conversationSidebarView: "conversations",
    });
    expect(readPartnerNavigationPreferences().conversationSidebarView).toBe(
      "conversations",
    );
  });

  it("保留有效手动顺序并把新伙伴追加到末尾", () => {
    expect(
      reconcilePartnerOrder(
        ["waker-a", "waker-b", "waker-c"],
        ["deleted", "waker-b", "waker-a"],
      ),
    ).toEqual(["waker-b", "waker-a", "waker-c"]);
  });

  it("支持拖拽目标稳定排序", () => {
    expect(moveItem(["a", "b", "c"], "c", "a", "before")).toEqual([
      "c",
      "a",
      "b",
    ]);
  });

  it("按可见拖动方向落到目标指定的一侧", () => {
    const stored = ["a", "b", "c", "d"];
    // 分组后的可见顺序是 a/c/b/d，与持久顺序不同。
    expect(moveItem(stored, "c", "b", "after")).toEqual(["a", "b", "c", "d"]);
    expect(moveItem(stored, "b", "c", "before")).toEqual(["a", "b", "c", "d"]);
  });

  it("把上下文侧栏宽度限制在可用范围", () => {
    expect(clampContextSidebarWidth(80)).toBe(216);
    expect(clampContextSidebarWidth(180)).toBe(216);
    expect(clampContextSidebarWidth(284.6)).toBe(285);
    expect(clampContextSidebarWidth(520)).toBe(400);
  });

  it("按团队记住并清理上次会话", () => {
    const remembered = rememberTeamThread(preferences, "team-a", "thread-a");
    expect(remembered.lastTeamThreads).toEqual({ "team-a": "thread-a" });
    expect(forgetTeamThread(remembered, "team-a", "another-thread")).toBe(
      remembered,
    );
    expect(
      forgetTeamThread(remembered, "team-a", "thread-a").lastTeamThreads,
    ).toEqual({});
  });

  it("应用重启后从本地偏好恢复各团队最后会话并丢弃无效值", () => {
    window.localStorage.setItem(
      "bot.partner-navigation",
      JSON.stringify({
        ...preferences,
        lastTeamThreads: {
          "team-a": "thread-a",
          "team-empty": "",
          "team-invalid": 42,
        },
      }),
    );

    expect(readPartnerNavigationPreferences().lastTeamThreads).toEqual({
      "team-a": "thread-a",
    });
  });

  it("旧的身份切换偏好默认显示全部聊天，仍保留侧栏宽度", () => {
    window.localStorage.setItem(
      "bot.partner-navigation",
      JSON.stringify({
        contextSidebarWidth: 999,
        entityMode: "team",
        sidebarCollapsed: true,
      }),
    );

    expect(readPartnerNavigationPreferences()).toMatchObject({
      contextSidebarWidth: 400,
      conversationFilter: undefined,
      globalSidebarCollapsed: false,
    });
    writePartnerNavigationPreferences({
      ...preferences,
      conversationFilter: "team",
    });
    expect(readPartnerNavigationPreferences().conversationFilter).toBe("team");
  });
});

it("旧偏好缺少宽度时使用248且保留伙伴排序、分组和最近团队", () => {
  window.localStorage.setItem(
    "bot.partner-navigation",
    JSON.stringify({
      railOrder: ["waker:b", "waker:a"],
      collapsedGroups: { "waker:a": ["folder:temporary"] },
      lastTeamThreads: { t: "thread" },
      sidebarCollapsed: true,
    }),
  );
  expect(readPartnerNavigationPreferences()).toMatchObject({
    contextSidebarWidth: 248,
    globalSidebarCollapsed: false,
    railOrder: ["waker:b", "waker:a"],
    collapsedGroups: { "waker:a": ["folder:temporary"] },
    lastTeamThreads: { t: "thread" },
  });
  expect(clampContextSidebarWidth(Number.NaN)).toBe(248);
});

it("保留手动侧栏宽度与自动任务取消固定偏好", () => {
  window.localStorage.setItem(
    "bot.partner-navigation",
    JSON.stringify({
      contextSidebarWidth: 320,
      railPins: { "automatic-tasks": false },
    }),
  );
  const saved = readPartnerNavigationPreferences();
  expect(saved.contextSidebarWidth).toBe(320);
  expect(pinnedAppModules(saved.railPins)).toEqual(["usage"]);
});

it("恢复用户的收起选择，并保留实体顺序和已钳制的展开宽度", () => {
  writePartnerNavigationPreferences({
    ...preferences,
    contextSidebarWidth: 88,
    globalSidebarCollapsed: true,
    railOrder: ["waker:b"],
  });
  expect(readPartnerNavigationPreferences()).toMatchObject({
    contextSidebarWidth: 216,
    globalSidebarCollapsed: true,
    railOrder: ["waker:b"],
  });
});

it("Rail默认顺序与pin选择恢复，未知版本的boolean选择仍保留", () => {
  expect(pinnedAppModules()).toEqual(["usage", "automatic-tasks"]);
  window.localStorage.setItem(
    "bot.partner-navigation",
    JSON.stringify({
      railPins: {
        "work-board": true,
        knowledge: true,
        "automatic-tasks": false,
        workflows: false,
        future: true,
        broken: "true",
      },
    }),
  );
  const saved = readPartnerNavigationPreferences();
  expect(saved.railPins).toEqual({
    "work-board": true,
    knowledge: true,
    "automatic-tasks": false,
    workflows: false,
    future: true,
  });
  expect(pinnedAppModules(saved.railPins)).toEqual(["usage", "knowledge"]);
});
