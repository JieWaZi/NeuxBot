import { useAppSceneTabTitle } from "@/shared/workspace/app-scene-workspace";
import {
  observeScrollFade,
  useScrollFadeRef,
} from "@/shared/hooks/use-scroll-fade";
import {
  useInfiniteQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  Activity,
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useSearchParams,
} from "react-router-dom";
import {
  conversationAddress,
  conversationKeyParts,
  conversationSubject,
  mainConversationAddress,
  mainConversationDefaultView,
  mainConversationHref,
  mainConversationRecordId,
  mainConversationRequestTarget,
  mainConversationSourceId,
  mainConversationWorkTabId,
  teamConversationTabId,
} from "@/shared/lib/main-conversation-navigation";
import {
  useMainConversationReading,
  usePresentedChatBoundary,
  useVisibleScene,
} from "@/shared/api/chat-reading";
import { ApiError } from "@/shared/api/errors";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { useWakerOnboardingAttempt } from "@/shared/api/waker-onboarding";
import { Button } from "@/shared/ui/button";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import { ResourceUnavailable } from "@/shared/ui/resource-unavailable";
import { toast } from "@/shared/ui/sonner";
import {
  chatPanelOwnerFromState,
  withChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import {
  conversationAccessError,
  conversationRevokedAt,
  mainConversationOptions,
  refreshMainConversationHistory,
  sourceHistoryOptions,
  sourceScopeOptions,
  type ConversationSubject,
  type PublicMessage,
} from "../api/main-conversation";
import { useMainConversationDelegations } from "../api/work-ticket-activity";
import {
  MainConversationDelegations,
  PartnerInboxMarker,
  partnerRepliesByMessage,
  useDelegationPartners,
} from "../components/main-conversation-delegations";
import { useWorkTickets, type WorkTicketOrigin } from "../api/work-tickets";
import {
  ChatEarlierMessagesButton,
  ChatHistoryLoadingState,
} from "../components/chat-history-loading-state";
import {
  TurnNavigator,
  type ChatTurn,
} from "../components/chat-turn-navigator";
import { ChatTimelineMarker } from "../components/chat-timeline-marker";
import { useChatMessageLocator } from "../components/chat-message-locator";
import { ChatMessageReplyActions } from "../components/chat-message-reply";
import type { ChatTimelineEvent } from "../components/chat-thread";
import { SettledChatQuestion } from "../components/chat-timeline-interactions";
import { OrdinaryConversation } from "../ordinary-conversation/ordinary-conversation";
import { ChatWorkspaceSurface } from "../components/chat-workspace-surface";
import {
  MainConversationRestartMarker,
  MainConversationTimeDivider,
  PublicConversationMessage,
} from "../components/main-conversation-message";
import {
  createMainConversationAnswerPreviews,
  MainConversationAnswerTail,
  type MainAnswerPreview,
} from "../components/main-conversation-answer-tail";
import { MainConversationDeleteMessage } from "../components/main-conversation-delete-message";
import { MainConversationDefault } from "../components/main-conversation-default";
import { MainConversationSource } from "../components/main-conversation-source";
import { MainConversationSettingsContent } from "../components/main-conversation-settings";
import { MainConversationRequests } from "../components/main-conversation-requests";
import { MainConversationAutomaticApprovals } from "../components/main-conversation-automatic-approvals";
import { MainQuestionContext } from "../components/main-conversation-question-bubble";
import { MainConversationQuestion } from "../components/main-conversation-question";
import { MainConversationWait } from "../components/main-conversation-wait";
import { WorkTicketLoadError } from "../components/work-ticket-load-error";
import { chatContentColumnClassName } from "../components/chat-layout";
import { MainConversationComposer } from "../components/main-conversation-composer";
import { MainConversationOnboarding } from "../components/main-conversation-onboarding";
import { useChatViewportScroll } from "../components/use-chat-viewport-scroll";
import { useChatHistoryScroll } from "../components/use-chat-history-scroll";
import { useChatHistoryWindow } from "../components/use-chat-history-window";
import { useMainConversationMotion } from "../components/use-main-conversation-motion";
import {
  mainConversationMessageGroups,
  mainConversationWorkRequest,
} from "../model/main-conversation-message-group";
import {
  isDefaultConversationReply,
  partnerReplyAuthorId,
  publicMessageContent,
  publicMessageProfileId,
  usePublicConversationMessageData,
} from "../model/main-conversation-message-data";
import { mainConversationQuestionEvents } from "../model/main-conversation-questions";
import { mainConversationRequiresQueue } from "../model/selectable-runtimes";
import { useMainConversationRequestSnapshots } from "../model/use-main-conversation-interactions";
import {
  pendingMainConversationMessage,
  useMainConversationSubmissions,
} from "../model/main-conversation-submission";
import type { ChatReplyReference } from "../runtime/chat-projection";
import { useMainConversationLocation } from "./use-main-conversation-location";
import { useMainConversationWorkspace } from "./use-main-conversation-workspace";

const emptyPublicRows: ReturnType<
  typeof mainConversationMessageGroups
>["rows"] = [];
const emptyTicketPages: string[][] = [];

export function MainConversationPage({
  historyEntryKey,
}: { historyEntryKey?: string } = {}) {
  const location = useLocation();
  const address = mainConversationAddress(location.pathname);
  if (!address) return <Navigate to="/chat" replace />;
  const subject = conversationSubject(address);
  return (
    <Conversation
      key={conversationKeyParts(subject).join(":")}
      {...subject}
      historyEntryKey={historyEntryKey ?? location.key}
    />
  );
}

function ConversationTabTitle({
  tabId,
  title,
}: {
  tabId: string;
  title: string;
}) {
  useAppSceneTabTitle(tabId, title);
  return null;
}

function Conversation({
  subjectType,
  subjectId,
  conversationId: selectedId,
  historyEntryKey,
}: ConversationSubject & { historyEntryKey: string }) {
  const { t } = useTranslation(["chat", "workBoard", "common"]);
  const client = useQueryClient();
  const active = useVisibleScene();
  const subject = useMemo(
    () => ({
      subjectType,
      subjectId,
      ...(selectedId ? { conversationId: selectedId } : {}),
    }),
    [subjectType, subjectId, selectedId],
  );
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const panelOwner = chatPanelOwnerFromState(location.state);
  const source = mainConversationSourceId(params);
  const sourcePublicationId = source
    ? params.get("publication") || undefined
    : undefined;
  const recordId = source ? undefined : mainConversationRecordId(params);
  const directDefault =
    !source &&
    !recordId &&
    mainConversationDefaultView(subject.subjectType, params);
  const [reply, setReply] = useState<ChatReplyReference>();
  const [openedPublic, setOpenedPublic] = useState(
    !source && !recordId && !directDefault,
  );
  const [openedDefault, setOpenedDefault] = useState(false);
  const [legacySourceId, setLegacySourceId] = useState<string>();
  const [defaultRequestKey, setDefaultRequestKey] = useState<string>();
  const [deletion, setDeletion] = useState<{
    messageId: string;
    trigger: HTMLButtonElement;
  }>();
  const hasRecordRoute = Boolean(source || recordId || directDefault);
  const recordVisible = active && Boolean(recordId);
  const [replyLocation, setReplyLocation] = useState<{
    replyId: string;
    targetId: string;
    keyboardTrigger?: HTMLButtonElement;
    request: number;
  }>();
  // 工作台可能晚于页面挂载。节点变化时让滚动、定位和动画一起切换观察目标。
  const [viewportNode, setViewportNode] = useState<HTMLDivElement | null>(null);
  const viewport = useMemo(() => ({ current: viewportNode }), [viewportNode]);
  useLayoutEffect(() => {
    if (viewportNode) return observeScrollFade(viewportNode);
  }, [viewportNode]);
  const recordViewport = useRef<HTMLDivElement>(null);
  const recordViewportWithFade = useScrollFadeRef(recordViewport);
  const activeViewport = recordId ? recordViewport : viewport;
  const options = useMemo(() => mainConversationOptions(subject), [subject]);
  // 来源接口独立校验主体。独立团队页签的标题和旧来源的排队记录仍取自主会话。
  const needsPublicHistory =
    !source || Boolean(selectedId) || legacySourceId === source;
  const history = useInfiniteQuery({
    ...options,
    enabled: (query) =>
      active &&
      (needsPublicHistory ||
        Boolean(
          conversationAccessError(
            query.state.data?.pages[0],
            query.state.error,
          ),
        )),
    subscribed: active,
    retry: false,
  });
  useEffect(() => {
    if (needsPublicHistory) return;
    // 返回公开时间线时重新核对停留在来源期间可能发生的变更。
    void client.invalidateQueries({
      queryKey: options.queryKey,
      exact: true,
      refetchType: "none",
    });
  }, [client, needsPublicHistory, options.queryKey]);
  const conversationAccessDenied = conversationAccessError(
    history.data?.pages[0],
    history.error,
  );
  const historyError = conversationAccessDenied ?? history.error;
  if (conversationAccessDenied && reply) setReply(undefined);
  if (conversationAccessDenied && deletion) setDeletion(undefined);
  const tabId = selectedId ? teamConversationTabId(selectedId) : undefined;
  const conversationTitle = history.data?.pages[0]?.title?.trim();
  const workTabId = mainConversationWorkTabId(
    conversationAddress(subject),
    params,
  );
  const latestHistory = history.data?.pages[0];
  const activeWork = latestHistory?.activeWork;
  const pendingPartners = latestHistory?.pendingPartnerMessages;
  const runningPartnerMessages = useMemo(
    () =>
      new Set(
        pendingPartners
          ?.filter((item) => item.running)
          .map((item) => item.messageId),
      ),
    [pendingPartners],
  );
  const onboardingStartError =
    !history.data?.pages[0]?.defaultSource &&
    typeof location.state?.onboardingStartError === "string"
      ? location.state.onboardingStartError
      : undefined;
  const requestedWork = hasRecordRoute
    ? undefined
    : mainConversationRequestTarget(params);
  const requestWorkChatId = requestedWork?.workChatId;
  const findDefaultWork = Boolean(
    active &&
    requestWorkChatId &&
    defaultRequestKey !== location.key &&
    history.isSuccess &&
    !activeWork?.some((work) => work.workChatId === requestWorkChatId),
  );
  const defaultHistory = useInfiniteQuery({
    ...mainConversationOptions(subject, true),
    enabled: findDefaultWork,
    subscribed: active,
    retry: false,
  });
  const matchedDefaultWork =
    findDefaultWork && requestWorkChatId
      ? defaultHistory.data?.pages[0]?.activeWork?.find(
          (work) =>
            work.defaultConversation && work.workChatId === requestWorkChatId,
        )
      : undefined;
  if (matchedDefaultWork && defaultRequestKey !== location.key)
    setDefaultRequestKey(location.key);
  // 回答之后快照会移除这项活动，保留发起请求时打开的原会话。
  const defaultRequest = Boolean(
    requestedWork && (matchedDefaultWork || defaultRequestKey === location.key),
  );
  const defaultSource =
    history.data?.pages[0]?.defaultSource?.id ??
    defaultHistory.data?.pages[0]?.defaultSource?.id;
  const defaultRequestSource =
    defaultRequest && requestWorkChatId === defaultSource
      ? requestWorkChatId
      : undefined;
  const openSourceId = conversationAccessDenied
    ? undefined
    : (source ?? defaultRequestSource);
  const viewingRecord =
    !conversationAccessDenied && (hasRecordRoute || defaultRequest);
  const visible = active && !viewingRecord;
  if (visible && !openedPublic) setOpenedPublic(true);
  const [answerPreviews] = useState(createMainConversationAnswerPreviews);
  const canPreview = visible && !conversationAccessDenied;
  const previewExecutions = useMemo(
    () =>
      new Set(
        activeWork?.flatMap(({ executionId }) =>
          executionId ? [executionId] : [],
        ),
      ),
    [activeWork],
  );
  if (!visible && replyLocation) setReplyLocation(undefined);
  const activeWorkSources = new Set(activeWork?.map((work) => work.workChatId));
  const resultMessageId = !viewingRecord
    ? params.get("message") || undefined
    : undefined;
  const located = useMainConversationLocation({
    subject,
    requestedId: replyLocation?.targetId ?? resultMessageId,
    recordId,
    resolveAssignment: subjectType === "waker" && !replyLocation,
    latestPages: history.data?.pages,
    active,
    canRead: Boolean(latestHistory && !conversationAccessDenied),
    revokedAt: conversationRevokedAt(latestHistory),
  });
  const { messages: committed, byId: committedById, timelinePages } = located;
  const conversationId = history.data?.pages[0]?.id;
  const onboarding = useWakerOnboardingAttempt(
    subjectType === "waker" ? subjectId : undefined,
  );
  const onboardingStarting = Boolean(
    !defaultSource &&
    (onboarding?.status === "pending" ||
      (onboarding?.data?.chatId && !onboarding.data.startError)),
  );
  const onboardingSource = latestHistory?.historyDefaultSourceId;
  const onboardingNotice =
    onboardingStarting && onboardingSource
      ? committed.find(
          (row) =>
            row.role === "assistant" && row.sourceChatId === onboardingSource,
        )
      : undefined;
  useLayoutEffect(() => {
    if (conversationAccessDenied) answerPreviews.clear();
    if (canPreview) return answerPreviews.cancelPending;
  }, [answerPreviews, canPreview, conversationAccessDenied, conversationId]);
  const pendingInputs = history.data?.pages[0]?.pendingInputs;
  const waitingReplyInputIds = history.data?.pages[0]?.waitingReplyInputIds;
  const knownInputs = useMemo(() => {
    if (!pendingInputs?.length) return committed;
    const failures = new Map(
      pendingInputs
        .filter((row) => row.failureCode)
        .map((row) => [row.id, row.failureCode]),
    );
    const unpublished = pendingInputs
      .filter((row) => !committedById.has(row.id))
      .map((row) => pendingMainConversationMessage(row, conversationId));
    if (!failures.size && !unpublished.length) return committed;
    return [
      ...committed.map((row) => {
        const failureCode = row.id && failures.get(row.id);
        return failureCode ? { ...row, failureCode } : row;
      }),
      ...unpublished,
    ];
  }, [committed, committedById, conversationId, pendingInputs]);
  const sourceMessageId = source
    ? params.get("message") || undefined
    : undefined;
  const sourcePublicId = sourcePublicationId ?? sourceMessageId;
  const sourceRow = sourcePublicId
    ? committedById.get(sourcePublicId)
    : undefined;
  const sourceExecutionId =
    !sourcePublicationId &&
    (sourceRow?.role === "assistant" || sourceRow?.role === "assignment") &&
    sourceRow.sourceChatId === source
      ? sourceRow.forkExecutionId
      : undefined;
  const recordRow = recordId ? committedById.get(recordId) : undefined;
  const recordReply =
    recordRow?.role === "assistant" && !recordRow.sourceChatId
      ? recordRow
      : undefined;
  const invalidRecord = Boolean(recordRow && !recordReply);
  const isDefaultRecord =
    !conversationAccessDenied && isDefaultConversationReply(recordReply);
  const defaultActive =
    (active && directDefault) ||
    (recordVisible && isDefaultRecord) ||
    (active && defaultRequest && !defaultRequestSource);
  if (defaultActive && !openedDefault) setOpenedDefault(true);
  const publicRecordVisible = recordVisible && !defaultActive;
  const requestSnapshots = useMainConversationRequestSnapshots(
    subject,
    activeWork,
    (visible || publicRecordVisible) && !conversationAccessDenied,
  );
  const ticketOrigin: WorkTicketOrigin | undefined = conversationId
    ? { originKind: "main", originId: conversationId }
    : undefined;
  const ticketPages = useMemo(() => {
    const seen = new Set<string>();
    return timelinePages.map((page) =>
      (page.messages ?? []).flatMap(({ id }) => {
        if (!id || seen.has(id)) return [];
        seen.add(id);
        return [id];
      }),
    );
  }, [timelinePages]);
  const tickets = useWorkTickets(
    ticketOrigin,
    visible ? ticketPages : emptyTicketPages,
    visible,
  );
  const reading = useMainConversationReading({
    ...subject,
    selectedId,
    conversationId: committed.some((row) => row.readable)
      ? conversationId
      : undefined,
    active: visible,
  });
  const historyUpdates =
    client.getQueryState(options.queryKey)?.dataUpdateCount ?? 0;
  const { messages, pendingMainInputs, runtimeByInput } =
    useMainConversationSubmissions(
      subject,
      conversationId,
      knownInputs,
      history.hasNextPage,
      historyUpdates,
      conversationRevokedAt(history.data?.pages[0]),
    );
  const byId =
    messages === committed
      ? committedById
      : new Map(messages.map((row) => [row.id, row]));
  const replyRow = reply?.messageId ? byId.get(reply.messageId) : undefined;
  const replyTicket = reply?.messageId
    ? tickets.byMessage.get(reply.messageId)
    : undefined;
  const replySourceId =
    !replyRow?.sourceReadOnly &&
    (!replyTicket || replyTicket.workChatId === replyRow?.sourceChatId)
      ? replyRow?.sourceChatId
      : undefined;
  const {
    adapter,
    surface,
    bindings: workspaceBindings,
    codeReferenceRequest,
    settingsSection,
    selectSettingsSection,
    renderPartnerSettings,
  } = useMainConversationWorkspace({
    subject,
    source: sourcePublicationId ? undefined : openSourceId,
    recordId: sourcePublicationId ?? recordId,
    defaultConversation: directDefault || isDefaultRecord || defaultRequest,
    active: active && !conversationAccessDenied,
    messages:
      directDefault || recordId || sourcePublicationId || defaultRequest
        ? []
        : committed,
    activeWork:
      directDefault || recordId || sourcePublicationId || defaultRequest
        ? []
        : activeWork,
  });
  const defaultChatId =
    subjectType === "waker"
      ? (defaultSource ?? latestHistory?.historyDefaultSourceId)
      : undefined;
  const defaultRuntimeId = latestHistory?.defaultSource?.lastRuntimeId;
  const independent = subjectType === "team" && Boolean(selectedId);
  const {
    rows,
    tailAvatar,
    trailingWork,
    trailingWaits,
    workByAvatar,
    waitingByAvatar,
    queuedMessages,
  } = useMemo(() => {
    const awaitingReply = new Set(pendingMainInputs);
    const queuedInputs = new Set<string>();
    const queuedMessages: { id: string; prompt: string }[] = [];
    const executingBySource = new Map(
      activeWork
        ?.filter((work) => work.executionId)
        .map((work) => [work.workChatId, work]),
    );
    const defaultExecution = executingBySource.get(defaultChatId);
    // Cursor 的上一轮仍在运行时，先沿用该轮的运行头像。
    if (defaultExecution) {
      for (const id of awaitingReply) {
        if (
          mainConversationRequiresQueue(
            runtimeByInput.get(id) ||
              defaultExecution.runtimeId ||
              defaultRuntimeId,
          )
        ) {
          awaitingReply.delete(id);
        }
      }
    }
    for (const input of pendingInputs ?? []) {
      if (
        !input.id ||
        input.failureCode ||
        (!input.fromMain && input.workChatId)
      )
        continue;
      const sourceId = input.workChatId || defaultChatId;
      const execution = executingBySource.get(sourceId);
      const runtimeId =
        runtimeByInput.get(input.id) ||
        execution?.runtimeId ||
        (sourceId === defaultChatId ? defaultRuntimeId : undefined);
      if (
        mainConversationRequiresQueue(runtimeId) &&
        !committedById.has(input.id) &&
        execution?.inputMessageId !== input.id &&
        (execution || (defaultChatId && sourceId === defaultChatId))
      ) {
        queuedInputs.add(input.id);
        queuedMessages.push({ id: input.id, prompt: input.content ?? "" });
        awaitingReply.delete(input.id);
      } else {
        awaitingReply.add(input.id);
      }
    }
    return {
      ...mainConversationMessageGroups(
        queuedInputs.size
          ? messages.filter(({ id }) => !id || !queuedInputs.has(id))
          : messages,
        activeWork,
        awaitingReply,
        subjectType === "waker"
          ? {
              waitingInputIds: waitingReplyInputIds,
              anchorWaitingToReply: true,
            }
          : undefined,
        { ordinary: independent, gapBeforeId: located.gapBeforeId },
      ),
      queuedMessages,
    };
  }, [
    messages,
    activeWork,
    committedById,
    defaultChatId,
    defaultRuntimeId,
    pendingMainInputs,
    pendingInputs,
    runtimeByInput,
    waitingReplyInputIds,
    independent,
    located.gapBeforeId,
    subjectType,
  ]);
  const recordRows = recordReply?.id
    ? rows.filter(({ row }) => row.id === recordReply.id)
    : emptyPublicRows;
  const { profiles, fileScopes } = usePublicConversationMessageData(
    subject,
    canPreview
      ? rows
      : publicRecordVisible && !conversationAccessDenied
        ? recordRows
        : emptyPublicRows,
    visible,
    canPreview ? activeWork : undefined,
  );
  const latestAcceptedInput = visible
    ? rows.reduce<PublicMessage | undefined>((latest, { row }) => {
        if (row.role !== "user" || !row.id || pendingMainInputs?.has(row.id))
          return latest;
        // 未进入时间线的队列回执也可能比已提交的消息更早。
        if (
          latest?.createdAt &&
          row.createdAt &&
          latest.createdAt > row.createdAt
        )
          return latest;
        return row;
      }, undefined)
    : undefined;
  const workQueryKeys = source
    ? [sourceHistoryOptions(subject, source, sourcePublicationId).queryKey]
    : (visible ? (activeWork ?? []) : []).flatMap((work) =>
        work?.workChatId && (work.waitingApproval || work.waitingElicitation)
          ? [sourceScopeOptions(subject, work.workChatId).queryKey]
          : [],
      );
  const scope = conversationKeyParts(subject).join(":");
  const requestTarget =
    visible && (!findDefaultWork || !defaultHistory.isPending)
      ? requestedWork
      : undefined;
  const earlier = located.locationFirst ? located.query : history;
  const recordUnavailable =
    invalidRecord ||
    (!recordReply &&
      !history.isPending &&
      !history.isError &&
      !located.lookupPending &&
      !located.lookupError &&
      (located.supported || !earlier.hasNextPage));
  const locationTargetId = recordId
    ? recordUnavailable || defaultActive
      ? undefined
      : recordId
    : located.targetId;
  const locationKey = recordId
    ? JSON.stringify([scope, location.key, locationTargetId])
    : replyLocation
      ? JSON.stringify([scope, replyLocation.request])
      : resultMessageId || requestTarget
        ? JSON.stringify([scope, location.key])
        : undefined;
  const scrolling = useChatHistoryScroll({
    scope: locationKey ?? scope,
    viewport: activeViewport,
    revision: publicRecordVisible ? recordRows : messages,
    hasMore: earlier.hasNextPage,
    loading: located.locationFirst && located.query.isFetching,
    enabled: visible || publicRecordVisible,
    load: async (signal) => {
      if (located.locationFirst) {
        signal.throwIfAborted();
        await located.query.fetchNextPage({
          cancelRefetch: false,
          throwOnError: true,
        });
        return;
      }
      const query = client.getQueryCache().find({
        queryKey: options.queryKey,
        exact: true,
      });
      // 让已有实时对账提交后再沿新游标翻页，二者共用同一查询。
      while (!signal.aborted && query && query.state.fetchStatus !== "idle") {
        const pending = query.promise;
        if (!pending) break;
        await pending.catch(() => {});
      }
      signal.throwIfAborted();
      if (
        positioning &&
        locationTargetId &&
        client
          .getQueryData(options.queryKey)
          ?.pages.some((page) =>
            page.messages?.some((row) => row.id === locationTargetId),
          )
      )
        return;
      await history.fetchNextPage({ cancelRefetch: false, throwOnError: true });
    },
    onError: () => {},
  });
  const { feedback: locatorFeedback, positioning } = useChatMessageLocator({
    viewport: activeViewport,
    active:
      (visible || (publicRecordVisible && !conversationAccessDenied)) &&
      !history.isPending &&
      !located.lookupPending &&
      !located.lookupError,
    routeKey: locationKey,
    messageId: locationTargetId,
    requestedInteractionId: requestTarget?.requestId,
    requestedInteractionScope: requestTarget?.workChatId,
    cancelReplyLocation: replyLocation
      ? () => setReplyLocation(undefined)
      : undefined,
    keyboardReplyTrigger: replyLocation?.keyboardTrigger,
    hasEarlierMessages: located.supported
      ? located.targetId !== located.lookupId && earlier.hasNextPage
      : history.hasNextPage,
    inlineReplyFeedback: replyLocation
      ? byId.get(replyLocation.replyId)?.role === "assistant"
        ? "assistant"
        : "user"
      : undefined,
    messageLookup: Boolean(recordId),
    onLoadEarlier: async () => {
      const loaded = await scrolling.loadEarlier();
      if (loaded === false) {
        const error = client.getQueryState(options.queryKey)?.error;
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403 || error.status === 404)
        )
          return "unavailable";
      }
      return loaded;
    },
    onProgrammaticScroll: scrolling.ignoreProgrammaticScroll,
  });
  const feedback =
    !conversationAccessDenied &&
    (located.lookupPending || located.lookupError) ? (
      <div role="status" className="type-ui flex items-center gap-2 px-2 py-1">
        {located.lookupPending
          ? t(
              replyLocation || recordId
                ? "locatingReply"
                : "workBoard:locatingResult",
            )
          : t(
              replyLocation || recordId
                ? "replyLocateFailed"
                : "workBoard:locateFailed",
            )}
        {located.lookupError ? (
          <Button
            size="sm"
            variant="plain"
            onClick={() => void located.query.refetch()}
          >
            {t("common:retry")}
          </Button>
        ) : replyLocation ? (
          <Button
            size="sm"
            variant="plain"
            onClick={() => setReplyLocation(undefined)}
          >
            {t("common:cancel")}
          </Button>
        ) : null}
      </div>
    ) : (
      locatorFeedback
    );
  const focusedReply = useRef<{ targetId: string; positioning: boolean }>(null);
  useLayoutEffect(() => {
    focusedReply.current =
      (visible || publicRecordVisible) && locationTargetId && !located.supported
        ? { targetId: locationTargetId, positioning }
        : null;
    return () => {
      focusedReply.current = null;
    };
  }, [
    positioning,
    locationTargetId,
    visible,
    publicRecordVisible,
    located.supported,
  ]);
  const visibleTarget = useCallback(() => {
    const container = activeViewport.current;
    const selected = focusedReply.current;
    if (!container || !selected) return;
    if (selected.positioning) return selected.targetId;
    const target = container.querySelector<HTMLElement>(
      `[data-message-id="${CSS.escape(selected.targetId)}"]`,
    );
    if (!target) return;
    const message = target.getBoundingClientRect();
    const visible = container.getBoundingClientRect();
    if (
      visible.height > 0 &&
      message.bottom > visible.top &&
      message.top < visible.bottom
    )
      return selected.targetId;
  }, [activeViewport]);
  const canReleaseOlderPages = useChatHistoryWindow(() =>
    visible &&
    !reply &&
    !deletion &&
    !locationTargetId &&
    !requestTarget &&
    !positioning &&
    !scrolling.isAnchoring()
      ? viewport.current
      : null,
  );
  const read = useCallback(
    (queryKey: QueryKey) =>
      queryKey[0] === options.queryKey[0]
        ? refreshMainConversationHistory(
            client,
            options,
            visibleTarget,
            canReleaseOlderPages,
          )
        : client.refetchQueries(
            { queryKey, exact: true, type: "active" },
            { cancelRefetch: false },
          ),
    [client, options, visibleTarget, canReleaseOlderPages],
  );
  const motion = useMainConversationMotion({
    viewport,
    messages,
    localInputs: pendingMainInputs,
    acceptedInputs: pendingInputs,
    historyKey: options.queryKey,
    historyUpdates,
    enabled: visible && !positioning && Boolean(history.data),
  });
  useQueryEvents({
    topic: "main-conversations",
    resource: { kind: subjectType, id: subjectId },
    eventTypes: ["main-conversations.changed"],
    queryKeys: [
      ...(needsPublicHistory || conversationAccessDenied
        ? [options.queryKey]
        : []),
      ...(located.supported ? [located.options.queryKey] : []),
      ...workQueryKeys,
      ...(visible && replySourceId
        ? [sourceScopeOptions(subject, replySourceId).queryKey]
        : []),
    ],
    active,
    enabled: active,
    authority: true,
    observeConnection: false,
    onRefreshCommit: motion.onRefreshCommit,
    onTransient: ({ type, payload }) => {
      if (!canPreview || type !== "main-conversations.answer" || !payload)
        return;
      const answer = payload as Partial<MainAnswerPreview>;
      if (
        conversationId !== undefined &&
        answer.conversationId === conversationId &&
        typeof answer.id === "string" &&
        typeof answer.workChatId === "string" &&
        typeof answer.executionId === "string" &&
        typeof answer.inputMessageId === "string" &&
        typeof answer.content === "string"
      ) {
        answerPreviews.push(answer as MainAnswerPreview, previewExecutions);
      }
    },
    read,
  });
  const sentDelegations = useMainConversationDelegations(
    subject,
    visible ? timelinePages : [],
    visible,
  );
  const delegationPartners = useDelegationPartners(
    visible && sentDelegations.size > 0,
  );
  const partnerReplies = visible
    ? partnerRepliesByMessage({
        entries: sentDelegations,
        subject,
        partners: delegationPartners,
        profiles,
        rows,
      })
    : undefined;
  useChatViewportScroll({
    scope,
    viewport,
    revision: messages,
    enabled: visible && !positioning,
    followInitially: !locationTargetId && !requestTarget,
    sourceLinkHistoryKey: historyEntryKey,
    isHistoryAnchoring: scrolling.isAnchoring,
    onProgrammaticScroll: scrolling.ignoreProgrammaticScroll,
    onFollowRevision: motion.onFollowRevision,
    onUserScroll: motion.onUserScroll,
  });
  usePresentedChatBoundary({
    root: viewport,
    active: visible && !positioning && reading.state?.complete === true,
    present: reading.present,
    revision: reading.revision,
  });
  const navigateToSource = useCallback(
    (workChatId: string, messageId?: string, publicationId?: string) =>
      navigate(
        mainConversationHref({
          ...conversationAddress(subject),
          workChatId,
          messageId,
          publicationId,
          defaultConversation: workChatId === defaultSource,
        }),
        {
          preventScrollReset: true,
          state: withChatPanelOwner(undefined, panelOwner),
        },
      ),
    [defaultSource, navigate, panelOwner, subject],
  );
  const openPublicRecord = useCallback(
    (replyId: string, defaultConversation: boolean) =>
      navigate(
        mainConversationHref({
          ...conversationAddress(subject),
          recordMessageId: replyId,
          defaultConversation,
        }),
        {
          preventScrollReset: true,
          state: withChatPanelOwner(undefined, panelOwner),
        },
      ),
    [navigate, panelOwner, subject],
  );
  const { markUnread } = reading;
  const markMessageUnread = useCallback(
    (messageId: string) => {
      void markUnread(messageId).catch(() => toast.error(t("reading.failed")));
    },
    [markUnread, t],
  );
  const deleteMessage = useCallback(
    (messageId: string, trigger: HTMLButtonElement) =>
      setDeletion({ messageId, trigger }),
    [],
  );
  const replyActions = useMemo(
    () => ({
      select: setReply,
      locate: (
        targetId: string,
        keyboardTrigger?: HTMLButtonElement,
        replyId?: string,
      ) => {
        if (!replyId) return;
        setReplyLocation((current) => ({
          replyId,
          targetId,
          keyboardTrigger,
          request: (current?.request ?? 0) + 1,
        }));
      },
    }),
    [],
  );
  const locatePublicMessage = (messageId: string) =>
    navigate(
      mainConversationHref({
        ...conversationAddress(subject),
        messageId,
      }),
      { preventScrollReset: true },
    );
  const removeFromHistory = async (messageId: string) => {
    const { queryKey } = options;
    const locationScope = located.options.queryKey.slice(0, -2);
    type History = NonNullable<typeof history.data>;
    const removeMessage = (data: History | undefined) =>
      data && !data.pages[0]?.accessDenied
        ? {
            ...data,
            pages: data.pages.map((page) => ({
              ...page,
              messages: page.messages?.filter(
                (message) => message.id !== messageId,
              ),
              pendingInputs: page.pendingInputs?.filter(
                (input) => input.id !== messageId,
              ),
            })),
          }
        : undefined;
    // 移除已确认，丢弃可能早于此次提交的历史快照，再按原游标对账。
    await Promise.all([
      client.cancelQueries({ queryKey, exact: true }),
      client.cancelQueries({ queryKey: locationScope }),
    ]);
    client.setQueryData(queryKey, removeMessage);
    client.setQueriesData<History>({ queryKey: locationScope }, removeMessage);
    setReply((current) =>
      current?.messageId === messageId ? undefined : current,
    );
    void client.invalidateQueries({ queryKey, exact: true });
    void client.invalidateQueries({ queryKey: locationScope });
  };
  const renderWork = (
    work: (typeof trailingWork)[number],
    continued: boolean,
    isActive = visible,
    questions?: PublicMessage["questions"],
  ) => (
    <MainConversationRequests
      key={`work:${work.workChatId}:${work.executionId}`}
      subject={subject}
      active={isActive}
      work={work}
      snapshot={requestSnapshots.get(work.workChatId ?? "")}
      continued={continued}
      requestedInteractionId={
        requestTarget?.workChatId === work.workChatId
          ? requestTarget?.requestId
          : undefined
      }
      settledQuestions={
        questions ??
        (work.inputMessageId
          ? byId.get(work.inputMessageId)?.questions
          : undefined)
      }
      openSource={(workChatId) =>
        navigateToSource(workChatId, work.inputMessageId)
      }
    />
  );
  // 保留请求卡的 DOM 和输入值，加载原交办所在旧页时只移动它的位置。
  const renderTimelineRow = (
    {
      row,
      timeDivider,
      continued,
      work,
      showWorkRecord,
    }: (typeof rows)[number],
    inTimeline: boolean,
    deferLayout = false,
  ) => {
    const rowVisible = inTimeline ? visible : publicRecordVisible;
    const rowId = row.id;
    const showTime = inTimeline && rowId && timeDivider;
    const avatarWork = inTimeline ? workByAvatar.get(row) : undefined;
    const delegations =
      inTimeline && rowId ? (sentDelegations.get(rowId) ?? []) : [];
    const receipts =
      inTimeline && rowId ? (partnerReplies?.get(rowId) ?? []) : [];
    if (row.role === "assignment" && rowId) {
      const workChatId = row.sourceChatId;
      if (subjectType === "waker" && !work && !row.questions?.length) return [];
      const teamSource =
        subjectType === "team" &&
        (!row.replyToMessageId || !sentDelegations.has(row.replyToMessageId))
          ? workChatId
          : undefined;
      return [
        <div key={`assignment:${rowId}`} data-message-id={rowId}>
          {teamSource && (
            <ChatTimelineMarker>
              <Button
                type="button"
                variant="link"
                size="sm"
                onClick={() => navigateToSource(teamSource, rowId)}
              >
                {t("openWorkRecord")}
              </Button>
            </ChatTimelineMarker>
          )}
          {(row.questions ?? []).map((question) => (
            <SettledChatQuestion
              key={question.elicitationId}
              question={question}
            />
          ))}
          {work && renderWork(work, false, rowVisible, row.questions)}
        </div>,
      ];
    }
    const divider = showTime && (
      <MainConversationTimeDivider
        key={`time:${rowId}`}
        date={showTime}
        messageId={rowId}
      />
    );
    if (row.role === "contextReset") {
      return [
        divider,
        <MainConversationRestartMarker key={row.id} row={row} />,
      ];
    }
    // Activity 管理公开消息行的可见生命周期，保留切换时未变更的行属性。
    const messageActive = inTimeline || publicRecordVisible;
    const partnerId = publicMessageProfileId(
      subject,
      row,
      inTimeline && continued,
    );
    const replyAuthorId = partnerReplyAuthorId(subject, row);
    const peerId = row.partnerWakerId ?? replyAuthorId;
    const marker = row.partnerMessageId && peerId && (
      <PartnerInboxMarker
        key={`inbox:${rowId}`}
        executing={runningPartnerMessages.has(row.id)}
        subject={subject}
        row={row}
        partner={profiles.get(peerId)}
      />
    );
    if (row.role === "partnerSent" && rowId)
      return [
        divider,
        <div key={`message:${rowId}`} data-message-id={rowId}>
          {marker}
        </div>,
      ];
    const fileScope = row.sourceChatId
      ? fileScopes.get(row.sourceChatId)
      : undefined;
    return [
      divider,
      marker,
      <PublicConversationMessage
        key={`message:${row.id}`}
        subject={subject}
        row={row}
        partner={
          partnerId
            ? (profiles.get(partnerId) ??
              (row === onboardingNotice
                ? onboarding?.variables?.appearance
                : undefined))
            : undefined
        }
        replyAuthor={replyAuthorId ? profiles.get(replyAuthorId) : undefined}
        sourceScope={fileScope?.hasError ? undefined : fileScope?.scope}
        inTimeline={inTimeline}
        continued={inTimeline && continued}
        quoted={
          row.replyToMessageId ? byId.get(row.replyToMessageId) : undefined
        }
        quoteFeedback={
          inTimeline && row.id === replyLocation?.replyId ? feedback : undefined
        }
        active={messageActive}
        deferLayout={deferLayout}
        select={inTimeline ? setReply : undefined}
        navigateToSource={navigateToSource}
        openRecord={inTimeline && rowId ? openPublicRecord : undefined}
        avatarActivity={
          avatarWork
            ? (mainConversationWorkRequest(avatarWork) ?? "working")
            : inTimeline &&
                (waitingByAvatar.has(row) || row === onboardingNotice)
              ? "working"
              : undefined
        }
        showWorkRecord={showWorkRecord}
        sourceBusy={activeWorkSources.has(row.sourceChatId)}
        onMarkUnread={
          inTimeline && reading.state?.complete ? markMessageUnread : undefined
        }
        onDelete={inTimeline ? deleteMessage : undefined}
        openLink={workspaceBindings.openBrowserLink}
        openFile={workspaceBindings.openAttachmentFile}
        openCodeReference={workspaceBindings.openCodeReference}
      />,
      delegations.length > 0 && (
        <MainConversationDelegations
          key={`delegations:${row.id}`}
          entries={delegations}
          partners={delegationPartners}
          subject={subject}
          active={visible}
        />
      ),
      ...receipts.map(({ id, content }) => (
        <Fragment key={id}>{content}</Fragment>
      )),
      ...(row.questions ?? []).map((question) => (
        <SettledChatQuestion
          key={`question:${row.id}:${question.elicitationId}`}
          question={question}
        />
      )),
      work &&
        renderWork(work, row.role === "assistant", rowVisible, row.questions),
    ];
  };
  const showNavigation =
    visible && !independent && !conversationAccessDenied && !positioning;
  const navigationTurns = useMemo(() => {
    if (!showNavigation) return [];
    const turns = new Map<string, ChatTurn>();
    for (const { row, replyTo } of rows) {
      if (!row.id) continue;
      if (row.role === "user") {
        turns.set(row.id, { id: row.id, user: publicMessageContent(row) });
      } else if (row.role === "assistant" && replyTo && row.content) {
        // 团队并行交办可以乱序回件，按分组已核对的输入身份关联预览。
        const turn = turns.get(replyTo);
        if (turn) turn.assistant ??= row.content;
      }
    }
    return Array.from(turns.values());
  }, [showNavigation, rows]);
  const waits = visible
    ? rows.filter(({ awaitingReply }) => awaitingReply)
    : [];
  const timelineEvents: ChatTimelineEvent[] =
    visible && subjectType === "team"
      ? mainConversationQuestionEvents(timelinePages, messages).map(
          ({ question, ...event }) => ({
            ...event,
            content: (
              <MainConversationQuestion
                key={event.id}
                subject={subject}
                question={question}
                snapshot={requestSnapshots.get(question.workChatId ?? "")}
                active={visible}
                openSource={(workChatId) =>
                  navigateToSource(workChatId, question.inputMessageId)
                }
              />
            ),
          }),
        )
      : [];
  const timelineTail = [
    ...trailingWork.map((work) => renderWork(work, false)),
    visible && !conversationAccessDenied && subjectType === "waker" && (
      <MainConversationAutomaticApprovals
        key={`automatic-approvals:${subjectId}`}
        wakerId={subjectId}
        mainSourceIds={activeWorkSources}
      />
    ),
    <MainConversationAnswerTail
      key="answer-previews"
      previews={answerPreviews}
      tailAvatar={independent ? undefined : tailAvatar}
      subject={subject}
      conversationId={conversationId}
      active={visible}
      activeWork={activeWork}
      committed={committedById}
      waits={waits}
      waitingForPartner={Boolean(pendingPartners?.length)}
      profiles={profiles}
      openFile={workspaceBindings.openAttachmentFile}
      openSource={navigateToSource}
    />,
    ...(visible ? trailingWaits : []).map((work) => (
      <MainConversationWait
        key={`reply-wait:${work.inputMessageId}`}
        subject={subject}
        work={work}
        openSource={(workChatId) =>
          navigateToSource(workChatId, work.inputMessageId)
        }
      />
    )),
  ];
  // 消息区单独暂停，保留定位和阅读所需的节点，工作台原生内容沿用其挂载周期。
  const publicTimeline = openedPublic && (
    <Activity mode={visible ? "visible" : "hidden"}>
      <OrdinaryConversation
        enabled={independent}
        teamId={subjectId}
        conversationId={selectedId}
      >
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <div
            ref={setViewportNode}
            onScroll={scrolling.onScroll}
            onWheel={positioning ? undefined : scrolling.onWheel}
            data-chat-scroll-viewport
            className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          >
            <div
              data-chat-message-column
              data-main-conversation={!independent || undefined}
              className={`mx-auto grid w-full grid-cols-1 gap-2 overflow-y-clip py-4 ${chatContentColumnClassName}`}
            >
              {history.isPending && !onboardingStarting && (
                <ChatHistoryLoadingState unframed={independent} />
              )}
              {!replyLocation && feedback}
              {visible && onboardingStartError && (
                <p className="type-body text-destructive px-6" role="alert">
                  {onboardingStartError}
                </p>
              )}
              {subjectType === "waker" && !conversationAccessDenied && (
                <MainConversationOnboarding
                  wakerId={subjectId}
                  attempt={onboarding}
                  showStartup={onboardingStarting && !onboardingNotice}
                  canStart={Boolean(
                    conversationId &&
                    !onboardingStarting &&
                    (!defaultSource ||
                      onboarding?.data?.startError ||
                      onboarding?.error) &&
                    !activeWork?.length &&
                    !pendingInputs?.some(({ failureCode }) => !failureCode) &&
                    !pendingMainInputs?.size,
                  )}
                />
              )}
              {historyError &&
                (conversationAccessDenied || !history.isFetchNextPageError) &&
                (history.data && !conversationAccessDenied ? (
                  <QueryRefreshError
                    error={historyError}
                    pending={history.isFetching}
                    onRetry={() => void history.refetch()}
                  />
                ) : (
                  <QueryState
                    error={historyError}
                    onRetry={() => void history.refetch()}
                  />
                ))}
              {earlier.hasNextPage && (
                <div className="flex justify-center">
                  <ChatEarlierMessagesButton
                    loading={
                      scrolling.loadingEarlier || earlier.isFetchingNextPage
                    }
                    disabled={positioning}
                    onLoad={() => void scrolling.loadEarlier()}
                  />
                </div>
              )}
              {visible && tickets.loadError && (
                <div className="px-6">
                  <WorkTicketLoadError {...tickets.loadError} />
                </div>
              )}
              {scrolling.error && !positioning && !feedback ? (
                <QueryRefreshError
                  error={scrolling.error}
                  pending={earlier.isFetchingNextPage}
                  onRetry={() => void scrolling.loadEarlier()}
                />
              ) : null}
              {!conversationAccessDenied && (
                <ChatMessageReplyActions value={replyActions}>
                  <MainConversationTimeline
                    visible={visible}
                    rows={rows}
                    events={timelineEvents}
                    gapBeforeId={located.gapBeforeId}
                    gap={
                      located.gapBeforeId && (
                        <div
                          key="main-conversation-gap"
                          className="flex flex-col items-center"
                        >
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={located.query.isFetching}
                            onClick={() =>
                              void located.query.fetchPreviousPage({
                                cancelRefetch: false,
                              })
                            }
                          >
                            {t("loadBetweenMessages")}
                          </Button>
                          {located.query.isFetchPreviousPageError && (
                            <QueryRefreshError
                              error={located.query.error}
                              pending={located.query.isFetchingPreviousPage}
                              onRetry={() =>
                                void located.query.fetchPreviousPage({
                                  cancelRefetch: false,
                                })
                              }
                            />
                          )}
                        </div>
                      )
                    }
                    renderRow={(row, deferLayout) =>
                      renderTimelineRow(row, true, deferLayout)
                    }
                    tail={timelineTail}
                  />
                </ChatMessageReplyActions>
              )}
            </div>
          </div>
          {navigationTurns.length > 1 && (
            <TurnNavigator
              key={scope}
              viewportRef={viewport}
              turns={navigationTurns}
            />
          )}
          {visible && deletion && (
            <MainConversationDeleteMessage
              subject={subject}
              messageId={deletion.messageId}
              trigger={deletion.trigger}
              close={() => setDeletion(undefined)}
              onDeleted={removeFromHistory}
            />
          )}
        </div>
      </OrdinaryConversation>
    </Activity>
  );
  const content = (
    <div className="relative flex h-full min-h-0 flex-col">
      <MainQuestionContext value={!independent}>
        {publicTimeline}
      </MainQuestionContext>
      {openedDefault && (
        <MainConversationDefault
          subject={subject}
          record={recordReply}
          request={defaultRequest ? requestedWork : undefined}
          active={defaultActive && !conversationAccessDenied}
          onOpenWork={navigateToSource}
          onOpenLink={workspaceBindings.openBrowserLink}
          onOpenFile={workspaceBindings.openAttachmentFile}
          onOpenCodeReference={workspaceBindings.openCodeReference}
        />
      )}
      {recordId &&
        !defaultActive &&
        !conversationAccessDenied &&
        (recordUnavailable ? (
          <ResourceUnavailable
            title={t("sourceUnavailableTitle")}
            description={t("sourceUnavailableDescription")}
            action={
              <Button asChild variant="secondary">
                <Link
                  replace
                  preventScrollReset
                  to={mainConversationHref(conversationAddress(subject))}
                >
                  {t("returnToMain")}
                </Link>
              </Button>
            }
          />
        ) : (
          <section
            aria-label={t("workRecordTitle")}
            className="flex min-h-0 flex-1 flex-col"
          >
            <div
              ref={recordViewportWithFade}
              onScroll={scrolling.onScroll}
              onWheel={positioning ? undefined : scrolling.onWheel}
              data-chat-scroll-viewport
              className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
            >
              <div
                data-chat-message-column
                className={`mx-auto grid w-full grid-cols-1 gap-2 py-4 ${chatContentColumnClassName}`}
              >
                {history.isPending && <ChatHistoryLoadingState />}
                {history.isError &&
                  !history.isFetchNextPageError &&
                  (history.data && !conversationAccessDenied ? (
                    <QueryRefreshError
                      error={history.error}
                      pending={history.isFetching}
                      onRetry={() => void history.refetch()}
                    />
                  ) : (
                    <QueryState
                      error={history.error}
                      onRetry={() => void history.refetch()}
                    />
                  ))}
                {!recordReply && earlier.hasNextPage && (
                  <div className="flex justify-center">
                    <ChatEarlierMessagesButton
                      loading={
                        scrolling.loadingEarlier || earlier.isFetchingNextPage
                      }
                      disabled={positioning}
                      onLoad={() => void scrolling.loadEarlier()}
                    />
                  </div>
                )}
                <ChatMessageReplyActions
                  value={{ locate: locatePublicMessage }}
                >
                  {recordRows.flatMap((row) => renderTimelineRow(row, false))}
                  {feedback}
                </ChatMessageReplyActions>
              </div>
            </div>
          </section>
        ))}
      {openedPublic && !conversationAccessDenied && (
        <Activity mode={visible ? "visible" : "hidden"}>
          <MainConversationComposer
            subject={subject}
            conversationId={conversationId}
            queuedMessages={queuedMessages}
            onManageProjects={
              subject.subjectType === "team"
                ? () => selectSettingsSection("projects")
                : undefined
            }
            reply={reply}
            replyHasTicket={Boolean(replyTicket)}
            replySourceId={replySourceId}
            setReply={setReply}
            executionFailure={
              latestAcceptedInput?.failureCode
                ? {
                    id: `main-conversation:${latestAcceptedInput.id}`,
                    role: "user",
                    status: "failed",
                    errorCode: latestAcceptedInput.failureCode,
                    createdAt: latestAcceptedInput.createdAt,
                  }
                : undefined
            }
            active={visible}
            ready
          />
        </Activity>
      )}
      {openSourceId && (
        <div className="flex min-h-0 flex-1 flex-col">
          <MainConversationSource
            key={JSON.stringify([openSourceId, sourcePublicationId])}
            subject={subject}
            conversationId={conversationId}
            workChatId={openSourceId}
            tabId={workTabId}
            pendingInputs={pendingInputs}
            publicMessageId={sourcePublicId}
            sourceWakerId={
              sourceRow?.sourceChatId === source
                ? sourceRow?.sourceWakerId
                : undefined
            }
            readOnlyPublicationId={sourcePublicationId}
            executionId={sourceExecutionId}
            requestedInteractionId={
              defaultRequestSource ? requestedWork?.requestId : undefined
            }
            onLegacySource={setLegacySourceId}
            active={active}
            onOpenLink={workspaceBindings.openBrowserLink}
            onOpenFile={workspaceBindings.openAttachmentFile}
            onOpenCodeReference={workspaceBindings.openCodeReference}
            onOpenFileChange={workspaceBindings.openExecutionFileChange}
            codeReferenceRequest={codeReferenceRequest}
          />
        </div>
      )}
    </div>
  );
  return (
    <>
      {tabId && conversationTitle ? (
        <ConversationTabTitle tabId={tabId} title={conversationTitle} />
      ) : null}
      <ChatWorkspaceSurface
        {...surface}
        active={active}
        activeRightPanel={
          conversationAccessDenied ? undefined : surface.activeRightPanel
        }
        adapter={{ ...adapter, content }}
        showSummary={viewingRecord}
        requestedSettingsSection={settingsSection}
        settingsTab={
          !viewingRecord && !conversationAccessDenied
            ? {
                contentId: "main-conversation-settings",
                title: t(
                  subject.subjectType === "team"
                    ? "teamSettings"
                    : "partnerSettings",
                ),
                icon: Settings,
                content: (settingsActive) => (
                  <MainConversationSettingsContent
                    active={settingsActive}
                    subject={subject}
                    section={settingsSection}
                    onSectionChange={selectSettingsSection}
                    renderPartnerSettings={renderPartnerSettings}
                    historySnapshot={
                      latestHistory?.historyVersion === undefined
                        ? undefined
                        : {
                            version: latestHistory.historyVersion,
                            canCompact: latestHistory.canCompactHistory,
                            defaultSourceId:
                              latestHistory.historyDefaultSourceId,
                            hasHistory: Boolean(
                              latestHistory.defaultSource ||
                              latestHistory.messages?.length ||
                              latestHistory.pendingInputs?.length,
                            ),
                          }
                    }
                    historyBusy={Boolean(
                      activeWork?.length ||
                      latestHistory?.pendingInputs?.some(
                        (input) => !input.failureCode,
                      ),
                    )}
                  />
                ),
              }
            : undefined
        }
      />
    </>
  );
}

