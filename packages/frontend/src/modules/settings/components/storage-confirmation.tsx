import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { SettingsInlineConfirmation } from "@/shared/ui/settings-inline-confirmation";
import { StorageError } from "./storage-feedback";

export function StorageConfirmation({
  description,
  error,
  ...props
}: Omit<
  ComponentProps<typeof SettingsInlineConfirmation>,
  "cancel" | "error"
> & {
  error?: unknown;
}) {
  const { t } = useTranslation("storage");
  return (
    <SettingsInlineConfirmation
      {...props}
      description={<b>{description}</b>}
      cancel={t(props.confirm ? "cancel" : "close")}
      error={error != null ? <StorageError error={error} /> : null}
    />
  );
}
