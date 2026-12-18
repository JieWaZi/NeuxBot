import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import i18n from "i18next";
import { describe, expect, it, vi } from "vitest";

import {
  approvalOptionLabel,
  approvalQueuePosition,
  approvalResultLabel,
  ChatApprovalCard,
  matchApprovalOptionName,
  nextApprovalSeenIds,
} from "./chat-approval-card";
import "@/shared/i18n";

const approval = {
  approvalId: "approval-1",
  toolCallId: "tool-1",
  title: "连接互联网？",
  kind: "command",
  command: "curl https://chatgpt.com/",
  options: [
    { id: "reject-once", name: "Reject", kind: "reject_once" },
    { id: "allow-once", name: "Allow once", kind: "allow_once" },
    {
      id: "allow-session",
      name: "Allow for Session",
      kind: "allow_always",
    },
    {
      id: "allow-prefix",
      name: "Allow Commands Starting With `curl`",
      kind: "allow_always",
    },
  ],
};

describe("ChatApprovalCard", () => {
  it("未提供会话外观上下文的入口也复用统一审批卡与真实授权范围", async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    const { container } = render(
      <ChatApprovalCard
        approval={approval}
        current={1}
        total={2}
        submissionState="idle"
        onResolve={onResolve}
      />,
    );

    expect(screen.getByText("等待审批 · 1 / 2")).toBeInTheDocument();
    expect(screen.getByText("curl https://chatgpt.com/")).toBeInTheDocument();
    expect(container.querySelector(".ui-apc__card")).toBeVisible();
    expect(
      container.querySelector(".lucide-square-terminal"),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "批准" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: /拒绝/ }));
    expect(onResolve).toHaveBeenCalledWith("approval-1", "reject-once");

    await user.click(screen.getByRole("radio", { name: "本次会话允许" }));
    expect(
      screen.getByRole("radio", { name: "始终允许以「curl」开头的命令" }),
    ).toBeVisible();
    expect(onResolve).toHaveBeenCalledOnce();
    await user.click(screen.getByRole("button", { name: "批准" }));
    expect(onResolve).toHaveBeenLastCalledWith("approval-1", "allow-session");
  });

  it("卡片前台时支持 Ctrl+Enter 允许本次", () => {
    const onResolve = vi.fn();
    render(
      <ChatApprovalCard
        approval={approval}
        current={1}
        total={1}
        submissionState="idle"
        onResolve={onResolve}
      />,
    );

    fireEvent.keyDown(window, { key: "Enter" });
    expect(onResolve).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    expect(onResolve).toHaveBeenCalledWith("approval-1", "allow-once");
  });

  it("翻译原生 Always Allow 并提交原选项 ID", async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(
      <ChatApprovalCard
        approval={{
          ...approval,
          options: [
            ...approval.options,
            { id: "accept_always", name: "Always Allow", kind: "allow_always" },
          ],
        }}
        current={1}
        total={1}
        submissionState="idle"
        onResolve={onResolve}
      />,
    );

    await user.click(screen.getByRole("radio", { name: "始终允许" }));
    await user.click(screen.getByRole("button", { name: "批准" }));

    expect(onResolve).toHaveBeenCalledExactlyOnceWith(
      "approval-1",
      "accept_always",
    );
    const tEnglish = i18n.getFixedT("en-US", "chat");
    expect(approvalOptionLabel({ name: "Always Allow" }, tEnglish)).toBe(
      "Always allow",
    );
  });

  it("设置弹层打开时不响应 Enter 和 Esc", () => {
    const onResolve = vi.fn();
    render(
      <>
        <div role="dialog" data-state="open">
          设置
        </div>
        <ChatApprovalCard
          approval={approval}
          current={1}
          total={1}
          submissionState="idle"
          onResolve={onResolve}
        />
      </>,
    );

    fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onResolve).not.toHaveBeenCalled();
  });

  it("不会把 ACP 的持续拒绝伪装成主拒绝按钮", () => {
    render(
      <ChatApprovalCard
        approval={{
          ...approval,
          options: [
            { id: "allow-once", name: "Allow once", kind: "allow_once" },
            {
              id: "reject-always",
              name: "Always reject",
              kind: "reject_always",
            },
          ],
        }}
        current={1}
        total={1}
        submissionState="idle"
        onResolve={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
    expect(screen.getByRole("button", { name: "始终拒绝" })).toBeVisible();
  });

  it("显示真实审批序号，未知选项保留 Agent 原名", () => {
    render(
      <ChatApprovalCard
        approval={{
          ...approval,
          options: [
            { id: "reject-once", name: "Reject", kind: "reject_once" },
            { id: "allow-once", name: "Allow once", kind: "allow_once" },
            {
              id: "custom-scope",
              name: "Allow this repo clone",
              kind: "allow_repo",
            },
          ],
        }}
        current={2}
        total={3}
        submissionState="idle"
        onResolve={vi.fn()}
      />,
    );

    expect(screen.getByText("等待审批 · 2 / 3")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Allow this repo clone" }),
    ).toBeInTheDocument();
  });

  it("已处理的审批仍计入序号", () => {
    const first = nextApprovalSeenIds(
      [{ approvalId: "a" }, { approvalId: "b" }],
      [],
    );
    expect(first).toEqual(["a", "b"]);
    expect(approvalQueuePosition("a", first)).toEqual({ current: 1, total: 2 });
    const remaining = nextApprovalSeenIds([{ approvalId: "b" }], first);
    expect(remaining).toEqual(["a", "b"]);
    expect(approvalQueuePosition("b", remaining)).toEqual({
      current: 2,
      total: 2,
    });
  });

  it("同一 ACP 英文选项只匹配一次，选择时和已处理用两套文案", () => {
    const t = i18n.getFixedT("zh-CN", "chat");
    expect(matchApprovalOptionName("Allow for Session")).toEqual({
      type: "named",
      key: "allowSession",
    });
    expect(
      matchApprovalOptionName("Allow Commands Starting With `curl`"),
    ).toEqual({
      type: "allowCommandPrefix",
      command: "curl",
    });
    expect(approvalOptionLabel({ name: "Allow for Session" }, t)).toBe(
      "本次会话允许",
    );
    expect(
      approvalResultLabel({ name: "Allow for Session", result: "selected" }, t),
    ).toBe("本次会话已允许");
    expect(
      approvalOptionLabel({ name: "Allow Commands Starting With `curl`" }, t),
    ).toBe("始终允许以「curl」开头的命令");
    expect(
      approvalResultLabel(
        {
          name: "Allow Commands Starting With `curl`",
          result: "selected",
        },
        t,
      ),
    ).toBe("已允许所有以「curl」开头的命令");
  });
});
