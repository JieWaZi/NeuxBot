import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  companionAppearance,
  defaultCompanionAvatar,
  encodeCompanionAppearance,
  type CompanionAppearance,
} from "@/shared/companion/appearance";
import {
  prefersReducedMotion,
  subscribeReducedMotion,
} from "@/shared/hooks/use-reduced-motion-preference";
import { cn } from "@/shared/lib/cn";
import { Avatar } from "@/shared/ui/avatar";
import type { dropWorkBoardAvatars } from "./work-board-avatar-physics";
import { useWorkBoardAvatarExpression } from "./work-board-avatar-expressions";

const sizes = {
  wide: "[--pile-size:clamp(3.5rem,27cqi,8.5rem)]",
  hero: "[--pile-size:clamp(3rem,23cqi,7rem)]",
  medium: "[--pile-size:clamp(2.25rem,17cqi,5rem)]",
  small: "[--pile-size:clamp(1.5rem,12cqi,3.5rem)]",
} as const;

let attachPhysics: typeof dropWorkBoardAvatars | undefined;
let physicsPreparation: Promise<void> | undefined;

export function prepareWorkBoardAvatarPhysics(): Promise<void> {
  return (physicsPreparation ??= import("./work-board-avatar-physics").then(
    ({ dropWorkBoardAvatars }) => {
      attachPhysics = dropWorkBoardAvatars;
    },
    () => {
      physicsPreparation = undefined;
    },
  ));
}

// 静态落点用于减少动态效果偏好与加载失败时的完整构图。
const slots = [
  { size: "hero", x: 36, lift: 0, angle: -5 },
  { size: "wide", x: 71, lift: 0, angle: 9 },
  { size: "medium", x: 16, lift: 0, angle: 10 },
  { size: "small", x: 51, lift: 0, angle: -11 },
  { size: "small", x: 91, lift: 0, angle: -9 },
  { size: "small", x: 24, lift: 32, angle: 13 },
  { size: "small", x: 82, lift: 40, angle: 8 },
  { size: "medium", x: 58, lift: 55, angle: -12 },
  { size: "small", x: 8, lift: 60, angle: 8 },
  { size: "small", x: 35, lift: 70, angle: -6 },
  { size: "small", x: 72, lift: 85, angle: 10 },
  { size: "small", x: 92, lift: 75, angle: -8 },
] as const;

// 固定外观让动画可在伙伴和任务数据加载期间播放。
const accents = [
  {
    material: "plush",
    shape: "triangle",
    expression: "surpris",
    color: "f5c870",
  },
  {
    material: "balloon",
    shape: "galet",
    expression: "espiegle",
    color: "80c5b7",
  },
  {
    material: "particles",
    shape: "losange",
    expression: "timide",
    color: "c7a0e8",
  },
  { material: "plush", shape: "carre", expression: "hilare", color: "f0ab87" },
  {
    material: "plush",
    shape: "pentagone",
    expression: "attentif",
    color: "abc4ef",
  },
  {
    material: "plush",
    shape: "squircle",
    expression: "heureux",
    color: "a58bdf",
  },
  {
    material: "plush",
    shape: "galet",
    expression: "complice",
    color: "8cbdb0",
  },
  { material: "plush", shape: "nuage", expression: "reveur", color: "f3ac86" },
  {
    material: "particles",
    shape: "hexagone",
    expression: "curieux",
    color: "91abe7",
  },
  {
    material: "balloon",
    shape: "capsule",
    expression: "somnolent",
    color: "e68ba7",
  },
] satisfies CompanionAppearance[];

