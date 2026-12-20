import {
  createContext,
  useContext,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Slottable } from "@radix-ui/react-slot";
import { Plus } from "lucide-react";

import { useScrollFadeRef } from "@/shared/hooks/use-scroll-fade";
import {
  pageColumnClassName,
  pageGutterClassName,
  pageVerticalClassName,
} from "./page-layout";
import { cn } from "@/shared/lib/cn";
import { Button } from "./button";
import { PageHeader, PageHeaderBack } from "./page-header";
import { SearchField } from "./search-field";
import { SettingsFooter } from "./settings-footer";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  TooltipProvider,
} from "./tooltip";
import { Toolbar } from "./toolbar";

export function PageActionLabel({
  className,
  ...props
}: ComponentProps<"span">) {
  return (
    <span
      className={cn("hidden @[32rem]/page-header:inline", className)}
      {...props}
    />
  );
}

/**
 * 页面操作按语义决定样式与文案：维护类（edit / delete）仅图标，带文案的业务动作用 primary / secondary。
 * 详情页 PageHeader 操作区从左到右：状态（开关与说明）→ 维护 → 主 CTA（intent="primary"）在最右。
 */
export function PageAction({
  asChild = false,
  hitArea = "default",
  intent,
  appearance = "default",
  label,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, "size"> & {
  hitArea?: "default" | "comfortable";
  appearance?: "default" | "catalog";
  intent?: "primary" | "secondary" | "edit" | "delete" | "revoke";
  label?: string;
}) {
  const accessibleLabel = label ?? props["aria-label"];
  const comfortable = Boolean(label) || hitArea === "comfortable";
  const iconOnly = intent === "edit" || intent === "delete";
  const variant =
    appearance === "catalog" && intent !== "delete" && intent !== "revoke"
      ? intent === "primary"
        ? "catalog-primary"
        : intent === "edit"
          ? "catalog-ghost"
          : "catalog-secondary"
      : intent === "delete" || intent === "revoke"
        ? "danger-quiet"
        : intent === "edit"
          ? "ghost"
          : intent === "primary"
            ? "primary"
            : intent === "secondary"
              ? "secondary"
              : label
                ? "secondary"
                : props.variant;
  const action = (
    <Button
      {...props}
      asChild={asChild}
      variant={variant}
      aria-label={accessibleLabel}
      data-page-action={comfortable ? "true" : undefined}
      data-variant={comfortable ? (variant ?? "primary") : undefined}
      className={cn(
        appearance !== "catalog" &&
          (iconOnly
            ? "w-control-md gap-0 px-0"
            : "gap-2 px-2 @[32rem]/page-header:px-3"),
        comfortable && appearance !== "catalog" && "page-action min-w-9",
        props.className,
      )}
      size={
        appearance === "catalog"
          ? iconOnly
            ? "catalog-icon"
            : "catalog"
          : "md"
      }
    >
      {asChild ? <Slottable>{children}</Slottable> : children}
      {label && !iconOnly ? (
        <span className="whitespace-nowrap">{label}</span>
      ) : null}
    </Button>
  );
  return accessibleLabel && comfortable ? (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>{action}</TooltipTrigger>
        <TooltipContent>{accessibleLabel}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  ) : (
    action
  );
}

export function PageCreateAction({
  label,
  onClick,
}: {
  label: string;
  onClick: () => void;
}) {
  return (
    <PageAction
      intent="primary"
      hitArea="comfortable"
      aria-label={label}
      onClick={onClick}
    >
      <Plus />
      <PageActionLabel>{label}</PageActionLabel>
    </PageAction>
  );
}

export function ResourcePageHeader({
  title,
  description,
  actions,
  backAction,
  appearance = "default",
}: {
  title: string;
  description: ReactNode;
  actions?: ReactNode;
  backAction?: ComponentProps<typeof PageHeader>["backAction"];
  appearance?: "default" | "catalog";
}) {
  if (appearance === "catalog") {
    const heading = (
      <h1 className="type-resource-title font-semibold">{title}</h1>
    );
    return (
      <header className="text-resource-content grid min-w-0 gap-1 pb-6">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
          {backAction ? (
            <div className="group/page-title flex min-w-0 items-center">
              <PageHeaderBack action={backAction} />
              {heading}
            </div>
          ) : (
            heading
          )}
          {actions}
        </div>
        {description && (
          <div className="type-label text-resource-muted">{description}</div>
        )}
      </header>
    );
  }
  return (
    <PageHeader
      title={title}
      description={description}
      className={description ? undefined : "min-h-0 items-center pb-6"}
      actions={actions}
      backAction={backAction}
    />
  );
}

export function ResourcePageToolbar({
  children,
  filters,
  appearance = "default",
}: {
  children?: ReactNode;
  filters?: ReactNode;
  appearance?: "default" | "catalog";
}) {
  return (
    <Toolbar
      size="md"
      divided={appearance !== "catalog"}
      className={appearance === "catalog" ? "pb-0" : "pb-2"}
      leading={children}
      trailing={filters}
      leadingClassName="max-w-full min-w-0"
      trailingClassName={
        appearance === "catalog"
          ? "basis-field-search-min"
          : "basis-full @[36rem]/resource-page:basis-0"
      }
    />
  );
}

export function ResourcePageSearchField(
  props: Omit<
    ComponentProps<typeof SearchField>,
    "containerClassName" | "size" | "width"
  >,
) {
  if (props.appearance === "catalog") {
    return (
      <div className="basis-field-search-min min-w-0 grow">
        <SearchField {...props} width="full" />
      </div>
    );
  }
  return <SearchField {...props} size="sm" width="toolbar" />;
}

const ResourcePageFooterHost = createContext<HTMLDivElement | null | undefined>(
  undefined,
);

export function ResourcePageSurface({
  children,
  className,
  contentClassName,
  contentLayout = "scroll",
  appearance = "default",
  contentWidth = appearance === "default" ? "full" : "reading",
  ...props
}: ComponentProps<"div"> & {
  contentClassName?: string;
  contentLayout?: "scroll" | "pane" | "form";
  appearance?: "default" | "catalog" | "settings";
  contentWidth?: "full" | "reading";
}) {
  const settings = appearance === "settings";
  const viewportRef = useScrollFadeRef();
  const [footerHost, setFooterHost] = useState<HTMLDivElement | null>(null);
  return (
    <ResourcePageFooterHost.Provider value={footerHost}>
      <div
        data-slot="resource-page-surface"
        data-appearance={appearance}
        data-content-layout={contentLayout}
        className={cn(
          "flex h-full min-h-0 min-w-0 flex-col overflow-hidden",
          settings
            ? "settings-surface settings-scene"
            : cn(
                "@container/resource-page",
                appearance === "catalog"
                  ? "bg-resource-canvas text-resource-content"
                  : "bg-surface-scene",
              ),
          className,
        )}
        {...props}
      >
        <div
          data-slot="resource-page-viewport"
          ref={contentLayout === "pane" ? undefined : viewportRef}
          className={cn(
            "min-h-0 flex-1",
            settings ? "@container/ui-as-main" : pageGutterClassName,
            contentLayout === "pane"
              ? cn("overflow-hidden", !settings && "pt-page-content-top")
              : cn(
                  pageVerticalClassName,
                  "scrollbar-hidden scroll-pb-scene-bottom overflow-y-auto overscroll-contain",
                ),
            contentClassName,
          )}
        >
          {contentWidth === "reading" ? (
            <div
              data-slot="resource-page-content"
              className={cn(
                settings
                  ? "ui-as-page ui-sg settings-form-page"
                  : cn(pageColumnClassName, "@container/resource-catalog"),
                contentLayout === "form" && "flex min-h-full flex-col",
                contentLayout === "pane" && "flex h-full min-h-0 flex-col",
              )}
            >
              {children}
            </div>
          ) : (
            children
          )}
        </div>
        <div
          ref={setFooterHost}
          data-slot="resource-page-footer-host"
          className="shrink-0"
        />
      </div>
    </ResourcePageFooterHost.Provider>
  );
}

/** 保存操作挂到所属页面底部，与正文滚动区分开；弹窗保留自身 footer。 */
export function ResourcePageFooter({
  children,
  className,
  appearance = "page",
  ...props
}: ComponentProps<"footer"> & { appearance?: "page" | "dialog" | "settings" }) {
  const host = useContext(ResourcePageFooterHost);
  const footer =
    appearance === "settings" ? (
      <SettingsFooter
        data-slot="resource-page-footer"
        {...props}
        className={className}
      >
        {children}
      </SettingsFooter>
    ) : (
      <footer
        data-slot="resource-page-footer"
        {...props}
        className={cn(
          "shrink-0",
          pageGutterClassName,
          appearance === "page"
            ? "bg-resource-surface border-resource-border min-h-15 border-t py-3"
            : "py-4",
          className,
        )}
      >
        <div
          className={cn(
            pageColumnClassName,
            "flex flex-wrap items-center justify-between gap-3",
          )}
        >
          {children}
        </div>
      </footer>
    );
  if (appearance === "dialog" || host === undefined) return footer;
  return host ? createPortal(footer, host) : null;
}

export function ResourceCardGrid({
  className,
  appearance = "default",
  ...props
}: ComponentProps<"div"> & { appearance?: "default" | "catalog" }) {
  return (
    <div
      className={cn(
        "grid grid-cols-1",
        appearance === "catalog"
          ? "gap-x-6 gap-y-1 @[41.5rem]/resource-catalog:grid-cols-2"
          : "gap-3 @[33rem]:grid-cols-2 @[53rem]:grid-cols-3",
        className,
      )}
      {...props}
    />
  );
}

export function ResourcePageLibraryLabel({
  installed,
  count,
}: {
  installed: string;
  count: string;
}) {
  return (
    <div className="flex min-w-max items-center gap-3 whitespace-nowrap">
      <h2 className="type-body font-medium">{installed}</h2>
      <span className="text-content-secondary type-caption">{count}</span>
    </div>
  );
}
