import {
  InfiniteQueryObserver,
  useQueries,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { useMemo, useSyncExternalStore } from "react";
import {
  chatListInfiniteOptions,
  teamChatListInfiniteOptions,
} from "@/modules/chat";
import { listProjectsOptions } from "@/modules/project";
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
  const observers = [...partners, ...teams];
  const read = () =>
    observers.map((history) => ({
      ...history,
      result: history.observer.getCurrentResult(),
    }));
  let snapshot = read();
  return {
    getSnapshot: () => {
      const next = read();
      if (
        next.some(
          (history, index) => history.result !== snapshot[index]?.result,
        )
      )
        snapshot = next;
      return snapshot;
    },
    subscribe: (onChange: () => void) => {
      const unsubscribes = observers.map(({ observer }) => {
        const unsubscribe = observer.subscribe(onChange);
        observer.updateResult();
        return unsubscribe;
      });
      return () => {
        for (const unsubscribe of unsubscribes) unsubscribe();
      };
    },
  };
}

/** 任务列表和搜索共用会话历史的分页缓存，搜索词使用独立的分页键。 */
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

export function useSidebarProjects(projectIds: readonly string[]) {
  const ids = [...new Set(projectIds)].filter(Boolean).sort();
  const batches = [];
  for (let index = 0; index < ids.length; index += 100) {
    batches.push(ids.slice(index, index + 100).join(","));
  }
  const projectQueries = useQueries({
    queries: batches.map((projectIds) =>
      listProjectsOptions({ query: { projectIds, pageSize: 100 } }),
    ),
  });
  return {
    projects: projectQueries.flatMap(({ data }) => data?.resources ?? []),
    projectsPending: projectQueries.some(({ isPending }) => isPending),
  };
}
