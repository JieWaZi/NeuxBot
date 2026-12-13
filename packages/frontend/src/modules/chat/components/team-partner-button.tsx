import type { ComponentProps, CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";
import { useOrdinaryConversation } from "../ordinary-conversation/context";

import {
  companionAppearance,
  companionAvatar,
} from "@/shared/companion/appearance";
import type { CompanionActivity } from "@/shared/companion/activity";
import { CompanionAvatar } from "@/shared/companion/companion-avatar";
import { cn } from "@/shared/lib/cn";
import { Button, buttonVariants } from "@/shared/ui/button";

function TeamPartnerAvatar({
  name,
  avatar,
  activity,
  interactive,
  identityReady,
}: {
  name: string;
  avatar?: string;
  activity?: CompanionActivity;
  interactive: boolean;
  identityReady: boolean;
}) {
  return (
    <span className="size-avatar-xs inline-flex shrink-0" aria-hidden="true">
      {identityReady && (
        <CompanionAvatar
          avatar={companionAvatar(avatar, name)}
          textureResolution="thumbnail"
          animated={interactive || Boolean(activity)}
          activity={activity}
          interactive={interactive}
        />
      )}
    </span>
  );
}

export function TeamPartnerIdentity({
  name,
  avatar,
  activity,
  interactive = false,
  identityReady = true,
  renderAvatar,
}: {
  name: string;
  avatar?: string;
  activity?: CompanionActivity;
  interactive?: boolean;
  identityReady?: boolean;
  renderAvatar?: (avatar: ReactNode) => ReactNode;
}) {
  if (useOrdinaryConversation())
    return <span className="truncate">{name}</span>;
  const icon = (
    <TeamPartnerAvatar
      name={name}
      avatar={avatar}
      activity={activity}
      interactive={interactive}
      identityReady={identityReady}
    />
  );
  return (
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5">
      {renderAvatar ? renderAvatar(icon) : icon}
      <span className="truncate">{name}</span>
    </span>
  );
}

/** 委派与收件提示共用伙伴入口的色调、头像交互和焦点反馈。 */
export function TeamPartnerButton({
  name,
  avatar,
  activity,
  linkAvatarOnly = false,
  identityReady = true,
  className,
  sourceAnchorId,
  linkState,
  to,
  ...props
}: Omit<
  ComponentProps<typeof Button>,
  "asChild" | "size" | "variant" | "children" | "style"
> & {
  name: string;
  avatar?: string;
  activity?: CompanionActivity;
  linkAvatarOnly?: boolean;
  identityReady?: boolean;
  sourceAnchorId?: string;
  linkState?: unknown;
  to?: string;
}) {
  const ordinary = useOrdinaryConversation();
  const resolvedAvatar = companionAvatar(avatar, name);
  const appearance = companionAppearance(resolvedAvatar);
  const partner = {
    name,
    avatar: resolvedAvatar,
    activity,
    interactive: true,
    identityReady,
  };
  const surfaceClass = cn(
    "max-w-full min-w-0 hover:bg-(--companion-hover-surface) hover:text-(--companion-hover-content) focus-visible:bg-(--companion-hover-surface) focus-visible:text-(--companion-hover-content)",
    className,
  );
  const style = identityReady
    ? ({
        "--companion-hover-surface": `color-mix(in srgb, ${appearance.color} 16%, transparent)`,
        "--companion-hover-content": `color-mix(in srgb, ${appearance.color} 45%, var(--foreground))`,
      } as CSSProperties)
    : undefined;
  const link = (content: ReactNode) =>
    to ? (
      <Link
        to={to}
        state={linkState}
        preventScrollReset
        data-chat-source-link={
          sourceAnchorId ? JSON.stringify([sourceAnchorId, to]) : undefined
        }
      >
        {content}
      </Link>
    ) : (
      content
    );
  if (!ordinary && linkAvatarOnly && to) {
    // 头像保留图标按钮的命中区，横向占位与完整伙伴入口的头像槽相同。
    return (
      <span
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          surfaceClass,
          "has-[:focus-visible]:bg-(--companion-hover-surface) has-[:focus-visible]:text-(--companion-hover-content)",
        )}
        style={style}
        data-avatar-hover
      >
        <TeamPartnerIdentity
          {...partner}
          renderAvatar={(icon) => (
            <Button
              {...props}
              asChild
              variant="plain"
              size="icon"
              className="-mx-1.5"
            >
              {link(icon)}
            </Button>
          )}
        />
      </span>
    );
  }
  return (
    <Button
      {...props}
      asChild={Boolean(to)}
      type={to ? undefined : "button"}
      variant="ghost"
      size="sm"
      className={surfaceClass}
      style={ordinary ? undefined : style}
      data-avatar-hover={ordinary ? undefined : true}
    >
      {link(<TeamPartnerIdentity {...partner} />)}
    </Button>
  );
}
