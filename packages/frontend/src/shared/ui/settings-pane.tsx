import { ChevronLeft, type LucideIcon } from "lucide-react";
import type { ComponentProps, MouseEventHandler, ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/cn";
import { Button } from "./button";
import { DialogFooter } from "./dialog";
import { SearchField } from "./search-field";
import { Tooltip, TooltipContent, TooltipTrigger } from "./tooltip";

type SettingsPaneHeaderAction = {
  label: string;
  icon: LucideIcon;
  onClick: MouseEventHandler<HTMLButtonElement>;
};

export function SettingsPaneHeader({
  title,
  onBack,
  action,
  secondaryAction,
  backDisabled,
  autoFocus,
}: {
  title: ReactNode;
  onBack: () => void;
  action?: SettingsPaneHeaderAction;
  secondaryAction?: ReactNode;
  backDisabled?: boolean;
  autoFocus?: boolean;
}) {
  const { t } = useTranslation("common");
  const backLabel = t("titlebar.back");
  const ActionIcon = action?.icon;
  return (
    <header
      className={cn(
        "border-border-subtle grid shrink-0 items-center gap-2 border-b px-4 py-1",
        secondaryAction && action
          ? "grid-cols-[calc(var(--spacing-control-md)*2_+_var(--spacing))_minmax(0,1fr)_calc(var(--spacing-control-md)*2_+_var(--spacing))]"
          : "grid-cols-[var(--spacing-control-md)_minmax(0,1fr)_var(--spacing-control-md)]",
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size="icon"
            variant="ghost"
            aria-label={backLabel}
            disabled={backDisabled}
            autoFocus={autoFocus}
            onClick={onBack}
          >
            <ChevronLeft />
          </Button>
        </TooltipTrigger>
        <TooltipContent>{backLabel}</TooltipContent>
      </Tooltip>
      <h2 className="type-label truncate text-center font-semibold">{title}</h2>
      {(secondaryAction || action) && (
        <div className="flex min-w-0 items-center justify-end gap-1">
          {secondaryAction}
          {action && ActionIcon ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={action.label}
                  onClick={action.onClick}
                >
                  <ActionIcon />
                </Button>
              </TooltipTrigger>
              <TooltipContent>{action.label}</TooltipContent>
            </Tooltip>
          ) : null}
        </div>
      )}
    </header>
  );
}

export function SettingsPaneBody({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      className={cn(
        "scrollbar-hidden min-h-0 min-w-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain px-4 pt-4 pb-6",
        className,
      )}
      {...props}
    />
  );
}

export function SettingsPaneSearch(
  props: Omit<
    ComponentProps<typeof SearchField>,
    "appearance" | "size" | "width"
  >,
) {
  return <SearchField appearance="catalog" size="md" width="full" {...props} />;
}

export function SettingsPaneFooter({
  className,
  ...props
}: ComponentProps<"footer">) {
  return (
    <DialogFooter className={cn("flex-wrap px-4", className)} {...props} />
  );
}
