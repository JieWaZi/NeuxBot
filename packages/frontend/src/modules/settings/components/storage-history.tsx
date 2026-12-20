import type { ReactNode, Ref } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/cn";
import { Button } from "@/shared/ui/button";
import { storageSize } from "./storage-feedback";

export function StorageHistory({
  ref,
  label,
  columns,
  children,
}: {
  ref?: Ref<HTMLDivElement>;
  label: string;
  columns: [string, string, string];
  children: ReactNode;
}) {
  const { t } = useTranslation("storage");
  return (
    <div
      ref={ref}
      className="ui-sb2-history ui-ss-rise min-w-0"
      role="table"
      aria-label={label}
    >
      <div className="ui-sb2-history__row ui-sb2-history__row--head" role="row">
        {columns.map((name) => (
          <span key={name} className="truncate" role="columnheader">
            {name}
          </span>
        ))}
        <span className="ui-sb2-history__end" role="columnheader">
          {t("size")}
        </span>
      </div>
      {children}
    </div>
  );
}

/** 标题按钮扩展到整行，末列操作保持独立的焦点与点击区域。 */
export function StorageHistoryRow({
  title,
  icon,
  subtitle,
  second,
  third,
  bytes,
  sizeHint,
  onOpen,
  action,
}: {
  title: string;
  icon?: ReactNode;
  subtitle?: string;
  second: string;
  third: string;
  bytes: number;
  sizeHint?: string;
  onOpen?: () => void;
  action?: ReactNode;
}) {
  const text = (
    <>
      {icon}
      <span className="min-w-0">
        <span className="block truncate">{title}</span>
        {subtitle && (
          <span className="type-caption text-content-secondary block truncate">
            {subtitle}
          </span>
        )}
        {third && (
          <span
            className="type-caption text-content-secondary hidden truncate @max-[760px]/ui-as-main:block"
            aria-hidden={onOpen ? true : undefined}
          >
            {third}
          </span>
        )}
      </span>
    </>
  );
  return (
    <div
      role="row"
      className={cn(
        "ui-sb2-history__row relative",
        onOpen &&
          "duration-quick ease-ui hover:bg-action-quiet-hover transition-colors",
      )}
    >
      <div role="cell" title={subtitle ? [title, subtitle].join(" · ") : title}>
        {onOpen ? (
          <Button
            type="button"
            variant="plain"
            size="row-label"
            className="w-full after:absolute after:inset-0"
            onClick={onOpen}
          >
            {text}
            <span className="sr-only">
              {[third, second].filter(Boolean).join(" · ")}
            </span>
          </Button>
        ) : (
          <div className="flex items-center gap-2">{text}</div>
        )}
      </div>
      <span role="cell" className="truncate" title={second}>
        {second}
      </span>
      <span role="cell" className="truncate" title={third}>
        {third}
      </span>
      <div role="cell" className="ui-sb2-history__end">
        <span className="min-w-0 text-right" title={sizeHint}>
          {storageSize(bytes)}
        </span>
        {action && <span className="relative flex shrink-0">{action}</span>}
      </div>
    </div>
  );
}
