import { Card as CleanCard } from "#affectui/card-clean";
import type {
  HTMLAttributes,
  TableHTMLAttributes,
  TdHTMLAttributes,
  ThHTMLAttributes,
} from "react";

import { cn } from "@/shared/lib/cn";
import { Skeleton } from "./skeleton";

type TableProps = TableHTMLAttributes<HTMLTableElement> & {
  containerClassName?: string;
};

export function Table({ className, containerClassName, ...props }: TableProps) {
  return (
    <CleanCard
      className={cn(
        "block w-full overflow-x-auto p-0 shadow-none",
        containerClassName,
      )}
    >
      <table
        className={cn("type-body w-full border-collapse", className)}
        {...props}
      />
    </CleanCard>
  );
}

export function TableHeader({
  className,
  ...props
}: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn("bg-muted/60", className)} {...props} />;
}

export function TableBody({
  className,
  ...props
}: HTMLAttributes<HTMLTableSectionElement>) {
  return (
    <tbody
      className={cn("[&_tr:last-child]:border-b-0", className)}
      {...props}
    />
  );
}

export function TableRow({
  className,
  ...props
}: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      className={cn(
        "border-border/70 h-row-default border-b transition-colors",
        className,
      )}
      {...props}
    />
  );
}

export function TableHead({
  className,
  ...props
}: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        "text-muted-foreground type-ui h-row-default px-3 text-left font-medium whitespace-nowrap",
        className,
      )}
      {...props}
    />
  );
}

export function TableCell({
  className,
  ...props
}: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td className={cn("px-3 py-2 align-middle", className)} {...props} />;
}

type TableEmptyRowsProps = {
  columnCount: number;
  count: number;
};

export function TableEmptyRows({ columnCount, count }: TableEmptyRowsProps) {
  return Array.from({ length: Math.max(0, count) }, (_, index) => (
    <TableRow
      key={`empty-row-${index}`}
      aria-hidden="true"
      data-table-empty-row
      className={index === count - 1 ? "border-b-0" : undefined}
    >
      <TableCell colSpan={columnCount} />
    </TableRow>
  ));
}

export function TableLoadingRows({
  columnCount,
  count = 5,
}: {
  columnCount: number;
  count?: number;
}) {
  return Array.from({ length: count }, (_, row) => (
    <TableRow key={row} aria-hidden="true">
      {Array.from({ length: columnCount }, (_, column) => (
        <TableCell key={column}>
          <Skeleton className={cn("h-3", column === 0 ? "w-4/5" : "w-3/5")} />
        </TableCell>
      ))}
    </TableRow>
  ));
}

export function TableLoadingCaption({ label }: { label: string }) {
  return (
    <caption className="sr-only">
      <span role="status" aria-busy="true" aria-label={label} />
    </caption>
  );
}
