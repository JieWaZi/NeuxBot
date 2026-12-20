import type { QueryClient } from "@tanstack/react-query";
import type { ListImConnectionsResponse } from "@/shared/api/generated/types.gen";

export const imConnectionsQueryKey = ["im", "connections"] as const;

/** 旧链接不含平台，顶栏返回时复用详情页已读取的连接。 */
export function cachedConnectionPlatform(
  client: QueryClient,
  connectionId: string | null,
) {
  if (!connectionId) return undefined;
  return client
    .getQueryData<ListImConnectionsResponse>(imConnectionsQueryKey)
    ?.resources?.find((connection) => connection.id === connectionId)?.platform;
}
