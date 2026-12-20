import * as DialogPrimitive from "@radix-ui/react-dialog";
import { DialogCloseIcon } from "#affectui/overlay-clean";
import { X } from "lucide-react";
import { useContext, type ComponentProps, type ReactNode } from "react";
import { SettingsLayout } from "./settings-layout";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/cn";
import { NativeOverlayPresence } from "@/shared/ui/native-overlay";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;

/** 从指定窗格的右边缘展开，位置随窗格布局更新。 */
export function DialogDrawerContent({
  children,
  container,
  title,
}: {
  children: ReactNode;
  container: HTMLElement;
  title: ReactNode;
}) {
  return (
    <DialogPrimitive.Portal container={container}>
      <DialogPrimitive.Content
        data-motion="side-popup"
        className="ui-dlgc__panel absolute top-2 right-2 z-50 max-h-[calc(100%-1rem)] w-80 max-w-[calc(100%-1rem)] overflow-y-auto overscroll-contain p-5 outline-none"
      >
        <NativeOverlayPresence />
        <DialogPrimitive.Title className="sr-only">
          {title}
        </DialogPrimitive.Title>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

type DialogContentProps = Omit<
  ComponentProps<typeof DialogPrimitive.Content>,
  "title"
> & {
  title: ReactNode;
  description?: string;
  children: ReactNode;
  closing?: boolean;
  visual?: ReactNode;
  headingLayout?: "default" | "centered";
  container?: HTMLElement;
  layout?: "content" | "form" | "search" | "stage";
  size?: "sm" | "md" | "lg" | "xl";
};

const dialogSizeClass = {
  sm: "max-w-[400px]",
  md: "max-w-[520px]",
  lg: "max-w-[720px]",
  xl: "max-w-[960px]",
} as const;

const dialogLayoutClass = {
  content: "",
  form: "h-[min(800px,calc(100dvh-48px))]",
  search: "max-w-[600px] max-h-[min(28rem,calc(85dvh-1rem))]",
} as const;

export function DialogContent({
  children,
  className,
  closing = false,
  visual,
  headingLayout = "default",
  onEscapeKeyDown,
  container,
  description,
  layout = "content",
  size = "md",
  title,
  ...props
}: DialogContentProps) {
  const settings = useContext(SettingsLayout);
  const { t } = useTranslation("common");
  return (
    <DialogPrimitive.Portal container={container}>
      <DialogPrimitive.Overlay
        data-closing={closing || undefined}
        data-motion="overlay"
        className={cn(
          "bg-overlay inset-0 z-50",
          container ? "absolute" : "fixed",
          (layout === "content" || layout === "form") && "backdrop-blur-sm",
        )}
      />
      <DialogPrimitive.Content
        data-motion={layout === "stage" ? "none" : "popup"}
        onEscapeKeyDown={(event) => {
          // 原生顶层列表仍由触发框持有焦点，第一次 Esc 仅关闭列表。
          if (
            event.target instanceof HTMLElement &&
            event.target.matches(
              ".ui-settings-select__field[aria-expanded=true]",
            )
          ) {
            event.preventDefault();
            return;
          }
          onEscapeKeyDown?.(event);
        }}
        className={cn(
          "left-1/2 z-50 flex -translate-x-1/2 flex-col outline-none",
          layout === "search"
            ? "top-[min(15dvh,8rem)]"
            : "top-1/2 -translate-y-1/2",
          container ? "absolute" : "fixed",
          layout === "stage"
            ? "w-auto max-w-[calc(100vw-40px)] overflow-visible bg-transparent"
            : cn(
                layout !== "search" && "ui-dlgc__panel overflow-hidden",
                container
                  ? "max-h-[calc(100%-48px)] w-[calc(100%-48px)]"
                  : "max-h-[calc(100dvh-48px)] w-[calc(100vw-40px)]",
              ),
          layout === "stage" || layout === "search"
            ? undefined
            : dialogSizeClass[size],
          layout === "stage" ? undefined : dialogLayoutClass[layout],
          className,
        )}
        {...props}
      >
        <NativeOverlayPresence />
        {layout === "stage" ? (
          <div className="relative">
            <DialogPrimitive.Title className="sr-only">
              {title}
            </DialogPrimitive.Title>
            <DialogPrimitive.Description className="sr-only">
              {description ?? title}
            </DialogPrimitive.Description>
            <DialogPrimitive.Close className="sr-only" aria-label={t("close")}>
              {t("close")}
            </DialogPrimitive.Close>
            {children}
          </div>
        ) : layout === "search" ? (
          <>
            <DialogPrimitive.Title className="sr-only">
              {title}
            </DialogPrimitive.Title>
            {description && (
              <DialogPrimitive.Description className="sr-only">
                {description}
              </DialogPrimitive.Description>
            )}
            {children}
          </>
        ) : (
          <>
            <header
              className={cn(
                "relative flex shrink-0 gap-4 px-6 pb-3",
                headingLayout === "centered"
                  ? "flex-col items-center pt-8 text-center"
                  : "items-start justify-between pt-5",
              )}
            >
              {visual}
              <DialogPrimitive.Title className="type-title min-w-0 pt-0.5 font-semibold">
                {title}
              </DialogPrimitive.Title>
              <DialogPrimitive.Close
                className={cn(
                  "text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-ring size-control-sm grid shrink-0 place-items-center rounded-sm outline-none focus-visible:ring-2",
                  headingLayout === "centered" && "absolute top-3 right-3",
                )}
                aria-label={t("close")}
              >
                {settings ? (
                  <X size={16} strokeWidth={1.5} aria-hidden="true" />
                ) : (
                  <DialogCloseIcon />
                )}
              </DialogPrimitive.Close>
            </header>
            {description ? (
              <DialogPrimitive.Description
                className={cn(
                  "text-muted-foreground type-body px-6 pb-4",
                  headingLayout === "centered" && "text-center",
                )}
              >
                {description}
              </DialogPrimitive.Description>
            ) : null}
            {children}
          </>
        )}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

export function DialogFooter({
  className,
  variant = "default",
  ...props
}: ComponentProps<"footer"> & { variant?: "default" | "compact" }) {
  return (
    <footer
      className={cn(
        "mt-auto flex shrink-0 items-center justify-end gap-2 px-6 py-3",
        variant === "compact" ? "flex-wrap" : "border-border min-h-16 border-t",
        className,
      )}
      {...props}
    />
  );
}

export const DialogClose = DialogPrimitive.Close;
