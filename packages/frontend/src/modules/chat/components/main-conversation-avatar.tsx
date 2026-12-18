import { startTransition, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { observeViewportActivation } from "@/shared/lib/viewport-activation";
import { Avatar } from "@/shared/ui/avatar";
import { companionAttention } from "@/shared/ui/conversation-attention";
import type { MainConversationRequest } from "../model/main-conversation-message-group";

export type OpenMainConversationSource = (
  id: string,
  trigger: HTMLElement,
) => void;

export function MainConversationAvatar({
  name,
  src,
  activity,
  deferImage = false,
  identityReady = true,
}: {
  name: string;
  src?: string;
  activity?: MainConversationRequest | "working";
  deferImage?: boolean;
  identityReady?: boolean;
}) {
  const { t } = useTranslation("chat");
  const host = useRef<HTMLSpanElement>(null);
  const [activated, setActivated] = useState(
    () =>
      !deferImage ||
      Boolean(activity) ||
      typeof IntersectionObserver === "undefined",
  );
  const immediate = !deferImage || Boolean(activity);
  const showImage = activated || immediate;
  if (immediate && !activated) setActivated(true);
  useEffect(() => {
    if (showImage) return;
    if (host.current)
      return observeViewportActivation(host.current, () => {
        startTransition(() => setActivated(true));
      });
  }, [showImage]);
  const request = activity === "working" ? undefined : activity;
  const attention = request
    ? companionAttention({ kind: "action", request })
    : activity && companionAttention({ kind: "working" });
  const description =
    activity &&
    t(
      activity === "input"
        ? "waitingElicitation"
        : activity === "approval"
          ? "waitingApproval"
          : "working",
    );
  return (
    <span
      ref={host}
      className="size-avatar-sm inline-flex shrink-0"
      role={activity ? "img" : undefined}
      aria-label={activity ? name : undefined}
      aria-description={description}
    >
      {showImage && identityReady && (
        <Avatar
          name={name}
          src={src}
          size="sm"
          animated={Boolean(activity)}
          activity={
            activity && (activity === "working" ? "working" : "waiting")
          }
          attention={attention}
          interactive={false}
        />
      )}
    </span>
  );
}
