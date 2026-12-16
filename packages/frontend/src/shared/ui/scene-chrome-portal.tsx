import {
  useCallback,
  createContext,
  useContext,
  useMemo,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefCallback,
} from "react";
import { createPortal } from "react-dom";

import { cn } from "@/shared/lib/cn";
import { useSceneChromeActions } from "./scene-chrome-actions";

type SceneChromePortalContextValue = {
  setTarget: RefCallback<HTMLDivElement>;
  target: HTMLDivElement | null;
  paneActionsTarget: HTMLDivElement | null;
  setPaneActionsTarget: RefCallback<HTMLDivElement>;
  accessoryTarget: HTMLDivElement | null;
  setAccessoryTarget: RefCallback<HTMLDivElement>;
  accessoryFullscreen: boolean;
  accessorySide: "left" | "right";
  setAccessoryWidth: (
    owner: string,
    width: number | null,
    fullscreen?: boolean,
    side?: "left" | "right",
  ) => void;
};

const SceneChromePortalContext =
  createContext<SceneChromePortalContextValue | null>(null);
const AccessoryWidthContext = createContext<number | null>(null);

/** 新旧顶栏交接时，旧节点卸载不能清空新节点已登记的位置。 */
function useChromeTarget() {
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const registerTarget = useCallback<RefCallback<HTMLDivElement>>((node) => {
    if (!node) return;
    setTarget(node);
    return () => setTarget((current) => (current === node ? null : current));
  }, []);
  return [target, registerTarget] as const;
}

export function SceneChromePortalProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [target, setTarget] = useChromeTarget();
  const [paneActionsTarget, setPaneActionsTarget] = useChromeTarget();
  const [accessoryTarget, setAccessoryTarget] = useChromeTarget();
  const [accessory, setAccessory] = useState<{
    owner: string;
    width: number;
    fullscreen: boolean;
    side: "left" | "right";
  } | null>(null);
  const setAccessoryWidth = useCallback(
    (
      owner: string,
      width: number | null,
      fullscreen = false,
      side: "left" | "right" = "right",
    ) =>
      setAccessory((current) =>
        width === null
          ? current?.owner === owner
            ? null
            : current
          : current?.owner === owner &&
              current.width === width &&
              current.fullscreen === fullscreen &&
              current.side === side
            ? current
            : { owner, width, fullscreen, side },
      ),
    [],
  );
  const accessoryFullscreen = accessory?.fullscreen ?? false;
  const accessorySide = accessory?.side ?? "right";
  const value = useMemo(
    () => ({
      setTarget,
      target,
      paneActionsTarget,
      setPaneActionsTarget,
      accessoryTarget,
      setAccessoryTarget,
      accessoryFullscreen,
      accessorySide,
      setAccessoryWidth,
    }),
    [
      target,
      setTarget,
      paneActionsTarget,
      setPaneActionsTarget,
      accessoryTarget,
      setAccessoryTarget,
      accessoryFullscreen,
      accessorySide,
      setAccessoryWidth,
    ],
  );

  return (
    <SceneChromePortalContext.Provider value={value}>
      <AccessoryWidthContext.Provider value={accessory?.width ?? null}>
        {children}
      </AccessoryWidthContext.Provider>
    </SceneChromePortalContext.Provider>
  );
}

export function SceneChromeHost({
  navigationCollapsed = false,
  children,
}: {
  navigationCollapsed?: boolean;
  children?: ReactNode;
}) {
  const context = useContext(SceneChromePortalContext);

  return (
    <div
      className="relative h-(--shell-titlebar-height) min-w-0"
      data-navigation-collapsed={navigationCollapsed || undefined}
      data-scene-chrome-host
      style={
        {
          "--scene-chrome-left-inset": navigationCollapsed
            ? "var(--shell-titlebar-navigation-width)"
            : "8px",
        } as CSSProperties
      }
    >
      <div
        ref={context?.setTarget}
        className={
          navigationCollapsed
            ? "h-full min-w-0 [&_[data-scene-tab-strip]]:pl-(--shell-titlebar-navigation-width) [&_[data-scene-tab-strip][data-accessory-left]]:pl-0"
            : "h-full min-w-0"
        }
      >
        {children}
      </div>
    </div>
  );
}

