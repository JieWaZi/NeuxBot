import {
  useIsMutating,
  useMutation,
  useQueryClient,
} from "@tanstack/react-query";

import {
  listRuntimesQueryKey,
  updateRuntimeEnvironmentMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type { GithubComJieWaZiNeuxBotServerApisRuntimeOptionsRuntimeOption as RuntimeOption } from "@/shared/api/generated/types.gen";
import { withLocalErrorMutation } from "@/shared/api/local-error-surface";
import { nativeModelCatalogQueryKey } from "@/shared/api/runtime-queries";
import { runtimeSettingsBody } from "../lib/runtime-settings";
import { runtimeAuthenticationOptions } from "./runtime-authentication-controls";
import { runtimeInstallationOptions } from "./runtime-installation-controls";

export type RuntimePatch = Partial<ReturnType<typeof runtimeSettingsBody>> & {
  installationPath?: string;
};

// 全量写入还会改变其他智能体的默认身份。切页时复用同一把锁，直到新快照就绪。
const mutationKey = ["settings", "update-runtime-environment"] as const;

export function useRuntimeUpdate(
  runtimes: RuntimeOption[],
  readFailed: boolean,
) {
  const queryClient = useQueryClient();
  const pending = useIsMutating({ mutationKey }) > 0;
  const update = useMutation({
    ...withLocalErrorMutation(updateRuntimeEnvironmentMutation()),
    mutationKey,
    onSuccess: async (_data, { path: { runtimeId }, body }) => {
      const previous = runtimes.find((runtime) => runtime.id === runtimeId);
      await queryClient.invalidateQueries({ queryKey: listRuntimesQueryKey() });
      if (body.installationPath) {
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: runtimeInstallationOptions(runtimeId).queryKey,
          }),
          queryClient.invalidateQueries({
            queryKey: runtimeAuthenticationOptions(runtimeId).queryKey,
          }),
        ]);
      }
      if (
        body.installationPath ||
        body.defaultAccountId !== (previous?.defaultAccountId ?? "")
      ) {
        void queryClient.invalidateQueries({
          queryKey: nativeModelCatalogQueryKey({ runtimeId }),
        });
      }
    },
  });

  const save = async (runtime: RuntimeOption, patch: RuntimePatch) => {
    // 回读失败时缓存仍含上一次快照，全量提交会覆盖已经保存的配置。
    if (!runtime.id || readFailed || queryClient.isMutating({ mutationKey }))
      return;
    await update.mutateAsync({
      path: { runtimeId: runtime.id },
      body: { ...runtimeSettingsBody(runtime), ...patch },
    });
  };

  return {
    save,
    isPending: pending || readFailed,
    error: update.error,
    variables: update.variables,
  };
}
