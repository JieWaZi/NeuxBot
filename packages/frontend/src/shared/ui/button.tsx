import { Button as CleanButton } from "#affectui/button-clean";
import { Slot, Slottable } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { LoaderCircle } from "lucide-react";
import { SettingsLayout } from "./settings-layout";
import {
  Children,
  useContext,
  isValidElement,
  type ComponentPropsWithRef,
} from "react";

import { cn } from "@/shared/lib/cn";

export const buttonVariants = cva(
  "duration-quick ease-ui inline-flex items-center justify-center rounded-control font-medium transition-[background-color,border-color,color,box-shadow,opacity,scale] outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:pointer-events-none disabled:opacity-45",
  {
    variants: {
      variant: {
        "settings-outline":
          "border border-resource-border bg-resource-raised text-resource-secondary hover:bg-resource-hover hover:text-resource-content active:bg-resource-active",
        "catalog-outline":
          "border border-resource-border bg-resource-control text-resource-secondary hover:bg-resource-hover hover:text-resource-content active:bg-resource-active",
        "catalog-danger":
          "text-destructive hover:text-destructive hover:bg-destructive/8 active:bg-destructive/12",
        "catalog-primary":
          "bg-resource-primary text-resource-on-primary hover:opacity-90 active:opacity-80",
        "catalog-secondary":
          "bg-resource-hover text-resource-content hover:bg-resource-active active:bg-resource-active",
        "catalog-ghost":
          "text-resource-muted hover:bg-resource-hover hover:text-resource-content active:bg-resource-active",
        primary:
          "bg-button-primary text-primary-foreground hover:bg-button-primary-hover active:bg-button-primary-pressed",
        secondary:
          "border-button-outline bg-button-fill text-button-content hover:bg-button-fill-hover active:bg-button-fill-pressed border",
        subtle:
          "bg-button-fill text-button-content hover:bg-button-fill-hover active:bg-button-fill-pressed",
        surface:
          "bg-surface-scene text-foreground hover:bg-action-quiet-hover active:bg-action-quiet-pressed",
        ghost:
          "text-action-quiet hover:bg-action-quiet-hover hover:text-foreground active:bg-action-quiet-pressed",
        text: "text-action-quiet hover:text-foreground active:text-foreground",
        link: "text-link hover:text-link-hover text-left whitespace-normal",
        // 说明性图标仅强调颜色，悬停与按下不增加背景表面。
        plain: "text-action-quiet hover:text-foreground active:text-foreground",
        choice:
          "text-foreground hover:bg-action-quiet-hover active:bg-action-quiet-pressed aria-pressed:bg-selection-surface",
        launcher:
          "bg-control-launcher text-control-launcher-content shadow-menu hover:bg-control-launcher-hover hover:text-control-launcher-content-hover active:bg-control-launcher-pressed justify-start gap-0 overflow-hidden",
        "danger-quiet":
          "text-destructive hover:bg-destructive/8 active:bg-destructive/12",
        danger:
          "bg-destructive text-destructive-foreground hover:bg-destructive/88",
        success: "bg-success text-success-foreground hover:bg-success/88",
        accent:
          "bg-accent-surface text-accent-content hover:bg-accent-surface-strong active:bg-accent-border",
      },
      size: {
        settings:
          "h-button-md gap-1.5 px-3 type-label [&_svg:not([data-companion-avatar])]:size-icon-sm",
        "catalog-icon-lg":
          "catalog-focus size-control-catalog-lg rounded-xl p-0 disabled:opacity-42 [&_svg:not([data-companion-avatar])]:size-icon-md",
        catalog:
          "catalog-focus h-control-catalog gap-1.5 rounded-control px-3 type-resource-button disabled:opacity-42 [&_svg:not([data-companion-avatar])]:size-icon-md",
        "catalog-form":
          "catalog-focus h-control-catalog gap-1.5 rounded-control px-3 type-label disabled:opacity-42 [&_svg:not([data-companion-avatar])]:size-icon-md",
        "catalog-icon":
          "catalog-focus size-control-catalog rounded-control p-0 disabled:opacity-42 [&_svg:not([data-companion-avatar])]:size-icon-md",
        option:
          "min-h-control-sm w-full items-start justify-start gap-2 px-2 py-1.5 type-body [&_svg:not([data-companion-avatar])]:size-icon-md",
        row: "min-h-row-compact w-full items-center justify-start gap-3 px-0 py-1.5 type-body [&_svg:not([data-companion-avatar])]:size-icon-md",
        "row-label":
          "min-h-control-sm min-w-0 justify-start gap-2 rounded-sm text-left focus-visible:ring-inset focus-visible:ring-offset-0",
        sm: "h-button-sm gap-1.5 px-3 type-ui [&_svg:not([data-companion-avatar])]:size-icon-xs",
        md: "h-button-md gap-1.5 px-4 type-ui [&_svg:not([data-companion-avatar])]:size-icon-sm",
        lg: "h-button-lg gap-2 px-5 type-body [&_svg:not([data-companion-avatar])]:size-icon-md",
        "icon-sm":
          "size-control-sm rounded-sm p-0 [&_svg:not([data-companion-avatar])]:size-icon-sm",
        icon: "size-control-md rounded-sm p-0 [&_svg:not([data-companion-avatar]):not([data-decoration])]:size-icon-md",
        "module-rail":
          "size-control-md rounded-md p-0 [&_svg:not([data-companion-avatar])]:size-icon-lg",
        dock: "size-dock-button rounded-full p-0 [&_svg:not([data-companion-avatar])]:size-icon-md",
        "icon-lg":
          "size-control-lg rounded-sm p-0 [&_svg:not([data-companion-avatar])]:size-icon-lg",
        "corner-launcher":
          "size-control-hit-target shrink-0 p-0 [&_svg:not([data-companion-avatar])]:size-icon-xs",
      },
      shape: {
        default: null,
        circle: "rounded-full",
        capsule: "rounded-2xl",
        corner: "rounded-none rounded-tl-lg",
      },
      attached: {
        start: "relative rounded-r-none focus-visible:z-10",
        end: "relative rounded-l-none focus-visible:z-10",
      },
    },
    compoundVariants: [
      { size: "row-label", variant: "plain", class: "text-inherit" },
      {
        size: [
          "icon-sm",
          "icon",
          "module-rail",
          "icon-lg",
          "catalog-icon",
          "catalog-icon-lg",
        ],
        class: "motion-safe:enabled:active:not-aria-disabled:scale-94",
      },
      {
        size: ["sm", "md", "lg", "catalog", "catalog-form", "settings"],
        class: "motion-safe:enabled:active:not-aria-disabled:scale-97",
      },
      {
        variant: "success",
        attached: "end",
        class: "border-l border-primary-foreground/20",
      },
    ],
    defaultVariants: {
      variant: "primary",
      size: "md",
      shape: "default",
    },
  },
);

