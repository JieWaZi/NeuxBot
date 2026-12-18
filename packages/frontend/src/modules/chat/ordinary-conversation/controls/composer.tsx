import {
  ChatComposer as NativeComposer,
  ComposerSend,
} from "#affectui/chat-composer-clean";
import { IconStop } from "#affectui/run-controls-clean";
import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";

import {
  ComposerContextTray,
  type ComposerSurface,
} from "@/shared/ui/composer";

import "../ordinary-conversation.css";

/** 引用位于书写区之前。切换错误、工作目录和草稿时编辑器始终保持挂载。 */
export function ChatComposer({
  children,
  context,
  contextFooter,
  contextTone,
  trailingActions,
  visualEffect,
  expanded,
}: ComponentProps<typeof ComposerSurface>) {
  const { t } = useTranslation("chat");
  const above = contextFooter || context || trailingActions;
  return (
    <div className="flex w-full justify-center">
      <NativeComposer
        label={t("messageInput")}
        above={
          above ? (
            <ComposerContextTray
              context={context}
              contextTone={contextTone}
              contextFooter={contextFooter}
            >
              {trailingActions && (
                <div className="ui-ccc__foot" data-chat-composer-context-bar="">
                  {trailingActions}
                </div>
              )}
            </ComposerContextTray>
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
  return <ComposerSend data-run-action="send" {...props} />;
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
