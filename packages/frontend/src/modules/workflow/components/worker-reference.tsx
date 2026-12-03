import { useQuery } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  getChannelOptions,
  getWakerOptions,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { Avatar } from "@/shared/ui/avatar";
import { record } from "../model/types";

/** 使用真实目录展示步骤所选主体，普通伙伴显示其模型选择。 */
export function WorkerReference({
  resolve,
  showModel = true,
}: {
  resolve: unknown;
  showModel?: boolean;
}) {
  const { t } = useTranslation("workflow");
  const binding = record(resolve);
  const teamId = typeof binding?.teamId === "string" ? binding.teamId : "";
  const team = useQuery({
    ...getChannelOptions({ path: { channelId: teamId } }),
    enabled: Boolean(teamId),
    staleTime: 30_000,
    retry: false,
  });
  const wakerId = typeof binding?.wakerId === "string" ? binding.wakerId : "";
  const waker = useQuery({
    ...getWakerOptions({ path: { wakerId } }),
    enabled: Boolean(wakerId),
    staleTime: 30_000,
    retry: false,
  });
  const model = typeof binding?.model === "string" ? binding.model : "";
  if (teamId) {
    return (
      <span className="text-muted-foreground type-caption flex min-w-0 items-center gap-2">
        <Users
          className="size-icon-md shrink-0"
          strokeWidth={1.5}
          aria-hidden
        />
        <span className="truncate">
          {team.data?.channel?.name ||
            t(team.isError ? "unresolvedTeam" : "loadingTeam")}
        </span>
      </span>
    );
  }
  return (
    <span className="text-muted-foreground type-caption flex min-w-0 items-center gap-2">
      {waker.data ? (
        <Avatar
          name={waker.data.name ?? ""}
          src={waker.data.avatar}
          size="xs"
          animated={false}
          interactive={false}
        />
      ) : null}
      <span className="grid min-w-0 gap-1">
        <span className="truncate">
          {waker.data?.name ||
            (wakerId
              ? waker.isError
                ? t("unresolvedWaker")
                : t("loadingWaker")
              : t("unboundWaker"))}
        </span>
        {showModel ? (
          <span className="truncate">{model || t("inheritedModel")}</span>
        ) : null}
      </span>
    </span>
  );
}
