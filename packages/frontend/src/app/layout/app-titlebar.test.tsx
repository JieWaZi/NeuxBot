import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { describe, expect, it } from "vitest";
import "@/shared/i18n";
import { TooltipProvider } from "@/shared/ui/tooltip";
import {
  AppNavigationHistoryControls,
  pageOwnsSceneHeader,
} from "./app-titlebar";

function Harness() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const onPageBack =
    pathname === "/settings/detail"
      ? () => navigate("/settings", { replace: true })
      : undefined;
  return (
    <TooltipProvider>
      <AppNavigationHistoryControls onPageBack={onPageBack} />
      <output>{pathname}</output>
      <button onClick={() => navigate("/chat/main/waker/two")}>另一伙伴</button>
      <button onClick={() => navigate("/usage")}>使用量</button>
      <button onClick={() => navigate("/resources", { replace: true })}>
        替换入口
      </button>
    </TooltipProvider>
  );
}
describe("应用页面历史", () => {
  it("后退和前进分别使用左右单折线图标", () => {
    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );
    const back = screen.getByRole("button", { name: "后退" });
    const forward = screen.getByRole("button", { name: "前进" });
    expect(back.querySelector(".lucide-chevron-left")).toBeInTheDocument();
    expect(forward.querySelector(".lucide-chevron-right")).toBeInTheDocument();
  });

  it("跳过同地址重复记录，并以前进恢复替换后的页面", async () => {
    render(
      <MemoryRouter initialEntries={["/chat/main/waker/one"]}>
        <Harness />
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    expect(screen.getByRole("button", { name: "后退" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "另一伙伴" }));
    await user.click(screen.getByRole("button", { name: "另一伙伴" }));
    await user.click(screen.getByRole("button", { name: "使用量" }));
    await user.click(screen.getByRole("button", { name: "替换入口" }));
    await user.click(screen.getByRole("button", { name: "后退" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "/chat/main/waker/two",
    );
    await user.click(screen.getByRole("button", { name: "后退" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "/chat/main/waker/one",
    );
    await user.click(screen.getByRole("button", { name: "前进" }));
    await user.click(screen.getByRole("button", { name: "前进" }));
    expect(screen.getByRole("status")).toHaveTextContent("/resources");
  });
  it("直接进入设置详情时可退回父级", async () => {
    render(
      <MemoryRouter initialEntries={["/settings/detail"]}>
        <Harness />
      </MemoryRouter>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole("button", { name: "后退" }));
    expect(screen.getByRole("status")).toHaveTextContent("/settings");
    expect(screen.getByRole("button", { name: "后退" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "前进" })).toBeDisabled();
  });
});

it("资源列表与详情由页面提供顶部类别或实体路径", () => {
  expect(pageOwnsSceneHeader("/resources")).toBe(true);
  expect(pageOwnsSceneHeader("/resources/skills/skill-1")).toBe(true);
  expect(pageOwnsSceneHeader("/resources/plugins/plugin-1")).toBe(true);
});
