import { useTranslation } from "react-i18next";
import { useExecutionSelection } from "@/shared/hooks/use-execution-selection";
import type { GithubComJieWaZiNeuxBotServerApisChannelsChannelDetail as Team } from "@/shared/api/generated/types.gen";
import { TaskExecutionFields } from "./task-execution-fields";
import { Avatar } from "@/shared/ui/avatar";
import type { TaskConfiguration } from "../model/types";

/** 团队任务沿用成员配置，展示值与共享执行字段使用同一目录和产品名称。 */
export function TeamExecutionSummary({
  team,
  overrides = [],
}: {
  team: Team;
  overrides?: TaskConfiguration["memberConfigs"] | null;
}) {
  const configs = overrides || [];
  return (
    <div className="grid min-w-0 gap-5">
      {team.members?.map((member) => (
        <MemberExecutionSummary
          key={member.waker?.id}
          member={{
            ...member,
            ...configs.find((item) => item.wakerId === member.waker?.id),
          }}
          customized={configs.some((item) => item.wakerId === member.waker?.id)}
          leadWakerId={team.channel?.leadWakerId}
        />
      ))}
    </div>
  );
}

function MemberExecutionSummary({
  member,
  leadWakerId,
  customized,
}: {
  member: NonNullable<Team["members"]>[number];
  leadWakerId?: string;
  customized: boolean;
}) {
  const { t } = useTranslation("automaticTask");
  const { runtime, accounts, models, reasoningOptions, selection } =
    useExecutionSelection({ value: member });
  const account = accounts.find((item) => item.id === selection.accountId);
  return (
    <section className="grid min-w-0 gap-2">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Avatar
          size="xs"
          name={member.waker?.name || ""}
          src={member.waker?.avatar}
          interactive={false}
          animated={false}
        />
        <h3 className="type-label min-w-0 font-medium [overflow-wrap:anywhere]">
          {member.waker?.name}
        </h3>
        {customized ? (
          <span className="text-content-secondary type-caption">
            {t("customMemberConfiguration")}
          </span>
        ) : null}
        {member.waker?.id === leadWakerId ? (
          <span className="text-content-secondary type-caption">
            {t("teamLead")}
          </span>
        ) : null}
      </div>
      <TaskExecutionFields
        permissionLevel={member.permissionLevel}
        runtime={runtime || { id: member.runtimeId }}
        model={
          member.model &&
          (models.find((item) => item.id === member.model)?.name ||
            member.model)
        }
        account={
          selection.accountId && selection.accountId !== "system"
            ? account?.name || t("configurationInvalid")
            : null
        }
        reasoning={
          member.reasoning &&
          (reasoningOptions.find((item) => item.id === member.reasoning)
            ?.name ||
            member.reasoning)
        }
      />
    </section>
  );
}
