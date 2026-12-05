import { hashKey, useQuery } from "@tanstack/react-query";
import { UsersRound } from "lucide-react";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { mainConversationOptions } from "@/modules/chat/api/main-conversation";
import { getChannelOptions, TeamAvatarStack } from "@/modules/team";
import type { Waker } from "@/modules/waker";
import { ApiError } from "@/shared/api/errors";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import type { GetChannelResponse } from "@/shared/api/generated/types.gen";
import { StaticAvatar } from "@/shared/ui/avatar";
import { SceneTabStrip } from "@/shared/ui/scene-tab-strip";
import type {
  AppSceneTab,
  ChatSceneOwner,
} from "@/shared/workspace/app-scene-model";
import { mainConversationTab } from "../scenes/main-conversation-route";

type Props = Omit<
  ComponentProps<typeof SceneTabStrip>,
  "onClose" | "onCloseOthers"
> & {
  owner?: ChatSceneOwner;
  partners: readonly Waker[];
  loadingPartners: boolean;
  listedTeam?: GetChannelResponse;
  loadingTeams: boolean;
  showingSource: boolean;
  collapseMainTab: boolean;
  missingQueries: ReadonlySet<string>;
  onCloseOthers: (id: string, keepId?: string) => void;
  onOpenMain: (owner: ChatSceneOwner) => void;
  onClose: (id: string, fallbackTab?: Omit<AppSceneTab, "lastUsed">) => void;
};

function selectTeamIdentity({ channel, members }: GetChannelResponse) {
  return {
    channel: channel && { name: channel.name },
    members: members?.flatMap(({ waker }) =>
      waker?.id
        ? [{ waker: { id: waker.id, name: waker.name, avatar: waker.avatar } }]
        : [],
    ),
  };
}

/** 在同一个键盘可导航的页签栏中保留主会话入口。 */
export function PartnerConversationTabStrip({
  owner,
  partners,
  loadingPartners,
  listedTeam,
  loadingTeams,
  showingSource,
  collapseMainTab,
  missingQueries,
  onOpenMain,
  onCloseOthers,
  onClose,
  ...strip
}: Props) {
  const { t } = useTranslation("chat");
  const partnerId = owner?.kind === "waker" ? owner.id : undefined;
  const listed = partners.find((waker) => waker.id === partnerId);
  const detail = useQuery({
    ...getWakerOptions({ path: { wakerId: partnerId ?? "" } }),
    enabled: Boolean(partnerId && !listed && !loadingPartners),
  });
  const teamId = owner?.kind === "team" ? owner.id : undefined;
  const teamDetail = useQuery({
    ...getChannelOptions({ path: { channelId: teamId ?? "" } }),
    enabled: Boolean(teamId && !listedTeam && !loadingTeams),
    select: selectTeamIdentity,
  });
  if (!owner)
    return (
      <SceneTabStrip
        {...strip}
        onClose={onClose}
        onCloseOthers={onCloseOthers}
      />
    );

  const partner = listed ?? detail.data;
  const team = listedTeam ?? teamDetail.data;
  const members = team?.members ?? [];
  const emptyAvatar = (
    <span aria-hidden="true" className="size-avatar-xs inline-flex shrink-0" />
  );
  const label =
    (owner.kind === "waker" ? partner?.name : team?.channel?.name)?.trim() ||
    t("mainConversation");
  const main = mainConversationTab(owner, label);
  const ordinary = strip.tabs.filter((tab) => tab.id !== main.id);
  if (
    (detail.error instanceof ApiError && detail.error.status === 404) ||
    missingQueries.has(
      hashKey(
        mainConversationOptions({
          subjectType: owner.kind,
          subjectId: owner.id,
        }).queryKey,
      ),
    )
  ) {
    return (
      <SceneTabStrip
        {...strip}
        trailing={undefined}
        tabs={strip.tabs.map((tab) =>
          tab.id === main.id
            ? { ...tab, notFound: true, closeable: true }
            : tab,
        )}
        onClose={onClose}
        onCloseOthers={onCloseOthers}
      />
    );
  }
  return (
    <SceneTabStrip
      {...strip}
      tabs={[
        {
          ...main,
          fixed: true,
          collapsed: collapseMainTab,
          closeable: false,
          iconOnly: true,
          description: t("mainConversation"),
          indicator:
            owner.kind === "waker" ? (
              partner ? (
                <StaticAvatar
                  key={partnerId}
                  name={label}
                  src={partner.avatar}
                  size="xs"
                />
              ) : (
                emptyAvatar
              )
            ) : team ? (
              <span aria-hidden="true" className="inline-flex">
                {members.some(({ waker }) => waker?.id) ? (
                  <TeamAvatarStack
                    key={teamId}
                    animated={false}
                    members={members}
                  />
                ) : (
                  <UsersRound className="size-icon-md" strokeWidth={1.5} />
                )}
              </span>
            ) : (
              emptyAvatar
            ),
        },
        ...ordinary,
      ]}
      onCloseOthers={(id) => onCloseOthers(id, main.id)}
      onSelect={(id) => {
        if (id !== main.id) strip.onSelect(id);
        else if (strip.activeTabId !== main.id || showingSource)
          onOpenMain(owner);
      }}
      onClose={(id) =>
        onClose(
          id,
          ordinary.length === 1 && ordinary[0]?.id === id ? main : undefined,
        )
      }
    />
  );
}
