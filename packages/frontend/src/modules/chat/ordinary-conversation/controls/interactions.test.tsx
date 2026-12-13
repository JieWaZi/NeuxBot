import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import "@/shared/i18n";
import {
  ChatApprovalCard,
  type ApprovalSubmissionState,
} from "../../components/chat-approval-card";
import {
  ChatElicitationCard,
  type ElicitationSubmissionState,
} from "../../components/chat-elicitation-card";
import { ChatApprovalQueue } from "../../components/chat-timeline-interactions";
import { useApprovalPresentation } from "./use-approval-presentation";
import { OrdinaryConversationContext } from "../context";

it("范围切换本身不授权，仅按实际选项提交，确认期间禁用，失败可重试", async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  const view = (
    submissionState: ApprovalSubmissionState,
    approvalId = "first",
  ) => (
    <OrdinaryConversationContext value={{}}>
      <ChatApprovalCard
        approval={{
          approvalId,
          title: "读取工作目录",
          kind: "permission",
          options: [
            { id: "once", name: "Allow once", kind: "allow_once" },
            { id: "grant", name: "Allow for Session", kind: "allow_always" },
            { id: "block", name: "Always reject", kind: "reject_always" },
          ],
        }}
        current={1}
        total={2}
        submissionState={submissionState}
        onResolve={onResolve}
      />
    </OrdinaryConversationContext>
  );
  const { rerender } = render(view("idle"));
  expect(screen.queryByRole("button", { name: "拒绝" })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "本次会话允许" }));
  expect(onResolve).not.toHaveBeenCalled();
  const grant = screen.getByRole("button", { name: "本次会话允许" });
  await user.click(grant);
  expect(onResolve).toHaveBeenCalledExactlyOnceWith("first", "grant");
  for (const status of ["submitting", "confirming"] as const) {
    rerender(view(status));
    expect(grant).toBeDisabled();
    fireEvent.keyDown(window, { key: "Enter" });
  }
  expect(onResolve).toHaveBeenCalledOnce();
  rerender(view("idle"));
  expect(grant).toBeEnabled();
  rerender(view("idle", "second"));
  expect(screen.getByRole("radio", { name: "允许本次" })).toBeChecked();
  await user.click(screen.getByRole("button", { name: "始终拒绝" }));
  expect(onResolve).toHaveBeenLastCalledWith("second", "block");
});

it("普通操作只显示真实选项，原生快捷键不提交缺失的拒绝项", () => {
  const onResolve = vi.fn();
  const { container } = render(
    <OrdinaryConversationContext value={{}}>
      <ChatApprovalCard
        approval={{
          approvalId: "one",
          kind: "command",
          title: "发布版本",
          options: [{ id: "ok", kind: "allow_once" }],
        }}
        current={1}
        total={1}
        submissionState="idle"
        onResolve={onResolve}
      />
    </OrdinaryConversationContext>,
  );
  expect(container.querySelector(".ui-apc__card")).toBeVisible();
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(onResolve).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Enter" });
  expect(onResolve).not.toHaveBeenCalled();
  fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
  expect(onResolve).toHaveBeenCalledExactlyOnceWith("one", "ok");
});

it("决策卡保留多选、自填与原回答值，等待期间禁止再次提交", async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  const view = (
    submissionState: ElicitationSubmissionState,
    waitingForTurn = false,
  ) => (
    <OrdinaryConversationContext value={{}}>
      <ChatElicitationCard
        elicitation={{
          elicitationId: "question",
          allowSkip: false,
          requestedSchema: {
            properties: {
              targets: {
                title: "发布到哪些平台？",
                type: "array",
                items: {
                  anyOf: [
                    { const: "web", title: "网页" },
                    { const: "native", title: "桌面" },
                  ],
                },
              },
              targets__other: { type: "string" },
            },
          },
        }}
        submissionState={submissionState}
        waitingForTurn={waitingForTurn}
        onResolve={onResolve}
      />
    </OrdinaryConversationContext>
  );
  const { container, rerender } = render(view("idle", true));
  expect(container.querySelector(".ui-dcc__box")).toBeVisible();
  expect(screen.getByRole("option", { name: "网页" })).toBeDisabled();
  rerender(view("idle"));
  expect(screen.queryByRole("button", { name: "跳过" })).toBeNull();
  await user.click(screen.getByRole("option", { name: "网页" }));
  await user.keyboard("2");
  const input = screen.getByRole("textbox", { name: "其他…" });
  await user.type(input, "移动端{Enter}");
  expect(onResolve).toHaveBeenCalledExactlyOnceWith(
    "question",
    { targets: ["web", "native"], targets__other: "移动端" },
    false,
  );
  rerender(view("confirming"));
  expect(input).toBeDisabled();
  rerender(view("idle"));
  expect(input).toHaveValue("移动端");
});

