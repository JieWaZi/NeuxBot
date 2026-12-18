import {
  BubbleChatIcon,
  CommandLineIcon,
  FileDiffIcon,
  Files01Icon,
  KanbanIcon,
} from "#affectui/app-shell-icons";
import type {
  WorkspaceSource,
  WorkspaceTool,
} from "#affectui/app-shell-workspace";
import {
  Activity,
  lazy,
  Suspense,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEventHandler,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  Maximize2,
  Minimize2,
  PanelRight,
  Plus,
  type LucideIcon,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import { ChatBrowserView } from "../components/chat-browser-view";
import {
  prefersReducedMotion,
  subscribeReducedMotion,
} from "@/shared/hooks/use-reduced-motion-preference";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";
import { closeTerminal } from "@/shared/platform";
import { Button } from "@/shared/ui/button";
import { useSceneChromeAccessoryTarget } from "@/shared/ui/scene-chrome-portal";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import { ContentLoadingState } from "@/shared/ui/content-loading-state";
import { toast } from "@/shared/ui/sonner";
import { cn } from "@/shared/lib/cn";
import {
  fileName,
  resolveFileReference,
  type ResolvedFileReference,
} from "@/shared/workspace/file-reference";
import {
  matchesWorkspacePath,
  workspacePathAtRoot,
} from "../model/project-files-scope";
import type { ChatCodeReference } from "../runtime/chat-queue-store";
import { useWorkbench } from "./workbench-store";
import {
  isNewBrowserTab,
  workbenchPaneById,
  workbenchPaneWithTab,
  type WorkbenchTab,
} from "./workbench-model";
import type { WorkbenchDropZone, WorkbenchPane } from "./workbench-pane";
import {
  WorkbenchPaneCanvas,
  WorkbenchPaneTabStrip,
} from "./workbench-pane-canvas";
import { paneHeaderGeometry } from "./pane-geometry";
import { workbenchDocumentBuffers } from "./document-buffers";
import type { WorkbenchFileWorkspaceProps } from "./file/workbench-file-workspace";
import type { ScopedGitChangesProps } from "../components/scoped-git-changes";
import { WorkflowRunWorkbenchView } from "./workflow-run-workbench-view";
import { workflowRunContentType } from "./workflow-run-reference";

const WorkspaceFileViewer = lazy(async () => ({
  default: (await import("../components/workspace-file-viewer"))
    .WorkspaceFileViewer,
}));
const WorkbenchFileWorkspace = lazy(async () => ({
  default: (await import("./file/workbench-file-workspace"))
    .WorkbenchFileWorkspace,
}));
const ScopedGitChanges = lazy(async () => ({
  default: (await import("../components/scoped-git-changes")).ScopedGitChanges,
}));
const ChatTerminalPanel = lazy(async () => ({
  default: (await import("../components/chat-terminal-panel"))
    .ChatTerminalPanel,
}));
const SideChatWorkbenchView = lazy(async () => ({
  default: (await import("./side-chat-workbench-view")).SideChatWorkbenchView,
}));

export type WorkbenchContentTab = {
  contentId: string;
  title: string;
  icon?: LucideIcon;
  content:
    | ReactNode
    | ((active: boolean, context?: { scopeKey: string }) => ReactNode);
};

type RightWorkbenchProps = {
  /** 单个路由详情由宿主关闭，无文件、终端或新建页签入口。 */
  contentOnly?: boolean;
  parentBusy: boolean;
  chatHistory?: ReactNode;
  contentTab?: WorkbenchContentTab;
  additionalContentTab?: WorkbenchContentTab;
  onAdditionalContentClosed?: () => void;
  animateLayout?: boolean;
  onAddCodeReference?: (reference: ChatCodeReference) => void;
  defaultFileSource?: "project" | "chat";
  allowSideChat?: boolean;
  onDismiss: () => void;
  onOpenFile?: (file: ResolvedFileReference, sourceChatId?: string) => void;
  onOpenURL?: (url: string) => unknown;
  taskBoard?: ReactNode;
  onEmpty: () => void;
  scopeKey: string;
  sourceRoots?: readonly string[];
  parentChatId?: string;
  terminalWorkingDirectory?: string;
  workspaceDirectory: string;
  fileWorkspaceProps?: Omit<
    WorkbenchFileWorkspaceProps,
    "active" | "file" | "onSelectFile"
  >;
  changesProps?: Omit<ScopedGitChangesProps, "active" | "onOpenFile">;
  dismissLabel?: string;
  onHeaderKeyDown?: KeyboardEventHandler<HTMLElement>;
  onVisibleMount?: () => void;
  side?: "left" | "right";
  visible: boolean;
};

export function RightWorkbench({
  contentOnly = false,
  chatHistory,
  contentTab,
  additionalContentTab,
  onAdditionalContentClosed,
  animateLayout = false,
  onAddCodeReference,
  defaultFileSource = "project",
  allowSideChat = true,
  onDismiss,
  onOpenFile,
  onOpenURL,
  taskBoard,
  onEmpty,
  scopeKey,
  sourceRoots,
  parentChatId,
  parentBusy,
  terminalWorkingDirectory,
  workspaceDirectory,
  fileWorkspaceProps,
  changesProps,
  dismissLabel,
  onHeaderKeyDown,
  onVisibleMount,
  side,
  visible,
}: RightWorkbenchProps) {
  const { t } = useTranslation("chat");
  const closeLabel = dismissLabel ?? t("closeRightPanel");
  const chromeAccessoryTarget = useSceneChromeAccessoryTarget();
  const { snapshot, getSnapshot, retainScope, dispatch } =
    useWorkbench(scopeKey);
  const resizePane = useCallback(
    (splitId: string, delta: number) =>
      dispatch({ type: "resize-pane", splitId, delta }),
    [dispatch],
  );
  const panelSide = side ?? snapshot.side;
  // 退出时仅保留当前作用域里的页签、历史和文件画面。原生浏览器、终端等即时停止展示。
  const [presentedScope, setPresentedScope] = useState<string>();
  const leaving =
    !visible &&
    animateLayout &&
    presentedScope === scopeKey &&
    !document.hidden &&
    !prefersReducedMotion();
  if (visible && presentedScope !== scopeKey) setPresentedScope(scopeKey);
  if (!visible && !leaving && presentedScope !== undefined)
    setPresentedScope(undefined);
  useLayoutEffect(() => {
    if (!leaving) return;
    const finish = () => setPresentedScope(undefined);
    const duration = readLayoutMotionTokens("--duration-standard").duration;
    const timeout = window.setTimeout(finish, duration * 1000);
    const unsubscribe = subscribeReducedMotion(finish);
    document.addEventListener("visibilitychange", finish);
    return () => {
      window.clearTimeout(timeout);
      unsubscribe();
      document.removeEventListener("visibilitychange", finish);
    };
  }, [leaving]);
  useLayoutEffect(() => {
    if (visible) onVisibleMount?.();
  }, [onVisibleMount, visible]);

  const draggedTabId = useRef("");
  const [draggingTab, setDraggingTab] = useState(false);
  if (!visible && draggingTab) setDraggingTab(false);
  const [pendingClose, setPendingClose] = useState<{
    scopeKey: string;
    tabs: WorkbenchTab[];
    dirtyTabs: WorkbenchTab[];
  }>();
  const closingTerminals = useRef(new Map<string, Promise<void>>());
  const snapshotRef = useRef(snapshot);
  const scopeRef = useRef(scopeKey);
  const visibleRef = useRef(visible);
  const fileOpenRequest = useRef(0);
  const fileScopeChatId = fileWorkspaceProps?.scopeChatId ?? parentChatId;
  const gitScopeChatId = changesProps?.scopeChatId ?? parentChatId;
  useLayoutEffect(
    () => () => {
      fileOpenRequest.current += 1;
    },
    [scopeKey, fileScopeChatId, gitScopeChatId],
  );
  useLayoutEffect(() => {
    snapshotRef.current = snapshot;
    scopeRef.current = scopeKey;
    visibleRef.current = visible;
  }, [scopeKey, snapshot, visible]);
  const chromePanes = paneHeaderGeometry(snapshot.layout);
  const closeConfirmation =
    pendingClose?.scopeKey === scopeKey ? pendingClose : undefined;
  const finishClose = (tab: WorkbenchTab) => {
    const current = getSnapshot();
    if (
      !current.tabs.some(
        (item) =>
          item.id === tab.id &&
          item.occurrenceId === tab.occurrenceId &&
          item.closeable !== false,
      )
    )
      return;
    const draftKey = `${scopeKey}:${tab.id}`;
    workbenchDocumentBuffers.discard(draftKey);
    if (tab.kind === "files")
      workbenchDocumentBuffers.discardPrefix(`${draftKey}:file:`);
    dispatch({ type: "close", tabId: tab.id });
    if (tab.contentId === additionalContentTab?.contentId) {
      onAdditionalContentClosed?.();
      return;
    }
    if (current.tabs.length === 1 && scopeRef.current === scopeKey) onEmpty();
  };
  const closeTabs = (
    requested: readonly WorkbenchTab[],
    confirmed: readonly WorkbenchTab[] = [],
  ) => {
    const current = getSnapshot();
    const tabs = requested.filter((tab) =>
      current.tabs.some(
        (item) =>
          item.id === tab.id &&
          item.occurrenceId === tab.occurrenceId &&
          item.closeable !== false,
      ),
    );
    const dirtyTabs = tabs.filter((tab) => {
      if (confirmed.includes(tab)) return false;
      const draftKey = `${scopeKey}:${tab.id}`;
      return (
        workbenchDocumentBuffers.isDirty(draftKey) ||
        (tab.kind === "files" &&
          workbenchDocumentBuffers.hasDirtyPrefix(`${draftKey}:file:`))
      );
    });
    if (dirtyTabs.length) {
      setPendingClose({
        scopeKey,
        tabs,
        dirtyTabs: [...confirmed, ...dirtyTabs],
      });
      return;
    }

    const terminals: Promise<void>[] = [];
    for (const tab of tabs) {
      if (tab.kind !== "terminal") {
        finishClose(tab);
        continue;
      }
      let close = closingTerminals.current.get(tab.id);
      if (!close) {
        const releaseScope = retainScope();
        close = closeTerminal(tab.id)
          .then(() => finishClose(tab))
          .catch((cause: unknown) => {
            toast.error(cause instanceof Error ? cause.message : String(cause));
          })
          .finally(() => {
            releaseScope();
            closingTerminals.current.delete(tab.id);
          });
        closingTerminals.current.set(tab.id, close);
      }
      terminals.push(close);
    }
    if (terminals.length) return Promise.all(terminals).then(() => undefined);
  };
  const openPage = (kind: "files" | "changes") => {
    if (kind === "files") {
      fileWorkspaceProps?.onFileSourceChange?.(defaultFileSource);
      dispatch({
        type: "open-page",
        kind,
        fileSource: defaultFileSource,
        title: t("workspace.files"),
      });
    } else {
      dispatch({ type: "open-page", kind, title: t("workspace.diffTab") });
    }
  };
  const openScopedFile = async (
    origin: WorkbenchTab,
    file: {
      name: string;
      path: string;
      sourceChatId?: string;
      fileSource?: "project" | "chat";
    },
    rootPath?: string,
    replaceBrowser = false,
  ) => {
    if (!file.path) return;
    const path = workspacePathAtRoot(rootPath, file.path) ?? file.path;
    const chatId =
      file.sourceChatId ??
      (origin.kind === "changes" ? gitScopeChatId : fileScopeChatId);
    const request = ++fileOpenRequest.current;
    const pending = () =>
      request === fileOpenRequest.current &&
      snapshotRef.current.tabs.some((tab) => tab.id === origin.id);
    try {
      const result = await resolveFileReference(
        { kind: "file", path, raw: path },
        {
          chatId,
          baseDirectory: rootPath ?? "",
          workspaceRoot: rootPath ?? "",
          sourceRoots: rootPath
            ? (fileWorkspaceProps?.sourceRoots ?? sourceRoots ?? [])
            : [],
        },
      );
      if (!pending()) return;
      if (result.status !== "resolved") {
        toast.error(t("fileReference.unavailable"));
        return;
      }
      const draftKey = `${scopeKey}:${origin.id}`;
      const pane = workbenchPaneWithTab(snapshotRef.current.layout, origin.id);
      const replaceFilesTabId =
        replaceBrowser &&
        pane?.activeTabId === origin.id &&
        !workbenchDocumentBuffers.isDirty(draftKey) &&
        !workbenchDocumentBuffers.hasDirtyPrefix(`${draftKey}:file:`)
          ? origin.id
          : undefined;
      if (replaceFilesTabId) {
        workbenchDocumentBuffers.discard(draftKey);
        workbenchDocumentBuffers.discardPrefix(`${draftKey}:file:`);
      }
      const focus = document.activeElement;
      const focusFromOrigin = document
        .getElementById(`workbench-panel-${origin.id}`)
        ?.contains(focus);
      dispatch({
        type: "open-file",
        path: result.file.path,
        rootPath: result.file.rootPath,
        canonicalPath: result.file.canonicalPath,
        fileChatId: chatId,
        fileSource: file.fileSource ?? (rootPath ? "project" : "chat"),
        title: file.name || result.file.name,
        replaceFilesTabId,
        paneId: pane?.id,
      });
      if (focusFromOrigin)
        requestAnimationFrame(() => {
          if (
            !visibleRef.current ||
            request !== fileOpenRequest.current ||
            (document.activeElement !== focus &&
              document.activeElement !== document.body)
          )
            return;
          const { layout, focusedPaneId, tabs } = snapshotRef.current;
          const targetId = workbenchPaneById(
            layout,
            focusedPaneId,
          )?.activeTabId;
          if (
            targetId !== origin.id &&
            tabs.some(
              (tab) =>
                tab.id === targetId &&
                tab.kind === "file" &&
                tab.canonicalPath === result.file.canonicalPath,
            )
          )
            document.getElementById(`workbench-tab-${targetId}`)?.focus();
        });
    } catch {
      if (pending()) toast.error(t("fileReference.unavailable"));
    }
  };
  // 只在用户按下加号时聚焦地址框，恢复工作台或切换已有标签时保留原焦点。
  const pendingNewTabPane = useRef<string | null>(null);
  useLayoutEffect(() => {
    const paneId = pendingNewTabPane.current;
    pendingNewTabPane.current = null;
    if (!visible || paneId !== snapshot.focusedPaneId) return;
    const tabId = workbenchPaneById(snapshot.layout, paneId)?.activeTabId;
    if (tabId)
      document
        .getElementById(`workbench-panel-${tabId}`)
        ?.querySelector<HTMLInputElement>("[data-chat-browser-view] input")
        ?.focus({ preventScroll: true });
  }, [snapshot, visible]);
  const openNewTab = (paneId: string) => {
    pendingNewTabPane.current = paneId;
    dispatch({
      type: "open-browser",
      title: t("workbench.newTab"),
      newTab: true,
      rootPath: workspaceDirectory,
      paneId,
    });
  };
  const openTerminal =
    parentChatId && terminalWorkingDirectory
      ? () =>
          dispatch({
            type: "open-terminal",
            title: t("terminal"),
            rootPath: terminalWorkingDirectory,
          })
      : undefined;
  const openSideChat =
    parentChatId && allowSideChat
      ? () =>
          dispatch({
            type: "open-sidechat",
            title: t("workbench.sideChat"),
            parentChatId,
          })
      : undefined;
  const openTaskBoard = (paneId?: string) =>
    dispatch({
      type: "open-task-board",
      title: t("team:taskBoard.boardTitle"),
      paneId,
    });
  const focusTab = (tab: WorkbenchTab) => {
    dispatch({ type: "focus", tabId: tab.id });
  };
  const toolsFor = (paneId: string): WorkspaceTool[] => {
    const files = fileWorkspaceProps && {
      id: "files",
      label: t("workspace.files"),
      icon: Files01Icon,
      onOpen: () => openPage("files"),
    };
    const changes = changesProps && {
      id: "changes",
      label: t("workspace.diffTab"),
      icon: FileDiffIcon,
      onOpen: () => openPage("changes"),
    };
    const terminal = openTerminal && {
      id: "terminal",
      label: t("terminal"),
      icon: CommandLineIcon,
      onOpen: openTerminal,
    };
    const sideChat = openSideChat && {
      id: "sidechat",
      label: t("workbench.sideChat"),
      icon: BubbleChatIcon,
      onOpen: openSideChat,
    };
    const board = taskBoard
      ? {
          id: "board",
          label: t("team:taskBoard.boardTitle"),
          icon: KanbanIcon,
          onOpen: () => openTaskBoard(paneId),
        }
      : undefined;
    return [changes, files, terminal, sideChat, board].filter(
      (tool) => tool !== undefined,
    );
  };
  const recentSources = (origin: WorkbenchTab): WorkspaceSource[] =>
    snapshot.recent.map((item) => {
      if (item.kind === "browser" && item.url) {
        const url = new URL(item.url);
        const title =
          item.title &&
          item.title !== t("workbench.newTab") &&
          item.title !== t("browser") &&
          item.title !== url.host &&
          !/^https?:/i.test(item.title)
            ? item.title
            : url.host + (url.pathname === "/" ? "" : url.pathname);
        return {
          id: url.href,
          title,
          source: title === url.host ? t("browser") : url.host,
          mark: url.hostname.replace(/^www\./i, ""),
          onOpen: () =>
            dispatch({
              type: "open-browser",
              title,
              url: url.href,
              rootPath: origin.rootPath ?? workspaceDirectory,
            }),
        };
      }
      const path = item.path ?? "";
      const name = fileName(path);
      return {
        id: item.contentId,
        title: item.title || name,
        source: path === name ? fileName(item.rootPath ?? "") : path,
        onOpen: () => {
          const existing = getSnapshot().tabs.find(
            (tab) =>
              tab.kind === "file" &&
              tab.contentId === item.contentId &&
              tab.fileMode !== "diff",
          );
          if (existing) {
            focusTab(existing);
            return;
          }
          void openScopedFile(
            origin,
            {
              name,
              path,
              sourceChatId: item.fileChatId,
              fileSource: item.fileSource,
            },
            item.rootPath,
          );
        },
      };
    });
  const renderPaneTabs = (pane: WorkbenchPane) => (
    <WorkbenchPaneTabStrip
      active={visible && snapshot.focusedPaneId === pane.id}
      scopeKey={scopeKey}
      pane={pane}
      tabs={
        contentOnly
          ? snapshot.tabs.map((tab) => ({ ...tab, closeable: true }))
          : snapshot.tabs
      }
      contentTab={contentTab}
      additionalContentTab={additionalContentTab}
      draggedTabId={draggedTabId}
      onClose={(tab) => (contentOnly ? onDismiss() : closeTabs([tab]))}
      onCloseOthers={(tab) => {
        void closeTabs(getSnapshot().tabs.filter((item) => item.id !== tab.id));
      }}
      onCloseAll={() => {
        if (contentOnly) return onDismiss();
        void closeTabs(getSnapshot().tabs);
      }}
      onDragStateChange={setDraggingTab}
      onFocus={focusTab}
      onFocusPane={(paneId) => {
        if (snapshotRef.current.focusedPaneId !== paneId)
          dispatch({ type: "focus-pane", paneId });
      }}
      onMove={(tabId, paneId, beforeTabId) =>
        dispatch({
          type: "move-tab",
          tabId,
          targetPaneId: paneId,
          zone: "center",
          beforeTabId,
        })
      }
      onSplit={(tabId, paneId, zone) =>
        dispatch({
          type: "move-tab",
          tabId,
          targetPaneId: paneId,
          zone,
        })
      }
      trailing={
        contentOnly ? null : (
          <Button
            type="button"
            aria-label={t("workbench.addTab")}
            title={t("workbench.addTab")}
            size="icon"
            variant="ghost"
            className="shrink-0"
            onClick={() => openNewTab(pane.id)}
          >
            <Plus />
          </Button>
        )
      }
    />
  );

  const tabHeader = (
    <header
      className={cn(
        "bg-surface-chrome relative flex h-(--shell-titlebar-height) shrink-0 items-center overflow-hidden",
        chromeAccessoryTarget && (visible || leaving) && "min-w-0 flex-1",
      )}
      data-workbench-chrome
      aria-hidden={!visible || undefined}
      inert={!visible}
      data-workbench-layout-motion={animateLayout || undefined}
      onKeyDown={onHeaderKeyDown}
    >
      {chromePanes.map(({ pane, left, width }, index) => (
        <div
          key={pane.id}
          data-workbench-pane-header={pane.id}
          className="workbench-pane-header absolute inset-y-0 flex min-w-0 items-center"
          style={{
            left: `${left}%`,
            width: `${width}%`,
            ...(index === chromePanes.length - 1
              ? {
                  paddingRight: contentOnly
                    ? "calc(var(--spacing-control-md) + 12px)"
                    : "calc(2 * var(--spacing-control-md) + 12px)",
                }
              : {}),
          }}
        >
          {index > 0 ? (
            <span
              aria-hidden="true"
              className="bg-shell-separator pointer-events-none absolute top-1.5 bottom-1.5 left-0 w-px"
            />
          ) : null}
          {renderPaneTabs(pane)}
        </div>
      ))}
      <div
        className="absolute inset-y-0 right-2 z-20 flex items-center gap-1"
        data-desktop-no-drag-region
      >
        {!contentOnly && (
          <Button
            aria-label={
              snapshot.fullscreen
                ? t("workbench.exitFullView")
                : t("workbench.fullView")
            }
            aria-pressed={snapshot.fullscreen}
            size="icon"
            title={
              snapshot.fullscreen
                ? t("workbench.exitFullView")
                : t("workbench.fullView")
            }
            variant="ghost"
            onClick={() =>
              dispatch({
                type: "set-fullscreen",
                fullscreen: !snapshot.fullscreen,
              })
            }
          >
            {snapshot.fullscreen ? <Minimize2 /> : <Maximize2 />}
          </Button>
        )}
        <Button
          aria-label={closeLabel}
          onClick={onDismiss}
          size="icon"
          title={closeLabel}
          type="button"
          variant="ghost"
        >
          <PanelRight aria-hidden="true" strokeWidth={1.5} />
        </Button>
      </div>
    </header>
  );

  const renderTab = (tab: WorkbenchTab, active: boolean) => {
    const tabVisible = active && visible;
    const showContent = active && (visible || leaving);
    if (tab.kind === "chat-history") return showContent ? chatHistory : null;
    if (tab.kind === "content") {
      if (tab.contentReference?.type === workflowRunContentType)
        return (
          <WorkbenchToolPresence active={tabVisible}>
            <WorkflowRunWorkbenchView
              active={tabVisible}
              navigationRevision={tab.navigationRevision}
              reference={tab.contentReference}
              scopeKey={scopeKey}
              title={tab.title}
            />
          </WorkbenchToolPresence>
        );
      const panel =
        tab.contentId === contentTab?.contentId
          ? contentTab
          : tab.contentId === additionalContentTab?.contentId
            ? additionalContentTab
            : undefined;
      return panel ? (
        <WorkbenchToolPresence active={tabVisible}>
          {typeof panel.content === "function"
            ? panel.content(tabVisible, { scopeKey })
            : panel.content}
        </WorkbenchToolPresence>
      ) : null;
    }
    if (tab.kind === "files") {
      const fileSource = tab.fileSource ?? fileWorkspaceProps?.fileSource;
      return fileWorkspaceProps && showContent ? (
        <Suspense
          fallback={
            <ContentLoadingState
              label={t("common:pageLoading")}
              className="h-full w-full"
            />
          }
        >
          <WorkbenchFileWorkspace
            key={fileSource}
            {...fileWorkspaceProps}
            active={tabVisible}
            fileSource={fileSource ?? "project"}
            onSelectFile={(file, root) =>
              void openScopedFile(tab, file, root, fileSource === "project")
            }
          />
        </Suspense>
      ) : null;
    }
    if (tab.kind === "changes")
      return changesProps ? (
        <WorkbenchDiff
          key={JSON.stringify([
            scopeKey,
            changesProps.preferredRoot,
            changesProps.preferredRepository,
            tab.navigationRevision,
          ])}
          {...changesProps}
          active={tabVisible}
          onOpenFile={(root, path) =>
            void openScopedFile(tab, { name: fileName(path), path }, root)
          }
        />
      ) : null;
    if (tab.kind === "browser") {
      const startPane =
        tabVisible && isNewBrowserTab(tab.url)
          ? workbenchPaneWithTab(snapshot.layout, tab.id)
          : undefined;
      return (
        <ChatBrowserView
          active={tabVisible}
          chatId={parentChatId}
          tools={startPane ? toolsFor(startPane.id) : undefined}
          sources={startPane ? recentSources(tab) : undefined}
          onFocusStart={
            startPane && startPane.id !== snapshot.focusedPaneId
              ? () => dispatch({ type: "focus-pane", paneId: startPane.id })
              : undefined
          }
          onURLChange={(url) =>
            dispatch({ type: "update-browser-url", tabId: tab.id, url })
          }
          onTitleChange={(title) =>
            dispatch({ type: "update-browser-title", tabId: tab.id, title })
          }
          url={tab.url ?? ""}
          workspaceRoot={tab.rootPath}
        />
      );
    }
    if (tab.kind === "task-board") {
      return (
        <WorkbenchToolPresence active={tabVisible}>
          {taskBoard}
        </WorkbenchToolPresence>
      );
    }
    if (
      tab.kind === "terminal" &&
      terminalWorkingDirectory !== undefined &&
      parentChatId &&
      tab.rootPath
    )
      return (
        <WorkbenchToolPresence active={tabVisible} keepEffects>
          <Suspense
            fallback={
              <ContentLoadingState
                label={t("common:pageLoading")}
                className="h-full w-full"
              />
            }
          >
            <ChatTerminalPanel
              active={tabVisible}
              chatId={parentChatId}
              onSessionBound={(sessionId) =>
                dispatch({ type: "bind-terminal", tabId: tab.id, sessionId })
              }
              ownerKey={tab.id}
              sessionId={tab.terminalSessionId}
              workingDirectory={tab.rootPath}
            />
          </Suspense>
        </WorkbenchToolPresence>
      );
    if (tab.kind === "file" && tab.path && tab.rootPath) {
      if (!showContent) return null;
      const { path, rootPath } = tab;
      const chatId = tab.fileChatId ?? fileScopeChatId;
      const canonicalPath =
        tab.canonicalPath ?? workspacePathAtRoot(rootPath, path) ?? path;
      const isProjectFile =
        tab.fileMode !== "diff" &&
        !tab.executionDiff &&
        fileWorkspaceProps &&
        [
          fileWorkspaceProps.rootPath,
          ...(fileWorkspaceProps.sourceRoots ?? []),
        ].some((root) => matchesWorkspacePath(canonicalPath, root, true));
      const renderFile = (toolbarTarget?: HTMLDivElement | null) => (
        <WorkspaceFileViewer
          highlightLines={tab.fileRange}
          onAddCodeReference={onAddCodeReference}
          onOpenFile={onOpenFile && ((file) => onOpenFile(file, chatId))}
          onOpenURL={onOpenURL}
          path={path}
          rootPath={rootPath}
          fileReference={
            tab.canonicalPath
              ? {
                  path,
                  rootPath,
                  canonicalPath,
                  name: tab.title,
                  displayPath: path,
                }
              : undefined
          }
          draftKey={`${scopeKey}:${tab.id}`}
          scopeChatId={chatId}
          sourceRoots={fileWorkspaceProps?.sourceRoots ?? sourceRoots}
          mode={tab.fileMode}
          executionDiff={tab.executionDiff}
          toolbarTarget={toolbarTarget}
          showLineWrap={isProjectFile}
          projectPreview={isProjectFile && tab.fileSource !== "chat"}
        />
      );
      return (
        <Suspense
          fallback={
            <ContentLoadingState
              label={t("common:pageLoading")}
              className="h-full w-full"
            />
          }
        >
          {isProjectFile ? (
            <WorkbenchFileWorkspace
              {...fileWorkspaceProps}
              active={tabVisible}
              file={{
                path,
                canonicalPath,
                rootPath,
                chatId,
                navigationRevision: tab.navigationRevision,
                render: renderFile,
              }}
              fileSource="project"
              onSelectFile={(file, root) =>
                void openScopedFile(tab, file, root)
              }
            />
          ) : (
            renderFile()
          )}
        </Suspense>
      );
    }
    if (tab.kind === "sidechat" && openSideChat)
      return (
        <WorkbenchToolPresence active={tabVisible} keepEffects>
          <Suspense
            fallback={
              <ContentLoadingState
                label={t("common:pageLoading")}
                className="h-full w-full"
              />
            }
          >
            <SideChatWorkbenchView
              active={tabVisible}
              parentBusy={parentBusy}
              tab={tab}
              onChatCreated={(chatId) =>
                dispatch({ type: "bind-sidechat", tabId: tab.id, chatId })
              }
            />
          </Suspense>
        </WorkbenchToolPresence>
      );
    return null;
  };

  return (
    <div
      className={cn(
        "border-shell-separator bg-surface-scene flex h-full min-h-0 w-full flex-col",
        !snapshot.fullscreen &&
          (panelSide === "left" ? "border-r" : "border-l"),
      )}
      data-right-workbench
    >
      {chromeAccessoryTarget && (visible || leaving)
        ? createPortal(tabHeader, chromeAccessoryTarget)
        : tabHeader}
      <WorkbenchPaneCanvas
        visible={visible}
        layout={snapshot.layout}
        tabs={snapshot.tabs}
        draggedTabId={draggedTabId}
        draggingTab={draggingTab}
        onDragStateChange={setDraggingTab}
        onFocusPane={(paneId) => dispatch({ type: "focus-pane", paneId })}
        onMove={(tabId, paneId, zone: WorkbenchDropZone, beforeTabId) =>
          dispatch({
            type: "move-tab",
            tabId,
            targetPaneId: paneId,
            zone,
            beforeTabId,
          })
        }
        onResize={resizePane}
        onSwap={(splitId) => dispatch({ type: "swap-panes", splitId })}
        renderPaneTabs={renderPaneTabs}
        renderTab={renderTab}
      />
      <Dialog
        open={visible && Boolean(closeConfirmation)}
        onOpenChange={(open) => {
          if (!open) setPendingClose(undefined);
        }}
      >
        <DialogContent
          size="sm"
          title={t("workbench.unsavedTitle")}
          description={
            closeConfirmation && closeConfirmation.dirtyTabs.length > 1
              ? t("workbench.unsavedTabsDescription", {
                  titles: closeConfirmation.dirtyTabs
                    .map(({ title }) => title)
                    .join(", "),
                })
              : t("workbench.unsavedDescription", {
                  title: closeConfirmation?.dirtyTabs[0]?.title ?? "",
                })
          }
        >
          <DialogFooter>
            <Button
              variant="secondary"
              onClick={() => setPendingClose(undefined)}
            >
              {t("workbench.keepEditing")}
            </Button>
            <Button
              variant="danger"
              onClick={() => {
                if (!closeConfirmation) return;
                setPendingClose(undefined);
                void closeTabs(
                  closeConfirmation.tabs,
                  closeConfirmation.dirtyTabs,
                );
              }}
            >
              {t("workbench.discardAndClose")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function WorkbenchDiff({
  active,
  ...props
}: ScopedGitChangesProps & { active: boolean }) {
  const { t } = useTranslation("chat");
  return (
    <WorkbenchToolPresence active={active}>
      <Suspense
        fallback={
          <ContentLoadingState
            label={t("common:pageLoading")}
            className="h-full w-full"
          />
        }
      >
        <ScopedGitChanges {...props} active={active} />
      </Suspense>
    </WorkbenchToolPresence>
  );
}

function WorkbenchToolPresence({
  active,
  keepEffects = false,
  children,
}: {
  active: boolean;
  keepEffects?: boolean;
  children: ReactNode;
}) {
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);
  if (!opened) return null;
  // 原生终端附件和边聊接纳在隐藏期间仍归当前页签所有。
  if (keepEffects) return children;
  return <Activity mode={active ? "visible" : "hidden"}>{children}</Activity>;
}
