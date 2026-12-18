import { ArrowUp, ChevronDown, ChevronUp, LoaderCircle } from "lucide-react";
import {
  forwardRef,
  useId,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";

type ComposerSurfaceProps = ComponentProps<"div"> & {
  bodyClassName?: string;
  context?: ReactNode;
  contextTone?: "neutral" | "danger";
  contextFooter?: ReactNode;
  leadingActions?: ReactNode;
  trailingActions?: ReactNode;
  visualEffect?: ReactNode;
  expanded?: boolean;
  invalid?: boolean;
};

const composerSurfaceClassName =
  "border-field-border bg-surface-raised shadow-composer data-[invalid]:border-destructive relative rounded-2xl border transition-[border-color,box-shadow]";

/** Composer 的叠层容器，按 DOM 顺序让后面的表面覆盖前面的底边。 */
export function ComposerStack({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-chat-composer-stack
      className={cn("relative isolate", className)}
      {...props}
    />
  );
}

/** 顶栏和队列共用左右缩进，底边收在全宽书写区后面。 */
function ComposerTray({ className, ...props }: ComponentProps<"div">) {
  return (
    <div
      data-chat-composer-tray
      className={cn(
        "bg-composer-context relative mx-3 -mb-4 rounded-t-xl pb-4",
        className,
      )}
      {...props}
    />
  );
}

export function ComposerContextTray({
  context,
  contextTone,
  contextFooter,
  children,
}: Pick<
  ComposerSurfaceProps,
  "context" | "contextTone" | "contextFooter" | "children"
>) {
  return (
    <ComposerTray data-has-context>
      {context ? (
        <ComposerContext
          className={cn(
            contextTone === "danger" && "bg-status-danger-surface rounded-t-xl",
          )}
        >
          {context}
        </ComposerContext>
      ) : null}
      {contextFooter}
      {children}
    </ComposerTray>
  );
}

/** 工作范围和团队状态共用同一套 Composer 顶栏布局。 */
export function ComposerContext({
  className,
  ...props
}: ComponentProps<"div">) {
  return (
    <div
      data-chat-composer-context-bar
      className={cn(
        "type-caption flex min-w-0 items-center gap-2 px-3 pt-2 pb-1.5",
        className,
      )}
      {...props}
    />
  );
}

const composerInputBodySizeClasses = {
  default: "min-h-16",
  compact:
    "[--composer-input-max-height:5lh] [--composer-input-min-height:1lh]",
  tall: "min-h-24 [--composer-input-min-height:4.5rem]",
};

/** 普通聊天与独立指令输入共用正文留白及编辑高度。 */
export function ComposerInputBody({
  className,
  size = "default",
  ...props
}: ComponentProps<"div"> & {
  size?: keyof typeof composerInputBodySizeClasses;
}) {
  return (
    <div
      data-composer-compact={size === "compact" || undefined}
      className={cn(
        "px-3 pt-3 pb-1",
        composerInputBodySizeClasses[size],
        className,
      )}
      {...props}
    />
  );
}

/** 多条 Composer 上下文自动收拢；两种状态都在自身范围内滚动。 */
export function ComposerLayerStack({
  children,
  count,
  label,
  expandLabel,
  collapseLabel,
  footer,
}: {
  children: ReactNode;
  count: number;
  label: string;
  expandLabel: string;
  collapseLabel: string;
  footer?: ReactNode;
}) {
  const viewportId = useId();
  const [expanded, setExpanded] = useState(false);
  const overflowing = count > 3;
  if (!overflowing && expanded) setExpanded(false);
  const collapsed = overflowing && !expanded;

  return (
    <ComposerTray
      data-chat-composer-layer-stack
      data-collapsed={collapsed || undefined}
      className="pt-1.5 pb-5"
    >
      {overflowing ? (
        <ComposerContext>
          <span className="text-muted-foreground min-w-0 flex-1">{label}</span>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={expanded ? collapseLabel : expandLabel}
            title={expanded ? collapseLabel : expandLabel}
            aria-expanded={expanded}
            aria-controls={viewportId}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronUp /> : <ChevronDown />}
          </Button>
        </ComposerContext>
      ) : null}
      {count > 0 ? (
        <div
          id={viewportId}
          role="region"
          aria-label={label}
          tabIndex={0}
          data-chat-queue-list
          className={cn(
            "focus-visible:ring-ring relative overflow-y-auto overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset",
            collapsed ? "max-h-20" : "max-h-60",
          )}
        >
          {children}
        </div>
      ) : null}
      {count > 0 && footer ? (
        <div aria-hidden="true" className="bg-border-subtle mx-3 h-px" />
      ) : null}
      {footer}
    </ComposerTray>
  );
}

