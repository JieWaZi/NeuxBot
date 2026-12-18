import {
  Suspense,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEventHandler,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/cn";
import { ContentLoadingState } from "@/shared/ui/content-loading-state";

export type ChatRightPanel =
  "workspace" | { kind: "settings"; scopeKey: string };

type ChatRightPanelHostProps = {
  activePanel?: "workspace";
  fullscreen?: boolean;
  overlay?: boolean;
  hidden?: boolean;
  id?: string;
  onDismiss?: () => void;
  onKeyDown?: KeyboardEventHandler<HTMLDivElement>;
  resizing?: boolean;
  solidOverlay?: boolean;
  workspaceLeading?: ReactNode;
  workspacePanel: ReactNode;
  side?: "left" | "right";
  persistent?: boolean;
};

/**
 * 工作台窗格随布局方向移动；会话变化由面板 props 和 scope state 驱动。
 */
export function ChatRightPanelHost({
  activePanel,
  fullscreen = false,
  overlay,
  hidden = false,
  id,
  onDismiss,
  onKeyDown,
  resizing = false,
  solidOverlay = false,
  workspaceLeading,
  workspacePanel,
  side = "right",
  persistent = false,
}: ChatRightPanelHostProps) {
  const { t } = useTranslation("chat");
  const [opened, setOpened] = useState(false);
  const region = useRef<HTMLDivElement>(null);
  const floating = Boolean(overlay && activePanel && !hidden && !fullscreen);
  useLayoutEffect(() => {
    const panel = region.current;
    if (!floating || !panel) return;
    const previous = document.activeElement;
    if (!panel.contains(previous)) panel.focus({ preventScroll: true });
    return () => {
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        !panel.contains(previous) &&
        (panel.contains(document.activeElement) ||
          document.activeElement === document.body)
      ) {
        previous.focus({ preventScroll: true });
      }
    };
  }, [floating]);
  if (activePanel === "workspace" && !hidden && !opened) setOpened(true);

  return (
    <div
      id={id}
      className={cn(
        "duration-layout ease-ui relative h-full min-h-0 min-w-0 overflow-visible transition-[width]",
        persistent || overlay === false
          ? "w-[var(--chat-right-panel-width)] shrink-0"
          : overlay
            ? "absolute inset-y-0 z-30 w-[var(--chat-right-panel-width)]"
            : "max-lg:absolute max-lg:inset-y-0 max-lg:z-30 max-lg:w-[min(88vw,var(--chat-right-panel-width))] lg:w-[var(--chat-right-panel-width)] lg:shrink-0",
        !persistent &&
          (overlay
            ? side === "left"
              ? "left-0"
              : "right-0"
            : overlay === undefined &&
              (side === "left" ? "max-lg:left-0" : "max-lg:right-0")),
        resizing && "transition-none",
        fullscreen && "absolute inset-0 z-40 w-full max-lg:w-full lg:w-full",
        (!activePanel || hidden) && "pointer-events-none invisible",
      )}
      aria-hidden={!activePanel || hidden}
      inert={!activePanel || hidden}
      onKeyDown={onKeyDown}
      data-chat-right-panel-host
      data-panel-collapsed={!activePanel || undefined}
      data-panel-mode={
        fullscreen || hidden ? undefined : overlay ? "overlay" : "docked"
      }
      data-resizing={resizing || undefined}
      data-testid="chat-right-panel-host"
    >
      {onDismiss && overlay !== false && !fullscreen ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={t("closeRightPanel")}
          className={cn(
            "bg-overlay absolute inset-y-0 w-screen backdrop-blur-sm",
            overlay ? "block" : "hidden max-lg:block",
            side === "left" ? "left-full" : "right-full",
          )}
          onClick={onDismiss}
        />
      ) : null}
      <div className="relative z-10 h-full min-h-0">
        {activePanel && !fullscreen ? workspaceLeading : null}
        <div
          className={cn(
            "absolute inset-0",
            solidOverlay &&
              (overlay === undefined
                ? "max-lg:bg-[var(--window-solid-surface-panel,var(--surface-panel))]"
                : "bg-[var(--window-solid-surface-panel,var(--surface-panel))]"),
            activePanel !== "workspace" && "pointer-events-none invisible",
          )}
          ref={region}
          tabIndex={floating ? -1 : undefined}
          data-workbench-region
          role="region"
          aria-label={t("workbench.title")}
          aria-hidden={activePanel !== "workspace"}
        >
          {opened ? (
            <Suspense
              fallback={
                <ContentLoadingState
                  label={t("common:pageLoading")}
                  className="h-full"
                />
              }
            >
              {workspacePanel}
            </Suspense>
          ) : null}
        </div>
      </div>
    </div>
  );
}
