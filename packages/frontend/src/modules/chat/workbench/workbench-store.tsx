import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { z } from "zod";

import {
  emptyWorkbenchState,
  projectWorkbench,
  recentWorkbenchTabs,
  reduceWorkbench,
  type WorkbenchCommand,
  type WorkbenchState,
} from "./workbench-model";
import { workbenchPanes, type WorkbenchNode } from "./workbench-pane";
import {
  preventUnloadWithDirtyDrafts,
  workbenchDocumentBuffers,
} from "./document-buffers";

const storagePrefix = "bot.right-workbench.";
const widthStorageKey = "bot.right-workbench-width";
export const workbenchMinWidth = 240;
export const workbenchDefaultWidth = 400;
const tabSchema = z.object({
  id: z.string().min(1),
  kind: z.enum([
    "files",
    "changes",
    "chat-history",
    "browser",
    "terminal",
    "file",
    "sidechat",
    "git-diff",
    "task-board",
    "content",
  ]),
  contentId: z.string().min(1),
  occurrenceId: z.string().min(1),
  navigationRevision: z.int().positive(),
  title: z.string(),
  closeable: z.boolean().optional(),
  contentReference: z
    .object({
      type: z.string().min(1).max(64),
      ids: z.record(z.string().max(64), z.string().max(128)),
    })
    .optional(),
  path: z.string().optional(),
  canonicalPath: z.string().optional(),
  fileChatId: z.string().optional(),
  rootPath: z.string().optional(),
  fileSource: z.enum(["project", "chat"]).optional(),
  fileMode: z.enum(["preview", "diff"]).optional(),
  fileRange: z
    .object({ startLine: z.int().positive(), endLine: z.int().positive() })
    .optional(),
  executionDiff: z
    .object({ chatId: z.string(), messageId: z.string() })
    .optional(),
  url: z.string().optional(),
  chatId: z.string().optional(),
  parentChatId: z.string().optional(),
  createRequestId: z.string().optional(),
  terminalSessionId: z.string().optional(),
});
const nodeSchema: z.ZodType<WorkbenchNode> = z.lazy(() =>
  z.union([
    z.object({
      kind: z.literal("pane"),
      id: z.string().min(1),
      tabIds: z.array(z.string().min(1)).max(64),
      activeTabId: z.string().optional(),
    }),
    z.object({
      kind: z.literal("split"),
      id: z.string().min(1),
      direction: z.enum(["row", "column"]),
      ratio: z.number().finite().min(0.08).max(0.92),
      first: nodeSchema,
      second: nodeSchema,
    }),
  ]),
);

const stateSchema = z.object({
  tabs: z.array(tabSchema).max(64),
  layout: nodeSchema,
  focusedPaneId: z.string().min(1),
  fullscreen: z.boolean(),
  side: z.enum(["left", "right"]).optional(),
});
const persistedSchema = z.object({ state: stateSchema });

export function restoreWorkbenchState(
  raw: unknown,
): WorkbenchState | undefined {
  let result;
  try {
    result = persistedSchema.safeParse(raw);
  } catch {
    return undefined;
  }
  if (!result.success) return undefined;
  const state = result.data.state;
  const nodeIds = new Set<string>();
  let nodeCount = 0;
  const visit = (node: WorkbenchNode): boolean => {
    nodeCount += 1;
    if (nodeCount > 127 || nodeIds.has(node.id)) return false;
    nodeIds.add(node.id);
    return node.kind === "pane" || (visit(node.first) && visit(node.second));
  };
  if (!visit(state.layout)) return undefined;
  const panes = workbenchPanes(state.layout);
  const tabIds = state.tabs.map((tab) => tab.id);
  const placedIds = panes.flatMap((pane) => pane.tabIds);
  if (
    state.tabs.some(
      (tab) =>
        tab.kind === "content" &&
        (tab.closeable === false
          ? Boolean(tab.contentReference)
          : tab.closeable !== true || !tab.contentReference),
    ) ||
    new Set(tabIds).size !== tabIds.length ||
    new Set(state.tabs.map((tab) => tab.contentId)).size !== tabIds.length ||
    state.tabs.filter(
      (tab) => tab.kind === "content" && tab.closeable === false,
    ).length > 1 ||
    new Set(placedIds).size !== placedIds.length ||
    tabIds.length !== placedIds.length ||
    tabIds.some((id) => !placedIds.includes(id)) ||
    !panes.some((pane) => pane.id === state.focusedPaneId) ||
    panes.some(
      (pane) =>
        (pane.activeTabId !== undefined &&
          !pane.tabIds.includes(pane.activeTabId)) ||
        (pane.tabIds.length > 0 && pane.activeTabId === undefined),
    ) ||
    (state.layout.kind === "split" &&
      panes.some((pane) => pane.tabIds.length === 0)) ||
    (tabIds.length === 0 && state.fullscreen)
  )
    return undefined;

  const restored = projectWorkbench({
    ...emptyWorkbenchState(),
    ...state,
    side: state.side ?? "right",
    tabs: state.tabs.flatMap(({ kind, ...tab }) =>
      kind === "git-diff"
        ? []
        : [{ ...tab, kind, occurrenceId: crypto.randomUUID() }],
    ),
  });
  // 旧补丁页使用普通关闭规则修复分屏和选中项。
  restored.recent = recentWorkbenchTabs(restored.tabs.toReversed());
  return state.tabs
    .filter((tab) => tab.kind === "git-diff")
    .reduce(
      (layout, tab) =>
        reduceWorkbench(layout, { type: "close", tabId: tab.id }),
      restored,
    );
}

