import { cva, type VariantProps } from "class-variance-authority";
import { SelectChevron } from "#affectui/overlay-clean";
import { ChevronDown } from "lucide-react";
import { useContext, type ButtonHTMLAttributes } from "react";
import { SettingsLayout } from "./settings-layout";

import { cn } from "@/shared/lib/cn";

export const fieldControlTriggerVariants = cva(
  "border-field-border bg-field duration-quick ease-ui flex items-center justify-between gap-2 rounded-md border text-foreground transition-[background-color,border-color,box-shadow] outline-none hover:border-field-border-hover hover:bg-field-hover focus-visible:border-field-border-focus disabled:cursor-not-allowed disabled:opacity-50 [&>span]:min-w-0 [&>span]:truncate",
  {
    variants: {
      appearance: {
        default:
          "ui-selc__trigger border-0 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring",
        toolbar:
          "border-transparent bg-transparent hover:border-transparent hover:bg-action-quiet-hover",
        settings:
          "border-resource-border bg-resource-raised text-resource-secondary hover:border-resource-border-strong hover:bg-resource-hover",
      },
      size: {
        settings: "h-button-md px-3 type-label",
        sm: "h-control-sm px-2 type-ui",
        catalog: "catalog-focus h-control-catalog px-3 type-resource-row-title",
        md: "h-control-md px-3 type-body",
        lg: "h-control-lg px-3 type-label",
      },
      width: {
        full: "w-full",
        filter:
          "min-w-field-filter-min max-w-field-filter basis-field-filter-min grow",
        dateRange: "max-w-field-date-range w-auto shrink-0",
      },
    },
    defaultVariants: {
      appearance: "default",
      size: "md",
      width: "full",
    },
  },
);

export type FieldControlTriggerProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof fieldControlTriggerVariants> & {
    showChevron?: boolean;
  };

/** 与 SelectTrigger 相同外观，供 Popover / DropdownMenu 等表单型触发器复用。 */
export function FieldControlTrigger({
  children,
  appearance,
  className,
  showChevron = true,
  size,
  type = "button",
  width,
  ...props
}: FieldControlTriggerProps) {
  return (
    <button
      type={type}
      className={cn(
        fieldControlTriggerVariants({ appearance, size, width }),
        className,
      )}
      {...props}
    >
      {children}
      {showChevron ? <FieldControlChevron /> : null}
    </button>
  );
}

export function FieldControlChevron() {
  const settings = useContext(SettingsLayout);
  return (
    <span
      className="ui-selc__chevron text-muted-foreground size-icon-sm shrink-0"
      aria-hidden="true"
    >
      {settings ? (
        <ChevronDown size={14} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <SelectChevron />
      )}
    </span>
  );
}
