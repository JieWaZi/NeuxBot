import {
  localizedDateTimeFormat,
  localizedNumberFormat,
} from "@/shared/i18n/format";
import { messageCompanionActivity } from "../runtime/companion-activity";
import { runtimeFailurePresentation } from "../model/runtime-failure-presentation";
import { chatContinuations, type ChatContinuation } from "./chat-continuation";
import {
  groupTeamReports,
  TeamReportExpansion,
  TeamReportGroup,
  type TeamReportGroupRow,
} from "./team-report-group";
import {
  ChatMessagePluginReferences,
  chatPluginReferences,
  type ChatPluginIcons,
  type ChatPluginOption,
} from "./chat-plugin-reference";
import { useChatHistoryScroll } from "./use-chat-history-scroll";
import {
  ChatEarlierMessagesButton,
  ChatHistoryLoadingState,
} from "./chat-history-loading-state";
import { useChatMessageLocator } from "./chat-message-locator";
import { AutomaticTaskReceiptCard } from "./automatic-task-receipt-card";
import type { WorkTicket } from "../api/work-tickets";
import {
  isWorkTicketTransfer,
  useComposerWorkTicketTransfer,
  type ComposerWorkTicketTransfer,
} from "./use-composer-work-ticket-transfer";
import {
  ChatMessageReplyActions,
  ComposerReplyContext,
  MessageReplyQuote,
  useSelectMessageReply,
} from "./chat-message-reply";
import {
  ChatMessageActionBar,
  MessageMoreButton,
} from "./chat-message-actions";
import {
  useChatReading,
  usePresentedChatBoundary,
  useVisibleScene,
} from "@/shared/api/chat-reading";
import { ChatForkContext, MessageForkAction } from "./chat-fork";
import {
  Link,
  useHref,
  useInRouterContext,
  useLocation,
  useNavigate,
} from "react-router-dom";
import { pluginDetailHref, usePluginReferenceIcons } from "@/modules/plugin";
import { chatHref } from "@/shared/lib/chat-navigation";
import {
  reportChatError,
  reportErrorNotice,
  captureErrorNoticeRecovery,
  resolveErrorNoticeRecovery,
} from "@/shared/api/error-notices";
import {
  ChatErrorActions,
  ChatErrorCard,
  useChatErrorNotices,
  MessageFailure,
  useChatHistoryError,
} from "./chat-error-card";
import {
  FileReferenceProvider,
  FileReferenceText,
} from "@/shared/workspace/file-reference-link";
import {
  AssistantRuntimeProvider,
  ComposerPrimitive,
  QueueItemPrimitive,
  useAui,
  useAuiState,
  type AssistantRuntime,
} from "@assistant-ui/react";
import {
  AlertTriangle,
  Brain,
  Cable,
  ChevronRight,
  CircleEllipsis,
  CornerDownRight,
  File,
  FilePenLine,
  FileSearch,
  Globe,
  LoaderCircle,
  ListStart,
  Plus,
  Shuffle,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useCallback,
  memo,
  useId,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type ComponentProps,
} from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { motion, useReducedMotion } from "motion/react";

import type { ResolvedFileReference } from "@/shared/workspace/file-reference";
import { cn } from "@/shared/lib/cn";
import {
  type ComposerAdd,
  ComposerField,
  ComposerTools,
} from "#affectui/chat-composer-clean";
import {
  ChatComposer,
  RunQueue,
  RunSend,
  RunStop,
} from "../ordinary-conversation/controls/composer";
import { readLayoutMotionTokens } from "@/shared/lib/ui-motion-tokens";
import { Avatar } from "@/shared/ui/avatar";
import { Collapsible, CollapsibleContent } from "@/shared/ui/collapsible";
import { Button } from "@/shared/ui/button";
import { RetainedPresence } from "@/shared/ui/retained-presence";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import {
  ComposerContext,
  ComposerLayerStack,
  ComposerSendButton,
  ComposerStopButton,
  ComposerSurface,
  ComposerInputBody,
} from "@/shared/ui/composer";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { selectFiles } from "@/shared/platform";
import { pathFile, type BotPathFile } from "../runtime/chat-attachment-adapter";
import {
  type BotChatMessage,
  type ChatPendingElicitation,
  type ChatReplyDraftEditor,
  type ChatReplyReference,
  type ChatRunMetrics,
  type ChatToolArgs,
  type ToolCategory,
  type ToolAction,
} from "../runtime/chat-projection";
import { contextUsagePercent, formatTokenCount } from "./chat-context-usage";
import { chatPrimaryAction } from "./chat-primary-action";
import {
  sendFailureEquals,
  type ChatSendFailure,
} from "../runtime/chat-send-failure";
import type {
  ChatCodeReference,
  QueuedChatPreview,
  QueuedChatSteering,
} from "../runtime/chat-queue-store";
import type { GithubComJieWaZiNeuxBotServerRepositoriesModelsPendingApproval as PendingApproval } from "@/shared/api/generated/types.gen";
import {
  approvalResultLabel,
  type ApprovalSubmissionState,
} from "./chat-approval-card";
import type { ElicitationSubmissionState } from "./chat-elicitation-card";
import {
  ChatComposerInput,
  type ComposerInsertion,
  type ChatMemberMentionOption,
  type ChatComposerDraftReference,
  type ChatComposerContextReference,
} from "./chat-composer-input";
import type { ChatWorkflowPicker } from "./chat-workflow-reference";
import { ChatComposerApps } from "./chat-composer-apps";
import { ChatMessageReferenceChip } from "./chat-reference-chip";
import {
  CancelWorkflowInvocation,
  type WorkflowInvocationStop,
} from "./chat-workflow-cancel";
import {
  assistantMessageRowClassName,
  userMessageBubbleClassName,
  chatMessageDeferredLayoutClassName,
  chatContentColumnClassName,
} from "./chat-layout";
import {
  ChatApprovalQueue,
  ChatTimelineInteractions,
  SettledChatQuestion,
  pendingQuestionTimelineEvents,
} from "./chat-timeline-interactions";
import {
  ChatMessageConnectorReferences,
  type ChatConnectorOption,
} from "./chat-connector-reference";
import { ChatContextUsage } from "./chat-context-usage";
import {
  ChatMessageAttachments,
  ChatMessageSkillReferences,
  chatMessageReferenceChipClass,
  type ChatFileOpenRequest,
  type ChatSkillOption,
} from "./chat-reference-menus";
import {
  InlineApproval,
  MessageApproval,
} from "../ordinary-conversation/controls/approval-history";
import { useApprovalPresentation } from "../ordinary-conversation/controls/use-approval-presentation";
import {
  OrdinaryConversationContext,
  useOrdinaryConversation,
} from "../ordinary-conversation/context";
import {
  OrdinaryMessage,
  TraceAction,
} from "../ordinary-conversation/ordinary-message";
import { ThinkingLoader } from "@/shared/ui/thinking-state-clean";
import { AIAnswer } from "@/shared/ui/ai-answer";
import { AssistantMarkdown, UserMarkdown } from "./chat-message-content";
import { ChatTurnNavigator } from "./chat-turn-navigator";

import { Fragment } from "react";
import { ExecutionFileChangesAction } from "./execution-file-changes-card";
import {
  ChatMessageProjection,
  timelineEventsInMessageWindow,
  viewCompanionActivity,
  isTerminalMessage,
  type ChatMessageView,
  type ChatMessageSegment,
  type ChatPartNode,
  type ChatToolGroup,
  type ChatProcessGroup,
  segmentsWithPublishedResult,
} from "./chat-message-nodes";
import { MarkdownVisibility } from "@/shared/markdown/visibility";
import { useChatViewportScroll } from "./use-chat-viewport-scroll";
type DisplayPart = NonNullable<BotChatMessage["displayParts"]>[number];

const CompanionInteraction = createContext<"waiting" | "stopping" | undefined>(
  undefined,
);

const ProcessExpansion = createContext<Map<string, boolean> | undefined>(
  undefined,
);

export type ReplyGroupPosition = "first" | "continuation";

type ChatThreadProps = {
  fork?: React.ContextType<typeof ChatForkContext>;
  forkBoundaryMessageId?: string;
  forkSourceChatId?: string;
  onOpenForkSource?: (chatId: string) => Promise<boolean>;
  active?: boolean;
  presentationScopeKey?: string;
  targetMessageId?: string;
  /** 标准输入区的运行时。只展示正文时不传入。 */
  runtime?: AssistantRuntime;
  messages: readonly BotChatMessage[];
  workTickets?: ReadonlyMap<string, WorkTicket>;
  deferredSteeringIds?: readonly string[];
  queuedSteering?: ReadonlyMap<string, QueuedChatSteering["state"] | undefined>;
  queuedMessages?: readonly QueuedChatPreview[];
  wakerName: string;
  wakerId?: string;
  /** null 表示尚无伙伴资料，undefined 表示已确认的伙伴沿用自动外观。 */
  wakerAvatar?: string | null;
  /** 消息作者索引，可提供独立身份或正文署名。 */
  messageAuthors?: Readonly<Record<string, ChatMessageAuthor>>;
  /** 团队成员名称索引，用于原消息尚未加载时展示引用作者。 */
  teamReplyAuthorNames?: Readonly<Record<string, string>>;
  timelineEvents?: readonly ChatTimelineEvent[];
  /** 默认会话按交办身份标记同一轮的连续回复。 */
  replyGroupPositions?: ReadonlyMap<string, ReplyGroupPosition>;
  /** 所属会话可在输入气泡之前显示来源事件，或在气泡顶部标识原输入。 */
  presentUserMessage?: (message: BotChatMessage) =>
    | {
        origin?: ReactNode;
        before?: ReactNode;
        onOpenFile?: (file: ChatFileOpenRequest) => void;
        onOpenCodeReference?: (reference: ChatCodeReference) => void;
      }
    | undefined;
  /** 工作记录以原生结尾或该轮已发布回件作为结果。 */
  sourceWork?: boolean;
  /** 默认记录沿用原始消息呈现。 */
  plainAnswers?: boolean;
  workflowInvocation?: WorkflowInvocationStop;
  activityStatus?: ReactNode;
  composerRecovery?: ReactNode;
  /** 单独挂载输入区时，由展示消息的工作记录提供最新失败。 */
  composerExecutionFailure?: BotChatMessage;
  showHistoricalExecutionFailures?: boolean;
  afterMessages?: ReactNode;
  isRunning?: boolean;
  isWorkRunning?: boolean;
  isWorkStopping?: boolean;
  onStopWork?: () => void;
  showUsageMetrics?: boolean;
  showFileChanges?: boolean;
  emptyState: ReactNode;
  emptyStatePosition?: "center" | "fill";
  /** 画布首发时同步输入框的位置与宽度，保留同一编辑器实例。 */
  animateComposerSize?: boolean;
  pinEmptyState?: boolean;
  /** 已有对话的路由身份可先于所属 Chat ID 就绪。 */
  hasExistingConversation?: boolean;
  isHistoryLoading?: boolean;
  historyError?: { message: string; onRetry: () => void; error?: unknown };
  renderComposerSettings?: (simplified: boolean) => ReactNode;
  composerLayout?: "compact" | "tall";
  composerEffects?: ReactNode;
  composerReferences?: ChatComposerContextReference[];
  onComposerReferencesChange?: (ids: string[]) => void;
  renderComposerContextStrip?: (part?: "approval" | "folder") => ReactNode;
  composerSkills?: ChatSkillOption[];
  composerSkillsError?: boolean;
  composerPlugins?: ChatPluginOption[];
  composerPluginsError?: boolean;
  composerWorkflowPicker?: ChatWorkflowPicker;
  composerSendBlocked?: boolean;
  composerBeforeSend?: () => boolean;
  composerWorkTicketTransfer?: ComposerWorkTicketTransfer;
  composerSelectionScopeKey?: string;
  selectedPluginIds?: string[];
  onPluginSelectionChange?: (ids: string[]) => void;
  composerConnectors?: ChatConnectorOption[];
  composerConnectorsError?: boolean;
  composerFileRoots?: string[];
  composerFileScopePath?: string;
  composerMembers?: ChatMemberMentionOption[];
  availableSkillIds?: ReadonlySet<string>;
  availableConnectorIds?: ReadonlySet<string>;
  selectedSkillIds?: string[];
  selectedConnectorIds?: string[];
  onSkillSelectionChange?: (skillIds: string[]) => void;
  onConnectorSelectionChange?: (connectorIds: string[]) => void;
  onMemberMentionChange?: (wakerId?: string) => void;
  codeReferenceRequest?: ChatCodeReference;
  composerDraft?: string;
  composerDraftReference?: ChatComposerDraftReference;
  replyTo?: ChatReplyReference;
  onReplyToChange?: (replyTo: ChatReplyReference | undefined) => void;
  registerReplyDraftEditor?: (editor: ChatReplyDraftEditor) => () => void;
  /** 完整输入区可独立用于业务指令，不呈现消息列表或产生阅读事实。 */
  presentation?: "thread" | "composer";
  composerAutoFocus?: boolean;
  composerDisabled?: boolean;
  /** 首发获得对话标识前只显示发送操作。 */
  composerSingleSubmission?: boolean;
  composerAlwaysShowSend?: boolean;
  composerClearRevision?: number;
  composerRestoreRevision?: number;
  onOpenLink?: (url: string) => boolean;
  linkWorkspaceRoot?: string;
  fileScopeChatId?: string;
  /** 真实聊天与成果归属独立于文件授权；所有共享聊天入口沿用同一阅读器。 */
  readingChatId?: string;
  linkAdditionalWorkingDirectories?: readonly string[];
  onCodeReferencesChange?: (
    references: ChatCodeReference[],
    codeReferenceOnly: boolean,
  ) => void;
  onOpenCodeReference?: (reference: ChatCodeReference) => void;
  onOpenFile?: (file: ChatFileOpenRequest) => void;
  onOpenFileChange?: (file: ChatFileChangeOpenRequest) => void;
  contextMetrics?: ChatRunMetrics;
  sendFailure: ChatSendFailure;
  errorScopes?: readonly string[];
  onRecoverSession?: () => void;
  hasEarlierMessages: boolean;
  isLoadingEarlier: boolean;
  onLoadEarlier: () => Promise<void>;
  warning?: string;
  warningAction?: ReactNode;
  requestedInteractionId?: string;
  requestedInteractionScope?: string;
  interactionsInTimeline?: boolean;
  interactionErrorScope?: string;
  pendingApprovals?: PendingApproval[];
  approvalSubmissionState?: ApprovalSubmissionState;
  onResolveApproval?: (approvalId: string, optionId: string) => void;
  pendingElicitations?: ChatPendingElicitation[];
  elicitationSubmissionState?: ElicitationSubmissionState;
  onResolveElicitation?: (
    elicitationId: string,
    content: Record<string, unknown>,
    declined: boolean,
  ) => void;
};

export type ChatTimelineEvent = {
  id: string;
  createdAt: number;
  sequence?: number;
  beforeMessageId?: string;
  afterMessageId?: string;
  content: ReactNode;
};

export type ChatMessageAuthor = {
  wakerId?: string;
  name: string;
  avatar?: string | null;
  displayAsPrefix?: boolean;
  displayAsParticipant?: boolean;
  sourceChatId?: string;
  kind?: "member-report" | "member-answer";
  truncated?: boolean;
};

export type ChatFileChangeOpenRequest = ChatFileOpenRequest & {
  messageId: string;
  sourceChatId?: string;
};

const toolCategoryKeys: ToolCategory[] = [
  "file_read",
  "file_search",
  "file_modify",
  "command",
  "network",
  "mcp",
  "skill",
  "other",
];

const toolCategoryIcons = {
  file_read: File,
  file_search: FileSearch,
  file_modify: FilePenLine,
  command: Terminal,
  network: Globe,
  mcp: Cable,
  skill: Sparkles,
  other: CircleEllipsis,
} satisfies Record<ToolCategory, typeof File>;

const toolActionKeys: ToolAction[] = [
  "read_file",
  "list_files",
  "search_files",
  "write_file",
  "modify_file",
  "run_tests",
  "check_project",
  "build_project",
  "format_code",
  "inspect_git",
  "execute_command",
  "fetch_web",
  "search_web",
  "call_service",
  "use_skill",
  "view_image",
  "other",
];

