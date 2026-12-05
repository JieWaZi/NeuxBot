import { describe, expect, it } from "vitest";

import {
  emptyWorkbenchState,
  reduceWorkbench,
  workbenchPaneById,
} from "./workbench-model";
import {
  restoreWorkbenchState,
  WorkbenchStore,
  workbenchDefaultWidth,
} from "./workbench-store";
import { workbenchDocumentBuffers } from "./document-buffers";

function persistedState() {
  let next = 0;
  const mint = () => `id-${++next}`;
  const first = reduceWorkbench(
    emptyWorkbenchState(),
    { type: "open-browser", title: "浏览器", newTab: true },
    mint,
  );
  const second = reduceWorkbench(
    first,
    { type: "open-terminal", title: "终端", rootPath: "/workspace" },
    mint,
  );
  const split = reduceWorkbench(
    second,
    {
      type: "move-tab",
      tabId: first.tabs[0]?.id ?? "",
      targetPaneId: "pane:root",
      zone: "left",
    },
    mint,
  );
  return {
    state: {
      tabs: split.tabs,
      layout: split.layout,
      focusedPaneId: split.focusedPaneId,
      fullscreen: split.fullscreen,
    },
  };
}

describe("工作台状态恢复", () => {
  it("关闭旧 Git 补丁标签时保留 Diff、浏览器和分屏", () => {
    const { state } = persistedState();
    if (state.layout.kind !== "split" || state.layout.second.kind !== "pane")
      throw new Error("缺少测试分屏");
    const tabs = [
      ...state.tabs,
      {
        id: "diff",
        kind: "changes",
        contentId: "page:changes",
        occurrenceId: "diff",
        navigationRevision: 1,
        title: "改动",
      },
      {
        id: "legacy-patch",
        kind: "git-diff",
        contentId: "git-diff:legacy",
        occurrenceId: "legacy-patch",
        navigationRevision: 1,
        title: "a.ts",
      },
    ];
    state.layout.second.tabIds.push("diff", "legacy-patch");
    state.layout.second.activeTabId = "legacy-patch";
    state.focusedPaneId = state.layout.second.id;

    const restored = restoreWorkbenchState({ state: { ...state, tabs } });
    if (!restored) throw new Error("旧布局恢复失败");

    expect(restored?.tabs.map((tab) => tab.kind)).toEqual([
      "browser",
      "terminal",
      "changes",
    ]);
    expect(restored?.layout.kind).toBe("split");
    expect(restored?.focusedPaneId).toBe(state.focusedPaneId);
    expect(
      workbenchPaneById(restored.layout, state.focusedPaneId),
    ).toMatchObject({ activeTabId: "diff" });
  });

  it("未保存文件仍拥有工作区身份，草稿明确丢弃后才释放快照", async () => {
    const scope = "chat:dirty-retention";
    const key = `${scope}:file:document`;
    const store = new WorkbenchStore();
    const stop = store.subscribe(scope, () => {});
    const before = store.getSnapshot(scope);
    workbenchDocumentBuffers.begin(key, "已保存内容");
    workbenchDocumentBuffers.change(key, "未保存草稿");
    stop();
    await Promise.resolve();
    expect(store.getSnapshot(scope)).toBe(before);
    expect(workbenchDocumentBuffers.get(key)?.text).toBe("未保存草稿");
    workbenchDocumentBuffers.discard(key);
    store.subscribe(scope, () => {})();
    await Promise.resolve();
    expect(store.getSnapshot(scope)).not.toBe(before);
  });
  it("最后一个消费者退出后释放内存快照，重开从持久布局恢复新的挂载身份", async () => {
    const scope = "chat:release-last-consumer";
    const store = new WorkbenchStore();
    const first = store.subscribe(scope, () => {});
    const second = store.subscribe(scope, () => {});
    store.dispatch(scope, {
      type: "open-browser",
      title: "浏览器",
      newTab: true,
    });
    const before = store.getSnapshot(scope);
    first();
    await Promise.resolve();
    expect(store.getSnapshot(scope)).toBe(before);
    second();
    const restore = store.subscribe(scope, () => {});
    await Promise.resolve();
    expect(store.getSnapshot(scope)).toBe(before);
    restore();
    await Promise.resolve();
    const reopened = store.getSnapshot(scope);
    expect(reopened.tabs[0]?.id).toBe(before.tabs[0]?.id);
    expect(reopened.tabs[0]?.occurrenceId).not.toBe(
      before.tabs[0]?.occurrenceId,
    );
    localStorage.removeItem(`bot.right-workbench.${scope}`);
  });

  it("重复退出旧消费者不影响后来加入的消费者", async () => {
    const scope = "chat:repeat-release";
    const store = new WorkbenchStore();
    const first = store.subscribe(scope, () => {});
    const before = store.getSnapshot(scope);
    first();
    const second = store.subscribe(scope, () => {});
    first();
    await Promise.resolve();
    expect(store.getSnapshot(scope)).toBe(before);
    second();
    await Promise.resolve();
    expect(store.getSnapshot(scope)).not.toBe(before);
  });
  it("首条接纳绑定正式 Chat 时保留工具身份、布局和选择并保存正式范围", () => {
    const store = new WorkbenchStore();
    const draft = "draft:workflow:first";
    const chat = "chat:accepted";
    store.dispatch(draft, {
      type: "register-content",
      contentId: "workflow-canvas",
      title: "画布",
    });
    store.dispatch(draft, {
      type: "open-browser",
      title: "浏览器",
      newTab: true,
    });
    const before = store.getSnapshot(draft);
    store.bindScope(draft, chat);
    expect(store.getSnapshot(chat)).toBe(before);
    expect(store.getSnapshot(draft)).toBe(before);
    const reopened = new WorkbenchStore().getSnapshot(chat);
    expect(reopened.tabs.map((tab) => tab.id)).toEqual(
      before.tabs.map((tab) => tab.id),
    );
    expect(reopened.layout).toEqual(before.layout);
    expect(localStorage.getItem(`bot.right-workbench.${draft}`)).toBeNull();
    localStorage.removeItem(`bot.right-workbench.${chat}`);
  });
  it("恢复固定内容及所选工具时保持不可关闭规则", () => {
    const content = reduceWorkbench(emptyWorkbenchState(), {
      type: "register-content",
      contentId: "canvas:workflow",
      title: "画布",
    });
    const tools = reduceWorkbench(content, {
      type: "open-browser",
      title: "工具",
      newTab: true,
    });
    const restored = restoreWorkbenchState({ state: tools });
    expect(restored).toBeDefined();
    if (!restored) return;
    expect(restored.tabs[0]?.closeable).toBe(false);
    expect(
      reduceWorkbench(restored, {
        type: "close",
        tabId: restored.tabs[0]?.id ?? "",
      }),
    ).toBe(restored);
    expect(
      workbenchPaneById(restored.layout, restored.focusedPaneId)?.activeTabId,
    ).toBe(tools.tabs[1]?.id);
  });

  it("不恢复含多个固定内容槽位的无效工作台", () => {
    const content = reduceWorkbench(emptyWorkbenchState(), {
      type: "register-content",
      contentId: "canvas:first",
      title: "画布",
    });
    const tab = content.tabs[0];
    expect(tab).toBeDefined();
    if (!tab) return;
    const duplicate = {
      ...tab,
      id: "second",
      occurrenceId: "second-instance",
      contentId: "canvas:next",
    };
    expect(
      restoreWorkbenchState({
        state: {
          ...content,
          tabs: [tab, duplicate],
          layout: {
            kind: "pane",
            id: "pane:root",
            tabIds: [tab.id, duplicate.id],
            activeTabId: duplicate.id,
          },
        },
      }),
    ).toBeUndefined();
  });

  it("旧布局恢复原有标签，全局宽度独立保存和重载", () => {
    const persisted = persistedState();
    const oldKey = "bot.right-workbench.chat:legacy-width";
    const widthKey = "bot.right-workbench-width";
    localStorage.setItem(
      oldKey,
      JSON.stringify({
        ...persisted,
        state: { ...persisted.state, width: 600, customWidth: true },
      }),
    );
    try {
      const store = new WorkbenchStore();
      const oldLayout = store.getSnapshot("chat:legacy-width");
      expect(oldLayout.tabs).toHaveLength(2);
      expect(oldLayout).not.toHaveProperty("width");
      expect(store.getWidth()).toBe(workbenchDefaultWidth);
      store.setWidth(1_080);
      expect(store.getSnapshot("chat:legacy-width")).toBe(oldLayout);
      expect(new WorkbenchStore().getWidth()).toBe(1_080);
    } finally {
      localStorage.removeItem(oldKey);
      localStorage.removeItem(widthKey);
    }
  });

  it("旧状态默认工作台在右侧，新状态恢复左侧布局", () => {
    const persisted = persistedState();
    expect(restoreWorkbenchState(persisted)?.side).toBe("right");
    expect(
      restoreWorkbenchState({
        ...persisted,
        state: { ...persisted.state, side: "left" },
      })?.side,
    ).toBe("left");
  });

  it("恢复嵌套布局和原生身份，只更新前端挂载身份", () => {
    const persisted = persistedState();
    const restored = restoreWorkbenchState(persisted);
    expect(restored?.layout).toEqual(persisted.state.layout);
    expect(restored?.focusedPaneId).toBe(persisted.state.focusedPaneId);
    expect(restored?.tabs.map((tab) => tab.id)).toEqual(
      persisted.state.tabs.map((tab) => tab.id),
    );
    expect(restored?.tabs[0]?.occurrenceId).not.toBe(
      persisted.state.tabs[0]?.occurrenceId,
    );
    expect(
      restored &&
        workbenchPaneById(restored.layout, restored.focusedPaneId)?.activeTabId,
    ).toBe(persisted.state.tabs[0]?.id);
  });

  it("拒绝损坏结构和重复节点、遗漏标签、失效焦点", () => {
    const persisted = persistedState();
    expect(restoreWorkbenchState({ state: null })).toBeUndefined();
    expect(
      restoreWorkbenchState({
        ...persisted,
        state: { ...persisted.state, focusedPaneId: "missing" },
      }),
    ).toBeUndefined();
    expect(
      restoreWorkbenchState({
        ...persisted,
        state: { ...persisted.state, tabs: persisted.state.tabs.slice(1) },
      }),
    ).toBeUndefined();
    if (persisted.state.layout.kind !== "split") return;
    expect(
      restoreWorkbenchState({
        ...persisted,
        state: {
          ...persisted.state,
          layout: {
            ...persisted.state.layout,
            second: {
              ...persisted.state.layout.second,
              id: persisted.state.layout.first.id,
            },
          },
        },
      }),
    ).toBeUndefined();
  });

  it("异常布局不抛错，也不恢复悬空或重复的标签身份", () => {
    const persisted = persistedState();
    expect(
      restoreWorkbenchState({
        ...persisted,
        state: {
          ...persisted.state,
          tabs: persisted.state.tabs.map((tab) => ({
            ...tab,
            contentId: "duplicate",
          })),
        },
      }),
    ).toBeUndefined();
    const cyclic: Record<string, unknown> = { kind: "split", id: "cycle" };
    cyclic.first = cyclic;
    cyclic.second = persisted.state.layout;
    cyclic.direction = "row";
    cyclic.ratio = 0.5;
    expect(
      restoreWorkbenchState({
        ...persisted,
        state: { ...persisted.state, layout: cyclic },
      }),
    ).toBeUndefined();
  });
});
