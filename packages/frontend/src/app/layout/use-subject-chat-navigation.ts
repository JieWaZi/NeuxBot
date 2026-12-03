import { useQueryClient } from "@tanstack/react-query";
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { useSettingsNavigationGuard } from "@/modules/settings";
import { captureMainConversationOpenIntent } from "@/shared/api/chat-reading";
import type { ConversationDestination } from "@/shared/lib/main-conversation-navigation";
import { chatDraftHref } from "@/shared/lib/chat-navigation";
import type { ChatSceneOwner } from "@/shared/workspace/app-scene-model";
import { useAppSceneWorkspace } from "@/shared/workspace/app-scene-workspace";
import {
  withChatPanelOwner,
  type ChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import type { PartnerNavigationPreferences } from "./partner-navigation-preferences";
import { mainConversationHref } from "../scenes/main-conversation-route";

export function useSubjectChatNavigation(
  owner: ChatSceneOwner | undefined,
  chatPanelOwner: ChatPanelOwner,
  updatePreferences: Dispatch<SetStateAction<PartnerNavigationPreferences>>,
  closeRightPanel: () => void,
) {
  const { t } = useTranslation(["chat", "common"]);
  const navigate = useNavigate();
  const client = useQueryClient();
  const guard = useSettingsNavigationGuard();
  const scenes = useAppSceneWorkspace();

  function openMain(
    target: ConversationDestination,
    reading?: { observedGeneration?: number },
  ) {
    return guard(() => {
      updatePreferences((current) => ({
        ...current,
        currentPartnerId:
          target.kind === "waker" ? target.id : current.currentPartnerId,
        currentRailKey: `${target.kind}:${target.id}`,
      }));
      closeRightPanel();
      navigate(mainConversationHref(target), {
        flushSync: true,
        state: withChatPanelOwner(
          reading && !target.workChatId && !target.recordMessageId
            ? captureMainConversationOpenIntent(
                client,
                { subjectType: target.kind, subjectId: target.id },
                reading,
              )
            : undefined,
          { kind: target.kind, id: target.id },
        ),
      });
    });
  }

  function openDraft() {
    if (
      !owner ||
      (owner.kind === "waker" && scenes.openNewChat?.(owner, chatPanelOwner))
    )
      return;
    closeRightPanel();
    const href =
      owner.kind === "team"
        ? chatDraftHref(undefined, owner.id)
        : chatDraftHref(owner.id);
    navigate(href, {
      flushSync: true,
      state: withChatPanelOwner(undefined, chatPanelOwner),
    });
  }
  return {
    openMain,
    openDraft,
    draftLabel: t("common:partnerNavigation.newChat"),
  };
}
