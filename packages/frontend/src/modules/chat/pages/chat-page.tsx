import { readChatDraftIntent } from "@/shared/lib/chat-draft-intent";
import {
  cancelFirstChatExecutionMutation,
  getChannelOptions,
  getWakerOptions,
  getWakerRecentProjectOptions,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { applicationErrorMessage } from "@/shared/api/error-presentation";
import { useInstalledPluginReferences } from "@/modules/plugin";
import { useExecutionSelection } from "@/shared/hooks/use-execution-selection";
import type { ExecutionSelection } from "@/shared/hooks/use-execution-selection";
import { ChatConversation } from "../components/chat-conversation";
import type { ChatComposerPrompt } from "../components/chat-thread";
import type { ComposerWorkTicketTransfer } from "../components/use-composer-work-ticket-transfer";
import { useChatAccountSelection } from "../model/use-chat-account-selection";
import {
  useDraftWorkspaceSelections,
  type WorkspaceSelection,
} from "./use-draft-workspace-selections";
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type {
  GithubComJieWaZiNeuxBotServerApisChatsMessageRequest as ChatMessageRequest,
  GithubComJieWaZiNeuxBotServerServicesExecutionAcceptedExecution as AcceptedExecution,
} from "@/shared/api/generated/types.gen";
import type { ChatWorkspaceMainContent } from "../components/chat-workspace-surface";
import { useWorkbench } from "../workbench/workbench-store";
import {
  useChatQueueStore,
  type ChatCodeReference,
  type ChatSendSelection,
  type QueuedChatPreview,
} from "../runtime/chat-queue-store";
import type {
  BotChatMessage,
  ChatReplyDraftEditor,
  ChatReplyReference,
} from "../runtime/chat-projection";
import { useTranslation } from "react-i18next";
import { AlertTriangle } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  useNavigate,
  useLocation,
  useOutletContext,
  useParams,
  useSearchParams,
} from "react-router-dom";

import {
  cancelChatExecutionMutation,
  createChatMutation,
  chatListKey,
  chatMessagesInfiniteOptions,
  chatReadError,
  chatMessageSource,
  useChatHistoryVisibility,
  commitAcceptedChat,
  getChatOptions,
  getChatQueryKey,
  listRuntimesOptions,
  listWakerSkillsOptions,
  resolveApprovalMutation,
  resolveElicitationMutation,
  sendMessageMutation,
} from "../api/chat-queries";
import { listAiAccountsOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { nativeChatListKey, teamChatListKey } from "@/shared/api/chat-list-key";
import {
  ChatWorkspaceSurface,
  type ChatWorkspaceAdapter,
} from "../components/chat-workspace-surface";
import { WorkTicketLoadError } from "../components/work-ticket-load-error";
import { useWorkTickets, type WorkTicketOrigin } from "../api/work-tickets";
import type {
  ChatComposerContextReference,
  ChatMemberMentionOption,
} from "../components/chat-composer-input";
import {
  captureTeamComposerDraft,
  setChatComposerDraftReply,
  useChatWorkflowPicker,
  useTeamComposerDraftAttachments,
  type ChatComposerDrafts,
} from "../components/chat-workflow-reference";
import { useChatWorkflowTimeline } from "../components/chat-workflow-timeline";
import { useChatWorkspaceHost } from "../components/chat-workspace-host";
import { useChatComposerControls } from "../components/chat-composer-controls";
import {
  ChatSessionTransitionDialog,
  type SessionTransitionChoice,
} from "../components/chat-session-transition-dialog";
import { workspaceFilesOf } from "../model/chat-workspace-files";
import { resolveGitWorkspaceDirectories } from "../model/git-workspace-directories";
import { useChatWorkspaceBindings } from "../components/use-chat-workspace-bindings";
import { useComposerScopeTransition } from "../model/use-composer-scope-transition";
import { useChatViewState } from "../model/use-chat-view-state";
import { chatFileRoots } from "../model/project-files-scope";
import {
  conversationKeyOf,
  useChatInvocationGuard,
} from "../model/conversation-identity";
import { useChatSkillTimeline } from "../components/chat-skill-suggestions";
import {
  useChatInteractions,
  type ChatRequestSource,
} from "../model/use-conversation-interactions";
import {
  mainConversationRequiresQueue,
  selectableRuntimes,
} from "../model/selectable-runtimes";
import {
  useChatRuntime,
  type PreparedChatSubmission,
} from "../runtime/use-chat-runtime";
import {
  useRouteSceneActive,
  useScenePresentationKey,
} from "@/shared/workspace/app-scene-workspace";
import {
  chatHref,
  wakerProfileOptimizationParam,
} from "@/shared/lib/chat-navigation";
import { getProjectOptions, useWorkspaceProjects } from "@/modules/project";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import {
  connectorSelectableInComposer,
  listWakerConnectorsOptions,
} from "@/modules/connector";
import { listWakersOptions } from "@/modules/waker";
import type { Waker } from "@/modules/waker";
import { prepareFirstChatSubmission } from "../model/first-chat-submission";
import { ApiError } from "@/shared/api/errors";
import { applicationErrorKey } from "@/shared/api/error-presentation";
import { resolveNewChatExecution } from "../model/new-chat-execution";
import { selectDirectory } from "@/shared/platform";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsPendingApproval as PendingApproval } from "@/shared/api/generated/types.gen";
import {
  clearStableCreateRequest,
  withStableCreateRequest,
} from "@/shared/lib/create-request-idempotency";
import {
  defaultNewChatPermission,
  permissionLevelOf,
  type PermissionLevel,
} from "@/shared/lib/runtime-permissions";
import { useSceneWorkspace } from "@/shared/workspace/workspace-context";
import type { WorkspaceMemberTab } from "@/shared/workspace/workspace-tab";
import type { ChatOutletContext } from "./chat-page-shared";

export function ChatPage({
  presentationScopeKey,
}: { presentationScopeKey?: string } = {}) {
  const { chatId } = useParams();
  const scopeKey = useScenePresentationKey(presentationScopeKey);
  return <ChatPageContent chatId={chatId} presentationScopeKey={scopeKey} />;
}

/** 业务入口贡献身份、发送接纳和内容；普通聊天的其余能力共用同一实现。 */
export type ChatWorkspaceEntry = {
  /** 首发前居中展示示例和精简输入，false 表示已展开会话和画布。 */
  canvasInput?: false | (ChatComposerPrompt & { preview: ReactNode });
  showSummary?: boolean;
  showFileChanges?: boolean;
  active?: boolean;
  /** 工作来源先展示正文，开始编辑或恢复草稿时才需要引用目录。 */
  resourceCatalogRequested?: boolean;
  defaults?: ExecutionSelection;
  scopeKey: string;
  wakerId: string;
  directoryLabel?: string;
  /** 主会话输入与公开发言的引用由外层持有，工作来源可锁定本次目录。 */
  conversation?: {
    /** 新授权周期独立结算发送，沿用原编辑器和工作台。 */
    submissionQueueKey?: string;
    queuedMessages?: readonly QueuedChatPreview[];
    reply?: ChatReplyReference;
    setReply: (reply: ChatReplyReference | undefined) => void;
    source?: {
      id?: string;
      workspaceDirectory?: string;
      additionalWorkingDirectories?: string[];
      projectName?: string;
    };
    sessionSource?: {
      id?: string;
      lastRuntimeId?: string;
      lastAccountId?: string;
    };
    requests?: ChatRequestSource;
    executionFailure?: BotChatMessage;
    view: "main" | "source";
    defaultConversation?: boolean;
    fixedMember: boolean;
    projectTeamId?: string;
    onManageProjects?: () => void;
    independentTeam?: boolean;
  };
  mainContent?: ChatWorkspaceMainContent;
  history?: ReactNode;
  draft?: string;
  codeReferenceRequest?: ChatCodeReference;
  composerReferences?: ChatComposerContextReference[];
  composerMembers?: ChatMemberMentionOption[];
  onMemberMentionChange?: (wakerId?: string) => void;
  onComposerReferencesChange?: (ids: string[]) => void;
  emptyState?:
    | ReactNode
    | ((context: {
        wakerName: string;
        avatar?: string;
        isRunning: boolean;
      }) => ReactNode);
  isHistoryLoading?: boolean;
  isSendDisabled?: boolean;
  workTicketTransfer?: Pick<
    ComposerWorkTicketTransfer,
    "origin" | "replyHasTicket" | "refresh"
  >;
  prepareSubmission: (
    message: ChatMessageRequest,
    targetChatId?: string,
    workspace?: WorkspaceSelection,
  ) => PreparedChatSubmission;
  onAccepted: (result: AcceptedExecution) => void;
  onRefresh?: () => void;
  onConfigurationChange?: (selection: ChatSendSelection | undefined) => void;
  /** 已有工作来源记录同一运行时和账号的模型选择。 */
  onSourceModelChange?: (model: string) => void;
  onRunningChange?: (running: boolean) => void;
  /** 工作流在历史切换时保留仍拥有局部编辑或交接状态的聊天。 */
  onRetentionChange?: (retain: boolean) => void;
  onNewChat?: () => void;
};

type ChatPageContentProps = {
  chatId?: string;
  active?: boolean;
  /** 既有入口已解析的草稿身份，不替代落库Chat的真实归属。 */
  resolvedWakerId?: string;
  embedded?: boolean;
  routeTransitioning?: boolean;
  entry?: ChatWorkspaceEntry;
  presentation?: "workspace" | "composer";
  presentationScopeKey: string;
  boardDraft?: {
    partner?: Waker;
    active: boolean;
    renderPartnerPicker: (sending: boolean) => ReactNode;
  };
};

/** 呈现作用域拥有消息视图；接纳只绑定服务器 Chat，不重建同一草稿的视图。 */
export function ChatPageContent(props: ChatPageContentProps) {
  const [searchParams] = useSearchParams();
  const [workflowDrafts] = useState<ChatComposerDrafts>(() => new Map());
  const queueStore = useChatQueueStore();
  const composerHost = useChatWorkspaceHost();
  const workspaceScopeKey =
    (props.boardDraft ? props.presentationScopeKey : undefined) ??
    (props.entry?.conversation ? props.entry.scopeKey : undefined) ??
    (props.presentation === "composer" ? composerHost?.scopeKey : undefined) ??
    props.entry?.scopeKey ??
    (props.chatId
      ? `chat:${props.chatId}`
      : `draft:${searchParams.get("draftId") ?? "default"}`);
  const workspace = useSceneWorkspace(workspaceScopeKey);
  const member = workspace.snapshot.tabs.find(
    (tab) => tab.id === workspace.snapshot.activeTabId && tab.kind === "member",
  );
  return (
    <ChatView
      key={JSON.stringify([props.presentationScopeKey, member?.id ?? null])}
      {...props}
      workspaceScopeKey={workspaceScopeKey}
      workflowDrafts={
        props.entry?.conversation ? queueStore.composerDrafts : workflowDrafts
      }
    />
  );
}

