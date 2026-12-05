import type { GetChannelResponse } from "@/shared/api/generated/types.gen";
import {
  defaultNewChatPermission,
  permissionLevelOf,
} from "@/shared/lib/runtime-permissions";

export const teamMemberLimits = { min: 2, max: 5 } as const;

export function teamMembershipFromDetail(detail?: GetChannelResponse) {
  return {
    leadWakerId: detail?.channel?.leadWakerId ?? "",
    members: (detail?.members ?? []).flatMap((member) =>
      member.waker?.id
        ? [
            {
              accountId: member.accountId ?? "",
              wakerId: member.waker.id,
              runtimeId: member.runtimeId ?? "",
              model: member.model ?? "",
              reasoning: member.reasoning ?? "",
              fast: member.fast,
              permissionLevel:
                permissionLevelOf(member.permissionLevel) ??
                defaultNewChatPermission,
            },
          ]
        : [],
    ),
  };
}
