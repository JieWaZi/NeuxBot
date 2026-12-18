import { absoluteFileAddress, sessionFileAddress } from "./file-address";
import {
  matchesWorkspacePath,
  workspacePathAtRoot,
} from "../model/project-files-scope";
import {
  adjacentWorkbenchPane,
  clampWorkbenchRatio,
  mapWorkbenchPane,
  mapWorkbenchSplit,
  removeWorkbenchPane,
  workbenchPaneById,
  workbenchPaneWithTab,
  workbenchPanes,
  type WorkbenchDropZone,
  type WorkbenchNode,
  type WorkbenchPane,
} from "./workbench-pane";

export {
  workbenchPaneById,
  workbenchPaneWithTab,
  workbenchPanes,
} from "./workbench-pane";
export type {
  WorkbenchDropZone,
  WorkbenchNode,
  WorkbenchPane,
  WorkbenchSplit,
} from "./workbench-pane";

export type WorkbenchContentReference = {
  type: string;
  ids: Record<string, string>;
};

export type FileLineRange = { startLine: number; endLine: number };

/** 每个 Chat 有独立工作台；标签身份、内容身份和挂载实例分别维护。 */
export type WorkbenchTab = {
  id: string;
  kind:
    | "files"
    | "changes"
    | "chat-history"
    | "browser"
    | "terminal"
    | "file"
    | "sidechat"
    | "task-board"
    | "content";
  contentId: string;
  occurrenceId: string;
  navigationRevision: number;
  title: string;
  closeable?: boolean;
  contentReference?: WorkbenchContentReference;
  path?: string;
  canonicalPath?: string;
  rootPath?: string;
  fileSource?: "project" | "chat";
  fileMode?: "preview" | "diff";
  fileRange?: FileLineRange;
  /** 读取与编辑此文件所使用的授权会话。 */
  fileChatId?: string;
  executionDiff?: { chatId: string; messageId: string };
  url?: string;
  chatId?: string;
  parentChatId?: string;
  createRequestId?: string;
  terminalSessionId?: string;
};

export type WorkbenchState = {
  tabs: WorkbenchTab[];
  /** 仅随当前工作台保留的文件和网页访问顺序，关闭页签不持有其挂载实例。 */
  recent: WorkbenchTab[];
  layout: WorkbenchNode;
  focusedPaneId: string;
  fullscreen: boolean;
  side: "left" | "right";
};

export type WorkbenchCommand =
  | {
      type: "open-content";
      contentId: string;
      title: string;
      reference: WorkbenchContentReference;
    }
  | { type: "register-content"; contentId: string; title: string }
  | {
      type: "open-page";
      kind: "files";
      title: string;
      fileSource?: "project" | "chat";
    }
  | { type: "open-page"; kind: "changes" | "chat-history"; title: string }
  | { type: "open-task-board"; title: string; paneId?: string }
  | {
      type: "open-browser";
      title: string;
      url?: string;
      rootPath?: string;
      newTab?: boolean;
      paneId?: string;
    }
  | { type: "open-terminal"; title: string; rootPath: string }
  | {
      type: "open-file";
      path: string;
      canonicalPath?: string;
      rootPath: string;
      title: string;
      mode?: "preview" | "diff";
      fileRange?: FileLineRange;
      fileChatId?: string;
      fileSource?: "project" | "chat";
      executionDiff?: { chatId: string; messageId: string };
      replaceFilesTabId?: string;
      paneId?: string;
    }
  | { type: "open-sidechat"; title: string; parentChatId?: string }
  | { type: "bind-sidechat"; tabId: string; chatId: string }
  | { type: "bind-terminal"; tabId: string; sessionId: string }
  | { type: "update-browser-url"; tabId: string; url: string }
  | { type: "update-browser-title"; tabId: string; title: string }
  | { type: "focus"; tabId: string }
  | { type: "focus-pane"; paneId: string }
  | {
      type: "move-tab";
      tabId: string;
      targetPaneId: string;
      zone: WorkbenchDropZone;
      beforeTabId?: string;
    }
  | { type: "set-pane-ratio"; splitId: string; ratio: number }
  | { type: "resize-pane"; splitId: string; delta: number }
  | { type: "swap-panes"; splitId: string }
  | { type: "close"; tabId: string }
  | {
      type: "rename-file";
      rootPath: string;
      oldPath: string;
      newPath: string;
      oldCanonicalPath?: string;
      newCanonicalPath?: string;
      title: string;
      directory?: boolean;
    }
  | {
      type: "delete-file";
      rootPath: string;
      path: string;
      canonicalPath?: string;
      directory?: boolean;
    }
  | { type: "set-fullscreen"; fullscreen: boolean }
  | { type: "swap-side" };

