import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, FolderOpen } from "lucide-react";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsDangerZone,
  SettingsRow,
} from "@/modules/settings";
import type { Waker } from "@/modules/waker";
import {
  changePartnerConversationHistoryMutation,
  getWakerQueryKey,
  listWakersQueryKey,
  updateWakerExecutionPreferencesMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import { listRuntimesOptions } from "@/shared/api/runtime-queries";
import {
  permissionLevelOf,
  permissionLevels,
  permissionLevelTranslationKeys,
} from "@/shared/lib/runtime-permissions";
import { isDesktopRuntime, revealLocalPath } from "@/shared/platform";
import { Avatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { Switch } from "@/shared/ui/switch";
import { mainConversationOptions } from "../api/main-conversation";
import {
  runtimeMaySupportSteering,
  selectableRuntimes,
} from "../model/selectable-runtimes";

export type PartnerHistorySnapshot = {
  version: number;
  defaultSourceId?: string;
  hasHistory: boolean;
  canCompact?: boolean;
};

export function PartnerExecutionSettings({
  waker,
  section,
  history,
  busy,
}: {
  waker: Waker;
  section: "permissions" | "advanced";
  history?: PartnerHistorySnapshot;
  busy: boolean;
}) {
  const { t } = useTranslation(["chat", "common", "waker"]);
  const client = useQueryClient();
  const wakerId = waker.id ?? "";
  const runtimesQuery = useQuery({
    ...listRuntimesOptions(),
    enabled: section === "advanced",
  });
  const [directoryError, setDirectoryError] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    action: "restart" | "clear";
    snapshot: PartnerHistorySnapshot;
  }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const update = useMutation({
    ...withLocalErrorMutation(updateWakerExecutionPreferencesMutation()),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({
          queryKey: getWakerQueryKey({ path: { wakerId } }),
        }),
        client.invalidateQueries({ queryKey: listWakersQueryKey() }),
      ]),
  });
  const changeHistory = useMutation({
    ...withLocalErrorMutation(changePartnerConversationHistoryMutation()),
    onSettled: () => {
      const subject = { subjectType: "waker" as const, subjectId: wakerId };
      return Promise.all([
        client.invalidateQueries({
          queryKey: mainConversationOptions(subject).queryKey,
        }),
        client.invalidateQueries({
          queryKey: mainConversationOptions(subject, true).queryKey,
        }),
      ]);
    },
  });
  const disabled = !wakerId || update.isPending;
  const change = (body: NonNullable<typeof update.variables>["body"]) =>
    update.mutate({ path: { wakerId }, body });
  const confirmHistory = (
    action: "restart" | "clear",
    button: HTMLButtonElement,
  ) => {
    if (!history) return;
    trigger.current = button;
    changeHistory.reset();
    setConfirmation({ action, snapshot: history });
  };
  const restarting = confirmation?.action === "restart";
  const onboardingPending = waker.onboardingStatus === "pending";
  const changeDisabled =
    !wakerId ||
    !history ||
    busy ||
    changeHistory.isPending ||
    onboardingPending;
  let startHint = t("settingsRestartConversationHint");
  if (onboardingPending) startHint = t("settingsHistoryOnboarding");
  else if (busy) startHint = t("settingsHistoryBusy");
  else if (!history) startHint = t("settingsHistoryUnavailable");
  const commandError = changeHistory.error ? (
    <p role="alert" className="text-destructive type-caption">
      {localApiErrorMessage(changeHistory.error, t("settingsHistoryError"))}
    </p>
  ) : null;
  const preferencesError = update.error ? (
    <p role="alert" className="text-destructive type-caption">
      {localApiErrorMessage(update.error, t("waker:form.saveError"))}
    </p>
  ) : null;
  if (section === "permissions") {
    return (
      <div className="grid gap-4">
        <SettingsCard>
          <SettingsRow
            grouped
            title={t("settingsDefaultPermission")}
            description={t("settingsDefaultPermissionHint")}
          >
            <Select
              value={
                permissionLevelOf(waker.defaultPermissionLevel) ?? "inherit"
              }
              disabled={disabled}
              onValueChange={(level) =>
                change({
                  defaultPermissionLevel: permissionLevelOf(level) ?? "",
                })
              }
            >
              <SelectTrigger aria-label={t("settingsDefaultPermission")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">
                  {t("settingsInheritApplication")}
                </SelectItem>
                {permissionLevels.map((level) => (
                  <SelectItem key={level} value={level}>
                    {t(`common:${permissionLevelTranslationKeys[level].label}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsCard>
        {preferencesError}
      </div>
    );
  }
  const directory = waker.workspaceDirectory;
  const runtimes = selectableRuntimes(runtimesQuery.data?.resources ?? []);
  const runtimeId =
    waker.defaultModel?.runtimeId ||
    runtimes.find((item) => item.isDefault)?.id ||
    runtimes[0]?.id;
  const canSteer = runtimeMaySupportSteering(
    runtimes.find((item) => item.id === runtimeId),
  );
  return (
    <div className="grid gap-4">
      <SettingsCard>
        <SettingsRow grouped inlineActions title={t("settingsBusyInput")}>
          {canSteer ? (
            <Select
              value={waker.busyInputMode || "inherit"}
              disabled={disabled}
              onValueChange={(value) =>
                change({ busyInputMode: value === "inherit" ? "" : value })
              }
            >
              <SelectTrigger aria-label={t("settingsBusyInput")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">
                  {t("settingsInheritApplication")}
                </SelectItem>
                <SelectItem value="queue">{t("settingsBusyQueue")}</SelectItem>
                <SelectItem value="steer">{t("settingsBusySteer")}</SelectItem>
              </SelectContent>
            </Select>
          ) : (
            <span className="text-content-secondary type-body">
              {t("settingsBusyQueue")}
            </span>
          )}
        </SettingsRow>
        {directory ? (
          <SettingsRow
            grouped
            inlineActions
            title={t("workspace.spaceDirectory")}
            content={
              <p className="text-content-secondary type-caption break-all">
                {directory}
              </p>
            }
          >
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t("settingsCopyDirectory")}
              title={t("settingsCopyDirectory")}
              onClick={() => {
                setDirectoryError(false);
                void navigator.clipboard
                  .writeText(directory)
                  .catch(() => setDirectoryError(true));
              }}
            >
              <Copy />
            </Button>
            {isDesktopRuntime() ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label={t("settingsOpenDirectory")}
                title={t("settingsOpenDirectory")}
                onClick={() => {
                  setDirectoryError(false);
                  void revealLocalPath(directory).then(
                    (result) => setDirectoryError(!result),
                    () => setDirectoryError(true),
                  );
                }}
              >
                <FolderOpen />
              </Button>
            ) : null}
          </SettingsRow>
        ) : null}
      </SettingsCard>
      {directoryError ? (
        <p className="text-destructive type-caption" role="alert">
          {t("settingsDirectoryError")}
        </p>
      ) : null}
      <SettingsCard>
        <SettingsRow
          grouped
          inlineActions
          title={t("settingsRestartConversation")}
          description={startHint}
        >
          <Button
            size="settings"
            variant="ghost"
            disabled={changeDisabled}
            loading={
              changeHistory.isPending &&
              changeHistory.variables?.body.action === "restart"
            }
            onClick={(event) => confirmHistory("restart", event.currentTarget)}
          >
            {t("settingsStartConversation")}
          </Button>
        </SettingsRow>
        <SettingsRow
          grouped
          inlineActions
          title={t("settingsAutoRenew")}
          description={t("settingsAutoRenewHint")}
        >
          <Switch
            hitArea="comfortable"
            aria-label={t("settingsAutoRenew")}
            checked={Boolean(waker.autoRenewDefaultConversation)}
            disabled={disabled}
            onClick={() =>
              change({
                autoRenewDefaultConversation:
                  !waker.autoRenewDefaultConversation,
              })
            }
          />
        </SettingsRow>
        <SettingsRow grouped inlineActions title={t("settingsPlanBeforeWork")}>
          <Switch
            hitArea="comfortable"
            aria-label={t("settingsPlanBeforeWork")}
            checked={Boolean(waker.planBeforeLongWork)}
            disabled={disabled}
            onClick={() =>
              change({ planBeforeLongWork: !waker.planBeforeLongWork })
            }
          />
        </SettingsRow>
        <SettingsRow
          grouped
          inlineActions
          title={t("settingsBuiltinMemory")}
          description={t("settingsBuiltinMemoryHint")}
        >
          <Switch
            hitArea="comfortable"
            aria-label={t("settingsBuiltinMemory")}
            checked={!waker.builtinMemoryDisabled}
            disabled={disabled}
            onClick={() =>
              change({ builtinMemoryDisabled: !waker.builtinMemoryDisabled })
            }
          />
        </SettingsRow>
      </SettingsCard>
      {preferencesError}
      <SettingsDangerZone
        title={t("settingsDangerZone")}
        actionTitle={t("settingsClearHistory")}
        description={t("settingsClearHistoryHint")}
        action={
          <Button
            type="button"
            size="settings"
            variant="catalog-danger"
            disabled={changeDisabled || !history?.hasHistory}
            onClick={(event) => confirmHistory("clear", event.currentTarget)}
          >
            {t("common:delete")}
          </Button>
        }
      />
      <Dialog
        open={Boolean(confirmation)}
        onOpenChange={(open) => {
          if (!open && !changeHistory.isPending) setConfirmation(undefined);
        }}
      >
        <DialogContent
          title={
            restarting ? (
              <span className="flex items-center gap-3">
                <Avatar
                  name={waker.name || t("wakerFallback")}
                  src={waker.avatar}
                  size="md"
                  animated={false}
                />
                {t("settingsRestartConfirmTitle", {
                  name: waker.name || t("wakerFallback"),
                })}
              </span>
            ) : (
              t("settingsClearHistory")
            )
          }
          description={t(
            restarting
              ? "settingsRestartConfirmHint"
              : "settingsClearHistoryHint",
          )}
          onOpenAutoFocus={(event) => {
            const target = event.currentTarget;
            if (target instanceof HTMLElement) {
              event.preventDefault();
              target
                .querySelector<HTMLButtonElement>("[data-dialog-cancel]")
                ?.focus();
            }
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          {commandError}
          <DialogFooter>
            <Button
              data-dialog-cancel
              variant="ghost"
              disabled={changeHistory.isPending}
              onClick={() => setConfirmation(undefined)}
            >
              {t("common:cancel")}
            </Button>
            <Button
              variant={restarting ? "primary" : "danger"}
              disabled={changeDisabled}
              loading={changeHistory.isPending}
              onClick={() => {
                if (!confirmation) return;
                changeHistory.mutate(
                  {
                    path: { subjectType: "waker", subjectId: wakerId },
                    body: {
                      action: confirmation.action,
                      historyVersion: confirmation.snapshot.version,
                      defaultSourceId: confirmation.snapshot.defaultSourceId,
                    },
                  },
                  { onSuccess: () => setConfirmation(undefined) },
                );
              }}
            >
              {t(restarting ? "settingsRestartConfirm" : "common:delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
