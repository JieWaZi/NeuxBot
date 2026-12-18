import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/cn";
import { ContentLoadingState } from "@/shared/ui/content-loading-state";

/** 解析器尚未就绪时，占位只填充预览区。 */
export function WorkspacePreviewLoading({
  className,
  layout = "preview",
}: Pick<ComponentProps<typeof ContentLoadingState>, "className" | "layout">) {
  const { t } = useTranslation("chat");
  return (
    <ContentLoadingState
      label={t("workspace.previewLoading")}
      layout={layout}
      className={cn("h-full min-h-0 overflow-hidden", className)}
    />
  );
}
