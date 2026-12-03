import { type Dispatch, type ReactNode, type SetStateAction } from "react";
import {
  Navigate,
  parsePath,
  Outlet,
  Route,
  Routes,
  useParams,
  useLocation,
  useSearchParams,
} from "react-router-dom";

import { ConnectorAddPage } from "@/modules/connector";
import { SkillAddPage } from "@/modules/skill";
import { ResourcesPage } from "@/app/pages/resources-page";
import { PartnerSettingsPanel } from "@/app/pages/partner-settings-panel";
import { KnowledgeScene } from "./knowledge-scene";
import {
  PluginDetailPage,
  PluginCatalogDetailPage,
  PluginSkillDetailPage,
  PluginConnectorDetailPage,
} from "@/modules/plugin";
import { UsagePage } from "@/modules/usage";
import { useQuery } from "@tanstack/react-query";
import { listWakersOptions } from "@/modules/waker";
import { WorkBoardPage } from "@/modules/work-board";

import type { ChatRightPanel } from "@/modules/chat";
import {
  legacyPartnerSettingsHref,
  type PartnerSettingsPaneComponent,
} from "@/shared/lib/partner-settings-navigation";
import {
  AutomaticTaskDetailPage,
  AutomaticTaskListPage,
} from "@/modules/automatic-task";
import { WorkflowDetailPage, WorkflowListPage } from "@/modules/workflow";

import {
  ConnectorDetailPage,
  ProjectDetailPage,
  ProjectListPage,
  SkillDetailPage,
  WakerConnectorsPage,
  WakerCreatePage,
  WakerDetailPage,
  WakerMemoryPage,
  WakerSkillsPage,
} from "./waker-partner-routes";

import { MainConversationEntry } from "./main-conversation-entry";
import { mainConversationPath } from "./main-conversation-route";
import { MainConversationPage } from "@/modules/chat/pages/main-conversation-page";
import { ChatEntryPage } from "@/modules/chat/pages/chat-entry-page";
import { PartnerManagementPage } from "@/app/pages/partner-management-page";
import { TeamThreadPage } from "@/app/pages/team-thread-page";

export type AppRouteOutletContext = {
  chatRightPanel: ChatRightPanel | undefined;
  onTeamThreadDeleted: (channelId: string, threadId: string) => void;
  setChatRightPanel: Dispatch<SetStateAction<ChatRightPanel | undefined>>;
  renderTeamMembers?: (onMemberOpened: () => void) => ReactNode;
  renderPartnerSettings?: PartnerSettingsPaneComponent;
};

export type AppRouteSceneProps = {
  location: string;
  locationState?: unknown;
  outletContext: AppRouteOutletContext;
};

function RouteSceneOutlet({ context }: { context: AppRouteOutletContext }) {
  return (
    <Outlet
      context={{
        ...context,
        renderPartnerSettings: PartnerSettingsPanel,
      }}
    />
  );
}

function UsageScene() {
  const [search, setSearch] = useSearchParams();
  const wakers = useQuery(
    listWakersOptions({ query: { pageNum: 1, pageSize: 100 } }),
  );
  return (
    <UsagePage
      search={search}
      onSearchChange={setSearch}
      wakerOptions={
        wakers.data?.resources?.flatMap((waker) =>
          waker.id ? [{ value: waker.id, label: waker.name || waker.id }] : [],
        ) ?? []
      }
    />
  );
}

function LegacyAutomaticTaskRoute() {
  const { wakerId, taskId } = useParams();
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  if (wakerId && !taskId) params.set("wakerId", wakerId);
  return (
    <Navigate
      replace
      to={
        taskId
          ? `/automatic-tasks/${taskId}${location.search}`
          : `/automatic-tasks?${params}`
      }
    />
  );
}