export function ComposerSurface({
  bodyClassName,
  children,
  className,
  context,
  contextTone = "neutral",
  contextFooter,
  expanded = false,
  invalid = false,
  leadingActions,
  trailingActions,
  visualEffect,
  ...props
}: ComposerSurfaceProps) {
  const surface = (
    <div
      data-expanded={expanded || undefined}
      data-invalid={invalid || undefined}
      data-chat-composer-surface
      className={cn(composerSurfaceClassName, className)}
      {...props}
    >
      {visualEffect}
      <div
        className={cn(
          "px-3",
          visualEffect && "relative z-10",
          expanded ? "py-3" : "py-2",
          bodyClassName,
        )}
      >
        {children}
      </div>
      {leadingActions || trailingActions ? (
        <div
          className={cn(
            "min-h-control-md flex items-center justify-between gap-3 px-2 pb-2",
            visualEffect && "relative z-10",
          )}
        >
          <div className="flex min-w-0 items-center gap-1">
            {leadingActions}
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {trailingActions}
          </div>
        </div>
      ) : null}
    </div>
  );

  // 保持输入表面挂载，顶栏消失时不重建编辑器。
  const hasContext = Boolean(context || contextFooter);
  return (
    <ComposerStack data-chat-composer-frame={hasContext || undefined}>
      {hasContext ? (
        <ComposerContextTray
          context={context}
          contextTone={contextTone}
          contextFooter={contextFooter}
        />
      ) : null}
      {surface}
    </ComposerStack>
  );
}

type ComposerSendButtonProps = ComponentProps<typeof Button>;

/** 紧凑输入区沿用普通会话的圆角方形发送按钮和浅色禁用态。 */
export function ComposerSendButton({
  className,
  ...props
}: ComposerSendButtonProps) {
  return (
    <Button
      type="button"
      size="icon-sm"
      variant="primary"
      className={cn(
        "disabled:bg-action-quiet-pressed disabled:text-content-muted [&_svg:not([data-companion-avatar])]:size-icon-md shrink-0 rounded-md disabled:opacity-100",
        className,
      )}
      {...props}
    >
      <ArrowUp />
    </Button>
  );
}

type ComposerStopButtonProps = ComponentProps<"button"> & {
  loading?: boolean;
};

/** 停止时保留发送按钮的外形。 */
export const ComposerStopButton = forwardRef<
  HTMLButtonElement,
  ComposerStopButtonProps
>(function ComposerStopButton(
  { className, disabled, loading = false, ...props },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      data-chat-composer-stop
      className={cn(
        "duration-quick ease-ui size-control-sm focus-visible:ring-ring focus-visible:ring-offset-canvas inline-flex shrink-0 items-center justify-center rounded-md border-0 bg-transparent p-0 transition-opacity outline-none focus-visible:ring-2 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-45",
        className,
      )}
      disabled={disabled || loading}
      {...props}
    >
      {loading ? (
        <LoaderCircle
          aria-hidden
          className="text-button-primary size-icon-sm animate-spin"
        />
      ) : (
        <span
          aria-hidden
          className="composer-stop-indicator"
          data-chat-composer-stop-indicator
        />
      )}
    </button>
  );
});
