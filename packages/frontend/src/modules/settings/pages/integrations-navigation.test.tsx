import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { expect, it, vi, beforeAll, afterAll, afterEach } from "vitest";
import { SettingsScene } from "./settings-scene";
import { integrationTabOf, settingsSectionOf } from "../settings-navigation";
import "@/shared/i18n";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { client } from "@/shared/api/generated/client.gen";
import { integrationServiceOptions } from "@/shared/api/integration-service";
const origin = "http://integrations-navigation.test";
const server = setupServer(
  http.get(`${origin}/api/v1/integrations/service`, () =>
    HttpResponse.json({ enabled: false, mcpEnabled: false, available: false }),
  ),
  http.get(`${origin}/api/v1/integrations/keys`, () =>
    HttpResponse.json({ resources: [], totalSize: 0 }),
  ),
);
beforeAll(() => {
  client.setConfig({ baseUrl: origin });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

vi.mock("@/shared/theme", () => ({
  useTheme: () => ({ mode: "system", setMode: vi.fn() }),
}));

function Harness() {
  const location = useLocation();
  const navigate = useNavigate();
  const section =
    integrationTabOf(
      location.pathname,
      new URLSearchParams(location.search),
    ) !== "im"
      ? "services"
      : settingsSectionOf(location.pathname.split("/").at(-1));
  return (
    <>
      <SettingsScene
        section={section}
        imIntegrationContent={<p>IM 平台内容</p>}
      />
      <output aria-label="地址">
        {location.pathname}
        {location.search}
      </output>
      <button onClick={() => navigate("/settings/services?keep=value")}>
        前往服务
      </button>
      <button onClick={() => navigate(-1)}>浏览器后退</button>
    </>
  );
}
it("消息接入与服务分开读取，服务共用订阅并同步面包屑及浏览器后退", async () => {
  const user = userEvent.setup();
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 10_000 } },
  });
  const serviceObservers = () =>
    queryClient
      .getQueryCache()
      .find({ queryKey: integrationServiceOptions().queryKey })
      ?.getObserversCount();
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={["/settings/integrations?keep=value"]}>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  expect(
    screen.getByRole("navigation", { name: "设置 Scene" }),
  ).toHaveTextContent("消息接入");
  expect(await screen.findByText("IM 平台内容")).toBeVisible();
  expect(serviceObservers()).toBeUndefined();
  await user.click(screen.getByRole("button", { name: "前往服务" }));
  expect(
    await screen.findByRole(
      "button",
      { name: "编辑连接配置" },
      { timeout: 10000 },
    ),
  ).toBeVisible();
  expect(
    await screen.findByRole("switch", { name: "启用 MCP" }),
  ).toBeDisabled();
  expect(screen.queryByText("IM 平台内容")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "创建 API Key" })).toBeVisible();
  expect(screen.queryByRole("radiogroup")).not.toBeInTheDocument();
  await waitFor(() => expect(serviceObservers()).toBe(1));
  expect(
    screen.getByRole("heading", { name: "API 与 MCP", level: 1 }),
  ).toBeVisible();
  for (const name of ["API 服务", "MCP 服务"]) {
    expect(screen.getByRole("heading", { name })).toBeVisible();
    expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
  }
  expect(
    screen.getByRole("navigation", { name: "设置 Scene" }),
  ).toHaveTextContent("API 与 MCP");
  expect(
    screen.queryByRole("link", { name: "API 与 MCP" }),
  ).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "配置 API 服务" }));
  const toggle = screen.getByRole("switch", { name: "启用 API 服务" });
  await waitFor(() => expect(toggle).toHaveFocus());
  const port = screen.getByLabelText("端口");
  await user.type(port, "8431");
  await user.click(screen.getByRole("button", { name: "配置 API 服务" }));
  await waitFor(() => expect(toggle).toHaveFocus());
  expect(port).toHaveValue(8431);
  await user.click(screen.getByRole("button", { name: "取消" }));
  expect(screen.getByRole("status", { name: "地址" })).toHaveTextContent(
    "/settings/services?keep=value",
  );
  await user.click(screen.getByRole("button", { name: "浏览器后退" }));
  expect(await screen.findByText("IM 平台内容")).toBeVisible();
  await waitFor(() => expect(serviceObservers()).toBe(0));
});

