import {
  ChatComposer as NativeComposer,
  ComposerSend,
} from "#affectui/chat-composer-clean";
import { IconQueue, IconStop } from "#affectui/run-controls-clean";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import { ComposerContext, type ComposerSurface } from "@/shared/ui/composer";

/** 真实的队列和引用位于书写区之前。切换错误、工作目录和草稿时编辑器始终保持挂载。 */
export function ChatComposer({
  children,
  context,
  contextLayers,
  contextFooter,
  contextTone,
  trailingActions,
  visualEffect,
  expanded,
}: ComponentProps<typeof ComposerSurface>) {
  const { t } = useTranslation("chat");
  const danger = contextTone === "danger";
  const above = contextLayers || contextFooter || context || trailingActions;
  return (
    <div className="flex w-full justify-center">
      <NativeComposer
        label={t("messageInput")}
        above={
          above ? (
            <>
              {contextLayers}
              {context ? (
                <ComposerContext
                  className={
                    danger
                      ? "bg-status-danger-surface rounded-t-2xl"
                      : undefined
                  }
                >
                  {context}
                </ComposerContext>
              ) : null}
              {contextFooter}
              {trailingActions && (
                <div className="ui-ccc__foot" data-chat-composer-context-bar="">
                  {trailingActions}
                </div>
              )}
            </>
          ) : undefined
        }
        expanded={expanded}
      >
        {visualEffect}
        {children}
      </NativeComposer>
    </div>
  );
}

type ActionProps = ComponentProps<"button"> & { loading?: boolean };

export function RunSend(props: ActionProps) {
  return <ComposerSend {...props} data-run-action="send" />;
}

export function RunQueue(props: ActionProps) {
  return (
    <ComposerSend {...props} data-run-action="queue">
      <IconQueue />
    </ComposerSend>
  );
}

export function RunStop({ loading, disabled, ...props }: ActionProps) {
  return (
    <ComposerSend
      {...props}
      disabled={loading || disabled}
      aria-busy={loading}
      data-run-action="stop"
      data-chat-composer-stop=""
    >
      <IconStop />
    </ComposerSend>
  );
}
