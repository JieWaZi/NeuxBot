import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";

import { ExecutionPicker } from "./execution-picker";

vi.mock("@/shared/hooks/use-execution-selection", () => ({
  useExecutionSelection: () => ({ models: [] }),
}));

const runtime = { id: "codex", installed: true, enabled: true };
const models = [
  { id: "m1", name: "模型一" },
  { id: "m2", name: "模型二" },
];

function setup() {
  const props = {
    runtimes: [runtime],
    runtime,
    accounts: [],
    modelId: "m1",
    modelName: "模型一",
    models,
    reasoning: "low",
    reasoningOptions: [
      { id: "low", name: "Low" },
      { id: "high", name: "High" },
    ],
    allowDefaultReasoning: true,
    onDefaultModel: vi.fn(),
    onModel: vi.fn(),
    onReasoning: vi.fn(),
    onRefresh: vi.fn(),
  };
  const view = render(<ExecutionPicker {...props} />);
  const user = userEvent.setup();
  const trigger = screen.getByTestId("composer-model-control");
  return { props, view, user, trigger };
}

it("直接在模型目录内搜索、键盘选择并恢复默认模型", async () => {
  const { props, user, trigger } = setup();
  await user.click(trigger);
  const search = screen.getByRole("searchbox", { name: "搜索模型" });
  await user.type(search, "m2");
  expect(screen.queryByRole("radio", { name: "默认模型" })).toBeNull();
  expect(screen.queryByRole("radio", { name: "模型一" })).toBeNull();
  await user.keyboard("{ArrowDown}{Enter}");
  expect(props.onModel).toHaveBeenCalledWith(runtime, "system", models[1]);
  await user.keyboard("{Escape}");
  await user.click(trigger);
  expect(screen.getByRole("searchbox")).toHaveValue("");
  await user.click(screen.getByRole("radio", { name: "默认模型" }));
  expect(props.onDefaultModel).toHaveBeenCalledWith(runtime, "system");
});

it("推理强度直接下拉选择，恢复默认强度不改变模型", async () => {
  const { props, user, trigger } = setup();
  await user.click(trigger);
  expect(screen.queryByRole("slider")).toBeNull();
  await user.click(screen.getByRole("combobox", { name: "选择强度" }));
  await user.click(screen.getByRole("option", { name: "默认" }));
  expect(props.onReasoning).toHaveBeenCalledWith("");
  expect(props.onModel).not.toHaveBeenCalled();
  expect(props.onDefaultModel).not.toHaveBeenCalled();
});

it("目录暂不可用仍能恢复默认模型，禁用时不可修改", async () => {
  const { props, view, user, trigger } = setup();
  view.rerender(
    <ExecutionPicker {...props} models={[]} reasoningOptions={[]} />,
  );
  await user.click(trigger);
  expect(screen.queryByRole("combobox", { name: "选择强度" })).toBeNull();
  await user.click(screen.getByRole("radio", { name: "默认模型" }));
  expect(props.onDefaultModel).toHaveBeenCalledWith(runtime, "system");
  view.rerender(<ExecutionPicker {...props} disabled />);
  expect(trigger).toBeDisabled();
  expect(screen.queryByRole("radio", { name: "默认模型" })).toBeNull();
});

it("聊天选择器不增加表单专用的默认模型选项", async () => {
  const { props, view, user, trigger } = setup();
  const onFast = vi.fn();
  view.rerender(
    <ExecutionPicker
      {...props}
      onDefaultModel={undefined}
      fastSupported
      onFast={onFast}
    />,
  );
  await user.click(trigger);
  expect(screen.queryByRole("radio", { name: "默认模型" })).toBeNull();
  await user.click(screen.getByRole("button", { name: /Fast/i }));
  expect(onFast).toHaveBeenCalledWith(true);
});