/** 页面随工作台初始化就绪，重型编辑器、文件预览与弹窗在内容区按需加载。 */
export function AppRouteScene({
  location,
  locationState,
  outletContext,
}: AppRouteSceneProps) {
  // Routes 内读取的是保留页签的地址，这里仍能核对前台 Router。
  const currentLocation = useLocation();
  const routeCurrent =
    location === `${currentLocation.pathname}${currentLocation.search}`;
  const parsed = parsePath(location);
  const partnerSettingsHref = legacyPartnerSettingsHref(
    parsed.pathname ?? "",
    parsed.search ?? "",
  );
  if (partnerSettingsHref) {
    return routeCurrent ? (
      <Navigate replace to={partnerSettingsHref} state={locationState} />
    ) : null;
  }
  const defaultConversation =
    (parsed.pathname === "/" || parsed.pathname === "/chat") &&
    !new URLSearchParams(parsed.search).get("draftId");
  return (
    <Routes location={{ ...parsed, state: locationState }}>
      <Route element={<RouteSceneOutlet context={outletContext} />}>
        <Route
          element={
            defaultConversation ? (
              <MainConversationEntry current={routeCurrent} />
            ) : (
              <ChatEntryPage routeCurrent={routeCurrent} />
            )
          }
        >
          <Route index element={<></>} />
          <Route path="chat" element={<></>} />
          <Route path="chats/:chatId" element={<></>} />
        </Route>
        <Route path={mainConversationPath} element={<MainConversationPage />} />
        <Route path="resources" element={<ResourcesPage />} />
        <Route path="knowledge" element={<KnowledgeScene />} />
        <Route path="knowledge/:libraryId" element={<KnowledgeScene />} />
        <Route
          path="resources/plugins/catalog/:catalogKey"
          element={<PluginCatalogDetailPage />}
        />
        <Route
          path="resources/plugins/catalog/:catalogKey/skills/:skillKey"
          element={<PluginSkillDetailPage />}
        />
        <Route
          path="resources/plugins/:pluginId"
          element={<PluginDetailPage />}
        />
        <Route
          path="resources/plugins/:pluginId/connectors/:connectorKey"
          element={<PluginConnectorDetailPage />}
        />
        <Route
          path="wakers/:wakerId/plugins/:pluginId/connectors/:connectorKey"
          element={<PluginConnectorDetailPage />}
        />
        <Route
          path="resources/plugins/catalog/:catalogKey/connectors/:connectorKey"
          element={<PluginConnectorDetailPage />}
        />
        <Route path="resources/connectors/new" element={<ConnectorAddPage />} />
        <Route
          path="wakers/:wakerId/resources/connectors/new"
          element={<ConnectorAddPage />}
        />
        <Route
          path="wakers/:wakerId/connectors/new"
          element={<ConnectorAddPage />}
        />
        <Route path="resources/skills/new" element={<SkillAddPage />} />
        <Route
          path="wakers/:wakerId/resources/skills/new"
          element={<SkillAddPage />}
        />
        <Route path="wakers/:wakerId/skills/new" element={<SkillAddPage />} />
        <Route path="resources/skills/:skillId" element={<SkillDetailPage />} />
        <Route
          path="resources/plugins/:pluginId/skills/:skillKey"
          element={<PluginSkillDetailPage />}
        />
        <Route
          path="resources/connectors/:connectorId"
          element={<ConnectorDetailPage />}
        />
        <Route path="wakers/:wakerId/resources" element={<ResourcesPage />} />
        <Route
          path="wakers/:wakerId/plugins/:pluginId"
          element={<PluginDetailPage />}
        />
        <Route
          path="wakers/:wakerId/plugins/:pluginId/skills/:skillKey"
          element={<PluginSkillDetailPage />}
        />
        <Route path="usage" element={<UsageScene />} />
        <Route path="work-board" element={<WorkBoardPage />} />
        <Route path="wakers" element={<PartnerManagementPage />} />
        <Route path="wakers/new" element={<WakerCreatePage />} />
        <Route path="wakers/:wakerId" element={<WakerDetailPage />} />
        <Route path="workflows" element={<WorkflowListPage />} />
        <Route path="workflows/:workflowId" element={<WorkflowDetailPage />}>
          <Route index element={<></>} />
          <Route path="runs/:runId" element={<></>} />
        </Route>
        <Route path="automatic-tasks" element={<AutomaticTaskListPage />} />
        <Route
          path="automatic-tasks/:taskId"
          element={<AutomaticTaskDetailPage />}
        />
        <Route
          path="wakers/:wakerId/automatic-tasks"
          element={<LegacyAutomaticTaskRoute />}
        />
        <Route
          path="wakers/:wakerId/automatic-tasks/:taskId"
          element={<LegacyAutomaticTaskRoute />}
        />
        <Route path="wakers/:wakerId/projects" element={<ProjectListPage />} />
        <Route
          path="wakers/:wakerId/projects/:projectId"
          element={<ProjectDetailPage />}
        />
        <Route path="wakers/:wakerId/memory" element={<WakerMemoryPage />} />
        <Route path="wakers/:wakerId/skills" element={<WakerSkillsPage />} />
        <Route
          path="wakers/:wakerId/skills/:skillId"
          element={<SkillDetailPage />}
        />
        <Route
          path="wakers/:wakerId/connectors"
          element={<WakerConnectorsPage />}
        />
        <Route
          path="wakers/:wakerId/connectors/:connectorId"
          element={<ConnectorDetailPage />}
        />
        <Route path="teams" element={<PartnerManagementPage />} />
        <Route path="teams/:channelId" element={<TeamThreadPage />}>
          <Route index element={<></>} />
          <Route path="threads/:threadId" element={<></>} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
