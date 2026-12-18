import { ComposerApproval } from "#affectui/chat-composer-clean";
import { useTranslation } from "react-i18next";

import {
  permissionLevelTranslationKeys,
  permissionLevels,
  type PermissionLevel,
} from "@/shared/lib/runtime-permissions";
import { NativeOverlayPresence } from "@/shared/ui/native-overlay";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";

const approvalMode = {
  default: "ask",
  auto: "auto",
  "full-access": "full",
} as const satisfies Record<PermissionLevel, string>;

type ExecutionPermissionPickerProps = {
  value?: PermissionLevel;
  placeholder?: string;
  supported: ReadonlySet<PermissionLevel>;
  disabled?: boolean;
  ariaLabel?: string;
  iconOnly?: boolean;
  hitArea?: "default" | "comfortable";
  align?: "start" | "end";
  triggerClassName?: string;
  note?: string;
  onChange: (value: PermissionLevel) => void;
};

export function ExecutionPermissionPicker({
  value,
  placeholder,
  supported,
  disabled = false,
  ariaLabel,
  iconOnly = true,
  hitArea = "default",
  align = "start",
  triggerClassName,
  note,
  onChange,
}: ExecutionPermissionPickerProps) {
  const { t } = useTranslation("common");
  const active = useRouteSceneActive();
  const selectedLabel = value
    ? t(permissionLevelTranslationKeys[value].label)
    : (placeholder ?? t("executionSelection.permission"));
  const options = permissionLevels.filter((level) => supported.has(level));

  return (
    <ComposerApproval
      mode={{
        id: value ? approvalMode[value] : undefined,
        label: selectedLabel,
      }}
      choices={options.map((level) => {
        const { label, description } = permissionLevelTranslationKeys[level];
        return {
          id: approvalMode[level],
          label: t(label),
          description: t(description),
        };
      })}
      label={t("permission.pickerAria", { name: selectedLabel })}
      triggerLabel={ariaLabel}
      note={note}
      disabled={disabled || !active}
      iconOnly={iconOnly}
      comfortable={hitArea === "comfortable"}
      align={align}
      triggerClassName={triggerClassName}
      overlay={<NativeOverlayPresence />}
      onApprovalChange={(id) => {
        const level = options.find((option) => approvalMode[option] === id);
        if (level) onChange(level);
      }}
    />
  );
}
