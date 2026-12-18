import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  BookOpen,
  Clock3,
  Folder,
  SlidersHorizontal,
  UsersRound,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useSettingsPaneTransition } from "@/shared/hooks/use-settings-pane-transition";
import { PartnerAutomaticTasks } from "@/modules/automatic-task";
import { ProjectCatalogPane } from "@/modules/project";
import {
  TeamMemoryPanel,
  teamMemorySummaryOptions,
  useTeamMemoryEvents,
} from "@/modules/memory";
import { SettingsCard, SettingsNavigationRow } from "@/modules/settings";
import { getChannelOptions, TeamAvatarStack } from "@/modules/team";
import {
  listTeamAutomaticTasksOptions,
  listChannelsQueryKey,
  updateChannelSettingsMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
  withLocalErrorSurface,
} from "@/shared/api/local-error-surface";
import { useQueryEvents } from "@/shared/api/use-query-events";
import type { PartnerSettingsSection } from "@/shared/lib/partner-settings-navigation";
import { useAutosave } from "@/shared/hooks/use-autosave";
import { FieldLabel } from "@/shared/ui/field-label";
import { Input } from "@/shared/ui/input";
import { Textarea } from "@/shared/ui/textarea";
import type { GetChannelResponse } from "@/shared/api/generated/types.gen";
import { Button } from "@/shared/ui/button";
import { QueryRefreshError, QueryState } from "@/shared/ui/query-state";
import {
  SettingsPaneBody,
  SettingsPaneHeader,
} from "@/shared/ui/settings-pane";
import type { ConversationSubject } from "../api/main-conversation";
import type { PartnerHistorySnapshot } from "./partner-execution-settings";
import { TeamConversationHistorySettings } from "./team-conversation-history-settings";
import { TeamConversationMembers } from "./team-conversation-members";

