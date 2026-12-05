import {
  infiniteQueryOptions,
  notifyManager,
  queryOptions,
  replaceEqualDeep,
  type InfiniteData,
  type Query,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  getMainConversation,
  getMainConversationSource,
} from "@/shared/api/generated/sdk.gen";
import type {
  GetMainConversationData,
  GetMainConversationResponse,
  GetMainConversationSourceResponse,
} from "@/shared/api/generated/types.gen";
import { ApiError } from "@/shared/api/errors";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import {
  conversationKeyParts,
  conversationRequest,
  type ConversationSubject,
} from "@/shared/lib/main-conversation-navigation";

export type { ConversationSubject };
export type PublicMessage = NonNullable<
  GetMainConversationResponse["messages"]
>[number];
export type PendingMainConversationInput = NonNullable<
  GetMainConversationResponse["pendingInputs"]
>[number];
export type SourceInputTrigger = NonNullable<
  GetMainConversationSourceResponse["inputTriggers"]
>[number];

const historyReadTimeoutMs = 30_000;

type ConversationAccess = {
  accessDenied?: ApiError;
  authority?: { readOrder: number; revokedAt: number };
};
type MainConversationPage = GetMainConversationResponse & ConversationAccess;
type SourceHistoryPage = GetMainConversationSourceResponse & ConversationAccess;
type SourceScope = NonNullable<SourceHistoryPage["chat"]> & ConversationAccess;

export function conversationAccessError(
  snapshot: ConversationAccess | undefined,
  error?: unknown,
) {
  if (snapshot?.accessDenied) return snapshot.accessDenied;
  if (
    error instanceof ApiError &&
    (error.code === "ChatNotFound" ||
      error.status === 401 ||
      error.status === 403 ||
      error.status === 404)
  )
    return error;
}

let readOrder = 0;
// 这里只标记实际 Query 的在途读取，成功和拒绝事实仍由其快照持有。
const activeReads = new WeakMap<Query, number>();

type ConversationQueryData =
  ConversationAccess | InfiniteData<ConversationAccess>;

function cachedConversationAccess(client: QueryClient, queryKey: QueryKey) {
  const data = client.getQueryData<ConversationQueryData>(queryKey);
  return data && "pages" in data ? data.pages : data ? [data] : [];
}

export function conversationRevokedAt(
  snapshot: ConversationAccess | undefined,
) {
  return snapshot?.authority?.revokedAt ?? 0;
}

/** 已发命令只在原授权周期内补写最近的权威窗口。 */
export function captureConversationCommand(
  client: QueryClient,
  queryKey: QueryKey,
) {
  const [head] = cachedConversationAccess(client, queryKey);
  return { revokedAt: conversationRevokedAt(head), afterReadOrder: readOrder };
}

export function canProjectConversationReceipt(
  snapshot: ConversationAccess | undefined,
  command: ReturnType<typeof captureConversationCommand>,
) {
  return (
    hasConversationCommandAccess(snapshot, command) &&
    (snapshot?.authority?.readOrder ?? 0) <= command.afterReadOrder
  );
}

export function hasConversationCommandAccess(
  snapshot: ConversationAccess | undefined,
  command: ReturnType<typeof captureConversationCommand>,
) {
  return (
    !snapshot?.accessDenied &&
    conversationRevokedAt(snapshot) === command.revokedAt
  );
}

function revokedHistory(snapshot: ConversationAccess) {
  return { pages: [snapshot], pageParams: [undefined] };
}

/** TanStack 提交时再次核对，避免查询函数已返回后写入的撤权被覆盖。 */
function preserveConversationAuthority<T extends ConversationAccess>(
  previous: T | undefined,
  incoming: T,
): T {
  const revokedAt = conversationRevokedAt(previous);
  if (!previous || revokedAt <= conversationRevokedAt(incoming))
    return incoming;
  const order = incoming.authority?.readOrder ?? 0;
  return order <= revokedAt
    ? previous
    : { ...incoming, authority: { readOrder: order, revokedAt } };
}

function preserveHistoryAuthority<T extends ConversationAccess>(
  previous: InfiniteData<T> | undefined,
  incoming: InfiniteData<T>,
): InfiniteData<T> {
  const head = incoming.pages[0];
  if (!head) return incoming;
  const retained = preserveConversationAuthority(previous?.pages[0], head);
  if (retained === head) return incoming;
  // 追加分页仍带着启动时的旧第一页。不能将该页恢复到新授权周期。
  if (previous && retained === previous.pages[0]) return previous;
  return { ...incoming, pages: [retained, ...incoming.pages.slice(1)] };
}

