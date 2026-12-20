import { Filter, Plus, type LucideIcon } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CleanMenu, IconButton } from "@/shared/ui/clean-menu";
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
}: {
  icon: LucideIcon;
  label: string;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <IconButton
          label={label}
          title=""
          icon={<Icon strokeWidth={1.5} />}
          onClick={onClick}
        />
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
}: {
  counts?: Partial<Record<Exclude<SidebarConversationFilter, "all">, number>>;
  filter: SidebarConversationFilter;
  onFilterChange: (filter: SidebarConversationFilter) => void;
  onManageEntities: (kind: "waker" | "team") => void;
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
      <CleanMenu
        icon={<Filter strokeWidth={1.5} />}
        label={filterLabel}
        pressed={filter !== "all"}
        tooltip={`${filterLabel} · ${labels[filter]}`}
        items={filters.map((value) => ({
          label: labels[value],
          checked: filter === value,
          count: totals[value]?.toLocaleString(i18n.language),
          onSelect: () => onFilterChange(value),
        }))}
      />
      <CleanMenu
        icon={<Plus strokeWidth={1.5} />}
        label={createLabel}
        items={[
          {
            label: t("partnerNavigation.createWaker"),
            onSelect: () => onManageEntities("waker"),
          },
          {
            label: t("partnerNavigation.createTeam"),
            onSelect: () => onManageEntities("team"),
          },
        ]}
      />
    </SidebarConversationHeader>
  );
}
