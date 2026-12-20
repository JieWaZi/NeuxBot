import type { ReactNode } from "react";

import {
  EmptyIllustration,
  type IllustrationKind,
} from "@/shared/ui/empty-illustration";
import { SettingsInset } from "./settings-section-layout";

/** 设置分区沿用原有标题栏和操作，在说明区内展示共享预览。 */
export function SettingsEmptyState({
  kind,
  title,
  description,
  actions,
}: {
  kind: IllustrationKind;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div
      data-slot="settings-empty"
      data-kind={kind}
      role={kind === "search" ? "status" : undefined}
    >
      <SettingsInset
        title={title}
        description={description}
        actions={actions}
        visual={<EmptyIllustration kind={kind} />}
      />
    </div>
  );
}
