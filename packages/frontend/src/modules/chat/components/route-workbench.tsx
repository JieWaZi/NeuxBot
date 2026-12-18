import {
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { ArrowLeftRight, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/cn";
import { trackHorizontalDrag } from "@/shared/lib/horizontal-drag";
import { Button } from "@/shared/ui/button";
import { ContentLoadingState } from "@/shared/ui/content-loading-state";
import { VerticalResizeHandle } from "@/shared/ui/vertical-resize-handle";
import { useSceneChromeAccessoryWidthSetter } from "@/shared/ui/scene-chrome-portal";
import { useRouteSceneActive } from "@/shared/workspace/app-scene-workspace";
import { createPanelLoader } from "@/shared/hooks/create-panel-loader";
import { ChatRightPanelHost } from "./chat-right-panel-host";
import {
  useWorkbench,
  useWorkbenchWidth,
  workbenchMinWidth,
} from "../workbench/workbench-store";
import type * as WorkbenchExports from "../workbench/right-workbench";

const useWorkbenchModule = createPanelLoader(
  () => import("../workbench/right-workbench"),
);

/** 工作台在第一次打开后才挂载，模块就绪的下一次提交即可使用顶栏和页签。 */
export function RightWorkbench(
  props: ComponentProps<typeof WorkbenchExports.RightWorkbench>,
) {
  const { t } = useTranslation("common");
  const module = useWorkbenchModule();
  if (!module)
    return <ContentLoadingState label={t("pageLoading")} className="h-full" />;
  return <module.RightWorkbench {...props} />;
}

// 分屏为消息和输入区保留可读宽度；放不下两个窗格时沿用浮层布局。
const chatMinWidth = 320;

function measureWorkspace(element: HTMLElement | null) {
  if (!element) return 0;
  return (
    element.getBoundingClientRect().width / (element.currentCSSZoom || 1) ||
    element.offsetWidth ||
    element.clientWidth
  );
}

function maximumWorkbenchWidth(availableWidth: number): number {
  if (availableWidth <= 0) return Infinity;
  return availableWidth < chatMinWidth + workbenchMinWidth
    ? availableWidth * 0.88
    : availableWidth - chatMinWidth;
}

/** 会话与业务详情共用宽度偏好、拖动边界和顶栏占位。 */
export function useWorkbenchLayout({
  scopeKey,
  workbenchVisible,
  workbenchPresented,
  fullView,
  panelSide,
  onSwap,
}: {
  scopeKey: string;
  workbenchVisible: boolean;
  workbenchPresented: boolean;
  fullView: boolean;
  panelSide: "left" | "right";
  onSwap?: () => void;
}) {
  const { t } = useTranslation("chat");
  const layoutRef = useRef<HTMLDivElement>(null);
  const [layoutWidth, setLayoutWidth] = useState(0);
  useLayoutEffect(() => {
    if (!workbenchPresented || !layoutRef.current) return;
    const element = layoutRef.current;
    const update = () => setLayoutWidth(measureWorkspace(element));
    update();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(update);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, [workbenchPresented]);
  const [dragWidth, setDragWidth] = useState<number>();
  const { width: workbenchWidth, setWidth: setWorkbenchWidth } =
    useWorkbenchWidth();
  const workbenchOverlay =
    layoutWidth > 0
      ? layoutWidth < chatMinWidth + workbenchMinWidth
      : undefined;
  const widthLimit = maximumWorkbenchWidth(layoutWidth);
  const displayWidth = Math.min(dragWidth ?? workbenchWidth, widthLimit);
  const setChromeAccessoryWidth = useSceneChromeAccessoryWidthSetter();
  useLayoutEffect(() => {
    if (!setChromeAccessoryWidth || !workbenchPresented) return;

    setChromeAccessoryWidth(scopeKey, displayWidth, fullView, panelSide);
    return () => setChromeAccessoryWidth(scopeKey, null);
  }, [
    displayWidth,
    fullView,
    scopeKey,
    panelSide,
    setChromeAccessoryWidth,
    workbenchPresented,
  ]);
  const dragCleanup = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(
    () => () => {
      if (!dragCleanup.current) return;
      dragCleanup.current();
      dragCleanup.current = undefined;
      setDragWidth(undefined);
    },
    [scopeKey, panelSide, fullView, workbenchPresented],
  );

  const handlePanelDragStart = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragCleanup.current?.();
    setDragWidth(displayWidth);
    const startX = event.clientX;
    const availableWidth = measureWorkspace(layoutRef.current);
    const startWidth = displayWidth;
    const zoom = event.currentTarget.currentCSSZoom || 1;
    dragCleanup.current = trackHorizontalDrag({
      initialX: startX,
      initialValue: startWidth,
      valueAt: (clientX) =>
        Math.min(
          maximumWorkbenchWidth(availableWidth),
          Math.max(
            workbenchMinWidth,
            startWidth +
              ((clientX - startX) / zoom) * (panelSide === "left" ? 1 : -1),
          ),
        ),
      // 拖动帧只更新可见宽度，结束时才保存和广播全局宽度。
      onChange: setDragWidth,
      onCommit: setWorkbenchWidth,
      onFinish: () => {
        dragCleanup.current = undefined;
        setDragWidth(undefined);
      },
    });
  };

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const availableWidth = measureWorkspace(layoutRef.current);
    const direction = panelSide === "left" ? 1 : -1;
    const width =
      event.key === "Home"
        ? workbenchMinWidth
        : event.key === "End"
          ? availableWidth
          : event.key === "ArrowLeft"
            ? displayWidth - 24 * direction
            : event.key === "ArrowRight"
              ? displayWidth + 24 * direction
              : undefined;
    if (width === undefined) return;
    event.preventDefault();
    setWorkbenchWidth(
      Math.min(
        maximumWorkbenchWidth(availableWidth),
        Math.max(workbenchMinWidth, width),
      ),
    );
  };

  const layoutStyle = {
    "--workbench-content-width": `${displayWidth}px`,
    "--chat-right-panel-width":
      workbenchVisible && !fullView ? `${displayWidth}px` : "0px",
  } as CSSProperties;
  const workspaceLeading = workbenchOverlay ? undefined : (
    <div
      className={cn(
        "group/outer-divider absolute inset-y-0 z-20 w-px",
        workbenchOverlay === undefined && "max-lg:hidden",
        panelSide === "left" ? "right-0" : "left-0",
      )}
    >
      <VerticalResizeHandle
        ariaLabel={t("workspace.resizePanel")}
        className="h-full"
        ariaValueMin={workbenchMinWidth}
        ariaValueMax={Number.isFinite(widthLimit) ? widthLimit : undefined}
        ariaValueNow={displayWidth}
        onKeyDown={handlePanelKeyDown}
        onMouseDown={handlePanelDragStart}
      />
      {onSwap && (
        <span className="bg-surface-scene pointer-events-none absolute top-1/2 left-1/2 z-30 -translate-x-1/2 -translate-y-1/2 rounded-full opacity-0 transition-opacity group-hover/outer-divider:pointer-events-auto group-hover/outer-divider:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100">
          <Button
            type="button"
            size="icon-sm"
            variant="secondary"
            shape="circle"
            aria-label={t("workbench.swapPanels")}
            title={t("workbench.swapPanels")}
            onClick={onSwap}
          >
            <ArrowLeftRight />
          </Button>
        </span>
      )}
    </div>
  );
  return {
    layoutRef,
    layoutStyle,
    workspaceLeading,
    workbenchOverlay,
    isResizing: dragWidth !== undefined,
  };
}

/** 由路由管理的单个详情页签。切换对象时复用工作台，只替换内容。 */
export function RouteWorkbench({
  scopeKey,
  contentId,
  title,
  icon,
  dismissLabel,
  onDismiss,
  detail,
  children,
}: {
  scopeKey: string;
  contentId?: string;
  title: string;
  icon: LucideIcon;
  dismissLabel: string;
  onDismiss: () => void;
  detail: ReactNode;
  children: ReactNode;
}) {
  const active = useRouteSceneActive();
  const visible = active && !!contentId;
  const { dispatch } = useWorkbench(scopeKey);
  useLayoutEffect(() => {
    if (visible && contentId)
      dispatch({ type: "register-content", contentId, title });
  }, [visible, contentId, title, dispatch]);
  const {
    layoutRef,
    layoutStyle,
    workspaceLeading,
    workbenchOverlay,
    isResizing,
  } = useWorkbenchLayout({
    scopeKey,
    workbenchVisible: visible,
    workbenchPresented: visible,
    fullView: false,
    panelSide: "right",
  });
  const escape = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (
      visible &&
      event.key === "Escape" &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing &&
      event.currentTarget.contains(event.target as Node)
    ) {
      event.preventDefault();
      onDismiss();
    }
  };
  return (
    <div
      ref={layoutRef}
      style={layoutStyle}
      className="relative flex h-full min-h-0 min-w-0 overflow-hidden"
      data-chat-layout
      data-workbench-side="right"
      data-docked-workbench={
        (visible && workbenchOverlay === false) || undefined
      }
    >
      <main
        className="bg-surface-scene relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
        inert={visible && workbenchOverlay === true}
      >
        {children}
      </main>
      <ChatRightPanelHost
        activePanel={visible ? "workspace" : undefined}
        overlay={workbenchOverlay}
        resizing={isResizing}
        solidOverlay={workbenchOverlay !== false}
        onDismiss={onDismiss}
        onKeyDown={escape}
        workspaceLeading={workspaceLeading}
        workspacePanel={
          <RightWorkbench
            contentOnly
            side="right"
            visible={visible}
            scopeKey={scopeKey}
            animateLayout={active && !isResizing}
            contentTab={
              contentId
                ? {
                    contentId,
                    title,
                    icon,
                    content: (
                      <div key={contentId} className="h-full min-h-0">
                        {detail}
                      </div>
                    ),
                  }
                : undefined
            }
            parentBusy={false}
            workspaceDirectory=""
            onDismiss={onDismiss}
            onEmpty={onDismiss}
            dismissLabel={dismissLabel}
            onHeaderKeyDown={escape}
          />
        }
      />
    </div>
  );
}
