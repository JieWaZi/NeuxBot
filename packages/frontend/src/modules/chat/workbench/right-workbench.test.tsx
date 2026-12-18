import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import "@/shared/i18n";
import * as platform from "@/shared/platform";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { parseReference } from "@/shared/workspace/file-reference";
import {
  FileReferenceProvider,
  ReferenceLink,
} from "@/shared/workspace/file-reference-link";
import { useChatWorkspaceBindings } from "../components/use-chat-workspace-bindings";
import { workbenchDocumentBuffers } from "./document-buffers";
import { RightWorkbench } from "./right-workbench";
import { WorkbenchProvider, useWorkbench } from "./workbench-store";

// Native terminals are outside this contract; test the browser's actual tool entry points.
vi.mock("../components/chat-terminal-panel", () => ({
  ChatTerminalPanel: () => <div />,
}));
vi.mock("../components/workspace-file-viewer", () => ({
  WorkspaceFileViewer: ({
    scopeChatId,
    highlightLines,
  }: {
    scopeChatId?: string;
    highlightLines?: { startLine: number; endLine: number };
  }) => (
    <div
      data-testid="file-preview"
      data-chat-id={scopeChatId}
      data-start-line={highlightLines?.startLine}
      data-end-line={highlightLines?.endLine}
    />
  ),
}));
vi.mock("../components/workspace-file-browser", () => ({
  WorkspaceFileBrowser: ({
    onOpenFile,
  }: {
    onOpenFile: (file: { name: string; path: string }) => void;
  }) => (
    <button
      type="button"
      onClick={() => onOpenFile({ name: "note.md", path: "docs/note.md" })}
    >
      note.md
    </button>
  ),
}));

const scopeKey = "chat:right-header";
const storageKey = `bot.right-workbench.${scopeKey}`;
const onEmpty = vi.fn();
const onFileSourceChange = vi.fn();

function State() {
  const { snapshot } = useWorkbench(scopeKey);
  return <output data-testid="state">{JSON.stringify(snapshot)}</output>;
}

function state() {
  return JSON.parse(screen.getByTestId("state").textContent ?? "{}");
}

function Harness({
  withMarkdownReferences,
  queryClient = new QueryClient(),
  ...overrides
}: Partial<ComponentProps<typeof RightWorkbench>> & {
  withMarkdownReferences?: boolean;
  queryClient?: QueryClient;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <WorkbenchProvider>
        <State />
        {withMarkdownReferences ? (
          <MarkdownReferences workbenchVisible={overrides.visible ?? true} />
        ) : null}
        <RightWorkbench
          scopeKey={scopeKey}
          parentBusy={false}
          visible
          workspaceDirectory="/workspace"
          parentChatId="chat-1"
          terminalWorkingDirectory="/workspace"
          fileWorkspaceProps={{
            rootPath: "/workspace",
            scopePath: "/workspace",
            chatFiles: [],
            fileSource: "project",
            onFileSourceChange,
            onDownloadChatFile: async () => {},
            onDeleteChatFile: async () => true,
          }}
          changesProps={{ query: "", rootPath: "/workspace" }}
          taskBoard={<div />}
          onAddCodeReference={() => {}}
          onDismiss={() => {}}
          onEmpty={onEmpty}
          {...overrides}
        />
      </WorkbenchProvider>
    </QueryClientProvider>
  );
}

function mount(overrides: Parameters<typeof Harness>[0] = {}) {
  return render(<Harness {...overrides} />);
}

function MarkdownReferences({
  workbenchVisible = true,
}: {
  workbenchVisible?: boolean;
}) {
  const binding = useChatWorkspaceBindings({
    activeChatId: "chat-1",
    fileSource: "project",
    query: "",
    updateViewState: () => {},
    workspaceDirectory: "/workspace",
    workspaceFiles: [],
    workspacePanelOpen: workbenchVisible,
    workspaceScopeKey: scopeKey,
  });
  return (
    <FileReferenceProvider
      context={{
        chatId: "chat-1",
        baseDirectory: "/workspace",
        workspaceRoot: "/workspace",
        sourceRoots: [],
      }}
      onOpenFile={(file) =>
        binding.openAttachmentFile({ ...file, reference: file })
      }
    >
      {["#L7-L9", "#L12"].map((location) => {
        const reference = parseReference(`docs/note.md${location}`);
        if (!reference) throw new Error("缺少测试文件引用");
        return (
          <ReferenceLink key={location} reference={reference}>
            {location}
          </ReferenceLink>
        );
      })}
    </FileReferenceProvider>
  );
}