it("保密问题的结果不暴露原文，也不产生空的展开项", () => {
  const question = {
    elicitationId: "secret",
    requestedSchema: {
      properties: {
        value: {
          title: "访问凭据",
          type: "string",
          _meta: { codex: { isSecret: true } },
        },
      },
    },
  };
  const { container } = render(
    <OrdinaryConversationContext value={{}}>
      <ChatElicitationCard
        elicitation={question}
        resolution={{
          ...question,
          result: "accepted",
          answers: { value: "private-response" },
        }}
      />
    </OrdinaryConversationContext>,
  );
  expect(screen.getByText("访问凭据")).toBeVisible();
  expect(screen.getByText("已回答")).toBeVisible();
  expect(container.textContent).not.toContain("private-response");
  expect(container.querySelector("details")).toBeNull();
});

it("只在标题给出命令时完整显示命令，前缀授权用中文并保留真实范围 ID", async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  const command = `pnpm exec vitest run ${"path/".repeat(56)}details.test.tsx`;
  const prefix = "pnpm exec vitest";
  const label = "始终允许以「pnpm exec vitest」开头的命令";
  const { container } = render(
    <OrdinaryConversationContext value={{}}>
      <ChatApprovalCard
        approval={{
          approvalId: "prefix",
          kind: "execute",
          title: command,
          options: [
            { id: "once", kind: "allow_once" },
            {
              id: 'grant["command"]',
              name: `Allow commands starting with \`${prefix}\``,
              kind: "allow_always",
            },
            { id: "deny", kind: "reject_once" },
          ],
        }}
        current={1}
        total={1}
        submissionState="idle"
        onResolve={onResolve}
      />
    </OrdinaryConversationContext>,
  );
  expect(container.querySelector(".ui-apc__icon svg")).toBeInTheDocument();
  expect(container.querySelector(".ui-apc__title")).toHaveTextContent(
    "执行命令",
  );
  expect(container.querySelector(".ui-apc__detail dd")).toHaveTextContent(
    command,
  );
  expect(container.querySelector(".ui-apc__risk")).toBeNull();
  expect(container.textContent).not.toContain("Allow commands");
  const remember = screen.getByRole("radio", { name: label });
  expect(remember).not.toBeChecked();
  await user.click(remember);
  expect(remember).toBeChecked();
  expect(onResolve).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "批准" }));
  expect(onResolve).toHaveBeenCalledExactlyOnceWith(
    "prefix",
    'grant["command"]',
  );
});

it("缺少单次授权时不能默认授予长期权限", async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  render(
    <OrdinaryConversationContext value={{}}>
      <ChatApprovalCard
        approval={{
          approvalId: "lasting",
          kind: "network",
          title: "访问资源",
          options: [
            { id: "always", kind: "allow_always" },
            { id: "no", kind: "reject_once" },
          ],
        }}
        current={1}
        total={1}
        submissionState="idle"
        onResolve={onResolve}
      />
    </OrdinaryConversationContext>,
  );
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Enter" });
  fireEvent.keyDown(window, { key: "Enter" });
  expect(onResolve).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "始终允许" }));
  expect(onResolve).toHaveBeenCalledExactlyOnceWith("lasting", "always");
});

