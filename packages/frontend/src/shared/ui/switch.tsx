import { SwitchTrack } from "#affectui/switch-clean";
import type { ButtonHTMLAttributes } from "react";

import { cn } from "@/shared/lib/cn";

type SwitchProps = Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "aria-checked" | "role"
> & {
  checked: boolean;
  hitArea?: "default" | "comfortable";
};

export function Switch({
  checked,
  hitArea = "default",
  className,
  disabled,
  ...props
}: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={cn(
        "group/switch size-control-hit-target inline-grid shrink-0 cursor-pointer place-items-center rounded-full outline-none disabled:cursor-not-allowed disabled:opacity-45",
        hitArea === "comfortable" && "pointer-coarse:size-control-lg",
        className,
      )}
      {...props}
    >
      <SwitchTrack
        track={cn(
          "outline-ring duration-quick h-5 w-8 outline-offset-2 group-focus-visible/switch:outline-2",
          checked
            ? "bg-control-switch-track-checked group-enabled/switch:group-hover/switch:bg-control-switch-track-checked-hover"
            : "bg-control-switch-track group-enabled/switch:group-hover/switch:bg-control-switch-track-hover",
        )}
        thumb={cn(
          "shadow-control-switch duration-quick size-4 dark:shadow-none",
          checked
            ? "bg-control-switch-thumb-checked"
            : "bg-control-switch-thumb",
        )}
      />
    </button>
  );
}
