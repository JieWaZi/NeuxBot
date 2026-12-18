import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { listWorkBoardExecutorsOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { Button } from "@/shared/ui/button";
import { Select } from "@/shared/ui/select";
import { WorkExecutorAvatar } from "./work-executor-avatar";

export function ExecutorFilter({
  value,
  label,
  kind,
  onChange,
}: {
  value: string;
  label: string;
  kind: string;
  onChange: (id: string, name: string, kind: string) => void;
}) {
  const { t } = useTranslation("workBoard");
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(text), 250);
    return () => window.clearTimeout(timer);
  }, [text]);
  const query = useQuery({
    ...listWorkBoardExecutorsOptions(
      withLocalErrorSurface({ query: { query: search } }),
    ),
    enabled: open,
  });
  const executors = query.data?.resources ?? [];
  const key = (kind?: string, id?: string) => [kind, id].join(":");
  return (
    <Select
      variant="search"
      width="filter"
      align="end"
      popoverWidth="default"
      value={key(kind, value)}
      title={value ? label || t("executor") : undefined}
      triggerLabel={value ? label || t("executor") : t("allExecutors")}
      triggerIcon={
        value ? (
          <WorkExecutorAvatar
            kind={kind}
            name={label}
            executorId={value}
            size="xs"
          />
        ) : null
      }
      searchLabel={t("executorSearch")}
      emptyLabel={t("noExecutors")}
      clearSearchLabel={t("clearSearch")}
      remote={{
        open,
        onOpenChange: setOpen,
        query: text,
        onSearch: setText,
        hint: executors.length >= 50 ? t("executorHint") : undefined,
        status:
          text !== search || query.isPending ? (
            <p role="status" className="type-caption p-2">
              {t("refresh")}
            </p>
          ) : query.isError ? (
            <Button variant="ghost" onClick={() => void query.refetch()}>
              {t("retry")}
            </Button>
          ) : undefined,
      }}
      options={executors.map((executor) => ({
        value: key(executor.kind, executor.id),
        label: executor.name || t("unknownExecutor"),
        icon: (
          <WorkExecutorAvatar
            kind={executor.kind}
            name={executor.name ?? ""}
            executorId={executor.id}
            size="sm"
          />
        ),
      }))}
      onValueChange={(next) => {
        const executor = executors.find(
          (item) => key(item.kind, item.id) === next,
        );
        if (executor)
          onChange(
            executor.id ?? "",
            executor.name ?? "",
            executor.kind ?? "waker",
          );
      }}
    />
  );
}