export function TeamConversationSettings({
  subject,
  active,
  history,
  busy,
  section: requestedSection,
  onSectionChange,
}: {
  subject: ConversationSubject;
  active: boolean;
  history?: PartnerHistorySnapshot;
  busy: boolean;
  section?: PartnerSettingsSection;
  onSectionChange?: (section?: PartnerSettingsSection) => void;
}) {
  const { t } = useTranslation(["chat", "team", "automaticTask", "memory"]);
  const [localSection, setLocalSection] = useState<PartnerSettingsSection>();
  const section = onSectionChange ? requestedSection : localSection;
  useSettingsPaneTransition(Boolean(section));
  const setSection = onSectionChange ?? setLocalSection;
  const origin = useRef<HTMLElement | null>(null);
  const id = subject.subjectId;
  const teamOptions = getChannelOptions(
    withLocalErrorSurface({ path: { channelId: id } }),
  );
  const taskOptions = listTeamAutomaticTasksOptions(
    withLocalErrorSurface({
      path: { channelId: id },
      query: { pageSize: 1 },
    }),
  );
  const team = useQuery({
    ...teamOptions,
    enabled: active,
    subscribed: active,
  });
  const memory = useQuery({
    ...teamMemorySummaryOptions(id),
    enabled: active && !section,
    subscribed: active,
  });
  const tasks = useQuery({
    ...taskOptions,
    enabled: active && !section,
    subscribed: active,
  });
  useTeamMemoryEvents(id, active);
  useQueryEvents({
    topic: "entities",
    resource: { kind: "channel", id },
    queryKeys: [teamOptions.queryKey],
    eventTypes: ["entities.changed"],
    active,
  });
  useQueryEvents({
    topic: "automatic-tasks",
    resource: { kind: "global" },
    queryKeys: [taskOptions.queryKey],
    active,
  });

  const enter = (next: NonNullable<typeof section>) => {
    origin.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    setSection(next);
  };
  const back = () => {
    setSection(undefined);
    requestAnimationFrame(() => origin.current?.focus({ preventScroll: true }));
  };

  const detail = team.data;
  const channel = detail?.channel;
  const scroll =
    "scrollbar-hidden min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-5 pb-6";
  if (!detail || !channel) {
    return active ? (
      <div className={scroll}>
        <QueryState
          pending={team.isPending}
          error={team.error ?? undefined}
          onRetry={() => void team.refetch()}
        />
      </div>
    ) : null;
  }
  const members = detail.members ?? [];
  const iconClass = "text-content-secondary size-icon-sm shrink-0";
  const countClass = "type-ui text-content-secondary shrink-0";
  return (
    <>
      <div
        className={scroll}
        hidden={Boolean(section)}
        inert={Boolean(section)}
      >
        <div className="grid min-w-0 gap-5">
          {team.isRefetchError ? (
            <QueryRefreshError
              error={team.error}
              pending={team.isFetching}
              onRetry={() => void team.refetch()}
            />
          ) : null}
          <div className="grid min-w-0 justify-items-center gap-2 text-center">
            <div className="size-avatar-hero relative grid place-items-center">
              {members.length ? (
                <TeamAvatarStack
                  members={members}
                  size="hero"
                  animated={active && !section}
                />
              ) : (
                <UsersRound
                  aria-hidden="true"
                  className="text-content-secondary size-icon-xl"
                />
              )}
            </div>
          </div>
          <TeamIdentityFields
            id={id}
            name={channel.name ?? ""}
            description={channel.description ?? ""}
          />
          <SettingsCard navigation>
            <SettingsNavigationRow
              density="compact"
              title={t("memory:title")}
              visual={<BookOpen aria-hidden="true" className={iconClass} />}
              trailing={
                memory.isSuccess ? (
                  <span className={countClass}>
                    {t("teamSettingsMemoryCount", {
                      count: memory.data.totalSize ?? 0,
                    })}
                  </span>
                ) : undefined
              }
              onClick={() => enter("memory")}
            />
            <SettingsNavigationRow
              density="compact"
              title={t("automaticTask:title")}
              visual={<Clock3 aria-hidden="true" className={iconClass} />}
              trailing={
                tasks.isSuccess ? (
                  <span className={countClass}>
                    {t("teamSettingsTaskCount", {
                      count: tasks.data.totalSize ?? 0,
                    })}
                  </span>
                ) : undefined
              }
              onClick={() => enter("automaticTasks")}
            />
            <SettingsNavigationRow
              density="compact"
              title={t("chat:projects")}
              visual={<Folder aria-hidden="true" className={iconClass} />}
              onClick={() => enter("projects")}
            />
          </SettingsCard>
          <TeamConversationMembers
            active={active && !section}
            channelId={id}
            detail={detail}
          />
          <SettingsCard>
            <SettingsNavigationRow
              density="compact"
              title={t("settingsAdvanced")}
              visual={
                <SlidersHorizontal aria-hidden="true" className={iconClass} />
              }
              onClick={() => enter("advanced")}
            />
          </SettingsCard>
        </div>
      </div>
      {active && section === "memory" ? (
        <TeamMemoryPanel teamId={id} title={t("memory:title")} onBack={back} />
      ) : null}
      {active && section === "projects" ? (
        <TeamProjects channelId={id} title={t("chat:projects")} onBack={back} />
      ) : null}
      {active && section === "automaticTasks" ? (
        <PartnerAutomaticTasks
          wakerId={channel.leadWakerId ?? ""}
          channelId={id}
          title={t("automaticTask:title")}
          onBack={back}
        />
      ) : null}
      {active && section === "advanced" ? (
        <>
          <SettingsPaneHeader title={t("settingsAdvanced")} onBack={back} />
          <SettingsPaneBody>
            <div className="grid min-w-0 gap-5">
              <TeamConversationHistorySettings
                subject={subject}
                name={channel.name ?? ""}
                history={history}
                busy={busy}
              />
            </div>
          </SettingsPaneBody>
        </>
      ) : null}
    </>
  );
}

function TeamProjects({
  channelId,
  title,
  onBack,
}: {
  channelId: string;
  title: string;
  onBack: () => void;
}) {
  const { t } = useTranslation("project");
  const [picking, setPicking] = useState(false);
  useSettingsPaneTransition(picking);
  return picking ? (
    <ProjectCatalogPane
      key="picker"
      selection={{ channelId, title: t("selection.title") }}
      onBack={() => setPicking(false)}
    />
  ) : (
    <ProjectCatalogPane
      key="list"
      selection={{ channelId, title, openPicker: () => setPicking(true) }}
      onBack={onBack}
    />
  );
}

