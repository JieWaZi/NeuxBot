import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import {
  getWakerQueryKey,
  listWakersQueryKey,
  updateWakerDelegationModelMutation,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import {
  localApiErrorMessage,
  withLocalErrorMutation,
} from "@/shared/api/local-error-surface";
import type { Waker } from "../model/types";
import { WakerDefaultModelField } from "./waker-default-model-field";

const tiers = [
  ["simple", "settingsDifficultySimple"],
  ["complex", "settingsDifficultyComplex"],
  ["extreme", "settingsDifficultyExtreme"],
] as const;

export function WakerDelegationModels({
  waker,
  disabled,
}: {
  waker: Waker;
  disabled?: boolean;
}) {
  const { t } = useTranslation(["chat", "waker"]);
  const client = useQueryClient();
  const wakerId = waker.id ?? "";
  const update = useMutation({
    ...withLocalErrorMutation(updateWakerDelegationModelMutation()),
    onSuccess: () =>
      Promise.all([
        client.invalidateQueries({
          queryKey: getWakerQueryKey({ path: { wakerId } }),
        }),
        client.invalidateQueries({ queryKey: listWakersQueryKey() }),
      ]),
  });

  return (
    <div className="grid min-w-0 gap-2">
      {tiers.map(([difficulty, label]) => (
        <WakerDefaultModelField
          key={difficulty}
          value={waker.delegationModels?.[difficulty]}
          layout="row"
          label={t(label)}
          inheritLabel={t("settingsInheritPartnerModel")}
          disabled={disabled || !wakerId || update.isPending}
          saving={
            update.isPending && update.variables?.path.difficulty === difficulty
          }
          onChange={(model) =>
            update.mutate({
              path: { wakerId, difficulty },
              body: { model: model ?? {} },
            })
          }
        />
      ))}
      {update.error ? (
        <p role="alert" className="text-destructive type-caption">
          {localApiErrorMessage(update.error, t("waker:form.saveError"))}
        </p>
      ) : null}
    </div>
  );
}
