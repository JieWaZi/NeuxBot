import { useQuery } from "@tanstack/react-query";
import {
  ChartNoAxesColumn,
  Cpu,
  BookOpen,
  Clock3,
  Folder,
  LibraryBig,
  ScrollText,
  ShieldCheck,
  SlidersHorizontal,
  type LucideIcon,
} from "lucide-react";
import { lazy, Suspense, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsGroup,
  SettingsNavigationRow,
} from "@/modules/settings";
import {
  WakerDefaultModelAction,
  WakerDelegationModels,
  WakerIdentityForm,
  WakerProfileSection,
} from "@/modules/waker";
import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { usePageMotion } from "@/shared/hooks/use-page-motion";
import {
  SettingsPaneMotion,
  useSettingsPaneTransition,
} from "@/shared/hooks/use-settings-pane-transition";
import { useQueryEvents } from "@/shared/api/use-query-events";
import type {
  PartnerSettingsPaneComponent,
  PartnerSettingsSection,
} from "@/shared/lib/partner-settings-navigation";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import { Button } from "@/shared/ui/button";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
} from "@/shared/ui/settings-pane";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import { ResourceLoadingState } from "@/shared/ui/resource-loading-state";
import {
  PartnerExecutionSettings,
  type PartnerHistorySnapshot,
} from "./partner-execution-settings";
import type { ConversationSubject } from "../api/main-conversation";

const TeamConversationSettings = lazy(() =>
  import("./team-conversation-settings").then((module) => ({
    default: module.TeamConversationSettings,
  })),
);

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
  const pane = useRef<HTMLElement>(null);
  const play = usePageMotion(pane, active);
  return (
    <SettingsPaneMotion value={play}>
      <section
        ref={pane}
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
          <Suspense fallback={<ResourceLoadingState layout="rows" />}>
            <TeamConversationSettings
              key={subject.conversationId ?? subject.subjectId}
              subject={subject}
              active={active}
              history={historySnapshot}
              busy={Boolean(historyBusy)}
              section={section}
              onSectionChange={onSectionChange}
            />
          </Suspense>
        )}
      </section>
    </SettingsPaneMotion>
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
  useSettingsPaneTransition(Boolean(current));
  const changeSection = onSectionChange ?? setLocalSection;
  const wakerOptions = getWakerOptions(
    withLocalErrorSurface({ path: { wakerId: id } }),
  );
  const query = useQuery({
    ...wakerOptions,
    enabled: active,
    subscribed: active,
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
                    className="text-content-secondary"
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
            <SettingsCard navigation>
              {rootRow("profile")}
              {rootRow("memory")}
              {rootRow("projects")}
              {rootRow("resources")}
              {rootRow("automaticTasks")}
            </SettingsCard>
          </SettingsGroup>
          <SettingsCard navigation>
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
