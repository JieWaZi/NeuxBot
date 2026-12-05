import { createContext, useCallback, useContext, type MouseEvent } from "react";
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
  const openChat = useCallback(
    (href: string) =>
      navigate(href, {
        flushSync: true,
        state: withChatPanelOwner(undefined, panel),
      }),
    [navigate, panel],
  );
  const openChatLink = useCallback(
    (
      event: MouseEvent<HTMLElement>,
      href: string,
      captureState?: () => unknown,
    ) =>
      navigateRouteImmediately(event, navigate, href, () =>
        withChatPanelOwner(captureState?.(), panel),
      ),
    [navigate, panel],
  );
  return {
    openChat,
    openChatLink,
  };
}
