import { describe, expect, it } from "vitest";
import {
  chatOwnerForScene,
  chatScenesForOwner,
} from "./entity-navigation-history";
import type { AppSceneTab } from "@/shared/workspace/app-scene-model";

const a = { kind: "waker", id: "a" } as const;
const team = { kind: "team", id: "team" } as const;

describe("当前身份聊天投影", () => {
  const scenes: AppSceneTab[] = [
    {
      id: "chat:a",
      kind: "route",
      href: "/chats/a",
      label: "同名",
      lastUsed: 1,
      chatOwner: a,
    },
    {
      id: "chat:b",
      kind: "route",
      href: "/chats/b?wakerId=b",
      label: "同名",
      lastUsed: 2,
    },
    {
      id: "unknown",
      kind: "route",
      href: "/chats/unknown",
      label: "未就绪",
      lastUsed: 3,
    },
    {
      id: "draft",
      kind: "route",
      href: "/chat?wakerId=a&draftId=draft",
      label: "新会话",
      lastUsed: 4,
    },
    {
      id: "resource",
      kind: "route",
      href: "/wakers/a/memory",
      label: "资源",
      lastUsed: 5,
    },
    {
      id: "team",
      kind: "route",
      href: "/teams/team/threads/one",
      label: "同名",
      lastUsed: 6,
    },
    {
      id: "team-main",
      kind: "route",
      href: "/chat/main/team/team",
      label: "团队主会话",
      lastUsed: 7,
    },
    {
      id: "member",
      kind: "workspace",
      ownerTabId: "team",
      label: "成员",
      lastUsed: 8,
    },
  ];
  it("裸深链只用已解析 Query 元数据，未知 owner 不猜伙伴", () => {
    expect(chatOwnerForScene(scenes[0])).toEqual(a);
    expect(chatOwnerForScene(scenes[2])).toBeUndefined();
    expect(chatScenesForOwner(scenes, a).map((tab) => tab.id)).toEqual([
      "chat:a",
      "draft",
    ]);
  });
  it("团队导航包含主会话和团队对话，排除成员的工作台页签", () => {
    expect(chatScenesForOwner(scenes, team).map((tab) => tab.id)).toEqual([
      "team",
      "team-main",
    ]);
  });
});
