import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Copy, FolderOpen } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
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
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import {
  permissionLevelOf,
  permissionLevels,
  permissionLevelTranslationKeys,
} from "@/shared/lib/runtime-permissions";
import { isDesktopRuntime, revealLocalPath } from "@/shared/platform";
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

export type PartnerHistorySnapshot = {
  version: number;
  defaultSourceId?: string;
  hasDefaultSource: boolean;
  hasHistory: boolean;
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
  const navigate = useNavigate();
  const wakerId = waker.id ?? "";
  const [directoryError, setDirectoryError] = useState(false);
  const [confirmation, setConfirmation] = useState<PartnerHistorySnapshot>();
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
    onSuccess: () => setConfirmation(undefined),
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
  const openDefaultConversation = () =>
    navigate(
      mainConversationHref({
        kind: "waker",
        id: wakerId,
        defaultConversation: true,
      }),
    );
  const run = (action: "restart" | "clear", snapshot: PartnerHistorySnapshot) =>
    changeHistory.mutate(
      {
        path: { subjectType: "waker", subjectId: wakerId },
        body: {
          action,
          historyVersion: snapshot.version,
          defaultSourceId: snapshot.defaultSourceId,
        },
      },
      { onSuccess: action === "restart" ? openDefaultConversation : undefined },
    );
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
  return (
    <div className="grid gap-4">
      <SettingsCard>
        <SettingsRow grouped inlineActions title={t("settingsBusyInput")}>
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
            onClick={() => {
              if (!history) return;
              if (history.hasDefaultSource) run("restart", history);
              else void openDefaultConversation();
            }}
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
      {!confirmation && commandError}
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
            onClick={() => {
              changeHistory.reset();
              setConfirmation(history);
            }}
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
          title={t("settingsClearHistory")}
          description={t("settingsClearHistoryHint")}
        >
          {commandError}
          <DialogFooter>
            <Button
              variant="ghost"
              disabled={changeHistory.isPending}
              onClick={() => setConfirmation(undefined)}
            >
              {t("common:cancel")}
            </Button>
            <Button
              variant="danger"
              disabled={changeHistory.isPending}
              onClick={() => {
                if (confirmation) run("clear", confirmation);
              }}
            >
              {t("common:delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
