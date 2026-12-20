import { useContext, useId, type ComponentProps, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";

import { cn } from "@/shared/lib/cn";
import { HoverListFill } from "@/shared/ui/hover-list-fill";
import { PageHeader } from "@/shared/ui/page-header";

import { SettingsLayout } from "@/shared/ui/settings-layout";

export function SettingsDisclosure({
  title,
  visual,
  status,
  open,
  onOpenChange,
  children,
}: {
  title: ReactNode;
  visual: ReactNode;
  status?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <div className="ui-sg-card ui-sm-provider" data-open={open || undefined}>
      <button
        type="button"
        className="ui-sm-provider__head"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => onOpenChange(!open)}
      >
        <span className="ui-ss-tile ui-sm-logo" aria-hidden>
          {visual}
        </span>
        <b>{title}</b>
        {status}
        <ChevronDown size={15} strokeWidth={1.5} aria-hidden />
      </button>
      <div id={id} className="ui-sm-models" inert={!open}>
        <div>{children}</div>
      </div>
    </div>
  );
}

export function SettingsContentShell({
  actions,
  children,
  className,
  description,
  showHeader = true,
  title,
}: {
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  description?: ReactNode;
  showHeader?: boolean;
  title?: ReactNode;
}) {
  return (
    <div className={cn("settings-content", className)}>
      {showHeader && title ? (
        <PageHeader
          layout="detail"
          title={title}
          description={description}
          actions={actions}
        />
      ) : null}
      {children}
    </div>
  );
}

/** 说明紧随其对应的设置行，右侧图示只解释当前状态，不提供第二套设置入口。 */
export function SettingsInset({
  ref,
  title,
  description,
  points,
  visual,
  actions,
}: {
  ref?: ComponentProps<"div">["ref"];
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  points?: readonly string[];
  visual: ReactNode;
}) {
  return (
    <div
      ref={ref}
      data-slot="settings-inset"
      className="settings-inset ui-ss-rise"
    >
      <div className="settings-inset-panel">
        <div className="settings-inset-text">
          <b>{title}</b>
          {description && <div>{description}</div>}
          {points?.length ? (
            <ul>
              {points.map((point) => (
                <li key={point}>
                  <Check size={14} strokeWidth={1.5} aria-hidden />
                  {point}
                </li>
              ))}
            </ul>
          ) : null}
          {actions && <div className="settings-inset-actions">{actions}</div>}
        </div>
        <div className="settings-inset-visual" aria-hidden="true">
          {visual}
        </div>
      </div>
    </div>
  );
}

export function SettingsRow({
  children,
  className,
  content,
  description,
  grouped = false,
  inlineActions = false,
  title,
  ...props
}: Omit<ComponentProps<"section">, "title" | "content"> & {
  description?: ReactNode;
  grouped?: boolean;
  inlineActions?: boolean;
  content?: ReactNode;
  title: ReactNode;
}) {
  const settings = useContext(SettingsLayout);
  if (settings) {
    const row = (
      <div className="ui-sg-row">
        <div className="ui-sg-label">
          <b>{title}</b>
          {description ? <small>{description}</small> : null}
        </div>
        {children ? (
          <div className={cn("ui-sg-control", !inlineActions && "flex-wrap")}>
            {children}
          </div>
        ) : null}
      </div>
    );
    return (
      <section
        {...props}
        className={cn("settings-row", !grouped && "ui-sg-card", className)}
      >
        {row}
        {content && <div className="settings-row-content">{content}</div>}
      </section>
    );
  }
  return (
    <section
      className={cn(
        "min-w-0 px-4 py-3",
        grouped
          ? "before:bg-border-subtle relative before:absolute before:inset-x-4 before:top-0 before:h-px first:before:hidden"
          : "bg-resource-surface rounded-lg",
        className,
      )}
      {...props}
    >
      <div
        className={cn(
          "min-h-row-default flex justify-between gap-x-4 gap-y-3",
          inlineActions ? "flex-nowrap" : "flex-wrap",
          description ? "items-start" : "items-center",
        )}
      >
        <div
          className={cn(
            "min-w-0 flex-1",
            inlineActions ? "basis-0" : "basis-48",
          )}
        >
          <h2 className="type-label text-content-primary font-medium">
            {title}
          </h2>
          {description ? (
            <p className="text-content-secondary type-resource-body mt-0.5">
              {description}
            </p>
          ) : null}
        </div>
        {children ? (
          <div
            className={cn(
              "flex max-w-full items-center justify-end gap-2",
              inlineActions ? "min-w-0 flex-nowrap" : "flex-wrap",
            )}
          >
            {children}
          </div>
        ) : null}
      </div>
      {content}
    </section>
  );
}

