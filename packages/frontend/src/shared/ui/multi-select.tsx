import { DropdownMenuCheckboxItem } from "./dropdown-menu";
import { SelectionMenu } from "./selection-menu";
import { SelectionField, type SearchMultiProps } from "./selection-field";
import { SelectionPanel, type SelectionPanelProps } from "./picker";
import { TagSelect, type TagSelectProps } from "./tag-select";
import { FieldControlTrigger } from "@/shared/ui/field-control-trigger";
import type { FieldControlTriggerProps } from "@/shared/ui/field-control-trigger";

type PlainMultiProps = {
  ariaLabel: string;
  disabled?: boolean;
  options: readonly string[];
  value: readonly string[];
  onValueChange: (value: string[]) => void;
  triggerLabel: string;
  align?: "start" | "center" | "end";
  formatOptionLabel?: (option: string) => string;
} & Pick<FieldControlTriggerProps, "className" | "size" | "width">;

type MultiSelectProps =
  | ({ variant?: "default" } & PlainMultiProps)
  | ({ variant: "search" } & SearchMultiProps)
  | ({ variant: "tags" } & TagSelectProps)
  | ({ variant: "panel" } & SelectionPanelProps);

export function MultiSelect(props: MultiSelectProps) {
  switch (props.variant) {
    case "search":
      return <SelectionField multiple {...props} />;
    case "tags":
      return <TagSelect {...props} />;
    case "panel":
      return <SelectionPanel {...props} />;
    default:
      return <PlainMultiSelect {...props} />;
  }
}

function PlainMultiSelect({
  disabled,
  align = "end",
  ariaLabel,
  className,
  formatOptionLabel = (option) => option,
  onValueChange,
  options,
  size = "sm",
  triggerLabel,
  value,
  width = "full",
}: PlainMultiProps) {
  const selected = new Set(value);

  return (
    <SelectionMenu
      align={align}
      aria-label={ariaLabel}
      trigger={
        <FieldControlTrigger
          disabled={disabled}
          size={size}
          width={width}
          className={className}
          aria-label={ariaLabel}
        >
          <span className="truncate">{triggerLabel}</span>
        </FieldControlTrigger>
      }
    >
      {options.map((option) => (
        <DropdownMenuCheckboxItem
          key={option}
          checked={selected.has(option)}
          onSelect={(event) => event.preventDefault()}
          onCheckedChange={(checked) =>
            onValueChange(
              checked
                ? options.filter((item) => [...value, option].includes(item))
                : value.filter((item) => item !== option),
            )
          }
        >
          <span className="min-w-0 truncate">{formatOptionLabel(option)}</span>
        </DropdownMenuCheckboxItem>
      ))}
    </SelectionMenu>
  );
}
