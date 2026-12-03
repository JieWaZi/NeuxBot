import { createContext, useContext, type MouseEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  withChatPanelOwner,
  type ChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import { navigateRouteImmediately } from "./immediate-route-navigation";

export const ChatPanelContext = createContext<ChatPanelOwner | undefined>(
  undefined,
);

export function useChatPanelNavigation() {
  const panel = useContext(ChatPanelContext);
  const navigate = useNavigate();
  return {
    openChat: (href: string) =>
      navigate(href, {
        flushSync: true,
        state: withChatPanelOwner(undefined, panel),
      }),
    openChatLink: (
      event: MouseEvent<HTMLElement>,
      href: string,
      captureState?: () => unknown,
    ) =>
      navigateRouteImmediately(event, navigate, href, () =>
        withChatPanelOwner(captureState?.(), panel),
      ),
  };
}
