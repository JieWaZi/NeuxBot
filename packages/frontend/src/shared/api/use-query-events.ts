import {
  matchQuery,
  useQueryClient,
  type Query,
  type QueryClient,
  type QueryKey,
  isCancelledError,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { ApiError } from "./errors";
import {
  subscribeGlobalEvents,
  getReadyEventEpoch,
  type GlobalEventState,
  type GlobalEventResource,
  type GlobalEventTopic,
  type GlobalEventFrame,
} from "./global-events";

type QueryEventRefreshSource = "change" | "recovery";
export type QueryEventRefreshCommit = {
  queryKey: QueryKey;
  dataUpdateCount: number;
  source: QueryEventRefreshSource;
};

type Consumer = {
  current: {
    active: boolean;
    queryKeys: readonly QueryKey[];
    onRefreshCommit?: (commit: QueryEventRefreshCommit) => void;
  };
  read?: (queryKey: QueryKey) => Promise<unknown>;
  priority?: number;
  authority?: boolean;
  once?: true;
};
type Refresh = {
  query: Query;
  dirty: Set<Consumer>;
  sources?: Map<Consumer, QueryEventRefreshSource>;
  revision: number;
  freshFetchRevision?: number;
  timer?: ReturnType<typeof setTimeout>;
  running: boolean;
  readingRevision?: number;
  completion?: Promise<void>;
  ownedFetch?: boolean;
  failures?: number;
};
type RefreshOwner = {
  consumers: Set<Consumer>;
  queries: Map<string, Refresh>;
  stop: () => void;
};
const refreshOwners = new WeakMap<QueryClient, RefreshOwner>();

function matches(consumer: Consumer, query: Query) {
  return consumer.current.queryKeys.some((queryKey) =>
    matchQuery({ queryKey }, query),
  );
}

function isPageFetch(query: Query) {
  return Boolean(query.state.fetchMeta?.fetchMore?.direction);
}

function requiresCompleteRead(refresh: Refresh) {
  return [...refresh.dirty].some((consumer) => consumer.authority);
}

function authorityState(data: unknown): "complete" | "recovering" | "isolated" {
  if (
    data &&
    typeof data === "object" &&
    "pages" in data &&
    Array.isArray(data.pages)
  ) {
    const states = data.pages.map(authorityState);
    if (states.includes("recovering")) return "recovering";
    if (states.includes("isolated")) return "isolated";
  }
  if (
    data &&
    typeof data === "object" &&
    "complete" in data &&
    data.complete === false
  )
    return "incompleteReason" in data && data.incompleteReason === "isolated"
      ? "isolated"
      : "recovering";
  return "complete";
}

function shouldRetryAuthority(query: Query) {
  if (query.state.status !== "error")
    return authorityState(query.state.data) === "recovering";
  const error = query.state.error;
  const status = error instanceof ApiError ? error.status : undefined;
  return (
    authorityState(error) !== "isolated" &&
    (status === undefined ||
      status < 400 ||
      status >= 500 ||
      status === 408 ||
      status === 429)
  );
}

export function hasPendingQueryEventRefresh(
  client: QueryClient,
  queryKey: QueryKey,
) {
  const query = client.getQueryCache().find({ queryKey, exact: true });
  return Boolean(
    query &&
    refreshOwners.get(client)?.queries.get(query.queryHash)?.dirty.size,
  );
}

function completeRefresh(refresh: Refresh) {
  refresh.dirty.clear();
  refresh.sources?.clear();
  refresh.failures = 0;
  if (refresh.timer !== undefined) clearTimeout(refresh.timer);
  refresh.timer = undefined;
}

/** 只保存失效调度与消费者身份；查询和业务事实仍由 Query Cache 唯一持有。 */
function acquireOwner(client: QueryClient): RefreshOwner {
  let owner = refreshOwners.get(client);
  if (owner) return owner;
  owner = { consumers: new Set(), queries: new Map(), stop: () => {} };
  const current = owner;
  current.stop = client.getQueryCache().subscribe((event) => {
    const refresh = current.queries.get(event.query.queryHash);
    if (!refresh) return;
    if (event.type === "removed") {
      if (refresh.timer !== undefined) clearTimeout(refresh.timer);
      current.queries.delete(event.query.queryHash);
    } else if (event.type === "updated") {
      // Scene 自动恢复可覆盖变化；单独翻页只读一个旧窗口，不能覆盖头部对账。
      if (event.action.type === "fetch" && refresh.dirty.size)
        refresh.freshFetchRevision = isPageFetch(event.query)
          ? undefined
          : refresh.running
            ? refresh.readingRevision
            : refresh.revision;
      if (
        ["success", "error"].includes(event.action.type) &&
        event.query.state.fetchStatus === "idle" &&
        !isPageFetch(event.query) &&
        refresh.freshFetchRevision === refresh.revision
      ) {
        if (event.action.type === "success" && !event.action.manual) {
          for (const [consumer, source] of refresh.sources ?? []) {
            if (consumer.current.active && matches(consumer, event.query))
              consumer.current.onRefreshCommit?.({
                queryKey: event.query.queryKey,
                dataUpdateCount: event.query.state.dataUpdateCount,
                source,
              });
          }
        }
        if (
          !requiresCompleteRead(refresh) ||
          (event.action.type === "error" &&
            !shouldRetryAuthority(event.query)) ||
          (event.action.type === "success" &&
            !event.action.manual &&
            authorityState(event.query.state.data) === "complete")
        )
          completeRefresh(refresh);
        else if (
          !refresh.running &&
          document.visibilityState === "visible" &&
          shouldRetryAuthority(event.query)
        ) {
          refresh.failures = (refresh.failures ?? 0) + 1;
          scheduleRefresh(client, current, refresh);
        }
      }
      // 外部取消会以 setState 恢复 idle；被采纳的 GET 尚未完成原来的对账。
      if (
        event.action.type === "setState" &&
        event.query.state.fetchStatus === "idle" &&
        refresh.freshFetchRevision !== undefined &&
        refresh.dirty.size
      ) {
        refresh.freshFetchRevision = undefined;
        if (
          document.visibilityState === "visible" &&
          [...refresh.dirty].some(
            (consumer) =>
              consumer.current.active && matches(consumer, refresh.query),
          )
        )
          scheduleRefresh(client, current, refresh);
      }
    }
  });
  refreshOwners.set(client, current);
  return current;
}

function scheduleRefresh(
  client: QueryClient,
  owner: RefreshOwner,
  refresh: Refresh,
  immediate = false,
) {
  if (refresh.running) {
    // 新变化不能被正在读取旧版本的命令/事件吞掉，取消由同一 owner 发起。
    if (
      document.visibilityState === "visible" &&
      refresh.query.state.fetchStatus !== "idle" &&
      !isPageFetch(refresh.query) &&
      refresh.freshFetchRevision !== refresh.revision &&
      [...refresh.dirty].some(
        (consumer) =>
          consumer.current.active && matches(consumer, refresh.query),
      )
    ) {
      void client.cancelQueries({
        queryKey: refresh.query.queryKey,
        exact: true,
      });
    }
    return;
  }
  if (refresh.timer !== undefined) {
    if (!immediate) return;
    clearTimeout(refresh.timer);
  }
  // 即时对账也经过共享队列，同一 ready 帧的多个消费者只拥有一次取消/读取。
  refresh.timer = setTimeout(
    () => {
      refresh.timer = undefined;
      void reconcile(client, owner, refresh).catch(() => {});
    },
    immediate
      ? 0
      : refresh.failures
        ? Math.min(1000 * 2 ** (refresh.failures - 1), 30_000)
        : 250,
  );
}

function requestRefresh(
  client: QueryClient,
  owner: RefreshOwner,
  consumer: Consumer,
  query: Query,
  source: QueryEventRefreshSource,
  immediate = false,
) {
  let pending = owner.queries.get(query.queryHash);
  if (!pending) {
    pending = { query, dirty: new Set(), revision: 0, running: false };
    owner.queries.set(query.queryHash, pending);
  }
  pending.dirty.add(consumer);
  if (consumer.current.onRefreshCommit) {
    pending.sources ??= new Map();
    // 同批变化以连接补读为准。
    if (pending.sources.get(consumer) !== "recovery")
      pending.sources.set(consumer, document.hidden ? "recovery" : source);
  }
  if (pending.failures && pending.timer !== undefined) {
    clearTimeout(pending.timer);
    pending.timer = undefined;
  }
  pending.failures = 0;
  pending.revision++;
  scheduleRefresh(client, owner, pending, immediate);
}

function restoreConsumer(
  client: QueryClient,
  owner: RefreshOwner,
  consumer: Consumer,
  recovering = false,
) {
  if (!consumer.current.active || document.visibilityState !== "visible")
    return;
  for (const pending of owner.queries.values()) {
    if (!pending.dirty.has(consumer) || !matches(consumer, pending.query))
      continue;
    if (recovering && pending.sources?.has(consumer))
      pending.sources.set(consumer, "recovery");
    scheduleRefresh(client, owner, pending, true);
  }
}

function reconcile(
  client: QueryClient,
  owner: RefreshOwner,
  refresh: Refresh,
): Promise<void> {
  if (refresh.running) return refresh.completion ?? Promise.resolve();
  const alive = () => owner.queries.get(refresh.query.queryHash) === refresh;
  const visible = () =>
    document.visibilityState === "visible" &&
    [...refresh.dirty].some(
      (consumer) => consumer.current.active && matches(consumer, refresh.query),
    );
  if (!alive() || !refresh.dirty.size) return Promise.resolve();
  let revision = refresh.revision;
  refresh.readingRevision = revision;
  const execute = async () => {
    const filters = { queryKey: refresh.query.queryKey, exact: true };
    try {
      // 正常分页保留原 Promise 和提交结果；完成后才读取头部，期间变化同批合并。
      while (
        visible() &&
        isPageFetch(refresh.query) &&
        refresh.query.state.fetchStatus !== "idle"
      ) {
        // 分页错误仍由原调用方呈现，头部事实还需要独立对账。
        await refresh.query.promise?.catch(() => {});
        if (!alive()) return;
        revision = refresh.revision;
        refresh.readingRevision = revision;
      }
      // 变化之后开始的原查询已拥有这批事实；等待真正提交。
      if (
        refresh.freshFetchRevision === revision &&
        refresh.query.state.fetchStatus !== "idle"
      ) {
        await refresh.query.promise;
        return;
      }
      if (visible()) {
        refresh.freshFetchRevision = undefined;
        // 沿用 Query 的回滚快照（包括读取期间手动提交的数据），避免发布取消错误。
        await client.cancelQueries(filters);
      }
      if (!alive()) return;
      const read = visible();
      const command = [...refresh.dirty]
        .filter((consumer) => consumer.read)
        .sort((left, right) => (right.priority ?? 0) - (left.priority ?? 0))[0];
      if (read && command?.read) {
        if (!command.authority)
          await client.invalidateQueries({ ...filters, refetchType: "none" });
        if (!alive() || !visible()) return;
        refresh.ownedFetch = true;
        await command.read(refresh.query.queryKey);
      } else if (!command?.authority) {
        refresh.ownedFetch = read;
        await client.invalidateQueries(
          { ...filters, refetchType: read ? "active" : "none" },
          { cancelRefetch: false },
        );
      }
      if (read && refresh.revision === revision) {
        if (!requiresCompleteRead(refresh)) completeRefresh(refresh);
        else {
          // 答复后请求卡可能已卸载，active 回读会直接结束且没有 Query 提交事件。
          // 同代命令到此结束等待，只有长期订阅继续等待权威快照。
          for (const consumer of refresh.dirty)
            if (consumer.once) refresh.dirty.delete(consumer);
        }
      }
    } finally {
      refresh.ownedFetch = false;
      refresh.running = false;
      refresh.completion = undefined;
      if (alive() && refresh.dirty.size && visible()) {
        if (refresh.revision !== revision) {
          scheduleRefresh(client, owner, refresh, true);
        } else if (requiresCompleteRead(refresh)) {
          if (shouldRetryAuthority(refresh.query)) {
            refresh.failures = (refresh.failures ?? 0) + 1;
            scheduleRefresh(client, owner, refresh);
          }
        } else if (refresh.freshFetchRevision === undefined) {
          scheduleRefresh(client, owner, refresh);
        }
      }
    }
  };
  refresh.running = true;
  refresh.completion = execute();
  return refresh.completion;
}

function releaseConsumer(
  client: QueryClient,
  owner: RefreshOwner,
  consumer: Consumer,
  cancelOwned = false,
) {
  owner.consumers.delete(consumer);
  for (const [hash, pending] of owner.queries) {
    const waiting = pending.dirty.delete(consumer);
    pending.sources?.delete(consumer);
    const cancel =
      cancelOwned &&
      waiting &&
      pending.ownedFetch &&
      pending.query.state.fetchStatus !== "idle" &&
      !isPageFetch(pending.query) &&
      ![...owner.consumers].some(
        (item) => item.current.active && matches(item, pending.query),
      );
    if (![...owner.consumers].some((item) => matches(item, pending.query))) {
      if (pending.timer !== undefined) clearTimeout(pending.timer);
      owner.queries.delete(hash);
    }
    // 只取消最后活跃等待者所属的头部读取；共享请求、外部读取和正常分页继续提交。
    if (cancel)
      void client.cancelQueries({
        queryKey: pending.query.queryKey,
        exact: true,
      });
  }
  if (!owner.consumers.size) {
    owner.stop();
    refreshOwners.delete(client);
  }
}

/** 已拥有领域流的消费者将持久变更交给同一个 Query 刷新调度。 */
export function trackQueryEventRefresh(
  client: QueryClient,
  queryKey: QueryKey,
  read: Consumer["read"],
  onRefreshCommit: Consumer["current"]["onRefreshCommit"],
) {
  const owner = acquireOwner(client);
  const consumer: Consumer = {
    current: { active: true, queryKeys: [queryKey], onRefreshCommit },
    authority: true,
    read,
  };
  owner.consumers.add(consumer);
  const restoreVisible = () => restoreConsumer(client, owner, consumer, true);
  document.addEventListener("visibilitychange", restoreVisible);
  return {
    invalidate() {
      const query = client.getQueryCache().find({ queryKey, exact: true });
      if (query && owner.consumers.has(consumer))
        requestRefresh(client, owner, consumer, query, "change");
    },
    close() {
      document.removeEventListener("visibilitychange", restoreVisible);
      releaseConsumer(client, owner, consumer, true);
    },
  };
}

/** 调用者可退出共享等待；实际读取的取消仍由原 Query owner 判断。 */
function waitForRefresh(completion: Promise<void>, signal?: AbortSignal) {
  if (!signal) return completion;
  return new Promise<void>((resolve, reject) => {
    const aborted = () => reject(signal.reason);
    signal.addEventListener("abort", aborted, { once: true });
    const settle = () => signal.removeEventListener("abort", aborted);
    completion.then(
      () => {
        settle();
        resolve();
      },
      (error: unknown) => {
        settle();
        reject(error);
      },
    );
    if (signal.aborted) {
      settle();
      aborted();
    }
  });
}

/** 命令与领域推送共用实际 Query 的变化代次。
 * 没有指定 read 时复用已挂载查询的读取策略，或按普通策略刷新活跃查询。
 * priority 仅声明同批读取范围的完整程度，较完整策略覆盖较窄策略，不保存领域事实。
 */
export async function refreshQueryFromEvent(
  client: QueryClient,
  queryKey: QueryKey,
  read?: () => Promise<unknown>,
  priority = 0,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const cache = client.getQueryCache();
  const existing = cache.find({ queryKey, exact: true });
  // 只刷新已有查询。指定读取命令可主动建立权威查询。
  if (!existing && !read) return;
  const owner = acquireOwner(client);
  const consumer: Consumer = {
    current: { active: true, queryKeys: [queryKey] },
    once: true,
    read,
    priority,
  };
  owner.consumers.add(consumer);
  const query = existing ?? cache.build(client, { queryKey });
  let pending = owner.queries.get(query.queryHash);
  if (!pending) {
    pending = { query, dirty: new Set(), revision: 0, running: false };
    owner.queries.set(query.queryHash, pending);
  }
  pending.dirty.add(consumer);
  if (!read)
    for (const ownerConsumer of owner.consumers)
      if (
        ownerConsumer.read &&
        ownerConsumer.current.active &&
        matches(ownerConsumer, query)
      )
        pending.dirty.add(ownerConsumer);
  pending.revision++;
  const abort = () => releaseConsumer(client, owner, consumer, true);
  signal?.addEventListener("abort", abort, { once: true });
  scheduleRefresh(client, owner, pending, true);
  try {
    // 与 ready 调度相同：同一轮同步命令先合并，再共同拥有一次读取。
    await waitForRefresh(
      new Promise<void>((resolve) => setTimeout(resolve, 0)),
      signal,
    );
    signal?.throwIfAborted();
    while (
      owner.queries.get(query.queryHash) === pending &&
      pending.dirty.has(consumer)
    ) {
      signal?.throwIfAborted();
      const revision = pending.revision;
      if (pending.timer !== undefined) {
        clearTimeout(pending.timer);
        pending.timer = undefined;
      }
      try {
        await waitForRefresh(reconcile(client, owner, pending), signal);
      } catch (error) {
        if (!isCancelledError(error)) throw error;
      }
      // 单次命令将失败留给活跃订阅者按原计划补读。
      if (pending.failures && pending.revision === revision) {
        if (read && pending.query.state.status === "error")
          throw pending.query.state.error;
        break;
      }
      if (document.visibilityState !== "visible") break;
    }
    signal?.throwIfAborted();
  } finally {
    signal?.removeEventListener("abort", abort);
    releaseConsumer(client, owner, consumer);
  }
}

/** 订阅领域资源变化；同一 QueryClient/实际 Query 共用刷新所有权。 */
export function useQueryEvents({
  topic,
  resource,
  queryKeys,
  active = true,
  enabled = true,
  eventTypes,
  eventFilter,
  authority = false,
  observeConnection = authority,
  onRefreshCommit,
  onTransient,
  read,
}: {
  topic: GlobalEventTopic;
  resource: GlobalEventResource;
  queryKeys: readonly QueryKey[];
  active?: boolean;
  enabled?: boolean;
  eventTypes?: readonly string[];
  eventFilter?: (frame: GlobalEventFrame) => boolean;
  authority?: boolean;
  /** 只订阅连接状态时可保留部分测量结果，不启动完整快照恢复重试。 */
  observeConnection?: boolean;
  /** 通知已成功提交的头部刷新及其来源，供界面选择呈现方式。 */
  onRefreshCommit?: (commit: QueryEventRefreshCommit) => void;
  /** 同一资源的临时帧可原位呈现，无需使查询失效。 */
  onTransient?: (frame: GlobalEventFrame) => void;
  /** 权威查询可提供自身的有界读取；它仍由原 owner 调度与核对。 */
  read?: (queryKey: QueryKey) => Promise<unknown>;
}) {
  const client = useQueryClient();
  const current = useRef({
    active,
    queryKeys,
    eventTypes,
    eventFilter,
    onRefreshCommit,
    onTransient,
  });
  const [connection, setConnection] = useState<{
    state: GlobalEventState;
    epoch?: string;
  }>({ state: "connecting" });
  useEffect(() => {
    current.current = {
      active,
      queryKeys,
      eventTypes,
      eventFilter,
      onRefreshCommit,
      onTransient,
    };
  }, [
    active,
    queryKeys,
    eventTypes,
    eventFilter,
    onRefreshCommit,
    onTransient,
  ]);
  const restore = useRef<(() => void) | undefined>(undefined);
  const resourceRef = useRef(resource);
  useEffect(() => {
    resourceRef.current = resource;
  }, [resource]);
  const resourceKey = JSON.stringify(resource);
  useEffect(() => {
    if (!enabled) return;
    const owner = acquireOwner(client);
    const consumer: Consumer = {
      get current() {
        return current.current;
      },
      authority,
      read,
    };
    owner.consumers.add(consumer);
    const refresh = (source: QueryEventRefreshSource, immediate = false) => {
      const queries = new Set(
        current.current.queryKeys.flatMap((queryKey) =>
          client.getQueryCache().findAll({ queryKey }),
        ),
      );
      for (const query of queries)
        requestRefresh(client, owner, consumer, query, source, immediate);
    };
    const restoreVisible = (event?: Event) =>
      restoreConsumer(client, owner, consumer, Boolean(event));
    restore.current = restoreVisible;
    const close = subscribeGlobalEvents(topic, resourceRef.current, {
      onEvent: (frame: GlobalEventFrame) => {
        if (frame.type === `${topic}.ready`) {
          if (observeConnection)
            setConnection({ state: "open", epoch: frame.epoch });
          refresh("recovery", true);
          return;
        }
        if (frame.transient) {
          if (current.current.active) current.current.onTransient?.(frame);
          return;
        }
        if (["subscribed", "unsubscribed", "error"].includes(frame.type))
          return;
        const payload = frame.payload;
        const type =
          payload &&
          typeof payload === "object" &&
          "type" in payload &&
          typeof payload.type === "string"
            ? payload.type
            : frame.type;
        const selected = current.current.eventTypes;
        if (
          (selected &&
            !selected.some((item) =>
              item.endsWith(".") ? type.startsWith(item) : type === item,
            )) ||
          (current.current.eventFilter && !current.current.eventFilter(frame))
        )
          return;
        refresh("change");
      },
      onState: (state) => {
        if (observeConnection && state !== "open") setConnection({ state });
      },
      onResync: () => {
        if (observeConnection) {
          const epoch = getReadyEventEpoch(topic, resourceRef.current);
          setConnection(
            epoch ? { state: "open", epoch } : { state: "connecting" },
          );
        }
        refresh("recovery", true);
      },
    });
    document.addEventListener("visibilitychange", restoreVisible);
    return () => {
      restore.current = undefined;
      document.removeEventListener("visibilitychange", restoreVisible);
      close();
      releaseConsumer(client, owner, consumer);
    };
  }, [authority, observeConnection, client, enabled, read, resourceKey, topic]);
  useEffect(() => {
    restore.current?.();
  }, [active, client]);
  return connection;
}
