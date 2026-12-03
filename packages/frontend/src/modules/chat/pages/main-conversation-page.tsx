import { useOptionalAppSceneWorkspace } from "@/shared/workspace/app-scene-workspace";
import {
  useInfiniteQuery,
  useQueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  Activity,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Settings } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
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
  teamConversationTabId,
} from "@/shared/lib/main-conversation-navigation";
import {
  useMainConversationReading,
  usePresentedChatBoundary,
  useVisibleScene,
} from "@/shared/api/chat-reading";
import { ApiError } from "@/shared/api/errors";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { Button } from "@/shared/ui/button";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import { toast } from "@/shared/ui/sonner";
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
import {
  useMainConversationDelegations,
  useWorkTicketActivity,
} from "../api/work-ticket-activity";
import {
  MainConversationDelegations,
  useDelegationPartners,
} from "../components/main-conversation-delegations";
import { useWorkTickets, type WorkTicketOrigin } from "../api/work-tickets";
import { ChatHistoryLoadingState } from "../components/chat-history-loading-state";
import { useChatMessageLocator } from "../components/chat-message-locator";
import { ChatMessageReplyActions } from "../components/chat-message-reply";
import { SettledChatQuestion } from "../components/chat-timeline-interactions";
import { ChatWorkspaceSurface } from "../components/chat-workspace-surface";
import {
  MainConversationTimeDivider,
  PublicConversationMessage,
} from "../components/main-conversation-message";
import { MainConversationDeleteMessage } from "../components/main-conversation-delete-message";
import { MainConversationDefault } from "../components/main-conversation-default";
import { MainConversationSource } from "../components/main-conversation-source";
import { MainConversationSettingsContent } from "../components/main-conversation-settings";
import { MainConversationRequests } from "../components/main-conversation-requests";
import { MainConversationWait } from "../components/main-conversation-wait";
import { WorkTicketLoadError } from "../components/work-ticket-load-error";
import { chatContentColumnClassName } from "../components/chat-layout";
import { MainConversationComposer } from "../components/main-conversation-composer";
import { useChatViewportScroll } from "../components/use-chat-viewport-scroll";
import { useChatHistoryScroll } from "../components/use-chat-history-scroll";
import { useMainConversationMotion } from "../components/use-main-conversation-motion";
import { mainConversationMessageGroups } from "../model/main-conversation-message-group";
import {
  pendingMainConversationMessage,
  useMainConversationSubmissions,
} from "../model/main-conversation-submission";
import type { ChatReplyReference } from "../runtime/chat-projection";
import { useMainConversationWorkspace } from "./use-main-conversation-workspace";

type MainAnswerPreview = {
  id: string;
  conversationId: string;
  workChatId: string;
  executionId: string;
  inputMessageId: string;
  content: string;
};

export function MainConversationPage() {
  const address = mainConversationAddress(useLocation().pathname);
  if (!address) return <Navigate to="/chat" replace />;
  const subject = conversationSubject(address);
  return (
    <Conversation key={conversationKeyParts(subject).join(":")} {...subject} />
  );
}