it("决策卡分页、收起再展开保留第六项选择和保密输入", async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  render(
    <OrdinaryConversationContext value={{}}>
      <ChatElicitationCard
        elicitation={{
          elicitationId: "many",
          requestedSchema: {
            required: ["target", "token"],
            properties: {
              target: {
                title: "选择目标",
                type: "string",
                enum: ["one", "two", "three", "four", "five", "six"],
              },
              token: {
                title: "密钥",
                type: "string",
                _meta: { codex: { isSecret: true } },
              },
            },
          },
        }}
        onResolve={onResolve}
      />
    </OrdinaryConversationContext>,
  );
  await user.click(screen.getByRole("option", { name: "six" }));
  await user.click(screen.getByRole("button", { name: "下一题" }));
  const password = screen.getByLabelText("密钥", { selector: "input" });
  expect(password).toHaveAttribute("type", "password");
  await user.type(password, "secret");
  await user.keyboard("{Escape}");
  await user.click(screen.getByRole("button", { name: "展开" }));
  expect(screen.getByLabelText("密钥", { selector: "input" })).toHaveValue(
    "secret",
  );
  await user.click(screen.getByRole("button", { name: "上一题" }));
  expect(screen.getByRole("option", { name: "six" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(onResolve).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "继续" }));
  expect(onResolve).toHaveBeenCalledExactlyOnceWith(
    "many",
    { target: "six", token: "secret" },
    false,
  );
});

function ApprovalTimeline({
  pending = true,
  state = "idle",
  scope = "one",
  result,
  onResolve,
}: {
  pending?: boolean;
  state?: ApprovalSubmissionState;
  scope?: string;
  result?: "selected" | "invalidated";
  onResolve: (approvalId: string, optionId: string) => void;
}) {
  const presentation = useApprovalPresentation({
    pendingApprovals: pending
      ? [
          {
            approvalId: "approval",
            toolCallId: "tool",
            kind: "command",
            title: "运行测试",
            command: "pnpm test",
            locations: [{ path: "/project/src/index.ts", line: 20 }],
            options: [
              { id: "once", kind: "allow_once" },
              {
                id: "session",
                kind: "allow_always",
                name: "Allow for Session",
              },
              { id: "always", kind: "allow_always", name: "Always allow" },
              { id: "deny", kind: "reject_once" },
              { id: "block", kind: "reject_always" },
            ],
          },
        ]
      : [],
    approvalSubmissionState: state,
    onResolveApproval: onResolve,
    messages: result
      ? [
          {
            id: "m",
            role: "assistant",
            displayParts: [
              {
                type: "tool",
                toolCallId: "tool",
                toolApprovalResult: {
                  result,
                  optionKind: result === "selected" ? "reject_once" : undefined,
                },
              },
            ],
          },
        ]
      : [],
    scopeKey: scope,
  });
  return (
    <OrdinaryConversationContext value={{ chatId: scope }}>
      <ChatApprovalQueue {...presentation} approvalSubmissionState={state} />
    </OrdinaryConversationContext>
  );
}

it("操作审批按实际范围互斥选择，失败保留草稿，确认离队后原卡收起并隔离其他会话", async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  const { container, rerender } = render(
    <ApprovalTimeline onResolve={onResolve} />,
  );
  const root = container.querySelector(".ui-apc");
  expect(root).toHaveTextContent("运行测试");
  expect(root).toHaveTextContent("pnpm test");
  expect(root).toHaveTextContent("/project/src/index.ts:20");
  const session = screen.getByRole("radio", { name: "本次会话允许" });
  const always = screen.getByRole("radio", { name: "始终允许" });
  await user.click(always);
  await user.click(session);
  expect(session).toBeChecked();
  expect(always).not.toBeChecked();
  expect(onResolve).not.toHaveBeenCalled();
  const approve = screen.getByRole("button", { name: "批准" });
  await user.click(approve);
  expect(onResolve).toHaveBeenCalledExactlyOnceWith("approval", "session");
  rerender(<ApprovalTimeline onResolve={onResolve} state="submitting" />);
  expect(session).toBeDisabled();
  expect(approve).toBeDisabled();
  rerender(<ApprovalTimeline onResolve={onResolve} />);
  expect(session).toBeChecked();
  await user.click(approve);
  expect(onResolve).toHaveBeenCalledTimes(2);
  expect(onResolve).toHaveBeenLastCalledWith("approval", "session");
  rerender(<ApprovalTimeline onResolve={onResolve} state="confirming" />);
  expect(root).toHaveAttribute("data-status", "pending");
  rerender(<ApprovalTimeline onResolve={onResolve} pending={false} />);
  expect(root).toHaveAttribute("data-status", "approved");
  expect(root?.querySelector(".ui-apc__resolved")).toHaveTextContent(
    "本次会话已允许",
  );
  expect(root?.querySelector(".ui-apc__pending")).toHaveAttribute(
    "data-leaving",
  );
  expect(screen.queryByRole("button")).toBeNull();
  fireEvent.keyDown(window, { key: "Enter" });
  expect(onResolve).toHaveBeenCalledTimes(2);
  rerender(
    <ApprovalTimeline onResolve={onResolve} pending={false} scope="two" />,
  );
  expect(root).not.toBeInTheDocument();
});

