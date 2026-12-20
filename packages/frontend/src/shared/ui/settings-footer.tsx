import type { ComponentProps } from "react";
import { cn } from "@/shared/lib/cn";

/** 设置与资源表单使用相同的保存栏，挂载位置由各自的页面宿主管理。 */
export function SettingsFooter({
  className,
  children,
  ...props
}: ComponentProps<"footer">) {
  return (
    <footer {...props} className={cn("settings-footer shrink-0", className)}>
      <div className="settings-footer-inner flex flex-wrap items-center justify-between gap-3 py-3">
        {children}
      </div>
    </footer>
  );
}
