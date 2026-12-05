import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  SettingsCard,
  SettingsDangerZone,
  SettingsRow,
} from "@/modules/settings";
import { changeTeamConversationHistoryMutation } from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { Dialog, DialogContent, DialogFooter } from "@/shared/ui/dialog";
import {
  mainConversationOptions,
  type ConversationSubject,
} from "../api/main-conversation";
import type { PartnerHistorySnapshot } from "./partner-execution-settings";

type HistoryAction = "restart" | "clear" | "compact";

export function TeamConversationHistorySettings({
  subject,
  name,
  history,
  busy,
}: {
  subject: ConversationSubject;
  name: string;
  history?: PartnerHistorySnapshot;
  busy: boolean;
}) {
  const { t } = useTranslation(["chat", "common"]);
  const client = useQueryClient();
  const [confirm, setConfirm] = useState<{
    action: "restart" | "clear";
    version: number;
  }>();
  const trigger = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const historyMutation = useMutation({
    ...withLocalErrorMutation(changeTeamConversationHistoryMutation()),
    onSettled: () =>
      Promise.all([
        client.invalidateQueries({
          queryKey: mainConversationOptions(subject).queryKey,
        }),
        client.invalidateQueries({
          queryKey: mainConversationOptions(subject, true).queryKey,
        }),
      ]),
  });
  const run = (action: HistoryAction, historyVersion: number) => {
    historyMutation.mutate(
      {
        path: { teamId: subject.subjectId },
        query: subject.conversationId
          ? { conversationId: subject.conversationId }
          : undefined,
        body: { action, historyVersion },
      },
      { onSuccess: () => setConfirm(undefined) },
    );
  };
  const ask = (action: "restart" | "clear", button: HTMLButtonElement) => {
    if (!history) return;
    trigger.current = button;
    historyMutation.reset();
    setConfirm({ action, version: history.version });
  };
  const disabled = !history || busy || historyMutation.isPending;
  const restart = confirm?.action === "restart";
  const compacted = historyMutation.data?.compacted ?? 0;
  const compactFailures = historyMutation.data?.failed ?? 0;
  const error = historyMutation.isError ? (
    <p role="alert" className="text-destructive type-body">
      {localApiErrorMessage(historyMutation.error, t("settingsHistoryError"))}
    </p>
  ) : null;

  return (
    <>
      <SettingsCard>
        <SettingsRow
          grouped
          inlineActions
          title={t("settingsRestartConversation")}
          description={t(
            busy ? "settingsHistoryBusy" : "teamSettingsHistoryRestartHint",
          )}
        >
          <Button
            size="settings"
            variant="ghost"
            disabled={disabled || !history?.hasHistory}
            onClick={(event) => ask("restart", event.currentTarget)}
          >
            {t("settingsStartConversation")}
          </Button>
        </SettingsRow>
        <SettingsRow
          grouped
          inlineActions
          title={t("teamSettingsHistoryCompact")}
          description={t(
            history?.canCompact
              ? "teamSettingsHistoryCompactHint"
              : "teamSettingsHistoryCompactUnavailable",
          )}
        >
          <Button
            size="settings"
            variant="ghost"
            disabled={disabled || !history?.canCompact}
            onClick={() => history && run("compact", history.version)}
          >
            {t("teamSettingsHistoryCompactAction")}
          </Button>
        </SettingsRow>
      </SettingsCard>
      {!confirm ? error : null}
      {historyMutation.isSuccess &&
      historyMutation.variables?.body.action === "compact" ? (
        <p role="status" className="type-body text-content-secondary">
          {compactFailures
            ? t("teamSettingsHistoryPartiallyCompacted", {
                compacted,
                failed: compactFailures,
              })
            : t("teamSettingsHistoryCompacted")}
        </p>
      ) : null}
      <SettingsDangerZone
        title={t("settingsDangerZone")}
        actionTitle={t("settingsClearHistory")}
        description={t("teamSettingsHistoryClearHint")}
        action={
          <Button
            size="settings"
            variant="catalog-danger"
            disabled={disabled || !history?.hasHistory}
            onClick={(event) => ask("clear", event.currentTarget)}
          >
            {t("common:delete")}
          </Button>
        }
      />
      <Dialog
        open={Boolean(confirm)}
        onOpenChange={(open) => {
          if (!open && !historyMutation.isPending) {
            setConfirm(undefined);
            historyMutation.reset();
          }
        }}
      >
        <DialogContent
          size="sm"
          title={
            restart
              ? t("teamSettingsHistoryRestartConfirm", { name })
              : t("settingsClearHistory")
          }
          description={t(
            restart
              ? "teamSettingsHistoryRestartHint"
              : "teamSettingsHistoryClearHint",
          )}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            cancel.current?.focus();
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus();
          }}
        >
          {error ? <div className="px-6 pb-4">{error}</div> : null}
          <DialogFooter>
            <Button
              ref={cancel}
              variant="ghost"
              disabled={historyMutation.isPending}
              onClick={() => {
                setConfirm(undefined);
                historyMutation.reset();
              }}
            >
              {t("common:cancel")}
            </Button>
            <Button
              variant={restart ? "primary" : "danger"}
              disabled={!history || busy || !confirm}
              loading={historyMutation.isPending}
              onClick={() => confirm && run(confirm.action, confirm.version)}
            >
              {t(restart ? "settingsRestartConfirm" : "common:delete")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
