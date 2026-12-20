import {
  Brain,
  Cpu,
  HardDrive,
  MessageSquare,
  Bell,
  Plug,
  SlidersHorizontal,
} from "lucide-react";

export const supportedIMPlatforms = ["feishu", "weixin", "wecom"] as const;
export function imPlatformOf(value?: string | null) {
  return supportedIMPlatforms.find((platform) => platform === value);
}

export type IntegrationTab = "im" | "api" | "mcp";

export const settingsNavigation = [
  {
    key: "general",
    group: "personal",
    labelKey: "sections.general",
    icon: SlidersHorizontal,
  },
  {
    key: "notifications",
    group: "personal",
    labelKey: "sections.notifications",
    icon: Bell,
  },
  {
    key: "agents",
    group: "workspace",
    labelKey: "sections.runtimeEnvironments",
    icon: Cpu,
  },
  {
    key: "memory",
    group: "workspace",
    labelKey: "sections.memory",
    icon: Brain,
  },
  {
    key: "integrations",
    group: "workspace",
    labelKey: "sections.integrations",
    icon: MessageSquare,
  },
  {
    key: "services",
    group: "workspace",
    labelKey: "sections.services",
    icon: Plug,
  },
  {
    key: "storage",
    group: "workspace",
    labelKey: "sections.storage",
    icon: HardDrive,
  },
] as const;

export type SettingsSection = (typeof settingsNavigation)[number]["key"];

export function settingsSectionOf(value?: string): SettingsSection {
  if (value === "integration-api" || value === "integration-mcp")
    return "services";
  if (value === "integration-im") return "integrations";
  return (
    settingsNavigation.find((item) => item.key === value)?.key ?? "general"
  );
}

/** 旧入口仍可定位所属分组；显式类型优先，参数由原 URL 持有。 */
export function integrationTabOf(
  pathname: string,
  params: URLSearchParams,
): IntegrationTab {
  const tab = params.get("tab");
  if (tab === "im" || tab === "api" || tab === "mcp") return tab;
  return pathname.endsWith("integration-mcp")
    ? "mcp"
    : pathname.endsWith("integration-api")
      ? "api"
      : "im";
}

/** 顶栏、面包屑和连接内的返回共用定位规则，保留平台分组和其他筛选。 */
export function imOverviewParams(params: URLSearchParams, platform?: string) {
  const parent = new URLSearchParams(params);
  for (const key of ["connection", "binding", "chat", "detail"])
    parent.delete(key);
  const selected = imPlatformOf(platform);
  if (selected) parent.set("platform", selected);
  return parent;
}
