import {
  startTransition,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { observeViewportActivation } from "@/shared/lib/viewport-activation";
import { Avatar } from "@/shared/ui/avatar";
import { Button } from "@/shared/ui/button";
import { companionAttention } from "@/shared/ui/conversation-attention";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type { MainConversationRequest } from "../model/main-conversation-message-group";

export type OpenMainConversationSource = (
  id: string,
  trigger: HTMLElement,
) => void;

export function MainConversationAvatar({
  name,
  src,
  workChatId,
  activity,
  openSource,
  openRecord,
  defaultConversation = false,
  deferImage = false,
  identityReady = true,
}: {
  name: string;
  src?: string;
  workChatId?: string;
  activity?: MainConversationRequest | "working";
  openSource?: OpenMainConversationSource;
  openRecord?: () => void;
  defaultConversation?: boolean;
  deferImage?: boolean;
  identityReady?: boolean;
}) {
  const { t } = useTranslation("chat");
  const host = useRef<HTMLElement>(null);
  const attachHost = useCallback((element: HTMLElement | null) => {
    host.current = element;
  }, []);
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
  const onOpen =
    workChatId && openSource
      ? (trigger: HTMLElement) => openSource(workChatId, trigger)
      : openRecord;
  const avatar = showImage && identityReady ? (
    <Avatar
      name={name}
      src={src}
      size="sm"
      animated={Boolean(activity)}
      activity={activity && (activity === "working" ? "working" : "waiting")}
      attention={attention}
      interactive={false}
    />
  ) : (
    <span
      ref={onOpen ? undefined : attachHost}
      aria-hidden="true"
      className="size-avatar-sm inline-flex shrink-0"
    />
  );
  if (!onOpen) return avatar;
  const label = t(
    defaultConversation ? "openDefaultConversation" : "openSource",
  );
  const description =
    activity &&
    t(
      activity === "input"
        ? "waitingElicitation"
        : activity === "approval"
          ? "waitingApproval"
          : "working",
    );
  const button = (
    <Button
      ref={attachHost}
      type="button"
      size="icon"
      variant="plain"
      className="-m-0.5"
      title={label}
      aria-label={label}
      aria-description={description}
      onFocus={() => setActivated(true)}
      onClick={(event) => onOpen(event.currentTarget)}
    >
      {avatar}
    </Button>
  );
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
