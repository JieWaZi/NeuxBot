import type { ComponentProps, ReactNode } from "react";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  MessageSquare,
  MessageSquareText,
  PanelRight,
  Plus,
} from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  useOptionalAppSceneWorkspace,
  useRouteSceneActive,
} from "@/shared/workspace/app-scene-workspace";
import {
  SceneChromePaneActionsPortal,
  SceneChromePortal,
} from "@/shared/ui/scene-chrome-portal";
import { SceneTabStrip } from "@/shared/ui/scene-tab-strip";
import { Button } from "@/shared/ui/button";
import { CornerLauncherButton } from "@/shared/ui/corner-launcher-button";
import type { ChatSceneOwner } from "@/shared/workspace/app-scene-model";
import type { SceneWorkspace } from "@/shared/workspace/workspace-context";
import type { WorkspaceTab } from "@/shared/workspace/workspace-tab";
import type { StreamState } from "@/shared/api/events";
import { cn } from "@/shared/lib/cn";

import {
  ChatRightPanelHost,
  type ChatRightPanel,
} from "./chat-right-panel-host";
import { OrdinaryConversation } from "../ordinary-conversation/ordinary-conversation";
import { ChatConversation } from "./chat-conversation";
import { ChatSummary } from "./chat-summary";
import { ChatHistoryContentContext } from "./chat-history-navigation";
import { FloatingChat } from "./floating-chat";
import type { ChatScopeKey } from "../model/conversation-identity";
import type { ChatCodeReference } from "../runtime/chat-queue-store";
import { WorkspaceDetailSplit } from "./workspace-detail-split";
import {
  WorkbenchOpeningProvider,
  WorkspaceProjectWorkbench,
} from "./chat-workspace-host";
import type * as WorkbenchExports from "../workbench/right-workbench";
import { useWorkbench } from "../workbench/workbench-store";
import type { WorkbenchFileWorkspaceProps } from "../workbench/file/workbench-file-workspace";
import type { ScopedGitChangesProps } from "./scoped-git-changes";
import { workbenchPaneWithTab } from "../workbench/workbench-model";

import { RightWorkbench, useWorkbenchLayout } from "./route-workbench";

export type ChatWorkspaceAdapter = {
  identity: {
    chatId?: string;
    key: ChatScopeKey;
    scopeKey: string;
    /** 仅伙伴与团队会话提供；空字符串表示等待工作目录。 */
    terminalWorkingDirectory?: string;
    workspaceDirectory: string;
  };
  snapshot: {
    isRunning: boolean;
    pendingApprovalCount: number;
    pendingElicitationCount: number;
    streamState: StreamState;
  };
  thread: ComponentProps<typeof ChatConversation>;
  tabs?: WorkspaceTab[];
};

type CustomChatWorkspaceAdapter = Omit<ChatWorkspaceAdapter, "thread"> & {
  content: ReactNode;
  thread: Pick<
    ChatWorkspaceAdapter["thread"],
    | "linkAdditionalWorkingDirectories"
    | "onOpenFile"
    | "onOpenLink"
    | "wakerName"
  >;
};

/** 主窗口内与共享会话并排的业务内容，不注册为右侧工作台标签。 */
export type ChatWorkspaceMainContent = {
  contentId: string;
  title: string;
  content:
    ReactNode | ((active: boolean, context: { scopeKey: string }) => ReactNode);
  chatExpanded?: boolean;
  resizeLabel?: string;
};

