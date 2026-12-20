import {
  InfiniteQueryObserver,
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import {
  chatListInfiniteOptions,
  nativeChatListInfiniteOptions,
  teamChatListInfiniteOptions,
} from "@/modules/chat";
import { listProjectsOptions } from "@/modules/project";
import type { ListProjectsResponse } from "@/shared/api/generated/types.gen";
import type { NavigationEntity } from "./entity-navigation";

function createHistorySubscription(
  client: QueryClient,
  ownerKeys: string,
  query?: string,
) {
  const keys = ownerKeys.split("\n");
  const partners = keys
    .filter((key) => key.startsWith("waker:"))
    .map((key) => {
      const id = key.slice("waker:".length);
      const options = chatListInfiniteOptions(id, query);
      return {
        key,
        id,
        owner: "waker" as const,
        queryKey: options.queryKey,
        observer: new InfiniteQueryObserver(client, options),
      };
    });
  const teams = keys
    .filter((key) => key.startsWith("team:"))
    .map((key) => {
      const id = key.slice("team:".length);
      const options = teamChatListInfiniteOptions(id, query);
      return {
        key,
        id,
        owner: "team" as const,
        queryKey: options.queryKey,
        observer: new InfiniteQueryObserver(client, options),
      };
    });
  const native = nativeChatListInfiniteOptions(query);
  const observers = [
    ...partners,
    ...teams,
    {
      key: "cli",
      id: "",
      owner: "cli" as const,
      queryKey: native.queryKey,
      observer: new InfiniteQueryObserver(client, native),
    },
  ];
  let latest = observers.map((history) => ({
    ...history,
    result: history.observer.getCurrentResult(),
  }));
  let snapshot = latest;
  return {
    getSnapshot: () => (snapshot = latest),
    subscribe: (onChange: () => void) => {
      let subscribing = true;
      const unsubscribes = observers.map(({ observer }, index) => {
        const update = (
          result: ReturnType<typeof observer.getCurrentResult>,
        ) => {
          const entry = latest[index];
          if (!entry || entry.result === result) return;
          // 已交给 React 的数组保持不可变，同批变化只复制一次。
          if (latest === snapshot) latest = latest.slice();
          latest[index] = { ...entry, result };
          if (!subscribing) onChange();
        };
        const unsubscribe = observer.subscribe(update);
        observer.updateResult();
        update(observer.getCurrentResult());
        return unsubscribe;
      });
      subscribing = false;
      if (latest !== snapshot) onChange();
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
  };
}

/** 任务列表按主体订阅会话历史的分页缓存。 */
export function useSidebarConversationHistory(
  owners: readonly NavigationEntity[],
  query?: string,
) {
  const client = useQueryClient();
  const ownerKeys = owners.map((owner) => owner.key).join("\n");
  const { getSnapshot, subscribe } = useMemo(
    () => createHistorySubscription(client, ownerKeys, query),
    [client, ownerKeys, query],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function combineProjects(
  pages: readonly Pick<
    UseQueryResult<ListProjectsResponse>,
    "data" | "isPending"
  >[],
) {
  return {
    projects: pages.flatMap(({ data }) => data?.resources ?? []),
    projectsPending: pages.some(({ isPending }) => isPending),
  };
}

export function useSidebarProjects(projectIds: readonly string[]) {
  const queries = useMemo(() => {
    const ids = [...new Set(projectIds)].filter(Boolean).sort();
    const batches = [];
    for (let index = 0; index < ids.length; index += 100) {
      batches.push(
        listProjectsOptions({
          query: {
            projectIds: ids.slice(index, index + 100).join(","),
            pageSize: 100,
          },
        }),
      );
    }
    return batches;
  }, [projectIds]);
  return useQueries({ queries, combine: combineProjects });
}
