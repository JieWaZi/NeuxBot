import {
  useMutationState,
  type MutationState,
  type UseMutationOptions,
} from "@tanstack/react-query";

import { mainConversationKey } from "@/shared/lib/main-conversation-navigation";
import { startWakerOnboarding } from "./generated/sdk.gen";
import type { StartWakerOnboardingResponse } from "./generated/types.gen";
import { withLocalErrorSurface } from "./local-error-surface";

type OnboardingTarget = {
  wakerId: string;
  appearance?: { name: string; avatar?: string };
};

const mutationKey = ["waker-onboarding"] as const;

export const wakerOnboardingMutation = {
  mutationKey,
  mutationFn: async ({ wakerId }: OnboardingTarget) => {
    const { data } = await startWakerOnboarding(
      withLocalErrorSurface({
        path: { wakerId },
        throwOnError: true as const,
      }),
    );
    return data;
  },
  onSettled: (_data, _error, { wakerId }, _result, { client }) =>
    client.invalidateQueries({
      queryKey: mainConversationKey({
        subjectType: "waker",
        subjectId: wakerId,
      }),
      exact: true,
    }),
} satisfies UseMutationOptions<
  StartWakerOnboardingResponse,
  Error,
  OnboardingTarget
>;

/** 创建场景离开后，主会话继续展示这次建档请求的状态。 */
export function useWakerOnboardingAttempt(wakerId?: string) {
  const attempts = useMutationState({
    filters: {
      mutationKey,
      exact: true,
      predicate: ({ state }) =>
        Boolean(wakerId) &&
        (state.variables as OnboardingTarget | undefined)?.wakerId === wakerId,
    },
    // 这个键只由 wakerOnboardingMutation 写入。
    select: ({ state }) =>
      state as MutationState<
        StartWakerOnboardingResponse,
        unknown,
        OnboardingTarget
      >,
  });
  return attempts.at(-1);
}