function SceneChromePortalAttachment({
  container,
  target,
}: {
  container: HTMLDivElement;
  target: HTMLDivElement;
}) {
  useLayoutEffect(() => {
    // 首次挂载或恢复时，React 会把样式提升到尚未接入文档的 Portal 根。
    // 在挂回顶栏前移到 head，避免后续同优先级的共享样式也插入这里并随顶栏移除。
    const { head } = container.ownerDocument;
    for (const style of container.querySelectorAll<HTMLStyleElement>(
      ":scope > style[data-precedence][data-href]",
    )) {
      const href = style.dataset.href;
      if (
        href &&
        head.querySelector(`style[data-href~="${CSS.escape(href)}"]`)
      ) {
        style.remove();
      } else {
        head.appendChild(style);
      }
    }
    // Activity 会暂停旧 Scene 的渲染；顶栏位于其 DOM 外，必须随 Effect 同步退出宿主。
    target.appendChild(container);
    return () => container.remove();
  }, [container, target]);
  return null;
}

export function SceneChromePortal({ children }: { children: ReactNode }) {
  const target = useContext(SceneChromePortalContext)?.target;
  const [container] = useState(() => {
    const element = document.createElement("div");
    element.className = "contents";
    return element;
  });
  return target
    ? createPortal(
        <>
          {/* 先接入文档，再运行后续内容的聚焦与布局 Effect；恢复时沿用同一容器。 */}
          <SceneChromePortalAttachment container={container} target={target} />
          {children}
        </>,
        container,
      )
    : children;
}

/** 当前 Scene 的内容将操作挂到主 pane 顶栏右端，随分屏排列移动。 */
export function SceneChromePaneActionsPortal({
  children,
}: {
  children: ReactNode;
}) {
  const target = useContext(SceneChromePortalContext)?.paneActionsTarget;
  return target ? createPortal(children, target) : null;
}

export function useSceneChromePaneActionsTargetSetter() {
  return useContext(SceneChromePortalContext)?.setPaneActionsTarget;
}

export function useSceneChromePortalTarget() {
  return useContext(SceneChromePortalContext)?.target ?? null;
}

export function useSceneChromeAccessoryTarget() {
  return useContext(SceneChromePortalContext)?.accessoryTarget ?? null;
}

export function useSceneChromeAccessoryTargetSetter() {
  return useContext(SceneChromePortalContext)?.setAccessoryTarget;
}

export function useSceneChromeAccessoryWidth() {
  return useContext(AccessoryWidthContext);
}

export function useSceneChromeAccessoryFullscreen() {
  return useContext(SceneChromePortalContext)?.accessoryFullscreen ?? false;
}

export function useSceneChromeAccessorySide() {
  return useContext(SceneChromePortalContext)?.accessorySide ?? "right";
}

export function useSceneChromeAccessoryWidthSetter() {
  return useContext(SceneChromePortalContext)?.setAccessoryWidth;
}

