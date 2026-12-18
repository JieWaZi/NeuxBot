import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Select } from "./select";

const supportedZones = Intl.supportedValuesOf("timeZone");

/** 只选择 IANA 时区，保留历史别名；搜索内容不会成为表单值。 */
export function TimeZonePicker({
  id,
  value,
  onChange,
  required = false,
  disabled = false,
  "aria-label": ariaLabel,
}: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
}) {
  const { t } = useTranslation("common");
  const zones = useMemo(
    () =>
      [...new Set(["UTC", ...supportedZones, ...(value ? [value] : [])])]
        .sort()
        .map((zone) => ({ value: zone, label: zone })),
    [value],
  );
  return (
    <Select
      variant="search"
      id={id}
      disabled={disabled}
      size="md"
      aria-required={required}
      ariaLabel={ariaLabel || t("timeZonePicker.choose")}
      triggerLabel={value || t("timeZonePicker.choose")}
      value={value}
      onValueChange={onChange}
      options={zones}
      searchLabel={t("timeZonePicker.search")}
      clearSearchLabel={t("timeZonePicker.clear")}
      emptyLabel={t("timeZonePicker.empty")}
      filter={(option, term) =>
        option.value
          .toLocaleLowerCase()
          .replaceAll("_", " ")
          .includes(term.replaceAll("_", " "))
      }
    />
  );
}