export function SettingsGroup({
  children,
  className,
  description,
  title,
  trailing,
  ...props
}: Omit<ComponentProps<"section">, "title"> & {
  children: ReactNode;
  className?: string;
  description?: ReactNode;
  title: ReactNode;
  trailing?: ReactNode;
}) {
  if (useContext(SettingsLayout)) {
    return (
      <section {...props} className={cn("settings-group", className)}>
        <header className={cn("ui-sg-head", trailing && "ui-ss-head")}>
          <div>
            <h2>{title}</h2>
            {description && <p>{description}</p>}
          </div>
          {trailing}
        </header>
        {children}
      </section>
    );
  }
  return (
    <section
      {...props}
      className={cn("flex min-w-0 flex-col gap-2", className)}
    >
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-0 flex-auto">
          <h3 className="text-content-secondary type-resource-body font-normal">
            {title}
          </h3>
          {description ? (
            <p className="text-content-secondary type-ui mt-1">{description}</p>
          ) : null}
        </div>
        {trailing}
      </div>
      {children}
    </section>
  );
}

/** 设置中的整行二级导航，与普通设置行共用密度、表面和焦点。 */
export function SettingsNavigationRow({
  className,
  title,
  description,
  density = "default",
  visual,
  onClick,
  ariaLabel,
  to,
  trailing,
  showChevron = true,
}: {
  className?: string;
  title: ReactNode;
  description?: ReactNode;
  density?: "default" | "compact";
  visual?: ReactNode;
  trailing?: ReactNode;
  showChevron?: boolean;
  ariaLabel?: string;
} & ({ onClick: () => void; to?: never } | { to: string; onClick?: never })) {
  const compact = density === "compact";
  const settings = useContext(SettingsLayout);
  const rowClassName = settings
    ? cn("settings-link", compact && "settings-link-compact", className)
    : cn(
        "before:bg-border-subtle hover:bg-action-quiet-hover focus-visible:ring-ring duration-quick ease-ui relative flex w-full min-w-0 items-center text-left transition-[background-color] outline-none before:absolute before:top-0 before:h-px first:before:hidden focus-visible:ring-2 focus-visible:ring-inset",
        compact
          ? "min-h-row-default gap-2.5 px-3 py-2 before:inset-x-3"
          : "min-h-row-detail gap-4 px-4 py-3 before:inset-x-4",
        className,
      );
  const content = settings ? (
    <>
      {visual}
      <span className="ui-sg-label">
        <b>{title}</b>
        {description && <small>{description}</small>}
      </span>
      {trailing}
      {showChevron && <ChevronRight size={15} strokeWidth={1.5} aria-hidden />}
    </>
  ) : (
    <>
      {visual}
      <span className="min-w-0 flex-1">
        <span className="type-label text-content-primary block font-medium wrap-anywhere">
          {title}
        </span>
        {description ? (
          <span className="type-resource-body text-content-secondary block wrap-anywhere">
            {description}
          </span>
        ) : null}
      </span>
      {trailing}
      {showChevron ? (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "text-content-tertiary shrink-0",
            compact ? "size-icon-sm" : "size-icon-md",
          )}
        />
      ) : null}
    </>
  );
  return to !== undefined ? (
    <Link
      to={to}
      aria-label={ariaLabel}
      className={rowClassName}
      data-hover-row=""
    >
      {content}
    </Link>
  ) : (
    <button
      type="button"
      aria-label={ariaLabel}
      onClick={onClick}
      className={rowClassName}
      data-hover-row=""
    >
      {content}
    </button>
  );
}

/** 设置页用整宽细分隔线。其他场景沿用原有列表表面。 */
export function SettingsCard({
  children,
  className,
  navigation = false,
  ...props
}: ComponentProps<"div"> & { navigation?: boolean }) {
  if (useContext(SettingsLayout)) {
    return (
      <div
        data-slot="settings-card"
        className={cn("ui-sg-card", className)}
        {...props}
      >
        {children}
      </div>
    );
  }
  return (
    <div
      data-slot="settings-card"
      className={cn(
        "bg-resource-surface min-w-0 overflow-hidden rounded-lg",
        navigation && "hover-list",
        className,
      )}
      {...props}
    >
      {children}
      {navigation ? <HoverListFill /> : null}
    </div>
  );
}

/** 危险操作保留完整业务影响及所属动作，不引入另一套红色卡片。 */
export function SettingsDangerZone({
  title,
  actionTitle,
  description,
  action,
}: {
  title: ReactNode;
  actionTitle: ReactNode;
  description: ReactNode;
  action: ReactNode;
}) {
  return (
    <SettingsGroup title={title} className="settings-danger-zone">
      <SettingsCard>
        <SettingsRow grouped title={actionTitle} description={description}>
          {action}
        </SettingsRow>
      </SettingsCard>
    </SettingsGroup>
  );
}
