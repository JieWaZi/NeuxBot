import { UsersRound } from "lucide-react";
import type { ReactNode } from "react";
import { TeamAvatarStack } from "@/modules/team";
import { useWorkExecutors } from "@/shared/hooks/use-work-executors";
import { cn } from "@/shared/lib/cn";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";
import { Avatar } from "@/shared/ui/avatar";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";

export type WorkExecutorKind = "waker" | "team" | "workflow";

export function normalizeWorkExecutorKind(
  kind?: string,
): WorkExecutorKind | undefined {
  if (kind === "team" || kind === "workflow" || kind === "waker") return kind;
  return undefined;
}

export function workExecutorKindFromOwner(
  ownerKind?: string,
): WorkExecutorKind | undefined {
  if (ownerKind === "team_thread") return "team";
  if (ownerKind === "workflow_run") return "workflow";
  if (ownerKind === "chat") return "waker";
  return undefined;
}

export function resolveWorkExecutorKind({
  kind,
  ownerKind,
  executorId,
  wakerIds,
  teamIds,
}: {
  kind?: string;
  ownerKind?: string;
  executorId?: string;
  wakerIds?: Set<string>;
  teamIds?: Set<string>;
}): WorkExecutorKind {
  const explicit = normalizeWorkExecutorKind(kind);
  if (explicit) return explicit;
  const fromOwner = workExecutorKindFromOwner(ownerKind);
  if (fromOwner) return fromOwner;
  if (executorId && teamIds?.has(executorId)) return "team";
  if (executorId && wakerIds?.has(executorId)) return "waker";
  return "workflow";
}

function ExecutorAvatarVisual({
  kind,
  name,
  size,
  wakerAvatar,
  teamMembers,
}: {
  kind: WorkExecutorKind;
  name: string;
  size: "sm" | "xs";
  wakerAvatar?: string;
  teamMembers?: Parameters<typeof TeamAvatarStack>[0]["members"];
}) {
  const frameClass = size === "xs" ? "size-avatar-xs" : "size-avatar-sm";
  if (kind === "team") {
    if (teamMembers?.length) {
      return (
        <TeamAvatarStack members={teamMembers} size={size} animated={false} />
      );
    }
    return (
      <span
        className={cn(
          "bg-muted text-muted-foreground grid place-items-center overflow-hidden rounded-sm",
          frameClass,
        )}
        aria-hidden="true"
      >
        <UsersRound className="size-icon-md" strokeWidth={1.5} />
      </span>
    );
  }
  if (kind === "workflow") {
    return (
      <Avatar
        name={name}
        size={size}
        shape="square"
        interactive={false}
        animated={false}
      />
    );
  }
  return (
    <Avatar
      name={name}
      src={wakerAvatar}
      size={size}
      shape="square"
      interactive={false}
      animated={false}
    />
  );
}

export function WorkExecutorAvatar({
  name,
  kind,
  executorId,
  ownerKind,
  runtimeId,
  size = "sm",
}: {
  name: string;
  kind?: string;
  executorId?: string;
  ownerKind?: string;
  runtimeId?: string;
  size?: "sm" | "xs";
}) {
  const executors = useWorkExecutors(!runtimeId);
  const wakerIds = new Set(
    executors.data?.wakers.flatMap((waker) => (waker.id ? [waker.id] : [])),
  );
  const teamIds = new Set(
    executors.data?.teams.flatMap((team) =>
      team.channel?.id ? [team.channel.id] : [],
    ),
  );
  const resolvedKind = resolveWorkExecutorKind({
    kind,
    ownerKind,
    executorId,
    wakerIds,
    teamIds,
  });
  const waker =
    resolvedKind === "waker"
      ? executors.data?.wakers.find((item) => item.id === executorId)
      : undefined;
  const team =
    resolvedKind === "team"
      ? executors.data?.teams.find((item) => item.channel?.id === executorId)
      : undefined;
  const label = runtimeId
    ? runtimeDisplayName({ id: runtimeId })
    : name.trim() || waker?.name || team?.channel?.name;
  const visual: ReactNode = runtimeId ? (
    <span
      className={cn(
        "inline-grid place-items-center",
        size === "xs" ? "size-avatar-xs" : "size-avatar-sm",
      )}
    >
      <RuntimeCliIcon
        runtimeId={runtimeId}
        resolveProfile
        size={size === "xs" ? 20 : 24}
      />
    </span>
  ) : (
    <ExecutorAvatarVisual
      kind={resolvedKind}
      name={label ?? ""}
      size={size}
      wakerAvatar={waker?.avatar}
      teamMembers={team?.members}
    />
  );
  if (!label) return visual;
  return (
    <TooltipProvider delayDuration={300}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex align-middle" aria-label={label}>
            {visual}
          </span>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