type ChatWorkspaceSurfaceProps = {
  ordinaryConversation?: boolean;
  teamThreadId?: string;
  active?: boolean;
  chatOwner?: ChatSceneOwner;
  mainContent?: ChatWorkspaceMainContent;
  canvasInput?: boolean;
  showSummary?: boolean;
  directoryLabel?: string;
  onNewChat?: () => void;
  chatHistory?: ReactNode;
  activeRightPanel?: ChatRightPanel;
  adapter: ChatWorkspaceAdapter | CustomChatWorkspaceAdapter;
  onAddCodeReference?: (reference: ChatCodeReference) => void;
  onDismissRightPanel: () => void;
  onOpenRightPanel: () => void;
  defaultFileSource?: "project" | "chat";
  allowSideChat?: boolean;
  gitRoots?: readonly string[];
  renderTeamMembers?: (onMemberOpened: () => void) => ReactNode;
  settingsTab?: WorkbenchExports.WorkbenchContentTab;
  requestedSettingsSection?: string;
  onOpenSettingsPanel?: () => void;
  showActivityIndicator?: boolean;
  taskBoard?: ReactNode;
  workspace: SceneWorkspace;
  fileWorkspaceProps?: Omit<
    WorkbenchFileWorkspaceProps,
    "active" | "file" | "onSelectFile"
  >;
  changesProps?: Omit<ScopedGitChangesProps, "active">;
};

const projectCatalogContentId = "workspace-project-catalog";