function readState(scopeKey: string): WorkbenchState {
  try {
    const raw = localStorage.getItem(storagePrefix + scopeKey);
    if (!raw) return emptyWorkbenchState();
    const restored = restoreWorkbenchState(JSON.parse(raw));
    if (!restored) throw new Error("Invalid workbench layout");
    return restored;
  } catch {
    try {
      localStorage.removeItem(storagePrefix + scopeKey);
    } catch {
      // An unavailable storage backend still leaves a valid in-memory state.
    }
    return emptyWorkbenchState();
  }
}

function readWidth(): number {
  try {
    const raw = localStorage.getItem(widthStorageKey);
    const width = raw === null ? NaN : Number(raw);
    if (Number.isFinite(width) && width >= workbenchMinWidth) return width;
  } catch {
    // 本机存储不可用时仍可在当前窗口调整宽度。
  }
  return workbenchDefaultWidth;
}

export class WorkbenchStore {
  private readonly states = new Map<string, WorkbenchState>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private width = readWidth();
  private readonly widthListeners = new Set<() => void>();

  getWidth = (): number => this.width;

  subscribeWidth = (listener: () => void): (() => void) => {
    this.widthListeners.add(listener);
    return () => this.widthListeners.delete(listener);
  };

  setWidth = (value: number): void => {
    if (!Number.isFinite(value)) return;
    const width = Math.max(workbenchMinWidth, value);
    if (width === this.width) return;
    this.width = width;
    try {
      localStorage.setItem(widthStorageKey, String(width));
    } catch {
      // 仍更新当前窗口的全局宽度。
    }
    for (const listener of this.widthListeners) listener();
  };

  getSnapshot = (scopeKey: string): WorkbenchState => {
    let state = this.states.get(scopeKey);
    if (!state) {
      state = readState(scopeKey);
      this.states.set(scopeKey, state);
    }
    return state;
  };

  subscribe = (scopeKey: string, listener: () => void): (() => void) => {
    const listeners = this.listeners.get(scopeKey) ?? new Set();
    listeners.add(listener);
    this.listeners.set(scopeKey, listeners);
    return () => {
      if (!listeners.delete(listener) || listeners.size > 0) return;
      this.listeners.delete(scopeKey);
      // StrictMode 与范围交接可在同一轮重新订阅；真正关闭后只保留持久布局。
      queueMicrotask(() => {
        if (
          !this.listeners.has(scopeKey) &&
          !workbenchDocumentBuffers.hasDirtyPrefix(`${scopeKey}:`)
        )
          this.states.delete(scopeKey);
      });
    };
  };

  private persist(scopeKey: string, state: WorkbenchState): void {
    try {
      localStorage.setItem(
        storagePrefix + scopeKey,
        JSON.stringify({
          state: {
            tabs: state.tabs,
            layout: state.layout,
            focusedPaneId: state.focusedPaneId,
            fullscreen: state.fullscreen,
            side: state.side,
          },
        }),
      );
    } catch {
      // Tabs remain usable while persistence is unavailable.
    }
  }

  /** 首次接纳将当前草稿绑定至 Chat，沿用标签与原生挂载身份。 */
  bindScope = (fromScopeKey: string, toScopeKey: string): void => {
    if (fromScopeKey === toScopeKey) return;
    const state = this.getSnapshot(fromScopeKey);
    this.states.set(toScopeKey, state);
    this.persist(toScopeKey, state);
    try {
      localStorage.removeItem(storagePrefix + fromScopeKey);
    } catch {
      // 内存中的绑定不依赖本地存储可用性。
    }
    // 源快照保留至当前组件完成范围切换，避免接纳期间出现空工作台。
    for (const listener of this.listeners.get(toScopeKey) ?? []) listener();
  };

  dispatch = (scopeKey: string, command: WorkbenchCommand): void => {
    const previous = this.getSnapshot(scopeKey);
    const next = reduceWorkbench(previous, command);
    if (next === previous) return;
    this.states.set(scopeKey, next);
    this.persist(scopeKey, next);
    for (const listener of this.listeners.get(scopeKey) ?? []) listener();
  };
}

const WorkbenchContext = createContext<WorkbenchStore | null>(null);

export function WorkbenchProvider({ children }: { children: ReactNode }) {
  const [store] = useState(() => new WorkbenchStore());
  useEffect(() => {
    window.addEventListener("beforeunload", preventUnloadWithDirtyDrafts);
    return () =>
      window.removeEventListener("beforeunload", preventUnloadWithDirtyDrafts);
  }, []);
  return (
    <WorkbenchContext.Provider value={store}>
      {children}
    </WorkbenchContext.Provider>
  );
}

export function useWorkbench(scopeKey: string) {
  const store = useContext(WorkbenchContext);
  if (!store) throw new Error("Right workbench provider is missing");
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(scopeKey, listener),
    [scopeKey, store],
  );
  const getSnapshot = useCallback(
    () => store.getSnapshot(scopeKey),
    [scopeKey, store],
  );
  const dispatch = useCallback(
    (command: WorkbenchCommand) => store.dispatch(scopeKey, command),
    [scopeKey, store],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    getSnapshot,
    emptyWorkbenchState,
  );
  return {
    snapshot,
    getSnapshot,
    // 异步关闭完成前沿用同一份内存标签身份，切换范围时仍可核对原标签。
    retainScope: () => store.subscribe(scopeKey, () => {}),
    dispatch,
    bindToChat: (chatId: string) => store.bindScope(scopeKey, `chat:${chatId}`),
  };
}

export function useWorkbenchWidth() {
  const store = useContext(WorkbenchContext);
  if (!store) throw new Error("Right workbench provider is missing");
  const width = useSyncExternalStore(
    store.subscribeWidth,
    store.getWidth,
    () => workbenchDefaultWidth,
  );
  return { width, setWidth: store.setWidth };
}
