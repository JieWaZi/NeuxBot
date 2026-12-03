import { createContext, useContext } from "react";
import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";

const WorkbenchOpening = createContext<
  { scopeKey: string; onOpen: () => void } | undefined
>(undefined);

export const WorkbenchOpeningProvider = WorkbenchOpening.Provider;

export const WorkspaceProjectWorkbench = createContext<{
  open: (origin?: HTMLElement) => void;
  close: () => void;
  requested: boolean;
  title: string;
  icon: LucideIcon;
  pane: (close: () => void) => ReactNode;
} | null>(null);

/** 嵌入式输入复用所属聊天的真实工作范围及工作台打开入口。 */
export function useChatWorkspaceHost() {
  return useContext(WorkbenchOpening);
}