function toolArgsOf(part: DisplayPart): ChatToolArgs {
  return {
    category: toolCategoryKeys.includes(part.toolCategory as ToolCategory)
      ? (part.toolCategory as ToolCategory)
      : "other",
    action: toolActionKeys.includes(part.toolAction as ToolAction)
      ? (part.toolAction as ToolAction)
      : "other",
    label: part.toolLabel,
    loadingLabel: part.toolLoadingLabel,
    safeSummary: part.toolSafeSummary,
    approvalResult: part.toolApprovalResult,
    status:
      part.toolStatus === "completed" || part.toolStatus === "failed"
        ? part.toolStatus
        : "running",
  };
}
type ToolActivityStatus = ChatToolArgs["status"] | "interrupted";

type ToolSummaryWords = {
  completedPrefix: string;
  runningPrefix: string;
  interruptedPrefix: string;
  file: string;
  verbs: Record<ToolCategory, string>;
};

function isFileToolCategory(category: ToolCategory) {
  return (
    category === "file_read" ||
    category === "file_search" ||
    category === "file_modify"
  );
}

function formatToolActivitySummary(
  activities: readonly {
    category: ToolCategory;
    status: ToolActivityStatus;
    label?: string;
  }[],
  words: ToolSummaryWords,
) {
  let summary = "";
  for (const [index, activity] of activities.entries()) {
    const previous = activities[index - 1];
    if (!previous || previous.status !== activity.status) {
      if (previous) summary += "，";
      summary +=
        activity.status === "interrupted"
          ? words.interruptedPrefix
          : activity.status === "running"
            ? words.runningPrefix
            : words.completedPrefix;
    }
    summary += activity.label || words.verbs[activity.category];
    const next = activities[index + 1];
    if (
      isFileToolCategory(activity.category) &&
      (!next ||
        next.status !== activity.status ||
        !isFileToolCategory(next.category))
    ) {
      summary += words.file;
    }
  }
  return summary;
}

function statusFromTool(
  status: ChatToolArgs["status"],
  terminal: boolean,
): ToolActivityStatus {
  return terminal && status === "running" ? "interrupted" : status;
}

export function ReasoningPart({ text }: { text: string }) {
  const { t } = useTranslation("chat");
  const [expanded, setExpanded] = useState(false);
  const displayText = text.replace(/^[\r\n]+/, "");
  const canToggle = displayText.length > 120;
  if (!displayText) return null;
  return (
    <div className="space-y-1.5">
      <div className="text-muted-foreground type-label flex items-center gap-2">
        <Brain className="size-icon-sm" />
        <span>{t("reasoningActivity")}</span>
      </div>
      <div className="border-border-subtle bg-surface-tertiary rounded-lg border border-dashed px-4 py-3">
        <p
          className={[
            "type-chat text-foreground overflow-hidden whitespace-pre-wrap",
            expanded || !canToggle ? "" : "line-clamp-4",
          ].join(" ")}
        >
          {displayText}
        </p>
        {canToggle && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground type-ui mt-2 inline-flex items-center gap-1 transition-colors"
            onClick={() => setExpanded((current) => !current)}
          >
            {expanded ? t("collapseReasoning") : t("expandReasoning")}
          </button>
        )}
      </div>
    </div>
  );
}

