import {
  TextField,
  type PasswordToggleLabels,
} from "#affectui/text-field-clean";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentPropsWithRef } from "react";

import { cn } from "@/shared/lib/cn";

const inputVariants = cva(
  "placeholder:text-content-muted duration-quick ease-ui w-full border text-foreground transition-[background-color,border-color] outline-none aria-invalid:border-destructive aria-invalid:hover:border-destructive aria-invalid:focus:border-destructive disabled:opacity-50",
  {
    variants: {
      appearance: {
        catalog:
          "h-control-catalog min-w-0 border-resource-border-strong bg-resource-control px-3 type-label text-resource-content placeholder:text-resource-placeholder focus-visible:border-resource-muted disabled:cursor-not-allowed disabled:opacity-42",
        default:
          "border-field-border bg-field hover:border-field-border-hover hover:bg-field-hover focus:border-field-border-active",
        quiet:
          "border-transparent bg-surface-panel hover:bg-field-hover focus:border-field-border-active",
      },
      shape: {
        default: "rounded-md",
        pill: "rounded-full",
      },
      size: {
        sm: "h-control-sm px-2 type-ui",
        md: "h-control-md px-3 type-body",
        lg: "h-control-lg px-3 type-label",
      },
    },
    defaultVariants: {
      appearance: "default",
      shape: "default",
      size: "sm",
    },
  },
);

type InputProps = Omit<ComponentPropsWithRef<"input">, "size"> &
  VariantProps<typeof inputVariants> & {
    /** 仅在调用方提供本地化标签时允许切换当前输入的可见性。 */
    revealPassword?: PasswordToggleLabels;
  };

export function Input({
  appearance,
  className,
  revealPassword,
  shape,
  size,
  ...props
}: InputProps) {
  // 密码可见性由宿主控制，文件、地址栏和特殊形状保留原生输入结构。
  if (
    (appearance == null ||
      appearance === "default" ||
      appearance === "catalog") &&
    shape !== "pill" &&
    size !== "lg" &&
    props.type !== "file" &&
    props.prefix == null
  ) {
    const catalog = appearance === "catalog";
    return (
      <TextField
        {...props}
        revealPassword={revealPassword ?? false}
        className={cn("w-full min-w-0", className)}
        inputClassName={cn(
          "rounded-md",
          catalog
            ? "h-control-catalog type-label"
            : size === "md"
              ? "h-control-md"
              : "h-control-sm",
        )}
        size={catalog ? "md" : size === "md" ? "lg" : "sm"}
      />
    );
  }
  return (
    <input
      className={cn(
        inputVariants({
          appearance,
          shape,
          size: appearance === "catalog" ? null : size,
        }),
        className,
      )}
      {...props}
    />
  );
}
