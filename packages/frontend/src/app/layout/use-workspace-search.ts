import { useInfiniteQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { pluginLocale } from "@/modules/plugin";
import {
  browsePluginsQueryKey,
  searchWorkspaceInfiniteOptions,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { browsePlugins } from "@/shared/api/generated/sdk.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";

const searchPolicy = {
  staleTime: 10_000,
  gcTime: 60_000,
  refetchOnWindowFocus: false,
  retry: false,
} as const;

/** 空词只读最近会话。输入期间解除旧查询订阅，取消已失效的请求。 */
export function useWorkspaceSearch(query: string) {
  const { i18n } = useTranslation();
  const [settled, setSettled] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSettled(query), 180);
    return () => window.clearTimeout(timer);
  }, [query]);
  const ready = !query || settled === query;
  const term = ready ? query : "";
  const local = useInfiniteQuery({
    ...searchPolicy,
    enabled: ready,
    subscribed: ready,
    ...searchWorkspaceInfiniteOptions(
      withLocalErrorSurface({ query: { query: term } }),
    ),
    initialPageParam: 0,
    getNextPageParam: (last, pages) =>
      last.hasMore && term ? pages.length : undefined,
  });
  const pluginParams = {
    query: term,
    locale: pluginLocale(i18n.resolvedLanguage ?? i18n.language),
    pageSize: 8,
  };
  const plugins = useInfiniteQuery({
    ...searchPolicy,
    enabled: !!term,
    subscribed: !!term,
    queryKey: [...browsePluginsQueryKey({ query: pluginParams }), "infinite"],
    initialPageParam: 1,
    queryFn: async ({ signal, pageParam }) =>
      (
        await browsePlugins(
          withLocalErrorSurface({
            query: { ...pluginParams, pageNum: pageParam },
            signal,
            throwOnError: true as const,
          }),
        )
      ).data,
    getNextPageParam: (last, pages) =>
      last.hasMore && last.entries?.length ? pages.length + 1 : undefined,
  });
  const active = !ready ? [] : term ? [local, plugins] : [local];
  const failed = active.filter((result) => result.isError);
  return {
    pages: ready ? (local.data?.pages ?? []) : [],
    plugins: term
      ? (plugins.data?.pages.flatMap((page) => page.entries ?? []) ?? [])
      : [],
    pending: !ready || active.some((result) => result.isPending),
    failure: !failed.length
      ? undefined
      : !term
        ? "recent"
        : failed.length === 2
          ? "all"
          : plugins.isError
            ? "plugins"
            : "workspace",
    retry: () => {
      for (const result of failed) {
        if (result.isFetching) continue;
        if (result.isFetchNextPageError) void result.fetchNextPage();
        else void result.refetch();
      }
    },
    hasMore: active.some((result) => result.hasNextPage && !result.isError),
    loadingMore: active.some((result) => result.isFetchingNextPage),
    loadMore: () => {
      for (const result of active) {
        if (result.hasNextPage && !result.isFetching && !result.isError)
          void result.fetchNextPage({ cancelRefetch: false });
      }
    },
  } as const;
}