function ChatView({
  chatId,
  active = true,
  resolvedWakerId,
  embedded = false,
  routeTransitioning = false,
  entry,
  presentation = "workspace",
  presentationScopeKey,
  workspaceScopeKey,
  boardDraft,
  workflowDrafts,
}: ChatPageContentProps & {
  workspaceScopeKey: string;
  workflowDrafts: ChatComposerDrafts;
}) {
  const { t } = useTranslation("chat");
  const routeActive = useRouteSceneActive();
  const sceneActive =
    routeActive && active && (boardDraft?.active ?? entry?.active ?? true);
  const [searchParams, setSearchParams] = useSearchParams();
  const nativeRoute =
    !entry && !boardDraft && searchParams.get("chatMode") === "cli";
  const optimizeProfile =
    !nativeRoute &&
    !entry &&
    !boardDraft &&
    !chatId &&
    searchParams.get(wakerProfileOptimizationParam) === "1";
  const navigate = useNavigate();
  const location = useLocation();
  const selectProfileOptimization = (selected: boolean) => {
    if (selected === optimizeProfile) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (selected) next.set(wakerProfileOptimizationParam, "1");
        else next.delete(wakerProfileOptimizationParam);
        return next;
      },
      { replace: true, state: location.state },
    );
  };
  const promptDraft =
    !nativeRoute && !entry && !boardDraft && !chatId
      ? readChatDraftIntent(
          location.state,
          searchParams.get("draftId") ?? "",
          searchParams.get("wakerId") ?? resolvedWakerId ?? "",
        )
      : undefined;
  const queryClient = useQueryClient();
  const outlet = useOutletContext<ChatOutletContext | null>();
  const [localPanel, setLocalPanel] =
    useState<ChatOutletContext["chatRightPanel"]>();
  const chatRightPanel = entry
    ? localPanel
    : (outlet?.chatRightPanel ?? localPanel);
  const setChatRightPanel = entry
    ? setLocalPanel
    : (outlet?.setChatRightPanel ?? setLocalPanel);
  const conversation = entry?.conversation;
  const queueStore = useChatQueueStore();
  const restoredComposerDraft = useSyncExternalStore(
    queueStore.subscribe,
    () =>
      conversation
        ? workflowDrafts.get(workspaceScopeKey)?.restoredSubmission
        : undefined,
  );
  const teamWorkspace = Boolean(conversation?.independentTeam);
  const [draftWorkspaceSelections, selectDraftWorkspace] =
    useDraftWorkspaceSelections(!teamWorkspace && !nativeRoute);
  const [selectedSkillIDsByWaker, setSelectedSkillIDsByWaker] = useState<
    Record<string, string[]>
  >(() =>
    promptDraft?.skillId
      ? { [promptDraft.wakerId]: [promptDraft.skillId] }
      : {},
  );
  const [selectedPluginIDsByWaker, setSelectedPluginIDsByWaker] = useState<
    Record<string, string[]>
  >(() =>
    promptDraft?.pluginId
      ? { [promptDraft.wakerId]: [promptDraft.pluginId] }
      : {},
  );
  const [selectedConnectorIDsByWaker, setSelectedConnectorIDsByWaker] =
    useState<Record<string, string[]>>(() =>
      promptDraft?.connectorId
        ? { [promptDraft.wakerId]: [promptDraft.connectorId] }
        : {},
    );
  const [composerRestoreRevision, setComposerRestoreRevision] = useState(0);
  const [localReply, setLocalReply] = useState<ChatReplyReference>();
  const replyTo = conversation ? conversation.reply : localReply;
  const canConfigureTeamTurn = teamWorkspace && !replyTo;
  const teamSelectionReady = canConfigureTeamTurn && Boolean(entry?.wakerId);
  const setReplyTo = conversation?.setReply ?? setLocalReply;
  const replyToRef = useRef<ChatReplyReference | undefined>(undefined);
  const receivedReply = useRef(replyTo);
  useLayoutEffect(() => {
    replyToRef.current = replyTo;
    if (conversation && (replyTo || receivedReply.current !== replyTo))
      setChatComposerDraftReply(
        workflowDrafts,
        workspaceScopeKey,
        replyTo ? { chatId: workspaceScopeKey, target: replyTo } : undefined,
      );
    receivedReply.current = replyTo;
  }, [conversation, replyTo, workflowDrafts, workspaceScopeKey]);
  const replyDraftRef = useRef<ChatReplyDraftEditor | null>(null);
  const registerReplyDraftEditor = useCallback(
    (editor: ChatReplyDraftEditor) => {
      replyDraftRef.current = editor;
      return () => {
        if (replyDraftRef.current === editor) replyDraftRef.current = null;
      };
    },
    [],
  );
  const changeReplyTo = useCallback(
    (target: ChatReplyReference | undefined) => {
      replyToRef.current = target;
      if (conversation)
        setChatComposerDraftReply(
          workflowDrafts,
          workspaceScopeKey,
          target ? { chatId: workspaceScopeKey, target } : undefined,
        );
      setReplyTo(target);
    },
    [conversation, setReplyTo, workflowDrafts, workspaceScopeKey],
  );
  const restoredReplyKey = useRef<string | symbol>(undefined);
  useLayoutEffect(() => {
    if (!conversation) return;
    const key = restoredComposerDraft ?? workspaceScopeKey;
    if (restoredReplyKey.current === key) return;
    restoredReplyKey.current = key;
    if (replyToRef.current) return;
    const restored = workflowDrafts.get(workspaceScopeKey)?.replyTo?.target;
    if (restored) setReplyTo(restored);
  }, [
    conversation,
    restoredComposerDraft,
    setReplyTo,
    workflowDrafts,
    workspaceScopeKey,
  ]);
  const [sessionSwitch, setSessionSwitch] = useState<{
    chatId: string;
    patch: Partial<{
      accountId: string;
      model: string;
      permissionLevel: PermissionLevel;
      reasoning: string;
      fast: boolean | null;
      contextWindow: string;
      runtimeId: string;
    }>;
    runtimeId: string;
    accountId: string;
    reason: "switch" | "recovery";
  } | null>(null);
  const [freshSession, setFreshSession] = useState<{
    chatId: string;
    runtimeId: string;
    accountId: string;
    historyTurns: number;
    historyMode: SessionTransitionChoice["mode"];
    summaryModel: string;
    summaryReasoning: string;
  } | null>(null);
  const offeredRecoveryRef = useRef("");
  const sceneActiveRef = useRef(sceneActive);
  useLayoutEffect(() => {
    sceneActiveRef.current = sceneActive;
  }, [sceneActive]);
  const pendingAcceptedRef = useRef<{
    key: string;
    result: AcceptedExecution;
  } | null>(null);
  const [boardModelPickerOpen, setBoardModelPickerOpen] = useState(false);
  if (boardModelPickerOpen && !sceneActive) setBoardModelPickerOpen(false);
  const composerHost = useChatWorkspaceHost();
  const resourceCatalogRequested =
    entry?.resourceCatalogRequested !== false ||
    Boolean(workflowDrafts.get(workspaceScopeKey)?.document);
  const readExecutionCatalog =
    sceneActive && (!boardDraft || boardModelPickerOpen);
  const selectionScopeKey = boardDraft
    ? `${workspaceScopeKey}:partner:${boardDraft.partner?.id ?? ""}`
    : teamWorkspace
      ? `${workspaceScopeKey}:member:${entry?.wakerId ?? ""}`
      : workspaceScopeKey;
  const { state: chatViewState, update: updateChatViewState } =
    useChatViewState(selectionScopeKey);
  const workspace = useSceneWorkspace(workspaceScopeKey);
  const workbench = useWorkbench(workspaceScopeKey);
  const activeMemberTab = workspace.snapshot.tabs.find(
    (tab): tab is WorkspaceMemberTab =>
      tab.id === workspace.snapshot.activeTabId && tab.kind === "member",
  );
  const activeMemberWakerId = activeMemberTab?.wakerId;
  const activeChatId = activeMemberTab?.chatId ?? chatId;
  const detailQuery = useQuery({
    ...getChatOptions({
      path: { chatId: activeChatId ?? "pending" },
    }),
    enabled: sceneActive && Boolean(activeChatId),
    subscribed: sceneActive,
  });
  // 草稿通过显式入口选择模式，续聊始终信任服务端冻结的归属。
  const nativeChat =
    !entry &&
    !boardDraft &&
    !activeMemberTab &&
    (activeChatId && detailQuery.data?.chat
      ? detailQuery.data.chat.chatMode === "cli"
      : nativeRoute);
  const awaitingChat = Boolean(
    !entry && activeChatId && !detailQuery.data?.chat,
  );
  const needsWaker = !nativeChat && !awaitingChat;
  const startingChat = !activeChatId && !conversation?.source?.id;
  const {
    workflow,
    workflowOnly,
    picker: workflowPicker,
  } = useChatWorkflowPicker(
    workflowDrafts,
    conversation
      ? workspaceScopeKey
      : JSON.stringify([
          presentationScopeKey,
          activeMemberTab?.id ?? "partner",
        ]),
    Boolean(conversation && !conversation.fixedMember) ||
      (!entry &&
        needsWaker &&
        (Boolean(boardDraft) || presentation === "workspace")),
    { preserveTextDraft: Boolean(conversation) },
  );
  const currentChatKey = conversationKeyOf(workspaceScopeKey, activeChatId);
  const { accountId, selectAccount } = useChatAccountSelection(
    presentation === "composer"
      ? `composer:${entry?.scopeKey ?? selectionScopeKey}`
      : activeChatId
        ? `chat:${activeChatId}`
        : workspaceScopeKey,
  );
  const resetComposerScope = useCallback(() => {
    changeReplyTo(undefined);
    setSelectedSkillIDsByWaker({});
    setSelectedPluginIDsByWaker({});
    setSelectedConnectorIDsByWaker({});
  }, [changeReplyTo]);
  const {
    composerClearRevision,
    clearComposer,
    markSkipComposerClearOnCreate,
  } = useComposerScopeTransition(
    workspaceScopeKey,
    currentChatKey,
    resetComposerScope,
  );
  // 独立指令只提交当前输入，不消费原聊天已排队的消息。
  const runtimeQueueKey =
    presentation === "composer"
      ? (conversation?.submissionQueueKey ??
        `composer:${entry?.scopeKey ?? workspaceScopeKey}`)
      : (activeChatId ?? workspaceScopeKey);
  const chatInvocationGuard = useChatInvocationGuard(currentChatKey);
  const {
    codeReferenceOnly,
    codeReferenceRequest,
    fileSource,
    fast,
    contextWindow,
    model,
    permissionLevel,
    query: workspaceQuery,
    reasoning,
    runtimeId,
    selectedCodeReferences,
  } = chatViewState;

  const wakersQuery = useQuery({
    ...listWakersOptions({ query: { pageNum: 1, pageSize: 100 } }),
    enabled: sceneActive && !boardDraft && needsWaker,
    subscribed: sceneActive && needsWaker,
  });
  useChatHistoryVisibility(activeChatId, sceneActive);
  const messagesQuery = useInfiniteQuery({
    ...chatMessagesInfiniteOptions(activeChatId ?? "pending"),
    enabled: sceneActive && Boolean(activeChatId),
    subscribed: sceneActive,
  });
  const runtimesQuery = useQuery({
    ...listRuntimesOptions(),
    enabled: sceneActive,
    subscribed: sceneActive,
  });
  const accountsQuery = useQuery({
    ...listAiAccountsOptions(),
    enabled: readExecutionCatalog,
    subscribed: sceneActive,
  });
  const wakers = needsWaker ? (wakersQuery.data?.resources ?? []) : [];
  const requestedWaker = !needsWaker
    ? ""
    : (searchParams.get("wakerId")?.trim() ?? "");
  const draftTeamId =
    !nativeChat && !activeChatId && !entry && !boardDraft
      ? searchParams.get("teamId")?.trim() || ""
      : "";
  const teamQuery = useQuery({
    ...getChannelOptions({ path: { channelId: draftTeamId || "pending" } }),
    enabled: sceneActive && Boolean(draftTeamId),
    subscribed: sceneActive,
  });
  const teamLeadId = teamQuery.data?.channel?.leadWakerId;
  const teamLead = teamQuery.data?.members?.find(
    (member) => member.waker?.id === teamLeadId,
  );
  const fetchedLead = useQuery({
    ...getWakerOptions({ path: { wakerId: teamLeadId ?? "pending" } }),
    enabled:
      sceneActive &&
      Boolean(teamLeadId) &&
      !wakers.some(({ id }) => id === teamLeadId),
    subscribed: sceneActive,
  });
  const targetWakerID = !needsWaker
    ? ""
    : boardDraft
      ? (boardDraft.partner?.id ?? "")
      : draftTeamId
        ? teamLeadId || ""
        : activeMemberWakerId ||
          detailQuery.data?.chat?.wakerId ||
          entry?.wakerId ||
          resolvedWakerId ||
          requestedWaker ||
          wakers[0]?.id ||
          "";
  const selectedWaker = boardDraft
    ? boardDraft.partner
    : draftTeamId
      ? (wakers.find(({ id }) => id === teamLeadId) ?? fetchedLead.data)
      : (wakers.find((waker) => waker.id === targetWakerID) ??
        (targetWakerID ? undefined : wakers[0]));
  const selectedWakerID = targetWakerID || selectedWaker?.id;
  const activeChat = detailQuery.data?.chat;
  const teamId = activeChat?.teamId ?? draftTeamId;
  const ordinaryChatDestination =
    !entry && (presentation === "workspace" || Boolean(boardDraft));
  const replyEnabled =
    Boolean(conversation) ||
    Boolean(
      activeChatId &&
      ordinaryChatDestination &&
      !boardDraft &&
      !routeTransitioning &&
      activeChat?.id === activeChatId &&
      !activeChat.hiddenFromWakerHistory &&
      (nativeChat || !wakersQuery.isPending) &&
      !(
        selectedWaker?.onboardingStatus === "pending" &&
        selectedWaker.onboardingChatId === activeChatId
      ),
    );
  const ticketOrigin: WorkTicketOrigin | undefined =
    !nativeChat && activeChatId && ordinaryChatDestination && replyEnabled
      ? { originKind: "chat", originId: activeChatId }
      : undefined;
  const ticketPages = useMemo(
    () =>
      messagesQuery.data?.pages.map((page) =>
        (page.resources ?? []).flatMap((message) =>
          message.id && !message.inherited && !message.question
            ? [message.id]
            : [],
        ),
      ) ?? [],
    [messagesQuery.data?.pages],
  );
  const {
    byMessage: workTickets,
    checkedMessages,
    loadError: workTicketLoadError,
  } = useWorkTickets(ticketOrigin, ticketPages, sceneActive);
  const ordinaryDraft =
    !activeChatId &&
    (Boolean(conversation && !conversation.fixedMember) ||
      (!entry && (Boolean(boardDraft) || presentation !== "composer")));
  const wakerDefaultModel = ordinaryDraft
    ? (teamLead ?? selectedWaker?.defaultModel)
    : undefined;
  const partnerDefaultPermission = !teamLead
    ? permissionLevelOf(selectedWaker?.defaultPermissionLevel)
    : undefined;
  const projectsQuery = useWorkspaceProjects(
    (!conversation || (teamSelectionReady && sceneActive)) &&
      sceneActive &&
      (nativeChat || Boolean(selectedWakerID)),
    conversation?.projectTeamId
      ? { channelId: conversation.projectTeamId }
      : undefined,
  );
  const pluginsQuery = useInstalledPluginReferences(
    resourceCatalogRequested ? selectedWakerID : undefined,
    sceneActive,
  );
  const enabledPlugins = pluginsQuery.plugins;
  // 已选插件失效时保留明确意图，由 Core 拒绝；候选刷新不能静默降级发送。
  const selectedPluginIDs =
    selectedPluginIDsByWaker[selectedWakerID ?? ""] ?? [];
  const selectedPlugins = enabledPlugins.filter((plugin) =>
    selectedPluginIDs.includes(plugin.id),
  );
  const setSelectedPluginIDs = (ids: string[]) => {
    if (selectedWakerID)
      setSelectedPluginIDsByWaker((current) => ({
        ...current,
        [selectedWakerID]: ids,
      }));
  };
  const skillOptions = listWakerSkillsOptions({
    path: { wakerId: selectedWakerID ?? "pending" },
  });
  const connectorOptions = listWakerConnectorsOptions({
    path: { wakerId: selectedWakerID ?? "pending" },
  });
  const skillsQuery = useQuery({
    ...skillOptions,
    enabled:
      sceneActive && resourceCatalogRequested && Boolean(selectedWakerID),
    subscribed: sceneActive && resourceCatalogRequested,
  });
  const connectorsQuery = useQuery({
    ...connectorOptions,
    enabled:
      sceneActive && resourceCatalogRequested && Boolean(selectedWakerID),
    subscribed: sceneActive && resourceCatalogRequested,
  });
  useQueryEvents({
    topic: "resources",
    resource: { kind: "global" },
    eventTypes: ["resources.changed"],
    eventFilter: ({ resource }) =>
      resource.kind === "skill" || resource.kind === "global",
    queryKeys: [skillOptions.queryKey],
    active: sceneActive,
    enabled: resourceCatalogRequested && Boolean(selectedWakerID),
  });
  useQueryEvents({
    topic: "resources",
    resource: { kind: "global" },
    eventTypes: ["resources.changed"],
    eventFilter: ({ resource }) =>
      resource.kind === "connector" || resource.kind === "global",
    queryKeys: [connectorOptions.queryKey],
    active: sceneActive,
    enabled: resourceCatalogRequested && Boolean(selectedWakerID),
  });
  const recentProjectQuery = useQuery({
    ...getWakerRecentProjectOptions({
      path: { wakerId: selectedWakerID ?? "pending" },
    }),
    enabled: sceneActive && !activeChatId && !entry && Boolean(selectedWakerID),
    subscribed: sceneActive,
  });
  const recentProjectID = recentProjectQuery.data?.projectId ?? "";
  const projectPage = projectsQuery.projects;
  const enabledSkills = useMemo(
    () =>
      (skillsQuery.data ?? []).flatMap((item) => {
        const skill = item.skill;
        if (!item.enabled || !skill?.id) return [];
        return [
          {
            id: skill.id,
            name: skill.name ?? t("skillFallback"),
            description: skill.description ?? "",
            version: item.currentVersion?.version ?? "",
          },
        ];
      }),
    [skillsQuery.data, t],
  );
  const enabledSkillIDs = useMemo(
    () => new Set(enabledSkills.map((skill) => skill.id)),
    [enabledSkills],
  );
  const { availableSkillIDs, skillCategories } = useMemo(() => {
    const skillCategories = new Map<string, string>();
    for (const { skill } of skillsQuery.data ?? []) {
      if (skill?.id) skillCategories.set(skill.id, skill.categories?.[0] ?? "");
    }
    return {
      availableSkillIDs: skillsQuery.data
        ? new Set(skillCategories.keys())
        : undefined,
      skillCategories,
    };
  }, [skillsQuery.data]);
  const selectedSkillIDs = (
    selectedSkillIDsByWaker[selectedWakerID ?? ""] ?? []
  ).filter((skillID) => enabledSkillIDs.has(skillID));
  const selectedSkills = enabledSkills.filter((skill) =>
    selectedSkillIDs.includes(skill.id),
  );
  const setSelectedSkillIDs = (skillIDs: string[]) => {
    if (!selectedWakerID) return;
    setSelectedSkillIDsByWaker((current) => ({
      ...current,
      [selectedWakerID]: skillIDs,
    }));
  };
  const enabledConnectors = useMemo(
    () =>
      (connectorsQuery.data ?? []).flatMap((item) => {
        const connector = item.connector;
        if (
          !item.enabled ||
          !connector?.id ||
          !connectorSelectableInComposer(connector.activationPolicy)
        ) {
          return [];
        }
        return [
          {
            id: connector.id,
            name: connector.name ?? t("connectorFallback"),
            description: connector.description ?? "",
          },
        ];
      }),
    [connectorsQuery.data, t],
  );
  const enabledConnectorIDs = useMemo(
    () => new Set(enabledConnectors.map((connector) => connector.id)),
    [enabledConnectors],
  );
  const { availableConnectorIDs, connectorCategories } = useMemo(() => {
    const connectorCategories = new Map<string, string>();
    for (const { connector } of connectorsQuery.data ?? []) {
      if (connector?.id)
        connectorCategories.set(connector.id, connector.categories?.[0] ?? "");
    }
    return {
      availableConnectorIDs: connectorsQuery.data
        ? new Set(connectorCategories.keys())
        : undefined,
      connectorCategories,
    };
  }, [connectorsQuery.data]);
  const selectedConnectorIDs = (
    selectedConnectorIDsByWaker[selectedWakerID ?? ""] ?? []
  ).filter((connectorID) => enabledConnectorIDs.has(connectorID));
  const selectedConnectors = enabledConnectors.filter((connector) =>
    selectedConnectorIDs.includes(connector.id),
  );
  const setSelectedConnectorIDs = (connectorIDs: string[]) => {
    if (!selectedWakerID) return;
    setSelectedConnectorIDsByWaker((current) => ({
      ...current,
      [selectedWakerID]: connectorIDs,
    }));
  };
  const messages = useMemo(() => {
    if (!activeChatId) return [];
    const orderedPages = [...(messagesQuery.data?.pages ?? [])].reverse();
    const seen = new Set<string>();
    return orderedPages.flatMap((page) =>
      (page.resources ?? []).filter((message) => {
        if (!message.id || seen.has(message.id)) return false;
        seen.add(message.id);
        return true;
      }),
    );
  }, [activeChatId, messagesQuery.data]);
  const runtimeMessages = messages;
  const workspaceFiles = useMemo(
    () => workspaceFilesOf(runtimeMessages),
    [runtimeMessages],
  );
  const latestMessageSequence =
    messagesQuery.data?.pages[0]?.latestSequence ?? 0;
  const runtimes = runtimesQuery.data?.resources ?? [];
  const readyRuntimes = selectableRuntimes(runtimes);
  const defaultRuntime = readyRuntimes.find((item) => item.isDefault);
  const historicalRuntime = runtimes.find(
    (item) =>
      item.id ===
      (detailQuery.data?.chat?.lastRuntimeId ?? entry?.defaults?.runtimeId),
  );
  const historicalRuntimeDisabled = Boolean(
    detailQuery.data?.chat?.lastRuntimeId &&
    historicalRuntime &&
    !historicalRuntime.enabled,
  );
  const effectiveRuntimeID =
    runtimeId ||
    (presentation === "composer" ? entry?.defaults?.runtimeId : undefined) ||
    detailQuery.data?.chat?.lastRuntimeId ||
    entry?.defaults?.runtimeId ||
    (nativeChat && !activeChatId ? searchParams.get("runtimeId") : undefined) ||
    wakerDefaultModel?.runtimeId ||
    defaultRuntime?.id ||
    readyRuntimes[0]?.id ||
    "";
  const selectedRuntime = readyRuntimes.find(
    (item) => item.id === effectiveRuntimeID,
  );
  const selectedAccountId =
    accountId ??
    (presentation === "composer" ? entry?.defaults?.accountId : undefined) ??
    (activeChatId
      ? detailQuery.data?.chat?.lastAccountId ||
        entry?.defaults?.accountId ||
        "system"
      : entry?.defaults?.accountId ||
        (effectiveRuntimeID === wakerDefaultModel?.runtimeId
          ? wakerDefaultModel.accountId
          : undefined) ||
        selectedRuntime?.defaultAccountId ||
        "system");
  const matchesLastExecutionSelection =
    selectedAccountId === (detailQuery.data?.chat?.lastAccountId || "system") &&
    effectiveRuntimeID === detailQuery.data?.chat?.lastRuntimeId;
  const matchesWakerDefault =
    effectiveRuntimeID === wakerDefaultModel?.runtimeId &&
    selectedAccountId === wakerDefaultModel?.accountId;
  const lastModel = detailQuery.data?.chat?.lastModel;
  const requestedModel =
    model ||
    (presentation === "composer" ? entry?.defaults?.model : undefined) ||
    (matchesLastExecutionSelection ? lastModel : undefined) ||
    entry?.defaults?.model ||
    (matchesWakerDefault ? wakerDefaultModel?.model : undefined);
  const executionSelection = useExecutionSelection({
    runtime: selectedRuntime,
    allowUnconfirmedConfiguration: true,
    value: {
      runtimeId: effectiveRuntimeID,
      accountId: selectedAccountId,
      model: requestedModel,
      contextWindow:
        contextWindow ??
        (matchesLastExecutionSelection && requestedModel === lastModel
          ? detailQuery.data?.chat?.lastContextWindow
          : undefined),
      fast:
        fast === null
          ? undefined
          : (fast ??
            (matchesLastExecutionSelection
              ? detailQuery.data?.chat?.lastFast
              : matchesWakerDefault
                ? teamLead?.fast
                : undefined)),
      reasoning:
        (model ? reasoning : undefined) ??
        (reasoning ||
          (presentation === "composer"
            ? entry?.defaults?.reasoning
            : undefined) ||
          (matchesLastExecutionSelection
            ? detailQuery.data?.chat?.lastReasoning
            : undefined) ||
          entry?.defaults?.reasoning ||
          (matchesWakerDefault ? wakerDefaultModel?.reasoning : undefined)),
      permissionLevel:
        ((!teamWorkspace || canConfigureTeamTurn) && permissionLevel) ||
        (presentation === "composer"
          ? entry?.defaults?.permissionLevel
          : undefined) ||
        detailQuery.data?.chat?.lastPermissionLevel ||
        entry?.defaults?.permissionLevel ||
        teamLead?.permissionLevel ||
        (startingChat && !nativeChat
          ? (partnerDefaultPermission ?? defaultNewChatPermission)
          : undefined),
    },
    enabled: Boolean(selectedRuntime) && readExecutionCatalog,
  });
  const wakerDefaultUnavailable =
    !boardDraft &&
    matchesWakerDefault &&
    !runtimesQuery.isPending &&
    !executionSelection.valid;
  const nativeSelectionBlocked =
    !boardDraft &&
    executionSelection.usesNativeCatalog &&
    !executionSelection.valid;
  const boardExecution = boardDraft
    ? resolveNewChatExecution({
        runtime: selectedRuntime,
        accountId: selectedAccountId,
        model: requestedModel,
        catalog: executionSelection.usesNativeCatalog
          ? executionSelection.models
          : [],
        reasoning,
        partnerDefault: matchesWakerDefault ? wakerDefaultModel : undefined,
        permission: permissionLevel ?? partnerDefaultPermission,
      })
    : undefined;
  const availableModels = boardExecution?.models ?? executionSelection.models;
  const selectedModel =
    boardExecution?.model ?? executionSelection.effectiveModel;
  const selectedModelOption = availableModels.find(
    (item) => item.id === selectedModel,
  );
  const supportedPermissions =
    boardExecution?.permissionOptions ??
    executionSelection.supportedPermissions;
  const selectedPermissionLevel =
    boardExecution?.permission ?? executionSelection.selection.permissionLevel;
  const selectedPermissionUnsupported =
    boardExecution?.permissionUnsupported ??
    Boolean(
      selectedRuntime && !supportedPermissions.has(selectedPermissionLevel),
    );
  const defaultPermissionWasDowngraded =
    !permissionLevel &&
    !startingChat &&
    Boolean(
      selectedRuntime &&
      !detailQuery.data?.chat?.lastPermissionLevel &&
      (selectedRuntime.defaultPermissionLevel !== selectedPermissionLevel ||
        selectedRuntime.diagnostics?.some(
          (item) => item.code === "PERMISSION_DEFAULT_DOWNGRADED",
        )),
    );
  const availableReasoningOptions =
    boardExecution?.reasoningOptions ?? executionSelection.reasoningOptions;
  const selectedReasoning =
    boardExecution?.reasoning ?? executionSelection.selection.reasoning;
  const selectedFast = executionSelection.selection.fast;
  const conversationSource = conversation?.fixedMember
    ? undefined
    : conversation?.sessionSource;
  const conversationSourceId = conversationSource?.id;
  const sessionTargetId = conversationSourceId ?? activeChatId;
  const needsSourceHandoff = (runtimeId: string, accountId: string) =>
    Boolean(
      conversationSource?.id &&
      conversationSource.lastRuntimeId &&
      (runtimeId !== conversationSource.lastRuntimeId ||
        accountId !== (conversationSource.lastAccountId || "system")),
    );
  const hasSessionChoice = (
    target: string | undefined,
    runtimeId: string,
    accountId: string,
  ) =>
    Boolean(
      freshSession &&
      freshSession.chatId === target &&
      freshSession.runtimeId === runtimeId &&
      freshSession.accountId === accountId,
    );
  if (
    conversationSourceId &&
    conversationSource?.lastRuntimeId &&
    freshSession?.chatId === conversationSourceId &&
    !needsSourceHandoff(freshSession.runtimeId, freshSession.accountId)
  ) {
    setFreshSession(null);
  }
  const summaryRuntime = historicalRuntime ?? selectedRuntime;
  const summaryAccountId = detailQuery.data?.chat?.lastAccountId || "system";
  const summaryAccount = (accountsQuery.data?.resources ?? []).find(
    (account) => account.id === summaryAccountId,
  );
  const summaryModels =
    summaryAccountId !== "system" && summaryAccount?.authMode !== "subscription"
      ? (summaryAccount?.selectedModels ?? []).map((id) => ({
          id,
          name: summaryAccount?.modelDisplayNames?.[id] || id,
          reasoningOptions: [] as Array<{ id: string; name: string }>,
        }))
      : (summaryRuntime?.models ?? []);
  const summaryDefaultModel =
    summaryModels.find((item) => item.id === detailQuery.data?.chat?.lastModel)
      ?.id ??
    summaryModels[0]?.id ??
    "";
  const summaryDefaultReasoning =
    detailQuery.data?.chat?.lastReasoning ||
    summaryAccount?.defaultReasoning ||
    summaryRuntime?.defaultReasoning ||
    "";
  const updateExecutionSelection = (
    patch: Partial<{
      accountId: string;
      model: string;
      permissionLevel: PermissionLevel;
      reasoning: string;
      fast: boolean | null;
      contextWindow: string;
      runtimeId: string;
    }>,
  ) => {
    const nextRuntime = patch.runtimeId ?? effectiveRuntimeID;
    const nextAccount = patch.accountId ?? selectedAccountId;
    const changesRuntimeOrAccount =
      nextRuntime !== effectiveRuntimeID || nextAccount !== selectedAccountId;
    if (
      sessionTargetId &&
      changesRuntimeOrAccount &&
      (conversationSource
        ? needsSourceHandoff(nextRuntime, nextAccount)
        : Boolean(activeChatId && runtimeMessages.length > 0))
    ) {
      setSessionSwitch({
        chatId: sessionTargetId,
        patch,
        runtimeId: nextRuntime,
        accountId: nextAccount,
        reason: "switch",
      });
      return;
    }
    const { accountId: selectedAccount, ...viewPatch } = patch;
    if (selectedAccount !== undefined) selectAccount(selectedAccount);
    const saveSourceModel = entry?.onSourceModelChange;
    const sourceDefaults = entry?.defaults;
    if (
      saveSourceModel &&
      viewPatch.model &&
      (viewPatch.runtimeId ?? effectiveRuntimeID) ===
        sourceDefaults?.runtimeId &&
      (selectedAccount ?? selectedAccountId) ===
        (sourceDefaults?.accountId || "system")
    ) {
      if (viewPatch.model !== selectedModel) saveSourceModel(viewPatch.model);
      updateChatViewState({ ...viewPatch, model: "" });
      return;
    }
    updateChatViewState(viewPatch);
  };
  const requestedProjectId =
    !activeChatId && (!entry || teamSelectionReady)
      ? searchParams.get("projectId")?.trim()
      : undefined;
  const workspaceSelectionKey =
    nativeChat || requestedProjectId ? workspaceScopeKey : selectedWakerID;
  const explicitDraftSelection =
    (!entry || teamSelectionReady) && workspaceSelectionKey
      ? (draftWorkspaceSelections[workspaceSelectionKey] ??
        (requestedProjectId
          ? { type: "project" as const, projectId: requestedProjectId }
          : undefined))
      : undefined;
  const exactProjectId =
    explicitDraftSelection?.type === "project"
      ? explicitDraftSelection.projectId
      : recentProjectID;
  const exactProject = useQuery({
    ...getProjectOptions(
      withLocalErrorSurface({
        path: { projectId: exactProjectId || "" },
      }),
    ),
    enabled:
      sceneActive &&
      !activeChatId &&
      Boolean(exactProjectId) &&
      !projectPage.some((project) => project.id === exactProjectId),
    subscribed: sceneActive,
  });
  const projects =
    exactProject.data &&
    !projectPage.some((project) => project.id === exactProjectId)
      ? [...projectPage, exactProject.data]
      : projectPage;
  const selectedDraftProject =
    explicitDraftSelection?.type === "project"
      ? projects.find(
          (project) =>
            project.id === explicitDraftSelection.projectId &&
            project.available,
        )
      : explicitDraftSelection || conversation
        ? undefined
        : projects.find(
            (project) => project.id === recentProjectID && project.available,
          );
  const draftWorkingDirectory =
    explicitDraftSelection?.type === "folder"
      ? explicitDraftSelection.path
      : "";
  const workspaceDirectory = conversation
    ? (conversation.source?.workspaceDirectory ?? draftWorkingDirectory)
    : (detailQuery.data?.chat?.workspaceDirectory ??
      (entry ? "" : draftWorkingDirectory));
  const linkAdditionalWorkingDirectories =
    conversation?.source?.additionalWorkingDirectories ??
    detailQuery.data?.chat?.additionalWorkingDirectories;
  const managedWorkspace = Boolean(
    activeChatId &&
    !activeChat?.projectName &&
    !(nativeChat && linkAdditionalWorkingDirectories?.length),
  );
  const gitWorkspaceDirectories = resolveGitWorkspaceDirectories({
    additionalWorkingDirectories: linkAdditionalWorkingDirectories,
    selectedDraftProject,
    workspaceDirectory,
    managed: managedWorkspace,
  });
  const terminalWorkingDirectory =
    !entry && !boardDraft && presentation === "workspace"
      ? (detailQuery.data?.chat?.additionalWorkingDirectories?.[0] ??
        workspaceDirectory)
      : undefined;
  const fileRoots = (() => {
    if (conversation && !canConfigureTeamTurn)
      return chatFileRoots(
        workspaceDirectory,
        linkAdditionalWorkingDirectories,
      );
    if (activeChatId && workspaceDirectory)
      return chatFileRoots(
        workspaceDirectory,
        detailQuery.data?.chat?.additionalWorkingDirectories,
      );
    const project = selectedDraftProject;
    const projectRoots = (project?.sources ?? [])
      .filter((source) => source.available && source.path)
      .flatMap((source) => (source.path ? [source.path] : []));
    if (projectRoots.length > 0) return projectRoots;
    return workspaceDirectory ? [workspaceDirectory] : [];
  })();

  const refreshChatMetadata = useCallback(
    (targetChatId?: string, targetWakerId?: string) => {
      if (targetChatId) {
        void queryClient.invalidateQueries({
          queryKey: getChatQueryKey({ path: { chatId: targetChatId } }),
        });
      }
      if (nativeChat) {
        void queryClient.invalidateQueries({ queryKey: nativeChatListKey });
      } else if (targetWakerId) {
        void queryClient.invalidateQueries({
          queryKey: chatListKey(targetWakerId),
        });
      }
      if (teamId) {
        void queryClient.invalidateQueries({
          queryKey: teamChatListKey(teamId),
        });
      }
    },
    [nativeChat, queryClient, teamId],
  );
  const refreshEntry = entry?.onRefresh;
  const refreshDetail = useCallback(() => {
    refreshChatMetadata(activeChatId, selectedWakerID);
    refreshEntry?.();
  }, [activeChatId, refreshChatMetadata, selectedWakerID, refreshEntry]);
  const acceptStarted = useCallback(
    (result: AcceptedExecution) => {
      const createdID = result.chat?.id;
      if (entry) {
        if (createdID && !activeChatId) {
          markSkipComposerClearOnCreate();
          workbench.bindToChat(createdID);
          workspace.dispatch({
            type: "migrate",
            toScopeKey: `chat:${createdID}`,
          });
        }
        entry.onAccepted(result);
        entry.onRefresh?.();
      } else if (createdID && !chatId) {
        markSkipComposerClearOnCreate();
        workspace.dispatch({
          type: "migrate",
          toScopeKey: `chat:${createdID}`,
        });
        const wakerId = result.chat?.wakerId ?? selectedWaker?.id ?? "";
        navigate(chatHref(createdID, wakerId, result.chat?.teamId || teamId), {
          replace: !boardDraft,
        });
      }
    },
    [
      activeChatId,
      boardDraft,
      chatId,
      entry,
      markSkipComposerClearOnCreate,
      navigate,
      selectedWaker?.id,
      teamId,
      workbench,
      workspace,
    ],
  );

  const send = useMutation(sendMessageMutation());
  const create = useMutation(createChatMutation());
  const cancel = useMutation(cancelChatExecutionMutation());
  const cancelFirst = useMutation(cancelFirstChatExecutionMutation());
  const resolveApproval = useMutation(resolveApprovalMutation());
  const resolveElicitation = useMutation(resolveElicitationMutation());
  const notifyApproval = useCallback(
    (approval: PendingApproval) => {
      const approvalId = approval.approvalId;
      if (!approvalId) return;
      if (nativeChat || selectedWakerID) {
        void queryClient.invalidateQueries({
          queryKey: selectedWakerID
            ? chatListKey(selectedWakerID)
            : nativeChatListKey,
        });
      }
    },
    [nativeChat, queryClient, selectedWakerID],
  );
  const messageSource = chatMessageSource(
    queryClient,
    activeChatId,
    {
      messages: runtimeMessages,
      latestSequence: latestMessageSequence,
      ready: !activeChatId || Boolean(messagesQuery.data),
    },
    {
      summary: detailQuery.data?.chat,
      summaryError: detailQuery.error,
      historyError: messagesQuery.error,
    },
  );
  const composerWorkTicketTransfer =
    entry?.workTicketTransfer ??
    (ticketOrigin && sceneActive
      ? {
          origin: ticketOrigin,
          replyHasTicket: Boolean(
            replyTo?.messageId && workTickets.has(replyTo.messageId),
          ),
          refresh: () => messageSource.reconcile(),
        }
      : undefined);
  const publicMainConversation =
    conversation?.view === "main" && !conversation.defaultConversation;
  const chatRuntime = useChatRuntime({
    conversationKey: currentChatKey,
    queueKey: runtimeQueueKey,
    queueActive: sceneActive,
    singleSubmission:
      !publicMainConversation &&
      Boolean(
        presentation === "composer" ||
        conversation ||
        boardDraft ||
        (optimizeProfile && !activeChatId),
      ),
    scopedSubmissions: Boolean(conversation),
    allowConcurrentSubmissions:
      publicMainConversation &&
      !mainConversationRequiresQueue(effectiveRuntimeID),
    chatId: activeChatId,
    messageSource,
    activeExecutionId: detailQuery.data?.chat?.activeExecutionId,
    lastEndedExecutionId: detailQuery.data?.chat?.lastEndedExecutionId,
    initialInteractionSequence: detailQuery.data?.chat?.latestSequence,
    initialPendingApprovals: detailQuery.data?.chat?.pendingApprovals,
    initialPendingElicitations: detailQuery.data?.chat?.pendingElicitations,
    isLoading: Boolean(
      activeChatId && (detailQuery.isLoading || messagesQuery.isLoading),
    ),
    isSendDisabled: Boolean(
      routeTransitioning ||
      !sceneActive ||
      entry?.isHistoryLoading ||
      entry?.isSendDisabled ||
      (!nativeChat && !selectedWakerID) ||
      Boolean(draftTeamId && (!teamLead || !selectedWaker)) ||
      !effectiveRuntimeID ||
      ((boardDraft || nativeChat) && !selectedRuntime) ||
      awaitingChat ||
      (ordinaryDraft &&
        !nativeChat &&
        !boardDraft &&
        !conversation?.sessionSource?.lastRuntimeId &&
        wakersQuery.isPending) ||
      wakerDefaultUnavailable ||
      nativeSelectionBlocked,
    ),
    serverManagedQueue: false,
    allowSteering:
      !entry &&
      !freshSession &&
      Boolean(selectedRuntime) &&
      (!detailQuery.data?.chat?.activeExecutionId ||
        historicalRuntime?.id === selectedRuntime?.id),

    attachmentOnlyText: t("attachmentOnlyMessage"),
    referenceOnlyText: t("codeReferenceOnlyMessage"),
    incompleteErrorText: t("executionIncomplete"),
    selection: {
      optimizeProfile: optimizeProfile && !activeChatId,
      accountId: selectedAccountId,
      runtimeId: executionSelection.selection.runtimeId,
      model: selectedModel,
      reasoning: selectedReasoning,
      fast: selectedFast,
      contextWindow: executionSelection.selection.contextWindow,
      permissionLevel: selectedPermissionLevel,
      skillIds: selectedSkillIDs,
      selectedSkills,
      pluginIds: selectedPluginIDs,
      selectedPlugins,
      connectorIds: selectedConnectorIDs,
      selectedConnectors,
      codeReferences: selectedCodeReferences,
      codeReferenceOnly,
      replyTo: replyEnabled ? replyTo : undefined,
      deferReplySteering: Boolean(
        ticketOrigin &&
        replyTo &&
        (workTickets.has(replyTo.messageId) ||
          !checkedMessages.has(replyTo.messageId)),
      ),
      workflow,
      workflowOnly,
    },
    onMessageAccepted: () => {
      changeReplyTo(undefined);
      clearComposer();
    },
    captureDraft: conversation
      ? (message) =>
          captureTeamComposerDraft(
            workflowDrafts,
            workspaceScopeKey,
            message,
            queueStore.notifyComposerDraftRestored,
            { renewAttachments: true },
          )
      : undefined,
    captureReplyDraft: () => {
      const editor = replyDraftRef.current;
      const target = replyToRef.current;
      if (!editor || !target) return;
      const restoreDocument = editor.capture();
      return {
        isEmpty: () =>
          replyDraftRef.current === editor &&
          !replyToRef.current &&
          editor.isEmpty(),
        restore: () => {
          restoreDocument();
          changeReplyTo(target);
        },
      };
    },
    onMessageRejected: (selection, mode) => {
      if (mode === "edit") changeReplyTo(selection.replyTo);
      if (selection.optimizeProfile && !activeChatId)
        selectProfileOptimization(true);
      setComposerRestoreRevision((revision) => revision + 1);
      if (!selectedWakerID) return;
      setSelectedSkillIDsByWaker((current) => ({
        ...current,
        [selectedWakerID]: Array.from(
          new Set([
            ...(current[selectedWakerID] ?? []),
            ...(selection.skillIds ?? []),
          ]),
        ),
      }));
      setSelectedPluginIDsByWaker((current) => ({
        ...current,
        [selectedWakerID]: Array.from(
          new Set([
            ...(current[selectedWakerID] ?? []),
            ...(selection.pluginIds ?? []),
          ]),
        ),
      }));
      setSelectedConnectorIDsByWaker((current) => ({
        ...current,
        [selectedWakerID]: Array.from(
          new Set([
            ...(current[selectedWakerID] ?? []),
            ...(selection.connectorIds ?? []),
          ]),
        ),
      }));
    },
    onApprovalRequested: notifyApproval,
    prepareSubmission: (
      text,
      targetChatId,
      attachmentPaths = [],
      selection,
    ) => {
      const message = {
        nativeSteer: selection?.steerExecutionId ? true : undefined,
        steerExecutionId: selection?.steerExecutionId,
        text,
        ...((conversation || ordinaryChatDestination) &&
        selection?.attachmentOnly
          ? { attachmentOnly: true }
          : {}),
        ...((conversation || ordinaryChatDestination) &&
        selection?.codeReferenceOnly
          ? { codeReferenceOnly: true }
          : {}),
        workflowId: selection?.workflow?.id,
        accountId: selection?.accountId ?? "system",
        runtimeId: selection?.runtimeId ?? "",
        model: selection?.model ?? "",
        reasoning: selection?.reasoning ?? "",
        fast: selection?.fast,
        contextWindow: selection?.contextWindow,
        permissionLevel: selection?.permissionLevel ?? selectedPermissionLevel,
        attachments: attachmentPaths.map((sourcePath) => ({ sourcePath })),
        skillIds: selection?.skillIds ?? [],
        pluginIds: selection?.pluginIds ?? [],
        connectorIds: selection?.connectorIds ?? [],
        codeReferences: (selection?.codeReferences ?? []).flatMap(
          ({ path, startLine, endLine, content }) => {
            if (!path) return [];
            if (!startLine && !endLine && !content) {
              return [{ path, startLine: 0, endLine: 0, content: "" }];
            }
            return startLine && endLine && content
              ? [{ path, startLine, endLine, content }]
              : [];
          },
        ),
      };
      const sessionTransition =
        (!conversationSourceId ||
          needsSourceHandoff(message.runtimeId, message.accountId)) &&
        hasSessionChoice(
          conversationSourceId ?? targetChatId,
          message.runtimeId,
          message.accountId,
        )
          ? freshSession
          : null;
      const body: ChatMessageRequest = {
        ...message,
        ...(sessionTransition
          ? {
              startNewSession: true,
              historyTurns: sessionTransition.historyTurns,
              historyMode: sessionTransition.historyMode,
              summaryModel: sessionTransition.summaryModel,
              summaryReasoning: sessionTransition.summaryReasoning,
            }
          : {}),
      };
      if (entry) {
        // 显式权限需要固定工作范围，避免 Router 将输入续到权限已冻结的工单。
        const workspace =
          explicitDraftSelection ??
          (canConfigureTeamTurn && permissionLevel
            ? { type: "managed" as const }
            : undefined);
        return entry.prepareSubmission(body, targetChatId, workspace);
      }
      if (targetChatId) {
        const sendBody = {
          ...body,
          ...(selection?.replyTo
            ? { replyToMessageId: selection.replyTo.messageId }
            : {}),
        };
        const requestScope = `${workspaceScopeKey}:send:${targetChatId}`;
        const prepared = withStableCreateRequest(requestScope, sendBody);
        const submissionId = prepared.clientRequestId;
        const retire = () =>
          clearStableCreateRequest(requestScope, submissionId);
        return {
          submissionId,
          confirmAccepted: () => {
            retire();
            if (sessionTransition)
              setFreshSession((current) =>
                current === freshSession ? null : current,
              );
          },
          confirmRejected: (error) => {
            if (!(error instanceof ApiError)) return false;
            if (applicationErrorKey(error.code) !== "OperationCanceled")
              return false;
            retire();
            return true;
          },
          accept: async (_message, signal) => {
            const result = await send.mutateAsync({
              path: { chatId: targetChatId },
              body: { ...sendBody, submissionId },
              signal,
            });
            return result.published ? { published: true } : result;
          },
        };
      }
      const owner = nativeChat
        ? { chatMode: "cli" as const }
        : { wakerId: selectedWaker?.id ?? "" };
      const createInput = {
        ...message,
        ...(selection?.optimizeProfile ? { optimizeProfile: true } : {}),
        ...owner,
        ...(draftTeamId ? { teamId: draftTeamId } : {}),
        projectId:
          explicitDraftSelection?.type === "project"
            ? explicitDraftSelection.projectId
            : (selectedDraftProject?.id ?? ""),
        workingDirectory:
          selectedDraftProject || explicitDraftSelection?.type === "project"
            ? ""
            : workspaceDirectory,
      };
      const createRequest = withStableCreateRequest(
        workspaceScopeKey,
        createInput,
      );
      const finish = () =>
        clearStableCreateRequest(
          workspaceScopeKey,
          createRequest.clientRequestId,
        );
      const cancelSubmission = async () => {
        await cancelFirst.mutateAsync({
          query: {
            ...owner,
            clientRequestId: createRequest.clientRequestId,
          },
        });
      };
      if (boardDraft || selection?.optimizeProfile) {
        setBoardModelPickerOpen(false);
        return {
          ...prepareFirstChatSubmission(
            createRequest,
            (body, signal) => create.mutateAsync({ body, signal }),
            finish,
          ),
          cancel: cancelSubmission,
        };
      }
      return {
        submissionId: createRequest.clientRequestId,
        confirmAccepted: finish,
        confirmRejected: (error) => {
          if (
            !(error instanceof ApiError) ||
            applicationErrorKey(error.code) !== "OperationCanceled"
          )
            return false;
          finish();
          return true;
        },
        cancel: cancelSubmission,
        accept: (_message, signal) =>
          create.mutateAsync({ body: createRequest, signal }),
      };
    },
    cancel: async (target) => {
      const invocation = chatInvocationGuard.capture(
        activeChatId,
        runtimeQueueKey,
      );
      if (
        !target ||
        !invocation.chatId ||
        !chatInvocationGuard.isCurrent(invocation)
      )
        return;
      await cancel.mutateAsync({
        path: { chatId: invocation.chatId },
        query: target,
      });
    },
    onSettled: (result, invocation) => {
      const hasSnapshot = commitAcceptedChat(queryClient, result.chat);
      refreshChatMetadata(
        hasSnapshot ? undefined : (result.chat?.id ?? invocation.chatId),
        result.chat?.wakerId ?? selectedWakerID,
      );
    },
    onStarted: (result) => {
      if (!sceneActiveRef.current) {
        pendingAcceptedRef.current = { key: currentChatKey, result };
        return;
      }
      acceptStarted(result);
    },
    onTerminal: refreshDetail,
  });
  const { addPastedFiles, attachmentsPending } =
    useTeamComposerDraftAttachments(
      chatRuntime.runtime.thread.composer,
      workflowDrafts,
      workspaceScopeKey,
      Boolean(conversation),
    );
  const scopedComposer = chatRuntime.runtime.thread.composer;
  const markRetention = entry?.onRetentionChange;
  const watchRecoveryDraft =
    Boolean(conversation) &&
    chatRuntime.scopedRecovery.some(({ edit }) => edit);
  const watchComposerDraft = Boolean(markRetention) || watchRecoveryDraft;
  const subscribeToComposerDraft = useCallback(
    (listener: () => void) =>
      watchComposerDraft ? scopedComposer.subscribe(listener) : () => {},
    [scopedComposer, watchComposerDraft],
  );
  const composerDraftOccupied = useSyncExternalStore(
    subscribeToComposerDraft,
    () => {
      if (!watchComposerDraft) return false;
      const { text, attachments } = scopedComposer.getState();
      return Boolean(
        (markRetention ? text : text.trim()) || attachments.length || replyTo,
      );
    },
  );
  const recoveryDraftOccupied = Boolean(conversation && composerDraftOccupied);
  const retainLocalState = Boolean(
    markRetention &&
    (composerDraftOccupied ||
      attachmentsPending ||
      chatRuntime.hasLocalSubmission ||
      chatRuntime.sendFailure.kind !== "none" ||
      selectedCodeReferences.length ||
      selectedSkillIDsByWaker[selectedWakerID ?? ""]?.length ||
      selectedPluginIDs.length ||
      selectedConnectorIDsByWaker[selectedWakerID ?? ""]?.length ||
      workbench.snapshot.tabs.some((tab) => tab.kind !== "chat-history")),
  );
  useLayoutEffect(() => {
    markRetention?.(retainLocalState);
  }, [markRetention, retainLocalState]);
  useEffect(() => {
    const pending = pendingAcceptedRef.current;
    if (!sceneActiveRef.current || !pending || pending.key !== currentChatKey)
      return;
    pendingAcceptedRef.current = null;
    acceptStarted(pending.result);
  }, [acceptStarted, sceneActive, currentChatKey]);
  const configurationChanged = entry?.onConfigurationChange;
  const runningChanged = entry?.onRunningChange;
  useEffect(() => {
    configurationChanged?.(
      sceneActive && !executionSelection.loading && effectiveRuntimeID
        ? {
            runtimeId: effectiveRuntimeID,
            accountId: selectedAccountId,
            model: selectedModel,
            reasoning: selectedReasoning,
            permissionLevel: selectedPermissionLevel,
          }
        : undefined,
    );
  }, [
    configurationChanged,
    sceneActive,
    executionSelection.loading,
    effectiveRuntimeID,
    selectedAccountId,
    selectedModel,
    selectedReasoning,
    selectedPermissionLevel,
  ]);
  useEffect(() => {
    if (sceneActive) runningChanged?.(chatRuntime.isRunning);
  }, [runningChanged, chatRuntime.isRunning, sceneActive]);
  useEffect(() => {
    if (chatRuntime.sendFailure.kind !== "session-not-found") {
      offeredRecoveryRef.current = "";
      return;
    }
    if (!activeChatId || sessionSwitch || freshSession) return;
    const key = `${activeChatId}:${effectiveRuntimeID}:${selectedAccountId}`;
    if (offeredRecoveryRef.current === key) return;
    offeredRecoveryRef.current = key;
    setSessionSwitch({
      chatId: activeChatId,
      patch: {},
      runtimeId: effectiveRuntimeID,
      accountId: selectedAccountId,
      reason: "recovery",
    });
  }, [
    activeChatId,
    chatRuntime.sendFailure.kind,
    effectiveRuntimeID,
    freshSession,
    selectedAccountId,
    sessionSwitch,
  ]);
  const requests: ChatRequestSource = conversation?.requests ?? {
    chatId: activeChatId,
    pendingApprovals: chatRuntime.pendingApprovals,
    pendingElicitations: chatRuntime.pendingElicitations,
    onSettled: (targetChatId) =>
      refreshChatMetadata(targetChatId, selectedWakerID),
    onElicitationSettled: () => void messageSource.reconcile().catch(() => {}),
    resolveApproval: (targetChatId, approvalId, optionId) =>
      resolveApproval.mutateAsync({
        path: { chatId: targetChatId, approvalId },
        body: { optionId },
      }),
    resolveElicitation: (targetChatId, elicitationId, content, declined) =>
      resolveElicitation.mutateAsync({
        path: { chatId: targetChatId, elicitationId },
        body: { content, declined },
      }),
  };
  const {
    approvalSubmissionState,
    elicitationSubmissionState,
    resolveApprovalChoice,
    resolveElicitationChoice,
  } = useChatInteractions({
    ...requests,
    conversationKey: currentChatKey,
    guard: chatInvocationGuard,
    queueKey: runtimeQueueKey,
  });
  const historyIsLoading = Boolean(
    entry?.isHistoryLoading ||
    routeTransitioning ||
    (activeChatId &&
      !messagesQuery.data &&
      !messagesQuery.isError &&
      !chatRuntime.hasVisibleMessages),
  );
  const historyError =
    sceneActive && activeChatId && !routeTransitioning
      ? (chatReadError(messagesQuery, t("loadMessagesFailed")) ??
        chatReadError(detailQuery, t("loadMessagesFailed")))
      : undefined;

  const selectWorkingFolder = (path: string) => {
    if (workspaceSelectionKey) {
      selectDraftWorkspace(workspaceSelectionKey, {
        type: "folder",
        path,
      });
    }
  };
  const pickDirectory = async () => {
    const selected = await selectDirectory();
    if (selected) selectWorkingFolder(selected);
  };
  const selectedModelName = selectedModelOption?.name ?? selectedModel;
  const wakerName = nativeChat
    ? runtimeDisplayName(selectedRuntime ?? { id: effectiveRuntimeID }) ||
      t("common:partnerNavigation.nativeChat")
    : (selectedWaker?.name ?? t("wakerFallback"));
  const conversationAvatar = selectedWaker?.avatar;
  const conversationWakerId = selectedWakerID;
  const workspaceLabel =
    (conversation && !canConfigureTeamTurn
      ? conversation.source?.projectName || t("defaultWorkspace")
      : "") ||
    entry?.directoryLabel ||
    detailQuery.data?.chat?.projectName ||
    (managedWorkspace ? t("defaultWorkspace") : "") ||
    selectedDraftProject?.name ||
    (explicitDraftSelection?.type === "project"
      ? exactProject.isFetching || projectsQuery.isFetching
        ? t("projects")
        : t("projectUnavailable")
      : "") ||
    (workspaceDirectory ? workspaceDirectory.split(/[\\/]/).pop() : "") ||
    t("selectWorkspace");
  const permissionEvidenceReady = supportedPermissions.size > 0;
  const permissionWarning =
    permissionEvidenceReady && selectedPermissionUnsupported
      ? t("permissionUnsupported")
      : undefined;
  const permissionNote =
    permissionEvidenceReady &&
    !selectedPermissionUnsupported &&
    !supportedPermissions.has("full-access") &&
    defaultPermissionWasDowngraded
      ? t("permissionDowngraded")
      : undefined;

  const emptyState =
    !needsWaker || selectedWaker ? null : (
      <div className="text-content-secondary type-body grid h-full place-items-center px-6 text-center">
        {t("createWakerFirst")}
      </div>
    );
  const contributedEmptyState =
    typeof entry?.emptyState === "function"
      ? entry.emptyState({
          wakerName,
          avatar: conversationAvatar,
          isRunning: chatRuntime.isRunning,
        })
      : entry?.emptyState;
  const messageEmptyState = chatRuntime.hasVisibleMessages
    ? null
    : entry?.emptyState !== undefined
      ? contributedEmptyState
      : emptyState;

  const retryFirstSubmission = chatRuntime.retryFirstSubmission;
  const firstSendUnconfirmed = t("firstSendUnconfirmed");
  const showRecoveryPreviews = chatRuntime.scopedRecovery.length > 1;
  const boardInputLocked = Boolean(boardDraft && retryFirstSubmission);
  const {
    composerEffects,
    renderComposerSettings,
    renderContextStrip: renderComposerContextStrip,
  } = useChatComposerControls({
    hideWorkspace: conversation?.view === "main" && !canConfigureTeamTurn,
    // 原生草稿切换 CLI 时跟随目标的默认权限，用户已显式选择的权限继续保留。
    preservePermissionOnModelChange:
      !boardDraft && (!nativeChat || !startingChat || Boolean(permissionLevel)),
    executionControlsDisabled: Boolean(
      conversation?.fixedMember ||
      (boardDraft &&
        (boardInputLocked || chatRuntime.isRunning || !sceneActive)),
    ),
    permissionDisabled: teamWorkspace
      ? !teamSelectionReady || !selectedRuntime
      : undefined,
    loadAccounts: readExecutionCatalog,
    onModelPickerOpenChange: boardDraft ? setBoardModelPickerOpen : undefined,
    workspaceReadOnly: Boolean(
      (entry && !teamSelectionReady) ||
      boardInputLocked ||
      (boardDraft && chatRuntime.isRunning),
    ),
    selectedAccountId,
    activeChatId,
    availableReasoningOptions,
    modelOptionsOverride: availableModels,
    defaultModel: executionSelection.defaultModel,
    catalogState: executionSelection.catalogState,
    catalogIssue: executionSelection.catalogIssue,
    catalogPending: executionSelection.catalogPending,
    catalogRefreshing: executionSelection.catalogRefreshing,
    refreshCatalog: executionSelection.refreshCatalog,
    fastSupported: executionSelection.fastSupported,
    selectedFast,
    selectedContextWindow: executionSelection.selection.contextWindow,
    enableContextWindow: true,
    sessionSwitchPending: Boolean(
      sessionSwitch?.reason === "switch" &&
      sessionSwitch.chatId === sessionTargetId,
    ),
    thinkingPending: executionSelection.catalogPending,
    historicalRuntime,
    historicalRuntimeDisabled,
    wakerDefaultUnavailable,
    onPickDirectory: pickDirectory,
    onSelectManaged: () => {
      if (!workspaceSelectionKey) return;
      selectDraftWorkspace(workspaceSelectionKey, { type: "managed" });
    },
    onManageProjects: conversation?.onManageProjects,
    projectScope: conversation?.projectTeamId ? "team" : undefined,
    onSelectProject: (projectId) => {
      if (!workspaceSelectionKey) return;
      selectDraftWorkspace(workspaceSelectionKey, {
        type: "project",
        projectId,
      });
    },
    projects,
    runtimeId,
    runtimes,
    selectedDraftProject,
    selectedModel,
    selectedModelName,
    permissionNote,
    selectedPermissionLevel,
    selectedReasoning,
    selectedRuntime,
    selectedWakerId: selectedWakerID,
    supportedPermissions,
    updateExecutionSelection,
    workspaceDirectory,
    workspaceLabel,
  });
  const openWorkspacePanel = useCallback(
    () => setChatRightPanel("workspace"),
    [setChatRightPanel],
  );
  const openWorkbench =
    presentation === "composer" && composerHost?.scopeKey === workspaceScopeKey
      ? composerHost.onOpen
      : openWorkspacePanel;
  const {
    addCodeReference,
    openAttachmentFile,
    openBrowserLink,
    openCodeReference,
    openExecutionFileChange,
    fileWorkspaceProps,
    changesProps,
  } = useChatWorkspaceBindings({
    additionalWorkingDirectories: linkAdditionalWorkingDirectories,
    draftWorkingDirectories: activeChatId ? undefined : fileRoots,
    activeChatId,
    fileSource,
    query: workspaceQuery,
    updateViewState: updateChatViewState,
    workspaceDirectory,
    workspaceFiles,
    workspacePanelOpen: sceneActive && chatRightPanel === "workspace",
    workspaceScopeKey,
    onOpenWorkbench: openWorkbench,
  });
  const workflowTimeline = useChatWorkflowTimeline({
    chatId: activeChatId,
    scopeKey: workspaceScopeKey,
    active: sceneActive,
    enabled: Boolean(workflowPicker?.search),
    messages: chatRuntime.messages,
    onOpenWorkbench: openWorkspacePanel,
  });
  const reviewingChat = detailQuery.data?.chat;
  const earliestLoadedPage = messagesQuery.data?.pages.at(-1);
  const earliestLoadedMessage = earliestLoadedPage?.hasMore
    ? messages[0]
    : undefined;
  const skillTimeline = useChatSkillTimeline({
    windowReady: Boolean(earliestLoadedPage),
    fromSequence: earliestLoadedPage?.nextBeforeSequence,
    fromTime: earliestLoadedMessage?.createdAt,
    chatId: activeChatId ?? "",
    wakerId:
      !entry &&
      !boardDraft &&
      !activeMemberTab &&
      presentation === "workspace" &&
      reviewingChat?.id === activeChatId &&
      !reviewingChat?.hiddenFromWakerHistory
        ? (reviewingChat?.wakerId ?? "")
        : "",
    active: sceneActive,
    partners: wakers,
    skillCategories,
    connectorCategories,
  });
  const chatAdapter: ChatWorkspaceAdapter = {
    identity: {
      chatId: activeChatId,
      key: currentChatKey,
      scopeKey: workspaceScopeKey,
      terminalWorkingDirectory,
      workspaceDirectory,
    },
    snapshot: {
      isRunning: chatRuntime.isRunning,
      pendingApprovalCount: chatRuntime.pendingApprovals.length,
      pendingElicitationCount: chatRuntime.pendingElicitations.length,
      streamState: chatRuntime.streamState,
    },
    thread: {
      showFileChanges: entry?.showFileChanges,
      fileScopeChatId: activeChatId,
      readingChatId:
        !activeMemberTab &&
        (entry || detailQuery.data?.chat?.id === activeChatId)
          ? activeChatId
          : undefined,
      forkSession:
        activeMemberTab || entry
          ? undefined
          : {
              chatId: activeChatId,
              wakerId: selectedWakerID,
              messages,
              latestExecutionId:
                messagesQuery.data?.pages[0]?.forkLatestExecutionId,
              enabled:
                sceneActive && detailQuery.isSuccess && messagesQuery.isSuccess,
            },
      forkSourceChatId: detailQuery.data?.chat?.forkSourceChatId,
      onOpenForkSource: async (sourceChatId: string) => {
        try {
          await queryClient.fetchQuery({
            ...getChatOptions({ path: { chatId: sourceChatId } }),
            staleTime: 0,
          });
          navigate(chatHref(sourceChatId, selectedWakerID ?? ""));
          return true;
        } catch {
          return false;
        }
      },
      forkBoundaryMessageId: detailQuery.data?.chat?.forkSourceChatId
        ? runtimeMessages.findLast((message) => message.inherited)?.id
        : undefined,
      runtime: chatRuntime.runtime,
      messages: chatRuntime.messages,
      workTickets,
      localQueue: chatRuntime.localQueue,
      afterMessages: workTicketLoadError ? (
        <>
          {skillTimeline.loadError}
          <div className="px-6">
            <WorkTicketLoadError {...workTicketLoadError} />
          </div>
        </>
      ) : (
        skillTimeline.loadError
      ),
      timelineEvents: [...workflowTimeline.events, ...skillTimeline.events],
      workflowInvocation: workflowTimeline.workflowInvocation,
      composerRecovery:
        chatRuntime.scopedRecovery.length > 0 ? (
          <div className="flex w-full min-w-0 flex-col gap-2">
            {chatRuntime.scopedRecovery.map(
              ({ id, text, failure, retry, edit }) => (
                <div
                  key={id}
                  role="alert"
                  className="type-ui flex w-full min-w-0 flex-wrap items-center gap-2"
                >
                  <div className="flex min-w-0 flex-1 basis-32 items-center gap-2">
                    <AlertTriangle
                      aria-hidden="true"
                      className="text-destructive size-icon-md shrink-0"
                    />
                    <p
                      className="text-destructive min-w-0 flex-1 break-words"
                      title={text || undefined}
                    >
                      {failure.kind !== "none"
                        ? applicationErrorMessage({
                            code: failure.errorCode,
                            params: failure.errorParams,
                            message: failure.message,
                            messageSource: failure.messageSource,
                            fallback: firstSendUnconfirmed,
                          })
                        : firstSendUnconfirmed}
                      {showRecoveryPreviews && text && (
                        <span className="text-content-secondary block truncate">
                          {text}
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
                    {edit ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={
                          showRecoveryPreviews && text
                            ? `${t("editFirstSend")} · ${text}`
                            : undefined
                        }
                        disabled={
                          chatRuntime.isRunning ||
                          !sceneActive ||
                          recoveryDraftOccupied
                        }
                        onClick={edit}
                      >
                        {t("editFirstSend")}
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-label={
                        showRecoveryPreviews && text
                          ? `${t("retryFirstSend")} · ${text}`
                          : undefined
                      }
                      className="ml-auto shrink-0"
                      disabled={chatRuntime.isRunning || !sceneActive}
                      onClick={retry}
                    >
                      {t("retryFirstSend")}
                    </Button>
                  </div>
                </div>
              ),
            )}
          </div>
        ) : entry?.canvasInput &&
          nativeSelectionBlocked &&
          selectedRuntime &&
          !executionSelection.loading ? (
          <div className="type-ui flex w-full min-w-0 flex-wrap items-center justify-between gap-2">
            <span role="alert">{t("selectionUnavailable")}</span>
            {renderComposerSettings()}
          </div>
        ) : undefined,
      activityStatus:
        !conversation && retryFirstSubmission ? (
          <div
            role="status"
            className="type-ui flex min-w-0 flex-wrap items-center justify-between gap-2"
          >
            {firstSendUnconfirmed}
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={chatRuntime.isRunning || !sceneActive}
              onClick={retryFirstSubmission}
            >
              {t("retryFirstSend")}
            </Button>
          </div>
        ) : undefined,
      presentationScopeKey,
      active: sceneActive,
      wakerName,
      wakerId: conversationWakerId,
      nativeChat,
      emptyState: entry?.canvasInput
        ? entry.canvasInput.preview
        : messageEmptyState,
      composerPrompt: entry?.canvasInput || undefined,
      isHistoryLoading: historyIsLoading,
      historyError,
      replyTo: replyEnabled ? replyTo : undefined,
      onReplyToChange: replyEnabled ? changeReplyTo : undefined,
      registerReplyDraftEditor: replyEnabled
        ? registerReplyDraftEditor
        : undefined,
      renderComposerSettings: boardDraft
        ? () => (
            <>
              {boardDraft.renderPartnerPicker(
                chatRuntime.isRunning || boardInputLocked || !sceneActive,
              )}
              {renderComposerSettings()}
            </>
          )
        : renderComposerSettings,
      composerEffects,
      composerDraft: entry?.draft ?? promptDraft?.text,
      composerDraftReference: promptDraft?.skillId
        ? { kind: "skill", id: promptDraft.skillId }
        : promptDraft?.pluginId
          ? { kind: "plugin", id: promptDraft.pluginId }
          : promptDraft?.connectorId
            ? { kind: "connector", id: promptDraft.connectorId }
            : undefined,
      renderComposerContextStrip,
      composerReferences: entry
        ? entry.composerReferences
        : optimizeProfile && !activeChatId && !chatRuntime.isRunning
          ? [
              {
                id: wakerProfileOptimizationParam,
                label: t("profileOptimization"),
              },
            ]
          : undefined,
      onComposerReferencesChange: entry
        ? entry.onComposerReferencesChange
        : !nativeChat && !boardDraft && !activeChatId && !chatRuntime.isRunning
          ? (ids) =>
              selectProfileOptimization(
                ids.includes(wakerProfileOptimizationParam),
              )
          : undefined,
      composerSkills: enabledSkills,
      composerSkillsError: skillsQuery.isError,
      composerPlugins: enabledPlugins,
      composerPluginsError: pluginsQuery.isError,
      composerMembers: entry?.composerMembers,
      onMemberMentionChange: entry?.onMemberMentionChange,
      composerWorkflowPicker:
        workflowPicker && conversation
          ? { ...workflowPicker, addPastedFiles }
          : workflowPicker,
      composerSendBlocked: Boolean(conversation && attachmentsPending),
      composerSelectionScopeKey: JSON.stringify([
        selectionScopeKey,
        selectedWakerID,
      ]),
      composerWorkTicketTransfer: composerWorkTicketTransfer && {
        ...composerWorkTicketTransfer,
        onAccepted: () => {
          changeReplyTo(undefined);
          clearComposer();
        },
      },
      selectedPluginIds: selectedPluginIDs,
      onPluginSelectionChange: setSelectedPluginIDs,
      composerConnectors: enabledConnectors,
      composerConnectorsError: connectorsQuery.isError,
      composerFileRoots: fileRoots,
      availableSkillIds: availableSkillIDs,
      availableConnectorIds: availableConnectorIDs,
      selectedSkillIds: selectedSkillIDs,
      selectedConnectorIds: selectedConnectorIDs,
      onSkillSelectionChange: setSelectedSkillIDs,
      onConnectorSelectionChange: setSelectedConnectorIDs,
      codeReferenceRequest: entry?.codeReferenceRequest ?? codeReferenceRequest,
      composerClearRevision,
      composerRestoreRevision,
      linkWorkspaceRoot: workspaceDirectory,
      linkAdditionalWorkingDirectories,
      onOpenLink: openBrowserLink,
      onCodeReferencesChange: (references, referenceOnly) =>
        updateChatViewState({
          selectedCodeReferences: references,
          codeReferenceOnly: referenceOnly,
        }),
      onOpenCodeReference: openCodeReference,
      onOpenFile: openAttachmentFile,
      onOpenFileChange: openExecutionFileChange,
      contextMetrics: chatRuntime.contextMetrics,
      sendFailure: chatRuntime.sendFailure,
      errorScopes: [runtimeQueueKey, `chat:${requests.chatId}`],
      onRecoverSession: () => {
        if (!activeChatId) return;
        setSessionSwitch({
          chatId: activeChatId,
          patch: {},
          runtimeId: effectiveRuntimeID,
          accountId: selectedAccountId,
          reason: "recovery",
        });
      },
      hasEarlierMessages: sceneActive && Boolean(messagesQuery.hasNextPage),
      isLoadingEarlier: messagesQuery.isFetchingNextPage,
      onLoadEarlier: () =>
        messagesQuery
          .fetchNextPage({ cancelRefetch: false, throwOnError: true })
          .then(() => {}),
      warning: permissionWarning,
      requestedInteractionId: searchParams.get("request") ?? undefined,
      pendingApprovals: sceneActive ? requests.pendingApprovals : [],
      approvalSubmissionState,
      onResolveApproval: (approvalId, optionId) =>
        void resolveApprovalChoice(approvalId, optionId),
      pendingElicitations:
        sceneActive && !routeTransitioning ? requests.pendingElicitations : [],
      elicitationSubmissionState,
      onResolveElicitation: (elicitationId, content, declined) =>
        void resolveElicitationChoice(elicitationId, content, declined),
    },
  };

  if (embedded) {
    return (
      <div className="bg-surface-scene h-full min-h-0 min-w-0">
        <ChatConversation
          {...chatAdapter.thread}
          composerLayout="ordinary"
          isRunning={chatAdapter.snapshot.isRunning}
        />
      </div>
    );
  }

  return (
    <>
      {presentation === "composer" ? (
        <ChatConversation
          {...chatAdapter.thread}
          presentation="composer"
          composerExecutionFailure={conversation?.executionFailure}
          queuedMessages={conversation?.queuedMessages}
          fileScopeChatId={
            conversation?.view === "source"
              ? conversation.source?.id
              : activeChatId
          }
          composerAutoFocus={!boardDraft && conversation?.view !== "source"}
          composerLayout={
            boardDraft
              ? "ordinary"
              : conversation &&
                (publicMainConversation && !teamWorkspace
                  ? "compact"
                  : "ordinary")
          }
          composerSingleSubmission={Boolean(
            boardDraft || (conversation && !publicMainConversation),
          )}
          composerAlwaysShowSend={publicMainConversation}
          composerBeforeSend={
            conversationSourceId
              ? () => {
                  if (
                    !needsSourceHandoff(
                      effectiveRuntimeID,
                      selectedAccountId,
                    ) ||
                    hasSessionChoice(
                      sessionTargetId,
                      effectiveRuntimeID,
                      selectedAccountId,
                    )
                  )
                    return true;
                  setSessionSwitch({
                    chatId: conversationSourceId,
                    patch: {},
                    runtimeId: effectiveRuntimeID,
                    accountId: selectedAccountId,
                    reason: "switch",
                  });
                  return false;
                }
              : undefined
          }
          composerDisabled={Boolean(
            boardInputLocked ||
            (boardDraft && chatRuntime.isRunning) ||
            entry?.isSendDisabled ||
            chatRuntime.activeExecutionId,
          )}
          isRunning={chatAdapter.snapshot.isRunning}
        />
      ) : (
        <ChatWorkspaceSurface
          ordinaryConversation
          allowSideChat={nativeChat ? false : undefined}
          chatOwner={
            nativeChat
              ? undefined
              : teamId
                ? { kind: "team", id: teamId }
                : activeChatId === chatId && detailQuery.data?.chat?.wakerId
                  ? { kind: "waker", id: detailQuery.data.chat.wakerId }
                  : entry?.wakerId || resolvedWakerId || requestedWaker
                    ? {
                        kind: "waker",
                        id: entry?.wakerId || resolvedWakerId || requestedWaker,
                      }
                    : undefined
          }
          active={active && (entry?.active ?? true)}
          mainContent={entry?.mainContent}
          canvasInput={
            entry?.canvasInput === undefined
              ? undefined
              : Boolean(entry.canvasInput)
          }
          showSummary={entry?.showSummary}
          directoryLabel={entry?.directoryLabel}
          onNewChat={entry?.onNewChat}
          chatHistory={entry ? (entry.history ?? null) : undefined}
          activeRightPanel={chatRightPanel}
          adapter={chatAdapter}
          onAddCodeReference={addCodeReference}
          onDismissRightPanel={() => setChatRightPanel(undefined)}
          onOpenRightPanel={openWorkspacePanel}
          gitRoots={gitWorkspaceDirectories}
          workspace={workspace}
          fileWorkspaceProps={fileWorkspaceProps}
          changesProps={changesProps}
        />
      )}
      <ChatSessionTransitionDialog
        open={Boolean(
          sceneActive &&
          sessionSwitch &&
          sessionSwitch.chatId === sessionTargetId,
        )}
        reason={
          conversationSource
            ? "source-switch"
            : (sessionSwitch?.reason ?? "switch")
        }
        models={summaryModels.flatMap((item) =>
          item.id
            ? [
                {
                  id: item.id,
                  name: item.name || item.id,
                  reasoningOptions: (item.reasoningOptions ?? []).flatMap(
                    (option) =>
                      option.id
                        ? [{ id: option.id, name: option.name || option.id }]
                        : [],
                  ),
                },
              ]
            : [],
        )}
        reasoningOptions={(summaryRuntime?.reasoningOptions ?? []).flatMap(
          (option) =>
            option.id
              ? [{ id: option.id, name: option.name || option.id }]
              : [],
        )}
        defaultModel={summaryDefaultModel}
        defaultReasoning={summaryDefaultReasoning}
        onCancel={() => setSessionSwitch(null)}
        onConfirm={(choice) => {
          if (!sessionSwitch || sessionSwitch.chatId !== sessionTargetId)
            return;
          const { accountId: nextAccount, ...viewPatch } = sessionSwitch.patch;
          if (nextAccount !== undefined) selectAccount(nextAccount);
          updateChatViewState(viewPatch);
          setFreshSession({
            chatId: sessionSwitch.chatId,
            runtimeId: sessionSwitch.runtimeId,
            accountId: sessionSwitch.accountId,
            historyTurns: choice.turns,
            historyMode: choice.mode,
            summaryModel: choice.summaryModel,
            summaryReasoning: choice.summaryReasoning,
          });
          setSessionSwitch(null);
        }}
      />
    </>
  );
}
