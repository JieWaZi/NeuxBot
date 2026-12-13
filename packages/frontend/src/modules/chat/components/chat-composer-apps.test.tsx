import { ChatComposer } from "#affectui/chat-composer-clean";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { expect, it, vi } from "vitest";

import "@/shared/i18n";
import { ChatComposerApps } from "./chat-composer-apps";

function CurrentResource() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}

it.each([
  ["管理插件", "plugins"],
  ["管理连接器", "connectors"],
])("没有候选时仍可从连接应用进入%s，不创建虚假选项", async (name, category) => {
  const user = userEvent.setup();
  const onPick = vi.fn();
  render(
    <MemoryRouter>
      <ChatComposer
        label="聊天"
        foot={
          <ChatComposerApps
            plugins={[]}
            connectors={[]}
            selectedPluginIds={[]}
            selectedConnectorIds={[]}
            onPick={onPick}
          />
        }
      >
        <input />
      </ChatComposer>
      <CurrentResource />
    </MemoryRouter>,
  );
  const trigger = screen.getByRole("button", { name: "连接应用" });
  expect(trigger.querySelector(".ui-ccc__logo")).toBeNull();
  await user.click(trigger);
  expect(screen.queryByRole("menuitemcheckbox")).toBeNull();
  await user.click(screen.getByRole("menuitem", { name }));
  expect(screen.getByText(`/resources?category=${category}`)).toBeVisible();
  expect(onPick).not.toHaveBeenCalled();
});

it("连接应用显示前三个真实图标，键盘可选择末项或退出，禁用时不能操作", async () => {
  const user = userEvent.setup();
  const onPick = vi.fn();
  const view = (disabled = false) => (
    <ChatComposer
      label="聊天"
      foot={
        <ChatComposerApps
          plugins={["a", "b", "c", "d"].map((id) => ({
            id,
            name: id,
            icon: `/icons/${id}.svg`,
            description: "",
          }))}
          connectors={[{ id: "a", name: "最后一项", description: "" }]}
          selectedPluginIds={["b"]}
          selectedConnectorIds={[]}
          disabled={disabled}
          onPick={onPick}
        />
      }
    >
      <input />
    </ChatComposer>
  );
  const { rerender } = render(view());
  const trigger = screen.getByRole("button", { name: "连接应用" });
  const logos = Array.from(
    trigger.querySelectorAll(".ui-ccc__logo img"),
    (image) => image.getAttribute("src"),
  );
  expect(logos).toEqual(["/icons/a.svg", "/icons/b.svg", "/icons/c.svg"]);
  trigger.focus();
  await user.keyboard("{ArrowDown}");
  expect(screen.getByRole("menu", { name: "连接应用" })).toHaveFocus();
  expect(screen.getByRole("menuitemcheckbox", { name: "b" })).toBeChecked();
  await user.keyboard("{Escape}");
  expect(trigger).toHaveFocus();
  expect(onPick).not.toHaveBeenCalled();
  await user.keyboard("{Enter}{End}{Enter}");
  expect(onPick).toHaveBeenCalledExactlyOnceWith({
    type: "connector",
    id: "a",
  });
  rerender(view(true));
  expect(trigger).toBeDisabled();
  await user.click(trigger);
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});
