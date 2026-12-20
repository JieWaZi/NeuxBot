import { partnerReviewSettingsHref } from "@/shared/lib/partner-review-settings";
import { describe, expect, it } from "vitest";

import {
  isCurrentSettingsOverview,
  legacyIMSettingsHref,
  legacySettingsHref,
  integrationSettingsHref,
  settingsSectionFromPath,
} from "./settings-route";
import {
  routeSceneForLocation,
  type RouteSceneLabels,
} from "./app-route-scene-model";

const labels: RouteSceneLabels = {
  resources: "资源库",
  chat: "聊天",
  detail: "详情",
  newChat: "新聊天",
  page: "页面",
  partner: "伙伴",
  settings: "设置",
  team: "团队",
  teamChat: "团队聊天",
};

describe("IM 设置路由", () => {
  it("旧列表与连接链接转到发布集成，并保留聊天授权定位", () => {
    expect(legacyIMSettingsHref("/im", "")).toBe(
      "/settings/integrations?tab=im",
    );
    expect(legacyIMSettingsHref("/im/connection-1", "?chat=binding-1")).toBe(
      "/settings/integrations?connection=connection-1&binding=binding-1&tab=im",
    );
    expect(legacyIMSettingsHref("/workflows/one", "")).toBeUndefined();
    expect(legacyIMSettingsHref("/im/bad%", "")).toBe(
      "/settings/integrations?connection=bad%25&tab=im",
    );
    expect(settingsSectionFromPath("/settings/integration-im")).toBe(
      "integrations",
    );
  });

  it("旧链接、不同设置分类共用设置 Scene，标签不恢复临时详情", () => {
    for (const pathname of [
      "/im/one",
      "/settings/integration-im",
      "/settings/general",
    ]) {
      const tab = routeSceneForLocation(
        { pathname, search: "?connection=one&binding=chat-one" },
        labels,
      );
      expect(tab).toMatchObject({
        id: "settings",
        kind: "settings",
        label: "设置",
      });
      expect(tab.href).not.toContain("connection=");
      expect(tab.href).not.toContain("binding=");
    }
  });
});

it("通知深链定位独立通知分类并复用唯一设置 Scene", () => {
  expect(settingsSectionFromPath("/settings/notifications")).toBe(
    "notifications",
  );
  expect(
    routeSceneForLocation(
      { pathname: "/settings/notifications", search: "" },
      labels,
    ),
  ).toMatchObject({ id: "settings", href: "/settings/notifications" });
});

it("智能体详情深链保留实际配置身份并复用唯一设置 Scene", () => {
  expect(settingsSectionFromPath("/settings/agents")).toBe("agents");
  const tab = routeSceneForLocation(
    { pathname: "/settings/agents", search: "?agent=codex-profile" },
    labels,
  );
  expect(tab).toMatchObject({
    id: "settings",
    kind: "settings",
    mountKey: "settings",
    href: "/settings/agents?agent=codex-profile",
  });
});

it.each(["api", "mcp"])("旧 %s 服务入口保留参数并定位对应分组", (tab) => {
  expect(
    integrationSettingsHref(
      `/settings/integration-${tab}`,
      "?keysPage=3&keep=value",
    ),
  ).toBe(`/settings/services?keysPage=3&keep=value&tab=${tab}`);
});
it("集成 Scene 保存平台和服务分组，移除临时授权定位", () => {
  expect(
    routeSceneForLocation(
      {
        pathname: "/settings/integrations",
        search: "?tab=im&platform=feishu&connection=one&binding=chat",
      },
      labels,
    ).href,
  ).toBe("/settings/integrations?tab=im&platform=feishu");
  expect(
    routeSceneForLocation(
      { pathname: "/settings/integrations", search: "?tab=mcp&detail=service" },
      labels,
    ).href,
  ).toBe("/settings/services?tab=mcp");
});

it("存储深链在同一设置 Scene 打开", () => {
  expect(settingsSectionFromPath("/settings/storage")).toBe("storage");
  expect(
    routeSceneForLocation(
      { pathname: "/settings/storage", search: "" },
      labels,
    ),
  ).toMatchObject({ id: "settings", href: "/settings/storage" });
});

it.each([
  ["agents", "?detail=partner-review&tab=skill", "memory"],
  ["agents", "?wakerId=partner", "memory"],
  ["agents", "?semanticSearch=1", "memory"],
  ["agents", "?agent=codex&wakerId=partner", "agents"],
  ["integrations", "?tab=api&detail=service&keysPage=2", "services"],
  ["integrations", "?tab=mcp", "services"],
  ["integrations", "?tab=im&platform=weixin", "integrations"],
  ["services", "", "services"],
  ["memory", "", "memory"],
])("按原链接参数定位 %s%s 的设置分类", (path, query, section) => {
  expect(settingsSectionFromPath(`/settings/${path}`, query)).toBe(section);
});

it("旧语义检索深链写入新的父页，收起检索时保留其他定位", () => {
  expect(
    routeSceneForLocation(
      { pathname: "/settings/agents", search: "?semanticSearch=1&tab=skill" },
      labels,
    ).href,
  ).toBe("/settings/memory?semanticSearch=1&tab=skill");
});

it.each(["agents", "memory"])(
  "旧 %s 伙伴详情链接与新入口定位同一列表",
  (page) => {
    const href = partnerReviewSettingsHref("waker/2", "skill");
    expect(href).toBe("/settings/memory?tab=skill&wakerId=waker%2F2");
    expect(
      legacySettingsHref(
        `/settings/${page}`,
        "?detail=partner-review&tab=skill&wakerId=waker%2F2",
      ),
    ).toBe(href);
    expect(
      legacySettingsHref("/settings/memory", "?tab=skill&wakerId=waker%2F2"),
    ).toBeUndefined();
  },
);

it.each(["integrations", "services"])(
  "旧 %s 服务详情回到分组并保留密钥分页",
  (page) => {
    expect(
      legacySettingsHref(
        `/settings/${page}`,
        "?tab=api&detail=service&keysPage=2",
      ),
    ).toBe("/settings/services?tab=api&keysPage=2");
    expect(
      legacySettingsHref("/settings/services", "?tab=api&keysPage=2"),
    ).toBeUndefined();
  },
);

it("重选设置分区保留编辑与分页，独立详情仍可回到父页", () => {
  expect(
    isCurrentSettingsOverview(
      { pathname: "/settings/services", search: "?tab=api&keysPage=2" },
      "services",
    ),
  ).toBe(true);
  expect(
    isCurrentSettingsOverview(
      { pathname: "/settings/memory", search: "?semanticSearch=1" },
      "memory",
    ),
  ).toBe(true);
  expect(
    isCurrentSettingsOverview(
      { pathname: "/settings/integrations", search: "?connection=one" },
      "integrations",
    ),
  ).toBe(false);
  expect(
    isCurrentSettingsOverview(
      { pathname: "/settings/agents", search: "?agent=codex" },
      "agents",
    ),
  ).toBe(false);
  expect(
    isCurrentSettingsOverview(
      { pathname: "/settings/storage", search: "?files=wakers&owner=one" },
      "storage",
    ),
  ).toBe(false);
});
