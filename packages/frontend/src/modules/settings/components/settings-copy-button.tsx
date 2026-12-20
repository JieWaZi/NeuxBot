import { Check, Copy } from "lucide-react";
import { Button } from "@/shared/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/shared/ui/tooltip";

/** 只接收操作名称和复制结果，密钥与授权码由所属界面持有。 */
export function SettingsCopyButton({
  label,
  copied,
  disabled,
  showLabel,
  onClick,
}: {
  label: string;
  copied: boolean;
  disabled?: boolean;
  showLabel?: boolean;
  onClick: () => void;
}) {
  const button = (
    <Button
      type="button"
      variant={showLabel ? "settings-outline" : "ghost"}
      size={showLabel ? "settings" : "icon-sm"}
      className="shrink-0"
      disabled={disabled}
      aria-label={label}
      onClick={onClick}
    >
      {copied ? (
        <Check
          className="settings-copy-success"
          strokeWidth={1.5}
          aria-hidden
        />
      ) : (
        <Copy strokeWidth={1.5} aria-hidden />
      )}
      {showLabel && label}
    </Button>
  );
  if (showLabel) return button;
  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{button}</TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
