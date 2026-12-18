import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { listWorkspaceGitBranches } from "@/shared/platform";
import { FieldControlTrigger } from "@/shared/ui/field-control-trigger";
import { Select } from "@/shared/ui/select";
import {
  PickerSearch,
  PickerList,
  PickerOption,
  PickerEmpty,
  PickerHighlight,
  usePickerCursor,
} from "@/shared/ui/picker";

const branchLimit = 100;

type GitComparisonBasePickerProps = {
  active: boolean;
  chatId?: string;
  root: string;
  repository: string;
  value: string;
  label: string;
  automaticLabel: string;
  title?: string;
  onChange: (base: string) => void;
};

/** 菜单输入和查询结果由弹层持有，输入时无需重渲染 Diff。 */
export function GitComparisonBasePicker({
  active,
  label,
  title,
  onChange,
  ...options
}: GitComparisonBasePickerProps) {
  const { t } = useTranslation("chat");
  const [open, setOpen] = useState(false);

  return (
    <Select
      variant="panel"
      open={active && open}
      onOpenChange={setOpen}
      modal={false}
      trigger={
        <FieldControlTrigger
          aria-label={t("workspace.git.diffBase")}
          appearance="toolbar"
          width={null}
          size="sm"
          className="max-w-44 min-w-0"
          title={title}
        >
          <span>{label}</span>
        </FieldControlTrigger>
      }
      align="start"
      width="wide"
      aria-label={t("workspace.git.diffBase")}
    >
      <ComparisonBaseOptions
        {...options}
        onChange={(base) => {
          setOpen(false);
          if (base !== options.value) onChange(base);
        }}
      />
    </Select>
  );
}

function ComparisonBaseOptions({
  chatId,
  root,
  repository,
  value,
  automaticLabel,
  onChange,
}: Omit<GitComparisonBasePickerProps, "active" | "label" | "title">) {
  const { t } = useTranslation("chat");
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const term = input.trim();
  useEffect(() => {
    if (term === search) return;
    const timeout = setTimeout(() => setSearch(term), 180);
    return () => clearTimeout(timeout);
  }, [term, search]);
  const branches = useQuery({
    queryKey: [
      "scoped-git-branches",
      chatId,
      root,
      repository,
      search,
      branchLimit,
    ],
    queryFn: ({ signal }) =>
      listWorkspaceGitBranches(root, {
        chatId,
        repository,
        limit: branchLimit,
        signal,
        ...(search ? { query: search } : {}),
      }),
    staleTime: 30_000,
  });
  const loading = term !== search || branches.isPending;
  const normalizedSearch = search.toLowerCase();
  const matching = loading
    ? []
    : (branches.data?.branches ?? []).filter(
        ({ name, isCurrent }) =>
          !isCurrent &&
          name !== "HEAD" &&
          (!normalizedSearch || name.toLowerCase().includes(normalizedSearch)),
      );
  const branchItems = matching
    .slice(0, branchLimit)
    .map(({ name }) => ({ value: name, label: name }));
  const items = term
    ? branchItems
    : [{ value: "", label: automaticLabel }, ...branchItems];
  const cursor = usePickerCursor(items.length);
  const highlighted = items[cursor.active];

  return (
    <>
      <PickerSearch
        role="combobox"
        aria-label={t("branchSwitch.search")}
        clearLabel={t("common:clearSearch")}
        aria-autocomplete="list"
        aria-expanded
        aria-controls={cursor.listId}
        aria-activedescendant={cursor.activeId}
        placeholder={t("branchSwitch.searchPlaceholder")}
        value={input}
        width="full"
        containerClassName="shrink-0"
        onChange={(event) => {
          setInput(event.target.value);
          cursor.reset();
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter" && highlighted) {
            event.preventDefault();
            onChange(highlighted.value);
          }
          if (
            !items.length ||
            (event.key !== "ArrowDown" && event.key !== "ArrowUp")
          )
            return;
          event.preventDefault();
          cursor.move(event.key);
        }}
      />
      <PickerList
        id={cursor.listId}
        role="listbox"
        aria-label={t("branchSwitch.listLabel")}
        aria-busy={loading}
      >
        {items.map((item, index) => (
          <PickerOption
            key={item.value}
            {...cursor.option(index)}
            aria-label={item.label}
            aria-selected={item.value === value}
            title={item.label}
            onClick={() => onChange(item.value)}
          >
            <span className="flex-1 truncate">
              <PickerHighlight text={item.label} query={term} />
            </span>
          </PickerOption>
        ))}
        {loading ? (
          <p
            role="status"
            className="text-content-muted type-caption px-2 py-1"
          >
            {t("branchSwitch.loading")}
          </p>
        ) : branches.isError ? (
          <p role="alert" className="text-destructive type-caption px-2 py-1">
            {t("branchSwitch.loadError")}
          </p>
        ) : term && !matching.length ? (
          <PickerEmpty>{t("branchSwitch.empty")}</PickerEmpty>
        ) : null}
      </PickerList>
      {!loading && (branches.data?.hasMore || matching.length > branchLimit) ? (
        <p className="text-content-muted type-caption shrink-0 px-2 py-1">
          {t("workspace.git.refineBranchSearch")}
        </p>
      ) : null}
    </>
  );
}
