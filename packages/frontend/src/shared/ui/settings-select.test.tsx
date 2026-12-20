import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Globe } from "lucide-react";
import { expect, it, vi } from "vitest";
import sharedStyles from "@/shared/styles/index.css?raw";
import selectStyles from "../../../vendor/affectui/select-clean.css?raw";
import { SettingsSelect } from "./settings-select";

it("设置样式随应用载入，图标、值与箭头保持同行，浮层选项水平排列", async () => {
  const user = userEvent.setup();
  expect(sharedStyles).toContain("affectui/select-clean.css");
  render(
    <>
      <style>{selectStyles}</style>
      <SettingsSelect
        aria-label="语言"
        value="zh"
        options={[
          { value: "zh", label: "简体中文", icon: <Globe aria-hidden /> },
        ]}
      />
    </>,
  );
  const trigger = screen.getByRole("combobox", { name: "语言" });
  expect(trigger.children).toHaveLength(3);
  expect(trigger).toHaveStyle({
    display: "flex",
    alignItems: "center",
    width: "100%",
  });
  expect(trigger.querySelector(".lucide-chevron-down")).toBeInTheDocument();
  Object.defineProperty(trigger, "currentCSSZoom", { value: 1.25 });
  vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue(
    new DOMRect(125, 50, 250, 40),
  );
  await user.click(trigger);
  expect(screen.getByRole("listbox")).toHaveStyle({
    position: "fixed",
    left: "100px",
    top: "76px",
    width: "200px",
  });
  const option = screen.getByRole("option", { name: "简体中文" });
  expect(option).toHaveStyle({ display: "flex", alignItems: "center" });
  expect(option.querySelector(".lucide-check")).toBeInTheDocument();
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(trigger).toHaveFocus();
});

it("账号或模型加载改变排序后，回车仍确认当前值，不意外清空已保存的设置", async () => {
  const user = userEvent.setup();
  const onChange = vi.fn();
  const props = { value: "saved", onChange, "aria-label": "模型" };
  const follow = { value: "default", label: "跟随智能体" };
  const saved = { value: "saved", label: "已选模型" };
  const view = render(
    <SettingsSelect
      {...props}
      options={[follow, { ...saved, disabled: true }]}
    />,
  );
  const trigger = screen.getByRole("combobox", { name: "模型" });
  trigger.focus();
  await user.keyboard("{Enter}{Enter}");
  expect(onChange).not.toHaveBeenCalled();
  expect(trigger).toHaveAttribute("aria-expanded", "true");
  view.rerender(
    <SettingsSelect
      {...props}
      options={[follow, { value: "other", label: "其他模型" }, saved]}
    />,
  );
  const selected = screen.getByRole("option", { name: "已选模型" });
  expect(trigger).toHaveAttribute("aria-activedescendant", selected.id);
  await user.keyboard("{Enter}");
  expect(onChange).not.toHaveBeenCalled();
  expect(trigger).toHaveAttribute("aria-expanded", "false");
  await user.keyboard("{Enter}{ArrowUp}{Enter}");
  expect(onChange).toHaveBeenCalledWith(
    "other",
    expect.objectContaining({ label: "其他模型" }),
  );
});