function Conversation({
  subjectType,
  subjectId,
  conversationId: selectedId,
}: ConversationSubject) {
  const { t } = useTranslation("chat");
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
  const [openedDefault, setOpenedDefault] = useState(false);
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
  const viewport = useRef<HTMLDivElement>(null);
  const recordViewport = useRef<HTMLDivElement>(null);
  const activeViewport = recordId ? recordViewport : viewport;
  const options = useMemo(() => mainConversationOptions(subject), [subject]);
  const history = useInfiniteQuery({
    ...options,
    enabled: active,
    retry: false,
  });
  const conversationAccessDenied = conversationAccessError(
    history.data?.pages[0],
    history.error,
  );
  const historyError = conversationAccessDenied ?? history.error;
  if (conversationAccessDenied && reply) setReply(undefined);
  if (conversationAccessDenied && deletion) setDeletion(undefined);
  const appScenes = useOptionalAppSceneWorkspace();
  const tabId = selectedId ? teamConversationTabId(selectedId) : undefined;
  const tabLabel = appScenes?.snapshot.tabs.find(
    (tab) => tab.id === tabId,
  )?.label;
  const conversationTitle = history.data?.pages[0]?.title?.trim();
  useLayoutEffect(() => {
    if (
      appScenes &&
      tabId &&
      tabLabel !== undefined &&
      conversationTitle &&
      tabLabel !== conversationTitle
    )
      appScenes.dispatch({ type: "rename", tabId, label: conversationTitle });
  }, [appScenes, tabId, tabLabel, conversationTitle]);
  const latestHistory = history.data?.pages[0];
  const activeWork = latestHistory?.activeWork;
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
  const [answerPreviews, setAnswerPreviews] = useState<
    ReadonlyMap<string, MainAnswerPreview>
  >(() => new Map());
  const canPreview = visible && !conversationAccessDenied;
  if (!visible && replyLocation) setReplyLocation(undefined);
  const activeWorkSources = new Set(activeWork?.map((work) => work.workChatId));
  const { messages: committed, byId: committedById } = useMemo(() => {
    const byId = new Map<PublicMessage["id"], PublicMessage>();
    for (const page of history.data?.pages.toReversed() ?? []) {
      for (const row of page.messages ?? []) byId.set(row.id, row);
    }
    return { messages: [...byId.values()], byId };
  }, [history.data]);
  const conversationId = history.data?.pages[0]?.id;
  const pendingInputs = history.data?.pages[0]?.pendingInputs;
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
    sourceRow?.role === "assistant" &&
    sourceRow.sourceChatId === source
      ? sourceRow.forkExecutionId
      : undefined;
  const recordRow = recordId ? committedById.get(recordId) : undefined;
  const recordReply =
    recordRow?.role === "assistant" && !recordRow.sourceChatId
      ? recordRow
      : undefined;
  const invalidRecord = Boolean(recordRow && !recordReply);
  const isDefaultRecord = Boolean(
    recordReply?.replyToMessageId &&
    !recordReply.originalWork &&
    !recordReply.workflowRun &&
    !conversationAccessDenied,
  );
  const defaultActive =
    (active && directDefault) ||
    (recordVisible && isDefaultRecord) ||
    (active && defaultRequest && !defaultRequestSource);
  if (defaultActive && !openedDefault) setOpenedDefault(true);
  const publicRecordVisible = recordVisible && !defaultActive;
  const ticketOrigin: WorkTicketOrigin | undefined = conversationId
    ? { originKind: "main", originId: conversationId }
    : undefined;
  const tickets = useWorkTickets(
    ticketOrigin,
    visible
      ? (history.data?.pages.map((page) =>
          (page.messages ?? []).flatMap(({ id }) => (id ? [id] : [])),
        ) ?? [])
      : [],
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
  const { messages, pendingMainInputs } = useMainConversationSubmissions(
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
  const { rows, trailingWork } = useMemo(() => {
    const awaitingReply = new Set(pendingMainInputs);
    for (const input of pendingInputs ?? []) {
      if (
        input.id &&
        !input.failureCode &&
        (input.fromMain || !input.workChatId)
      )
        awaitingReply.add(input.id);
    }
    return mainConversationMessageGroups(messages, activeWork, awaitingReply);
  }, [messages, activeWork, pendingMainInputs, pendingInputs]);
  const recordRows = rows.filter(
    ({ row }) => row.id && row.id === recordReply?.id,
  );
  const latestAcceptedInput = rows.reduce<PublicMessage | undefined>(
    (latest, { row }) => {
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
    },
    undefined,
  );
  const workQueryKeys = source
    ? [sourceHistoryOptions(subject, source, sourcePublicationId).queryKey]
    : (visible ? (activeWork ?? []) : []).flatMap((work) =>
        work?.workChatId && (work.waitingApproval || work.waitingElicitation)
          ? [sourceScopeOptions(subject, work.workChatId).queryKey]
          : [],
      );
  const scope = conversationKeyParts(subject).join(":");
  const resultMessageId = visible
    ? params.get("message") || undefined
    : undefined;
  const requestTarget =
    visible && (!findDefaultWork || !defaultHistory.isPending)
      ? requestedWork
      : undefined;
  const locationTargetId = recordId
    ? invalidRecord || defaultActive
      ? undefined
      : recordId
    : (replyLocation?.targetId ?? resultMessageId);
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
    hasMore: history.hasNextPage,
    enabled: visible || publicRecordVisible,
    load: async (signal) => {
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
  const { feedback, positioning } = useChatMessageLocator({
    viewport: activeViewport,
    active:
      (visible || (publicRecordVisible && !conversationAccessDenied)) &&
      !history.isPending,
    routeKey: locationKey,
    messageId: locationTargetId,
    requestedInteractionId: requestTarget?.requestId,
    requestedInteractionScope: requestTarget?.workChatId,
    cancelReplyLocation: replyLocation
      ? () => setReplyLocation(undefined)
      : undefined,
    keyboardReplyTrigger: replyLocation?.keyboardTrigger,
    hasEarlierMessages: history.hasNextPage,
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
  const focusedReply = useRef<{ targetId: string; positioning: boolean }>(null);
  useLayoutEffect(() => {
    focusedReply.current =
      (visible || publicRecordVisible) && locationTargetId
        ? { targetId: locationTargetId, positioning }
        : null;
    return () => {
      focusedReply.current = null;
    };
  }, [positioning, locationTargetId, visible, publicRecordVisible]);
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
  const read = useCallback(
    (queryKey: QueryKey) =>
      queryKey[0] === options.queryKey[0]
        ? refreshMainConversationHistory(client, options, visibleTarget)
        : client.refetchQueries(
            { queryKey, exact: true, type: "active" },
            { cancelRefetch: false },
          ),
    [client, options, visibleTarget],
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
      options.queryKey,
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
        const preview = answer as MainAnswerPreview;
        setAnswerPreviews((current) => {
          const activeExecutions = new Set(
            activeWork?.map((work) => work.executionId),
          );
          const next = new Map(
            [...current].filter(([id]) => activeExecutions.has(id)),
          );
          next.set(preview.executionId, preview);
          return next;
        });
      }
    },
    read,
  });
  const activity = useWorkTicketActivity(
    subject.subjectType,
    subject.subjectId,
    active && Boolean(source && !sourcePublicationId),
    { conversationId: subject.conversationId },
  );
  const sentDelegations = useMainConversationDelegations(
    subject,
    (visible ? history.data?.pages : undefined) ?? [],
    visible,
  );
  const sourceDelegation =
    source && !sourcePublicationId
      ? activity.data?.find(
          (row) => row.parentTicketId && row.workChatId === source,
        )
      : undefined;
  const delegationPartners = useDelegationPartners(
    visible && sentDelegations.size > 0,
  );
  useChatViewportScroll({
    scope,
    viewport,
    revision: messages,
    enabled: visible && !positioning,
    followInitially: !locationTargetId && !requestTarget,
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
        }),
        { preventScrollReset: true },
      ),
    [navigate, subject],
  );
  const openPublicRecord = useCallback(
    (replyId: string) =>
      navigate(
        mainConversationHref({
          ...conversationAddress(subject),
          recordMessageId: replyId,
        }),
        { preventScrollReset: true },
      ),
    [navigate, subject],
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
    // 移除已确认，丢弃可能早于此次提交的历史快照，再按原游标对账。
    await client.cancelQueries({ queryKey, exact: true });
    client.setQueryData(queryKey, (history) =>
      history && !history.pages[0]?.accessDenied
        ? {
            ...history,
            pages: history.pages.map((page) => ({
              ...page,
              messages: page.messages?.filter(
                (message) => message.id !== messageId,
              ),
              pendingInputs: page.pendingInputs?.filter(
                (input) => input.id !== messageId,
              ),
            })),
          }
        : undefined,
    );
    setReply((current) =>
      current?.messageId === messageId ? undefined : current,
    );
    void client.invalidateQueries({ queryKey, exact: true });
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
    const ticket =
      inTimeline && rowId ? tickets.byMessage.get(rowId) : undefined;
    const delegations =
      inTimeline && rowId ? (sentDelegations.get(rowId) ?? []) : [];
    // Activity 管理公开消息行的可见生命周期，保留切换时未变更的行属性。
    const messageActive = inTimeline || publicRecordVisible;
    return [
      showTime && (
        <MainConversationTimeDivider
          key={`time:${rowId}`}
          date={showTime}
          messageId={rowId}
        />
      ),
      <PublicConversationMessage
        key={`message:${row.id}`}
        subject={subject}
        row={row}
        inTimeline={inTimeline}
        continued={continued && !showTime}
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
        showWorkRecord={
          showWorkRecord || Boolean(ticket && ticket.id === row.id)
        }
        sourceBusy={activeWorkSources.has(row.sourceChatId)}
        defaultSource={Boolean(
          defaultSource && row.sourceChatId === defaultSource,
        )}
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
  const wait = visible
    ? rows.findLast(({ awaitingReply }) => awaitingReply)
    : undefined;
  const previews =
    (canPreview &&
      activeWork?.flatMap((work) => {
        const answer = work.executionId
          ? answerPreviews.get(work.executionId)
          : undefined;
        const input = answer && committedById.get(answer.inputMessageId);
        if (
          !answer ||
          answer.conversationId !== conversationId ||
          committedById.has(answer.id) ||
          input?.role !== "user" ||
          input.sourceChatId !== work.workChatId ||
          answer.workChatId !== work.workChatId ||
          work.inputMessageId !== answer.inputMessageId ||
          work.defaultConversation
        ) {
          return [];
        }
        return [{ answer, work }];
      })) ||
    [];
  const timelineTail = [
    ...trailingWork.map((work) => renderWork(work, false)),
    ...previews.map(({ answer, work }) => (
      <PublicConversationMessage
        key={answer.id}
        subject={subject}
        row={{
          id: answer.id,
          role: "assistant",
          content: answer.content,
          sourceChatId: answer.workChatId,
          sourceWakerId: work.sourceWakerId,
        }}
        active={visible}
        preview
        openFile={workspaceBindings.openAttachmentFile}
      />
    )),
    wait &&
      !previews.some(({ answer }) => answer.inputMessageId === wait.row.id) && (
        <MainConversationWait
          key="reply-wait"
          subject={subject}
          work={wait.waitingWork}
          memberWakerId={wait.row.memberWakerId}
          openSource={(workChatId) => navigateToSource(workChatId, wait.row.id)}
        />
      ),
  ];
  // 消息区单独暂停，保留定位和阅读所需的节点，工作台原生内容沿用其挂载周期。
  const publicTimeline = (
    <Activity mode={visible ? "visible" : "hidden"}>
      <div className="flex min-h-0 flex-1 flex-col">
        <div
          ref={viewport}
          onScroll={scrolling.onScroll}
          data-chat-scroll-viewport
          className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
        >
          <div
            data-chat-message-column
            className={`mx-auto grid w-full gap-2 overflow-y-clip py-4 ${chatContentColumnClassName}`}
          >
            {history.isPending && <ChatHistoryLoadingState />}
            {!replyLocation && feedback}
            {visible && onboardingStartError && (
              <p className="type-body text-destructive px-6" role="alert">
                {onboardingStartError}
              </p>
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
            {history.hasNextPage && (
              <div className="flex justify-center">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={history.isFetchingNextPage || positioning}
                  onClick={() => void scrolling.loadEarlier()}
                >
                  {t("chat:loadEarlierMessages")}
                </Button>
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
                pending={history.isFetchingNextPage}
                onRetry={() => void scrolling.loadEarlier()}
              />
            ) : null}
            {!conversationAccessDenied && (
              <ChatMessageReplyActions value={replyActions}>
                <MainConversationTimeline
                  rows={rows}
                  renderRow={(row, deferLayout) =>
                    renderTimelineRow(row, true, deferLayout)
                  }
                  tail={timelineTail}
                />
              </ChatMessageReplyActions>
            )}
          </div>
        </div>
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
    </Activity>
  );
  const content = (
    <div className="relative flex h-full min-h-0 flex-col">
      {publicTimeline}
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
      {recordId && !defaultActive && !conversationAccessDenied && (
        <section
          aria-label={t("workRecordTitle")}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div
            ref={recordViewport}
            onScroll={scrolling.onScroll}
            data-chat-scroll-viewport
            className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          >
            <div
              data-chat-message-column
              className={`mx-auto grid w-full gap-2 py-4 ${chatContentColumnClassName}`}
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
              {!recordReply && history.hasNextPage && (
                <div className="flex justify-center">
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={history.isFetchingNextPage || positioning}
                    onClick={() => void scrolling.loadEarlier()}
                  >
                    {t("chat:loadEarlierMessages")}
                  </Button>
                </div>
              )}
              {!conversationAccessDenied &&
                (invalidRecord ? (
                  <p
                    role="status"
                    className="type-ui text-content-muted px-6 py-2"
                  >
                    {t("replyUnavailable")}
                  </p>
                ) : (
                  <ChatMessageReplyActions
                    value={{ locate: locatePublicMessage }}
                  >
                    {recordRows.flatMap((row) => renderTimelineRow(row, false))}
                    {feedback}
                  </ChatMessageReplyActions>
                ))}
            </div>
          </div>
        </section>
      )}
      {!conversationAccessDenied && (
        <div hidden={viewingRecord}>
          <MainConversationComposer
            subject={subject}
            conversationId={conversationId}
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
        </div>
      )}
      {openSourceId && (
        <div className="flex min-h-0 flex-1 flex-col">
          <MainConversationSource
            key={JSON.stringify([openSourceId, sourcePublicationId])}
            subject={subject}
            conversationId={conversationId}
            workChatId={openSourceId}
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
            delegation={sourceDelegation}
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
                          defaultSourceId: latestHistory.historyDefaultSourceId,
                          hasDefaultSource: Boolean(
                            latestHistory.defaultSource,
                          ),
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
  );
}

function MainConversationTimeline({
  rows,
  renderRow,
  tail,
}: {
  rows: ReturnType<typeof mainConversationMessageGroups>["rows"];
  renderRow: (
    row: ReturnType<typeof mainConversationMessageGroups>["rows"][number],
    deferLayout: boolean,
  ) => ReactNode[];
  tail: ReactNode[];
}) {
  // 离屏历史保留定位所需的 DOM 和已测高度，最新窗口照常布局。
  const deferredRows = rows.length > 100 ? rows.length - 50 : 0;
  return [
    ...rows.flatMap((row, index) => renderRow(row, index < deferredRows)),
    ...tail,
  ];
}
