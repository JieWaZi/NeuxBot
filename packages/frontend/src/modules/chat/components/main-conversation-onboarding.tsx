import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { getWakerOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { localApiErrorMessage } from "@/shared/api/local-error-surface";
import {
  wakerOnboardingMutation,
  type useWakerOnboardingAttempt,
} from "@/shared/api/waker-onboarding";
import { Button } from "@/shared/ui/button";
import { AssistantReplyWaitStatus, ChatReplyMessage } from "./chat-thread";
import { MainConversationAvatar } from "./main-conversation-avatar";

/** 从伙伴主会话发起建档，问答沿用原时间线。 */
export function MainConversationOnboarding({
  wakerId,
  attempt,
  showStartup,
  canStart,
}: {
  wakerId: string;
  attempt: ReturnType<typeof useWakerOnboardingAttempt>;
  showStartup: boolean;
  canStart: boolean;
}) {
  const { t } = useTranslation("chat");
  const waker = useQuery({
    ...getWakerOptions({ path: { wakerId } }),
    enabled: canStart || showStartup,
  });
  const start = useMutation(wakerOnboardingMutation);
  const appearance = waker.data ?? attempt?.variables?.appearance;
  const name = appearance?.name || t("wakerFallback");
  if (showStartup) {
    return (
      <ChatReplyMessage
        message={{ role: "assistant" }}
        variant="status"
        identity={
          <MainConversationAvatar
            name={name}
            src={appearance?.avatar}
            activity="working"
          />
        }
        status={
          <AssistantReplyWaitStatus
            establishingSession={!attempt?.data?.chatId}
            showWaitingText
          />
        }
      >
        {null}
      </ChatReplyMessage>
    );
  }
  if (!canStart || waker.data?.onboardingStatus !== "pending") return null;

  const failure = t("partnerOnboarding.startFailed");
  const error =
    attempt?.data?.startError ||
    (attempt?.error
      ? localApiErrorMessage(attempt.error, failure)
      : undefined) ||
    (attempt?.status === "success" && !attempt.data?.chatId
      ? failure
      : undefined);
  return (
    <ChatReplyMessage
      message={{ role: "assistant" }}
      variant="post"
      name={name}
      identity={<MainConversationAvatar name={name} src={appearance?.avatar} />}
    >
      <div className="grid justify-items-start gap-2 py-2">
        <p className="type-conversation text-foreground">
          {t("partnerOnboarding.prompt")}
        </p>
        {error && (
          <p className="type-body text-destructive wrap-anywhere" role="alert">
            {error}
          </p>
        )}
        <Button
          type="button"
          variant="accent"
          className="justify-self-end"
          loading={start.isPending}
          onClick={() => start.mutate({ wakerId })}
        >
          {t("partnerOnboarding.start")}
        </Button>
      </div>
    </ChatReplyMessage>
  );
}
