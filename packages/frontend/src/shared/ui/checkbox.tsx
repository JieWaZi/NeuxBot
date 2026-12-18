import { CheckboxMark } from "#affectui/checkbox-clean";
import * as CheckboxPrimitive from "@radix-ui/react-checkbox";
import { cva, type VariantProps } from "class-variance-authority";
import type { ComponentProps } from "react";

import { cn } from "@/shared/lib/cn";

const checkboxVariants = cva(
  "border-choice-border bg-field text-control-highlight-foreground duration-quick ease-ui focus-visible:ring-ring focus-visible:ring-offset-canvas inline-grid shrink-0 place-items-center rounded-sm motion-safe:enabled:active:scale-90 border transition-[background-color,border-color,box-shadow] outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45 data-[state=checked]:border-control-highlight data-[state=checked]:bg-control-highlight data-[state=indeterminate]:border-control-highlight data-[state=indeterminate]:bg-control-highlight",
  {
    variants: {
      size: {
        sm: "size-4 [&_svg]:size-icon-xs",
        md: "size-5 [&_svg]:size-icon-sm",
      },
    },
    defaultVariants: {
      size: "md",
    },
  },
);

type CheckboxProps = ComponentProps<typeof CheckboxPrimitive.Root> &
  VariantProps<typeof checkboxVariants>;

export function Checkbox({ className, size, ...props }: CheckboxProps) {
  return (
    <CheckboxPrimitive.Root
      className={cn(checkboxVariants({ size }), className)}
      {...props}
    >
      <CheckboxMark />
    </CheckboxPrimitive.Root>
  );
}
