import { Trash2, type LucideIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { Button } from "./button";

/** 设置行和分组的危险操作入口。实际提交由各自的确认步骤负责。 */
export function SettingsDangerButton({
  children,
  icon: Icon = Trash2,
  ...props
}: Pick<ComponentProps<typeof Button>, "ref" | "disabled" | "onClick"> & {
  children: string;
  icon?: LucideIcon;
}) {
  return (
    <Button {...props} type="button" size="settings" variant="danger-quiet">
      <Icon strokeWidth={1.5} aria-hidden="true" />
      {children}
    </Button>
  );
}
