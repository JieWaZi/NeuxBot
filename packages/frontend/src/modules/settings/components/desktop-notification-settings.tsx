import type {
  HostService,
  NotificationPreferences,
} from "@neuxbot/platform-contracts/services";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { platform } from "@/shared/platform/provider";
import { Button } from "@/shared/ui/button";
import { Moon, Bell, User } from "lucide-react";
import { SettingsSelect } from "@/shared/ui/settings-select";
import { Skeleton } from "@/shared/ui/skeleton";
import { Switch } from "@/shared/ui/switch";
import {
  SettingsCard,
  SettingsGroup,
  SettingsInset,
  SettingsRow,
} from "./settings-section-layout";

type NotificationHost = {
  get: NonNullable<HostService["get_notification_preferences"]>;
  set: NonNullable<HostService["set_notification_preferences"]>;
  sendTest?: HostService["send_test_notification"];
  openSystemSettings?: HostService["open_notification_settings"];
};
const preferencesKey = ["desktop-notification-preferences"] as const;
const modes = ["all", "needs-me", "off"] as const;

export function DesktopNotificationSettings() {
  const { t } = useTranslation("notification");
  const host = platform().host;
  return (
    <>
      {host.get_notification_preferences &&
      host.set_notification_preferences ? (
        <NotificationSettings
          get={host.get_notification_preferences}
          set={host.set_notification_preferences}
          sendTest={host.send_test_notification}
          openSystemSettings={host.open_notification_settings}
        />
      ) : (
        <SettingsGroup title={t("preferences.desktop")}>
          <SettingsCard>
            <SettingsRow grouped title={t("preferences.desktopOnly")} />
          </SettingsCard>
        </SettingsGroup>
      )}
    </>
  );
}

function NotificationSettings({
  get,
  set,
  sendTest,
  openSystemSettings,
}: NotificationHost) {
  const { t } = useTranslation("notification");
  const client = useQueryClient();
  const query = useQuery({
    queryKey: preferencesKey,
    queryFn: () => get(),
    retry: false,
  });
  const change = useMutation({
    mutationFn: (next: NotificationPreferences) => set(next),
    onSuccess: (data) => client.setQueryData(preferencesKey, data),
  });
  const test = useMutation({ mutationFn: async () => sendTest?.() });
  const systemSettings = useMutation({
    mutationFn: async () => openSystemSettings?.(),
  });
  const settings = query.data;
  const icons = {
    all: Bell,
    "needs-me": User,
    off: Moon,
  };

  return (
    <>
      <SettingsGroup title={t("preferences.range")}>
        <SettingsCard>
          <SettingsRow
            grouped
            title={t("preferences.mode")}
            description={t("preferences.modeHelp")}
            aria-busy={query.isPending || undefined}
          >
            {settings ? (
              <SettingsSelect
                className="ui-sn-select"
                aria-label={t("preferences.mode")}
                value={settings.mode}
                disabled={change.isPending}
                options={modes.map((mode) => {
                  const Icon = icons[mode];
                  return {
                    value: mode,
                    icon: <Icon size={16} strokeWidth={1.5} aria-hidden />,
                    label: t(`preferences.${mode}`),
                  };
                })}
                onChange={(value) => {
                  const mode = modes.find((item) => item === value);
                  if (mode && mode !== settings.mode)
                    change.mutate({ ...settings, mode });
                }}
              />
            ) : query.isPending ? (
              <div role="status" aria-label={t("preferences.loading")}>
                <Skeleton className="h-control-md w-44" />
              </div>
            ) : (
              <Button
                variant="ghost"
                size="settings"
                disabled={query.isFetching}
                onClick={() => void query.refetch()}
              >
                {t("preferences.retry")}
              </Button>
            )}
          </SettingsRow>
        </SettingsCard>
      </SettingsGroup>
      <SettingsGroup title={t("preferences.desktop")}>
        <SettingsCard>
          <SettingsRow
            grouped
            title={t("preferences.sendDesktop")}
            description={t("preferences.desktopHelp")}
          >
            {settings ? (
              <Switch
                aria-label={t("preferences.sendDesktop")}
                hitArea="comfortable"
                checked={settings.enabled}
                disabled={change.isPending}
                onClick={() =>
                  change.mutate({ ...settings, enabled: !settings.enabled })
                }
              />
            ) : query.isPending ? (
              <Skeleton className="size-control-md" />
            ) : null}
          </SettingsRow>
          <SettingsRow
            grouped
            title={t("preferences.preview")}
            description={
              settings?.mode === "off"
                ? t("preferences.previewOff")
                : settings && !settings.enabled
                  ? t("preferences.previewDesktop")
                  : undefined
            }
          >
            {settings ? (
              <Switch
                aria-label={t("preferences.preview")}
                hitArea="comfortable"
                checked={settings.preview}
                disabled={
                  !settings.enabled ||
                  settings.mode === "off" ||
                  change.isPending
                }
                onClick={() =>
                  change.mutate({ ...settings, preview: !settings.preview })
                }
              />
            ) : query.isPending ? (
              <Skeleton className="size-control-md" />
            ) : null}
          </SettingsRow>
          {settings?.enabled && settings.mode !== "off" && (
            <SettingsInset
              title={t("preferences.example")}
              description={t(
                settings.preview
                  ? "preferences.previewHelp"
                  : "preferences.hiddenHelp",
              )}
              visual={
                <div
                  className="settings-notice"
                  data-private={!settings.preview || undefined}
                >
                  <span>
                    <Bell size={16} strokeWidth={1.5} />
                  </span>
                  <b>NeuxBot</b>
                  <small key={String(settings.preview)}>
                    {settings.preview
                      ? t("preferences.exampleMessage")
                      : t("preferences.hiddenMessage")}
                  </small>
                </div>
              }
            />
          )}
        </SettingsCard>
      </SettingsGroup>
      {sendTest || openSystemSettings ? (
        <SettingsGroup title={t("preferences.test")}>
          <SettingsCard>
            <SettingsRow
              grouped
              title={t("preferences.check")}
              description={t("preferences.testHelp")}
              content={
                test.isError || systemSettings.isError ? (
                  <div role="alert" className="text-destructive type-ui mt-2">
                    {test.isError ? <p>{t("preferences.testFailed")}</p> : null}
                    {systemSettings.isError ? (
                      <p>{t("preferences.openSettingsFailed")}</p>
                    ) : null}
                  </div>
                ) : null
              }
            >
              {openSystemSettings ? (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={systemSettings.isPending}
                  onClick={() => systemSettings.mutate()}
                >
                  {t("preferences.openSystemSettings")}
                </Button>
              ) : null}
              {sendTest && (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={test.isPending}
                  onClick={() => test.mutate()}
                >
                  <Bell size={15} strokeWidth={1.5} aria-hidden />
                  {t("preferences.sendTest")}
                </Button>
              )}
            </SettingsRow>
          </SettingsCard>
        </SettingsGroup>
      ) : null}
      {query.isError || change.isError ? (
        <p role="alert" className="text-destructive type-ui">
          {t(query.isError ? "preferences.loadFailed" : "preferences.failed")}
        </p>
      ) : null}
    </>
  );
}
