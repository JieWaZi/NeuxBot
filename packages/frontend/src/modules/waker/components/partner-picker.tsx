import { MultiSelect } from "@/shared/ui/multi-select";
import { useQuery } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { listWakersOptions, getWakerOptions } from "../api/waker-queries";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { StaticAvatar } from "@/shared/ui/avatar";
import { RadioGroup, RadioGroupOption } from "@/shared/ui/radio-group";
import { Button } from "@/shared/ui/button";
import { Select } from "@/shared/ui/select";
import {
  PickerSearch,
  PickerList,
  PickerOption,
  PickerCheckbox,
  PickerEmpty,
  PickerPanel,
  PickerHighlight,
} from "@/shared/ui/picker";
import {
  FieldControlTrigger,
  type FieldControlTriggerProps,
} from "@/shared/ui/field-control-trigger";
import { QueryState, QueryRefreshError } from "@/shared/ui/query-state";
import { ResourcePartnerAvatar } from "@/shared/ui/resource-management-card";

const actionChoiceLimit = 10;

export function PartnerPicker({
  selected,
  onChange,
  installed = [],
  onlyPartner,
  onNames,
  variant = "list",
  selectionMode = "multiple",
  label,
  actionTrigger,
  renderFirstAction,
  triggerContent,
  triggerProps,
  disabled = false,
}: {
  variant?: "list" | "select";
  selectionMode?: "single" | "multiple";
  disabled?: boolean;
  label?: string;
  actionTrigger?: ReactElement;
  renderFirstAction?: (close: () => void) => ReactNode;
  triggerContent?: ReactNode;
  triggerProps?: Pick<
    FieldControlTriggerProps,
    "appearance" | "size" | "width"
  >;
  selected: string[];
  onChange: (ids: string[]) => void;
  installed?: string[];
  onlyPartner?: string;
  onNames?: (names: Record<string, string>) => void;
}) {
  const { t } = useTranslation(["waker", "common"]);
  const [open, setOpen] = useState(false);
  const selectionLabel = useId();
  const showSettingsControl = triggerProps?.appearance === "settings";
  const needsData = actionTrigger
    ? open
    : variant === "list" ||
      open ||
      triggerContent === undefined ||
      Boolean(onNames);
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = actionTrigger ? actionChoiceLimit : 50;
  const changeOpen = (next: boolean) => {
    setOpen(next);
    if (!next && actionTrigger) setSearch("");
  };
  const library = useQuery({
    ...listWakersOptions(
      withLocalErrorSurface({
        query: {
          pageNum: page,
          pageSize,
          query: actionTrigger ? search.trim() : search,
        },
      }),
    ),
    enabled: needsData && !onlyPartner,
  });
  const owner = useQuery({
    ...getWakerOptions(
      withLocalErrorSurface({ path: { wakerId: onlyPartner ?? "pending" } }),
    ),
    enabled: needsData && Boolean(onlyPartner),
  });
  const query = onlyPartner ? owner : library;
  const partners = onlyPartner
    ? owner.data
      ? [owner.data]
      : []
    : (library.data?.resources ?? []).filter((item) => item.id);
  useEffect(() => {
    const items = onlyPartner
      ? owner.data
        ? [owner.data]
        : []
      : (library.data?.resources ?? []);
    onNames?.(
      Object.fromEntries(
        items
          .filter((item) => item.id)
          .map((item) => [item.id ?? "", item.name ?? ""]),
      ),
    );
  }, [onlyPartner, owner.data, library.data, onNames]);
  if (actionTrigger) {
    const firstAction =
      !search.trim() && renderFirstAction?.(() => changeOpen(false));
    const showSearch =
      Boolean(search) || (library.data?.totalSize ?? 0) > actionChoiceLimit;
    return (
      <Select
        variant="panel"
        open={open}
        onOpenChange={changeOpen}
        anchor="center"
        trigger={actionTrigger}
        align="start"
        width="compact"
        aria-label={label ?? t("picker.title")}
      >
        {showSearch ? (
          <PickerSearch
            aria-label={t("search")}
            placeholder={t("search")}
            clearLabel={t("common:partnerNavigation.clearSidebarSearch")}
            width="full"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        ) : null}
        <PickerList>
          {firstAction}
          {query.data ? (
            partners.length ? (
              partners.slice(0, actionChoiceLimit).map((partner) => (
                <PickerOption
                  key={partner.id}
                  aria-label={partner.name}
                  disabled={disabled || installed.includes(partner.id ?? "")}
                  onClick={() => {
                    if (!partner.id) return;
                    changeOpen(false);
                    onChange([partner.id]);
                  }}
                >
                  <StaticAvatar
                    name={partner.name ?? t("common:partnerNavigation.partner")}
                    src={partner.avatar}
                    size="xs"
                  />
                  <span className="min-w-0 truncate">
                    <PickerHighlight
                      text={partner.name ?? ""}
                      query={search.trim()}
                    />
                  </span>
                </PickerOption>
              ))
            ) : firstAction ? null : (
              <PickerEmpty>
                {t(
                  search.trim() ? "collection.noResults" : "picker.noPartners",
                )}
              </PickerEmpty>
            )
          ) : (
            <QueryState
              loadingLayout="content"
              pending={query.isPending}
              error={query.error}
              onRetry={() => void query.refetch()}
            />
          )}
          {query.data && query.isError && (
            <QueryRefreshError
              error={query.error}
              pending={query.isFetching}
              onRetry={() => void query.refetch()}
            />
          )}
        </PickerList>
      </Select>
    );
  }
  const content = (
    <>
      {!onlyPartner && (
        <PickerSearch
          clearLabel={t("common:partnerNavigation.clearSidebarSearch")}
          aria-label={t("search")}
          value={search}
          placeholder={t("search")}
          disabled={disabled}
          onChange={(event) => {
            setSearch(event.target.value);
            setPage(1);
          }}
        />
      )}
      {!query.data ? (
        <QueryState
          loadingLayout="content"
          pending={query.isPending}
          error={query.error}
          onRetry={() => void query.refetch()}
        />
      ) : partners.length === 0 ? (
        <PickerEmpty>{t("picker.noPartners")}</PickerEmpty>
      ) : (
        <PartnerChoiceList
          mode={selectionMode}
          selected={selected[0] ?? ""}
          onChange={(id) => {
            onChange([id]);
            if (variant === "select") setOpen(false);
          }}
        >
          {partners.map((partner) => {
            const id = partner.id;
            if (!id) return null;
            const existing = installed.includes(id);
            const content = (
              <span className="flex min-w-0 flex-1 items-center gap-2">
                <ResourcePartnerAvatar
                  name={partner.name ?? ""}
                  avatar={partner.avatar}
                  size="xs"
                />
                <span className="min-w-0 flex-1 truncate">
                  <PickerHighlight
                    text={partner.name ?? ""}
                    query={search.trim()}
                  />
                </span>
                {existing && (
                  <span className="type-caption text-muted-foreground">
                    {t("picker.installed")}
                  </span>
                )}
              </span>
            );
            return selectionMode === "single" ? (
              <RadioGroupOption
                data-hover-row=""
                key={id}
                value={id}
                aria-label={partner.name}
                disabled={existing || disabled}
                onClick={
                  variant === "select" && selected.includes(id)
                    ? () => setOpen(false)
                    : undefined
                }
              >
                {content}
              </RadioGroupOption>
            ) : (
              <PickerCheckbox
                key={id}
                aria-label={partner.name}
                checked={existing || selected.includes(id)}
                disabled={existing || disabled}
                onCheckedChange={(checked) =>
                  onChange(
                    checked
                      ? [...selected, id]
                      : selected.filter((value) => value !== id),
                  )
                }
              >
                {content}
              </PickerCheckbox>
            );
          })}
        </PartnerChoiceList>
      )}
      {query.data && query.isError && (
        <QueryRefreshError
          error={query.error}
          pending={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
      {!onlyPartner && (library.data?.totalSize ?? 0) > 50 && (
        <div className="flex items-center justify-between gap-3">
          <Button
            variant="ghost"
            disabled={disabled || page === 1}
            onClick={() => setPage(page - 1)}
          >
            {t("picker.previous")}
          </Button>
          <span className="type-caption">
            {t("picker.page", { page, count: library.data?.totalSize })}
          </span>
          <Button
            variant="ghost"
            disabled={disabled || page * 50 >= (library.data?.totalSize ?? 0)}
            onClick={() => setPage(page + 1)}
          >
            {t("picker.next")}
          </Button>
        </div>
      )}
    </>
  );
  if (variant === "list") return <PickerPanel>{content}</PickerPanel>;
  const PartnerSelect = selectionMode === "single" ? Select : MultiSelect;
  const names = partners
    .filter((partner) => selected.includes(partner.id ?? ""))
    .map((partner) => partner.name);
  return (
    <PartnerSelect
      variant="panel"
      open={open}
      onOpenChange={setOpen}
      trigger={
        <FieldControlTrigger
          {...triggerProps}
          disabled={disabled}
          aria-label={label ?? t("picker.title")}
          aria-describedby={selected.length ? selectionLabel : undefined}
        >
          <span id={selectionLabel} className="inline-flex min-w-0">
            {triggerContent ??
              (selected.length
                ? names.length === selected.length
                  ? names.join("、")
                  : t("picker.selectedPartners", { count: selected.length })
                : t(
                    selectionMode === "single"
                      ? "picker.title"
                      : "picker.placeholder",
                  ))}
          </span>
        </FieldControlTrigger>
      }
      align={showSettingsControl ? "end" : "start"}
      width={showSettingsControl ? "compact" : "trigger"}
      aria-label={label ?? t("picker.title")}
      className={
        showSettingsControl
          ? undefined
          : "max-h-[min(20rem,var(--radix-popover-content-available-height))]"
      }
    >
      {content}
    </PartnerSelect>
  );
}

function PartnerChoiceList({
  mode,
  selected,
  onChange,
  children,
}: {
  mode: "single" | "multiple";
  selected: string;
  onChange: (id: string) => void;
  children: ReactNode;
}) {
  return (
    <PickerList>
      {mode === "single" ? (
        <RadioGroup value={selected} onValueChange={onChange} className="gap-0">
          {children}
        </RadioGroup>
      ) : (
        children
      )}
    </PickerList>
  );
}
