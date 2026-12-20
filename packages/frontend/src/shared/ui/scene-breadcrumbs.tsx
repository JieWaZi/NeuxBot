import { Breadcrumb } from "#affectui/breadcrumb-clean";
import { CornerDownRight, Ellipsis } from "lucide-react";
import { useContext } from "react";
import { SettingsLayout } from "./settings-layout";
import { useTranslation } from "react-i18next";

import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { NativeOverlayPresence } from "./native-overlay";
import { SceneChromeLayout, SceneChromePortal } from "./scene-chrome-portal";

const settingsFoldIcons = {
  more: <Ellipsis size={16} strokeWidth={1.5} aria-hidden="true" />,
  nest: <CornerDownRight size={15} strokeWidth={1.5} aria-hidden="true" />,
};

export type SceneBreadcrumbItem = {
  readonly label: string;
  readonly href?: string;
  readonly state?: unknown;
};

/** 页面只贡献已读取的展示路径；后台保活结果不能写入当前顶栏。 */
export function SceneBreadcrumbs({
  ariaLabel,
  items,
}: {
  ariaLabel: string;
  items: readonly SceneBreadcrumbItem[];
}) {
  const { t } = useTranslation("common");
  const active = useRouteSceneActive();
  const settings = useContext(SettingsLayout);
  if (!active || !items.length) return null;
  return (
    <SceneChromePortal>
      <SceneChromeLayout>
        <Breadcrumb
          aria-label={ariaLabel}
          data-desktop-no-drag-region
          items={items}
          foldIcons={settings ? settingsFoldIcons : undefined}
          moreLabel={(count) => t("moreBreadcrumbs", { count })}
          overlay={<NativeOverlayPresence />}
        />
      </SceneChromeLayout>
    </SceneChromePortal>
  );
}
