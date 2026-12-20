import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SettingsSelect } from "./settings-select";
import { describe, expect, it } from "vitest";

import { Dialog, DialogContent, DialogFooter } from "./dialog";
import { SettingsLayout } from "./settings-layout";

describe("DialogContent", () => {
  it("把说明放在标题栏下方，关闭按钮与标题对齐", () => {
    render(
      <Dialog open>
        <DialogContent
          size="sm"
          title="启用 YOLO 模式？"
          description="这会把全部已发现 CLI 的默认权限改为完全访问。之后需要先切回手动，才能分别调整权限。"
        >
          <DialogFooter>操作</DialogFooter>
        </DialogContent>
      </Dialog>,
    );

    const title = screen.getByText("启用 YOLO 模式？");
    const close = screen.getByRole("button", { name: "关闭" });
    const description = screen.getByText(/这会把全部已发现 CLI/);
    expect(close.querySelector("svg")).not.toHaveClass("lucide-x");
    expect(title.closest("header")).toContainElement(close);
    expect(title.closest("header")).not.toContainElement(description);
    expect(title.closest("header")).toHaveClass("items-start", "pt-5");
  });

  it("设置中的弹窗门户使用 Lucide 关闭图标", () => {
    render(
      <SettingsLayout value>
        <Dialog open>
          <DialogContent title="添加连接" description="扫码添加">
            <DialogFooter>操作</DialogFooter>
          </DialogContent>
        </Dialog>
      </SettingsLayout>,
    );
    const close = screen.getByRole("button", { name: "关闭" });
    expect(close.querySelector("svg")).toHaveClass("lucide-x");
  });

  it("设置表单先关闭选项列表，再按一次 Esc 才关闭弹窗", async () => {
    const user = userEvent.setup();
    render(
      <SettingsLayout value>
        <Dialog defaultOpen>
          <DialogContent title="账号配置" description="选择服务商">
            <SettingsSelect
              aria-label="服务商"
              options={[
                { value: "a", label: "服务 A" },
                { value: "b", label: "服务 B" },
              ]}
              value="a"
            />
          </DialogContent>
        </Dialog>
      </SettingsLayout>,
    );
    const field = screen.getByRole("combobox", { name: "服务商" });
    expect(field.querySelector("svg")).toHaveClass("lucide-chevron-down");
    await user.click(field);
    expect(
      screen.getByRole("option", { name: "服务 A" }).querySelector("svg"),
    ).toHaveClass("lucide-check");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(field).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("展示布局不显示关闭按钮，只保留可访问名称", () => {
    render(
      <Dialog open>
        <DialogContent layout="stage" title="伙伴卡片">
          卡片内容
        </DialogContent>
      </Dialog>,
    );

    expect(screen.getByRole("heading", { name: "伙伴卡片" })).toHaveClass(
      "sr-only",
    );
    expect(screen.getByRole("button", { name: "关闭" })).toHaveClass("sr-only");
    expect(screen.getByText("卡片内容")).toBeVisible();
  });
});
