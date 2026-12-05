import { QueryCache, QueryClient } from "@tanstack/react-query";
import { teamChannelsInfiniteOptions } from "@/modules/team/api/channel-queries";
import {
  listWakerNavigationGroupsOptions,
  listWakersOptions,
} from "@/modules/waker/api/waker-queries";
import { bindErrorNoticeRetry } from "@/shared/api/error-notices";
import { listRuntimesOptions } from "@/shared/api/runtime-queries";

export const appQueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => bindErrorNoticeRetry(error, () => query.fetch()),
  }),
  defaultOptions: {
    // 浏览器联网状态不能判断本机 Core 是否可达。
    queries: {
      networkMode: "always",
      retry: 2,
      staleTime: 10_000,
      refetchOnWindowFocus: false,
    },
    mutations: { networkMode: "always" },
  },
});

/** 欢迎播放期间读取准入快照，交接后直接复用同一个 Query Cache，避免再次展示中间欢迎页。 */
export async function prepareWorkspace(currentDesktopStart?: () => boolean) {
  const runtimes = listRuntimesOptions();
  await appQueryClient.prefetchQuery({
    ...runtimes,
    retry: false,
  });
  if (
    currentDesktopStart?.() &&
    appQueryClient.getQueryData(runtimes.queryKey)?.startupSetupRequired ===
      false
  ) {
    // 目录、分组和团队同一时刻发起。侧栏沿用这些查询，伙伴名单无需等待头像代码。
    const partners = appQueryClient.fetchQuery({
      ...listWakersOptions({ query: { pageNum: 1, pageSize: 100 } }),
      retry: false,
    });
    void appQueryClient.prefetchInfiniteQuery({
      ...teamChannelsInfiniteOptions(),
      retry: false,
    });
    void appQueryClient.prefetchQuery({
      ...listWakerNavigationGroupsOptions(),
      retry: false,
    });
    void Promise.all([partners, import("./prewarm-navigation-avatars")])
      .then(([directory, { prewarmNavigationAvatars }]) => {
        if (currentDesktopStart()) prewarmNavigationAvatars(directory);
      })
      .catch(() => undefined);
  }
}
