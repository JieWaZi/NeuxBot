import type { FileReferenceRequest } from "@/shared/platform";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import "@/shared/i18n";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { ContentVisibility } from "@/shared/lib/content-visibility";
import { WorkspaceFileViewer } from "./workspace-file-viewer";

const editorTargets = vi.hoisted(() => ({
  list: vi.fn(async () => ["vscode", "cursor", "file-manager"] as const),
  open: vi.fn<(input: unknown) => Promise<boolean>>(async () => true),
}));
const nativeView = vi.hoisted(() => ({
  create: vi.fn().mockResolvedValue("html-preview"),
  close: vi.fn().mockResolvedValue(undefined),
}));
const scoped = vi.hoisted(() => ({
  open: vi.fn(async () => ({ id: "scope", root: "/tmp/bot" })),
  stat: vi.fn(async () => ({
    relativePath: "guide.md",
    size: 5,
    version: "version-1",
    modifiedAt: 1,
    mediaType: "text/markdown",
  })),
  read: vi.fn(async () => ({
    relativePath: "guide.md",
    size: 5,
    version: "version-1",
    modifiedAt: 1,
    mediaType: "text/markdown",
    bytes: new TextEncoder().encode("# 初版"),
  })),
  observe: vi.fn(async () => async () => {}),
  saveAs: vi.fn(async () => true),
  openExternal: vi.fn(async () => true),
  write: vi.fn(async () => ({
    resource: {
      relativePath: "guide.md",
      size: 5,
      version: "version-3",
      modifiedAt: 3,
      mediaType: "text/markdown",
    },
    saveRevision: 1,
  })),
}));

const { getChatMessageFileChange, readWorkspaceDiff, readWorkspaceFile } =
  vi.hoisted(() => ({
    getChatMessageFileChange: vi.fn(
      async (_chatId: string, _messageId: string, path: string) => ({
        path,
        comparison: {
          state: "text",
          beforeExists: true,
          afterExists: true,
          hunks: [
            {
              oldStart: 1,
              newStart: 1,
              oldLines: 1,
              newLines: 1,
              lines: [
                { kind: "delete", text: "const value = 1;" },
                { kind: "add", text: "const value = 2;" },
              ],
            },
          ],
        },
      }),
    ),
    readWorkspaceDiff: vi.fn<
      (root: string, relativePath: string) => Promise<never>
    >(async () => {
      throw new Error("当前目录不是 Git 仓库");
    }),
    readWorkspaceFile: vi.fn<
      (
        root: string,
        relativePath: string,
      ) => Promise<{
        name: string;
        relativePath: string;
        kind: "text";
        mediaType: string;
        content: string;
        size: number;
      }>
    >(async () => ({
      name: "main.ts",
      relativePath: "src/main.ts",
      kind: "text",
      mediaType: "text/plain; charset=utf-8",
      content: "export const bot = true;",
      size: 25,
    })),
  }));

