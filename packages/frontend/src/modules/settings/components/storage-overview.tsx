import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  ChevronDown,
  Folder,
  HardDrive,
  MessageSquare,
  Package,
  RefreshCw,
} from "lucide-react";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { localizedNumberFormat } from "@/shared/i18n/format";
import { Button } from "@/shared/ui/button";
import { readUsage, storageKeys, storageOptions } from "../api/storage";
import { Skeleton } from "@/shared/ui/skeleton";
import { SettingsEmptyState } from "./settings-empty-state";
import { StorageError, storageDate, storageSize } from "./storage-feedback";

const percentage = localizedNumberFormat({
  style: "percent",
  maximumFractionDigits: 1,
});
const usageGroups = {
  workspace: Folder,
  chats: MessageSquare,
  knowledge: BookOpen,
  application: Package,
};

function usageGroup(category?: string): keyof typeof usageGroups {
  switch (category) {
    case "work_files":
      return "workspace";
    case "conversations":
    case "shared_native":
      return "chats";
    case "knowledge":
      return "knowledge";
    default:
      return "application";
  }
}

export function StorageOverview({ active }: { active: boolean }) {
  const { t } = useTranslation("storage");
  const [expanded, setExpanded] = useState(false);
  const detailsId = useId();
  const client = useQueryClient();
  const usage = useQuery({ ...storageOptions(), enabled: active });
  const scan = useMutation({
    mutationFn: async () => {
      await client.cancelQueries({ queryKey: storageKeys.usage, exact: true });
      await client.fetchQuery({
        ...storageOptions(),
        staleTime: 0,
        queryFn: ({ signal }) => readUsage(true, signal),
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: storageKeys.entities }),
        client.invalidateQueries({ queryKey: storageKeys.files }),
      ]);
    },
  });
  const data = usage.data;
  const bytesByGroup = { workspace: 0, chats: 0, knowledge: 0, application: 0 };
  for (const row of data?.categories ?? []) {
    bytesByGroup[usageGroup(row.category)] += row.bytes ?? 0;
  }
  const disks = (data?.disks ?? []).filter((disk) => disk.freeBytes != null);
  const total = data?.totalBytes ?? 0;
  const groups = Object.keys(usageGroups) as Array<keyof typeof usageGroups>;

  return (
    <>
      <section
        className="ui-sb2-overview"
        aria-label={t("local")}
        aria-busy={usage.isFetching}
      >
        <div className="ui-sb2-overview__main">
          <div className="ui-sb2-plan">
            <span className="ui-sb2-plan__mark">
              <HardDrive
                strokeWidth={1.5}
                aria-hidden
                className="size-icon-lg"
              />
            </span>
            <span>
              <b>{t("local")}</b>
              {usage.isPending && <Skeleton className="h-3 w-24" />}
              {disks.map((disk, index) => (
                <small key={disk.path} className="block">
                  {t(disks.length > 1 ? "freeDisk" : "free", {
                    index: index + 1,
                    size: storageSize(disk.freeBytes ?? 0),
                  })}
                </small>
              ))}
            </span>
          </div>
          <Button
            type="button"
            size="settings"
            variant="settings-outline"
            disabled={scan.isPending || usage.isFetching}
            onClick={() => scan.mutate()}
          >
            <RefreshCw
              strokeWidth={1.5}
              aria-hidden
              className={
                scan.isPending ? "motion-safe:animate-spin" : undefined
              }
            />
            {t(scan.isPending ? "scanning" : "rescan")}
          </Button>
        </div>
        <div className="ui-sb2-overview__bill">
          <div className="ui-sb2-bill__head">
            <b>{t("usage")}</b>
          </div>
          {data?.scannedAt ? (
            <small>{t("scanned", { time: storageDate(data.scannedAt) })}</small>
          ) : null}
          <div className="ui-sb2-bill__row flex-wrap gap-2">
            {usage.isPending ? (
              <Skeleton className="h-6 w-20" />
            ) : (
              <span className="ui-sb2-bill__total">
                {data
                  ? data.complete
                    ? storageSize(total)
                    : t("partial", { size: storageSize(total, "lower-bound") })
                  : "—"}
              </span>
            )}
            <Button
              type="button"
              size="settings"
              variant="ghost"
              className="group"
              aria-expanded={expanded}
              aria-controls={expanded ? detailsId : undefined}
              onClick={() => setExpanded(!expanded)}
            >
              {t("scope")}
              <ChevronDown
                strokeWidth={1.5}
                aria-hidden
                className="duration-quick group-aria-expanded:rotate-180 motion-safe:transition-transform"
              />
            </Button>
          </div>
          {expanded && (
            <div id={detailsId} className="ui-sb2-bill__lines">
              <p>{t("scopeDescription")}</p>
              {data && !data.complete && <p>{t("partialDescription")}</p>}
            </div>
          )}
        </div>
        {total > 0 || usage.isPending ? (
          <ul aria-label={t("categories")} className="ui-sb2-usage">
            {groups.map((group) => {
              const Icon = usageGroups[group];
              const bytes = bytesByGroup[group];
              const fraction = total > 0 ? bytes / total : 0;
              return (
                <li key={group} className="ui-sb2-usage__item">
                  <div
                    className="ui-sb2-usage__head"
                    title={t(`category.${group}`)}
                  >
                    <Icon
                      strokeWidth={1.5}
                      aria-hidden
                      className="size-icon-md shrink-0"
                    />
                    <b className="truncate">{t(`category.${group}`)}</b>
                  </div>
                  <span
                    className="ui-sb2-usage__bar"
                    role={usage.isPending ? undefined : "meter"}
                    aria-hidden={usage.isPending || undefined}
                    aria-label={t(`category.${group}`)}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={fraction * 100}
                    aria-valuetext={percentage.format(fraction)}
                  >
                    <i style={{ width: String(fraction * 100) + "%" }} />
                  </span>
                  {usage.isPending ? (
                    <Skeleton className="h-4 w-2/3" />
                  ) : (
                    <span className="ui-sb2-usage__value">
                      <b>{storageSize(bytes)}</b> ·{" "}
                      {percentage.format(fraction)}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        ) : usage.isSuccess && usage.data.complete ? (
          <div className="col-span-full">
            <SettingsEmptyState kind="files" title={t("empty")} />
          </div>
        ) : null}
      </section>
      {usage.isError ? (
        <StorageError
          error={usage.error}
          retry={() => scan.mutate()}
          stale={Boolean(data)}
        />
      ) : null}
    </>
  );
}
