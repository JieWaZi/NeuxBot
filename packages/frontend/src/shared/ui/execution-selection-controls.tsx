import type { PermissionLevel } from "@/shared/lib/runtime-permissions";
import { ExecutionPermissionPicker } from "./execution-permission-picker";

export function ExecutionPermissionControl({
  selectedPermissionLevel,
  placeholder,
  supportedPermissions,
  onChange,
  disabled = false,
  iconOnly = false,
  align = "end",
  triggerClassName,
  note,
}: {
  selectedPermissionLevel?: PermissionLevel;
  placeholder?: string;
  supportedPermissions: ReadonlySet<PermissionLevel>;
  onChange: (level: PermissionLevel) => void;
  disabled?: boolean;
  iconOnly?: boolean;
  align?: "start" | "end";
  triggerClassName?: string;
  note?: string;
}) {
  return (
    <ExecutionPermissionPicker
      value={selectedPermissionLevel}
      placeholder={placeholder}
      supported={supportedPermissions}
      onChange={onChange}
      disabled={disabled}
      iconOnly={iconOnly}
      align={align}
      triggerClassName={triggerClassName}
      note={note}
    />
  );
}