export function emptyWorkbenchState(): WorkbenchState {
  return {
    tabs: [],
    recent: [],
    layout: { kind: "pane", id: "pane:root", tabIds: [] },
    focusedPaneId: "pane:root",
    fullscreen: false,
    side: "right",
  };
}

export function projectWorkbench(state: WorkbenchState): WorkbenchState {
  const focused = workbenchPaneById(state.layout, state.focusedPaneId);
  if (focused) return state;
  const first = workbenchPanes(state.layout)[0];
  return first ? { ...state, focusedPaneId: first.id } : state;
}

function updatedPane(
  layout: WorkbenchNode,
  paneId: string,
  update: (pane: WorkbenchPane) => WorkbenchPane,
): WorkbenchNode {
  return mapWorkbenchPane(layout, paneId, update);
}

function removeTabFromPane(
  layout: WorkbenchNode,
  pane: WorkbenchPane,
  tabId: string,
): WorkbenchNode {
  const index = pane.tabIds.indexOf(tabId);
  return updatedPane(layout, pane.id, (current) => {
    const tabIds = current.tabIds.filter((id) => id !== tabId);
    return {
      ...current,
      tabIds,
      activeTabId:
        current.activeTabId === tabId
          ? tabIds[Math.min(index, tabIds.length - 1)]
          : current.activeTabId,
    };
  });
}

function insertTabInPane(
  layout: WorkbenchNode,
  paneId: string,
  tabId: string,
  beforeTabId?: string,
): WorkbenchNode {
  return updatedPane(layout, paneId, (pane) => {
    const index = beforeTabId ? pane.tabIds.indexOf(beforeTabId) : -1;
    const tabIds = [...pane.tabIds];
    tabIds.splice(index >= 0 ? index : tabIds.length, 0, tabId);
    return { ...pane, tabIds, activeTabId: tabId };
  });
}

function moveWorkbenchTab(
  state: WorkbenchState,
  tabId: string,
  targetPaneId: string,
  zone: WorkbenchDropZone,
  mint: () => string,
  beforeTabId?: string,
): WorkbenchState {
  const source = workbenchPaneWithTab(state.layout, tabId);
  const target = workbenchPaneById(state.layout, targetPaneId);
  if (!source || !target) return state;
  if (beforeTabId && !target.tabIds.includes(beforeTabId)) return state;
  if (zone === "center" && beforeTabId === tabId) return state;
  if (
    source.id === target.id &&
    source.tabIds.length === 1 &&
    zone !== "center"
  )
    return state;

  let layout = removeTabFromPane(state.layout, source, tabId);
  if (source.id !== target.id && source.tabIds.length === 1)
    layout = removeWorkbenchPane(layout, source.id) ?? layout;

  if (zone === "center") {
    layout = insertTabInPane(layout, targetPaneId, tabId, beforeTabId);
    return projectWorkbench({ ...state, layout, focusedPaneId: targetPaneId });
  }

  const newPane: WorkbenchPane = {
    kind: "pane",
    id: `pane:${mint()}`,
    tabIds: [tabId],
    activeTabId: tabId,
  };
  const newFirst = zone === "left" || zone === "up";
  layout = mapWorkbenchPane(layout, targetPaneId, (pane) => ({
    kind: "split",
    id: `split:${mint()}`,
    direction: zone === "left" || zone === "right" ? "row" : "column",
    ratio: 0.5,
    first: newFirst ? newPane : pane,
    second: newFirst ? pane : newPane,
  }));
  return projectWorkbench({ ...state, layout, focusedPaneId: newPane.id });
}

function closeWorkbenchTab(
  state: WorkbenchState,
  tabId: string,
): WorkbenchState {
  if (state.tabs.find((tab) => tab.id === tabId)?.closeable === false)
    return state;
  const pane = workbenchPaneWithTab(state.layout, tabId);
  if (!pane) return state;
  let layout = removeTabFromPane(state.layout, pane, tabId);
  const nextFocusedPaneId = adjacentWorkbenchPane(state.layout, pane.id)?.id;
  if (pane.tabIds.length === 1 && layout.kind === "split")
    layout = removeWorkbenchPane(layout, pane.id) ?? layout;
  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  const focusedPaneId = workbenchPaneById(layout, state.focusedPaneId)
    ? state.focusedPaneId
    : (nextFocusedPaneId ?? workbenchPanes(layout)[0]?.id ?? "pane:root");
  return projectWorkbench({
    ...state,
    layout,
    focusedPaneId,
    tabs,
    fullscreen: tabs.length > 0 && state.fullscreen,
  });
}