/** Chat、Team 与 Workflow 共用会话内容和可交换位置的工作台。 */
export function ChatWorkspaceSurface({
  ordinaryConversation = false,
  teamThreadId,
  active = true,
  chatOwner,
  mainContent,
  canvasInput,
  showSummary = true,
  directoryLabel,
  onNewChat,
  chatHistory,
  activeRightPanel,
  adapter,
  onAddCodeReference,
  onDismissRightPanel,
  onOpenRightPanel,
  defaultFileSource,
  allowSideChat,
  gitRoots = [],
  renderTeamMembers,
  settingsTab,
  requestedSettingsSection,
  onOpenSettingsPanel,
  // showActivityIndicator = true,
  taskBoard,
  workspace,
  fileWorkspaceProps,
  changesProps,
}: ChatWorkspaceSurfaceProps) {
  const { t } = useTranslation("chat");
  const appSceneWorkspace = useOptionalAppSceneWorkspace();
  const routeActive = useRouteSceneActive();
  const sceneActive = active && routeActive;
  const { identity, snapshot } = adapter;
  const gitScopeKey = JSON.stringify([identity.scopeKey, identity.chatId]);
  const {
    snapshot: workbench,
    dispatch,
    getSnapshot,
  } = useWorkbench(identity.scopeKey);
  const projectCatalog = useContext(WorkspaceProjectWorkbench);
  const projectCatalogRequested = Boolean(
    sceneActive && !canvasInput && projectCatalog?.requested,
  );
  const projectTitle = projectCatalog?.title;
  const closeProjectCatalog = () => {
    const tab = getSnapshot().tabs.find(
      (item) => item.contentId === projectCatalogContentId,
    );
    if (tab) dispatch({ type: "close", tabId: tab.id });
    projectCatalog?.close();
  };
  useLayoutEffect(() => {
    if (!projectCatalogRequested || !projectTitle) return;
    dispatch({
      type: "open-content",
      contentId: projectCatalogContentId,
      title: projectTitle,
      reference: { type: projectCatalogContentId, ids: {} },
    });
    return () => {
      const tab = getSnapshot().tabs.find(
        (item) => item.contentId === projectCatalogContentId,
      );
      if (tab) dispatch({ type: "close", tabId: tab.id });
    };
  }, [dispatch, getSnapshot, projectCatalogRequested, projectTitle]);
  const defaultChatHistory = useContext(ChatHistoryContentContext);
  const history = chatHistory === undefined ? defaultChatHistory : chatHistory;
  const settingsOpen = Boolean(
    settingsTab &&
    onOpenSettingsPanel &&
    activeRightPanel !== "workspace" &&
    activeRightPanel?.scopeKey === identity.scopeKey,
  );
  const settingsContentId = settingsTab?.contentId;
  const settingsTitle = settingsTab?.title;
  const settingsWorkbenchTabId = workbench.tabs.find(
    (tab) => tab.contentId === settingsContentId && tab.kind === "content",
  )?.id;
  useLayoutEffect(() => {
    if (
      !sceneActive ||
      !settingsOpen ||
      !requestedSettingsSection ||
      !settingsContentId ||
      !settingsTitle
    )
      return;
    dispatch({
      type: "register-content",
      contentId: settingsContentId,
      title: settingsTitle,
    });
    if (settingsWorkbenchTabId)
      dispatch({ type: "focus", tabId: settingsWorkbenchTabId });
  }, [
    sceneActive,
    settingsOpen,
    requestedSettingsSection,
    settingsContentId,
    settingsTitle,
    settingsWorkbenchTabId,
    dispatch,
  ]);
  const workbenchVisible =
    !canvasInput &&
    (activeRightPanel === "workspace" ||
      settingsOpen ||
      projectCatalogRequested);
  const fullView = workbenchVisible && workbench.fullscreen;
  const settingsDock = Boolean(
    (settingsTab && onOpenSettingsPanel) || projectCatalogRequested,
  );
  const panelSide = settingsDock ? "right" : workbench.side;
  const panelId = useId();
  const settingsTrigger = useRef<HTMLButtonElement>(null);
  const restoreSettingsFocus = useRef(false);
  useLayoutEffect(() => {
    if (workbenchVisible || !restoreSettingsFocus.current) return;
    restoreSettingsFocus.current = false;
    settingsTrigger.current?.focus({ preventScroll: true });
  }, [workbenchVisible]);
  const dismissRightPanel = () => {
    if (projectCatalogRequested) {
      closeProjectCatalog();
      return;
    }
    restoreSettingsFocus.current = Boolean(settingsTab && onOpenSettingsPanel);
    onDismissRightPanel();
  };
  const handlePanelEscape = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (
      !workbenchVisible ||
      !(settingsDock || workbenchOverlay) ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !(event.target instanceof Node) ||
      !event.currentTarget.contains(event.target)
    )
      return;
    event.preventDefault();
    dismissRightPanel();
  };
  const historyTab = workbench.tabs.find((tab) => tab.kind === "chat-history");
  const historyVisible =
    workbenchVisible &&
    historyTab !== undefined &&
    workbenchPaneWithTab(workbench.layout, historyTab.id)?.activeTabId ===
      historyTab.id;
  const showHistoryLauncher = Boolean(
    history && sceneActive && !historyVisible && !fullView && !canvasInput,
  );
  const historyTabId = historyTab ? `workbench-tab-${historyTab.id}` : "";
  const historyLauncher = useRef<HTMLButtonElement>(null);
  const historyFocus = useRef<"tab" | "launcher" | null>(null);
  const restoreHistoryFocus = useCallback(() => {
    if (!sceneActive) {
      historyFocus.current = null;
      return;
    }
    const target =
      historyFocus.current === "tab" && historyVisible
        ? document.getElementById(historyTabId)
        : historyFocus.current === "launcher" && showHistoryLauncher
          ? historyLauncher.current
          : null;
    if (!target) return;
    historyFocus.current = null;
    target.focus({ preventScroll: true });
  }, [historyTabId, historyVisible, sceneActive, showHistoryLauncher]);
  useLayoutEffect(restoreHistoryFocus, [restoreHistoryFocus]);
  const summaryPane = useRef<HTMLDivElement>(null);
  const workbenchPresented = workbenchVisible && sceneActive;
  const {
    layoutRef,
    layoutStyle,
    workspaceLeading,
    workbenchOverlay,
    isResizing,
  } = useWorkbenchLayout({
    scopeKey: identity.scopeKey,
    workbenchVisible,
    workbenchPresented,
    fullView,
    panelSide,
    onSwap: settingsDock ? undefined : () => dispatch({ type: "swap-side" }),
  });
  const lastVisibleWorkbenchScope = useRef<string | null>(null);
  const [changesTarget, setChangesTarget] = useState<{
    scopeKey: string;
    root: string;
    repository?: string;
  }>();
  const selectedChanges =
    changesTarget?.scopeKey === gitScopeKey ? changesTarget : undefined;
  const [comparisonBases, setComparisonBases] = useState<{
    scopeKey: string;
    repositories: Record<string, string>;
  }>();
  const comparisonBaseByRepository =
    comparisonBases?.scopeKey === gitScopeKey
      ? comparisonBases.repositories
      : undefined;
  useLayoutEffect(() => {
    const staleTerminalTabs =
      identity.terminalWorkingDirectory === undefined
        ? workbench.tabs.filter((tab) => tab.kind === "terminal")
        : [];
    for (const tab of staleTerminalTabs) {
      // 仅更新保存的布局，底层终端仍由原连接的生命周期回收。
      dispatch({ type: "close", tabId: tab.id });
    }
    if (
      workbenchPresented &&
      !projectCatalogRequested &&
      lastVisibleWorkbenchScope.current !== identity.scopeKey &&
      getSnapshot().tabs.length === 0
    ) {
      dispatch({
        type: "open-browser",
        title: t("workbench.newTab"),
        newTab: true,
        rootPath: identity.workspaceDirectory,
      });
    }
    lastVisibleWorkbenchScope.current = workbenchPresented
      ? identity.scopeKey
      : null;
  }, [
    dispatch,
    getSnapshot,
    identity.scopeKey,
    identity.terminalWorkingDirectory,
    identity.workspaceDirectory,
    projectCatalogRequested,
    t,
    workbench.tabs,
    workbenchPresented,
  ]);

  const tabs = adapter.tabs ?? workspace.snapshot.tabs;
  const activeTab =
    tabs.find((tab) => tab.id === workspace.snapshot.activeTabId) ?? tabs[0];
  const primaryTab = tabs.find((tab) => tab.kind === "chat");
  const activeTabId = activeTab?.id;
  const primaryTabId = primaryTab?.id;
  const tabSignature = JSON.stringify(
    tabs.map((tab) => ({
      closeable: tab.kind !== "chat",
      draggable: tab.kind === "member",
      id: tab.id,
      label: tab.label,
    })),
  );
  const routeScene = appSceneWorkspace?.snapshot.tabs.find(
    (tab) => tab.id === appSceneWorkspace.routeSceneId,
  );

  useEffect(() => {
    if (!activeTabId || activeTabId === workspace.snapshot.activeTabId) return;
    workspace.dispatch({ type: "select-tab", tabId: activeTabId });
  }, [activeTabId, workspace, workspace.snapshot.activeTabId]);

  useEffect(() => {
    if (!appSceneWorkspace || !primaryTabId || !sceneActive) return;
    appSceneWorkspace.syncWorkspace({
      chatOwner,
      onNewChat,
      activeWorkspaceTabId: activeTabId ?? primaryTabId,
      onClose: (tabId) => workspace.dispatch({ type: "close-tab", tabId }),
      onSelect: (tabId) => workspace.dispatch({ type: "select-tab", tabId }),
      ownerHref: routeScene?.href,
      ownerTabId: appSceneWorkspace.routeSceneId,
      primaryWorkspaceTabId: primaryTabId,
      tabs: JSON.parse(tabSignature) as Array<{
        closeable: boolean;
        draggable: boolean;
        id: string;
        label: string;
      }>,
    });
  }, [
    activeTabId,
    chatOwner,
    appSceneWorkspace,
    primaryTabId,
    routeScene?.href,
    tabSignature,
    workspace,
    onNewChat,
    sceneActive,
  ]);

  const chatPaneOpen =
    !mainContent || Boolean(canvasInput) || mainContent.chatExpanded !== false;
  const settingsLabel =
    settingsTab && t("expandConversationSettings", { name: settingsTab.title });
  const settingsAction =
    settingsTab && onOpenSettingsPanel && sceneActive && !workbenchVisible ? (
      <Button
        asChild
        type="button"
        size="icon"
        variant="ghost"
        aria-expanded={false}
        aria-controls={panelId}
        aria-label={settingsLabel}
        title={settingsLabel}
        onClick={() => {
          const existing = workbench.tabs.find(
            (tab) => tab.contentId === settingsTab.contentId,
          );
          dispatch({
            type: "register-content",
            contentId: settingsTab.contentId,
            title: settingsTab.title,
          });
          if (existing) dispatch({ type: "focus", tabId: existing.id });
          onOpenSettingsPanel();
        }}
      >
        <button ref={settingsTrigger}>
          <PanelRight aria-hidden="true" strokeWidth={1.5} />
        </button>
      </Button>
    ) : undefined;
  const summary =
    showSummary && chatPaneOpen ? (
      <ChatSummary
        key={gitScopeKey}
        active={sceneActive}
        paneRef={summaryPane}
        chatId={identity.chatId}
        chatFiles={fileWorkspaceProps?.chatFiles ?? []}
        gitRoots={gitRoots}
        gitBusy={snapshot.isRunning}
        comparisonBaseByRepository={comparisonBaseByRepository}
        workspaceDirectory={identity.workspaceDirectory}
        directoryLabel={directoryLabel}
        renderTeamMembers={renderTeamMembers}
        onOpenChanges={(root, repository) => {
          setChangesTarget({ scopeKey: gitScopeKey, root, repository });
          dispatch({
            type: "open-page",
            kind: "changes",
            title: t("workspace.diffTab"),
          });
          onOpenRightPanel();
        }}
        onOpenFile={(file) =>
          adapter.thread.onOpenFile?.({
            name: file.name,
            path: file.path,
            fileSource: file.source,
            sourceChatId: file.sourceChatId,
          })
        }
        onViewAllFiles={() => {
          fileWorkspaceProps?.onFileSourceChange?.("chat");
          dispatch({
            type: "open-page",
            kind: "files",
            fileSource: "chat",
            title: t("workspace.files"),
          });
          onOpenRightPanel();
        }}
      />
    ) : undefined;
  const paneActions = settingsDock ? settingsAction : summary;

  return (
    <WorkbenchOpeningProvider
      value={{ scopeKey: identity.scopeKey, onOpen: onOpenRightPanel }}
    >
      <div
        className={cn(
          "relative flex h-full min-h-0 min-w-0 overflow-hidden",
          panelSide === "left" &&
            (workbenchOverlay === undefined
              ? "lg:flex-row-reverse"
              : "flex-row-reverse"),
        )}
        style={layoutStyle}
        ref={layoutRef}
        data-chat-layout
        data-docked-workbench={
          (workbenchPresented &&
            !fullView &&
            workbenchOverlay === false &&
            canvasInput === undefined) ||
          undefined
        }
        data-chat-canvas-layout={canvasInput !== undefined || undefined}
        data-chat-canvas-input={canvasInput || undefined}
        data-chat-full-view={fullView || undefined}
        data-chat-corner-launcher={showHistoryLauncher || undefined}
        data-workbench-side={panelSide}
        data-testid="chat-page-layout"
      >
        <main
          className={cn(
            "relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
            canvasInput !== undefined
              ? "bg-surface-canvas"
              : "bg-surface-scene",
          )}
        >
          {canvasInput !== undefined ? (
            <div
              aria-hidden="true"
              className="surface-pattern-dots surface-pattern-dots-canvas pointer-events-none absolute inset-0"
            />
          ) : null}
          {appSceneWorkspace && sceneActive && !fullView ? (
            <SceneChromePaneActionsPortal>
              {paneActions}
            </SceneChromePaneActionsPortal>
          ) : null}
          {!appSceneWorkspace && sceneActive ? (
            <SceneChromePortal>
              <SceneTabStrip
                activeTabId={activeTab?.id ?? ""}
                paneActions={sceneActive && !fullView ? paneActions : undefined}
                ariaLabel={t("workspace.content")}
                onClose={(tabId) =>
                  workspace.dispatch({ type: "close-tab", tabId })
                }
                onReorder={(sourceTabId, targetTabId) =>
                  workspace.dispatch({
                    type: "reorder-tab",
                    sourceTabId,
                    targetTabId,
                  })
                }
                onSelect={(tabId) =>
                  workspace.dispatch({ type: "select-tab", tabId })
                }
                tabs={tabs.map((tab) => ({
                  id: tab.id,
                  label: tab.label,
                  icon: MessageSquare,
                  closeable: tab.kind !== "chat",
                  draggable: tab.kind === "member",
                }))}
                trailing={
                  onNewChat ? (
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label={t("common:partnerNavigation.newChat")}
                      onClick={onNewChat}
                    >
                      <Plus />
                    </Button>
                  ) : undefined
                }
              />
            </SceneChromePortal>
          ) : null}
          <WorkspaceDetailSplit
            side="left"
            inert={workbenchVisible && workbenchOverlay === true}
            sidebarOnly={!mainContent || Boolean(canvasInput)}
            sidebarOpen={chatPaneOpen}
            defaultSidebarRatio={1 / 3}
            resizeLabel={mainContent?.resizeLabel ?? t("workspace.resizePanel")}
            main={
              <div
                className="flex h-full min-h-0 min-w-0 flex-1 flex-col"
                data-chat-main-content={mainContent?.contentId}
                aria-label={mainContent?.title}
                aria-hidden={!sceneActive || fullView || Boolean(canvasInput)}
                inert={!sceneActive || fullView || Boolean(canvasInput)}
              >
                <div className="min-h-0 flex-1">
                  {typeof mainContent?.content === "function"
                    ? mainContent.content(
                        sceneActive && !fullView && !canvasInput,
                        { scopeKey: identity.scopeKey },
                      )
                    : mainContent?.content}
                </div>
              </div>
            }
            sidebar={
              <div
                ref={summaryPane}
                className={cn(
                  "relative h-full min-h-0 min-w-0",
                  canvasInput !== undefined &&
                    "bg-surface-scene/15 backdrop-blur-canvas-glass",
                )}
              >
                {/* 暂时隐藏右上角工作状态，保留实现以便恢复。
                {showActivityIndicator && snapshot.isRunning ? (
                  <span
                    className="text-muted-foreground type-caption absolute top-3 right-4 z-20 flex items-center gap-2"
                    data-chat-activity-status
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        "block size-1.5 shrink-0 animate-pulse rounded-full",
                        snapshot.pendingApprovalCount > 0 ||
                          snapshot.pendingElicitationCount > 0
                          ? "bg-warning"
                          : "bg-success",
                      )}
                    />
                    {snapshot.pendingElicitationCount > 0
                      ? t("waitingElicitation")
                      : snapshot.pendingApprovalCount > 0
                        ? t("waitingApproval")
                        : snapshot.streamState === "reconnecting"
                          ? t("reconnecting")
                          : snapshot.streamState === "unavailable"
                            ? t("streamUnavailable")
                            : t("working")}
                  </span>
                ) : null} */}
                <FloatingChat
                  chatId={identity.chatId}
                  fullView={fullView && sceneActive}
                  scopeKey={identity.scopeKey}
                  snapshot={snapshot}
                  title={activeTab?.label ?? adapter.thread.wakerName}
                >
                  {"content" in adapter ? (
                    adapter.content
                  ) : (
                    <OrdinaryConversation
                      enabled={ordinaryConversation}
                      conversationId={teamThreadId}
                      chatId={identity.chatId}
                    >
                      <ChatConversation
                        {...adapter.thread}
                        emptyStatePosition={
                          canvasInput
                            ? "center"
                            : adapter.thread.emptyStatePosition
                        }
                        animateComposerSize={canvasInput !== undefined}
                        fileScopeChatId={identity.chatId}
                        isRunning={snapshot.isRunning}
                      />
                    </OrdinaryConversation>
                  )}
                </FloatingChat>
              </div>
            }
          />
        </main>
        <ChatRightPanelHost
          id={panelId}
          hidden={canvasInput}
          activePanel={workbenchPresented ? "workspace" : undefined}
          fullscreen={fullView}
          overlay={workbenchOverlay}
          side={panelSide}
          resizing={isResizing}
          solidOverlay={workbenchOverlay !== false}
          onDismiss={dismissRightPanel}
          onKeyDown={handlePanelEscape}
          workspaceLeading={workspaceLeading}
          workspacePanel={
            <RightWorkbench
              animateLayout={
                sceneActive && !canvasInput && !isResizing && !fullView
              }
              contentTab={settingsTab}
              additionalContentTab={
                projectCatalog
                  ? {
                      contentId: projectCatalogContentId,
                      title: projectCatalog.title,
                      icon: projectCatalog.icon,
                      content: (visible) =>
                        visible
                          ? projectCatalog.pane(closeProjectCatalog)
                          : null,
                    }
                  : undefined
              }
              onAdditionalContentClosed={projectCatalog?.close}
              side={panelSide}
              dismissLabel={
                settingsDock && settingsTab
                  ? t("collapseConversationSettings", {
                      name: settingsTab.title,
                    })
                  : undefined
              }
              onHeaderKeyDown={handlePanelEscape}
              onVisibleMount={restoreHistoryFocus}
              chatHistory={history}
              parentBusy={
                adapter.snapshot.isRunning ||
                adapter.snapshot.pendingApprovalCount > 0 ||
                adapter.snapshot.pendingElicitationCount > 0
              }
              defaultFileSource={defaultFileSource}
              allowSideChat={allowSideChat}
              onAddCodeReference={onAddCodeReference}
              onDismiss={dismissRightPanel}
              onEmpty={() => {
                if (
                  historyVisible &&
                  document
                    .getElementById(historyTabId)
                    ?.parentElement?.contains(document.activeElement)
                ) {
                  historyFocus.current = "launcher";
                }
                dismissRightPanel();
              }}
              onOpenFile={(file, sourceChatId) =>
                adapter.thread.onOpenFile?.({
                  ...file,
                  reference: file,
                  sourceChatId,
                })
              }
              onOpenURL={adapter.thread.onOpenLink}
              taskBoard={taskBoard}
              scopeKey={identity.scopeKey}
              sourceRoots={adapter.thread.linkAdditionalWorkingDirectories}
              parentChatId={identity.chatId}
              terminalWorkingDirectory={identity.terminalWorkingDirectory}
              workspaceDirectory={identity.workspaceDirectory}
              fileWorkspaceProps={fileWorkspaceProps}
              changesProps={
                changesProps
                  ? {
                      ...changesProps,
                      rootPath: gitRoots[0] ?? changesProps.rootPath,
                      sourceRoots:
                        gitRoots.length > 0
                          ? gitRoots.slice(1)
                          : changesProps.sourceRoots,
                      preferredRoot: selectedChanges?.root,
                      preferredRepository: selectedChanges?.repository,
                      comparisonBaseByRepository:
                        comparisonBaseByRepository ?? {},
                      onComparisonBaseChange: (repository, base) =>
                        setComparisonBases((previous) => ({
                          scopeKey: gitScopeKey,
                          repositories: {
                            ...(previous?.scopeKey === gitScopeKey
                              ? previous.repositories
                              : {}),
                            [repository]: base,
                          },
                        })),
                    }
                  : undefined
              }
              visible={workbenchPresented}
            />
          }
        />
        {showHistoryLauncher ? (
          <div className="absolute right-0 bottom-0 z-40">
            <CornerLauncherButton
              ref={historyLauncher}
              icon={<MessageSquareText strokeWidth={1.5} />}
              label={t("common:partnerNavigation.viewChatHistory")}
              onClick={(event) => {
                if (event.detail === 0) historyFocus.current = "tab";
                dispatch({
                  type: "open-page",
                  kind: "chat-history",
                  title: t("common:partnerNavigation.conversationList"),
                });
                onOpenRightPanel();
              }}
            />
          </div>
        ) : null}
      </div>
    </WorkbenchOpeningProvider>
  );
}
