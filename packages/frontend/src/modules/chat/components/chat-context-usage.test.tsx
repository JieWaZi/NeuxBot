import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it } from "vitest";

import "@/shared/i18n";
import { OrdinaryConversationContext } from "../ordinary-conversation/context";
import { ChatContextUsage } from "./chat-context-usage";

function usage(contextUsedTokens?: number, contextWindowTokens?: number) {
  return (
    <OrdinaryConversationContext value={{}}>
      <ChatContextUsage metrics={{ contextUsedTokens, contextWindowTokens }} />
    </OrdinaryConversationContext>
  );
}

const trigger = () => screen.getByRole("button", { name: "查看上下文占用" });

it("普通会话由原环形按钮打开真实上下文窗口，只展示一项不可更改的已用量", async () => {
  const user = userEvent.setup();
  const { rerender } = render(usage(17_400, 200_000));
  expect(trigger().querySelectorAll("circle")).toHaveLength(2);
  trigger().focus();
  await user.keyboard("{Enter}");
  const panel = await screen.findByRole("group", { name: "上下文窗口" });
  expect(panel.closest('[role="dialog"]')).not.toBeNull();
  expect(panel).toHaveClass("ui-cwc");
  expect(panel.querySelectorAll(".ui-cwc__cell")).toHaveLength(216);
  expect(panel.querySelectorAll(".ui-cwc__cell:not([data-free])")).toHaveLength(
    19,
  );
  expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
  expect(within(panel).queryByRole("button")).toBeNull();
  expect(within(panel).getByTitle("17,400 Token")).toHaveTextContent("17.4K");
  expect(panel).toHaveTextContent("已用 17,400 / 200,000 Token，占比 9%");
  expect(panel).toHaveTextContent("剩余 182.6K Token");
  await user.hover(within(panel).getByRole("listitem"));
  expect(panel).toHaveTextContent("占窗口的 8.7%");
  expect(panel.querySelector(".ui-cwc__field")).toHaveAttribute("data-hot");
  await user.unhover(within(panel).getByRole("listitem"));

  rerender(usage(160_000, 200_000));
  expect(panel).toHaveAttribute("data-level", "warn");
  expect(panel).toHaveTextContent("剩余 40K Token");
  await waitFor(() =>
    expect(panel.querySelector(".ui-cwc__pill")).toHaveTextContent("80%"),
  );
  await user.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: "上下文窗口" })).toBeNull();
  expect(trigger()).toHaveFocus();
});

it("缺少数据或值无效时不伪造用量，明确的 0 和超限值按实际值展示", async () => {
  const { rerender } = render(usage(undefined, 1000));
  for (const missing of [
    usage(undefined, 1000),
    usage(5),
    usage(5, 0),
    usage(-1, 1000),
    usage(NaN, 1000),
    usage(1, Infinity),
  ]) {
    rerender(missing);
    expect(screen.queryByRole("button")).toBeNull();
  }
  rerender(usage(0, 1000));
  fireEvent.click(trigger());
  const panel = await screen.findByRole("group", { name: "上下文窗口" });
  expect(panel).toHaveTextContent("已用 0 / 1,000 Token，占比 0%");
  expect(panel.querySelectorAll("[data-free]")).toHaveLength(216);
  rerender(usage(970, 1000));
  expect(panel).toHaveAttribute("data-level", "full");
  expect(panel).toHaveTextContent("剩余 30 Token");
  rerender(usage(1000, 1000));
  expect(panel).toHaveTextContent("上下文窗口已满");
  rerender(usage(1012, 1000));
  expect(panel).toHaveTextContent("超出上限 12 Token");
  expect(panel.querySelectorAll("[data-free]")).toHaveLength(0);
});

it("主会话继续使用原上下文下拉菜单", async () => {
  const user = userEvent.setup();
  render(
    <ChatContextUsage
      metrics={{ contextUsedTokens: 500, contextWindowTokens: 1000 }}
    />,
  );
  await user.click(trigger());
  const menu = await screen.findByRole("menu");
  expect(menu).toHaveTextContent("上下文占用");
  expect(menu).toHaveTextContent("500 / 1k");
  expect(menu).toHaveTextContent("50%");
  expect(menu.querySelector(".ui-cwc")).toBeNull();
});