export function isNewBrowserTab(url?: string) {
  return !url || url === "about:blank";
}

function activeWorkbenchTab(state: WorkbenchState): WorkbenchTab | undefined {
  const activeTabId = workbenchPaneById(
    state.layout,
    state.focusedPaneId,
  )?.activeTabId;
  return state.tabs.find((tab) => tab.id === activeTabId);
}

export function reduceWorkbench(
  state: WorkbenchState,
  command: WorkbenchCommand,
  mint: () => string = () => crypto.randomUUID(),
): WorkbenchState {
  const next = applyWorkbenchCommand(state, command, mint);
  if (next === state) return state;
  // 后台网页更新标题时只更新原记录，不能抢到当前访问的文件之前。
  if (command.type === "update-browser-title") {
    const updated = next.tabs.find((item) => item.id === command.tabId);
    if (!updated || !updated.url) return next;
    return {
      ...next,
      recent: next.recent.map((item) =>
        item.id === updated.id && item.url === updated.url ? updated : item,
      ),
    };
  }
  if (
    next.tabs === state.tabs &&
    next.layout === state.layout &&
    next.focusedPaneId === state.focusedPaneId
  )
    return next;
  const tab = activeWorkbenchTab(next);
  if (!tab || tab === activeWorkbenchTab(state)) return next;
  const recent = recentWorkbenchTabs([tab, ...next.recent]);
  return { ...next, recent };
}

/** 同一网址或同一文件只保留最近一次访问。空白页、凭据网址和差异快照不作为入口。 */
export function recentWorkbenchTabs(tabs: readonly WorkbenchTab[]) {
  const seen = new Set<string>();
  const recent: WorkbenchTab[] = [];
  for (const tab of tabs) {
    let key: string;
    if (tab.kind === "browser" && tab.url) {
      const url = URL.parse(tab.url);
      if (
        !url ||
        !["http:", "https:"].includes(url.protocol) ||
        url.username ||
        url.password
      )
        continue;
      key = url.href;
    } else if (
      tab.kind === "file" &&
      tab.rootPath &&
      tab.path &&
      tab.fileMode !== "diff" &&
      !tab.executionDiff
    ) {
      key = tab.contentId;
    } else {
      continue;
    }
    if (seen.has(key)) continue;
    seen.add(key);
    recent.push(tab);
    if (recent.length === 5) break;
  }
  return recent;
}

