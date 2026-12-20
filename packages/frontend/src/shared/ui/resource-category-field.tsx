import { MultiSelect } from "@/shared/ui/multi-select";
import { useQuery } from "@tanstack/react-query";
import { useContext, useId } from "react";
import { useTranslation } from "react-i18next";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { listResourceCategoriesOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { QueryRefreshError } from "./query-state";
import { SettingsLayout } from "./settings-layout";

type ResourceCategoryProps = {
  type: "plugin" | "skill" | "connector" | "workflow";
  value: readonly string[];
  onValueChange: (value: string[]) => void;
  disabled?: boolean;
};

export function ResourceCategoryField(props: ResourceCategoryProps) {
  const { t } = useTranslation("common");
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1.5">
      <label
        htmlFor={id}
        className="type-resource-caption text-resource-secondary font-medium"
      >
        {t("resourceCategory.label")}
      </label>
      <ResourceCategoryInput id={id} {...props} />
    </div>
  );
}

/** 堆叠字段与设置行共用词库及标签草稿，分类随所属表单保存。 */
export function ResourceCategoryInput({
  id,
  type,
  value,
  onValueChange,
  disabled,
}: ResourceCategoryProps & { id?: string }) {
  const { t } = useTranslation("common");
  const settings = useContext(SettingsLayout);
  const query = useQuery(
    listResourceCategoriesOptions(withLocalErrorSurface({ query: { type } })),
  );
  return (
    <>
      <MultiSelect
        variant="tags"
        appearance={settings ? "default" : "catalog"}
        id={id}
        label={t("resourceCategory.label")}
        placeholder={t("resourceCategory.placeholder")}
        value={value}
        options={(query.data ?? []).flatMap((item) =>
          item.name ? [item.name] : [],
        )}
        onValueChange={onValueChange}
        disabled={disabled}
        createLabel={(name) => t("resourceCategory.create", { name })}
        removeLabel={(name) => t("resourceCategory.remove", { name })}
        emptyLabel={t("resourceCategory.empty")}
        loading={query.isPending}
        loadingLabel={t("resourceCategory.loading")}
      />
      {query.isError && (
        <QueryRefreshError
          error={query.error}
          pending={query.isFetching}
          onRetry={() => void query.refetch()}
        />
      )}
    </>
  );
}