type ButtonProps = ComponentPropsWithRef<"button"> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean;
    /** 显示提交进度，保留键盘焦点并阻断重复激活。 */
    loading?: boolean;
  };

export function Button({
  asChild = false,
  attached,
  children,
  className,
  loading = false,
  onClickCapture,
  shape,
  size,
  variant,
  ...props
}: ButtonProps) {
  const settings = useContext(SettingsLayout);
  // 设置列表的删除图标沿用危险文字按钮的底色，仍保留紧凑的方形命中区。
  const dangerIcon =
    settings && size === "icon-sm" && variant === "danger-quiet";
  const cleanSize =
    (settings && size === "settings") || dangerIcon ? "sm" : size;
  const cleanVariant =
    settings && variant === "settings-outline" ? "secondary" : variant;
  const clean =
    !asChild &&
    !attached &&
    (!shape || shape === "default") &&
    (!cleanSize ||
      cleanSize === "sm" ||
      cleanSize === "md" ||
      cleanSize === "lg") &&
    (!cleanVariant ||
      cleanVariant === "primary" ||
      cleanVariant === "secondary" ||
      cleanVariant === "ghost" ||
      cleanVariant === "danger-quiet");
  const Component = asChild ? Slot : "button";
  const content =
    asChild && isValidElement(children) && children.type !== Slottable ? (
      <Slottable>{children}</Slottable>
    ) : (
      children
    );
  const spinner = loading ? (
    <LoaderCircle
      key="spinner"
      aria-hidden="true"
      data-slot="button-spinner"
      strokeWidth={1.5}
      className="shrink-0 motion-safe:animate-spin"
    />
  ) : null;
  const action: ComponentPropsWithRef<"button"> = {
    ...props,
    "aria-busy": loading || props["aria-busy"] || undefined,
    "aria-disabled": loading || props["aria-disabled"] || undefined,
    onClickCapture(event) {
      if (loading) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      onClickCapture?.(event);
    },
  };
  if (clean) {
    return (
      <CleanButton
        {...action}
        loading={loading}
        progress={spinner}
        variant={
          cleanVariant === "danger-quiet"
            ? "destructive"
            : (cleanVariant ?? "primary")
        }
        size={cleanSize ?? "md"}
        className={cn(
          buttonVariants({
            size: dangerIcon ? size : cleanSize,
            variant: null,
          }),
          className,
        )}
      >
        {children}
      </CleanButton>
    );
  }
  return (
    <Component
      {...action}
      data-loading={loading || undefined}
      className={cn(
        buttonVariants({ attached, shape, size, variant }),
        loading && "cursor-wait opacity-42",
        className,
      )}
    >
      {loading ? Children.toArray([spinner, content]) : children}
    </Component>
  );
}