it.each([
  ["integrations?tab=api&", "api"],
  ["integrations?tab=mcp&", "mcp"],
  ["integration-api?", "api"],
  ["integration-mcp?", "mcp"],
  ["services?tab=mcp&", "mcp"],
])(
  "%s 旧链接定位服务分组且保留分页条件，不重复展示详情",
  async (path, group) => {
    const previous = HTMLElement.prototype.scrollIntoView;
    const scrolled: string[] = [];
    HTMLElement.prototype.scrollIntoView = function () {
      if (this.dataset.service) scrolled.push(this.dataset.service);
    };
    try {
      render(
        <QueryClientProvider
          client={
            new QueryClient({ defaultOptions: { queries: { retry: false } } })
          }
        >
          <MemoryRouter
            initialEntries={[
              `/settings/${path}detail=service&keep=value&keysPage=2`,
            ]}
          >
            <Harness />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      await screen.findByRole(
        "button",
        { name: "编辑连接配置" },
        { timeout: 10000 },
      );
      await waitFor(() => expect(scrolled).toEqual([group]));
      expect(
        screen.getByRole("heading", { name: "API 与 MCP", level: 1 }),
      ).toBeVisible();
      expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
      expect(screen.getByRole("status", { name: "地址" })).toHaveTextContent(
        "keep=value&keysPage=2",
      );
      for (const name of ["API 服务", "MCP 服务"])
        expect(screen.getByRole("heading", { name })).toBeVisible();
      expect(screen.queryByText("IM 平台内容")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("button", { name: "返回 API 与 MCP" }),
      ).not.toBeInTheDocument();
    } finally {
      if (previous) HTMLElement.prototype.scrollIntoView = previous;
      else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    }
  },
);

it.each(["weixin", "feishu", "wecom"])(
  "平台 %s 深链仍显示消息接入总览",
  async (platform) => {
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <MemoryRouter
          initialEntries={[
            `/settings/integrations?tab=im&platform=${platform}`,
          ]}
        >
          <Harness />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(
      await screen.findByRole("navigation", { name: "设置 Scene" }),
    ).toHaveTextContent(/^消息接入$/);
    expect(
      screen.queryByRole("link", { name: "消息接入" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "消息接入", level: 1 }),
    ).toBeVisible();
    expect(
      screen.queryByRole("heading", { name: "API" }),
    ).not.toBeInTheDocument();
  },
);

it("服务总览的 API 和 MCP 依次写入，共用更新后的访问地址", async () => {
  const user = userEvent.setup();
  let port = 8431;
  let finish: () => void = () => undefined;
  const saveGate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  server.use(
    http.get(`${origin}/api/v1/integrations/service`, () =>
      HttpResponse.json({
        enabled: true,
        mcpEnabled: true,
        available: true,
        ip: "127.0.0.1",
        port,
        publicBaseUrl: `http://127.0.0.1:${port}/api/v1`,
      }),
    ),
    http.put(`${origin}/api/v1/integrations/service`, async ({ request }) => {
      const body = (await request.json()) as { port: number };
      port = body.port;
      await saveGate;
      return HttpResponse.json({});
    }),
  );
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <MemoryRouter initialEntries={["/settings/services"]}>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const mcp = await screen.findByRole("switch", { name: "启用 MCP" });
  await waitFor(() => expect(mcp).toBeEnabled());
  expect(screen.getByLabelText("连接地址")).toHaveValue(
    "http://127.0.0.1:8431/mcp",
  );
  await user.click(screen.getByRole("button", { name: "编辑连接配置" }));
  const input = screen.getByLabelText("端口");
  await user.clear(input);
  await user.type(input, "18431");
  await user.click(screen.getByRole("button", { name: "保存" }));
  try {
    await waitFor(() => expect(mcp).toBeDisabled());
    expect(screen.getByLabelText("连接地址")).toHaveValue(
      "http://127.0.0.1:8431/mcp",
    );
  } finally {
    finish();
  }
  await waitFor(() => expect(mcp).toBeEnabled());
  expect(screen.getByLabelText("连接地址")).toHaveValue(
    "http://127.0.0.1:18431/mcp",
  );
  expect(screen.getByText("http://127.0.0.1:18431/api/v1")).toBeVisible();
});
