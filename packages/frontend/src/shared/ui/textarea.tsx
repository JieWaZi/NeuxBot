import { TextArea } from "#affectui/text-area-clean";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentPropsWithRef } from "react";

import { cn } from "@/shared/lib/cn";

const textareaVariants = cva(
  "border-field-border bg-field placeholder:text-content-muted duration-quick ease-ui w-full resize-none rounded-md border text-foreground transition-[background-color,border-color,box-shadow] outline-none aria-invalid:border-destructive aria-invalid:hover:border-destructive aria-invalid:focus:border-destructive hover:border-field-border-hover hover:bg-field-hover focus:border-field-border-active disabled:opacity-50",
  {
    variants: {
      appearance: {
        catalog:
          "min-h-19 min-w-0 resize-y border-resource-border-strong bg-resource-control px-3 py-2 type-label text-resource-content placeholder:text-resource-placeholder hover:border-resource-border-strong hover:bg-resource-control focus:border-resource-border-strong focus:ring-0 focus-visible:border-resource-muted disabled:cursor-not-allowed disabled:opacity-42",
        field: null,
        embedded:
          "rounded-none border-0 bg-transparent hover:bg-transparent focus:ring-0",
      },
      size: {
        compact: "min-h-16 px-3 py-2 type-body",
        sm: "min-h-20 px-2 py-2 type-ui",
        md: "min-h-24 px-3 py-2 type-body",
        lg: "min-h-30 px-3 py-3 type-label",
      },
    },
    defaultVariants: {
      size: "md",
      appearance: "field",
    },
  },
);

type TextareaProps = ComponentPropsWithRef<"textarea"> &
  VariantProps<typeof textareaVariants>;

export function Textarea({
  className,
  size,
  appearance = "field",
  ...props
}: TextareaProps) {
  // 可手动缩放或由编辑区管理高度的字段不参与自动测高。
  if (appearance === "field" && !className && !props.style) {
    const { rows, ...field } = props;
    return (
      <TextArea
        {...field}
        className="w-full"
        minRows={
          rows ??
          (size === "compact" ? 2 : size === "sm" ? 3 : size === "lg" ? 5 : 4)
        }
      />
    );
  }
  return (
    <textarea
      className={cn(
        textareaVariants({
          size: appearance === "catalog" ? null : size,
          appearance,
        }),
        className,
      )}
      {...props}
    />
  );
}
