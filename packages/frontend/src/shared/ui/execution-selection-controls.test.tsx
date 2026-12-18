import { ExecutionPicker } from "./execution-picker";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { ExecutionPermissionControl } from "./execution-selection-controls";

it("已使用可用权限时在权限菜单内说明原因", async () => {
  const user = userEvent.setup();
  const note = "当前智能体不支持完全访问，已使用可用权限。";
  render(
    <ExecutionPermissionControl
      selectedPermissionLevel="auto"
      supportedPermissions={new Set(["default", "auto"])}
      note={note}
      onChange={vi.fn()}
    />,
  );
  const trigger = screen.getByTestId("composer-permission-control");
  expect(trigger).toHaveAccessibleDescription(note);
  expect(screen.queryByText(note)).toBeNull();
  await user.click(trigger);
  expect(screen.getByText(note)).toBeVisible();
});

vi.mock("@/shared/hooks/use-execution-selection", () => ({
  useExecutionSelection: () => ({ models: [] }),
}));

it("智能体账号子菜单按实际 Profile 归属筛选", async () => {
  const user = userEvent.setup();
  const onSelect = vi.fn();
  const root = { id: "codex", installed: true, enabled: true, state: "ready" };
  const profile = {
    id: "profile:work",
    baseRuntimeId: "codex",
    name: "Work Codex",
    installed: true,
    enabled: true,
    state: "ready",
  };
  render(
    <ExecutionPicker
      runtimes={[root, profile]}
      accounts={[
        {
          id: "root-account",
          runtimeId: "codex",
          name: "Root Account",
          endpoint: {
            protocol: "openai-responses",
            baseUrl: "https://api.example.test/v1",
          },
        },
        {
          id: "profile-account",
          runtimeId: "profile:work",
          name: "Profile Account",
          endpoint: {
            protocol: "openai-responses",
            baseUrl: "https://api.example.test/v1",
          },
        },
      ]}
      runtime={root}
      accountId="root-account"
      models={[]}
      modelId=""
      modelName="默认模型"
      reasoning=""
      allowDefaultReasoning
      onReasoning={vi.fn()}
      onModel={vi.fn()}
      onDefaultModel={onSelect}
    />,
  );
  await user.click(screen.getByTestId("composer-model-control"));
  await user.click(screen.getByRole("button", { name: /Work Codex/ }));
  await user.click(screen.getByRole("combobox", { name: "账号" }));
  expect(
    screen.queryByRole("option", { name: "Root Account" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("option", { name: "Profile Account" }));
  expect(onSelect).not.toHaveBeenCalled();
  await user.click(screen.getByRole("radio", { name: "默认模型" }));
  expect(onSelect).toHaveBeenCalledExactlyOnceWith(profile, "profile-account");
});
