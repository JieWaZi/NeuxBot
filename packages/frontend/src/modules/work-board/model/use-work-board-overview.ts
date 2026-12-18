import { useQuery } from "@tanstack/react-query";
import { workspaceAttentionResource } from "@/shared/api/reading-queries";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { localDateToInput } from "@/shared/lib/local-date";
import { workBoardListOptions, type WorkBoardSummary } from "../api/queries";

export const overviewWeeks = 40;

/** 旧 Core 还没有活动日历时只取一个有界窗口。截断数据仅作为近期样本，不能推算月度增减。 */
export function useWorkBoardOverview(
  summary: WorkBoardSummary | undefined,
  active: boolean,
) {
  const now = new Date();
  const through = summary?.activityThrough || localDateToInput(now);
  const legacy = Boolean(
    summary &&
    (!summary.activityThrough ||
      !summary.activityDays ||
      !summary.recentPreview),
  );
  const enabled = active && legacy;
  const options = workBoardListOptions({
    mode: "all",
    from: new Date(
      now.getFullYear(),
      now.getMonth(),
      now.getDate() - overviewWeeks * 7 + 1,
    ).getTime(),
    limit: 100,
  });
  const page = useQuery({ ...options, enabled, subscribed: enabled });
  useQueryEvents({
    topic: "work-board",
    resource: workspaceAttentionResource,
    eventTypes: ["work-board.changed"],
    queryKeys: [options.queryKey],
    authority: true,
    active: enabled,
  });
  const rows = legacy ? page.data?.resources : undefined;
  const days: Record<string, number> = {};
  const start = new Date(now);
  start.setDate(start.getDate() - 30);
  for (const row of rows ?? []) {
    if (!row.updatedAt) continue;
    const key = localDateToInput(new Date(row.updatedAt));
    days[key] = (days[key] ?? 0) + 1;
  }
  const recent = rows?.filter((row) => (row.updatedAt ?? 0) >= start.getTime());
  const limited = Boolean(
    legacy &&
    !summary?.activityDays &&
    (page.data?.hasMore || (page.data?.totalSize ?? 0) > (rows?.length ?? 0)),
  );
  return {
    summary:
      summary && legacy
        ? {
            ...summary,
            activityDays: summary.activityDays ?? (rows ? days : undefined),
            recentPreview: summary.recentPreview ?? recent?.slice(0, 3),
            runningPreview:
              summary.runningPreview ??
              recent?.filter((row) => row.activity === "running").slice(0, 5),
          }
        : summary,
    through,
    limited,
    pending: legacy && page.isPending,
    unavailable: !summary || (legacy && !rows && page.isError),
  };
}
