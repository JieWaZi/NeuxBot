import { describe, expect, it } from "vitest";
import {
  imOverviewParams,
  settingsNavigation,
  settingsSectionOf,
} from "./settings-navigation";

describe("API 集成设置导航", () => {
  it("恢复 API 集成路由且不重复入口", () => {
    expect(settingsSectionOf("integration-api")).toBe("services");
    expect(
      settingsNavigation.filter((item) => item.key === "services"),
    ).toHaveLength(1);
  });
});

it("旧 IM 和 MCP 分别定位消息接入和服务", () => {
  expect(settingsSectionOf("integration-im")).toBe("integrations");
  expect(settingsSectionOf("integration-mcp")).toBe("services");
  expect(settingsSectionOf("unknown")).toBe("general");
});

it("智能体包含账号管理，不保留独立账号分类或旧路由兼容", () => {
  expect(settingsSectionOf("agents")).toBe("agents");
  expect(settingsNavigation.map((item) => item.key)).toEqual([
    "general",
    "notifications",
    "agents",
    "memory",
    "integrations",
    "services",
    "storage",
  ]);
  expect(settingsSectionOf("ai-accounts")).toBe("general");
  expect(settingsSectionOf("runtime-environments")).toBe("general");
  expect(settingsSectionOf("notifications")).toBe("notifications");
});

it("可通过存储入口定位对应分类", () => {
  expect(settingsSectionOf("storage")).toBe("storage");
});

it("消息接入仅移除当前连接定位并展开所属平台", () => {
  const params = new URLSearchParams(
    "platform=weixin&connection=1&binding=2&chat=3&detail=service&keep=1",
  );
  expect(imOverviewParams(params).toString()).toBe("platform=weixin&keep=1");
  expect(imOverviewParams(params, "feishu").toString()).toBe(
    "platform=feishu&keep=1",
  );
  expect(params.get("connection")).toBe("1");
});
