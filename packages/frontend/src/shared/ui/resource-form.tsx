import type { ReactNode } from "react";
import { useScrollFadeRef } from "@/shared/hooks/use-scroll-fade";
import { cn } from "@/shared/lib/cn";
import { SettingsLayout } from "./settings-layout";
import { SettingsPaneBody } from "./settings-pane";

/** 页头和操作栏留在滚动区外，右栏与弹窗的选项放在首组字段之前。 */
export function ResourceFormBody({
  appearance,
  children,
  control,
  slot,
}: {
  appearance: "page" | "pane" | "dialog";
  children: ReactNode;
  control?: ReactNode;
  slot: string;
}) {
  const viewportRef = useScrollFadeRef();
  const Body = appearance === "pane" ? SettingsPaneBody : "div";
  return (
    <Body
      ref={appearance === "page" ? viewportRef : undefined}
      data-slot={slot}
      className={
        appearance === "dialog"
          ? "scrollbar-hidden min-h-0 flex-1 overflow-y-auto px-6 py-2"
          : appearance === "page"
            ? "scrollbar-hidden scroll-pb-scene-bottom min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain pb-8"
            : undefined
      }
    >
      <div className="grid min-w-0 gap-4">
        {control}
        <SettingsLayout value>
          <div
            className={cn(
              "settings-surface grid min-w-0 gap-6",
              appearance === "page" && "px-1",
            )}
          >
            {children}
          </div>
        </SettingsLayout>
      </div>
    </Body>
  );
}
