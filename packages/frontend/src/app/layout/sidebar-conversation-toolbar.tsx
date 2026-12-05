import { Filter, Plus, Search } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type { SidebarConversationFilter } from "./partner-navigation-preferences";

const filters = ["all", "waker", "team"] as const;

export function SidebarConversationHeader({
  children,
  title,
}: {
  children: ReactNode;
  title: string;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 px-3 pt-2 pb-1">
      <h2 className="type-title text-content-primary min-w-0 flex-1 truncate font-semibold">
        {title}
      </h2>
      {children}
    </div>
  );
}

export function SidebarConversationAction({
  icon: Icon,
  label,
  onClick,
  opensDialog,
}: {
  icon: typeof Search;
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
  opensDialog?: boolean;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label={label}
          aria-haspopup={opensDialog ? "dialog" : undefined}
          onClick={onClick}
        >
          <Icon aria-hidden="true" strokeWidth={1.5} />
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}

export function SidebarConversationToolbar({
  counts,
  filter,
  onFilterChange,
  onManageEntities,
  onOpenSearch,
}: {
  counts?: Partial<Record<Exclude<SidebarConversationFilter, "all">, number>>;
  filter: SidebarConversationFilter;
  onFilterChange: (filter: SidebarConversationFilter) => void;
  onManageEntities: (kind: "waker" | "team") => void;
  onOpenSearch: (origin: HTMLElement) => void;
}) {
  const { t, i18n } = useTranslation("common");
  const filterLabel = t("partnerNavigation.filterChats");
  const createLabel = t("partnerNavigation.create");
  const labels = {
    all: t("partnerNavigation.filterAllChats"),
    waker: t("partnerNavigation.filterPartners"),
    team: t("partnerNavigation.filterTeams"),
  };
  const totals = {
    ...counts,
    all:
      counts?.waker !== undefined && counts.team !== undefined
        ? counts.waker + counts.team
        : undefined,
  };

  return (
    <SidebarConversationHeader title={t("partnerNavigation.partnerList")}>
      <SidebarConversationAction
        icon={Search}
        label={t("partnerNavigation.sidebarSearch")}
        opensDialog
        onClick={(event) => onOpenSearch(event.currentTarget)}
      />
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className={
                  filter === "all"
                    ? undefined
                    : "bg-selection-surface text-content-primary"
                }
                aria-label={filterLabel}
              >
                <Filter aria-hidden="true" strokeWidth={1.5} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{`${filterLabel} · ${labels[filter]}`}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" aria-label={filterLabel}>
          <DropdownMenuRadioGroup value={filter}>
            {filters.map((value) => {
              const count = totals[value];
              return (
                <DropdownMenuRadioItem
                  key={value}
                  value={value}
                  onSelect={() => onFilterChange(value)}
                >
                  <span className="flex-1 truncate">{labels[value]}</span>
                  {count !== undefined && (
                    <span className="text-content-muted tabular-nums">
                      {count.toLocaleString(i18n.language)}
                    </span>
                  )}
                  {value !== filter && (
                    <span
                      aria-hidden="true"
                      className="size-icon-sm shrink-0"
                    />
                  )}
                </DropdownMenuRadioItem>
              );
            })}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={createLabel}
              >
                <Plus aria-hidden="true" strokeWidth={1.5} />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent>{createLabel}</TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="end" aria-label={createLabel}>
          <DropdownMenuItem onSelect={() => onManageEntities("waker")}>
            {t("partnerNavigation.createWaker")}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onManageEntities("team")}>
            {t("partnerNavigation.createTeam")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </SidebarConversationHeader>
  );
}