function TeamIdentityFields({
  id,
  name,
  description,
}: {
  id: string;
  name: string;
  description: string;
}) {
  const { t } = useTranslation(["team", "waker"]);
  const fieldId = useId();
  const client = useQueryClient();
  const [draft, setDraft] = useState<
    Partial<{ name: string; description: string }>
  >({});
  const saved = { name, description };
  const value = {
    name: draft.name ?? name,
    description: draft.description ?? description,
  };
  const { mutateAsync } = useMutation({
    ...withLocalErrorMutation(updateChannelSettingsMutation()),
  });
  const autosave = useAutosave(
    `team-identity:${id}`,
    saved,
    async (identity) => {
      await mutateAsync({ path: { channelId: id }, body: { identity } });
      const queryKey = getChannelOptions({ path: { channelId: id } }).queryKey;
      await client.cancelQueries({ queryKey });
      client.setQueriesData<GetChannelResponse>({ queryKey }, (current) =>
        current?.channel
          ? { ...current, channel: { ...current.channel, ...identity } }
          : current,
      );
      setDraft((current) => ({
        name: current.name?.trim() === identity.name ? undefined : current.name,
        description:
          current.description?.trim() === identity.description
            ? undefined
            : current.description,
      }));
      void client.invalidateQueries({ queryKey: listChannelsQueryKey() });
    },
  );
  const save = (next: typeof value, delay = 0) => {
    const identity = {
      name: next.name.trim(),
      description: next.description.trim(),
    };
    if (identity.name) autosave.save(identity, delay);
    else autosave.cancelPending();
  };
  const change = (
    field: keyof typeof value,
    text: string,
    composing: boolean,
  ) => {
    setDraft((current) => ({ ...current, [field]: text }));
    if (!composing) save({ ...value, [field]: text }, 650);
  };
  return (
    <form
      className="grid min-w-0 gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        save(value);
      }}
    >
      <div className="grid gap-2">
        <FieldLabel htmlFor={`${fieldId}-name`} required>
          {t("form.name")}
        </FieldLabel>
        <Input
          id={`${fieldId}-name`}
          required
          size="md"
          maxLength={80}
          value={value.name}
          aria-invalid={!value.name.trim()}
          onChange={(e) =>
            change(
              "name",
              e.currentTarget.value,
              "isComposing" in e.nativeEvent &&
                Boolean(e.nativeEvent.isComposing),
            )
          }
          onCompositionEnd={(e) => change("name", e.currentTarget.value, false)}
          onBlur={() => save(value)}
        />
        {!value.name.trim() && (
          <p role="alert" className="type-caption text-destructive">
            {t("form.nameRequired")}
          </p>
        )}
      </div>
      <div className="grid gap-2">
        <FieldLabel htmlFor={`${fieldId}-description`}>
          {t("waker:form.bio")}
        </FieldLabel>
        <Textarea
          id={`${fieldId}-description`}
          size="compact"
          maxLength={1000}
          className="resize-y"
          placeholder={t("form.descriptionPlaceholder")}
          value={value.description}
          onChange={(e) =>
            change(
              "description",
              e.currentTarget.value,
              "isComposing" in e.nativeEvent &&
                Boolean(e.nativeEvent.isComposing),
            )
          }
          onCompositionEnd={(e) =>
            change("description", e.currentTarget.value, false)
          }
          onBlur={() => save(value)}
        />
      </div>
      {autosave.error ? (
        <div className="flex items-center justify-between gap-2">
          <p role="alert" className="text-destructive type-caption">
            {localApiErrorMessage(autosave.error, t("form.saveFailed"))}
          </p>
          <Button
            variant="ghost"
            type="button"
            size="sm"
            onClick={autosave.retry}
          >
            {t("retryLoad")}
          </Button>
        </div>
      ) : null}
    </form>
  );
}
