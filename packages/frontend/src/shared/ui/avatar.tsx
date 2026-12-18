import type { StateId } from "@neuxbot/bloub/states";
import type { ExpressionId } from "@neuxbot/bloub/expressions";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/shared/lib/cn";
import { companionAvatar } from "@/shared/companion/appearance";
import { CompanionAvatar } from "@/shared/companion/companion-avatar";
import type {
  CompanionActivity,
  CompanionAttention,
} from "@/shared/companion/activity";

type AvatarProps = {
  name: string;
  src?: string;
  shape?: "circle" | "square";
  size?:
    | "xs"
    | "sm"
    | "md"
    | "navigation"
    | "lg"
    | "preview"
    | "xl"
    | "hero"
    | "docked";
  className?: string;
  activity?: CompanionActivity;
  attention?: CompanionAttention;
  interactive?: boolean;
  /** 团队消息的终态头像允许悬停反馈，离开后恢复业务状态。 */
  terminalHover?: boolean;
  /** 静态头像保留形状、材质和默认表情，不启动帧循环。 */
  animated?: boolean;
  preview?: boolean;
  deferTextureUntilVisible?: boolean;
  animation?: StateId;
  /** 仅覆盖装饰空闲场景的表情，保留已保存的外观资产和业务状态。 */
  expression?: ExpressionId;
  onDoubleInteract?: (trigger: HTMLElement) => void;
};
const sizeClass = {
  xs: "size-avatar-xs",
  sm: "size-avatar-sm",
  md: "size-avatar-md",
  navigation: "size-avatar-navigation",
  lg: "size-avatar-lg",
  preview: "size-avatar-preview",
  xl: "size-avatar-xl",
  hero: "size-avatar-hero",
  docked: "size-avatar-docked",
} as const;

export function Avatar({
  className,
  name,
  size = "md",
  src,
  activity,
  attention,
  interactive = true,
  terminalHover = false,
  animated = true,
  preview = false,
  deferTextureUntilVisible = size === "navigation",
  animation,
  expression,
  onDoubleInteract,
}: AvatarProps) {
  const canInteract = animated && (interactive || Boolean(onDoubleInteract));
  const image = (
    <CompanionAvatar
      avatar={companionAvatar(src, name)}
      textureResolution={
        size === "xs" || size === "sm" || size === "md" || size === "navigation"
          ? "thumbnail"
          : "full"
      }
      deferTextureUntilVisible={deferTextureUntilVisible}
      showTextureFallback={size !== "navigation"}
      activity={activity}
      attention={attention}
      animated={animated}
      interactive={canInteract}
      terminalHover={terminalHover}
      preview={preview}
      animation={animation}
      expression={expression}
    />
  );
  return (
    <span
      className={cn(
        "relative inline-flex shrink-0 align-middle",
        sizeClass[size],
        className,
      )}
      aria-hidden={canInteract ? undefined : true}
    >
      {canInteract ? (
        <AvatarInteraction name={name} onDoubleInteract={onDoubleInteract}>
          {image}
        </AvatarInteraction>
      ) : (
        image
      )}
    </span>
  );
}

function AvatarInteraction({
  name,
  onDoubleInteract,
  children,
}: Pick<AvatarProps, "name" | "onDoubleInteract"> & { children: ReactNode }) {
  const { t } = useTranslation("common");
  return (
    <button
      type="button"
      data-avatar-hover
      aria-label={t(
        onDoubleInteract ? "companion.showcase" : "companion.interact",
        { name },
      )}
      className="focus-visible:ring-ring before:min-h-control-md before:min-w-control-md relative block size-full cursor-pointer rounded-sm outline-none before:absolute before:top-1/2 before:left-1/2 before:-translate-x-1/2 before:-translate-y-1/2 focus-visible:ring-2"
      onPointerDown={(event) => event.stopPropagation()}
      onDoubleClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        onDoubleInteract?.(event.currentTarget);
      }}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.detail === 0) onDoubleInteract?.(event.currentTarget);
      }}
    >
      {children}
    </button>
  );
}

/** 静态缩略图与动态头像共用同一渲染层，固定采样而不创建播放循环。 */
export function StaticAvatar({
  name,
  src,
  size = "md",
  className,
}: Pick<AvatarProps, "name" | "src" | "size" | "className">) {
  return (
    <Avatar
      name={name}
      src={src}
      size={size}
      className={className}
      animated={false}
    />
  );
}

export function RoleAvatar({
  preset,
  size = "md",
}: {
  preset: string;
  size?: "md" | "lg";
}) {
  return <Avatar name={preset} src={preset} size={size} />;
}
