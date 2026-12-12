import { i18n } from "@/shared/i18n";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  type ReactNode,
} from "react";
import type { ChatPanelOwner } from "./chat-panel-navigation";

import {
  type AppSceneCommand,
  type AppSceneSnapshot,
  type ChatSceneOwner,
} from "./app-scene-model";

export type AppWorkspaceContribution = {
  chatOwner?: ChatSceneOwner;
  onNewChat?: () => void;
  activeWorkspaceTabId: string;
  onClose: (tabId: string) => void;
  onSelect: (tabId: string) => void;
  ownerHref?: string;
  ownerTabId: string;
  primaryWorkspaceTabId: string;
  tabs: Array<{
    closeable?: boolean;
    draggable?: boolean;
    id: string;
    label: string;
  }>;
};

export type AppSceneWorkspace = {
  openNewChat?: (
    owner?: ChatSceneOwner,
    chatPanelOwner?: ChatPanelOwner,
  ) => boolean;
  dispatch: (command: AppSceneCommand) => void;
  routeSceneId: string;
  snapshot: AppSceneSnapshot;
  syncWorkspace: (contribution: AppWorkspaceContribution) => void;
};

const AppSceneWorkspaceContext = createContext<AppSceneWorkspace | null>(null);
const SceneActiveContext = createContext(true);
const SceneMountKeyContext = createContext<string | undefined>(undefined);

export function AppSceneWorkspaceContextProvider({
  children,
  value,
}: {
  children: ReactNode;
  value: AppSceneWorkspace;
}) {
  const selected = value.snapshot.tabs.find(
    (tab) => tab.id === value.snapshot.activeTabId,
  );
  const route = value.snapshot.tabs.find(
    (tab) => tab.id === value.routeSceneId,
  );
  return (
    <AppSceneWorkspaceContext.Provider value={value}>
      <SceneActiveContext.Provider
        value={
          value.snapshot.activeTabId === value.routeSceneId ||
          selected?.ownerTabId === value.routeSceneId
        }
      >
        <SceneMountKeyContext.Provider value={route?.mountKey}>
          {children}
        </SceneMountKeyContext.Provider>
      </SceneActiveContext.Provider>
    </AppSceneWorkspaceContext.Provider>
  );
}

export function useAppSceneWorkspace() {
  const workspace = useContext(AppSceneWorkspaceContext);
  if (!workspace) {
    throw new Error(i18n.t("common:errors.sceneProviderMissing"));
  }
  return workspace;
}

export function useOptionalAppSceneWorkspace() {
  return useContext(AppSceneWorkspaceContext);
}

/** 使用页面已读取的真实标题更新对应页签。 */
export function useAppSceneTabTitle(tabId?: string, title?: string) {
  const scenes = useOptionalAppSceneWorkspace();
  const label = scenes?.snapshot.tabs.find((tab) => tab.id === tabId)?.label;
  const dispatch = scenes?.dispatch;
  useLayoutEffect(() => {
    if (tabId && title && label !== undefined && label !== title)
      dispatch?.({ type: "rename", tabId, label: title });
  }, [dispatch, label, tabId, title]);
}

/** 呈现生命周期沿用 Scene 的挂载身份；嵌入入口显式提供所属工作区身份。 */
export function useScenePresentationKey(explicitKey?: string): string {
  const mountKey = useContext(SceneMountKeyContext);
  if (explicitKey) return explicitKey;
  if (!mountKey) {
    throw new Error(i18n.t("common:errors.chatSceneMissing"));
  }
  return mountKey;
}

/** 当前渲染树是否对应用户选中的 Scene Tab。 */
export function useRouteSceneActive() {
  return useContext(SceneActiveContext);
}

export function AppSceneRouteScope({
  children,
  routeSceneId,
  active,
  mountKey,
}: {
  children: ReactNode;
  routeSceneId: string;
  active: boolean;
  mountKey?: string;
}) {
  const workspace = useAppSceneWorkspace();
  const value = useMemo(
    () => ({ ...workspace, routeSceneId }),
    [routeSceneId, workspace],
  );

  return (
    <AppSceneWorkspaceContext.Provider value={value}>
      <SceneActiveContext.Provider value={active}>
        <SceneMountKeyContext.Provider value={mountKey}>
          {children}
        </SceneMountKeyContext.Provider>
      </SceneActiveContext.Provider>
    </AppSceneWorkspaceContext.Provider>
  );
}
