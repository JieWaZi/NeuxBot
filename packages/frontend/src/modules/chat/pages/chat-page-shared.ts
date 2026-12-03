import type { ChatRightPanel } from "../components/chat-right-panel-host";
import type { ReactNode } from "react";
import type { PartnerSettingsPaneComponent } from "@/shared/lib/partner-settings-navigation";

export type ChatOutletContext = {
  chatRightPanel: ChatRightPanel | undefined;
  setChatRightPanel: (panel: ChatRightPanel | undefined) => void;
  renderTeamMembers?: (onMemberOpened: () => void) => ReactNode;
  renderPartnerSettings?: PartnerSettingsPaneComponent;
};

export { runtimeDisplayName } from "@/shared/lib/runtime-display-name";