// 外层 Activity 保留公开时间线节点和滚动位置；隐藏期间不重新生成这些节点。
const MainConversationTimeline = memo(
  function MainConversationTimeline({
    rows,
    events,
    gapBeforeId,
    gap,
    renderRow,
    tail,
  }: {
    visible: boolean;
    rows: ReturnType<typeof mainConversationMessageGroups>["rows"];
    events: ChatTimelineEvent[];
    gapBeforeId?: string;
    gap?: ReactNode;
    renderRow: (
      row: ReturnType<typeof mainConversationMessageGroups>["rows"][number],
      deferLayout: boolean,
    ) => ReactNode[];
    tail: ReactNode[];
  }) {
    // 首次只取 50 条。即使尚未翻页，也让浏览器跳过视口外的历史布局；
    // 最新几条保持正常布局，保证贴底、续写和相邻操作立即定位。
    const deferredRows = rows.length - 6;
    const before = new Map<string | undefined, ReactNode[]>();
    const after = new Map<string, ReactNode[]>();
    for (const event of events) {
      if (event.afterMessageId) {
        const entries = after.get(event.afterMessageId) ?? [];
        entries.push(event.content);
        after.set(event.afterMessageId, entries);
      } else {
        const entries = before.get(event.beforeMessageId) ?? [];
        entries.push(event.content);
        before.set(event.beforeMessageId, entries);
      }
    }
    return [
      ...rows.flatMap((row, index) => {
        const afterGap = gapBeforeId && row.row.id === gapBeforeId;
        return [
          ...(afterGap ? [gap] : []),
          ...(row.row.id ? (before.get(row.row.id) ?? []) : []),
          ...renderRow(row, index < deferredRows),
          ...(row.row.id ? (after.get(row.row.id) ?? []) : []),
        ];
      }),
      ...(before.get(undefined) ?? []),
      ...tail,
    ];
  },
  (_previous, next) => !next.visible,
);
