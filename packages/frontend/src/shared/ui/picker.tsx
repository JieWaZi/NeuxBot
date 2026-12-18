import { Highlight, sizePickerList } from "#affectui/picker-clean";
import {
  useId,
  useState,
  type ComponentProps,
  type KeyboardEvent,
} from "react";
import { cn } from "@/shared/lib/cn";
import { consumeOverlayWheelScroll } from "@/shared/lib/overlay-scroll-wheel";
import { HoverListFill } from "./hover-list-fill";
import { selectionList, selectionRow, SelectionCheck } from "./selection-row";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from "./popover";
import { SearchField } from "./search-field";

export { Highlight as PickerHighlight };

function PickerTrigger({
  children,
  ...props
}: Pick<ComponentProps<typeof PopoverTrigger>, "children" | "disabled">) {
  return (
    <PopoverTrigger
      asChild
      {...props}
      onKeyDown={(event) => {
        if (
          !event.defaultPrevented &&
          (event.key === "ArrowDown" || event.key === "ArrowUp") &&
          event.currentTarget.getAttribute("aria-expanded") !== "true"
        ) {
          event.preventDefault();
          event.currentTarget.click();
        }
      }}
    >
      {children}
    </PopoverTrigger>
  );
}

// 仅接管当前选择列表。运行时栏、嵌套 Select、滑条和分页按钮各自处理按键。
function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.keyCode === 229 ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey
  )
    return;
  const target = event.target;
  if (!(target instanceof HTMLElement) || !event.currentTarget.contains(target))
    return;
  if (target.closest("[data-picker-panel]") !== event.currentTarget) return;
  const search = event.currentTarget.querySelector<HTMLInputElement>(
    "[data-picker-search]",
  );
  const fromSearch = target === search;
  if (fromSearch && target.getAttribute("role") === "combobox") return;
  const list = fromSearch
    ? event.currentTarget.querySelector("[data-picker-list]")
    : target.closest("[data-picker-list]");
  if (!list || list.closest("[inert]")) return;
  const key = event.key;
  if (
    key !== "ArrowDown" &&
    key !== "ArrowUp" &&
    (fromSearch || !["Home", "End", "Enter"].includes(key))
  )
    return;
  const options = Array.from(
    list.querySelectorAll<HTMLButtonElement>(
      "button[data-hover-row], [data-hover-row] button:is([role=radio],[role=checkbox])",
    ),
  ).filter(
    (item) => !item.disabled && item.getAttribute("aria-disabled") !== "true",
  );
  const index = options.findIndex((item) => item === target);
  if (!options.length || (!fromSearch && index < 0)) return;
  // Radix 单选组默认随焦点更改值，弹层中只有明确确认才提交。
  event.preventDefault();
  event.stopPropagation();
  if (key === "Enter") {
    options[index]?.click();
    return;
  }
  if (key === "ArrowUp" && index === 0 && search && !search.disabled) {
    search.focus();
    return;
  }
  const next =
    key === "Home"
      ? 0
      : key === "End"
        ? options.length - 1
        : key === "ArrowDown"
          ? (index + 1) % options.length
          : index <= 0
            ? options.length - 1
            : index - 1;
  options[next]?.focus();
}

function PickerContent({
  className,
  ...props
}: ComponentProps<typeof PopoverContent>) {
  return (
    <PopoverContent
      variant="picker"
      align="start"
      onOpenAutoFocus={(event) => {
        if (!(event.target instanceof HTMLElement)) return;
        const search = event.target.querySelector<HTMLInputElement>(
          "[data-picker-search]:enabled",
        );
        if (search && !search.closest("[inert]")) {
          event.preventDefault();
          search.focus({ preventScroll: true });
        }
      }}
      data-picker-panel=""
      onKeyDownCapture={navigate}
      className={cn(
        "flex min-h-0 flex-col gap-1 overflow-hidden p-1",
        className,
      )}
      {...props}
    />
  );
}

export function PickerPanel({
  children,
  className,
}: Pick<ComponentProps<"div">, "children" | "className">) {
  return (
    <div
      className={cn("flex min-h-0 flex-col gap-2", className)}
      data-picker-panel=""
      onKeyDownCapture={navigate}
    >
      {children}
    </div>
  );
}