vi.mock("./use-browser-surface", async () => {
  const { useEffect, useRef } = await import("react");
  return {
    useBrowserSurface: (props: {
      url: string;
      workspaceRoot: string;
      chatId?: string;
    }) => {
      const hostRef = useRef<HTMLDivElement>(null);
      useEffect(() => {
        const host = hostRef.current;
        if (!host) throw new Error("测试预览容器尚未挂载");
        const rect = host.getBoundingClientRect();
        void nativeView.create(
          props.url,
          { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          props.workspaceRoot,
          props.chatId,
        );
        return () => {
          void nativeView.close("html-preview");
        };
      }, [props.url, props.workspaceRoot, props.chatId]);
      return {
        hostRef,
        browserReady: true,
        error: "",
        runBrowserAction: () => {},
      };
    },
  };
});

vi.mock("@/shared/platform", async () => {
  const { fakeFileReference } = await import("@/test/file-reference-fake");
  return {
    resolveFileReferencePath: async (request: FileReferenceRequest) =>
      fakeFileReference(request),
    isDesktopRuntime: () => true,
    listWorkspaceFileOpenTargets: editorTargets.list,
    openWorkspaceFileTarget: editorTargets.open,
    hasPlatformService: () => true,
    createBrowserView: nativeView.create,
    closeBrowserView: nativeView.close,
    setBrowserViewBounds: vi.fn().mockResolvedValue(undefined),
    setBrowserViewVisible: vi.fn().mockResolvedValue(undefined),
    navigateBrowserView: vi.fn().mockResolvedValue(undefined),
    controlBrowserView: vi.fn().mockResolvedValue(undefined),
    subscribeBrowserNavigation: () => () => {},
    readWorkspaceFile: (root: string, relativePath: string) =>
      readWorkspaceFile(root, relativePath),
    readWorkspaceDiff: (root: string, relativePath: string) =>
      readWorkspaceDiff(root, relativePath),
    openWorkspaceResourceScope: scoped.open,
    statWorkspaceResource: scoped.stat,
    readWorkspaceResource: scoped.read,
    observeWorkspaceResource: scoped.observe,
    saveWorkspaceResourceAs: scoped.saveAs,
    openWorkspaceResourceExternal: scoped.openExternal,
    writeWorkspaceResource: scoped.write,
  };
});

vi.mock("../api/chat-queries", () => ({
  getChatMessageFileChangeOptions: (options: {
    path: { chatId: string; messageId: string };
    query: { path: string };
  }) => ({
    queryKey: ["execution-file-change", options],
    queryFn: () =>
      getChatMessageFileChange(
        options.path.chatId,
        options.path.messageId,
        options.query.path,
      ),
  }),
}));

vi.mock("@/shared/theme", () => ({
  useTheme: () => ({ resolvedTheme: "light" }),
}));

describe("WorkspaceFileViewer", () => {
  it("文件工作台将操作放在顶层工具栏且不重复显示文件名", async () => {
    const toolbarTarget = document.createElement("div");
    document.body.append(toolbarTarget);
    const view = render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <WorkspaceFileViewer
            rootPath="/tmp/project"
            path="guide.md"
            toolbarTarget={toolbarTarget}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    try {
      await waitFor(() =>
        expect(
          toolbarTarget.querySelector("[data-workspace-file-header]"),
        ).not.toBeNull(),
      );
      const header = toolbarTarget.querySelector(
        "[data-workspace-file-header]",
      ) as HTMLElement;
      expect(header).not.toHaveTextContent("guide.md");
      expect(
        within(header).getByRole("button", { name: "编辑 Markdown" }),
      ).toBeVisible();
      expect(
        view.container.querySelector("[data-workspace-file-header]"),
      ).toBeNull();
    } finally {
      view.unmount();
      toolbarTarget.remove();
    }
  });

  it("Markdown 文档链接以文档目录解析并使用共享文件引用展示", async () => {
    const onOpenFile = vi.fn();
    readWorkspaceFile.mockResolvedValueOnce({
      name: "guide.md",
      relativePath: "docs/guide.md",
      kind: "text",
      mediaType: "text/markdown",
      content: "[a.txt](../a.txt)",
      size: 20,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <WorkspaceFileViewer
            rootPath="/project"
            path="docs/guide.md"
            sourceRoots={["/project"]}
            onOpenFile={onOpenFile}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const link = await screen.findByRole("link", { name: "a.txt" });
    expect(link).toHaveAttribute("data-file-path", "../a.txt");
    await userEvent.setup().click(link);
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({
        canonicalPath: "/project/a.txt",
        displayPath: "/project/a.txt",
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("项目 Markdown 的代码与预览用无常驻底色的按钮切换", async () => {
    const user = userEvent.setup();
    readWorkspaceFile.mockResolvedValueOnce({
      name: "guide.md",
      relativePath: "guide.md",
      kind: "text",
      mediaType: "text/markdown",
      content: "# 使用指南",
      size: 16,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <WorkspaceFileViewer
            rootPath="/tmp/project"
            path="guide.md"
            projectPreview
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: "使用指南" }),
    ).toBeInTheDocument();
    const showCode = screen.getByRole("button", { name: "代码" });
    expect(showCode).toHaveAttribute("aria-pressed", "true");
    expect(showCode).not.toHaveClass("bg-button-fill");
    await user.click(showCode);
    expect(
      screen.queryByRole("heading", { name: "使用指南" }),
    ).not.toBeInTheDocument();
    expect(
      document.querySelector("[data-selectable-code-viewer]"),
    ).toHaveTextContent("# 使用指南");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "预览" }));
    expect(
      await screen.findByRole("heading", { name: "使用指南" }),
    ).toBeInTheDocument();
  });

  it("Markdown 文件行号定位切到源码并高亮范围，仍可返回预览", async () => {
    const user = userEvent.setup();
    readWorkspaceFile.mockResolvedValueOnce({
      name: "guide.md",
      relativePath: "guide.md",
      kind: "text",
      mediaType: "text/markdown",
      content: "# 使用指南\n\n第一步\n第二步",
      size: 30,
    });
    const client = new QueryClient();
    const viewer = (highlightLines?: {
      startLine: number;
      endLine: number;
    }) => (
      <QueryClientProvider client={client}>
        <WorkspaceFileViewer
          rootPath="/tmp/project"
          path="guide.md"
          highlightLines={highlightLines}
        />
      </QueryClientProvider>
    );
    const view = render(viewer());
    await screen.findByRole("heading", { name: "使用指南" });
    await user.click(screen.getByRole("button", { name: "代码" }));
    await user.click(screen.getByRole("button", { name: "预览" }));
    await screen.findByRole("heading", { name: "使用指南" });

    view.rerender(viewer({ startLine: 3, endLine: 4 }));
    await waitFor(() =>
      expect(
        Array.from(
          view.container.querySelectorAll("[data-line].bg-primary\\/12"),
        ).map((line) => line.getAttribute("data-line")),
      ).toEqual(["3", "4"]),
    );
    await user.click(screen.getByRole("button", { name: "预览" }));
    expect(
      await screen.findByRole("heading", { name: "使用指南" }),
    ).toBeVisible();
  });

  it("项目源码工具栏保留换行与正文，隐藏新编辑和冗余动作", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <WorkspaceFileViewer
          rootPath="/tmp/project"
          path="src/main.ts"
          projectPreview
        />
      </QueryClientProvider>,
    );
    expect(await screen.findByText("export const bot = true;")).toBeVisible();
    expect(screen.queryByRole("button", { name: "编辑文本" })).toBeNull();
    expect(screen.queryByRole("button", { name: "复制文件内容" })).toBeNull();
    expect(screen.queryByText("25 B")).toBeNull();
    const wrap = screen.getByRole("button", { name: "自动换行" });
    await user.click(wrap);
    expect(wrap).toHaveAttribute("aria-pressed", "true");
  });

  it("项目文件可选已发现的编辑器，随后用它打开同一授权文件", async () => {
    const user = userEvent.setup();
    const preference = "bot.workspace-file-open-target";
    localStorage.removeItem(preference);
    editorTargets.open.mockClear();
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <WorkspaceFileViewer
            rootPath="/tmp/project"
            path="guide.md"
            scopeChatId="chat-1"
            projectPreview
            highlightLines={{ startLine: 4, endLine: 6 }}
          />
        </QueryClientProvider>,
      );
      expect(
        await screen.findByRole("button", { name: "在 VS Code 中打开" }),
      ).toBeVisible();
      await user.click(screen.getByRole("button", { name: "选择外部编辑器" }));
      await user.click(screen.getByRole("menuitemradio", { name: "Cursor" }));
      expect(editorTargets.open).not.toHaveBeenCalled();
      await user.click(
        await screen.findByRole("button", { name: "在 Cursor 中打开" }),
      );
      expect(editorTargets.open).toHaveBeenCalledExactlyOnceWith({
        chatId: "chat-1",
        root: "/tmp/project",
        relativePath: "guide.md",
        line: 4,
        target: "cursor",
      });
    } finally {
      localStorage.removeItem(preference);
    }
  });

  it("只读产出保留代码与预览切换但没有编辑入口", async () => {
    readWorkspaceFile.mockResolvedValueOnce({
      name: "report.md",
      relativePath: "report.md",
      kind: "text",
      mediaType: "text/markdown",
      content: "# 只读报告",
      size: 16,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <WorkspaceFileViewer
            rootPath="/tmp/project"
            path="report.md"
            readOnly
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "只读报告" });
    expect(
      screen.queryByRole("button", { name: "编辑 Markdown" }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "代码" }));
    expect(
      document.querySelector("[data-selectable-code-viewer]"),
    ).toHaveTextContent("# 只读报告");
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    await screen.findByRole("heading", { name: "只读报告" });
  });

  it("编辑 Markdown 时预览当前草稿并可返回同一编辑器", async () => {
    const user = userEvent.setup();
    readWorkspaceFile.mockResolvedValueOnce({
      name: "guide.md",
      relativePath: "guide.md",
      kind: "text",
      mediaType: "text/markdown",
      content: "# 初版",
      size: 8,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <WorkspaceFileViewer rootPath="/tmp/project" path="guide.md" />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "初版" });
    await user.click(screen.getByRole("button", { name: "编辑 Markdown" }));
    const editor = await screen.findByRole(
      "textbox",
      { name: "文件编辑器" },
      { timeout: 5_000 },
    );
    await user.clear(editor);
    await user.type(editor, "# 草稿版本");
    await user.click(screen.getByRole("button", { name: "预览" }));
    expect(
      await screen.findByRole("heading", { name: "草稿版本" }),
    ).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "代码" }));
    const resumed = await screen.findByRole("textbox", {
      name: "文件编辑器",
    });
    expect(resumed).toBe(editor);
    expect(resumed).toHaveValue("# 草稿版本");
  });

  it("HTML 默认代码，预览默认互动并在工具栏切换静态", async () => {
    const user = userEvent.setup();
    nativeView.create.mockClear();
    nativeView.close.mockClear();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(10, 20, 800, 400),
    );
    readWorkspaceFile.mockResolvedValueOnce({
      name: "index.html",
      relativePath: "index.html",
      kind: "text",
      mediaType: "text/html",
      content: "<h1>Hello</h1>",
      size: 14,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <WorkspaceFileViewer rootPath="/tmp/project" path="index.html" />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("button", { name: "预览" })).toBeEnabled();
    expect(nativeView.create).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "预览" }));
    await waitFor(() =>
      expect(nativeView.create).toHaveBeenCalledWith(
        "file:///tmp/project/index.html",
        { x: 10, y: 20, width: 800, height: 400 },
        "/tmp/project",
        undefined,
      ),
    );
    await user.click(screen.getByRole("button", { name: "静态预览" }));
    expect(await screen.findByTitle("静态预览")).toHaveAttribute("sandbox", "");
    await user.click(screen.getByRole("button", { name: "代码" }));
    await waitFor(() =>
      expect(nativeView.close).toHaveBeenCalledWith("html-preview"),
    );
    expect(
      document.querySelector("[data-selectable-code-viewer]"),
    ).toHaveTextContent("<h1>Hello</h1>");
  });
  it("执行文件改动从 Chat JSONL 接口读取且不依赖 Git", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <WorkspaceFileViewer
            mode="diff"
            path="projects/Desktop/hello_world.html"
            rootPath="/tmp/chat"
            executionDiff={{
              chatId: "chat-1",
              messageId: "assistant-1",
            }}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(getChatMessageFileChange).toHaveBeenCalledWith(
        "chat-1",
        "assistant-1",
        "projects/Desktop/hello_world.html",
      ),
    );
    expect(readWorkspaceDiff).not.toHaveBeenCalled();
    expect(screen.queryByText("文件暂时无法读取")).not.toBeInTheDocument();
  });

  it("Markdown 渲染视图选中文字后显示添加到对话", async () => {
    readWorkspaceFile.mockResolvedValueOnce({
      name: "AGENTS.md",
      relativePath: "AGENTS.md",
      kind: "text",
      mediaType: "text/markdown; charset=utf-8",
      content: "# 仓库运行时入口\n\n关联 DevWiki",
      size: 30,
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <WorkspaceFileViewer
            path="AGENTS.md"
            rootPath="/tmp/bot"
            onAddCodeReference={vi.fn()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const heading = await screen.findByText("仓库运行时入口");
    const textNode = heading.firstChild;
    if (!textNode) throw new Error("Markdown 标题缺少文本节点");
    const range = document.createRange();
    range.selectNodeContents(textNode);
    vi.spyOn(range, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 100, 200, 20),
    );
    const selection = window.getSelection();
    selection?.removeAllRanges();
    fireEvent.mouseDown(heading);
    selection?.addRange(range);
    fireEvent.mouseUp(document);

    expect(
      await screen.findByRole("button", { name: "添加到对话" }),
    ).toBeInTheDocument();
    const action = screen.getByRole("button", { name: "添加到对话" });
    expect(action).toHaveClass("whitespace-nowrap");
    expect(
      action.closest("[data-selection-action-popover]")?.parentElement,
    ).toBe(document.body);
  });

  it("多行选区的添加按钮跟随最后一段文字而不是整块外接矩形", async () => {
    readWorkspaceFile.mockResolvedValueOnce({
      name: "AGENTS.md",
      relativePath: "AGENTS.md",
      kind: "text",
      mediaType: "text/markdown",
      content: "# 仓库运行时入口\n\n关联 DevWiki",
      size: 30,
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider delayDuration={0}>
          <WorkspaceFileViewer
            path="AGENTS.md"
            rootPath="/tmp/bot"
            onAddCodeReference={vi.fn()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const heading = await screen.findByText("仓库运行时入口");
    const range = document.createRange();
    range.selectNodeContents(heading);
    vi.spyOn(range, "getBoundingClientRect").mockReturnValue(
      new DOMRect(200, 100, 800, 120),
    );
    vi.spyOn(range, "getClientRects").mockReturnValue([
      new DOMRect(200, 100, 100, 20),
      new DOMRect(220, 200, 60, 20),
    ] as unknown as DOMRectList);
    fireEvent.mouseDown(heading);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    fireEvent.mouseUp(document);
    const action = await screen.findByRole("button", { name: "添加到对话" });
    expect(
      action.closest<HTMLElement>("[data-selection-action-popover]"),
    ).toHaveStyle({
      left: "250px",
      top: "192px",
    });
  });

  it("非 Markdown 文本在 Light DOM 中选择后显示添加到对话", async () => {
    const onAddCodeReference = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <WorkspaceFileViewer
            path="src/main.ts"
            rootPath="/tmp/bot"
            onAddCodeReference={onAddCodeReference}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const textElement = await waitFor(() => {
      const line = document.querySelector<HTMLElement>("[data-code-line]");
      expect(line).toHaveTextContent("export const bot = true;");
      return line;
    });
    if (!textElement) throw new Error("代码行缺少 Light DOM 内容");
    const range = document.createRange();
    range.selectNodeContents(textElement);
    vi.spyOn(range, "getBoundingClientRect").mockReturnValue(
      new DOMRect(100, 100, 200, 20),
    );
    const selection = window.getSelection();
    selection?.removeAllRanges();
    fireEvent.mouseDown(textElement);
    selection?.addRange(range);
    fireEvent.mouseUp(document);

    expect(
      await screen.findByRole("button", { name: "添加到对话" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(
      screen.queryByRole("button", { name: "添加到对话" }),
    ).not.toBeInTheDocument();
    fireEvent(document, new Event("selectionchange"));
    await screen.findByRole("button", { name: "添加到对话" });
    fireEvent.scroll(textElement);
    expect(
      screen.queryByRole("button", { name: "添加到对话" }),
    ).not.toBeInTheDocument();
    fireEvent(document, new Event("selectionchange"));
    await screen.findByRole("button", { name: "添加到对话" });
    fireEvent.click(screen.getByRole("button", { name: "添加到对话" }));
    expect(onAddCodeReference).toHaveBeenCalledWith({
      id: expect.any(String),
      path: "src/main.ts",
      startLine: 1,
      endLine: 1,
      content: "export const bot = true;",
    });
    expect(window.getSelection()?.isCollapsed).toBe(true);
    expect(
      screen.queryByRole("button", { name: "添加到对话" }),
    ).not.toBeInTheDocument();
  });

  it("读取工作区文件并通过 Light DOM 渲染", async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const { container } = render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <WorkspaceFileViewer path="src/main.ts" rootPath="/tmp/bot" />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(container.querySelector("[data-code-line]")).toHaveTextContent(
        "export const bot = true;",
      ),
    );
    const viewer = container.querySelector("[data-selectable-code-viewer]");
    expect(viewer).toHaveTextContent("export const bot = true;");
    expect(viewer?.shadowRoot).toBeNull();
    expect(viewer).toHaveAttribute("data-wrap", "scroll");
    expect(screen.getByRole("button", { name: "编辑文本" })).toBeEnabled();
    expect(readWorkspaceFile).toHaveBeenCalledWith("/tmp/bot", "src/main.ts");

    expect(container.querySelector("[data-workspace-file-header]")).toHaveClass(
      "h-row-navigation",
      "bg-surface",
    );
  });

  it("编辑期间外部版本变化时沿用开始编辑的版本并保留冲突草稿", async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <TooltipProvider delayDuration={0}>
          <WorkspaceFileViewer
            path="guide.md"
            rootPath="/tmp/bot"
            scopeChatId={"a".repeat(32)}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "初版" });
    await user.click(screen.getByRole("button", { name: "编辑 Markdown" }));
    const editor = await screen.findByRole(
      "textbox",
      { name: "文件编辑器" },
      { timeout: 10_000 },
    );
    await user.clear(editor);
    await user.type(editor, "# 我的草稿");

    scoped.stat.mockResolvedValueOnce({
      relativePath: "guide.md",
      size: 5,
      version: "version-2",
      modifiedAt: 2,
      mediaType: "text/markdown",
    });
    scoped.read.mockResolvedValueOnce({
      relativePath: "guide.md",
      size: 5,
      version: "version-2",
      modifiedAt: 2,
      mediaType: "text/markdown",
      bytes: new TextEncoder().encode("# 外部修改"),
    });
    await queryClient.invalidateQueries({
      queryKey: ["workspace-file", "a".repeat(32), "/tmp/bot", "guide.md"],
    });
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent("文件已在外部修改"),
    );
    scoped.write.mockRejectedValueOnce(new Error("conflict"));
    await user.click(screen.getByRole("button", { name: "保存文件" }));
    await waitFor(() =>
      expect(scoped.write).toHaveBeenCalledWith(
        "scope",
        "guide.md",
        "# 我的草稿",
        "version-1",
        expect.any(Number),
        "/tmp/bot",
      ),
    );
    expect(editor).toHaveTextContent("# 我的草稿");
    expect(
      screen.getByRole("button", { name: "保存失败，点击重试" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("conflict");
  });

  it("大文件另存由受限宿主入口处理", async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider delayDuration={0}>
          <WorkspaceFileViewer
            path="guide.md"
            rootPath="/tmp/bot"
            scopeChatId={"a".repeat(32)}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    await screen.findByRole("heading", { name: "初版" });
    await user.click(screen.getByRole("button", { name: "下载文件" }));
    expect(scoped.saveAs).toHaveBeenCalledWith(
      "a".repeat(32),
      "guide.md",
      "/tmp/bot",
    );
    await user.click(
      screen.getByRole("button", { name: "使用系统默认应用打开" }),
    );
    expect(scoped.openExternal).toHaveBeenCalledWith(
      "a".repeat(32),
      "guide.md",
      "/tmp/bot",
    );
  });
});

it("授权位图在隐藏时释放预览地址，在恢复时复用已读取字节", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const metadata = {
    relativePath: "image.png",
    size: 3,
    version: "image-1",
    modifiedAt: 1,
    mediaType: "image/png",
  };
  scoped.read.mockClear();
  scoped.stat.mockResolvedValueOnce(metadata);
  scoped.read.mockResolvedValueOnce({
    ...metadata,
    bytes: new Uint8Array([255, 0, 1]),
  });
  const createObjectURL = vi
    .fn()
    .mockReturnValueOnce("blob:image-one")
    .mockReturnValueOnce("blob:image-two");
  const revokeObjectURL = vi.fn();
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createObjectURL;
      static revokeObjectURL = revokeObjectURL;
    },
  );
  function tree(visible: boolean) {
    return (
      <QueryClientProvider client={client}>
        <ContentVisibility value={visible}>
          <WorkspaceFileViewer
            rootPath="/tmp/bot"
            path="image.png"
            scopeChatId="chat-1"
          />
        </ContentVisibility>
      </QueryClientProvider>
    );
  }
  const view = render(tree(true));
  try {
    const image = await screen.findByRole("img", { name: "image.png" });
    expect(image).toHaveAttribute("src", "blob:image-one");
    view.rerender(tree(false));
    expect(image).not.toHaveAttribute("src");
    expect(revokeObjectURL).toHaveBeenCalledExactlyOnceWith("blob:image-one");
    view.rerender(tree(true));
    expect(image).toHaveAttribute("src", "blob:image-two");
    expect(scoped.read).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(revokeObjectURL).toHaveBeenLastCalledWith("blob:image-two");
  } finally {
    view.unmount();
    vi.unstubAllGlobals();
  }
});

it("保活工作区把自身与上层可见资格传给媒体，切换pane不重建内容", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (active: boolean, parentVisible: boolean) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <ContentVisibility value={parentVisible}>
          <WorkspaceFileViewer
            active={active}
            rootPath="/tmp/project"
            path="src/main.ts"
            toolbarAccessory={
              <ContentVisibility.Consumer>
                {(visible) => (
                  <output data-testid="media-visibility">
                    {String(visible)}
                  </output>
                )}
              </ContentVisibility.Consumer>
            }
          />
        </ContentVisibility>
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(tree(true, true));
  const indicator = await screen.findByTestId("media-visibility");
  expect(indicator).toHaveTextContent("true");
  view.rerender(tree(false, true));
  expect(screen.getByTestId("media-visibility")).toBe(indicator);
  expect(indicator).toHaveTextContent("false");
  view.rerender(tree(true, false));
  expect(indicator).toHaveTextContent("false");
  view.rerender(tree(true, true));
  expect(indicator).toHaveTextContent("true");
  view.unmount();
  client.clear();
});
