import { MessageCircleCode } from "lucide-react";
import { useTranslation } from "react-i18next";
import { nativeChatDraftHref } from "@/shared/lib/chat-navigation";
import { DropdownMenuItem } from "@/shared/ui/dropdown-menu";
import { PickerOption } from "@/shared/ui/picker";
import { useChatPanelNavigation } from "./use-chat-panel-navigation";

export function NativeTaskChoice({
  projectId,
  close,
}: {
  projectId?: string;
  close?: () => void;
}) {
  const { t } = useTranslation("common");
  const { openChat } = useChatPanelNavigation();
  const start = () => {
    close?.();
    openChat(nativeChatDraftHref(undefined, projectId));
  };
  const content = (
    <>
      <span className="text-content-secondary grid shrink-0 place-items-center">
        {/* 伙伴头像在 24px 槽位内留有透明边缘，气泡也按约 16px 的可见轮廓居中。 */}
        <MessageCircleCode
          aria-hidden
          strokeWidth={1.5}
          className={projectId ? "size-icon-md" : "size-avatar-xs"}
          viewBox={projectId ? "0 0 24 24" : "-4 -4 32 32"}
        />
      </span>
      {t("partnerNavigation.nativeChat")}
    </>
  );
  return projectId ? (
    <DropdownMenuItem onSelect={start}>{content}</DropdownMenuItem>
  ) : (
    <PickerOption onClick={start}>{content}</PickerOption>
  );
}