/** 撤权替换对应的查询快照，保留拒绝事实并丢弃所有旧分页。 */
function readConversation<T extends object | undefined>(
  client: QueryClient,
  queryKey: QueryKey,
  signal: AbortSignal,
  read: () => Promise<T>,
  formatDenial: (snapshot: ConversationAccess) => ConversationQueryData,
  related?: {
    key: QueryKey;
    formatDenial: (snapshot: ConversationAccess) => ConversationQueryData;
    recheckAfterGrant?: boolean;
  },
) {
  const order = ++readOrder;
  const cache = client.getQueryCache();
  const query = cache.find({ queryKey, exact: true });
  if (query) activeReads.set(query, order);
  const authority = () => [
    ...cachedConversationAccess(client, queryKey),
    ...(related ? cachedConversationAccess(client, related.key) : []),
  ];
  const discardRead = async (): Promise<never> => {
    await client.cancelQueries({ queryKey, exact: true });
    signal.throwIfAborted();
    throw new Error("Conversation read was superseded");
  };
  return read().then(
    (snapshot) => {
      signal.throwIfAborted();
      const revokedAt = Math.max(0, ...authority().map(conversationRevokedAt));
      if (revokedAt > order) return discardRead();
      if (snapshot && related?.recheckAfterGrant) {
        const filters = { queryKey: related.key, exact: true };
        const needsRead = () =>
          cachedConversationAccess(client, related.key).some(
            (page) => page.accessDenied && conversationRevokedAt(page) < order,
          );
        // 查询函数返回和缓存提交之间仍可能发生撤权。等本次 Query 提交后再检查另一窗口。
        void query?.promise
          ?.then(async () => {
            await Promise.resolve();
            if (signal.aborted || !needsRead()) return;
            await cache.find(filters)?.promise?.catch(() => {});
            // 确认对方原请求结束后重新读实际数据，不恢复已丢弃的分页。
            if (!signal.aborted && needsRead())
              await client.invalidateQueries(filters, { cancelRefetch: false });
          })
          .catch(() => {});
      }
      return (
        snapshot && { ...snapshot, authority: { readOrder: order, revokedAt } }
      );
    },
    async (error: unknown) => {
      signal.throwIfAborted();
      const accessDenied = conversationAccessError(undefined, error);
      if (accessDenied) {
        // 本地回执保留原读取版本，只有更新的权威读取能淘汰旧拒绝结果。
        if (
          authority().some(
            (snapshot) =>
              Math.max(
                snapshot.authority?.readOrder ?? 0,
                conversationRevokedAt(snapshot),
              ) > order,
          )
        )
          return discardRead();
        const denied = {
          accessDenied,
          authority: { readOrder: 0, revokedAt: order },
        };
        notifyManager.batch(() => {
          if (related) {
            const filters = { queryKey: related.key, exact: true };
            const sibling = cache.find(filters);
            if (sibling && (activeReads.get(sibling) ?? 0) <= order)
              void client.cancelQueries(filters);
            client.setQueryData(related.key, related.formatDenial(denied));
            void client.invalidateQueries({ ...filters, refetchType: "none" });
          }
          client.setQueryData(queryKey, formatDenial(denied));
        });
      }
      throw error;
    },
  );
}

function sourceScopeKey(subject: ConversationSubject, workChatId: string) {
  return [
    "main-conversation-source-snapshot",
    ...conversationKeyParts(subject),
    workChatId,
  ] as const;
}

function sourceHistoryKey(
  subject: ConversationSubject,
  workChatId: string,
  publicationId?: string,
) {
  return [
    "main-conversation-source",
    ...conversationKeyParts(subject),
    workChatId,
    ...(publicationId ? ["publication", publicationId] : []),
  ] as const;
}

function earlier(page: { hasMore?: boolean; nextBeforeSequence?: number }) {
  return page.hasMore ? page.nextBeforeSequence : undefined;
}

export function conversationSubmissionKey(
  subject: ConversationSubject,
  defaultConversation = false,
) {
  return [
    "main-conversation-submit",
    ...conversationKeyParts(subject),
    ...(defaultConversation ? ["default"] : []),
  ] as const;
}

function mainConversationKey(
  subject: ConversationSubject,
  defaultConversation: boolean,
) {
  return [
    defaultConversation ? "main-conversation-default" : "main-conversation",
    ...conversationKeyParts(subject),
  ] as const;
}

function shareMainHistory(previous: unknown, incoming: unknown) {
  return replaceEqualDeep(
    previous,
    preserveHistoryAuthority(
      previous as InfiniteData<MainConversationPage> | undefined,
      incoming as InfiniteData<MainConversationPage>,
    ),
  );
}

