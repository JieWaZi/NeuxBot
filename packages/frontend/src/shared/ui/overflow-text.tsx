import { useEffect, useId, useRef, useState, type ComponentProps } from "react";

import { cn } from "@/shared/lib/cn";
import { Popover, PopoverAnchor, PopoverContent } from "@/shared/ui/popover";

type OverflowTextProps = Omit<ComponentProps<"span">, "children"> & {
  children: string;
  tooltipSide?: ComponentProps<typeof PopoverContent>["side"];
};

export function OverflowText({
  children,
  className,
  tooltipSide = "top",
  onPointerEnter,
  onPointerLeave,
  onFocus,
  onBlur,
  "aria-describedby": description,
  ...props
}: OverflowTextProps) {
  const textRef = useRef<HTMLSpanElement>(null);
  const hideTimer = useRef<number>(undefined);
  const tooltipId = useId();
  const [shownText, setShownText] = useState<string>();
  const open = shownText === children;
  const show = () => {
    window.clearTimeout(hideTimer.current);
    if (open) return;
    const element = textRef.current;
    if (element && element.scrollWidth > element.clientWidth)
      setShownText(children);
  };
  const hide = () => setShownText(undefined);
  const scheduleHide = () => {
    window.clearTimeout(hideTimer.current);
    if (open && textRef.current !== document.activeElement)
      hideTimer.current = window.setTimeout(hide, 120);
  };

  // 只在提示显示期间观察尺寸。未交互的标签只呈现原始文本节点。
  useEffect(() => {
    const element = textRef.current;
    if (!open || !element) return;
    const resize =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(() => {
            if (element.scrollWidth <= element.clientWidth)
              setShownText(undefined);
          });
    resize?.observe(element);
    return () => {
      window.clearTimeout(hideTimer.current);
      resize?.disconnect();
    };
  }, [open]);

  return (
    <>
      <span
        {...props}
        ref={textRef}
        className={cn("block min-w-0 truncate", className)}
        aria-describedby={
          open
            ? [description, tooltipId].filter(Boolean).join(" ")
            : description
        }
        onPointerEnter={(event) => {
          onPointerEnter?.(event);
          if (!event.defaultPrevented && event.pointerType !== "touch") show();
        }}
        onPointerLeave={(event) => {
          onPointerLeave?.(event);
          if (!event.defaultPrevented) scheduleHide();
        }}
        onFocus={(event) => {
          onFocus?.(event);
          if (!event.defaultPrevented) show();
        }}
        onBlur={(event) => {
          onBlur?.(event);
          if (!event.defaultPrevented) hide();
        }}
      >
        {children}
      </span>
      {open ? (
        <Popover
          open
          onOpenChange={(next) => {
            if (!next) hide();
          }}
        >
          <PopoverAnchor virtualRef={textRef} />
          <PopoverContent
            id={tooltipId}
            role="tooltip"
            side={tooltipSide}
            data-motion="presence"
            className="type-ui text-foreground w-max max-w-60 rounded-md p-2 px-3 shadow-sm"
            onOpenAutoFocus={(event) => event.preventDefault()}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onPointerEnter={() => window.clearTimeout(hideTimer.current)}
            onPointerLeave={scheduleHide}
          >
            {children}
          </PopoverContent>
        </Popover>
      ) : null}
    </>
  );
}