export function PickerSearch({
  containerClassName,
  ...props
}: ComponentProps<typeof SearchField>) {
  return (
    <SearchField
      appearance="picker"
      data-picker-search=""
      width="full"
      containerClassName={cn("min-w-0 shrink-0", containerClassName)}
      {...props}
    />
  );
}

export function PickerList({
  children,
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-picker-list=""
      className={cn(
        selectionList,
        "max-h-80 min-h-0 overflow-y-auto",
        className,
      )}
      onWheel={consumeOverlayWheelScroll}
      {...props}
    >
      <HoverListFill />
      <div ref={sizePickerList}>{children}</div>
    </div>
  );
}

export function PickerOption({
  children,
  className,
  role,
  ...props
}: ComponentProps<"button">) {
  return (
    <button
      type="button"
      role={role}
      data-hover-row=""
      className={cn(selectionRow, className)}
      tabIndex={role === "option" ? -1 : undefined}
      {...props}
    >
      {children}
      {(role === "option" || props["aria-pressed"] !== undefined) && (
        <SelectionCheck />
      )}
    </button>
  );
}

/** 保留可聚焦的复选按钮，整行标签负责点击和键盘焦点提示。 */
export function PickerCheckbox({
  checked,
  children,
  className,
  title,
  ...props
}: Pick<
  ComponentProps<typeof CheckboxPrimitive.Root>,
  | "aria-label"
  | "disabled"
  | "onCheckedChange"
  | "children"
  | "className"
  | "title"
> & { checked: boolean }) {
  return (
    <PickerChoice
      title={title}
      data-state={checked ? "checked" : "unchecked"}
      className={cn(
        "has-focus-visible:ring-ring has-focus-visible:ring-2 has-focus-visible:ring-inset",
        className,
      )}
    >
      <CheckboxPrimitive.Root
        {...props}
        checked={checked}
        className="sr-only"
      />
      {children}
      <SelectionCheck />
    </PickerChoice>
  );
}

export function PickerChoice({ className, ...props }: ComponentProps<"label">) {
  return (
    <label
      data-hover-row=""
      className={cn(
        selectionRow,
        "has-disabled:cursor-not-allowed has-disabled:opacity-60",
        className,
      )}
      {...props}
    />
  );
}

export function PickerEmpty({
  children,
}: Pick<ComponentProps<"p">, "children">) {
  return (
    <p className="ui-cbxc__empty type-ui" role="status">
      {children}
    </p>
  );
}

/** 可编辑组合框保留输入光标，用 aria-activedescendant 关联键盘高亮。 */
export function usePickerCursor(count: number) {
  const listId = useId();
  const [index, setIndex] = useState(-1);
  const active = index < count ? index : -1;
  const activeId = active < 0 ? undefined : `${listId}-${active}`;
  return {
    listId,
    active,
    activeId,
    reset: () => setIndex(-1),
    move(key: "ArrowDown" | "ArrowUp") {
      if (count)
        setIndex(
          key === "ArrowDown"
            ? (active + 1) % count
            : active <= 0
              ? count - 1
              : active - 1,
        );
    },
    option(index: number) {
      return {
        id: `${listId}-${index}`,
        role: "option",
        "data-picker-active": active === index || undefined,
        onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
      };
    },
  };
}

export type SelectionPanelProps = Omit<
  ComponentProps<typeof PickerContent>,
  "variant"
> & {
  variant?: "panel";
  trigger: React.ReactElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  disabled?: boolean;
  modal?: boolean;
  anchor?: "input" | "center";
};

/** 复杂选择器只提供触发器与内容，定位、焦点和开合由同一层接管。 */
export function SelectionPanel({
  trigger,
  open,
  onOpenChange,
  disabled,
  modal,
  anchor,
  variant = "panel",
  ...content
}: SelectionPanelProps) {
  const button = <PickerTrigger disabled={disabled}>{trigger}</PickerTrigger>;
  return (
    <Popover open={open && !disabled} onOpenChange={onOpenChange} modal={modal}>
      {anchor === "input" ? (
        <PopoverAnchor asChild>{trigger}</PopoverAnchor>
      ) : anchor === "center" ? (
        <span className="relative inline-flex shrink-0">
          {button}
          <PopoverAnchor asChild>
            <span
              aria-hidden="true"
              className="pointer-events-none absolute inset-y-0 start-1/2 w-0"
            />
          </PopoverAnchor>
        </span>
      ) : (
        button
      )}
      <PickerContent data-selection={variant} {...content} />
    </Popover>
  );
}
