import { describe, expect, it } from "vitest";
import { chatDraftHref } from "@/shared/lib/chat-navigation";
import {
  mainConversationHref,
  mainConversationOwner,
  mainConversationScene,
} from "./main-conversation-route";

describe("主体主会话路由", () => {
  it("伙伴和团队即使同名也有各自页签，地址可还原含保留字符的主体 ID", () => {
    const id = "研发/周会";
    const state = { from: "history" };
    for (const kind of ["waker", "team"] as const) {
      const pathname = mainConversationHref({ kind, id });
      expect(mainConversationOwner(pathname)).toEqual({ kind, id });
      expect(
        mainConversationScene({ pathname, search: "?q=1", state }, "主会话"),
      ).toMatchObject({
        id: `main:${kind}:${id}`,
        mountKey: `main:${kind}:${id}`,
        href: `${pathname}?q=1`,
        navigationState: state,
        chatOwner: { kind, id },
        background: "preserve",
      });
    }
  });

  it("团队加号生成独立会话页签，来源和默认会话各用自己的页签", () => {
    const pathname = chatDraftHref(undefined, "team-1");
    const next = chatDraftHref(undefined, "team-1");
    expect(pathname).toMatch(/^\/chat\/main\/team\/team-1\/[0-9a-f]{32}$/);
    expect(next).not.toBe(pathname);
    expect(
      mainConversationScene({ pathname, search: "" }, "主会话", "新会话"),
    ).toMatchObject({
      id: `team-conversation:${pathname.split("/").at(-1)}`,
      chatOwner: { kind: "team", id: "team-1" },
      href: pathname,
      label: "新会话",
    });
    const workSearch = "?source=member-work";
    const work = mainConversationScene(
      { pathname, search: workSearch },
      "主会话",
      "新会话",
      "默认会话",
      "工作会话",
    );
    expect(work).toMatchObject({
      id: `work:team:team-1:${pathname.split("/").at(-1)}:member-work`,
      chatOwner: { kind: "team", id: "team-1" },
      href: `${pathname}${workSearch}`,
      label: "工作会话",
      closeable: true,
    });
    expect(
      mainConversationScene(
        { pathname, search: "?source=member-work&default=1" },
        "主会话",
        "新会话",
        "默认会话",
      ),
    ).toMatchObject({
      id: `default:team-conversation:${pathname.split("/").at(-1)}`,
      chatOwner: { kind: "team", id: "team-1" },
      href: `${pathname}?source=member-work&default=1`,
      label: "默认会话",
      closeable: true,
    });
  });

  it("伙伴工作页签按来源复用，定位和只读回件保留各自的授权地址", () => {
    const pathname = "/chat/main/waker/owner";
    const scene = (search: string) =>
      mainConversationScene({ pathname, search }, "主会话");
    const work = scene("?source=work-a");
    expect(work?.id).not.toBe(scene("")?.id);
    expect(scene("?source=work-a&message=message-b")).toMatchObject({
      id: work?.id,
      mountKey: work?.mountKey,
      href: `${pathname}?source=work-a&message=message-b`,
    });
    expect(scene("?source=work-b")?.id).not.toBe(work?.id);
    const publication = scene("?source=work-a&publication=report");
    expect(publication?.id).not.toBe(work?.id);
    expect(scene("?source=work-a&publication=report-2")?.id).not.toBe(
      publication?.id,
    );
  });

  it("普通聊天、已有团队线程和损坏的地址交回应用路由处理", () => {
    for (const pathname of [
      "/chats/chat-1",
      "/teams/team-1/threads/thread-2",
      "/chat/main/team/%ZZ",
    ]) {
      expect(
        mainConversationScene({ pathname, search: "" }, "主会话"),
      ).toBeUndefined();
    }
  });
});