async function readMainPage(
  subject: ConversationSubject,
  query: NonNullable<GetMainConversationData["query"]>,
  signal: AbortSignal,
) {
  return (
    await getMainConversation(
      withLocalErrorSurface({
        ...conversationRequest(subject),
        query: {
          limit: 50,
          ...query,
          ...(subject.conversationId
            ? { conversationId: subject.conversationId }
            : {}),
        },
        signal: AbortSignal.any([
          signal,
          AbortSignal.timeout(historyReadTimeoutMs),
        ]),
        throwOnError: true,
      }),
    )
  ).data;
}

export function mainConversationOptions(
  subject: ConversationSubject,
  defaultConversation = false,
) {
  return infiniteQueryOptions({
    queryKey: mainConversationKey(subject, defaultConversation),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: earlier,
    structuralSharing: shareMainHistory,
    queryFn: ({
      pageParam,
      signal,
      client,
      queryKey,
    }): Promise<MainConversationPage> =>
      readConversation(
        client,
        queryKey,
        signal,
        () =>
          readMainPage(
            subject,
            {
              beforeSequence: pageParam,
              ...(defaultConversation ? { defaultConversation: true } : {}),
            },
            signal,
          ),
        revokedHistory,
        {
          key: mainConversationKey(subject, !defaultConversation),
          formatDenial: revokedHistory,
          recheckAfterGrant: true,
        },
      ),
  });
}

type LocatedPageCursor =
  | { aroundMessageId: string }
  | { beforeSequence: number }
  | { afterSequence: number; olderPage: LocatedPageCursor };

/** 定位窗口独立双向翻页，与最新时间线共用同一授权事实。 */
export function locatedMainConversationOptions(
  subject: ConversationSubject,
  messageId: string,
  revokedAt: number,
) {
  return infiniteQueryOptions({
    queryKey: [
      "main-conversation-location",
      ...conversationKeyParts(subject),
      messageId,
      revokedAt,
    ] as const,
    initialPageParam: { aroundMessageId: messageId } as LocatedPageCursor,
    getNextPageParam: (
      last: MainConversationPage,
      _pages,
      cursor,
    ): LocatedPageCursor | undefined => {
      // 刷新从第一页重放分页。向新读取时保留通往原定位页的游标。
      if (cursor && "olderPage" in cursor) return cursor.olderPage;
      const earlierSequence = earlier(last);
      return earlierSequence === undefined
        ? undefined
        : { beforeSequence: earlierSequence };
    },
    getPreviousPageParam: (
      first: MainConversationPage,
      _pages,
      cursor,
    ): LocatedPageCursor | undefined =>
      cursor && first.hasNewer && first.nextAfterSequence !== undefined
        ? { afterSequence: first.nextAfterSequence, olderPage: cursor }
        : undefined,
    structuralSharing: shareMainHistory,
    queryFn: ({
      client,
      queryKey,
      pageParam,
      signal,
    }): Promise<MainConversationPage> =>
      readConversation(
        client,
        queryKey,
        signal,
        () =>
          readMainPage(
            subject,
            pageParam && "afterSequence" in pageParam
              ? { afterSequence: pageParam.afterSequence }
              : (pageParam ?? { aroundMessageId: messageId }),
            signal,
          ),
        revokedHistory,
        {
          key: mainConversationKey(subject, false),
          formatDenial: revokedHistory,
          recheckAfterGrant: true,
        },
      ),
  });
}

/** 新发言挪动分页窗口时，用同次权威读取覆盖正在阅读的引用原话。 */
export function refreshMainConversationHistory(
  client: QueryClient,
  options: ReturnType<typeof mainConversationOptions>,
  visibleTarget: () => string | undefined,
  canReleaseOlderPages?: (oldestHeadMessageId: string) => boolean,
) {
  const { queryKey } = options;
  const targetId = visibleTarget();
  const current = client.getQueryData(queryKey);
  let sequence: number | undefined;
  if (targetId) {
    for (const page of current?.pages ?? []) {
      sequence = page.messages?.find((row) => row.id === targetId)?.sequence;
      if (sequence !== undefined) break;
    }
  }
  if (
    !current ||
    (sequence === undefined &&
      (targetId || !canReleaseOlderPages || current.pages.length < 2))
  )
    return client.refetchQueries(
      { queryKey, exact: true, type: "active" },
      { cancelRefetch: false },
    );

  const loadedPages = current.pages.length;
  return client.fetchInfiniteQuery({
    ...options,
    staleTime: 0,
    pages: loadedPages + 20,
    getNextPageParam: (page, pages) => {
      const first = page.messages?.[0];
      // 权威首页返回后才检查阅读位置，保留请求期间上翻的窗口。
      if (
        !targetId &&
        pages.length === 1 &&
        first?.id &&
        canReleaseOlderPages?.(first.id)
      )
        return undefined;
      if (
        pages.length >= loadedPages &&
        (sequence === undefined ||
          visibleTarget() !== targetId ||
          (first?.sequence !== undefined && first.sequence <= sequence))
      )
        return undefined;
      return earlier(page);
    },
  });
}

