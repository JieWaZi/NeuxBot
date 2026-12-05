import { useQuery, type UseQueryResult } from "@tanstack/react-query";
import {
  listApiKeysOptions,
  listApiKeysQueryKey,
  listPublishableResourcesQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type {
  GetApiServiceError,
  GetApiServiceResponse,
} from "@/shared/api/generated/types.gen";
import { integrationServiceOptions } from "@/shared/api/integration-service";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
export const apiKeysOptions = (pageNum: number, pageSize: number) =>
  listApiKeysOptions(withLocalErrorSurface({ query: { pageNum, pageSize } }));
export const apiKeysQueryKey = listApiKeysQueryKey;
export const publishableResourcesKey = listPublishableResourcesQueryKey;

export type IntegrationServiceRead = UseQueryResult<
  GetApiServiceResponse,
  GetApiServiceError
>;

/** 详情与标题共享当前服务读取，独立挂载的设置面板自行查询。 */
export function useIntegrationService(service?: IntegrationServiceRead) {
  const local = useQuery({
    ...integrationServiceOptions(),
    enabled: !service,
    subscribed: !service,
  });
  return service ?? local;
}