function teamFiles(chatId: string) {
  return {
    scopeChatId: chatId,
    rootPath: "/workspace",
    scopePath: "",
    chatFiles: [
      {
        name: "note.md",
        path: "attachments/turn/note.md",
        source: "chat" as const,
      },
    ],
    fileSource: "chat" as const,
    onDownloadChatFile: async () => {},
    onDeleteChatFile: async () => true,
  };
}

function restoreChatFilesPage() {
  const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
  persisted.state.tabs[0] = {
    ...persisted.state.tabs[0],
    kind: "files",
    title: "文件",
    contentId: "page:files:chat",
    fileSource: "chat",
  };
  localStorage.setItem(storageKey, JSON.stringify(persisted));
}

const memberAttachmentResolution = {
  status: "resolved" as const,
  canonicalPath: "/conversations/member-a/attachments/turn/note.md",
  baseDirectory: "/conversations/member-a/attachments",
  workspaceRoot: "/conversations/member-a/attachments",
  sourceRoots: [],
};

beforeEach(() => {
  onEmpty.mockClear();
  onFileSourceChange.mockClear();
  localStorage.setItem(
    storageKey,
    JSON.stringify({
      state: {
        tabs: [
          {
            id: "one",
            kind: "browser",
            title: "First",
            contentId: "browser:one",
            occurrenceId: "one",
            navigationRevision: 1,
          },
          {
            id: "two",
            kind: "browser",
            title: "Second",
            contentId: "browser:two",
            occurrenceId: "two",
            navigationRevision: 1,
          },
        ],
        layout: {
          kind: "pane",
          id: "pane:root",
          tabIds: ["one", "two"],
          activeTabId: "one",
        },
        focusedPaneId: "pane:root",
        fullscreen: false,
        side: "right",
        width: 320,
        customWidth: false,
      },
    }),
  );
});

afterEach(() => {
  localStorage.removeItem(storageKey);
  workbenchDocumentBuffers.discardPrefix(`${scopeKey}:`);
});