/** 历史分页与模型保存可并发，较旧游标只补历史，不能回滚保存回执。 */
function shareSourceHistory(previous: unknown, incoming: unknown) {
  // TanStack 的合并回调擦除了此固定 Query Key 的分页类型。
  const prior = previous as InfiniteData<SourceHistoryPage> | undefined;
  const next = preserveHistoryAuthority(
    prior,
    incoming as InfiniteData<SourceHistoryPage>,
  );
  const priorHead = prior?.pages[0];
  const head = next.pages[0];
  if (
    !head ||
    !priorHead?.chat?.id ||
    !priorHead.modelChanges?.length ||
    head.chat?.id !== priorHead.chat?.id
  )
    return replaceEqualDeep(previous, next);
  const changes = head.modelChanges ?? [];
  const covered = changes.reduce(
    (latest, change) => Math.max(latest, change.sequence ?? 0),
    head.latestSequence ?? 0,
  );
  const accepted = priorHead.modelChanges.filter(
    (change) => (change.sequence ?? 0) > covered,
  );
  if (!accepted.length) return replaceEqualDeep(previous, next);
  return replaceEqualDeep(previous, {
    ...next,
    pages: [
      {
        ...head,
        selectedModel: priorHead.selectedModel,
        modelChanges: [...changes, ...accepted],
      },
      ...next.pages.slice(1),
    ],
  });
}

export function sourceHistoryOptions(
  subject: ConversationSubject,
  workChatId: string,
  publicationId?: string,
) {
  const request = conversationRequest(subject);
  return infiniteQueryOptions({
    queryKey: sourceHistoryKey(subject, workChatId, publicationId),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: earlier,
    structuralSharing: shareSourceHistory,
    queryFn: ({
      pageParam,
      signal,
      client,
      queryKey,
    }): Promise<SourceHistoryPage> =>
      readConversation(
        client,
        queryKey,
        signal,
        async () =>
          (
            await getMainConversationSource(
              withLocalErrorSurface({
                path: { ...request.path, workChatId },
                query: {
                  ...request.query,
                  limit: 50,
                  beforeSequence: pageParam,
                  ...(publicationId ? { publicationId } : {}),
                },
                signal: AbortSignal.any([
                  signal,
                  AbortSignal.timeout(historyReadTimeoutMs),
                ]),
                throwOnError: true,
              }),
            )
          ).data,
        revokedHistory,
        !publicationId
          ? {
              key: sourceScopeKey(subject, workChatId),
              formatDenial: (snapshot) => snapshot,
            }
          : undefined,
      ),
  });
}

/** 已确认来源在临时查询失败时仍可用，明确拒绝则撤销其缓存访问资格。 */
export function authorizedSourceChat(
  workChatId: string,
  chat: SourceScope | undefined,
  error: unknown,
): GetMainConversationSourceResponse["chat"] {
  return !conversationAccessError(chat, error) && chat?.id === workChatId
    ? chat
    : undefined;
}

/** 读取来源 Chat 的目录和当前待处理请求，跳过工作历史分页。 */
export function sourceScopeOptions(
  subject: ConversationSubject,
  workChatId: string,
) {
  const request = conversationRequest(subject);
  return queryOptions({
    queryKey: sourceScopeKey(subject, workChatId),
    structuralSharing: (previous, incoming) =>
      replaceEqualDeep(
        previous,
        preserveConversationAuthority(
          previous as SourceScope | undefined,
          incoming as SourceScope,
        ),
      ),
    queryFn: ({ signal, client, queryKey }): Promise<SourceScope | undefined> =>
      readConversation(
        client,
        queryKey,
        signal,
        async () =>
          (
            await getMainConversationSource(
              withLocalErrorSurface({
                path: { ...request.path, workChatId },
                query: { ...request.query, limit: 1 },
                signal,
                throwOnError: true,
              }),
            )
          ).data.chat,
        (snapshot) => snapshot,
        {
          key: sourceHistoryKey(subject, workChatId),
          formatDenial: revokedHistory,
        },
      ),
  });
}
