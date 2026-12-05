import { useQuery, useInfiniteQuery } from "@tanstack/react-query";
import {
  knowledgeAdapter,
  type KnowledgeSourceFilters,
} from "@/shared/api/knowledge";
import type { ResourceRef } from "./knowledge-transfer";
import {
  knowledgeKeys,
  jobsOptions,
  librariesOptions,
  libraryOptions,
  sourceDirectoryOptions,
} from "./knowledge-queries";
import type { LibraryLocation } from "./knowledge-model";

/** 只读取列表、文档与真实整理任务；页面可见时才对账。 */
export function useKnowledgeWorkspaceQueries({
  ref,
  detail,
  active,
  listOffset,
  librarySearch = "",
  sourceFilters,
  location,
}: {
  ref: ResourceRef;
  detail: boolean;
  active: boolean;
  listOffset: number;
  librarySearch?: string;
  sourceFilters: KnowledgeSourceFilters;
  location: LibraryLocation;
}) {
  const readList = active && !detail;
  const readLibrary = active && detail;
  const readSources = readLibrary && Boolean(ref.knowledgeBaseId);
  const libraries = useQuery({
    ...librariesOptions(listOffset, location, librarySearch),
    enabled: readList,
    subscribed: readList,
  });
  const libraryQuery = useQuery({
    ...libraryOptions(ref),
    enabled: readLibrary,
    subscribed: readLibrary,
  });
  const sources = useInfiniteQuery({
    ...sourceDirectoryOptions(ref, sourceFilters),
    // 三个目录分段共用原件总数，不能随原件列表隐藏而停用事件对账。
    enabled: readSources,
    subscribed: readSources,
  });
  const adapter = knowledgeAdapter(ref);
  const readCapabilities = readLibrary && adapter.supportsServiceDetection;
  const capabilities = useQuery({
    queryKey: knowledgeKeys.capabilities(ref),
    queryFn: ({ signal }) => adapter.getCapabilities(signal),
    enabled: readCapabilities,
    subscribed: readCapabilities,
  });
  const readJobs =
    readLibrary &&
    adapter.supportsJobs &&
    (!adapter.supportsServiceDetection ||
      capabilities.data?.uploadMode === "separate");
  const jobs = useQuery({
    ...jobsOptions(ref),
    enabled: readJobs,
    subscribed: readJobs,
  });
  const activeJob = jobs.data?.activeJob;
  return { libraries, libraryQuery, sources, jobs, activeJob, capabilities };
}
