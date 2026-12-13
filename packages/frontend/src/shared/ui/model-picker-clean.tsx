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
      onKeyDown={(event) => {
        if (
          (event.key !== "ArrowDown" && event.key !== "ArrowUp") ||
          event.currentTarget.getAttribute("aria-expanded") === "true"
        )
          return;
        event.preventDefault();
        event.currentTarget.click();
      }}
      {...props}
    />
  );
}