export const ToolActivityRow = memo(function ToolActivityRow({
  part,
  terminal = false,
}: {
  part: DisplayPart;
  terminal?: boolean;
}) {
  const { t } = useTranslation("chat");
  const toolArgs = toolArgsOf(part);
  const toolStatus = statusFromTool(toolArgs.status, terminal);
  const Icon = toolCategoryIcons[toolArgs.category];
  const summary = toolArgs.safeSummary;
  const fallbackLabel = t(
    `toolPhrase.${toolStatus === "running" ? "running" : "completed"}.${toolArgs.category}`,
  );
  const label =
    toolStatus === "running"
      ? (toolArgs.loadingLabel ?? toolArgs.label ?? fallbackLabel)
      : (toolArgs.label ?? fallbackLabel);
  const showFallbackTarget = !toolArgs.label && !toolArgs.loadingLabel;
  const files = summary?.files ?? [];
  const compactFileModification =
    terminal &&
    toolStatus === "completed" &&
    toolArgs.category === "file_modify";
  const visibleFiles = compactFileModification ? [] : files;
  const hasFiles = visibleFiles.length > 0;
  const added = summary?.addedLines ?? 0;
  const deleted = summary?.deletedLines ?? 0;
  const hasDiff =
    !compactFileModification &&
    (typeof summary?.addedLines === "number" ||
      typeof summary?.deletedLines === "number");
  const approvalResult = toolArgs.approvalResult;
  const approvalLabel = approvalResult
    ? approvalResultLabel(
        {
          result: approvalResult.result,
          kind: approvalResult.optionKind,
          name: approvalResult.optionName,
        },
        t,
      )
    : "";
  const approvalCommand = approvalResult?.command?.trim() ?? "";
  const showApprovalCommand =
    approvalCommand !== "" && !label.includes(approvalCommand);

  return (
    <div
      className={[
        "type-label flex min-w-0 gap-2 py-0.5",
        toolStatus === "failed"
          ? "bg-destructive/10 text-destructive rounded-xs"
          : "text-muted-foreground",
        hasFiles ? "items-start" : "items-center",
      ].join(" ")}
    >
      <Icon
        className={["size-icon-sm shrink-0", hasFiles ? "mt-0.5" : ""].join(
          " ",
        )}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">
            {toolStatus === "interrupted" ? (
              <span>{t("toolActivitySummary.interruptedPrefix")}</span>
            ) : null}
            {toolStatus === "failed" ? (
              <span className="sr-only">
                {t("toolActivitySummary.failedPrefix")}
              </span>
            ) : null}
            {label}
          </span>
          {showApprovalCommand ? (
            <code
              className="bg-muted text-foreground/75 type-ui max-w-60 truncate rounded-xs px-1 py-0.5 font-mono"
              title={approvalCommand}
            >
              {approvalCommand}
            </code>
          ) : null}
          {!compactFileModification &&
            !hasFiles &&
            showFallbackTarget &&
            summary?.path && (
              <code className="bg-muted type-ui max-w-60 truncate rounded-xs px-1 py-0.5 font-mono">
                {summary.path}
              </code>
            )}
          {!hasFiles && showFallbackTarget && summary?.domain && (
            <span className="type-ui min-w-0 truncate">{summary.domain}</span>
          )}
          {!hasFiles && hasDiff && (
            <span className="type-label shrink-0 font-medium tabular-nums">
              {added > 0 && <span className="text-success">+{added}</span>}
              {added > 0 && deleted > 0 && " "}
              {deleted > 0 && (
                <span className="text-destructive">-{deleted}</span>
              )}
            </span>
          )}
          {approvalLabel ? (
            <span className="bg-muted text-muted-foreground type-caption shrink-0 rounded-xs px-2 py-0.5">
              {approvalLabel}
            </span>
          ) : null}
        </div>
        {hasFiles && (
          <div
            className="border-border/60 mt-2 space-y-1 border-l pl-3"
            role="list"
          >
            {visibleFiles.map((file) => {
              const path = file.path?.trim();
              if (!path) return null;
              return (
                <div
                  key={path}
                  className="type-ui flex min-w-0 items-center justify-between gap-4 py-0.5"
                  role="listitem"
                >
                  <code
                    className="text-foreground/75 min-w-0 truncate font-mono"
                    title={path}
                  >
                    {path}
                  </code>
                  <span className="type-label shrink-0 font-medium tabular-nums">
                    {(file.addedLines ?? 0) > 0 && (
                      <span className="text-success">+{file.addedLines}</span>
                    )}
                    {(file.addedLines ?? 0) > 0 &&
                      (file.deletedLines ?? 0) > 0 &&
                      " "}
                    {(file.deletedLines ?? 0) > 0 && (
                      <span className="text-destructive">
                        -{file.deletedLines}
                      </span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});

const ToolProcessRows = memo(function ToolProcessRows({
  nodes,
  terminal,
}: {
  nodes: ChatToolGroup["nodes"];
  terminal: boolean;
}) {
  return nodes.map((node) => (
    <div key={node.key} data-chat-node-id={node.key}>
      <ToolActivityRow part={node.part} terminal={terminal} />
    </div>
  ));
});

export const WorkProcess = memo(function WorkProcess({
  group,
  current = false,
  terminal = false,
  children,
}: {
  group: ChatToolGroup;
  current?: boolean;
  terminal?: boolean;
  children?: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const reading = useContext(ProcessExpansion);
  const [open, setOpen] = useState(() => reading?.get(group.key) ?? false);
  const contentId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const { summary, Icon } = useMemo(() => {
    const activities: {
      category: ToolCategory;
      status: ToolActivityStatus;
      labels: string[];
    }[] = [];
    for (const { part } of group.nodes) {
      const { category, label, status: toolStatus } = toolArgsOf(part);
      // 汇总只描述活动；失败状态留在对应工具行。
      const status = statusFromTool(
        toolStatus === "failed" ? "completed" : toolStatus,
        terminal,
      );
      let activity = activities.find(
        (item) => item.category === category && item.status === status,
      );
      if (!activity) {
        activity = { category, status, labels: [] };
        activities.push(activity);
      }
      if (
        (category === "mcp" || category === "skill") &&
        label &&
        !activity.labels.includes(label)
      ) {
        activity.labels.push(label);
      }
    }
    return {
      Icon: toolCategoryIcons[activities[0]?.category ?? "other"],
      summary: formatToolActivitySummary(
        activities.map((activity) => ({
          ...activity,
          label: activity.labels.join("、") || undefined,
        })),
        {
          completedPrefix: t("toolActivitySummary.completedPrefix"),
          runningPrefix: t("toolActivitySummary.runningPrefix"),
          interruptedPrefix: t("toolActivitySummary.interruptedPrefix"),
          file: t("toolActivitySummary.file"),
          verbs: {
            file_read: t("toolActivitySummary.verb.file_read"),
            file_search: t("toolActivitySummary.verb.file_search"),
            file_modify: t("toolActivitySummary.verb.file_modify"),
            command: t("toolActivitySummary.verb.command"),
            network: t("toolActivitySummary.verb.network"),
            mcp: t("toolActivitySummary.verb.mcp"),
            skill: t("toolActivitySummary.verb.skill"),
            other: t("toolActivitySummary.verb.other"),
          },
        },
      ),
    };
  }, [group.nodes, t, terminal]);
  const isCurrentToolGroup = current;
  const toggleOpen = () => {
    if (open) triggerRef.current?.focus({ preventScroll: true });
    reading?.set(group.key, !open);
    setOpen(!open);
  };

  return (
    <Collapsible open={open} asChild>
      <section className="space-y-1.5">
        <button
          type="button"
          className="text-muted-foreground hover:text-foreground type-label group/tool-process relative inline-flex max-w-full min-w-0 items-center gap-2 overflow-hidden rounded-md py-0.5 text-left transition-colors"
          data-running-shimmer={
            isCurrentToolGroup && !open ? "true" : undefined
          }
          aria-expanded={open}
          aria-controls={contentId}
          aria-busy={isCurrentToolGroup}
          title={summary}
          ref={triggerRef}
          onClick={toggleOpen}
        >
          <Icon className="size-icon-sm shrink-0" aria-hidden="true" />
          <span className="min-w-0 truncate">{summary}</span>
          <ChevronRight
            className={cn(
              "size-icon-xs duration-layout shrink-0 transition-[opacity,transform] motion-reduce:transition-none",
              open
                ? "rotate-90 opacity-100"
                : "opacity-0 group-hover/tool-process:opacity-100 group-focus-visible/tool-process:opacity-100",
            )}
            aria-hidden="true"
          />
        </button>
        <CollapsibleContent id={contentId} inert={!open} aria-hidden={!open}>
          <div className="mt-2 space-y-2 pl-5">
            {children ?? (
              <ToolProcessRows nodes={group.nodes} terminal={terminal} />
            )}
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground type-ui inline-flex items-center gap-1 py-1 transition-colors"
              onClick={toggleOpen}
            >
              <ChevronRight className="size-icon-xs -rotate-90" />
              {t("collapseProcess")}
            </button>
          </div>
        </CollapsibleContent>
      </section>
    </Collapsible>
  );
});

const MessageProcessRows = memo(function MessageProcessRows({
  nodes,
  currentKey,
  terminal,
}: {
  nodes: ChatProcessGroup["nodes"];
  currentKey?: string;
  terminal: boolean;
}) {
  return nodes.map((node) =>
    "kind" in node ? (
      <WorkProcess
        key={node.key}
        group={node}
        current={!terminal && node.nodes.at(-1)?.key === currentKey}
        terminal={terminal}
      />
    ) : (
      <ChatPart key={node.key} node={node} terminal={terminal} />
    ),
  );
});

type FocusedProcessElement = { element: Element; groupKey: string };

const MessageWorkProcess = memo(function MessageWorkProcess({
  group,
  currentKey,
  completed,
  terminal,
  followedByText,
  metrics,
  showUsageMetrics,
  focusedProcessElementRef,
}: {
  group: ChatProcessGroup;
  currentKey?: string;
  completed: boolean;
  terminal: boolean;
  followedByText: boolean;
  metrics?: ChatRunMetrics;
  showUsageMetrics: boolean;
  focusedProcessElementRef: RefObject<FocusedProcessElement | null>;
}) {
  const { t } = useTranslation("chat");
  const durationMs = metrics?.durationMs;
  const reading = useContext(ProcessExpansion);
  const [expanded, setExpanded] = useState(
    () => reading?.get(group.key) ?? false,
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const canCollapse =
    completed ||
    (!terminal &&
      followedByText &&
      group.nodes.every(
        (node) => !("kind" in node) && node.part.type === "reasoning",
      ));
  // 思考收起和执行完成共用同一容器及高度过渡。
  const open = !canCollapse || expanded;
  const contentId = useId();
  useLayoutEffect(() => {
    const focused = focusedProcessElementRef.current;
    // 完成时多个过程段会合并，焦点也可能来自已卸载的后续过程段。
    if (
      !open &&
      focused &&
      (completed || focused.groupKey === group.key) &&
      !document.hidden &&
      (document.activeElement === focused.element ||
        document.activeElement === document.body)
    ) {
      focusedProcessElementRef.current = null;
      triggerRef.current?.focus({ preventScroll: true });
    }
  }, [completed, group.key, open, focusedProcessElementRef]);
  const label =
    completed && durationMs !== undefined
      ? t("completedProcessDuration", {
          duration: formatRunDuration(durationMs),
        })
      : t("completedProcess");
  const trigger = (
    <button
      type="button"
      className="text-muted-foreground hover:text-foreground type-label min-h-control-sm inline-flex items-center gap-1 py-1 text-left transition-colors"
      aria-expanded={open}
      aria-controls={contentId}
      ref={triggerRef}
      onClick={() => {
        reading?.set(group.key, !expanded);
        setExpanded(!expanded);
      }}
    >
      <span>{label}</span>
      <ChevronRight
        className={cn(
          "size-icon-xs transition-transform motion-reduce:transition-none",
          open && "rotate-90",
        )}
        aria-hidden="true"
      />
    </button>
  );
  return (
    <Collapsible open={open} onOpenChange={setExpanded}>
      {!canCollapse ? null : completed && metrics && showUsageMetrics ? (
        <RunMetricsTooltip metrics={metrics}>{trigger}</RunMetricsTooltip>
      ) : (
        trigger
      )}
      <CollapsibleContent
        onFocusCapture={(event) => {
          focusedProcessElementRef.current = {
            element: event.target,
            groupKey: group.key,
          };
        }}
        onBlurCapture={(event) => {
          if (
            focusedProcessElementRef.current?.element === event.target &&
            event.relatedTarget instanceof Node &&
            !event.currentTarget.contains(event.relatedTarget)
          )
            focusedProcessElementRef.current = null;
        }}
        id={contentId}
        data-motion={canCollapse ? "presence" : "none"}
        inert={!open}
        aria-hidden={!open}
      >
        <div className={cn("space-y-4", canCollapse && "pt-2")}>
          <MessageProcessRows
            nodes={group.nodes}
            currentKey={currentKey}
            terminal={terminal}
          />
        </div>
      </CollapsibleContent>
      {completed && <hr className="border-border/60 mt-2 border-0 border-t" />}
    </Collapsible>
  );
});

const ChatPart = memo(function ChatPart({
  node,
  terminal,
  answer,
  leadingText,
}: {
  node: ChatPartNode;
  answer?: boolean;
  terminal: boolean;
  leadingText?: string;
}) {
  const { part } = node;
  return (
    <div data-chat-node-id={node.key}>
      {part.type === "text" ? (
        <AssistantMarkdown
          text={part.text ?? ""}
          isTerminal={terminal}
          answerCitations={answer}
          leadingText={leadingText}
        />
      ) : part.type === "reasoning" ? (
        <ReasoningPart text={part.text ?? ""} />
      ) : part.type === "process_commentary" ? (
        <p className="type-chat text-foreground max-w-4xl whitespace-pre-wrap">
          {part.text}
        </p>
      ) : part.type === "tool" ? (
        <ToolActivityRow part={part} terminal={terminal} />
      ) : null}
    </div>
  );
});
function ChatMessageParts({
  view,
  segments = view.segments,
  metrics = view.message.runMetrics,
  showUsageMetrics,
  showAnswer,
  leadingText,
}: {
  view: ChatMessageView;
  segments?: readonly ChatMessageSegment[];
  metrics?: ChatRunMetrics;
  showUsageMetrics: boolean;
  showAnswer: boolean;
  leadingText?: string;
}) {
  const terminal = isTerminalMessage(view.message);
  // 同一轮末尾可能有多个连续的正文节点，过程中的临时说明仍按原节点呈现。
  const answerStart = showAnswer
    ? segments.findLastIndex(
        (segment) => "kind" in segment || segment.part.type !== "text",
      ) + 1
    : segments.length;
  const firstText = leadingText
    ? segments.find(
        (segment) => !("kind" in segment) && segment.part.type === "text",
      )
    : undefined;
  const focusedProcessElementRef = useRef<FocusedProcessElement | null>(null);
  const finalSegment = segments.at(-1);
  const finalNode =
    finalSegment && "kind" in finalSegment
      ? finalSegment.nodes.at(-1)
      : finalSegment;
  const currentKey =
    finalNode && "kind" in finalNode
      ? finalNode.nodes.at(-1)?.key
      : finalNode?.key;
  const parts = segments.map((segment, index) => {
    if (!("kind" in segment)) {
      return (
        <ChatPart
          key={segment.key}
          node={segment}
          answer={index >= answerStart}
          terminal={terminal}
          leadingText={segment === firstText ? leadingText : undefined}
        />
      );
    }
    const next = segments[index + 1];
    return (
      <MessageWorkProcess
        key={segment.key}
        group={segment}
        currentKey={currentKey}
        completed={view.message.status === "completed"}
        terminal={terminal}
        followedByText={Boolean(
          next && !("kind" in next) && next.part.type === "text",
        )}
        metrics={metrics}
        showUsageMetrics={showUsageMetrics}
        focusedProcessElementRef={focusedProcessElementRef}
      />
    );
  });
  return (
    <div className="space-y-4">
      {parts.slice(0, answerStart)}
      {answerStart < parts.length && (
        <AIAnswer
          key={segments[answerStart]?.key}
          streaming={!terminal}
          answer={parts.slice(answerStart)}
        />
      )}
    </div>
  );
}

const durationNumberFormat = localizedNumberFormat({
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});
const tokenNumberFormat = localizedNumberFormat();
const messageTimeFormat = localizedDateTimeFormat({
  hour: "2-digit",
  minute: "2-digit",
});
const messageDateTimeFormat = localizedDateTimeFormat({
  hour: "2-digit",
  minute: "2-digit",
});

function formatMessageTime(date: Date) {
  const now = new Date();
  const isToday =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();

  if (isToday) {
    return messageTimeFormat.format(date);
  }

  const year = date.getFullYear();
  const month = `${date.getMonth() + 1}`.padStart(2, "0");
  const day = `${date.getDate()}`.padStart(2, "0");
  return `${year}-${month}-${day} ${messageDateTimeFormat.format(date)}`;
}

function MessageTimestamp({ timestamp }: { timestamp?: number }) {
  if (timestamp === undefined || timestamp <= 0) return null;
  const createdAt = new Date(timestamp);
  if (!Number.isFinite(createdAt.getTime())) return null;
  return (
    <time
      className="text-muted-foreground type-caption tabular-nums"
      dateTime={createdAt.toISOString()}
    >
      {formatMessageTime(createdAt)}
    </time>
  );
}

function formatRunDuration(durationMs: number) {
  if (durationMs < 1000) return `${Math.max(0, Math.round(durationMs))}ms`;
  const seconds = durationMs / 1000;
  if (seconds < 60) return `${durationNumberFormat.format(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${durationNumberFormat.format(seconds % 60)}s`;
}

function RunMetricsTooltip({
  metrics,
  children,
}: {
  metrics: ChatRunMetrics;
  children: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const durationMs = metrics.durationMs ?? 0;
  const usage = metrics.tokenUsage;
  const tokens = usage
    ? usage.knownTokens
    : {
        reportedInput: undefined,
        input: metrics.inputTokens || undefined,
        output: metrics.outputTokens || undefined,
        reasoning: metrics.reasoningOutputTokens || undefined,
        cacheWrite: metrics.cacheCreationTokens || undefined,
        cacheRead: metrics.cacheReadTokens || undefined,
      };
  const rows = [
    metrics.contextUsedTokens && metrics.contextWindowTokens
      ? [
          t("runMetrics.contextUsed"),
          `${formatTokenCount(metrics.contextUsedTokens)} / ${formatTokenCount(metrics.contextWindowTokens)} (${contextUsagePercent(metrics)}%)`,
        ]
      : undefined,
    [t("runMetrics.duration"), formatRunDuration(durationMs)],
    tokens?.input != null
      ? [t("runMetrics.inputTokens"), tokenNumberFormat.format(tokens.input)]
      : tokens?.reportedInput != null
        ? [
            t("runMetrics.reportedInputTokens"),
            tokenNumberFormat.format(tokens.reportedInput),
          ]
        : undefined,
    tokens?.output != null
      ? [t("runMetrics.outputTokens"), tokenNumberFormat.format(tokens.output)]
      : metrics.latestRequestOutputTokens != null
        ? [
            t("runMetrics.latestRequestOutputTokens"),
            tokenNumberFormat.format(metrics.latestRequestOutputTokens),
          ]
        : undefined,
    tokens?.reasoning != null
      ? [
          t("runMetrics.reasoningOutputTokens"),
          tokenNumberFormat.format(tokens.reasoning),
        ]
      : undefined,
    tokens?.cacheWrite != null
      ? [
          t("runMetrics.cacheCreationTokens"),
          tokenNumberFormat.format(tokens.cacheWrite),
        ]
      : undefined,
    tokens?.cacheRead != null
      ? [
          t("runMetrics.cacheReadTokens"),
          tokenNumberFormat.format(tokens.cacheRead),
        ]
      : undefined,
  ].filter((row): row is string[] => Boolean(row));

  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="top">
        <dl className="space-y-1">
          {rows.map(([label, value]) => (
            <div key={label} className="grid grid-cols-[auto_1fr] gap-2">
              <dt>{label}:</dt>
              <dd className="text-right tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      </TooltipContent>
    </Tooltip>
  );
}

export function RunMetricsBadge({ metrics }: { metrics: ChatRunMetrics }) {
  const { t } = useTranslation("chat");
  return (
    <RunMetricsTooltip metrics={metrics}>
      <button
        type="button"
        className="text-muted-foreground hover:text-foreground type-body py-1 font-normal tabular-nums transition-colors"
        aria-label={t("runMetrics.details")}
      >
        {formatRunDuration(metrics.durationMs ?? 0)}
      </button>
    </RunMetricsTooltip>
  );
}

export function MessageRunStatus({
  message,
  showUsageDetails = true,
}: {
  message: BotChatMessage;
  showUsageDetails?: boolean;
}) {
  const runMetrics = message.runMetrics;
  if (!isTerminalMessage(message)) return null;
  const hasCompletedProcess =
    message.status === "completed" &&
    message.displayParts?.some(
      (part) =>
        part.type === "tool" ||
        part.type === "reasoning" ||
        part.type === "process_commentary",
    );
  if (hasCompletedProcess || !runMetrics?.durationMs) return null;
  return showUsageDetails ? (
    <RunMetricsBadge metrics={runMetrics} />
  ) : (
    <span className="text-muted-foreground type-body py-1 font-normal tabular-nums">
      {formatRunDuration(runMetrics.durationMs)}
    </span>
  );
}

const messageFooterLayoutClassName =
  "mt-1 flex min-h-control-sm items-center gap-1";

// 普通会话的操作、时间和其他附加内容共用整行显隐，隐藏时保留布局和键盘入口。
function MessageFooter({
  children,
  className,
}: {
  children: ReactNode;
  className: string;
}) {
  const ordinary = useOrdinaryConversation();
  return (
    <footer
      className={cn(
        className,
        ordinary &&
          "duration-quick pointer-events-none opacity-0 transition-opacity group-hover/message-actions:pointer-events-auto group-hover/message-actions:opacity-100 group-has-[:focus-visible]/message-actions:pointer-events-auto group-has-[:focus-visible]/message-actions:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
      )}
    >
      {children}
    </footer>
  );
}

const userMessageActionVisibilityClassName =
  "duration-quick pointer-events-none opacity-0 transition-opacity group-focus-within/user-message:pointer-events-auto group-focus-within/user-message:opacity-100 group-hover/user-message:pointer-events-auto group-hover/user-message:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";

const messageLocationClassName =
  "duration-standard outline-none transition-[background-color] focus-visible:inset-ring-2 focus-visible:inset-ring-ring motion-reduce:transition-none";

export function UserMessage({
  message,
  deferLayout,
  before,
  origin,
  workTicketAnchor,
  replyQuote,
  memberMention,
  sideAction,
  availableSkillIds,
  availableConnectorIds,
  pluginIcons,
  wakerId = "",
  onOpenCodeReference,
  onOpenFile,
  onSelectReply,
}: {
  message: BotChatMessage;
  deferLayout?: boolean;
  before?: ReactNode;
  origin?: ReactNode;
  workTicketAnchor?: boolean;
  replyQuote?: ReactNode;
  memberMention?: ReactNode;
  sideAction?: ReactNode;
  availableSkillIds?: ReadonlySet<string>;
  availableConnectorIds?: ReadonlySet<string>;
  pluginIcons?: ChatPluginIcons;
  wakerId?: string;
  onOpenCodeReference?: (reference: ChatCodeReference) => void;
  onOpenFile?: (file: ChatFileOpenRequest) => void;
  onSelectReply?: () => void;
}) {
  const { t } = useTranslation("chat");
  const clean = useOrdinaryConversation();
  const selectMessageReply = useSelectMessageReply(message, undefined, {
    workTicketAnchor,
  });
  const selectReply = onSelectReply ?? selectMessageReply;
  const skills = (message.skills ?? []).flatMap((skill) =>
    skill.id && skill.name
      ? [{ id: skill.id, name: skill.name, version: skill.version }]
      : [],
  );
  const connectors = (message.connectors ?? []).flatMap((connector) =>
    connector.id && connector.name
      ? [{ id: connector.id, name: connector.name }]
      : [],
  );
  const codeReferences = message.codeReferences ?? [];
  return (
    <div
      data-message-id={message.id}
      data-role="user"
      data-ui-message={clean || undefined}
      data-status={clean ? message.status : undefined}
      className={cn(
        clean && "ui-th-user group/message-actions",
        "group/user-message mt-1",
        deferLayout && chatMessageDeferredLayoutClassName,
      )}
    >
      {before}
      <div
        className={cn(
          "flex min-w-0 items-start justify-end px-6",
          sideAction && !clean && "gap-1",
        )}
      >
        <div
          className={cn(
            "grid w-fit min-w-0 justify-items-end",
            clean ? "max-w-[80%]" : "max-w-[78%]",
          )}
        >
          {origin}
          <div
            data-chat-message-bubble
            tabIndex={-1}
            className={cn(
              clean && "ui-th-user__bubble",
              userMessageBubbleClassName,
              messageLocationClassName,
            )}
          >
            {replyQuote}
            <div className="flex flex-wrap items-start gap-x-1.5 gap-y-1">
              {memberMention}
              <ChatMessagePluginReferences
                plugins={message.plugins}
                pluginIcons={pluginIcons}
              />
              <ChatMessageSkillReferences
                skills={skills}
                wakerId={wakerId}
                availableSkillIds={availableSkillIds}
              />
              <ChatMessageConnectorReferences
                connectors={connectors}
                wakerId={wakerId}
                availableConnectorIds={availableConnectorIds}
              />
              {message.workflow?.name ? (
                <ChatMessageReferenceChip
                  tone="workflow"
                  label={message.workflow.name}
                />
              ) : null}
              <ChatMessageAttachments
                attachments={message.attachments}
                onOpenFile={onOpenFile}
              />
              {codeReferences.map((reference) => {
                const wholeFile =
                  !reference.startLine &&
                  !reference.endLine &&
                  !reference.content;
                const path = reference.path ?? "";
                return (
                  <button
                    key={`${path}:${reference.startLine}:${reference.endLine}:${reference.content}`}
                    type="button"
                    disabled={!onOpenCodeReference}
                    className={`${chatMessageReferenceChipClass} focus-visible:ring-ring outline-none hover:bg-current/20 focus-visible:ring-2`}
                    onClick={() => onOpenCodeReference?.(reference)}
                  >
                    <span className="max-w-64 truncate">
                      <FileReferenceText path={path} />
                      {!wholeFile
                        ? ` (${reference.startLine}-${reference.endLine})`
                        : null}
                    </span>
                  </button>
                );
              })}
              <div className="max-w-full min-w-0">
                <UserMarkdown text={message.content ?? ""} />
              </div>
            </div>
          </div>
          {message.status === "failed" && !message.createdSequence && (
            <p className="type-caption text-destructive mt-1">
              {t("messageNotSent")}
            </p>
          )}
          {sideAction && clean && (
            <MessageFooter className="flex flex-wrap items-center gap-0.5">
              {sideAction}
            </MessageFooter>
          )}
          {!sideAction && (
            <MessageFooter
              className={cn(
                messageFooterLayoutClassName,
                !clean && userMessageActionVisibilityClassName,
              )}
            >
              <ThreadMessageActions message={message} onReply={selectReply}>
                <MessageReadActions message={message} />
              </ThreadMessageActions>
            </MessageFooter>
          )}
        </div>
        {sideAction && !clean && (
          <div
            className={cn(
              "order-first flex shrink-0 items-center gap-1 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100",
              userMessageActionVisibilityClassName,
            )}
          >
            {sideAction}
          </div>
        )}
      </div>
    </div>
  );
}

function ParticipantMessage({
  message,
  messageAuthors,
  name,
}: {
  message: BotChatMessage;
  messageAuthors?: Readonly<Record<string, ChatMessageAuthor>>;
  name: string;
}) {
  const { t } = useTranslation("chat");
  const messageID = message.id ?? "";
  const author = messageAuthors?.[messageID];
  const displayName = author?.name ?? name;
  const selectReply = useSelectMessageReply(message, undefined, {
    allowMemberReport: true,
  });

  return (
    <ChatReplyMessage
      message={message}
      name={displayName}
      variant="answer"
      footer={
        <>
          <ThreadMessageActions message={message} onReply={selectReply}>
            <MessageReadActions message={message} />
          </ThreadMessageActions>
          <span className="ml-auto shrink-0">
            <MessageTimestamp timestamp={message.createdAt} />
          </span>
        </>
      }
    >
      {author?.kind === "member-answer" && message.content?.trim() ? (
        <AIAnswer
          streaming={false}
          answer={<AssistantMarkdown text={message.content} answerCitations />}
        />
      ) : (
        <div data-chat-readable-body>
          <UserMarkdown text={message.content ?? ""} />
        </div>
      )}
      {author?.truncated ? (
        <p className="text-warning type-caption mt-2 inline-flex items-center gap-1">
          <AlertTriangle className="size-icon-xs" aria-hidden="true" />
          {t("team.memberReportTruncated")}
        </p>
      ) : null}
    </ChatReplyMessage>
  );
}

function ThreadMessageActions({
  message,
  text,
  onReply,
  children,
}: {
  message?: BotChatMessage;
  text?: string;
  onReply?: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  const hasText =
    text !== undefined
      ? Boolean(text)
      : message?.role === "assistant"
        ? message.displayParts?.some(
            (part) => part.type === "text" && part.text,
          )
        : Boolean(message?.content);
  return (
    <ChatMessageActionBar
      onReply={onReply}
      copy={
        message && text !== "" && (!ordinary || hasText)
          ? {
              getText: () =>
                text ??
                (message.role === "assistant"
                  ? (message.displayParts ?? [])
                      .filter((part) => part.type === "text")
                      .map((part) => part.text ?? "")
                      .join("\n")
                  : (message.content ?? "")),
              label: t("copy"),
            }
          : undefined
      }
    >
      {children}
    </ChatMessageActionBar>
  );
}

function AddAttachmentButton({
  disabled,
  onAttachmentsChange,
  apps,
  references,
  onReference,
}: {
  disabled?: boolean;
  onAttachmentsChange: () => void;
  apps: ComponentProps<typeof ChatComposerApps>;
  references: ComponentProps<typeof ComposerAdd>["references"];
  onReference: ComponentProps<typeof ComposerAdd>["onReference"];
}) {
  const { t } = useTranslation("chat");
  const aui = useAui();
  const ordinary = useOrdinaryConversation();
  const [selecting, setSelecting] = useState(false);
  const errors = useContext(ChatErrorActions);
  const addAttachments = async () => {
    setSelecting(true);
    const recovered = errors.begin?.("attachment");
    try {
      const paths = await selectFiles();
      for (const path of paths) {
        await aui.composer.addAttachment(pathFile(path));
        onAttachmentsChange();
      }
      if (paths.length) recovered?.();
    } catch {
      errors.report?.(t("attachmentFailed"), "attachment");
    } finally {
      setSelecting(false);
    }
  };
  if (ordinary) {
    return (
      <ChatComposerApps
        {...apps}
        add={{
          disabled: disabled || selecting,
          label: t("addAttachment"),
          files: t("chooseFiles"),
          references,
          onReference,
          onAttach: () => void addAttachments(),
        }}
      />
    );
  }
  return (
    <Button
      type="button"
      onClick={() => void addAttachments()}
      disabled={disabled || selecting}
      title={t("addAttachment")}
      aria-label={t("addAttachment")}
      size="icon-sm"
      variant="ghost"
      className="shrink-0"
    >
      {selecting ? <LoaderCircle className="animate-spin" /> : <Plus />}
    </Button>
  );
}

/** 普通回复与公开发言共用消息定位和操作，普通回复不预留头像列。 */
export function ChatReplyMessage({
  message,
  deferLayout,
  variant,
  identity,
  name,
  continued,
  status,
  children,
  footer,
  sideAction,
}: {
  message: BotChatMessage;
  deferLayout?: boolean;
  variant?: "post" | "status" | "answer" | "question";
  identity?: ReactNode;
  name?: ReactNode;
  continued?: boolean;
  status?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  sideAction?: ReactNode;
}) {
  const clean = useOrdinaryConversation();
  const unframed = variant === "answer";
  // 原生流式正文可能被改判为过程说明。等回复定稿后再交给阅读观察器，独立回执仍按自己的边界呈现。
  const streaming =
    message.role === "assistant" &&
    (message.status === "pending" || message.status === "running");
  const bubble = children ? (
    <div
      data-chat-message-card={unframed ? undefined : true}
      data-chat-message-bubble
      tabIndex={-1}
      className={cn(
        unframed
          ? "data-[chat-message-located]:bg-accent min-w-0"
          : "bg-message-card-background w-fit max-w-full min-w-0 rounded-xl px-4 py-1.5 data-[chat-message-located]:bg-[color-mix(in_srgb,var(--message-card-background),var(--accent-default)_12%)]",
        variant === "post" && "rounded-ss-xs",
        messageLocationClassName,
      )}
    >
      {children}
    </div>
  ) : null;
  const cardReceipts = message.automaticTaskReceipts ?? [];
  const answer = cardReceipts.length ? (
    <div className="min-w-0 space-y-2">
      {bubble}
      {cardReceipts.map((task) => (
        <AutomaticTaskReceiptCard
          key={task.receiptId}
          task={task}
          className={messageLocationClassName}
          messageAuthorName={typeof name === "string" ? name : undefined}
          readingMessageId={message.id}
          readingSequence={
            message.readable ? message.createdSequence : undefined
          }
        />
      ))}
    </div>
  ) : (
    bubble
  );
  return (
    <div
      data-message-id={message.id}
      data-chat-readable-sequence={
        message.readable && !message.optimistic && !streaming
          ? message.createdSequence
          : undefined
      }
      data-role={message.role}
      data-ui-message={clean || undefined}
      className={cn(
        "group group/reply-row",
        clean && "group/message-actions",
        !continued && "mt-1",
        continued && variant !== "post" && "-mt-1",
        answer && !footer && !sideAction && "pb-4",
        unframed ? "min-w-0 px-6" : assistantMessageRowClassName,
        variant === "status" && "items-center",
        deferLayout && chatMessageDeferredLayoutClassName,
      )}
    >
      {!unframed && identity}
      <div
        className={cn(
          "group/reply min-w-0",
          !unframed && "col-start-2 w-fit max-w-full",
          variant === "question" && "w-full",
        )}
      >
        {name ? (
          <div
            className={cn(
              "type-body font-medium",
              variant !== "status" && "mb-2",
            )}
          >
            {name}
          </div>
        ) : null}
        {status}
        {sideAction ? (
          <div className="flex min-w-0 items-start gap-1">
            {answer}
            <div className="duration-quick pointer-events-none flex shrink-0 items-center gap-1 opacity-0 transition-opacity group-focus-within/reply-row:pointer-events-auto group-focus-within/reply-row:opacity-100 group-hover/reply-row:pointer-events-auto group-hover/reply-row:opacity-100 has-[[data-state=open]]:pointer-events-auto has-[[data-state=open]]:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100">
              {sideAction}
            </div>
          </div>
        ) : (
          answer
        )}
        {footer && clean ? (
          <MessageFooter className="min-h-control-sm mt-1 flex flex-wrap items-center gap-0.5">
            {footer}
          </MessageFooter>
        ) : footer ? (
          <MessageFooter
            className={cn(
              messageFooterLayoutClassName,
              "duration-quick pointer-events-none opacity-0 transition-opacity group-focus-within/reply:pointer-events-auto group-focus-within/reply:opacity-100 group-hover/reply:pointer-events-auto group-hover/reply:opacity-100 motion-reduce:transition-none [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100",
            )}
          >
            {footer}
          </MessageFooter>
        ) : null}
      </div>
    </div>
  );
}

const replyStatusShimmerClass =
  "relative overflow-hidden contrast-more:after:hidden contrast-less:after:hidden forced-colors:after:hidden";

function observeReplyStatusShimmer(label: HTMLSpanElement | null) {
  if (!label) return;
  let visible = typeof IntersectionObserver === "undefined";
  const update = () => {
    if (visible && !document.hidden) label.dataset.runningShimmer = "true";
    else delete label.dataset.runningShimmer;
  };
  const observer = visible
    ? undefined
    : new IntersectionObserver(([entry]) => {
        visible = entry?.isIntersecting ?? false;
        update();
      });
  observer?.observe(label);
  document.addEventListener("visibilitychange", update);
  update();
  return () => {
    observer?.disconnect();
    document.removeEventListener("visibilitychange", update);
    delete label.dataset.runningShimmer;
  };
}

export function AssistantReplyWaitStatus({
  establishingSession,
  showWaitingText,
}: {
  establishingSession?: boolean;
  showWaitingText?: boolean;
}) {
  const { t } = useTranslation("chat");
  return (
    <div role="status">
      {!establishingSession &&
        (showWaitingText ? (
          <span className="text-content-secondary type-ui flex items-center">
            <span
              ref={observeReplyStatusShimmer}
              className={replyStatusShimmerClass}
            >
              {t("awaitingReply")}
            </span>
          </span>
        ) : (
          <span className="sr-only">{t("awaitingReply")}</span>
        ))}
      <RetainedPresence
        present={Boolean(establishingSession)}
        data-motion={establishingSession ? "none" : "presence"}
        className="text-content-secondary type-ui min-h-avatar-sm flex items-center"
      >
        <span
          ref={observeReplyStatusShimmer}
          className={replyStatusShimmerClass}
        >
          {t("preparingSession")}
        </span>
      </RetainedPresence>
    </div>
  );
}

export function AssistantMessage({
  view,
  continuation,
  replyGroupPosition,
  latest = false,
  last = false,
  name,
  avatar,
  messageAuthors,
  onOpenFile,
  onOpenFileChange,
  showUsageMetrics = true,
  showFileChanges = true,
  plainAnswers,
  showHistoricalExecutionFailures = true,
}: {
  view: ChatMessageView;
  continuation?: ChatContinuation;
  replyGroupPosition?: ReplyGroupPosition;
  latest?: boolean;
  last?: boolean;
  name: string;
  avatar?: string | null;
  messageAuthors?: Readonly<Record<string, ChatMessageAuthor>>;
  onOpenFile?: (file: ChatFileOpenRequest) => void;
  onOpenFileChange?: (file: ChatFileChangeOpenRequest) => void;
  showUsageMetrics?: boolean;
  showFileChanges?: boolean;
  plainAnswers?: boolean;
  showHistoricalExecutionFailures?: boolean;
}) {
  const { t } = useTranslation("chat");
  const message = view.message;
  const segments = segmentsWithPublishedResult(view);
  const selectReply = useSelectMessageReply(
    message,
    segments === view.segments ? segments : undefined,
  );
  const sourceResult = view.sourceWork
    ? segments
        .flatMap((segment) =>
          !("kind" in segment) && segment.part.type === "text"
            ? [segment.part.text ?? ""]
            : [],
        )
        .join("\n\n")
    : undefined;
  const hasTaskReceipts = Boolean(message.automaticTaskReceipts?.length);
  const emptySourceResult =
    sourceResult === "" &&
    message.status === "completed" &&
    !hasTaskReceipts &&
    !message.attachments?.length;
  const messageID = message.id ?? "";
  const stopRequested =
    message.status === "running" &&
    message.errorCode?.startsWith("RuntimeWatchdog")
      ? runtimeFailurePresentation(
          message.errorCode,
          message.errorMessage,
          message.errorParams,
          message.errorMessageSource,
        ).message
      : "";
  const hasFileChanges =
    showFileChanges &&
    isTerminalMessage(message) &&
    message.fileChangeRecord?.state !== "pending" &&
    (message.fileChangeRecord?.totalFiles ?? 0) > 0;
  const hasContent =
    segments.length > 0 ||
    Boolean(message.attachments?.length) ||
    (message.status === "canceled" && !continuation?.continued) ||
    (showHistoricalExecutionFailures && message.status === "failed" && !last);
  const showFooterActions =
    (hasContent || hasTaskReceipts || isTerminalMessage(message)) &&
    !continuation?.continued;
  const ordinary = !plainAnswers && !view.sourceWork;
  const ordinaryScope = useContext(OrdinaryConversationContext);
  const clean = !!ordinaryScope && ordinary;
  const expansion = useContext(ProcessExpansion);
  const isLatestAssistant = latest;
  const interaction = useContext(CompanionInteraction);
  const activityMessage = continuation?.activityMessage ?? message;
  const companionActivity = continuation?.activityMessage
    ? messageCompanionActivity(
        { ...activityMessage, isLast: isLatestAssistant },
        interaction,
      )
    : viewCompanionActivity(view, isLatestAssistant, interaction);
  const waitingForReply =
    isLatestAssistant &&
    !interaction &&
    !hasContent &&
    !hasTaskReceipts &&
    (activityMessage.status === "pending" ||
      activityMessage.status === "running");
  const avatarActivity =
    hasContent &&
    (companionActivity === "thinking" || companionActivity === "working")
      ? "idle"
      : companionActivity;
  const author = messageAuthors?.[messageID];
  const cleanAnswer =
    clean &&
    author?.kind !== "member-report" &&
    message.actor !== "work_ticket_report";
  const traceAction =
    cleanAnswer &&
    showFooterActions &&
    isTerminalMessage(message) &&
    (author?.sourceChatId || ordinaryScope?.chatId) &&
    message.executionId &&
    !message.optimistic &&
    !message.inherited ? (
      <TraceAction
        chatId={author?.sourceChatId}
        executionId={message.executionId}
      />
    ) : null;
  const displayedAuthor = author?.displayAsPrefix ? undefined : author;
  const displayName = displayedAuthor?.name ?? name;
  const displayAvatar = displayedAuthor ? displayedAuthor.avatar : avatar;
  const groupedContinuation = replyGroupPosition === "continuation";
  const showIdentity = !groupedContinuation && Boolean(messageAuthors);
  const showAvatar =
    !groupedContinuation &&
    (isLatestAssistant || showIdentity || replyGroupPosition === "first");
  const openFileChange = author?.sourceChatId
    ? (file: ChatFileChangeOpenRequest) =>
        onOpenFileChange?.({ ...file, sourceChatId: author.sourceChatId })
    : onOpenFileChange;

  if (
    !showHistoricalExecutionFailures &&
    !traceAction &&
    message.status === "failed" &&
    !hasContent &&
    !hasFileChanges &&
    !hasTaskReceipts
  )
    return null;

  const footerMessage = continuation?.footerMessage ?? message;
  const fileChanges = hasFileChanges ? (
    <ExecutionFileChangesAction
      message={message}
      chatId={author?.sourceChatId}
      onOpenFile={openFileChange}
    />
  ) : null;
  return (
    <ChatReplyMessage
      message={message}
      variant={ordinary ? "answer" : undefined}
      name={showIdentity ? displayName : undefined}
      continued={groupedContinuation}
      status={
        stopRequested ? (
          <p role="status" className="type-body text-muted-foreground">
            {stopRequested}
          </p>
        ) : waitingForReply && clean ? (
          <ThinkingLoader
            label={t(
              activityMessage.preparingSession
                ? "preparingSession"
                : "awaitingReply",
            )}
          />
        ) : waitingForReply ? (
          <AssistantReplyWaitStatus
            showWaitingText={ordinary}
            establishingSession={activityMessage.preparingSession}
          />
        ) : emptySourceResult ? (
          <p className="type-body text-content-muted">{t("sourceNoReply")}</p>
        ) : null
      }
      identity={
        ordinary ? null : showAvatar && displayAvatar !== null ? (
          <Avatar
            name={displayName}
            src={displayAvatar}
            size="sm"
            activity={avatarActivity}
            attention={waitingForReply ? { kind: "working" } : undefined}
            terminalHover={showIdentity}
          />
        ) : (
          <div aria-hidden="true" />
        )
      }
      footer={
        showFooterActions || hasFileChanges || selectReply || traceAction ? (
          <>
            {!clean && fileChanges}
            {showFooterActions && !cleanAnswer && isTerminalMessage(message) ? (
              <MessageRunStatus
                message={
                  continuation
                    ? {
                        ...message,
                        runMetrics: continuation.footerMessage.runMetrics,
                      }
                    : message
                }
                showUsageDetails={showUsageMetrics}
              />
            ) : null}
            <ThreadMessageActions
              message={
                showFooterActions && isTerminalMessage(footerMessage)
                  ? footerMessage
                  : undefined
              }
              onReply={selectReply}
              text={sourceResult}
            >
              {clean && fileChanges}
              {showFooterActions && <MessageForkAction message={message} />}
              {traceAction}
              {showFooterActions && <MessageReadActions message={message} />}
            </ThreadMessageActions>
            {showFooterActions && (
              <span className="ml-auto shrink-0">
                <MessageTimestamp timestamp={footerMessage.createdAt} />
              </span>
            )}
          </>
        ) : null
      }
    >
      {hasContent ||
      (cleanAnswer && isLatestAssistant && interaction && !stopRequested) ? (
        <>
          <div className="min-w-0">
            {cleanAnswer ? (
              <OrdinaryMessage
                message={message}
                segments={segments}
                expansion={expansion}
                interaction={isLatestAssistant ? interaction : undefined}
                duration={
                  message.runMetrics?.durationMs
                    ? formatRunDuration(message.runMetrics.durationMs)
                    : undefined
                }
                leadingText={
                  author?.displayAsPrefix
                    ? t("partnerReplyPrefix", { name: author.name })
                    : undefined
                }
              />
            ) : (
              <ChatMessageParts
                view={view}
                segments={segments}
                showAnswer={
                  ordinary &&
                  author?.kind !== "member-report" &&
                  message.actor !== "work_ticket_report"
                }
                metrics={continuation?.footerMessage.runMetrics}
                showUsageMetrics={showUsageMetrics}
                leadingText={
                  author?.displayAsPrefix
                    ? t("partnerReplyPrefix", { name: author.name })
                    : undefined
                }
              />
            )}
            {message.attachments?.length ? (
              <div className="flex flex-wrap items-start gap-1 py-1">
                <ChatMessageAttachments
                  attachments={message.attachments}
                  onOpenFile={
                    author?.sourceChatId && onOpenFile
                      ? (file) =>
                          onOpenFile({
                            ...file,
                            sourceChatId: author.sourceChatId,
                          })
                      : onOpenFile
                  }
                />
              </div>
            ) : null}
          </div>
          {clean && !cleanAnswer && <MessageApproval id={message.id} />}
          {!cleanAnswer &&
          message.status === "canceled" &&
          !continuation?.continued ? (
            <p className="text-muted-foreground type-body mt-2">
              {t("canceled")}
            </p>
          ) : null}
          {showHistoricalExecutionFailures && (
            <MessageFailure message={message} last={last} />
          )}
        </>
      ) : null}
    </ChatReplyMessage>
  );
}

function WorkTicketReportMessage(
  props: ComponentProps<typeof AssistantMessage>,
) {
  const { t } = useTranslation("chat");
  const active = useVisibleScene();
  const { id, sourceWakerId, sourceChatId } = props.view.message;
  const { data: author } = useQuery({
    ...getWakerOptions({ path: { wakerId: sourceWakerId ?? "" } }),
    enabled: active && Boolean(sourceWakerId),
  });
  return (
    <AssistantMessage
      {...props}
      messageAuthors={{
        [id ?? ""]: {
          name: author?.name ?? t("wakerFallback"),
          avatar: author ? author.avatar : null,
          sourceChatId,
        },
      }}
    />
  );
}

const ChatMessage = memo(function ChatMessage({
  view,
  workTicketAnchor,
  continuation,
  replyGroupPosition,
  latest,
  last,
  name,
  avatar,
  availableSkillIds,
  availableConnectorIds,
  pluginIcons,
  wakerId,
  onOpenCodeReference,
  onOpenFile,
  onOpenFileChange,
  messageAuthors,
  teamReplyAuthorNames,
  presentUserMessage,
  showUsageMetrics,
  showFileChanges,
  plainAnswers,
  showHistoricalExecutionFailures,
}: {
  view: ChatMessageView;
  workTicketAnchor?: boolean;
  continuation?: ChatContinuation;
  replyGroupPosition?: ReplyGroupPosition;
  latest: boolean;
  last: boolean;
  name: string;
  avatar?: string | null;
  availableSkillIds?: ReadonlySet<string>;
  availableConnectorIds?: ReadonlySet<string>;
  pluginIcons?: ChatPluginIcons;
  wakerId?: string;
  onOpenCodeReference?: (reference: ChatCodeReference) => void;
  onOpenFile?: (file: ChatFileOpenRequest) => void;
  onOpenFileChange?: (file: ChatFileChangeOpenRequest) => void;
  messageAuthors?: Readonly<Record<string, ChatMessageAuthor>>;
  teamReplyAuthorNames?: Readonly<Record<string, string>>;
  presentUserMessage?: ChatThreadProps["presentUserMessage"];
  showUsageMetrics?: boolean;
  showFileChanges?: boolean;
  plainAnswers?: boolean;
  showHistoricalExecutionFailures?: boolean;
}) {
  const message = view.message;
  if (message.question)
    return <SettledChatQuestion question={message.question} />;
  if (message.role === "user") {
    const presentation = presentUserMessage?.(message);
    const replyTo = message.replyTo;
    const quotedWakerId = replyTo?.sourceWakerId;
    const quotedWakerName =
      replyTo && teamReplyAuthorNames
        ? (messageAuthors?.[replyTo.messageId]?.name ??
          (quotedWakerId
            ? teamReplyAuthorNames[quotedWakerId]
            : replyTo.role === "assistant"
              ? name
              : undefined))
        : undefined;
    return messageAuthors?.[message.id ?? ""]?.displayAsParticipant ? (
      <ParticipantMessage
        message={message}
        name={name}
        messageAuthors={messageAuthors}
      />
    ) : (
      <UserMessage
        message={message}
        before={presentation?.before}
        origin={presentation?.origin}
        workTicketAnchor={workTicketAnchor}
        replyQuote={
          replyTo ? (
            <MessageReplyQuote replyTo={replyTo} authorName={quotedWakerName} />
          ) : undefined
        }
        availableSkillIds={availableSkillIds}
        availableConnectorIds={availableConnectorIds}
        pluginIcons={pluginIcons}
        wakerId={wakerId}
        onOpenCodeReference={
          presentation?.onOpenCodeReference ?? onOpenCodeReference
        }
        onOpenFile={presentation?.onOpenFile ?? onOpenFile}
      />
    );
  }
  const Assistant =
    message.actor === "work_ticket_report" &&
    message.sourceWakerId &&
    !messageAuthors?.[message.id ?? ""]
      ? WorkTicketReportMessage
      : AssistantMessage;
  return message.role === "assistant" ? (
    <Assistant
      view={view}
      continuation={continuation}
      replyGroupPosition={replyGroupPosition}
      latest={latest}
      last={last}
      name={name}
      avatar={avatar}
      messageAuthors={messageAuthors}
      onOpenFile={onOpenFile}
      onOpenFileChange={onOpenFileChange}
      showUsageMetrics={showUsageMetrics}
      showFileChanges={showFileChanges}
      plainAnswers={plainAnswers}
      showHistoricalExecutionFailures={showHistoricalExecutionFailures}
    />
  ) : null;
});

function ChatReadingSurface({
  chatId,
  active,
  positioning,
  viewport,
  children,
}: {
  chatId: string;
  active: boolean;
  positioning: boolean;
  viewport: RefObject<HTMLDivElement | null>;
  children: ReactNode;
}) {
  const readingActive = active && Boolean(chatId);
  const sceneVisible = useVisibleScene();
  const reading = useChatReading({ chatId, active: readingActive });
  usePresentedChatBoundary({
    root: viewport,
    active: readingActive && sceneVisible && !positioning,
    present: reading.present,
    revision: reading.revision,
  });
  const ready = Boolean(chatId) && reading.state?.complete === true;
  const { markRead, markUnread } = reading;
  const actions = useMemo(
    () => (ready ? { markRead, markUnread } : undefined),
    [ready, markRead, markUnread],
  );
  return <ChatReadingActions value={actions}>{children}</ChatReadingActions>;
}

function ChatMessageReading({
  chatId,
  ...props
}: Omit<ComponentProps<typeof ChatReadingSurface>, "chatId"> & {
  chatId?: string;
}) {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <ChatReadingSurface
      {...props}
      chatId={chatId && /^[a-f0-9]{32}$/.test(chatId) ? chatId : ""}
    />
  ) : (
    props.children
  );
}

const ChatReadingActions = createContext<
  | {
      markUnread: (id: string) => Promise<void>;
      markRead: () => Promise<void>;
    }
  | undefined
>(undefined);

function MessageReadActions({ message }: { message: BotChatMessage }) {
  const reading = useContext(ChatReadingActions);
  const errors = useContext(ChatErrorActions);
  const { t } = useTranslation("chat");
  if (!reading || !message.id || message.readable !== true) return null;
  const id = message.id;
  const report = () => errors.report?.(t("reading.failed"), "chat-reading");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <MessageMoreButton label={t("reading.actions")} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuItem
          onSelect={() => void reading.markUnread(id).catch(report)}
        >
          {t("reading.markUnread")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => void reading.markRead().catch(report)}
        >
          {t("reading.markRead")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 执行回复先占位，提问结束后在回复之前呈现。权威游标和普通消息顺序不变。 */
function orderChatQuestionViews(views: readonly ChatMessageView[]) {
  const questionsByExecution = new Map<string, ChatMessageView[]>();
  for (const view of views) {
    const { executionId, question } = view.message;
    if (!executionId || !question?.result) continue;
    const questions = questionsByExecution.get(executionId);
    if (questions) questions.push(view);
    else questionsByExecution.set(executionId, [view]);
  }
  if (questionsByExecution.size === 0) return views;

  const replies = new Map<string, ChatMessageView>();
  for (const view of views) {
    const { executionId, question, role } = view.message;
    if (
      !executionId ||
      question ||
      role !== "assistant" ||
      !questionsByExecution.has(executionId)
    )
      continue;
    if (!replies.has(executionId) || isTerminalMessage(view.message))
      replies.set(executionId, view);
  }
  if (replies.size === 0) return views;

  const ordered: ChatMessageView[] = [];
  for (const view of views) {
    const { executionId, question } = view.message;
    const reply = executionId ? replies.get(executionId) : undefined;
    if (question?.result && reply) continue;
    if (executionId && reply === view) {
      const questions = questionsByExecution.get(executionId) ?? [];
      ordered.push(
        ...questions.sort(
          (left, right) =>
            (left.message.createdSequence ?? 0) -
            (right.message.createdSequence ?? 0),
        ),
      );
    }
    ordered.push(view);
  }
  return ordered;
}

/** 同一原生回合的回复占位早于追加输入，展示时让它跟在最后一条输入之后。 */
function orderChatSteeringViews(views: readonly ChatMessageView[]) {
  const lastInputByExecution = new Map<string, number>();
  views.forEach(({ message }, index) => {
    if (
      message.role === "user" &&
      message.executionId &&
      message.submissionId
    ) {
      lastInputByExecution.set(message.executionId, index);
    }
  });
  if (lastInputByExecution.size === 0) return views;

  const deferredReplies = new Map<number, ChatMessageView>();
  const ordered: ChatMessageView[] = [];
  views.forEach((view, index) => {
    const { id, executionId, question, role } = view.message;
    const lastInput =
      executionId && role === "assistant" && id === executionId && !question
        ? lastInputByExecution.get(executionId)
        : undefined;
    if (lastInput !== undefined && lastInput > index) {
      deferredReplies.set(lastInput, view);
      return;
    }
    ordered.push(view);
    const reply = deferredReplies.get(index);
    if (reply) ordered.push(reply);
  });
  return deferredReplies.size ? ordered : views;
}

type ChatMessageListProps = Omit<
  ComponentProps<typeof ChatMessage>,
  | "view"
  | "latest"
  | "last"
  | "continuation"
  | "replyGroupPosition"
  | "workTicketAnchor"
> & {
  views: readonly ChatMessageView[];
  workTickets?: ReadonlyMap<string, WorkTicket>;
  requestedMessageId?: string;
  requestedMessageKey?: string;
  timelineEvents?: readonly ChatTimelineEvent[];
  replyGroupPositions?: ChatThreadProps["replyGroupPositions"];
  forkBoundaryMessageId?: string;
  forkSourceChatId?: string;
  onOpenForkSource?: (chatId: string) => Promise<boolean>;
};

export const ChatMessageList = memo(function ChatMessageList({
  views,
  requestedMessageId,
  requestedMessageKey,
  messageAuthors,
  ...props
}: ChatMessageListProps) {
  const [expandedReports, setExpandedReports] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const sceneVisible = useVisibleScene();
  const revealKey =
    sceneVisible && requestedMessageId
      ? JSON.stringify([requestedMessageKey, requestedMessageId])
      : undefined;
  const [revealedTarget, setRevealedTarget] = useState<string>();
  const requestedReport =
    revealKey && revealedTarget !== revealKey
      ? views.find(
          (view) =>
            view.message.id === requestedMessageId &&
            messageAuthors?.[view.message.id ?? ""]?.kind === "member-report",
        )
      : undefined;
  // 定位身份随导航和 Scene 恢复更新；只展开已加载的真实目标报告。
  if (revealedTarget !== revealKey && (!revealKey || requestedReport)) {
    setRevealedTarget(revealKey);
    if (revealKey && requestedReport)
      setExpandedReports((current) =>
        new Set(current).add(requestedReport.key),
      );
  }
  const expansion = useMemo(
    () => ({ expanded: expandedReports, setExpanded: setExpandedReports }),
    [expandedReports],
  );
  return (
    <TeamReportExpansion value={expansion}>
      <ChatMessageRows
        {...props}
        views={views}
        messageAuthors={messageAuthors}
      />
    </TeamReportExpansion>
  );
});

const ChatMessageRows = memo(function ChatMessageRows({
  views,
  workTickets,
  timelineEvents = emptyList,
  replyGroupPositions,
  forkBoundaryMessageId,
  forkSourceChatId,
  onOpenForkSource,
  wakerId,
  ...props
}: Omit<ChatMessageListProps, "requestedMessageId" | "requestedMessageKey">) {
  const { t } = useTranslation("chat");
  const [unavailableSourceId, setUnavailableSourceId] = useState<string>();
  const orderedViews = orderChatSteeringViews(orderChatQuestionViews(views));
  const messages = orderedViews.map((view) => view.message);
  const continuations = chatContinuations(messages);
  const latest = orderedViews.findLast((view) => !view.message.question);
  const before = new Map<string, ChatTimelineEvent[]>();
  const after = new Map<string, ChatTimelineEvent[]>();
  const sequenced: ChatTimelineEvent[] = [];
  const timed: ChatTimelineEvent[] = [];
  const hasSequence = views.some(
    ({ message }) => (message.createdSequence ?? 0) > 0,
  );
  for (const event of timelineEvents) {
    const target = event.beforeMessageId ?? event.afterMessageId;
    if (target) {
      const index = event.beforeMessageId ? before : after;
      const existing = index.get(target);
      if (existing) existing.push(event);
      else index.set(target, [event]);
    } else if (hasSequence && (event.sequence ?? 0) > 0) {
      sequenced.push(event);
    } else {
      timed.push(event);
    }
  }
  sequenced.sort(
    (a, b) => (a.sequence ?? 0) - (b.sequence ?? 0) || a.id.localeCompare(b.id),
  );
  timed.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
  const rows: Array<ChatMessageView | ChatTimelineEvent | TeamReportGroupRow> =
    [];
  let sequenceCursor = 0;
  let timeCursor = 0;
  for (const view of groupTeamReports(orderedViews, props.messageAuthors)) {
    const createdAt =
      "kind" in view
        ? Math.min(
            ...view.members.flatMap((member) =>
              member.views.map((report) => report.message.createdAt ?? 0),
            ),
          )
        : (view.message.createdAt ?? 0);
    const sequence = "kind" in view ? undefined : view.message.createdSequence;
    // 同一聊天的持久事件按游标归位。跨来源且只有发生时间的标记沿用时间定位。
    while (sequence !== undefined && sequence > 0) {
      const event = sequenced[sequenceCursor];
      if (!event || (event.sequence ?? 0) > sequence) break;
      rows.push(event);
      sequenceCursor++;
    }
    while (timeCursor < timed.length) {
      const event = timed[timeCursor];
      if (!event || event.createdAt > createdAt) break;
      rows.push(event);
      timeCursor++;
    }
    if ("kind" in view) {
      const reportIds = new Set(
        view.members.flatMap((member) =>
          member.views.map((report) => report.message.id),
        ),
      );
      rows.push(
        ...timelineEvents.filter(
          (event) =>
            event.beforeMessageId && reportIds.has(event.beforeMessageId),
        ),
        view,
      );
      continue;
    }
    const id = view.message.id;
    if (id) rows.push(...(before.get(id) ?? []));
    rows.push(view);
    if (id) rows.push(...(after.get(id) ?? []));
  }
  rows.push(...sequenced.slice(sequenceCursor), ...timed.slice(timeCursor));
  return (
    <>
      {rows.map((row) => {
        if ("kind" in row)
          return (
            <TeamReportGroup
              key={row.key}
              group={row}
              renderMessage={(view) => (
                <ChatMessage
                  key={view.key}
                  {...props}
                  wakerId={wakerId}
                  view={view}
                  latest={false}
                  last={false}
                />
              )}
            />
          );
        if ("content" in row)
          return <Fragment key={`event:${row.id}`}>{row.content}</Fragment>;
        const view = row;
        const messageId = view.message.id;
        return (
          <Fragment key={view.key}>
            <ChatMessage
              {...props}
              wakerId={wakerId}
              view={view}
              workTicketAnchor={Boolean(
                messageId && workTickets?.get(messageId)?.id === messageId,
              )}
              continuation={continuations.get(view.message.id ?? "")}
              replyGroupPosition={replyGroupPositions?.get(
                view.message.id ?? "",
              )}
              latest={view.key === latest?.key}
              last={view.key === latest?.key}
            />
            {view.message.id === forkBoundaryMessageId && forkSourceChatId ? (
              <div
                data-fork-history-boundary
                className="text-muted-foreground type-caption mt-8 flex items-center gap-3 px-6"
              >
                <span aria-hidden="true" className="bg-border h-px flex-1" />
                {unavailableSourceId === forkSourceChatId ? (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <Shuffle aria-hidden="true" className="size-icon-sm" />
                    {t("forkSourceUnavailable")}
                  </span>
                ) : (
                  <Link
                    aria-label={t("forkBackToSource")}
                    title={t("forkBackToSource")}
                    to={chatHref(forkSourceChatId, wakerId ?? "")}
                    onClick={(event) => {
                      if (!onOpenForkSource) return;
                      event.preventDefault();
                      void onOpenForkSource(forkSourceChatId).then(
                        (available) => {
                          if (!available)
                            setUnavailableSourceId(forkSourceChatId);
                        },
                      );
                    }}
                    className="text-accent hover:text-accent-hover focus-visible:ring-ring flex shrink-0 items-center gap-1.5 rounded-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:outline-none"
                  >
                    <Shuffle aria-hidden="true" className="size-icon-sm" />
                    {t("forkHistoryBoundary")}
                  </Link>
                )}
                <span aria-hidden="true" className="bg-border h-px flex-1" />
              </div>
            ) : null}
          </Fragment>
        );
      })}
    </>
  );
});

export function ComposerContextUsage({
  metrics,
  visible,
}: {
  metrics?: ChatRunMetrics;
  visible: boolean;
}) {
  return visible ? <ChatContextUsage metrics={metrics} /> : null;
}

function ChatMessageColumn({ children }: { children: ReactNode }) {
  return (
    <div
      data-chat-message-column
      className={cn(
        "mx-auto w-full flex-1 pt-4 pb-8",
        chatContentColumnClassName,
      )}
    >
      {children}
    </div>
  );
}

function QueuedMessageActions({
  deferredIds,
  queuedSteering,
  disabled,
}: {
  deferredIds?: readonly string[];
  queuedSteering?: ChatThreadProps["queuedSteering"];
  disabled: boolean;
}) {
  const { t } = useTranslation("chat");
  const id = useAuiState((state) => state.queueItem.id);
  const status = queuedSteering?.get(id);
  const sending = status === "sending";
  const uncertain = status === "uncertain";
  const label = uncertain ? t("retrySteering") : t("steerQueued");
  return (
    <>
      {sending ? (
        <Button type="button" size="sm" variant="ghost" disabled>
          <LoaderCircle className="motion-safe:animate-spin" />
          {t("steeringQueued")}
        </Button>
      ) : status === "unavailable" ? (
        <span className="type-ui text-muted-foreground shrink-0" role="status">
          {t("steeringNextTurn")}
        </span>
      ) : !deferredIds?.includes(id) ? (
        <QueueItemPrimitive.Steer asChild>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            title={label}
            disabled={disabled}
          >
            <CornerDownRight />
            {label}
          </Button>
        </QueueItemPrimitive.Steer>
      ) : null}
      <QueueItemPrimitive.Remove asChild>
        <Button
          type="button"
          size="icon-sm"
          variant="ghost"
          title={t("removeQueued")}
          aria-label={t("removeQueued")}
          disabled={sending}
        >
          <Trash2 />
        </Button>
      </QueueItemPrimitive.Remove>
    </>
  );
}

function QueuedMessageRow({
  children,
  title,
}: {
  children: ReactNode;
  title?: string;
}) {
  return (
    <ComposerContext data-chat-queued-message title={title}>
      <ListStart
        aria-hidden="true"
        className="text-muted-foreground size-icon-sm shrink-0"
      />
      {children}
    </ComposerContext>
  );
}

function ClassicComposerTools({
  leading,
  children,
}: ComponentProps<typeof ComposerTools>) {
  return (
    <div className="min-h-control-lg flex items-center justify-between gap-2 px-2 pb-2 in-data-[chat-corner-launcher]:pr-3">
      <div className="flex min-w-0 items-center gap-1">{leading}</div>
      <div className="flex min-w-0 items-center justify-end gap-1">
        {children}
      </div>
    </div>
  );
}

const Composer = memo(function Composer({
  autoFocus,
  disabled = false,
  singleSubmission = false,
  alwaysShowSend = false,
  inputSize,
  activityStatus,
  composerRecovery,
  settings,
  effects,
  contextReferences,
  onContextReferencesChange,
  renderContextStrip,
  skills,
  skillsError,
  plugins,
  pluginsError,
  workflowPicker,
  sendBlocked = false,
  beforeSend,
  workTicketTransfer,
  selectionScopeKey,
  selectedPluginIds,
  onPluginSelectionChange,
  connectors,
  connectorsError,
  fileRoots,
  fileScopePath,
  fileScopeChatId,
  members,
  selectedSkillIds,
  selectedConnectorIds,
  onSkillSelectionChange,
  onConnectorSelectionChange,
  onMemberMentionChange,
  contextMetrics,
  showUsageMetrics,
  sendFailure,
  errorScopes,
  failure,
  codeReferenceRequest,
  onCodeReferencesChange,
  draft,
  draftReference,
  replyTo,
  onDismissReply,
  registerReplyDraftEditor,
  deferredSteeringIds,
  queuedSteering,
  queuedMessages,
  focusInputRef,
  clearRevision,
  restoreRevision,
  onOpenFile,
  onOpenPlugin,
  pluginHrefPrefix,
  requestedInteractionId,
  pendingApprovals,
  approvalSubmissionState,
  onResolveApproval,
  waitingForAnswer,
  isWorkRunning,
  isRunning,
  isWorkStopping,
  onStopWork,
}: {
  autoFocus?: boolean;
  disabled?: boolean;
  singleSubmission?: boolean;
  alwaysShowSend?: boolean;
  inputSize?: ChatThreadProps["composerLayout"];
  activityStatus?: ReactNode;
  composerRecovery?: ReactNode;
  settings?: ReactNode;
  effects?: ReactNode;
  contextReferences?: ChatComposerContextReference[];
  onContextReferencesChange?: (ids: string[]) => void;
  renderContextStrip?: ChatThreadProps["renderComposerContextStrip"];
  skills: ChatSkillOption[];
  skillsError: boolean;
  plugins: ChatPluginOption[];
  pluginsError: boolean;
  workflowPicker?: ChatWorkflowPicker;
  sendBlocked?: boolean;
  beforeSend?: () => boolean;
  workTicketTransfer?: ComposerWorkTicketTransfer;
  selectionScopeKey?: string;
  selectedPluginIds: string[];
  onPluginSelectionChange: (ids: string[]) => void;
  connectors: ChatConnectorOption[];
  connectorsError: boolean;
  fileRoots: string[];
  fileScopePath?: string;
  fileScopeChatId?: string;
  members: ChatMemberMentionOption[];
  selectedSkillIds: string[];
  selectedConnectorIds: string[];
  onSkillSelectionChange: (skillIds: string[]) => void;
  onConnectorSelectionChange: (connectorIds: string[]) => void;
  onMemberMentionChange?: (wakerId?: string) => void;
  contextMetrics?: ChatRunMetrics;
  showUsageMetrics: boolean;
  sendFailure: ChatSendFailure;
  errorScopes: readonly string[];
  failure?: BotChatMessage;
  codeReferenceRequest?: ChatCodeReference;
  onCodeReferencesChange?: (
    references: ChatCodeReference[],
    codeReferenceOnly: boolean,
  ) => void;
  draft?: string;
  draftReference?: ChatComposerDraftReference;
  replyTo?: ChatReplyReference;
  onDismissReply?: () => void;
  registerReplyDraftEditor?: (editor: ChatReplyDraftEditor) => () => void;
  deferredSteeringIds?: readonly string[];
  queuedSteering?: ChatThreadProps["queuedSteering"];
  queuedMessages?: ChatThreadProps["queuedMessages"];
  focusInputRef: RefObject<(() => void) | null>;
  clearRevision?: number;
  restoreRevision?: number;
  onOpenFile?: (file: ChatFileOpenRequest) => void;
  onOpenPlugin?: (pluginId: string) => void;
  pluginHrefPrefix?: string;
  requestedInteractionId?: string;
  pendingApprovals: PendingApproval[];
  approvalSubmissionState: ApprovalSubmissionState;
  onResolveApproval: (approvalId: string, optionId: string) => void;
  waitingForAnswer: boolean;
  isWorkRunning: boolean;
  isRunning: boolean;
  isWorkStopping: boolean;
  onStopWork?: () => void;
}) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  const insertRef = useRef<((item: ComposerInsertion) => void) | null>(null);
  const Surface = ordinary ? ChatComposer : ComposerSurface;
  const InputBody = ordinary ? ComposerField : ComposerInputBody;
  const Tools = ordinary ? ComposerTools : ClassicComposerTools;
  const Stop = ordinary ? RunStop : ComposerStopButton;
  const Send = ordinary ? RunSend : ComposerSendButton;
  const Queue = ordinary ? RunQueue : ComposerSendButton;
  const aui = useAui();
  const composerIsEmpty = useAuiState((state) => state.composer.isEmpty);
  const composerCanSend = useAuiState((state) => state.composer.canSend);
  const isTransfer = useAuiState((state) =>
    Boolean(workTicketTransfer && isWorkTicketTransfer(state.composer.text)),
  );
  const transfer = useComposerWorkTicketTransfer(
    workTicketTransfer,
    replyTo,
    errorScopes[0] ?? "global",
  );
  const submitTransfer = () => {
    const { text, attachments } = aui.composer.getState();
    if (disabled || isWorkStopping) return;
    void transfer.submit(
      text,
      attachments.length > 0,
      () => aui.composer.getState().text === text,
    );
  };
  // 消息列表先于 assistant-ui 的队列适配器刷新也只能展示现有队列项。
  const localQueuedCount = useAuiState((state) =>
    queuedSteering
      ? state.composer.queue.filter(({ id }) => queuedSteering.has(id)).length
      : state.composer.queue.length,
  );
  const queuedMessageCount = (queuedMessages?.length ?? 0) + localQueuedCount;
  const [, refreshComposer] = useReducer((revision: number) => revision + 1, 0);
  const [submissionState, setSubmissionState] = useState(() => ({
    isRunning,
    pending: false,
    sendFailure,
  }));
  if (
    submissionState.isRunning !== isRunning ||
    !sendFailureEquals(submissionState.sendFailure, sendFailure) ||
    (submissionState.pending && composerCanSend && !isRunning)
  ) {
    setSubmissionState({ isRunning, pending: false, sendFailure });
  }
  const effectiveIsRunning = isRunning || submissionState.pending;
  const primaryAction =
    singleSubmission || alwaysShowSend
      ? "send"
      : chatPrimaryAction({
          isComposerEmpty: composerIsEmpty,
          isRunning: effectiveIsRunning,
          isWorkRunning,
        });
  const sendDisabled =
    disabled || sendBlocked || (singleSubmission && effectiveIsRunning);
  const prepareComposerSend = () => {
    if (waitingForAnswer || sendDisabled || !aui.composer.getState().canSend)
      return false;
    if (beforeSend?.() === false) return false;
    setSubmissionState((current) => ({ ...current, pending: true }));
    return true;
  };
  const currentApproval = pendingApprovals[0];
  const errorNotices = useChatErrorNotices({
    scopes: errorScopes,
    fallback: sendFailure,
    failure,
    appearance: "composer",
  });
  const compact = ordinary && inputSize === "compact";
  const apps = {
    plugins,
    connectors,
    selectedPluginIds,
    selectedConnectorIds,
    disabled: isWorkStopping || disabled || Boolean(currentApproval),
    compact,
    onPick: (item: ComposerInsertion) => insertRef.current?.(item),
  };
  const composerContext =
    composerRecovery ??
    errorNotices ??
    (activityStatus ? (
      <div data-chat-work-status className="flex min-w-0 flex-1 items-center">
        {activityStatus}
      </div>
    ) : ordinary ? null : (
      renderContextStrip?.()
    ));

  return (
    <div className="w-full">
      <ComposerPrimitive.Root className="w-full">
        <Surface
          visualEffect={effects}
          bodyClassName="p-0"
          className="overflow-hidden"
          context={composerContext}
          trailingActions={
            ordinary && !compact ? (
              <>
                {renderContextStrip?.("folder")}
                <ChatComposerApps {...apps} />
              </>
            ) : undefined
          }
          contextTone={composerRecovery || errorNotices ? "danger" : "neutral"}
          contextFooter={
            replyTo && onDismissReply ? (
              <ComposerReplyContext
                replyTo={replyTo}
                onDismiss={onDismissReply}
              />
            ) : null
          }
          expanded={!composerIsEmpty}
          contextLayers={
            queuedMessageCount > 0 ? (
              <ComposerLayerStack
                count={queuedMessageCount}
                label={t("queuedMessages", { count: queuedMessageCount })}
                expandLabel={t("expandQueuedMessages")}
                collapseLabel={t("collapseQueuedMessages")}
              >
                {queuedMessages?.map(({ id, prompt }) => (
                  <QueuedMessageRow key={id} title={prompt}>
                    <span className="min-w-0 flex-1 truncate">{prompt}</span>
                    <span className="text-muted-foreground shrink-0">
                      {t("messageQueued")}
                    </span>
                  </QueuedMessageRow>
                ))}
                <ComposerPrimitive.Queue>
                  {({ queueItem }) =>
                    queuedSteering &&
                    !queuedSteering.has(queueItem.id) ? null : (
                      <QueuedMessageRow title={t("temporaryQueueNotice")}>
                        <QueueItemPrimitive.Text className="min-w-0 flex-1 truncate" />
                        <QueuedMessageActions
                          deferredIds={deferredSteeringIds}
                          queuedSteering={queuedSteering}
                          disabled={
                            isWorkStopping ||
                            pendingApprovals.length > 0 ||
                            waitingForAnswer
                          }
                        />
                      </QueuedMessageRow>
                    )
                  }
                </ComposerPrimitive.Queue>
              </ComposerLayerStack>
            ) : null
          }
        >
          <ChatApprovalQueue
            pendingApprovals={pendingApprovals}
            requestedInteractionId={requestedInteractionId}
            approvalSubmissionState={approvalSubmissionState}
            onResolveApproval={onResolveApproval}
          />
          {/* 审批期间保留输入草稿和发送恢复状态。 */}
          <div hidden={Boolean(currentApproval)}>
            <InputBody data-chat-composer-input-body size={inputSize}>
              <ChatComposerInput
                contextReferences={contextReferences}
                onContextReferencesChange={onContextReferencesChange}
                autoFocus={autoFocus}
                disabled={
                  isWorkStopping || disabled || Boolean(currentApproval)
                }
                placeholder={t(
                  workTicketTransfer?.replyHasTicket
                    ? "workTicket.transferReplyPlaceholder"
                    : workflowPicker?.search
                      ? "placeholderWithWorkflows"
                      : "placeholder",
                )}
                ariaLabel={t("messageInput")}
                skills={skills}
                skillsError={skillsError}
                plugins={plugins}
                pluginsError={pluginsError}
                workflowPicker={workflowPicker}
                selectedPluginIds={selectedPluginIds}
                onPluginSelectionChange={onPluginSelectionChange}
                connectors={connectors}
                connectorsError={connectorsError}
                fileRoots={fileRoots}
                fileScopePath={fileScopePath}
                fileScopeChatId={fileScopeChatId}
                members={members}
                selectedSkillIds={selectedSkillIds}
                selectedConnectorIds={selectedConnectorIds}
                onSkillSelectionChange={onSkillSelectionChange}
                onConnectorSelectionChange={onConnectorSelectionChange}
                onMemberMentionChange={onMemberMentionChange}
                onAttachmentAdd={async (path) => {
                  await aui.composer.addAttachment(pathFile(path));
                }}
                onValueChange={
                  ordinary
                    ? () => {
                        // 严格模式重挂订阅时，编辑器可能已更新而操作按钮仍保留上次的可发送状态。
                        const { isEmpty, canSend } = aui.composer.getState();
                        if (
                          isEmpty !== composerIsEmpty ||
                          canSend !== composerCanSend
                        )
                          refreshComposer();
                      }
                    : undefined
                }
                onAttachmentsChange={refreshComposer}
                onOpenFile={onOpenFile}
                onOpenPlugin={onOpenPlugin}
                pluginHrefPrefix={pluginHrefPrefix}
                onAttachmentsRemove={async (paths) => {
                  const removedPaths = new Set(paths);
                  const attachments = aui.composer.getState().attachments;
                  for (
                    let index = attachments.length - 1;
                    index >= 0;
                    index--
                  ) {
                    const attachment = attachments[index];
                    const sourcePath = (
                      attachment?.file as BotPathFile | undefined
                    )?.botSourcePath;
                    if (!sourcePath || !removedPaths.has(sourcePath)) continue;
                    await aui.composer.attachment({ index }).remove();
                  }
                }}
                onSend={() => {
                  if (isTransfer) {
                    submitTransfer();
                    return;
                  }
                  if (!prepareComposerSend()) return;
                  aui.composer.send();
                }}
                sendBeforeSuggestions={isTransfer}
                codeReferenceRequest={codeReferenceRequest}
                onCodeReferencesChange={onCodeReferencesChange}
                selectionScopeKey={selectionScopeKey}
                draft={draft}
                draftReference={draftReference}
                registerReplyDraftEditor={registerReplyDraftEditor}
                focusRef={focusInputRef}
                insertRef={ordinary ? insertRef : undefined}
                clearRevision={clearRevision}
                restoreRevision={restoreRevision}
                className={
                  ordinary
                    ? "bg-transparent px-0 outline-none disabled:opacity-55"
                    : "placeholder:text-muted-foreground type-label resize-none bg-transparent outline-none disabled:opacity-55"
                }
              />
            </InputBody>
            <Tools
              leading={
                <>
                  <AddAttachmentButton
                    apps={apps}
                    references={{
                      "@": members.length
                        ? t(
                            fileRoots.length
                              ? "team.mentionMenu"
                              : "team.member",
                          )
                        : fileRoots.length
                          ? t("fileReferenceMenu")
                          : undefined,
                      "/": [
                        skills.length && t("skills"),
                        plugins.length && t("plugin:plugins"),
                      ]
                        .filter(Boolean)
                        .join(" · "),
                      "#": [
                        connectors.length && t("connectors"),
                        workflowPicker?.search && t("workflow.group"),
                      ]
                        .filter(Boolean)
                        .join(" · "),
                    }}
                    onReference={(trigger) => insertRef.current?.(trigger)}
                    disabled={isWorkStopping || disabled}
                    onAttachmentsChange={refreshComposer}
                  />
                  {ordinary ? renderContextStrip?.("approval") : null}
                  <ComposerContextUsage
                    metrics={contextMetrics}
                    visible={showUsageMetrics}
                  />
                </>
              }
            >
              {settings}
              {primaryAction === "stop" && effectiveIsRunning ? (
                <ComposerPrimitive.Cancel asChild>
                  <Stop
                    aria-label={
                      isWorkStopping ? t("team.stoppingWork") : t("stop")
                    }
                    title={isWorkStopping ? t("team.stoppingWork") : t("stop")}
                    data-chat-primary-action="stop"
                    loading={isWorkStopping}
                  />
                </ComposerPrimitive.Cancel>
              ) : null}
              {primaryAction === "stop" && !effectiveIsRunning ? (
                <Stop
                  aria-label={
                    isWorkStopping ? t("team.stoppingWork") : t("stop")
                  }
                  title={isWorkStopping ? t("team.stoppingWork") : t("stop")}
                  data-chat-primary-action="stop"
                  loading={isWorkStopping}
                  onClick={onStopWork}
                />
              ) : null}
              {isTransfer ? (
                <Send
                  type="button"
                  aria-label={t("send")}
                  title={t("send")}
                  disabled={disabled || isWorkStopping || transfer.pending}
                  data-chat-primary-action="send"
                  onClick={submitTransfer}
                />
              ) : null}
              {!isTransfer && primaryAction === "send" ? (
                <ComposerPrimitive.Send asChild>
                  <Send
                    aria-label={t("send")}
                    title={t("send")}
                    disabled={
                      waitingForAnswer || sendDisabled || !composerCanSend
                    }
                    data-chat-primary-action="send"
                    onClickCapture={(event) => {
                      if (!prepareComposerSend() && beforeSend) {
                        event.preventDefault();
                        event.stopPropagation();
                      }
                    }}
                  />
                </ComposerPrimitive.Send>
              ) : null}
              {!isTransfer && primaryAction === "queue" ? (
                <ComposerPrimitive.Send asChild>
                  <Queue
                    aria-label={t("addToQueue")}
                    title={t("addToQueue")}
                    data-chat-primary-action="send"
                    disabled={
                      waitingForAnswer ||
                      isWorkStopping ||
                      sendDisabled ||
                      !composerCanSend
                    }
                    onClickCapture={prepareComposerSend}
                  />
                </ComposerPrimitive.Send>
              ) : null}
            </Tools>
          </div>
        </Surface>
      </ComposerPrimitive.Root>
    </div>
  );
});

function ChatComposerLayout({
  animateSize,
  centerEmptyState,
  children,
}: {
  animateSize: boolean;
  centerEmptyState: boolean;
  children: ReactNode;
}) {
  const reducedMotion = useReducedMotion();
  const layoutTransition = useMemo(
    () =>
      reducedMotion
        ? { duration: 0 }
        : readLayoutMotionTokens(
            animateSize ? "--duration-slow" : "--duration-layout",
          ),
    [animateSize, reducedMotion],
  );
  return (
    <motion.div
      data-chat-composer
      layout={animateSize ? true : "position"}
      layoutDependency={centerEmptyState}
      transition={{ layout: layoutTransition }}
      className="shrink-0 bg-transparent"
    >
      {children}
    </motion.div>
  );
}

const emptyList: never[] = [];
const ignoreChange = () => undefined;

export function ChatThread(props: ChatThreadProps) {
  const inRouter = useInRouterContext();
  return inRouter ? (
    <RoutedChatThread {...props} />
  ) : (
    <ChatThreadContent {...props} />
  );
}

function RoutedChatThread(props: ChatThreadProps) {
  const location = useLocation();
  const navigate = useNavigate();
  const pluginHrefPrefix = useHref(pluginDetailHref(""));
  const messageId =
    props.targetMessageId ??
    (props.readingChatId
      ? (new URLSearchParams(location.search).get("message") ?? undefined)
      : undefined);
  return (
    <ChatThreadContent
      {...props}
      messageId={messageId}
      routeKey={location.key}
      onOpenPlugin={(pluginId) => void navigate(pluginDetailHref(pluginId))}
      pluginHrefPrefix={pluginHrefPrefix}
    />
  );
}

function ChatThreadContent({
  messageId,
  routeKey,
  onOpenPlugin,
  pluginHrefPrefix,
  fork,
  forkBoundaryMessageId,
  forkSourceChatId,
  onOpenForkSource,
  runtime,
  messages,
  active = true,
  presentationScopeKey,
  workTickets,
  deferredSteeringIds,
  queuedSteering,
  queuedMessages,
  wakerName,
  wakerId,
  wakerAvatar,
  messageAuthors,
  teamReplyAuthorNames,
  timelineEvents = emptyList,
  replyGroupPositions,
  presentUserMessage,
  sourceWork,
  plainAnswers,
  workflowInvocation,
  activityStatus,
  composerRecovery,
  composerExecutionFailure,
  showHistoricalExecutionFailures,
  afterMessages,
  isRunning = false,
  isWorkRunning = false,
  isWorkStopping = false,
  onStopWork,
  emptyState,
  emptyStatePosition = "fill",
  animateComposerSize = false,
  pinEmptyState = false,
  hasExistingConversation = false,
  isHistoryLoading = false,
  historyError,
  renderComposerSettings,
  composerLayout,
  composerEffects,
  composerReferences,
  onComposerReferencesChange,
  renderComposerContextStrip,
  composerSkills = emptyList,
  composerSkillsError = false,
  composerPlugins = emptyList,
  composerPluginsError = false,
  composerWorkflowPicker,
  composerSendBlocked,
  composerBeforeSend,
  composerWorkTicketTransfer,
  composerSelectionScopeKey,
  selectedPluginIds = emptyList,
  onPluginSelectionChange = ignoreChange,
  composerConnectors = emptyList,
  composerConnectorsError = false,
  composerFileRoots = emptyList,
  composerFileScopePath,
  composerMembers = emptyList,
  availableSkillIds,
  availableConnectorIds,
  selectedSkillIds = emptyList,
  selectedConnectorIds = emptyList,
  onSkillSelectionChange = ignoreChange,
  onConnectorSelectionChange = ignoreChange,
  onMemberMentionChange,
  codeReferenceRequest,
  composerDraft,
  composerDraftReference,
  replyTo,
  onReplyToChange,
  registerReplyDraftEditor,
  presentation = "thread",
  composerAutoFocus,
  composerDisabled,
  composerSingleSubmission,
  composerAlwaysShowSend,
  composerClearRevision,
  composerRestoreRevision,
  onOpenLink,
  linkWorkspaceRoot,
  fileScopeChatId,
  readingChatId,
  linkAdditionalWorkingDirectories,
  onCodeReferencesChange,
  onOpenCodeReference,
  onOpenFile,
  onOpenFileChange,
  contextMetrics,
  showUsageMetrics = true,
  showFileChanges = true,
  hasEarlierMessages,
  isLoadingEarlier,
  onLoadEarlier,
  sendFailure,
  errorScopes = emptyList,
  onRecoverSession,
  warning,
  warningAction,
  requestedInteractionId,
  requestedInteractionScope,
  interactionsInTimeline = false,
  interactionErrorScope,
  pendingApprovals = emptyList,
  approvalSubmissionState = "idle",
  onResolveApproval = ignoreChange,
  pendingElicitations = emptyList,
  elicitationSubmissionState = "idle",
  onResolveElicitation = ignoreChange,
}: ChatThreadProps & {
  messageId?: string;
  routeKey?: string;
  onOpenPlugin?: (pluginId: string) => void;
  pluginHrefPrefix?: string;
}) {
  const { t } = useTranslation("chat");
  const clean = useOrdinaryConversation();
  const candidateIcons = useMemo<ChatPluginIcons>(
    () =>
      Object.fromEntries(
        composerPlugins
          .filter(({ icon, icons }) => icon || icons?.default || icons?.dark)
          .map(({ id, icon, icons }) => [id, { icon, icons }]),
      ),
    [composerPlugins],
  );
  const missingPluginIcons = useMemo(
    () =>
      messages
        .filter((message) => !message.optimistic)
        .flatMap((message) =>
          chatPluginReferences(message.plugins).flatMap(({ id }) =>
            id && id.length <= 32 && !Object.hasOwn(candidateIcons, id)
              ? [id]
              : [],
          ),
        ),
    [candidateIcons, messages],
  );
  const historyIcons = usePluginReferenceIcons(missingPluginIcons, active);
  const pluginIcons = useMemo(
    () => ({ ...historyIcons, ...candidateIcons }),
    [candidateIcons, historyIcons],
  );
  const viewportRef = useRef<HTMLDivElement>(null);
  const focusInputRef = useRef<(() => void) | null>(null);
  const showComposer = runtime !== undefined;
  const inlineHistoryError =
    historyError && (messages.length === 0 || errorScopes.length === 0)
      ? historyError
      : undefined;
  useChatHistoryError(
    active && !inlineHistoryError ? historyError : undefined,
    errorScopes.at(-1),
  );
  const historyScroll = useChatHistoryScroll({
    scope:
      fileScopeChatId ??
      presentationScopeKey ??
      errorScopes[0] ??
      wakerId ??
      "global",
    viewport: viewportRef,
    revision: messages,
    hasMore: hasEarlierMessages,
    loading: isLoadingEarlier,
    enabled: active,
    load: async () => {
      const operation = `history-earlier:${errorScopes[0] ?? "global"}`;
      const recovery = captureErrorNoticeRecovery(operation);
      await onLoadEarlier();
      resolveErrorNoticeRecovery(recovery);
    },
    onError: (error) => {
      if (positioning) return;
      reportChatError(
        error,
        errorScopes[0] ?? "global",
        t("loadEarlierFailed"),
        `history-earlier:${errorScopes[0] ?? "global"}`,
      );
    },
  });
  const loadEarlier = historyScroll.loadEarlier;
  const loadEarlierError = historyScroll.error ? t("loadEarlierFailed") : "";
  const presentationScope =
    presentationScopeKey ??
    fileScopeChatId ??
    errorScopes[0] ??
    wakerId ??
    "global";
  const [replyLocation, setReplyLocation] = useState<{
    scope: string;
    routeKey?: string;
    messageId?: string;
    keyboardTrigger?: HTMLButtonElement;
    request: number;
  }>();
  const currentReplyLocation =
    active &&
    replyLocation?.scope === presentationScope &&
    replyLocation.routeKey === routeKey
      ? replyLocation
      : undefined;
  if (replyLocation && !currentReplyLocation) setReplyLocation(undefined);
  const locateReply = useCallback(
    (targetId: string, keyboardTrigger?: HTMLButtonElement) =>
      setReplyLocation((current) => ({
        scope: presentationScope,
        routeKey,
        messageId: targetId,
        keyboardTrigger,
        request: (current?.request ?? 0) + 1,
      })),
    [presentationScope, routeKey],
  );
  const cancelReplyLocation = () => {
    setReplyLocation((current) =>
      current ? { ...current, messageId: undefined } : current,
    );
  };
  const replyActions = useMemo(
    () => ({
      select: onReplyToChange
        ? (reply: ChatReplyReference) => {
            onReplyToChange(reply);
            if (showComposer) focusInputRef.current?.();
          }
        : undefined,
      locate: locateReply,
    }),
    [locateReply, onReplyToChange, showComposer],
  );
  const projection = useMemo(
    () => new ChatMessageProjection(undefined, presentationScope, sourceWork),
    [presentationScope, sourceWork],
  );
  const readingState = useMemo(
    () => ({ scope: presentationScope, groups: new Map<string, boolean>() }),
    [presentationScope],
  );
  const views = useMemo(
    () => projection.update(messages),
    [projection, messages],
  );
  const openQuestions = useMemo(() => {
    if (!pendingElicitations.length) return emptyList;
    const settledQuestionIds = new Set(
      messages.flatMap((message) =>
        message.question?.result ? [message.question.elicitationId] : [],
      ),
    );
    return pendingElicitations.filter(
      (question) =>
        question.elicitationId &&
        !settledQuestionIds.has(question.elicitationId),
    );
  }, [messages, pendingElicitations]);
  const showInTimeline = interactionsInTimeline || clean;
  const approvalView = useApprovalPresentation({
    pendingApprovals: clean ? pendingApprovals : emptyList,
    approvalSubmissionState,
    onResolveApproval,
    messages,
    scopeKey: presentationScope,
  });
  const timelineApprovals = clean
    ? approvalView.pendingApprovals
    : showInTimeline
      ? pendingApprovals
      : emptyList;
  const hasLiveInteractions = Boolean(
    openQuestions.length || (showInTimeline && pendingApprovals.length),
  );
  const questionProps = {
    elicitationSubmissionState,
    onResolveElicitation,
    firstQuestionActions:
      fileScopeChatId && workflowInvocation ? (
        <CancelWorkflowInvocation
          key={workflowInvocation.executionId}
          chatId={fileScopeChatId}
          {...workflowInvocation}
        />
      ) : null,
  };
  // 未匹配到触发工具的消息时仍在消息列末尾保留操作入口。
  const approvalTarget = useMemo(() => {
    const toolCallId = timelineApprovals[0]?.toolCallId;
    if (!clean || presentation !== "thread" || isHistoryLoading || !toolCallId)
      return;
    return messages.findLast(
      (message) =>
        message.role === "assistant" &&
        !message.question &&
        (approvalView.approvalResolution || !isTerminalMessage(message)) &&
        message.displayParts?.some((part) => part.toolCallId === toolCallId),
    )?.id;
  }, [
    clean,
    presentation,
    isHistoryLoading,
    timelineApprovals,
    messages,
    approvalView.approvalResolution,
  ]);
  const liveInteractions = (
    <ChatTimelineInteractions
      {...questionProps}
      compact={presentation === "composer"}
      pendingApprovals={timelineApprovals}
      approvalSubmissionState={approvalSubmissionState}
      requestedInteractionId={requestedInteractionId}
      approvalResolution={approvalView.approvalResolution}
      onResolveApproval={
        clean ? approvalView.onResolveApproval : onResolveApproval
      }
      embedded={!!approvalTarget}
      approvalHotkeys={active && showInTimeline}
      pendingElicitations={showInTimeline ? emptyList : openQuestions}
      interactionErrorScope={interactionErrorScope}
    />
  );
  const scopedTimelineEvents = useMemo(
    () =>
      timelineEventsInMessageWindow(
        timelineEvents,
        messages,
        hasEarlierMessages,
      ),
    [timelineEvents, messages, hasEarlierMessages],
  );
  const visibleTimelineEvents =
    showInTimeline && openQuestions.length
      ? [
          ...scopedTimelineEvents,
          ...pendingQuestionTimelineEvents(messages, {
            ...questionProps,
            pendingElicitations: openQuestions,
          }),
        ]
      : scopedTimelineEvents;
  const emptyThread =
    messages.length === 0 &&
    !hasLiveInteractions &&
    visibleTimelineEvents.length === 0;
  const centerEmptyState =
    emptyStatePosition === "center" &&
    !isHistoryLoading &&
    !inlineHistoryError &&
    emptyThread;
  const showDirectEmptyState =
    !isHistoryLoading &&
    !inlineHistoryError &&
    !hasLiveInteractions &&
    (pinEmptyState || centerEmptyState);
  const threadVisible =
    active &&
    presentation === "thread" &&
    !showDirectEmptyState &&
    (!isHistoryLoading || hasLiveInteractions);
  const targetMessageId = currentReplyLocation
    ? currentReplyLocation.messageId
    : messageId;
  const locatingReply = Boolean(currentReplyLocation?.messageId);
  const targetKey = locatingReply
    ? JSON.stringify([
        presentationScope,
        routeKey,
        currentReplyLocation?.request,
      ])
    : routeKey;
  const { positioning, feedback: locationFeedback } = useChatMessageLocator({
    viewport: viewportRef,
    active: threadVisible && (!targetMessageId || !isHistoryLoading),
    routeKey: targetKey,
    messageId: targetMessageId,
    cancelReplyLocation: locatingReply ? cancelReplyLocation : undefined,
    keyboardReplyTrigger: currentReplyLocation?.keyboardTrigger,
    requestedInteractionId,
    requestedInteractionScope,
    hasEarlierMessages,
    onLoadEarlier: loadEarlier,
    onProgrammaticScroll: historyScroll.ignoreProgrammaticScroll,
  });
  useChatViewportScroll({
    viewport: viewportRef,
    scope: fileScopeChatId ?? presentationScope,
    revision: messages,
    isHistoryAnchoring: historyScroll.isAnchoring,
    onProgrammaticScroll: historyScroll.ignoreProgrammaticScroll,
    enabled: threadVisible && !positioning,
    followInitially:
      !messageId && !currentReplyLocation && !requestedInteractionId,
  });
  const latestComposerMessage = showComposer
    ? (composerExecutionFailure ??
      messages.findLast((message) => !message.question))
    : undefined;
  const ordinaryScope = useContext(OrdinaryConversationContext);
  const compactComposer =
    showComposer &&
    (clean
      ? (ordinaryScope?.hasAcceptedMessages ??
        (hasEarlierMessages ||
          messages.some((message) => !message.optimistic) ||
          ((hasExistingConversation || Boolean(fileScopeChatId)) &&
            (isHistoryLoading || Boolean(historyError)))))
      : composerLayout !== undefined
        ? composerLayout === "compact"
        : presentation === "thread" &&
          (((hasExistingConversation || Boolean(fileScopeChatId)) &&
            (isHistoryLoading || Boolean(historyError))) ||
            hasEarlierMessages ||
            messages.some((message) => !message.optimistic)));
  const companionInteraction = isWorkStopping
    ? "stopping"
    : pendingApprovals.length || openQuestions.length
      ? "waiting"
      : undefined;

  const referenceContext = useMemo(
    () => ({
      chatId: fileScopeChatId,
      baseDirectory: linkWorkspaceRoot ?? "",
      workspaceRoot: linkWorkspaceRoot ?? "",
      sourceRoots: linkAdditionalWorkingDirectories ?? emptyList,
    }),
    [fileScopeChatId, linkWorkspaceRoot, linkAdditionalWorkingDirectories],
  );
  const openReferencedFile = useCallback(
    (file: ResolvedFileReference) => onOpenFile?.({ ...file, reference: file }),
    [onOpenFile],
  );

  return (
    <FileReferenceProvider
      onOpenURL={onOpenLink}
      onOpenFile={openReferencedFile}
      allowLocalReveal
      context={referenceContext}
    >
      {/* draft → chat 会切换 runtime；会话清理由 clearRevision 显式完成，不重建编辑器。 */}
      <ChatForkContext value={fork}>
        <ChatErrorActions
          value={{
            recover: onRecoverSession,
            disabled: isRunning,
            begin: (operation) => {
              const recovery = captureErrorNoticeRecovery(
                `${operation}:${errorScopes[0] ?? "global"}`,
              );
              return () => resolveErrorNoticeRecovery(recovery);
            },
            report: (message, operation) =>
              reportErrorNotice({
                id: `chat-local:${crypto.randomUUID()}`,
                scope: errorScopes[0] ?? "global",
                operation: `${operation}:${errorScopes[0] ?? "global"}`,
                message,
                messageSource: "public",
              }),
          }}
        >
          <div
            className={cn(
              "flex h-full min-h-0 flex-col",
              centerEmptyState && "justify-center",
            )}
          >
            {locationFeedback}
            {presentation === "thread" ? (
              <div
                className={cn(
                  "relative flex min-h-0",
                  centerEmptyState ? "shrink-0" : "flex-1",
                )}
              >
                <div
                  ref={viewportRef}
                  data-chat-scroll-viewport
                  onScroll={threadVisible ? historyScroll.onScroll : undefined}
                  onWheel={
                    threadVisible && !positioning
                      ? historyScroll.onWheel
                      : undefined
                  }
                  className="scrollbar-hidden relative flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain [overflow-anchor:none]"
                >
                  {showDirectEmptyState ? (
                    <div className="min-h-0 flex-1">{emptyState}</div>
                  ) : (
                    <>
                      {emptyThread && !isHistoryLoading ? emptyState : null}
                      <ChatMessageColumn>
                        {isHistoryLoading ? (
                          active && (
                            <ChatHistoryLoadingState
                              unframed={!plainAnswers && !sourceWork}
                              key={JSON.stringify([
                                presentationScope,
                                fileScopeChatId,
                                routeKey,
                              ])}
                            />
                          )
                        ) : (
                          <>
                            {active && inlineHistoryError ? (
                              <ChatErrorCard
                                id={`history:${errorScopes.join(":")}`}
                                message={inlineHistoryError.message}
                                onRetry={inlineHistoryError.onRetry}
                              />
                            ) : null}
                            {hasEarlierMessages && (
                              <div className="flex flex-col items-center gap-1 px-6 pb-2">
                                <ChatEarlierMessagesButton
                                  loading={historyScroll.loadingEarlier}
                                  disabled={positioning}
                                  onLoad={() => void loadEarlier()}
                                />
                                {loadEarlierError &&
                                !positioning &&
                                errorScopes.length === 0 ? (
                                  <ChatErrorCard
                                    id={`earlier:${errorScopes.join(":")}`}
                                    message={loadEarlierError}
                                    onRetry={async () => {
                                      await loadEarlier();
                                    }}
                                    onDismiss={historyScroll.clearError}
                                  />
                                ) : null}
                              </div>
                            )}
                            <ChatMessageReading
                              chatId={readingChatId}
                              active={active}
                              positioning={positioning}
                              viewport={viewportRef}
                            >
                              <MarkdownVisibility value={active}>
                                <ProcessExpansion value={readingState.groups}>
                                  <CompanionInteraction
                                    value={companionInteraction}
                                  >
                                    <ChatMessageReplyActions
                                      value={replyActions}
                                    >
                                      <InlineApproval
                                        value={
                                          approvalTarget
                                            ? {
                                                messageId: approvalTarget,
                                                foldingToolId:
                                                  approvalView.approvalResolution
                                                    ? timelineApprovals[0]
                                                        ?.toolCallId
                                                    : undefined,
                                                card: liveInteractions,
                                              }
                                            : null
                                        }
                                      >
                                        <ChatMessageList
                                          views={views}
                                          workTickets={workTickets}
                                          requestedMessageId={
                                            active ? targetMessageId : undefined
                                          }
                                          requestedMessageKey={targetKey}
                                          timelineEvents={visibleTimelineEvents}
                                          replyGroupPositions={
                                            replyGroupPositions
                                          }
                                          presentUserMessage={
                                            presentUserMessage
                                          }
                                          forkBoundaryMessageId={
                                            forkBoundaryMessageId
                                          }
                                          forkSourceChatId={forkSourceChatId}
                                          onOpenForkSource={onOpenForkSource}
                                          name={wakerName}
                                          avatar={wakerAvatar}
                                          availableSkillIds={availableSkillIds}
                                          availableConnectorIds={
                                            availableConnectorIds
                                          }
                                          pluginIcons={pluginIcons}
                                          wakerId={wakerId}
                                          messageAuthors={messageAuthors}
                                          teamReplyAuthorNames={
                                            teamReplyAuthorNames
                                          }
                                          plainAnswers={
                                            plainAnswers || sourceWork
                                          }
                                          showUsageMetrics={showUsageMetrics}
                                          showFileChanges={showFileChanges}
                                          showHistoricalExecutionFailures={
                                            showHistoricalExecutionFailures
                                          }
                                          onOpenCodeReference={
                                            onOpenCodeReference
                                          }
                                          onOpenFile={onOpenFile}
                                          onOpenFileChange={onOpenFileChange}
                                        />
                                      </InlineApproval>
                                    </ChatMessageReplyActions>
                                  </CompanionInteraction>
                                </ProcessExpansion>
                              </MarkdownVisibility>
                            </ChatMessageReading>
                          </>
                        )}
                        {!approvalTarget && liveInteractions}
                        {!isHistoryLoading && afterMessages}
                      </ChatMessageColumn>
                    </>
                  )}
                </div>
                {!showDirectEmptyState && !isHistoryLoading && (
                  <ChatTurnNavigator
                    viewportRef={viewportRef}
                    messages={messages}
                    active={active}
                  />
                )}
              </div>
            ) : hasLiveInteractions ? (
              <div
                className={cn(
                  "mx-auto w-full overflow-y-auto",
                  chatContentColumnClassName,
                )}
              >
                {liveInteractions}
              </div>
            ) : null}
            {runtime && (
              <ChatComposerLayout
                animateSize={animateComposerSize}
                centerEmptyState={centerEmptyState}
              >
                <div
                  data-ordinary-column={clean || undefined}
                  data-ordinary-compact={
                    (clean && compactComposer) || undefined
                  }
                  className={cn(
                    "mx-auto w-full",
                    presentation === "thread" && "px-6 pb-4",
                    chatContentColumnClassName,
                  )}
                >
                  {warning ? (
                    <div
                      role="status"
                      data-chat-permission-warning
                      className="border-border bg-muted text-muted-foreground type-ui mb-2 flex w-full items-start gap-2 rounded-md border px-3 py-2"
                    >
                      <AlertTriangle
                        className="text-destructive size-icon-md mt-0.5 shrink-0"
                        strokeWidth={1.5}
                      />
                      <span className="min-w-0 flex-1">{warning}</span>
                      {warningAction}
                    </div>
                  ) : null}
                  <AssistantRuntimeProvider runtime={runtime}>
                    <Composer
                      autoFocus={composerAutoFocus}
                      disabled={composerDisabled}
                      singleSubmission={composerSingleSubmission}
                      alwaysShowSend={composerAlwaysShowSend}
                      inputSize={
                        compactComposer
                          ? "compact"
                          : clean
                            ? "tall"
                            : composerLayout
                      }
                      activityStatus={activityStatus}
                      composerRecovery={composerRecovery}
                      settings={renderComposerSettings?.(
                        !clean && compactComposer,
                      )}
                      effects={composerEffects}
                      contextReferences={composerReferences}
                      onContextReferencesChange={onComposerReferencesChange}
                      renderContextStrip={
                        !clean && compactComposer
                          ? undefined
                          : renderComposerContextStrip
                      }
                      skills={composerSkills}
                      skillsError={composerSkillsError}
                      plugins={composerPlugins}
                      pluginsError={composerPluginsError}
                      workflowPicker={composerWorkflowPicker}
                      sendBlocked={composerSendBlocked}
                      beforeSend={composerBeforeSend}
                      workTicketTransfer={composerWorkTicketTransfer}
                      selectionScopeKey={composerSelectionScopeKey}
                      selectedPluginIds={selectedPluginIds}
                      onPluginSelectionChange={onPluginSelectionChange}
                      connectors={composerConnectors}
                      connectorsError={composerConnectorsError}
                      fileRoots={composerFileRoots}
                      fileScopePath={composerFileScopePath}
                      fileScopeChatId={fileScopeChatId}
                      members={composerMembers}
                      selectedSkillIds={selectedSkillIds}
                      selectedConnectorIds={selectedConnectorIds}
                      onSkillSelectionChange={onSkillSelectionChange}
                      onConnectorSelectionChange={onConnectorSelectionChange}
                      onMemberMentionChange={onMemberMentionChange}
                      contextMetrics={contextMetrics}
                      showUsageMetrics={showUsageMetrics}
                      sendFailure={sendFailure}
                      errorScopes={errorScopes}
                      failure={
                        latestComposerMessage?.status === "failed"
                          ? latestComposerMessage
                          : undefined
                      }
                      codeReferenceRequest={codeReferenceRequest}
                      onCodeReferencesChange={onCodeReferencesChange}
                      draft={composerDraft}
                      draftReference={composerDraftReference}
                      replyTo={replyTo}
                      onDismissReply={
                        onReplyToChange
                          ? () => {
                              onReplyToChange(undefined);
                              focusInputRef.current?.();
                            }
                          : undefined
                      }
                      registerReplyDraftEditor={registerReplyDraftEditor}
                      deferredSteeringIds={deferredSteeringIds}
                      queuedSteering={queuedSteering}
                      queuedMessages={queuedMessages}
                      focusInputRef={focusInputRef}
                      clearRevision={composerClearRevision}
                      restoreRevision={composerRestoreRevision}
                      isRunning={isRunning}
                      onOpenFile={onOpenFile}
                      onOpenPlugin={onOpenPlugin}
                      pluginHrefPrefix={pluginHrefPrefix}
                      requestedInteractionId={requestedInteractionId}
                      pendingApprovals={
                        showInTimeline ? emptyList : pendingApprovals
                      }
                      approvalSubmissionState={approvalSubmissionState}
                      onResolveApproval={onResolveApproval}
                      waitingForAnswer={
                        openQuestions.length > 0 ||
                        (clean && pendingApprovals.length > 0)
                      }
                      isWorkRunning={isWorkRunning}
                      isWorkStopping={isWorkStopping}
                      onStopWork={onStopWork}
                    />
                  </AssistantRuntimeProvider>
                </div>
              </ChatComposerLayout>
            )}
          </div>
        </ChatErrorActions>
      </ChatForkContext>
    </FileReferenceProvider>
  );
}
