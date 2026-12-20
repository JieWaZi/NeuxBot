import { StorageConfirmation } from "./storage-confirmation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { Switch } from "@/shared/ui/switch";
import { SettingsSelect } from "@/shared/ui/settings-select";
import {
  reviewChats,
  savePolicy,
  storageKeys,
  storagePolicyOptions,
} from "../api/storage";
import { storageDate, StorageError, StorageLoading } from "./storage-feedback";
import {
  SettingsGroup,
  SettingsCard,
  SettingsRow,
} from "./settings-section-layout";

type Decision = { kind: "enable" | "shorten"; days: number; revision: number };
const presets = [15, 30, 60, 90];

function RetentionConfirm({
  decision,
  disabled,
  onClose,
  onDone,
}: {
  decision: Decision;
  disabled: boolean;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("storage");
  const submit = useMutation({
    mutationFn: async () => {
      const { id } = await reviewChats(decision.days);
      if (!id) throw new Error();
      await savePolicy(true, decision.days, decision.revision, id);
    },
    onSuccess: onDone,
  });
  return (
    <StorageConfirmation
      title={t("policyTitle")}
      description={t("policyImpact", { days: decision.days })}
      confirm={
        submit.isError
          ? undefined
          : t(decision.kind === "enable" ? "enableConfirm" : "shortenConfirm")
      }
      pending={submit.isPending}
      disabled={disabled}
      error={submit.error}
      onConfirm={() => submit.mutate()}
      onClose={onClose}
    />
  );
}

export function StorageRetentionSettings({
  active,
  disabled,
}: {
  active: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation("storage");
  const client = useQueryClient();
  const policy = useQuery({ ...storagePolicyOptions(), enabled: active });
  const saved = policy.data;
  const [decision, setDecision] = useState<Decision>();
  const [custom, setCustom] = useState<string>();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: storageKeys.policy });
  };
  const save = useMutation({
    mutationFn: ({
      enabled,
      days,
      revision,
    }: {
      enabled: boolean;
      days: number;
      revision: number;
    }) => savePolicy(enabled, days, revision),
    onSettled: refresh,
    onSuccess: () => setCustom(undefined),
  });
  const days = saved?.retentionDays ?? 15;
  function configure(enabled: boolean, nextDays: number) {
    if (!saved || saved.revision == null) return;
    save.reset();
    if (enabled && (!saved.enabled || nextDays < days)) {
      setDecision({
        kind: saved.enabled ? "shorten" : "enable",
        days: nextDays,
        revision: saved.revision,
      });
    } else save.mutate({ enabled, days: nextDays, revision: saved.revision });
  }
  const customDays = Number(custom);
  const valid =
    Number.isInteger(customDays) && customDays >= 1 && customDays <= 3650;
  const blocked =
    disabled || saved?.valid === false || save.isPending || Boolean(decision);
  return (
    <SettingsGroup title={t("policy")}>
      {policy.isPending ? <StorageLoading /> : null}
      {policy.isError ? (
        <StorageError
          error={policy.error}
          retry={() => void policy.refetch()}
          stale={Boolean(saved)}
        />
      ) : null}
      {saved ? (
        <SettingsCard>
          <SettingsRow
            grouped
            title={t("enabled")}
            description={
              saved.enabled && saved.nextCheckAt
                ? t("nextCheck", { time: storageDate(saved.nextCheckAt) })
                : t("protectedChats")
            }
          >
            <Switch
              aria-label={t("enabled")}
              checked={Boolean(saved.enabled)}
              disabled={blocked}
              onClick={() => configure(!saved.enabled, days)}
            />
          </SettingsRow>
          <SettingsRow grouped title={t("days")}>
            <SettingsSelect
              className="ui-ss-select"
              aria-label={t("days")}
              options={[
                ...presets.map((days) => ({
                  value: String(days),
                  label: t("daysValue", { days }),
                })),
                { value: "custom", label: t("custom") },
              ]}
              value={
                custom !== undefined || !presets.includes(days)
                  ? "custom"
                  : String(days)
              }
              disabled={blocked}
              onChange={(value) => {
                if (value === "custom") {
                  setCustom(String(days));
                  return;
                }
                setCustom(undefined);
                configure(Boolean(saved.enabled), Number(value));
              }}
            />
            {custom !== undefined || !presets.includes(days) ? (
              <div className="ui-ss-rise flex min-w-0 flex-wrap items-center gap-2">
                <Input
                  className="min-w-0 flex-1 basis-24"
                  type="number"
                  aria-invalid={custom !== undefined && !valid}
                  min={1}
                  max={3650}
                  step={1}
                  placeholder="15"
                  aria-label={t("customDays")}
                  value={custom ?? String(days)}
                  disabled={blocked}
                  onChange={(event) => setCustom(event.target.value)}
                />
                <Button
                  size="settings"
                  variant="settings-outline"
                  disabled={blocked || !valid || customDays === days}
                  onClick={() => configure(Boolean(saved.enabled), customDays)}
                >
                  {t("save")}
                </Button>
              </div>
            ) : null}
          </SettingsRow>
          {custom !== undefined && !valid ? (
            <p role="alert" className="type-ui text-danger px-4 pb-3">
              {t("range")}
            </p>
          ) : null}
          {decision ? (
            <RetentionConfirm
              decision={decision}
              disabled={disabled}
              onClose={() => {
                setDecision(undefined);
                void policy.refetch();
              }}
              onDone={() => {
                setDecision(undefined);
                setCustom(undefined);
                refresh();
              }}
            />
          ) : null}
        </SettingsCard>
      ) : null}
      {saved?.valid === false ? (
        <p role="alert" className="type-body text-danger">
          {t("policyInvalid")}
        </p>
      ) : null}
      {save.isError ? <StorageError error={save.error} /> : null}
    </SettingsGroup>
  );
}
