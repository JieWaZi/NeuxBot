import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useSearchParams } from "react-router-dom";
import {
  TeamMemberStrip,
  type TeamMemberStripItem,
} from "@/modules/chat/components/team-member-strip";
import { teamMemberActivityOf } from "@/modules/chat/model/team-member-activity";
import {
  getChannelOptions,
  getChannelThreadOptions,
} from "@/modules/team/api/channel-queries";
import { projectTeamMembers } from "@/modules/team/model/team-member-projection";
import { useSceneWorkspace } from "@/shared/workspace/workspace-context";

export function TeamMemberMenu({
  channelId,
  onMemberOpened,
  threadId,
}: {
  channelId: string;
  threadId?: string;
  onMemberOpened?: () => void;
}) {
  const { t } = useTranslation("team");
  const [searchParams] = useSearchParams();
  const draftId = searchParams.get("draftId") ?? "default";
  const workspaceScopeKey = threadId
    ? `team:${channelId}:${threadId}`
    : `team:${channelId}:draft:${draftId}`;
  const workspace = useSceneWorkspace(workspaceScopeKey);
  const channelQuery = useQuery(
    getChannelOptions({ path: { channelId: channelId || "pending" } }),
  );
  const activeThreadQuery = useQuery({
    ...getChannelThreadOptions({
      path: {
        channelId: channelId || "pending",
        threadId: threadId || "pending",
      },
    }),
    enabled: Boolean(channelId && threadId),
  });
  const activeThread = activeThreadQuery.data?.thread;
  const leadWakerId =
    activeThread?.leadWakerId ?? channelQuery.data?.channel?.leadWakerId ?? "";
  const teamMembers = useMemo(
    () =>
      projectTeamMembers({
        channelMembers: channelQuery.data?.members ?? [],
        fallbackName: t("member"),
        leadWakerId,
        roster: "navigation",
        threadDetail: threadId ? activeThreadQuery.data : undefined,
      }),
    [
      activeThreadQuery.data,
      channelQuery.data?.members,
      leadWakerId,
      t,
      threadId,
    ],
  );
  const memberStripItems = useMemo<TeamMemberStripItem[]>(
    () =>
      teamMembers.map((member) => ({
        avatar: member.avatar,
        chatId: member.chatId,
        id: member.id,
        name: member.name,
        selectable: !threadId || Boolean(member.chatId),
        phase: teamMemberActivityOf({
          activeExecutionId: member.activeExecutionId,
          leadCoordinating: Boolean(
            member.isLead &&
            (activeThreadQuery.data?.leadProcessing ||
              (activeThreadQuery.data?.leadActiveExecutionId &&
                member.taskStatus !== "in_progress")),
          ),
          taskStatus: member.taskStatus,
          waitingApproval: member.waitingApproval,
          waitingElicitation: member.waitingElicitation,
        }),
      })),
    [
      activeThreadQuery.data?.leadActiveExecutionId,
      activeThreadQuery.data?.leadProcessing,
      teamMembers,
      threadId,
    ],
  );
  const activeWorkspaceTab = workspace.snapshot.tabs.find(
    (tab) => tab.id === workspace.snapshot.activeTabId,
  );
  const activeMemberId =
    activeWorkspaceTab?.kind === "member"
      ? activeWorkspaceTab.wakerId
      : activeWorkspaceTab?.kind === "chat"
        ? leadWakerId
        : undefined;
  const openTeamMember = (member: TeamMemberStripItem) => {
    if (member.id === leadWakerId) {
      const mainTab = workspace.snapshot.tabs.find(
        (tab) => tab.kind === "chat",
      );
      if (mainTab) {
        workspace.dispatch({ type: "select-tab", tabId: mainTab.id });
      }
      onMemberOpened?.();
      return;
    }
    workspace.dispatch({
      type: "open-member",
      member: {
        chatId: member.chatId,
        label: member.name,
        wakerId: member.id,
      },
    });
    onMemberOpened?.();
  };

  return (
    <div className="flex min-w-0 flex-col">
      <TeamMemberStrip
        activeMemberId={activeMemberId}
        loading={Boolean(
          (!channelQuery.data && !channelQuery.isError) ||
          (threadId && !activeThreadQuery.data && !activeThreadQuery.isError),
        )}
        members={memberStripItems}
        onOpenMember={openTeamMember}
      />
    </div>
  );
}