function applyWorkbenchCommand(
  state: WorkbenchState,
  command: WorkbenchCommand,
  mint: () => string,
): WorkbenchState {
  const open = (
    kind: WorkbenchTab["kind"],
    contentId: string,
    title: string,
    extra: Partial<WorkbenchTab> = {},
    targetPaneId?: string,
    beforeTabId?: string,
  ): WorkbenchState => {
    const existing = state.tabs.find((tab) => tab.contentId === contentId);
    if (existing) {
      const tab = {
        ...existing,
        ...extra,
        navigationRevision: existing.navigationRevision + 1,
      };
      const pane = workbenchPaneWithTab(state.layout, tab.id);
      if (!pane) return state;
      const layout = updatedPane(state.layout, pane.id, (current) => ({
        ...current,
        activeTabId: tab.id,
      }));
      return projectWorkbench({
        ...state,
        layout,
        focusedPaneId: pane.id,
        tabs: state.tabs.map((item) => (item.id === existing.id ? tab : item)),
      });
    }
    const tab: WorkbenchTab = {
      id: mint(),
      kind,
      contentId,
      occurrenceId: mint(),
      navigationRevision: 1,
      title,
      ...extra,
    };
    const paneId =
      (targetPaneId && workbenchPaneById(state.layout, targetPaneId)?.id) ||
      workbenchPaneById(state.layout, state.focusedPaneId)?.id ||
      workbenchPanes(state.layout)[0]?.id ||
      "pane:root";
    const layout = insertTabInPane(state.layout, paneId, tab.id, beforeTabId);
    return projectWorkbench({
      ...state,
      layout,
      focusedPaneId: paneId,
      tabs: [...state.tabs, tab],
    });
  };

  switch (command.type) {
    case "open-content":
      if (
        state.tabs.some(
          (tab) =>
            tab.contentId === command.contentId && tab.closeable === false,
        )
      )
        return state;
      return open("content", command.contentId, command.title, {
        closeable: true,
        contentReference: command.reference,
      });
    case "register-content": {
      // 调用方只贡献一个固定内容槽位，内容身份变化不新增标签。
      const existing = state.tabs.find(
        (tab) => tab.kind === "content" && tab.closeable === false,
      );
      if (!existing)
        return open("content", command.contentId, command.title, {
          closeable: false,
        });
      if (
        existing.contentId === command.contentId &&
        existing.title === command.title &&
        existing.closeable === false
      )
        return state;
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === existing.id
            ? {
                ...tab,
                contentId: command.contentId,
                title: command.title,
                closeable: false,
                navigationRevision:
                  tab.navigationRevision +
                  Number(tab.contentId !== command.contentId),
              }
            : tab,
        ),
      };
    }
    case "open-page":
      if (command.kind === "files")
        return open(
          "files",
          command.fileSource === "chat" ? "page:files:chat" : "page:files",
          command.title,
          { fileSource: command.fileSource },
        );
      return open(command.kind, `page:${command.kind}`, command.title);
    case "open-task-board":
      return open(
        "task-board",
        "page:task-board",
        command.title,
        {},
        command.paneId,
      );
    case "open-browser": {
      if (!command.newTab && command.url) {
        const existing = state.tabs.find(
          (tab) => tab.kind === "browser" && tab.url === command.url,
        );
        // 打开已有网址只切换标签，保留网页的导航与阅读状态。
        if (existing)
          return applyWorkbenchCommand(
            state,
            { type: "focus", tabId: existing.id },
            mint,
          );
      }
      const active = activeWorkbenchTab(state);
      if (
        !command.newTab &&
        active?.kind === "browser" &&
        (!command.url || isNewBrowserTab(active.url))
      ) {
        return open("browser", active.contentId, active.title, {
          title: command.url ? command.title : active.title,
          url: command.url ?? active.url,
          rootPath: command.rootPath ?? active.rootPath,
        });
      }
      const browserId = mint();
      return open(
        "browser",
        `browser:${browserId}`,
        command.title,
        {
          url: command.url ?? "",
          rootPath: command.rootPath,
        },
        command.paneId,
      );
    }
    case "open-terminal": {
      const terminalId = mint();
      return open("terminal", `terminal:${terminalId}`, command.title, {
        rootPath: command.rootPath,
      });
    }
    case "open-file": {
      const browser = state.tabs.find(
        (tab) =>
          tab.id === command.replaceFilesTabId &&
          tab.kind === "files" &&
          tab.closeable !== false,
      );
      const browserPane = browser
        ? workbenchPaneWithTab(state.layout, browser.id)
        : undefined;
      const address = command.canonicalPath
        ? absoluteFileAddress(command.canonicalPath)
        : sessionFileAddress(
            command.fileChatId ?? command.rootPath,
            command.path,
          );
      const contentId = command.executionDiff?.messageId
        ? `${address}?diff=${encodeURIComponent(command.executionDiff.messageId)}`
        : address;
      const existing =
        state.tabs.find((tab) => tab.contentId === contentId) ??
        (command.canonicalPath &&
        !command.executionDiff &&
        command.mode !== "diff"
          ? state.tabs.find(
              (tab) =>
                tab.kind === "file" &&
                tab.fileMode !== "diff" &&
                tab.canonicalPath === command.canonicalPath,
            )
          : undefined);
      const opened = open(
        "file",
        existing?.contentId ?? contentId,
        command.title,
        {
          contentId,
          path: command.path,
          canonicalPath: command.canonicalPath,
          rootPath: command.rootPath,
          fileMode: command.mode,
          fileRange: command.fileRange,
          fileChatId: command.fileChatId ?? existing?.fileChatId,
          fileSource: command.fileSource,
          executionDiff: command.executionDiff,
        },
        browserPane?.id ?? command.paneId,
        browser?.id,
      );
      return browser ? closeWorkbenchTab(opened, browser.id) : opened;
    }
    case "open-sidechat": {
      const sidechatId = mint();
      return open("sidechat", `sidechat:${sidechatId}`, command.title, {
        parentChatId: command.parentChatId,
        createRequestId: mint(),
      });
    }
    case "bind-sidechat":
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === command.tabId && tab.kind === "sidechat"
            ? { ...tab, chatId: command.chatId }
            : tab,
        ),
      };
    case "bind-terminal":
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === command.tabId && tab.kind === "terminal"
            ? { ...tab, terminalSessionId: command.sessionId }
            : tab,
        ),
      };
    case "update-browser-url":
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === command.tabId &&
          tab.kind === "browser" &&
          tab.url !== command.url
            ? {
                ...tab,
                url: command.url,
                // 新网页的标题到达前用域名，避免最近记录沿用前一页标题。
                title: URL.parse(command.url)?.host || tab.title,
              }
            : tab,
        ),
      };
    case "update-browser-title":
      return {
        ...state,
        tabs: state.tabs.map((tab) =>
          tab.id === command.tabId && tab.kind === "browser"
            ? { ...tab, title: command.title }
            : tab,
        ),
      };
    case "focus": {
      const pane = workbenchPaneWithTab(state.layout, command.tabId);
      if (!pane) return state;
      const layout = updatedPane(state.layout, pane.id, (current) => ({
        ...current,
        activeTabId: command.tabId,
      }));
      return projectWorkbench({ ...state, layout, focusedPaneId: pane.id });
    }
    case "focus-pane": {
      if (!workbenchPaneById(state.layout, command.paneId)) return state;
      return projectWorkbench({ ...state, focusedPaneId: command.paneId });
    }
    case "move-tab":
      return moveWorkbenchTab(
        state,
        command.tabId,
        command.targetPaneId,
        command.zone,
        mint,
        command.beforeTabId,
      );
    case "set-pane-ratio": {
      if (!Number.isFinite(command.ratio)) return state;
      const layout = mapWorkbenchSplit(
        state.layout,
        command.splitId,
        (split) =>
          split.ratio === clampWorkbenchRatio(command.ratio)
            ? split
            : { ...split, ratio: clampWorkbenchRatio(command.ratio) },
      );
      return layout === state.layout
        ? state
        : projectWorkbench({ ...state, layout });
    }
    case "resize-pane": {
      if (!Number.isFinite(command.delta)) return state;
      const layout = mapWorkbenchSplit(
        state.layout,
        command.splitId,
        (split) => {
          const ratio = clampWorkbenchRatio(split.ratio + command.delta);
          return ratio === split.ratio ? split : { ...split, ratio };
        },
      );
      return layout === state.layout
        ? state
        : projectWorkbench({ ...state, layout });
    }
    case "swap-panes": {
      const layout = mapWorkbenchSplit(
        state.layout,
        command.splitId,
        (split) =>
          split.direction === "row"
            ? {
                ...split,
                first: split.second,
                second: split.first,
                ratio: 1 - split.ratio,
              }
            : split,
      );
      return layout === state.layout
        ? state
        : projectWorkbench({ ...state, layout });
    }
    case "close":
      return closeWorkbenchTab(state, command.tabId);
    case "rename-file": {
      const rename = (tab: WorkbenchTab) => {
        const canonical =
          tab.canonicalPath ?? workspacePathAtRoot(tab.rootPath, tab.path);
        const oldCanonical =
          command.oldCanonicalPath ??
          workspacePathAtRoot(command.rootPath, command.oldPath);
        const newCanonical =
          command.newCanonicalPath ??
          workspacePathAtRoot(command.rootPath, command.newPath);
        if (
          tab.kind !== "file" ||
          tab.fileMode === "diff" ||
          !canonical ||
          !oldCanonical ||
          !newCanonical ||
          !matchesWorkspacePath(canonical, oldCanonical, command.directory)
        )
          return tab;
        const nextCanonicalPath = `${newCanonical}${canonical.slice(oldCanonical.length)}`;
        const rootPrefix = `${command.rootPath.replaceAll("\\", "/").replace(/\/+$/, "")}/`;
        return {
          ...tab,
          rootPath: command.rootPath,
          path: nextCanonicalPath.slice(rootPrefix.length),
          title: command.directory ? tab.title : command.title,
          canonicalPath: nextCanonicalPath,
          contentId: absoluteFileAddress(nextCanonicalPath),
          navigationRevision: tab.navigationRevision + 1,
        };
      };
      return {
        ...state,
        tabs: state.tabs.map(rename),
        recent: recentWorkbenchTabs(state.recent.map(rename)),
      };
    }
    case "delete-file": {
      const matches = (tab: WorkbenchTab) =>
        tab.kind === "file" &&
        tab.fileMode !== "diff" &&
        matchesWorkspacePath(
          tab.canonicalPath ?? workspacePathAtRoot(tab.rootPath, tab.path),
          command.canonicalPath ??
            workspacePathAtRoot(command.rootPath, command.path),
          command.directory,
        );
      return state.tabs
        .filter(matches)
        .reduce<WorkbenchState>(
          (current, tab) => closeWorkbenchTab(current, tab.id),
          { ...state, recent: state.recent.filter((tab) => !matches(tab)) },
        );
    }
    case "set-fullscreen":
      return { ...state, fullscreen: command.fullscreen };
    case "swap-side":
      return { ...state, side: state.side === "right" ? "left" : "right" };
  }
}