describe("右侧工作台顶栏", () => {
  it("生成文件只在可见的会话文件页读取和观察，切到浏览器立即释放", async () => {
    restoreChatFilesPage();
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const reads: AbortSignal[] = [];
    const watches: AbortSignal[] = [];
    const list = vi
      .spyOn(platform, "listChatWorkspaceFiles")
      .mockImplementation(async (_chatId, _root, signal) => {
        if (signal) reads.push(signal);
        return new Promise(() => {});
      });
    const capability = vi
      .spyOn(platform, "hasPlatformService")
      .mockImplementation((service) => service === "workspace");
    const scope = vi
      .spyOn(platform, "openWorkspaceResourceScope")
      .mockResolvedValue({ id: "scope", root: "/workspace" });
    const watch = vi
      .spyOn(platform, "observeWorkspaceResource")
      .mockImplementation(async (_scopeId, _path, _onChange, signal) => {
        if (signal) watches.push(signal);
        return async () => {};
      });
    const harness = (visible: boolean) => (
      <Harness
        queryClient={queryClient}
        visible={visible}
        withMarkdownReferences
      />
    );
    try {
      const view = render(harness(false));
      expect(list).not.toHaveBeenCalled();
      expect(watch).not.toHaveBeenCalled();
      view.rerender(harness(true));
      await waitFor(() => {
        expect(reads).toHaveLength(1);
        expect(watches).toHaveLength(1);
      });
      await user.click(screen.getByRole("tab", { name: "Second" }));
      expect(reads[0]?.aborted).toBe(true);
      expect(watches[0]?.aborted).toBe(true);
      expect(
        queryClient
          .getQueryCache()
          .find({ queryKey: ["chat-workspace-files", "chat-1", "/workspace"] })
          ?.getObserversCount(),
      ).toBe(0);
      await user.click(screen.getByRole("tab", { name: "会话文件" }));
      await waitFor(() => {
        expect(reads).toHaveLength(2);
        expect(watches).toHaveLength(2);
      });
    } finally {
      for (const spy of [list, capability, scope, watch]) spy.mockRestore();
    }
  });

  it("禁用侧聊时，恢复和新建的空白页都隐藏侧聊入口", async () => {
    const user = userEvent.setup();
    mount({ allowSideChat: false });

    expect(await screen.findByRole("heading", { name: "工具" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "侧聊" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "添加工作台标签" }));
    expect(screen.getByRole("heading", { name: "工具" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "侧聊" })).toBeNull();
  });

  it("每次点击加号直接新建空白标签并聚焦地址框，保留已有标签和输入", async () => {
    const user = userEvent.setup();
    mount();
    const add = screen.getByRole("button", { name: "添加工作台标签" });
    const address = () => screen.getByRole("textbox", { name: "浏览器地址" });
    expect(address()).not.toHaveFocus();
    await user.click(add);
    expect(screen.queryByRole("menu")).toBeNull();
    const first = screen.getByRole("tab", { name: "新标签页", selected: true });
    expect(state().tabs).toHaveLength(3);
    expect(address()).toHaveFocus();
    await user.keyboard("example.com");
    await user.click(add);
    expect(state().tabs).toHaveLength(4);
    expect(first).toHaveAttribute("aria-selected", "false");
    expect(address()).toHaveFocus();
    expect(address()).toHaveValue("");
    await user.click(first);
    expect(address()).toHaveValue("example.com");
    expect(first).toHaveFocus();
  });

  it("从 Diff 打开文件时释放读取与观察，返回时恢复审查进度", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient();
    const root = "/workspace";
    const path = "docs/note.md";
    const patchReads: AbortSignal[] = [];
    const watches: AbortSignal[] = [];
    const status = vi.spyOn(platform, "getScopedGitStatus").mockResolvedValue({
      isRepo: true,
      root,
      repositories: [root],
      head: "abcdef1",
      branch: "main",
      entries: [],
    });
    const compare = vi
      .spyOn(platform, "getScopedGitComparison")
      .mockImplementation(
        async (
          _chat,
          _root,
          _repository,
          base,
          filePath,
          _whitespace,
          _previousPath,
          signal,
        ) => {
          if (filePath && signal) {
            patchReads.push(signal);
            return new Promise(() => {});
          }
          return {
            root,
            branch: "main",
            baseRef: base ?? "origin/main",
            entries: [{ path, status: "M", addedLines: 1, deletedLines: 1 }],
          };
        },
      );
    const capability = vi
      .spyOn(platform, "hasPlatformService")
      .mockImplementation((service) => service === "workspace");
    const scope = vi
      .spyOn(platform, "openWorkspaceResourceScope")
      .mockResolvedValue({ id: "scope", root });
    const watch = vi
      .spyOn(platform, "observeWorkspaceResource")
      .mockImplementation(async (_scopeId, _path, _onChange, signal) => {
        if (signal) watches.push(signal);
        return async () => {};
      });
    const resolve = vi
      .spyOn(platform, "resolveWorkspaceResourceReference")
      .mockResolvedValue({
        status: "resolved",
        canonicalPath: `${root}/${path}`,
        workspaceRoot: root,
        baseDirectory: root,
        sourceRoots: [],
      });
    try {
      render(
        <TooltipProvider>
          <Harness
            queryClient={queryClient}
            changesProps={{ query: "", rootPath: root, scopeChatId: "chat-1" }}
          />
        </TooltipProvider>,
      );
      await user.click(screen.getByRole("button", { name: "差异" }));
      await act(async () => vi.dynamicImportSettled());
      await user.click(
        await screen.findByRole("button", { name: "Diff 来源" }),
      );
      await user.click(screen.getByRole("menuitemradio", { name: "未提交" }));

      await user.click(
        await screen.findByRole("button", { name: `展开 ${path}` }),
      );
      await waitFor(() => {
        expect(patchReads).toHaveLength(1);
        expect(watches).toHaveLength(1);
      });
      const diff = screen.getByRole("main", { name: "Git Diff 预览" });
      diff.scrollTop = 120;
      await user.click(screen.getByRole("button", { name: path }));
      await screen.findByRole("tab", { name: "note.md", selected: true });
      expect(screen.queryByRole("main", { name: "Git Diff 预览" })).toBeNull();
      await waitFor(() => {
        expect(patchReads[0]?.aborted).toBe(true);
        expect(watches[0]?.aborted).toBe(true);
      });

      queryClient.removeQueries({
        queryKey: ["scoped-git-status", "chat-1", root, ""],
      });
      await user.click(screen.getByRole("tab", { name: "差异" }));
      expect(
        await screen.findByRole("button", { name: "Diff 来源" }),
      ).toHaveTextContent("未提交");
      expect(
        await screen.findByRole("button", { name: `折叠 ${path}` }),
      ).toHaveAttribute("aria-expanded", "true");
      expect(
        screen.getByRole("main", { name: "Git Diff 预览" }).scrollTop,
      ).toBe(120);
      await waitFor(() => expect(watches).toHaveLength(2));
    } finally {
      for (const spy of [status, compare, capability, scope, watch, resolve])
        spy.mockRestore();
    }
  });

  it("切走文件页签释放预览和目录树，未保存草稿仍可恢复", async () => {
    const user = userEvent.setup();
    const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    persisted.state.tabs[0] = {
      ...persisted.state.tabs[0],
      kind: "file",
      path: "docs/note.md",
      rootPath: "/workspace",
    };
    localStorage.setItem(storageKey, JSON.stringify(persisted));
    const draftKey = `${scopeKey}:one`;
    workbenchDocumentBuffers.begin(draftKey, "saved", "v1");
    workbenchDocumentBuffers.change(draftKey, "unsaved");
    const view = mount();
    expect(await screen.findByTestId("file-preview")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "note.md" })).toBeInTheDocument();

    await user.click(screen.getByRole("tab", { name: "Second" }));
    expect(screen.queryByTestId("file-preview")).not.toBeInTheDocument();
    expect(screen.queryByText("note.md")).not.toBeInTheDocument();
    await user.click(screen.getByRole("tab", { name: "First" }));
    expect(await screen.findByTestId("file-preview")).toBeInTheDocument();

    view.rerender(<Harness visible={false} />);
    expect(screen.queryByTestId("file-preview")).not.toBeInTheDocument();
    expect(workbenchDocumentBuffers.get(draftKey)?.text).toBe("unsaved");
  });

  it("加号跟随页签处于同一滚动区，可从末页签经键盘新建标签页", async () => {
    const user = userEvent.setup();
    mount();
    const track = screen.getByRole("region", { name: "工作台标签" });
    const add = within(track).getByRole("button", { name: "添加工作台标签" });
    expect(
      within(track).getByRole("tab", { name: "Second" }),
    ).toBeInTheDocument();
    expect(
      within(track).queryByRole("button", { name: "完整视图" }),
    ).not.toBeInTheDocument();
    screen.getByRole("tab", { name: "First" }).focus();
    await user.keyboard("{End}");
    expect(screen.getByRole("tab", { name: "Second" })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole("button", { name: "关闭“Second”" })).toHaveFocus();
    await user.tab();
    expect(add).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(
      within(track).getByRole("tab", { name: "新标签页", selected: true }),
    ).toBeVisible();
    expect(screen.getByRole("textbox", { name: "浏览器地址" })).toHaveFocus();
  });

  it("没有可用工具时加号仍直接打开带地址框的新标签页", async () => {
    const user = userEvent.setup();
    mount({
      parentChatId: undefined,
      terminalWorkingDirectory: undefined,
      fileWorkspaceProps: undefined,
      changesProps: undefined,
      taskBoard: undefined,
    });
    await user.click(screen.getByRole("button", { name: "添加工作台标签" }));
    expect(screen.queryByRole("heading", { name: "工具" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "浏览器地址" })).toHaveFocus();
  });

  it("点击未聚焦分屏的加号，在该分屏新建标签，工具沿用原工作目录", async () => {
    const user = userEvent.setup();
    const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    persisted.state.layout = {
      kind: "split",
      id: "split:one",
      direction: "row",
      ratio: 0.5,
      first: {
        kind: "pane",
        id: "pane:root",
        tabIds: ["one"],
        activeTabId: "one",
      },
      second: {
        kind: "pane",
        id: "pane:other",
        tabIds: ["two"],
        activeTabId: "two",
      },
    };
    localStorage.setItem(storageKey, JSON.stringify(persisted));
    mount();
    const otherPaneAdd = screen.getAllByRole("button", {
      name: "添加工作台标签",
    })[1];
    if (!otherPaneAdd) throw new Error("Missing second pane header");
    await user.click(otherPaneAdd);
    expect(state().focusedPaneId).toBe("pane:other");
    expect(state().layout.first.activeTabId).toBe("one");
    const newTab = screen.getByRole("tab", {
      name: "新标签页",
      selected: true,
    });
    const panel = screen
      .getAllByRole("tabpanel")
      .find((item) => item.id === newTab.getAttribute("aria-controls"));
    if (!panel) throw new Error("Missing new tab panel");
    expect(within(panel).getByRole("textbox")).toHaveFocus();
    await user.click(within(panel).getByRole("button", { name: "终端" }));
    const terminal = state().tabs.find(
      (tab: { kind: string }) => tab.kind === "terminal",
    );
    expect(terminal.rootPath).toBe("/workspace");
    expect(state().layout.first.tabIds).toEqual(["one"]);
    expect(state().layout.second.tabIds).toContain(terminal.id);
  });

  it("Tab进入未聚焦pane后同步原pane焦点，Delete关闭恢复其选中tab", async () => {
    const user = userEvent.setup();
    const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    persisted.state.tabs.push({
      id: "three",
      kind: "browser",
      title: "Third",
      contentId: "browser:three",
      occurrenceId: "three",
      navigationRevision: 1,
    });
    persisted.state.layout = {
      kind: "split",
      id: "split:one",
      direction: "row",
      ratio: 0.5,
      first: {
        kind: "pane",
        id: "pane:root",
        tabIds: ["one", "two"],
        activeTabId: "one",
      },
      second: {
        kind: "pane",
        id: "pane:other",
        tabIds: ["three"],
        activeTabId: "three",
      },
    };
    persisted.state.focusedPaneId = "pane:other";
    localStorage.setItem(storageKey, JSON.stringify(persisted));
    mount();
    await user.tab();
    expect(screen.getByRole("tab", { name: "First" })).toHaveFocus();
    expect(state().focusedPaneId).toBe("pane:root");
    await user.keyboard("{Delete}");
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: "Second" })).toHaveFocus(),
    );
    expect(screen.getByRole("tab", { name: "Second" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it.each(["Delete", "Backspace"])(
    "%s关闭当前tab并将焦点交给原有相邻tab",
    async (key) => {
      const user = userEvent.setup();
      mount();
      screen.getByRole("tab", { name: "First" }).focus();
      await user.keyboard(`{${key}}`);
      expect(
        screen.queryByRole("tab", { name: "First" }),
      ).not.toBeInTheDocument();
      await waitFor(() =>
        expect(screen.getByRole("tab", { name: "Second" })).toHaveFocus(),
      );
      expect(onEmpty).not.toHaveBeenCalled();
    },
  );

  it("终端的键盘关闭等待原生释放后才移除tab并恢复焦点", async () => {
    const user = userEvent.setup();
    const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    persisted.state.tabs[0] = {
      ...persisted.state.tabs[0],
      kind: "terminal",
      rootPath: "/workspace",
    };
    localStorage.setItem(storageKey, JSON.stringify(persisted));
    let resolveClose: ((closed: boolean) => void) | undefined;
    const close = vi.spyOn(platform, "closeTerminal").mockImplementation(
      () =>
        new Promise<boolean>((resolve) => {
          resolveClose = resolve;
        }),
    );
    try {
      mount();
      screen.getByRole("tab", { name: "First" }).focus();
      await user.keyboard("{Delete}");
      await act(
        async () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => resolve()),
          ),
      );
      expect(close).toHaveBeenCalledWith("one");
      expect(screen.getByRole("tab", { name: "First" })).toHaveFocus();
      await act(async () => resolveClose?.(true));
      await waitFor(() =>
        expect(screen.getByRole("tab", { name: "Second" })).toHaveFocus(),
      );
      expect(
        screen.queryByRole("tab", { name: "First" }),
      ).not.toBeInTheDocument();
    } finally {
      close.mockRestore();
    }
  });

  it.each(["同pane选择其他tab", "切换其他pane", "隐藏Scene"])(
    "终端关闭等待期间%s后不抢回焦点",
    async (action) => {
      const user = userEvent.setup();
      const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      persisted.state.tabs[0] = {
        ...persisted.state.tabs[0],
        kind: "terminal",
        rootPath: "/workspace",
      };
      persisted.state.tabs.push({
        id: "three",
        kind: "browser",
        title: "Third",
        contentId: "browser:three",
        occurrenceId: "three",
        navigationRevision: 1,
      });
      persisted.state.layout.tabIds.push("three");
      if (action === "切换其他pane") {
        persisted.state.layout = {
          kind: "split",
          id: "split:one",
          direction: "row",
          ratio: 0.5,
          first: {
            kind: "pane",
            id: "pane:root",
            tabIds: ["one", "two"],
            activeTabId: "one",
          },
          second: {
            kind: "pane",
            id: "pane:other",
            tabIds: ["three"],
            activeTabId: "three",
          },
        };
      }
      localStorage.setItem(storageKey, JSON.stringify(persisted));
      let resolveClose: ((closed: boolean) => void) | undefined;
      const close = vi.spyOn(platform, "closeTerminal").mockImplementation(
        () =>
          new Promise<boolean>((resolve) => {
            resolveClose = resolve;
          }),
      );
      try {
        const view = mount();
        screen.getByRole("tab", { name: "First" }).focus();
        await user.keyboard("{Delete}");
        if (action === "隐藏Scene") view.rerender(<Harness visible={false} />);
        else await user.click(screen.getByRole("tab", { name: "Third" }));
        await act(async () => resolveClose?.(true));
        await act(
          async () =>
            new Promise<void>((resolve) =>
              requestAnimationFrame(() => resolve()),
            ),
        );
        expect(
          screen.queryByRole("tab", { name: "First" }),
        ).not.toBeInTheDocument();
        if (action === "隐藏Scene") {
          expect(document.body).toHaveFocus();
        } else {
          expect(screen.getByRole("tab", { name: "Third" })).toHaveAttribute(
            "aria-selected",
            "true",
          );
          expect(screen.getByRole("tab", { name: "Third" })).toHaveFocus();
        }
      } finally {
        close.mockRestore();
      }
    },
  );

  it("右键关闭其他页签保留目标，关闭所有页签只触发一次空态", async () => {
    const user = userEvent.setup();
    mount();

    const second = screen.getByRole("tab", { name: "Second" });
    fireEvent.contextMenu(second);
    await user.click(screen.getByRole("menuitem", { name: "关闭其他页签" }));
    expect(screen.queryByRole("tab", { name: "First" })).toBeNull();
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(onEmpty).not.toHaveBeenCalled();

    second.focus();
    await user.keyboard("{Shift>}{F10}{/Shift}");
    expect(
      screen.getByRole("menuitem", { name: "关闭其他页签" }),
    ).toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("menuitem", { name: "关闭所有页签" }));
    expect(screen.queryByRole("tab")).toBeNull();
    expect(onEmpty).toHaveBeenCalledTimes(1);
  });

  it("关闭全部先确认目标草稿，确认后关闭可关闭的页签", async () => {
    const user = userEvent.setup();
    const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    persisted.state.tabs[0] = { ...persisted.state.tabs[0], closeable: false };
    persisted.state.tabs.push({
      ...persisted.state.tabs[1],
      id: "three",
      contentId: "browser:three",
      occurrenceId: "three",
      title: "Third",
    });
    persisted.state.layout.tabIds.push("three");
    localStorage.setItem(storageKey, JSON.stringify(persisted));
    const draftKey = `${scopeKey}:two`;
    workbenchDocumentBuffers.begin(draftKey, "saved");
    workbenchDocumentBuffers.change(draftKey, "unsaved");
    mount();

    fireEvent.contextMenu(screen.getByRole("tab", { name: "Second" }));
    await user.click(screen.getByRole("menuitem", { name: "关闭所有页签" }));
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    expect(workbenchDocumentBuffers.isDirty(draftKey)).toBe(true);

    fireEvent.contextMenu(screen.getByRole("tab", { name: "Second" }));
    await user.click(screen.getByRole("menuitem", { name: "关闭所有页签" }));
    await user.click(screen.getByRole("button", { name: "丢弃并关闭" }));
    expect(screen.getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("tab", { name: "First" })).toBeInTheDocument();
    expect(workbenchDocumentBuffers.get(draftKey)).toBeUndefined();
    expect(onEmpty).not.toHaveBeenCalled();
  });

  it("中键关闭非选中tab，关闭最后tab仍调用原空态回调", () => {
    mount();
    fireEvent(
      screen.getByRole("tab", { name: "Second" }),
      new MouseEvent("auxclick", { button: 1, bubbles: true }),
    );
    expect(
      screen.queryByRole("tab", { name: "Second" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "First" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent(
      screen.getByRole("tab", { name: "First" }),
      new MouseEvent("auxclick", { button: 1, bubbles: true }),
    );
    expect(onEmpty).toHaveBeenCalledOnce();
  });

  it("Delete关闭仍经过脏文件确认，继续编辑保留原tab", async () => {
    const user = userEvent.setup();
    const persisted = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    persisted.state.tabs[0] = {
      ...persisted.state.tabs[0],
      kind: "file",
      path: "a.md",
      rootPath: "/workspace",
    };
    localStorage.setItem(storageKey, JSON.stringify(persisted));
    workbenchDocumentBuffers.begin(`${scopeKey}:one`, "saved");
    workbenchDocumentBuffers.change(`${scopeKey}:one`, "dirty");
    mount();
    screen.getByRole("tab", { name: "First" }).focus();
    await user.keyboard("{Delete}");
    expect(
      screen.getByRole("dialog", { name: "文件有未保存的修改" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "继续编辑" }));
    expect(screen.getByRole("tab", { name: "First" })).toBeInTheDocument();
    expect(workbenchDocumentBuffers.isDirty(`${scopeKey}:one`)).toBe(true);
  });

  it("文件浏览器打开规范路径后复用已编辑的文件标签", async () => {
    const user = userEvent.setup();
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    stored.state.tabs[0] = {
      ...stored.state.tabs[0],
      kind: "file",
      title: "note.md",
      contentId: "neuxbot-resource://file/absolute/workspace/docs/note.md",
      path: "docs/note.md",
      canonicalPath: "/workspace/docs/note.md",
      rootPath: "/workspace",
    };
    localStorage.setItem(storageKey, JSON.stringify(stored));
    const key = `${scopeKey}:one`;
    workbenchDocumentBuffers.begin(key, "saved");
    workbenchDocumentBuffers.change(key, "dirty");
    const resolve = vi
      .spyOn(platform, "resolveWorkspaceResourceReference")
      .mockResolvedValue({
        status: "resolved",
        canonicalPath: "/workspace/docs/note.md",
        baseDirectory: "/workspace",
        workspaceRoot: "/workspace",
        sourceRoots: [],
      });
    try {
      mount();
      await user.click(screen.getByRole("tab", { name: "Second" }));
      await user.click(screen.getByRole("button", { name: "文件" }));
      await user.click(await screen.findByRole("button", { name: "note.md" }));
      await waitFor(() =>
        expect(state().tabs.map(({ id }: { id: string }) => id)).toEqual([
          "one",
          "two",
        ]),
      );
      expect(screen.getByRole("tab", { name: "note.md" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
      await waitFor(() =>
        expect(screen.getByRole("tab", { name: "note.md" })).toHaveFocus(),
      );
      expect(workbenchDocumentBuffers.get(key)?.text).toBe("dirty");
    } finally {
      resolve.mockRestore();
    }
  });

  it("聊天 Markdown 文件链接保留行范围，并复用同一文件标签", async () => {
    const user = userEvent.setup();
    const resolve = vi
      .spyOn(platform, "resolveWorkspaceResourceReference")
      .mockResolvedValue({
        status: "resolved",
        canonicalPath: "/workspace/docs/note.md",
        workspaceRoot: "/workspace",
        baseDirectory: "/workspace",
        sourceRoots: [],
      });
    try {
      mount({ withMarkdownReferences: true });
      await user.click(screen.getByRole("link", { name: "#L7-L9" }));
      const preview = await screen.findByTestId("file-preview");
      expect(preview).toHaveAttribute("data-start-line", "7");
      expect(preview).toHaveAttribute("data-end-line", "9");
      const fileTab = screen.getByRole("tab", { name: "note.md" });

      await user.click(screen.getByRole("link", { name: "#L12" }));

      await waitFor(() =>
        expect(preview).toHaveAttribute("data-start-line", "12"),
      );
      expect(preview).toHaveAttribute("data-end-line", "12");
      expect(screen.getByRole("tab", { name: "note.md" })).toBe(fileTab);
    } finally {
      resolve.mockRestore();
    }
  });

  it("团队工作台切换成员后，已打开的附件仍以原成员会话读取", async () => {
    const user = userEvent.setup();
    restoreChatFilesPage();
    const resolve = vi
      .spyOn(platform, "resolveWorkspaceResourceReference")
      .mockResolvedValue(memberAttachmentResolution);
    try {
      const view = mount({
        parentChatId: "member-a",
        fileWorkspaceProps: teamFiles("member-a"),
      });
      await user.click(
        await screen.findByRole("treeitem", { name: "note.md" }),
      );
      expect(await screen.findByTestId("file-preview")).toHaveAttribute(
        "data-chat-id",
        "member-a",
      );

      view.rerender(
        <Harness
          parentChatId="member-b"
          fileWorkspaceProps={teamFiles("member-b")}
        />,
      );

      expect(screen.getByTestId("file-preview")).toHaveAttribute(
        "data-chat-id",
        "member-a",
      );
    } finally {
      resolve.mockRestore();
    }
  });

  it("团队工作台切换成员时丢弃原成员尚未完成的附件打开请求", async () => {
    const user = userEvent.setup();
    restoreChatFilesPage();
    let finish: (result: typeof memberAttachmentResolution) => void = () => {};
    const pending = new Promise<typeof memberAttachmentResolution>(
      (resolve) => {
        finish = resolve;
      },
    );
    const resolve = vi
      .spyOn(platform, "resolveWorkspaceResourceReference")
      .mockReturnValue(pending);
    try {
      const view = mount({
        parentChatId: "member-a",
        fileWorkspaceProps: teamFiles("member-a"),
      });
      await user.click(
        await screen.findByRole("treeitem", { name: "note.md" }),
      );
      expect(resolve).toHaveBeenCalledWith(
        "member-a",
        "attachments/turn/note.md",
        "",
      );

      view.rerender(
        <Harness
          parentChatId="member-b"
          fileWorkspaceProps={teamFiles("member-b")}
        />,
      );
      await act(async () => finish(memberAttachmentResolution));

      expect(screen.queryByRole("tab", { name: "note.md" })).toBeNull();
      expect(screen.getByRole("tab", { name: "会话文件" })).toHaveAttribute(
        "aria-selected",
        "true",
      );
    } finally {
      resolve.mockRestore();
    }
  });
});