export function WorkBoardAvatars({ active }: { active: boolean }) {
  const slot = useRef<HTMLDivElement>(null);
  const [hasRoom, setHasRoom] = useState(false);
  if (!active && hasRoom) setHasRoom(false);
  // 容器查询决定何时显示；实际可用尺寸决定何时创建头像。
  useLayoutEffect(() => {
    const element = slot.current;
    if (!element || !active) return;
    if (typeof ResizeObserver === "undefined") {
      const measure = () => setHasRoom(element.clientWidth > 0);
      measure();
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setHasRoom(Math.round(entry.contentRect.width) > 0);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [active]);

  return (
    <div
      ref={slot}
      aria-hidden="true"
      data-work-board-avatars="right"
      className="@container/avatar-pile relative isolate hidden min-h-44 min-w-0 overflow-hidden @[52rem]/resource-page:block"
    >
      {active && hasRoom ? <WorkBoardAvatarPile /> : null}
    </div>
  );
}

function WorkBoardAvatarPile() {
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    let disposed = false;
    let visible = !("IntersectionObserver" in window);
    let hasVisibleBounds = false;
    let preparing = false;
    let played = false;
    let stop: (() => void) | undefined;
    const observesSize = typeof ResizeObserver !== "undefined";
    let size: { width: number; height: number } | undefined;

    function stopAnimation() {
      stop?.();
      stop = undefined;
    }

    function updateSize(width: number, height: number) {
      if (size?.width === width && size.height === height) return false;
      // 首次有效尺寸为已按视区结果启动的动画建立后续缩放基准。
      if (size || !width || !height) stopAnimation();
      size = { width, height };
      return true;
    }

    function sync() {
      if (!element || disposed) return;
      if (document.hidden || !visible || prefersReducedMotion()) {
        stopAnimation();
        return;
      }
      if (!observesSize) updateSize(element.clientWidth, element.clientHeight);
      const hasSize = size
        ? size.width > 0 && size.height > 0
        : hasVisibleBounds;
      if (stop || preparing || !hasSize) return;
      if (attachPhysics) {
        stop = attachPhysics(element, !played);
        if (stop) {
          played = true;
          delete element.dataset.pileStatic;
        }
        return;
      }
      preparing = true;
      void prepareWorkBoardAvatarPhysics().then(() => {
        preparing = false;
        if (disposed) return;
        if (attachPhysics) sync();
        else element.dataset.pileStatic = "";
      });
    }
    // 直接打开看板时，在等待视区观察结果的同时准备物理模块。
    if (!prefersReducedMotion() && !document.hidden)
      void prepareWorkBoardAvatarPhysics();
    const observer =
      "IntersectionObserver" in window
        ? new IntersectionObserver(([entry]) => {
            visible = Boolean(entry?.isIntersecting);
            hasVisibleBounds = Boolean(
              entry?.isIntersecting &&
              Math.round(entry.boundingClientRect.width) > 0 &&
              Math.round(entry.boundingClientRect.height) > 0,
            );
            sync();
          })
        : undefined;
    observer?.observe(element);
    const resizeObserver = observesSize
      ? new ResizeObserver(([entry]) => {
          if (!entry || disposed) return;
          const { width, height } = entry.contentRect;
          // 物理舞台使用整数 CSS 像素，亚像素变化无需重启。
          if (updateSize(Math.round(width), Math.round(height))) sync();
        })
      : undefined;
    resizeObserver?.observe(element);
    if (!resizeObserver) window.addEventListener("resize", sync);
    document.addEventListener("visibilitychange", sync);
    const unsubscribe = subscribeReducedMotion(sync);
    sync();
    return () => {
      disposed = true;
      stopAnimation();
      observer?.disconnect();
      resizeObserver?.disconnect();
      if (!resizeObserver) window.removeEventListener("resize", sync);
      document.removeEventListener("visibilitychange", sync);
      unsubscribe();
    };
  }, []);

  return (
    <div ref={stage} className="relative h-full min-h-44 w-full">
      <div className="work-board-avatar-light absolute inset-x-0 bottom-1 h-20" />
      {slots.map(({ size, x, lift, angle }, index) => {
        const accent = accents[index % accents.length];
        return (
          <WorkBoardAvatarPiece
            key={x}
            avatar={
              accent
                ? encodeCompanionAppearance(accent)
                : defaultCompanionAvatar
            }
            className={cn("work-board-avatar-piece absolute", sizes[size])}
            style={
              {
                "--pile-rest-x": `${x}%`,
                "--pile-lift": `${lift}px`,
                "--pile-rest-angle": `${angle}deg`,
              } as CSSProperties
            }
          />
        );
      })}
    </div>
  );
}

function WorkBoardAvatarPiece({
  avatar,
  className,
  style,
}: {
  avatar: string;
  className: string;
  style: CSSProperties;
}) {
  const host = useRef<HTMLDivElement>(null);
  const expression = useWorkBoardAvatarExpression(
    host,
    companionAppearance(avatar).expression,
  );
  return (
    <div ref={host} data-pile-avatar className={className} style={style}>
      <Avatar
        interactive={false}
        name=""
        src={avatar}
        expression={expression}
      />
    </div>
  );
}
