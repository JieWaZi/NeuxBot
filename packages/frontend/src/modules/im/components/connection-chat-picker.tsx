import { useTranslation } from "react-i18next";
import { SettingsFieldGroup, SettingsFieldRow } from "@/modules/settings";
import { SettingsSelect } from "@/shared/ui/settings-select";
import type { IMBinding } from "../types";
import { BindingStatus } from "./connection-status";

export function ConnectionChatPicker({
  bindings,
  binding,
  disabled = false,
  onSelect,
}: {
  bindings: IMBinding[];
  binding: IMBinding;
  disabled?: boolean;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation("im");
  return (
    <SettingsFieldGroup title={t("chatAccess")} description={t("chatNameHint")}>
      <SettingsFieldRow label={t("name")}>
        {bindings.length > 1 ? (
          <SettingsSelect
            className="ui-ss-select"
            aria-label={t("chooseChatAccess")}
            value={binding.id}
            onChange={onSelect}
            options={bindings.map((item) => ({
              value: item.id || "",
              label: item.name || item.externalChatId || t("chatAccess"),
            }))}
            disabled={disabled}
          />
        ) : (
          <p className="type-ui text-content-secondary [overflow-wrap:anywhere]">
            {binding.name || binding.externalChatId || t("chatAccess")}
          </p>
        )}
      </SettingsFieldRow>
      <SettingsFieldRow label={t("authorization")}>
        <BindingStatus binding={binding} />
      </SettingsFieldRow>
    </SettingsFieldGroup>
  );
}
