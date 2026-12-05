import { memo } from "react";
import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  AppSceneRouteScope,
  AppSceneWorkspaceContextProvider,
  useRouteSceneActive,
  useScenePresentationKey,
  type AppSceneWorkspace,
} from "./app-scene-workspace";

it("改标签标题和切换前台只更新受到影响的页面可见性", () => {
  const renders = vi.fn();
  const Probe = memo(function Probe() {
    renders(useScenePresentationKey(), useRouteSceneActive());
    return null;
  });
  const tabs = ["chat", "resources", "usage"].map((id) => ({
    id,
    kind: "route" as const,
    label: id,
    mountKey: id,
    lastUsed: 1,
  }));
  const workspace: AppSceneWorkspace = {
    dispatch: vi.fn(),
    syncWorkspace: vi.fn(),
    routeSceneId: "chat",
    snapshot: { tabs, activeTabId: "chat" },
  };
  function Pages({ value }: { value: AppSceneWorkspace }) {
    return (
      <AppSceneWorkspaceContextProvider value={value}>
        {value.snapshot.tabs.map((tab) => (
          <AppSceneRouteScope
            key={tab.id}
            routeSceneId={tab.id}
            mountKey={tab.mountKey}
            active={tab.id === value.snapshot.activeTabId}
          >
            <Probe />
          </AppSceneRouteScope>
        ))}
      </AppSceneWorkspaceContextProvider>
    );
  }
  const view = render(<Pages value={workspace} />);
  renders.mockClear();
  view.rerender(
    <Pages
      value={{
        ...workspace,
        snapshot: {
          ...workspace.snapshot,
          tabs: tabs.map((tab) => ({ ...tab, label: tab.label + "!" })),
        },
      }}
    />,
  );
  expect(renders).not.toHaveBeenCalled();
  view.rerender(
    <Pages
      value={{ ...workspace, snapshot: { tabs, activeTabId: "usage" } }}
    />,
  );
  expect(renders.mock.calls).toEqual([
    ["chat", false],
    ["usage", true],
  ]);
});

it("工作区子页签继续激活所属聊天，独立入口保留显式挂载标识", () => {
  let state: [boolean, string] | undefined;
  function Probe({ explicit }: { explicit?: string }) {
    state = [useRouteSceneActive(), useScenePresentationKey(explicit)];
    return null;
  }
  const view = render(
    <AppSceneWorkspaceContextProvider
      value={{
        routeSceneId: "chat",
        dispatch: vi.fn(),
        syncWorkspace: vi.fn(),
        snapshot: {
          activeTabId: "file",
          tabs: [
            {
              id: "chat",
              label: "会话",
              kind: "route",
              mountKey: "draft",
              lastUsed: 1,
            },
            {
              id: "file",
              label: "文件",
              kind: "workspace",
              ownerTabId: "chat",
              lastUsed: 2,
            },
          ],
        },
      }}
    >
      <Probe />
    </AppSceneWorkspaceContextProvider>,
  );
  expect(state).toEqual([true, "draft"]);
  view.rerender(<Probe explicit="embedded" />);
  expect(state).toEqual([true, "embedded"]);
});
