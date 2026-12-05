import { useMutation, useQueryClient } from "@tanstack/react-query";
import { updateChannelSettingsMutation } from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorMutation } from "@/shared/api/local-error-surface";
import { getChannelQueryKey, teamQueryKeys } from "./channel-queries";

export function useTeamMembershipUpdate(channelId: string) {
  const client = useQueryClient();
  return useMutation({
    ...withLocalErrorMutation(updateChannelSettingsMutation()),
    scope: { id: `team-membership:${channelId}` },
    onSuccess: async (_, { path }) => {
      await Promise.all([
        client.invalidateQueries({
          queryKey: getChannelQueryKey({ path }),
        }),
        client.invalidateQueries({ queryKey: teamQueryKeys.channels() }),
      ]);
    },
  });
}
