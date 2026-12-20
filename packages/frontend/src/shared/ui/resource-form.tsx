import type { ComponentProps, ReactNode } from "react";
import { useScrollFadeRef } from "@/shared/hooks/use-scroll-fade";
import { cn } from "@/shared/lib/cn";
import { PageHeader } from "./page-header";
import { ResourcePageFooter, ResourcePageSurface } from "./resource-page";
import { SettingsLayout } from "./settings-layout";
import {
  SettingsPaneBody,
  SettingsPaneFooter,
  SettingsPaneHeader,
} from "./settings-pane";

type FormAppearance = "page" | "pane" | "dialog";

/** 资源库保留自己的导航和底栏宿主，表单正文与设置页共用标题和内容列。 */
export function ResourceFormPage({
  title,
  backAction,
  children,
}: Pick<
  ComponentProps<typeof PageHeader>,
  "title" | "backAction" | "children"
>) {
  return (
    <ResourcePageSurface appearance="settings" contentLayout="pane">
      <PageHeader
        appearance="compact"
        layout="form"
        title={title}
        backAction={backAction}
        className="shrink-0"
      />
      {children}
    </ResourcePageSurface>
  );
}

/** 同一表单根据宿主选择操作栏，页头与底栏均不参与字段滚动。 */
export function ResourceForm({
  appearance,
  slot,
  paneHeader,
  children,
  footer,
  footerLabel,
  ...props
}: Omit<ComponentProps<"form">, "className"> & {
  appearance: FormAppearance;
  slot: string;
  paneHeader?: ComponentProps<typeof SettingsPaneHeader>;
  footer?: ReactNode;
  footerLabel: string;
}) {
  const footerProps = {
    "data-slot": `${slot}-footer`,
    "aria-label": footerLabel,
    children: footer,
  };
  return (
    <SettingsLayout value>
      <form
        {...props}
        data-slot={slot}
        className={cn(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden",
          appearance === "page" && "-mx-1",
        )}
      >
        {appearance === "pane" && paneHeader && (
          <SettingsPaneHeader {...paneHeader} />
        )}
        <ResourceFormBody appearance={appearance} slot={`${slot}-content`}>
          {children}
        </ResourceFormBody>
        {footer &&
          (appearance === "pane" ? (
            <SettingsPaneFooter {...footerProps} />
          ) : (
            <ResourcePageFooter
              appearance={appearance === "page" ? "settings" : "dialog"}
              {...footerProps}
            />
          ))}
      </form>
    </SettingsLayout>
  );
}

function ResourceFormBody({
  appearance,
  children,
  slot,
}: {
  appearance: FormAppearance;
  children: ReactNode;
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
            ? "scrollbar-hidden scroll-pb-scene-bottom min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-14"
            : undefined
      }
    >
      <div
        className={cn(
          "settings-form-fields grid min-w-0 grid-cols-1",
          appearance === "page" ? "gap-9" : "settings-surface gap-6",
        )}
      >
        {children}
      </div>
    </Body>
  );
}
