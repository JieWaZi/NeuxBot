import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import userEvent from "@testing-library/user-event";
import { SettingsLayout } from "./settings-layout";
import { describe, expect, it, vi } from "vitest";
import {
  AppSceneWorkspaceContextProvider,
  type AppSceneWorkspace,
} from "@/shared/workspace/app-scene-workspace";
import {
  SceneChromeHost,
  SceneChromePortalProvider,
} from "./scene-chrome-portal";
import { SceneBreadcrumbs } from "./scene-breadcrumbs";

function workspace(activeTabId: string): AppSceneWorkspace {
  return {
    routeSceneId: "detail",
    dispatch: vi.fn(),
    syncWorkspace: vi.fn(),
    snapshot: {
      activeTabId,
      tabs: [
        { id: "detail", kind: "route", label: "Detail", lastUsed: 1 },
        {
          id: "child",
          kind: "workspace",
          ownerTabId: "detail",
          label: "Child",
          lastUsed: 2,
        },
        { id: "other", kind: "route", label: "Other", lastUsed: 3 },
      ],
    },
  };
}
function view(activeTabId: string, name: string) {
  return (
    <MemoryRouter>
      <AppSceneWorkspaceContextProvider value={workspace(activeTabId)}>
        <SceneChromePortalProvider>
          <SceneChromeHost />
          <SceneBreadcrumbs
            ariaLabel="Page path"
            items={[
              {
                label: "Skills",
                href: "/resources?category=skills&source=plugin&search=review",
              },
              {
                label: "Dev Tools",
                href: "/resources/plugins/plugin-1?version=v2",
              },
              { label: name },
            ]}
          />
        </SceneChromePortalProvider>
      </AppSceneWorkspaceContextProvider>
    </MemoryRouter>
  );
}

describe("SceneBreadcrumbs", () => {
  it("keeps parent destinations and marks only the current real name", () => {
    render(view("detail", "Code Review"));
    expect(screen.getByRole("link", { name: "Skills" })).toHaveAttribute(
      "href",
      "/resources?category=skills&source=plugin&search=review",
    );
    expect(screen.getByRole("link", { name: "Dev Tools" })).toHaveAttribute(
      "href",
      "/resources/plugins/plugin-1?version=v2",
    );
    expect(screen.getByText("Code Review")).toHaveAttribute(
      "aria-current",
      "page",
    );
  });
  it("allows the active workspace child to retain its owner's path", () => {
    render(view("child", "Code Review"));
    expect(
      screen.getByRole("navigation", { name: "Page path" }),
    ).toBeInTheDocument();
  });
  it("does not publish a background owner's late query name", () => {
    const result = render(view("detail", "Skill"));
    result.rerender(view("other", "Code Review"));
    expect(
      screen.queryByRole("navigation", { name: "Page path" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Code Review")).not.toBeInTheDocument();
  });
});

it("设置路径折叠时菜单入口和层级指示都使用 Lucide", async () => {
  const user = userEvent.setup();
  render(
    <MemoryRouter>
      <SettingsLayout value>
        <SceneBreadcrumbs
          ariaLabel="设置路径"
          items={[
            { label: "设置" },
            { label: "消息接入", href: "/settings/integrations" },
            { label: "飞书" },
            { label: "协作连接" },
            { label: "聊天授权" },
          ]}
        />
      </SettingsLayout>
    </MemoryRouter>,
  );
  const menu = screen.getByRole("button", { expanded: false });
  expect(menu.querySelector("svg")).toHaveClass("lucide-ellipsis");
  await user.click(menu);
  const parent = screen.getByRole("menuitem", { name: "消息接入" });
  expect(parent.querySelector("svg")).toHaveClass("lucide-corner-down-right");
  expect(parent).toHaveAttribute("href", "/settings/integrations");
});
