import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import "@/shared/i18n";
import { ExecutionPermissionPicker } from "./execution-permission-picker";

const permissions = new Set(["default", "auto", "full-access"] as const);

describe("ExecutionPermissionPicker", () => {
  it("图标入口展开会话同款选项，包含各档说明和选中标记", async () => {
    const user = userEvent.setup();
    render(
      <ExecutionPermissionPicker
        value="full-access"
        supported={permissions}
        onChange={vi.fn()}
      />,
    );

    const trigger = screen.getByRole("button", {
      name: "执行权限：完全访问",
    });
    expect(trigger).toHaveAttribute("data-icon-only", "true");
    expect(trigger).toHaveAttribute("data-tone", "alert");
    await user.hover(trigger);
    expect(
      screen.queryByText(/允许读取和分析工作区内容/),
    ).not.toBeInTheDocument();

    await user.click(trigger);
    const list = screen.getByRole("listbox", { name: "执行权限：完全访问" });
    expect(list).toHaveAttribute("id", trigger.getAttribute("aria-controls"));
    expect(within(list).getByText("执行权限：完全访问")).toBeVisible();
    const options = within(list).getAllByRole("option");
    expect(options).toHaveLength(3);
    expect(options[0]).toHaveTextContent(/默认权限.*允许读取和分析工作区内容/);
    expect(options[1]).toHaveTextContent(/自动审批.*结合当前任务/);
    expect(options[2]).toHaveTextContent(/完全访问.*跳过大部分权限询问/);
    expect(options[2]).toHaveAttribute("data-tone", "alert");
    expect(within(list).getByRole("option", { selected: true })).toBe(
      options[2],
    );
  });

  it("仅展示智能体支持的权限档", async () => {
    const user = userEvent.setup();
    render(
      <ExecutionPermissionPicker
        value="default"
        supported={new Set(["default"])}
        onChange={vi.fn()}
      />,
    );

    await user.click(
      screen.getByRole("button", { name: "执行权限：默认权限" }),
    );
    expect(
      screen.getByRole("option", { name: /默认权限/, selected: true }),
    ).toBeVisible();
    expect(
      screen.queryByRole("option", { name: /自动审批|完全访问/ }),
    ).not.toBeInTheDocument();
  });
});
