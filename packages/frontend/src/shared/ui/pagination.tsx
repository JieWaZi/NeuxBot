import { ChevronLeft, ChevronRight, Ellipsis } from "lucide-react";
import { useContext } from "react";
import { SettingsLayout } from "./settings-layout";
import { Select, SelectMenuItem } from "@/shared/ui/select";
import {
  Pagination as CleanPagination,
  slots,
} from "#affectui/pagination-clean";
import { FieldControlChevron } from "./field-control-trigger";

import { Button } from "@/shared/ui/button";

const settingsIcons = {
  previous: <ChevronLeft size={14} strokeWidth={1.5} aria-hidden="true" />,
  next: <ChevronRight size={14} strokeWidth={1.5} aria-hidden="true" />,
  gap: <Ellipsis size={14} strokeWidth={1.5} aria-hidden="true" />,
};

type PaginationGap = "start-gap" | "end-gap";

export type PaginationItem = number | PaginationGap;

export type PaginationLabels = {
  navigation: string;
  next: string;
  page: (page: number) => string;
  pageSize: (pageSize: number) => string;
  pageSizeSelection: string;
  previous: string;
  total: (totalItems: number) => string;
};

export type PaginationProps = {
  labels: PaginationLabels;
  onPageChange: (page: number) => void;
  onPageSizeChange?: (pageSize: number) => void;
  page: number;
  pageSize: number;
  pageSizeOptions?: readonly number[];
  pending?: boolean;
  totalItems: number;
};

export function paginationItems(page: number, totalPages: number) {
  return slots(page, totalPages).map(
    (item, index): PaginationItem =>
      item || (index === 1 ? "start-gap" : "end-gap"),
  );
}

export function Pagination({
  labels,
  onPageChange,
  onPageSizeChange,
  page,
  pageSize,
  pageSizeOptions,
  totalItems,
  pending = false,
}: PaginationProps) {
  const settings = useContext(SettingsLayout);
  const normalizedPageSize = Math.max(1, pageSize);
  const normalizedTotalItems = Math.max(0, totalItems);
  const totalPages = Math.max(
    1,
    Math.ceil(normalizedTotalItems / normalizedPageSize),
  );
  const currentPage = Math.min(Math.max(page, 1), totalPages);

  return (
    <CleanPagination
      aria-label={labels.navigation}
      labels={labels}
      icons={settings ? settingsIcons : undefined}
      page={currentPage}
      pageCount={totalPages}
      onPageChange={onPageChange}
      disabled={pending}
      summary={labels.total(normalizedTotalItems)}
      sizePicker={
        pageSizeOptions && onPageSizeChange ? (
          <Select
            variant="menu"
            align="start"
            value={String(normalizedPageSize)}
            onValueChange={(value) => onPageSizeChange(Number(value))}
            trigger={
              <Button
                type="button"
                disabled={pending}
                size="sm"
                variant="ghost"
                aria-label={labels.pageSizeSelection}
              >
                {labels.pageSize(normalizedPageSize)}
                <FieldControlChevron />
              </Button>
            }
          >
            {pageSizeOptions.map((option) => (
              <SelectMenuItem key={option} value={String(option)}>
                {labels.pageSize(option)}
              </SelectMenuItem>
            ))}
          </Select>
        ) : null
      }
    />
  );
}
