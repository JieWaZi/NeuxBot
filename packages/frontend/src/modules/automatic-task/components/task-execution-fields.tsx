import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
import {
  permissionLevelOf,
  permissionLevelTranslationKeys,
} from "@/shared/lib/runtime-permissions";
import { ReadOnlyField } from "@/shared/ui/read-only-field";
import { RuntimeCliIcon } from "@/shared/ui/runtime-cli-icon";

/** 伙伴和团队成员共用执行摘要，只列出实际指定的模型、外部账号和推理强度。 */
export function TaskExecutionFields({
  permissionLevel,
  runtime,
  model,
  account,
  reasoning,
  children,
}: {
  permissionLevel?: string;
  runtime: { id?: string; baseRuntimeId?: string; name?: string };
  model?: string;
  account?: ReactNode;
  reasoning?: string;
  children?: ReactNode;
}) {
  const { t } = useTranslation("automaticTask");
  const permission = permissionLevelOf(permissionLevel) || "default";
  return (
    <dl className="grid min-w-0 gap-2">
      <ReadOnlyField layout="row" label={t("permission")}>
        {t(`common:${permissionLevelTranslationKeys[permission].label}`)}
      </ReadOnlyField>
      {children}
      {runtime.id && (
        <ReadOnlyField layout="row" label={t("runtime")}>
          <span className="inline-flex min-w-0 items-center gap-2">
            <RuntimeCliIcon runtimeId={runtime.baseRuntimeId || runtime.id} />
            <span className="min-w-0">{runtimeDisplayName(runtime)}</span>
          </span>
        </ReadOnlyField>
      )}
      {model && (
        <ReadOnlyField layout="row" label={t("model")}>
          {model}
        </ReadOnlyField>
      )}
      {account && (
        <ReadOnlyField layout="row" label={t("account")}>
          {account}
        </ReadOnlyField>
      )}
      {reasoning && (
        <ReadOnlyField layout="row" label={t("reasoning")}>
          {reasoning}
        </ReadOnlyField>
      )}
    </dl>
  );
}
