import { useQuery } from "@tanstack/react-query";
import {
  ChartNoAxesColumn,
  Cpu,
  BookOpen,
  Clock3,
  Crown,
  Folder,
  LibraryBig,
  Pencil,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  UsersRound,
  type LucideIcon,
} from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsGroup,
  SettingsNavigationRow,
  SettingsRow,
} from "@/modules/settings";
import { getChannelOptions, TeamFormDialog } from "@/modules/team";
import {
  WakerDefaultModelAction,
  WakerDelegationModels,
  WakerIdentityForm,
  WakerProfileSection,
} from "@/modules/waker";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import { cn } from "@/shared/lib/cn";
import type {
  PartnerSettingsPaneComponent,
  PartnerSettingsSection,
} from "@/shared/lib/partner-settings-navigation";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { StaticAvatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
} from "@/shared/ui/settings-pane";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import {
  PartnerExecutionSettings,
  type PartnerHistorySnapshot,
} from "./partner-execution-settings";
import type { ConversationSubject } from "../api/main-conversation";

const settingsScrollClassName =
  "scrollbar-hidden min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-5 pb-6";

export function MainConversationSettingsContent({
  subject,
  active,
  section,
  onSectionChange,
  renderPartnerSettings,
  historySnapshot,
  historyBusy,
}: {
  subject: ConversationSubject;
  active: boolean;
  historySnapshot?: PartnerHistorySnapshot;
  historyBusy?: boolean;
  section?: PartnerSettingsSection;
  onSectionChange?: (section?: PartnerSettingsSection) => void;
  renderPartnerSettings?: PartnerSettingsPaneComponent;
}) {
  const { t } = useTranslation("chat");
  return (
    <section
      aria-label={t(
        subject.subjectType === "team" ? "teamSettings" : "partnerSettings",
      )}
      className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden"
    >
      {subject.subjectType === "waker" ? (
        <PartnerSettings
          key={subject.subjectId}
          id={subject.subjectId}
          active={active}
          section={section}
          onSectionChange={onSectionChange}
          renderPartnerSettings={renderPartnerSettings}
          historySnapshot={historySnapshot}
          historyBusy={historyBusy}
        />
      ) : (
        <TeamSettings
          key={subject.subjectId}
          id={subject.subjectId}
          active={active}
        />
      )}
    </section>
  );
}

type PartnerSettingsProps = Pick<
  Parameters<typeof MainConversationSettingsContent>[0],
  | "section"
  | "onSectionChange"
  | "renderPartnerSettings"
  | "historySnapshot"
  | "historyBusy"
> & { id: string; active: boolean };