it("工具结果优先于本地操作，撤销或失效不能误显批准", async () => {
  const user = userEvent.setup();
  const onResolve = vi.fn();
  const { container, rerender } = render(
    <ApprovalTimeline onResolve={onResolve} />,
  );
  await user.click(screen.getByRole("button", { name: "批准" }));
  expect(onResolve).toHaveBeenCalledExactlyOnceWith("approval", "once");
  rerender(<ApprovalTimeline onResolve={onResolve} state="confirming" />);
  rerender(
    <ApprovalTimeline
      onResolve={onResolve}
      pending={false}
      result="selected"
    />,
  );
  expect(container.querySelector(".ui-apc__resolved")).toHaveAttribute(
    "data-status",
    "denied",
  );
  expect(container.querySelector(".ui-apc__resolved")).toHaveTextContent(
    "已拒绝",
  );
  rerender(
    <ApprovalTimeline
      onResolve={onResolve}
      pending={false}
      result="invalidated"
    />,
  );
  expect(container.querySelector(".ui-apc")).toBeNull();
});

it("多题折叠显示已答题数，展开后按题展示选项和补充答案", async () => {
  const user = userEvent.setup();
  const question = {
    elicitationId: "choices",
    requestedSchema: {
      properties: {
        fruit: {
          title: "水果偏好",
          type: "array",
          items: {
            anyOf: [
              { const: "banana", title: "香蕉" },
              { const: "apple", title: "苹果" },
            ],
          },
        },
        fruit__other: { type: "string" },
        drink: { title: "饮品偏好", type: "string" },
        optional: { title: "备注", type: "string" },
      },
    },
  };
  render(
    <OrdinaryConversationContext value={{}}>
      <ChatElicitationCard
        elicitation={question}
        resolution={{
          ...question,
          result: "accepted",
          answers: {
            fruit: ["banana", "apple"],
            fruit__other: "梨",
            drink: "咖啡",
          },
        }}
      />
    </OrdinaryConversationContext>,
  );
  const summary = screen.getByText("已回答 2 个问题");
  expect(screen.getByText("香蕉、苹果、梨")).not.toBeVisible();
  await user.click(summary);
  expect(screen.getByText("水果偏好").nextElementSibling).toHaveTextContent(
    "香蕉、苹果、梨",
  );
  expect(screen.getByText("饮品偏好").nextElementSibling).toHaveTextContent(
    "咖啡",
  );
  expect(screen.queryByText("备注")).toBeNull();
  await user.click(summary);
  expect(screen.getByText("咖啡")).not.toBeVisible();
});

it("单题展开只补充选项说明，题目和答案始终留在摘要中", async () => {
  const user = userEvent.setup();
  const question = {
    elicitationId: "fruit",
    requestedSchema: {
      properties: {
        fruit: {
          title: "请选择水果",
          type: "string",
          oneOf: [
            { const: "banana", title: "香蕉", description: "软香，剥开就能吃" },
          ],
        },
      },
    },
  };
  render(
    <OrdinaryConversationContext value={{}}>
      <ChatElicitationCard
        elicitation={question}
        resolution={{
          ...question,
          result: "accepted",
          answers: { fruit: "banana" },
        }}
      />
    </OrdinaryConversationContext>,
  );
  const prompt = screen.getByText("请选择水果");
  const summary = prompt.closest("summary");
  const description = screen.getByText("软香，剥开就能吃");
  expect(summary).toContainElement(screen.getByText("香蕉"));
  expect(description).not.toBeVisible();
  await user.click(prompt);
  expect(description).toBeVisible();
  expect(summary).toContainElement(screen.getByText("香蕉"));
  await user.click(prompt);
  expect(description).not.toBeVisible();
});
