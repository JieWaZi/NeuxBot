import { PickerList, PickerSearch, PickerHighlight } from "./picker";
import { RadioGroup, RadioGroupOption } from "./radio-group";
import { ComposerModel } from "#affectui/chat-composer-clean";
import type { ComponentProps, ReactNode } from "react";
import { useTranslation } from "react-i18next";

/** 原生 Chat Composer 按钮接入可搜索的多运行时目录，按实际启用的选项说明当前模型。 */
export function ModelPickerTrigger({
  icon,
  label,
  name,
  account,
  effort,
  fast,
  ...props
}: Omit<ComponentProps<"button">, "name"> & {
  icon: ReactNode;
  label: string;
  name: string;
  account?: string;
  effort?: string;
  fast?: boolean;
}) {
  const { t } = useTranslation("common");
  const selection = [
    label,
    name,
    account,
    effort,
    fast && t("executionSelection.fast"),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <ComposerModel
      data-testid="composer-model-control"
      aria-label={selection}
      title={selection}
      model={name}
      logo={icon}
      {...props}
    />
  );
}

export function ModelPickerSearch({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const { t } = useTranslation("aiAccounts");
  return (
    <PickerSearch
      data-model-search
      containerClassName={className}
      aria-label={t("searchModels")}
      placeholder={t("searchModels")}
      clearLabel={t("clearSearch")}
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

export function ModelPickerList({
  value,
  onValueChange,
  children,
  className,
  pending,
}: {
  value: string | null;
  onValueChange: (value: string) => void;
  children: ReactNode;
  className?: string;
  pending?: boolean;
}) {
  const { t } = useTranslation("chat");
  return (
    <PickerList className={className} aria-busy={pending || undefined}>
      <RadioGroup
        aria-label={t("modelPicker.chooseModel")}
        value={value}
        onValueChange={onValueChange}
        className="gap-0"
      >
        {children}
      </RadioGroup>
    </PickerList>
  );
}

export function ModelPickerOption({
  name,
  query,
  children,
  ...props
}: ComponentProps<typeof RadioGroupOption> & {
  name: string;
  query: string;
}) {
  return (
    <RadioGroupOption data-hover-row="" aria-label={name} {...props}>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate" title={name}>
          <PickerHighlight text={name} query={query.trim()} />
        </span>
        {children}
      </span>
    </RadioGroupOption>
  );
}