function PartnerSettings({
  id,
  active,
  section,
  onSectionChange,
  renderPartnerSettings: PartnerSettingsPane,
  historySnapshot,
  historyBusy = false,
}: PartnerSettingsProps) {
  const { t } = useTranslation("common");
  const { t: chatText } = useTranslation("chat");
  const { t: wakerText } = useTranslation("waker");
  const { t: tasksText } = useTranslation("automaticTask");
  const [localSection, setLocalSection] = useState<PartnerSettingsSection>();
  const origin = useRef<HTMLElement | null>(null);
  const current = onSectionChange ? section : localSection;
  const changeSection = onSectionChange ?? setLocalSection;
  const wakerOptions = getWakerOptions(
    withLocalErrorSurface({ path: { wakerId: id } }),
  );
  const query = useQuery({
    ...wakerOptions,
    enabled: active,
  });
  useQueryEvents({
    topic: "entities",
    resource: { kind: "waker", id },
    queryKeys: [wakerOptions.queryKey],
    eventTypes: ["entities.changed"],
    active,
  });
  const waker = query.data;
  if (!waker)
    return active ? (
      <div className={settingsScrollClassName}>
        <QueryState
          pending={query.isPending}
          error={query.error ?? undefined}
          onRetry={() => void query.refetch()}
        />
      </div>
    ) : null;

  const items = {
    profile: [wakerText("profile.title"), ScrollText],
    memory: [t("partnerNavigation.sections.memory"), BookOpen],
    resources: [t("partnerNavigation.sections.resources"), LibraryBig],
    projects: [t("partnerNavigation.sections.projects"), Folder],
    automaticTasks: [tasksText("title"), Clock3],
    models: [chatText("settingsDifficulty"), Cpu],
    permissions: [chatText("settingsPermissions"), ShieldCheck],
    advanced: [chatText("settingsAdvanced"), SlidersHorizontal],
  } satisfies Record<PartnerSettingsSection, [string, LucideIcon]>;
  const back = () => {
    changeSection(undefined);
    requestAnimationFrame(() => origin.current?.focus({ preventScroll: true }));
  };
  const rootRow = (key: PartnerSettingsSection) => {
    const [label, Icon] = items[key];
    return (
      <SettingsNavigationRow
        key={key}
        title={label}
        density="compact"
        visual={
          <Icon
            aria-hidden="true"
            className="text-content-secondary size-icon-sm shrink-0"
            strokeWidth={1.5}
          />
        }
        onClick={() => {
          origin.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          changeSection(key);
        }}
      />
    );
  };

  return (
    <>
      <div
        className={settingsScrollClassName}
        hidden={Boolean(current)}
        inert={Boolean(current)}
      >
        <div className="grid min-w-0 gap-5">
          {query.isRefetchError && (
            <QueryRefreshError
              error={query.error}
              pending={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          )}
          <WakerIdentityForm
            waker={waker}
            portraitAction={
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    asChild
                    variant="ghost"
                    shape="circle"
                    size="icon-sm"
                    className="bg-surface-panel text-content-secondary"
                  >
                    <Link
                      to={`/wakers/${id}`}
                      aria-label={chatText("settingsOpenOverview")}
                    >
                      <ChartNoAxesColumn />
                    </Link>
                  </Button>
                </TooltipTrigger>
                <TooltipContent>
                  {chatText("settingsOpenOverview")}
                </TooltipContent>
              </Tooltip>
            }
          />
          <SettingsGroup title={chatText("settingsExecution")}>
            <WakerDefaultModelAction
              wakerId={id}
              value={waker.defaultModel}
              layout="row"
              disabled={!active || Boolean(current)}
            />
            <SettingsCard>{rootRow("models")}</SettingsCard>
          </SettingsGroup>
          <SettingsGroup title={chatText("settingsResources")}>
            <SettingsCard>
              {rootRow("profile")}
              {rootRow("memory")}
              {rootRow("projects")}
              {rootRow("resources")}
              {rootRow("automaticTasks")}
            </SettingsCard>
          </SettingsGroup>
          <SettingsCard>
            {rootRow("permissions")}
            {rootRow("advanced")}
          </SettingsCard>
        </div>
      </div>
      {current === "profile" ? (
        <WakerProfileSection waker={waker} visible={active} onBack={back} />
      ) : null}
      {active && current === "models" ? (
        <>
          <SettingsPaneHeader
            title={chatText("settingsDifficulty")}
            onBack={back}
          />
          <SettingsPaneBody>
            <WakerDelegationModels waker={waker} />
          </SettingsPaneBody>
        </>
      ) : null}
      {active && (current === "permissions" || current === "advanced") ? (
        <>
          <SettingsPaneHeader title={items[current][0]} onBack={back} />
          <SettingsPaneBody>
            <PartnerExecutionSettings
              waker={waker}
              section={current}
              history={historySnapshot}
              busy={historyBusy}
            />
          </SettingsPaneBody>
        </>
      ) : null}
      {active &&
      PartnerSettingsPane &&
      current &&
      current !== "profile" &&
      current !== "models" &&
      current !== "permissions" &&
      current !== "advanced" ? (
        <PartnerSettingsPane
          key={current}
          section={current}
          wakerId={id}
          title={items[current][0]}
          onBack={back}
        />
      ) : null}
    </>
  );
}

function TeamSettings({ id, active }: { id: string; active: boolean }) {
  const { t } = useTranslation("team");
  const [editing, setEditing] = useState(false);
  const query = useQuery({
    ...getChannelOptions(withLocalErrorSurface({ path: { channelId: id } })),
    enabled: active,
  });
  const detail = query.data;
  if (!detail)
    return active ? (
      <div className={settingsScrollClassName}>
        <QueryState
          pending={query.isPending}
          error={query.error ?? undefined}
          onRetry={() => void query.refetch()}
        />
      </div>
    ) : null;
  return (
    <div className={cn(settingsScrollClassName, "grid content-start gap-5")}>
      {query.isRefetchError && (
        <QueryRefreshError
          error={query.error}
          pending={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      <div className="grid min-w-0 justify-items-center gap-2 text-center">
        <Button
          type="button"
          variant="ghost"
          shape="circle"
          className="bg-surface-panel size-avatar-hero hover:bg-surface-subtle relative"
          aria-label={t("edit")}
          title={t("edit")}
          onClick={() => setEditing(true)}
        >
          <UsersRound
            aria-hidden="true"
            className="size-icon-xl"
            strokeWidth={1.5}
          />
          <span className="bg-surface-panel text-content-secondary size-control-sm absolute right-0 bottom-0 grid place-items-center rounded-full">
            <Pencil
              aria-hidden="true"
              className="size-icon-xs"
              strokeWidth={1.5}
            />
          </span>
        </Button>
        <h2 className="type-label min-w-0 font-semibold break-words">
          {detail.channel?.name}
        </h2>
        {detail.channel?.description && (
          <p className="type-ui text-content-secondary break-words">
            {detail.channel.description}
          </p>
        )}
      </div>
      <SettingsGroup title={t("membersAria")}>
        <SettingsCard>
          {(detail.members ?? []).flatMap((member) => {
            const waker = member.waker;
            if (!waker?.id) return [];
            const lead = waker.id === detail.channel?.leadWakerId;
            return (
              <SettingsRow
                key={waker.id}
                grouped
                inlineActions
                className="px-3 py-1"
                title={
                  <span className="flex min-w-0 items-center gap-2">
                    <StaticAvatar
                      size="sm"
                      name={waker.name ?? ""}
                      src={waker.avatar}
                    />
                    <span className="truncate">{waker.name}</span>
                  </span>
                }
              >
                {lead && (
                  <span className="type-caption text-content-secondary flex items-center gap-1">
                    <Crown
                      aria-hidden="true"
                      className="size-icon-xs"
                      strokeWidth={1.5}
                    />
                    {t("form.lead")}
                  </span>
                )}
              </SettingsRow>
            );
          })}
        </SettingsCard>
      </SettingsGroup>
      {editing && active && (
        <TeamFormDialog detail={detail} open onOpenChange={setEditing} />
      )}
    </div>
  );
}
