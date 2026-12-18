import { useId, useState, type ReactNode } from "react";
import { Button } from "./button";
import {
  FieldControlTrigger,
  type FieldControlTriggerProps,
} from "./field-control-trigger";
import {
  PickerCheckbox,
  PickerEmpty,
  PickerHighlight,
  PickerList,
  PickerOption,
  PickerSearch,
  SelectionPanel,
} from "./picker";

export type SelectionOption = {
  value: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
};

type SearchProps = Pick<
  FieldControlTriggerProps,
  | "id"
  | "aria-describedby"
  | "size"
  | "disabled"
  | "width"
  | "aria-required"
  | "title"
> & {
  options: readonly SelectionOption[];
  triggerLabel: string;
  ariaLabel?: string;
  triggerIcon?: ReactNode;
  searchLabel: string;
  emptyLabel: string;
  clearSearchLabel: string;
  popoverWidth?: "trigger" | "compact" | "default";
  align?: "start" | "end";
  remote?: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    query: string;
    onSearch: (query: string) => void;
    status?: ReactNode;
    hint?: ReactNode;
  };
  filter?: (option: SelectionOption, query: string) => boolean;
};

export type SearchSingleProps = SearchProps & {
  value: string;
  onValueChange: (value: string) => void;
};
export type SearchMultiProps = SearchProps & {
  value: readonly string[];
  onValueChange: (value: string[]) => void;
  clearSelectionLabel?: string;
  createLabel?: string;
};

type Props =
  | (SearchSingleProps & { multiple?: false })
  | (SearchMultiProps & { multiple: true });

/** 单选与多选共用搜索、清空、结果列表和浮层。远程查询的分页和去抖仍由调用方负责。 */
export function SelectionField(props: Props) {
  const {
    options,
    triggerLabel,
    searchLabel,
    clearSearchLabel,
    emptyLabel,
    disabled,
    size = "sm",
    width = "full",
    popoverWidth = "trigger",
    remote,
    filter,
  } = props;
  const [localOpen, setOpen] = useState(false);
  const [localQuery, setQuery] = useState("");
  const open = remote?.open ?? localOpen;
  const query = remote?.query ?? localQuery;
  const listId = useId();
  const label = props.ariaLabel ?? triggerLabel;
  const term = query.trim().toLocaleLowerCase();
  const visible =
    !open || !term || remote
      ? options
      : options.filter((option) =>
          filter
            ? filter(option, term)
            : (option.label + " " + option.value)
                .toLocaleLowerCase()
                .includes(term),
        );
  const selected = new Set(props.multiple ? props.value : [props.value]);
  const canCreate =
    props.multiple &&
    props.createLabel &&
    query &&
    !selected.has(query) &&
    !options.some((option) => option.value === query);
  function search(text: string) {
    if (remote) remote.onSearch(text);
    else setQuery(text);
  }
  function changeOpen(next: boolean) {
    if (remote) remote.onOpenChange(next);
    else setOpen(next);
    if (!next) search("");
  }
  const listbox = !props.multiple && !remote;
  return (
    <SelectionPanel
      open={open}
      onOpenChange={changeOpen}
      disabled={disabled}
      trigger={
        <FieldControlTrigger
          id={props.id}
          size={size}
          width={width}
          role={listbox ? "combobox" : undefined}
          {...(listbox && {
            "aria-haspopup": "listbox",
            "aria-controls": open ? listId : undefined,
          })}
          aria-required={props["aria-required"]}
          aria-describedby={props["aria-describedby"]}
          aria-label={label}
          title={props.title}
          disabled={disabled}
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {props.triggerIcon}
            <span className="min-w-0 truncate">{triggerLabel}</span>
          </span>
        </FieldControlTrigger>
      }
      width={popoverWidth}
      align={props.align ?? "start"}
      aria-label={label}
    >
      <div className="flex shrink-0 items-center gap-1">
        <PickerSearch
          containerClassName="min-w-0 flex-1"
          aria-label={searchLabel}
          placeholder={searchLabel}
          clearLabel={clearSearchLabel}
          value={query}
          onChange={(event) => search(event.target.value)}
        />
        {props.multiple &&
          props.clearSelectionLabel &&
          props.value.length > 0 && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="shrink-0"
              onClick={() => props.onValueChange([])}
              disabled={disabled}
            >
              {props.clearSelectionLabel}
            </Button>
          )}
      </div>
      {remote?.hint ? (
        <p className="text-content-muted type-caption px-2">{remote.hint}</p>
      ) : null}
      <PickerList
        id={listId}
        role={listbox ? "listbox" : "group"}
        aria-label={label}
      >
        {props.multiple && canCreate && (
          <PickerOption
            className="ui-cbxc__create"
            disabled={disabled}
            onClick={() => {
              props.onValueChange([...props.value, query]);
              search("");
            }}
          >
            {props.createLabel}
          </PickerOption>
        )}
        {remote?.status ??
          (visible.length
            ? visible.map((option) => {
                const checked = selected.has(option.value);
                const content = (
                  <>
                    {option.icon}
                    <span className="min-w-0 truncate">
                      <PickerHighlight text={option.label} query={term} />
                    </span>
                  </>
                );
                return props.multiple ? (
                  <PickerCheckbox
                    key={option.value}
                    title={option.value}
                    disabled={disabled || option.disabled}
                    checked={checked}
                    aria-label={option.label}
                    onCheckedChange={(next) =>
                      props.onValueChange(
                        next
                          ? [...props.value, option.value]
                          : props.value.filter((item) => item !== option.value),
                      )
                    }
                  >
                    {content}
                  </PickerCheckbox>
                ) : (
                  <PickerOption
                    key={option.value}
                    role={listbox ? "option" : undefined}
                    aria-label={option.label}
                    aria-selected={listbox ? checked : undefined}
                    aria-pressed={listbox ? undefined : checked}
                    disabled={disabled || option.disabled}
                    onClick={() => {
                      props.onValueChange(option.value);
                      changeOpen(false);
                    }}
                  >
                    {content}
                  </PickerOption>
                );
              })
            : !canCreate && <PickerEmpty>{emptyLabel}</PickerEmpty>)}
      </PickerList>
    </SelectionPanel>
  );
}