/** 主顶栏与独立 Scene 复用同一组 pane portal，宿主实例保持唯一。 */
export function SceneChromeLayout({
  children,
  className,
  leading,
  paneActions,
  actions,
}: {
  children: ReactNode;
  className?: string;
  leading?: ReactNode;
  paneActions?: ReactNode;
  actions?: ReactNode;
}) {
  const inheritedActions = useSceneChromeActions();
  const sceneActions = actions ?? inheritedActions;
  const hasSceneActions = Boolean(sceneActions);
  const setAccessoryTarget = useSceneChromeAccessoryTargetSetter();
  const setPaneActionsTarget = useSceneChromePaneActionsTargetSetter();
  const accessoryWidth = useSceneChromeAccessoryWidth();
  const accessoryFullscreen = useSceneChromeAccessoryFullscreen();
  const accessorySide = useSceneChromeAccessorySide();
  const accessoryAtLeft =
    accessorySide === "left" && Boolean(accessoryWidth) && !accessoryFullscreen;
  const actionRef = useRef<HTMLDivElement>(null);
  const [measuredActionWidth, setActionWidth] = useState(0);
  const actionWidth = sceneActions ? measuredActionWidth : 0;
  // JSX 身份随父组件 render 改变；实际尺寸变化由同一观察器处理。
  useLayoutEffect(() => {
    const actionElement = actionRef.current;
    if (!actionElement) return;
    const measure = () =>
      setActionWidth(actionElement.getBoundingClientRect().width);
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? undefined
        : new ResizeObserver(measure);
    observer?.observe(actionElement);
    return () => observer?.disconnect();
  }, [hasSceneActions, accessoryAtLeft]);
  const accessory = (
    <div
      key="accessory"
      className={cn(
        "relative flex h-full min-w-0 items-center",
        accessoryFullscreen ? "flex-1" : "shrink-0",
      )}
      style={
        {
          ...(accessoryFullscreen
            ? {
                marginLeft: "calc(-1 * var(--scene-chrome-left-inset, 8px))",
              }
            : {}),
          ...(!accessoryFullscreen
            ? { width: accessoryWidth ?? actionWidth }
            : {}),
          "--scene-chrome-actions-width": `${accessoryAtLeft ? 0 : actionWidth}px`,
        } as CSSProperties
      }
      data-scene-chrome-accessory-wrapper
    >
      <div
        ref={setAccessoryTarget}
        className="flex h-full min-w-0 flex-1 items-center overflow-hidden empty:hidden"
        data-scene-chrome-accessory
      />
      {accessoryWidth && !accessoryFullscreen ? (
        <span
          aria-hidden="true"
          className={cn(
            "bg-shell-separator pointer-events-none absolute top-1.5 bottom-1.5 z-10 w-px",
            accessoryAtLeft ? "right-0" : "left-0",
          )}
          data-scene-chrome-divider
        />
      ) : null}
      {sceneActions && !accessoryAtLeft ? (
        <div
          ref={actionRef}
          data-desktop-no-drag-region
          className="absolute inset-y-0 right-0 z-20 flex items-center gap-1 pr-2"
        >
          {sceneActions}
        </div>
      ) : null}
    </div>
  );

  return (
    <div
      data-desktop-drag-region
      data-scene-tab-strip
      data-accessory-left={accessoryAtLeft || undefined}
      className={cn(
        "bg-surface-chrome flex h-(--shell-titlebar-height) min-w-0 shrink-0 items-center pr-0",
        accessoryAtLeft ? "pl-0" : "pl-2",
        className,
      )}
    >
      {accessoryAtLeft ? accessory : null}
      {leading && !accessoryFullscreen ? (
        <div
          className={cn(
            "mr-1 flex shrink-0 items-center",
            accessoryAtLeft && "pl-2",
          )}
        >
          {leading}
        </div>
      ) : null}
      {children}
      {!accessoryFullscreen ? <div className="min-w-0 flex-1" /> : null}
      <div
        data-desktop-no-drag-region
        ref={setPaneActionsTarget}
        hidden={accessoryFullscreen}
        className={cn(
          "flex h-full shrink-0 items-center gap-1 px-2 empty:hidden",
          accessoryFullscreen && "hidden",
        )}
        data-scene-pane-actions
      >
        {paneActions}
      </div>
      {!accessoryAtLeft ? accessory : null}
      {sceneActions && accessoryAtLeft ? (
        <div
          data-desktop-no-drag-region
          ref={actionRef}
          className="flex h-full shrink-0 items-center gap-1 pr-2"
        >
          {sceneActions}
        </div>
      ) : null}
    </div>
  );
}
