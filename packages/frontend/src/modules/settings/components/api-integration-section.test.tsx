import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { delay, http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { client } from "@/shared/api/generated/client.gen";
import { SettingsLayout } from "@/shared/ui/settings-layout";
import {
  integrationServiceOptions,
  integrationServiceQueryKey,
} from "@/shared/api/integration-service";
import { apiKeysOptions } from "../api/integration-queries";
import { APIIntegrationSection } from "./api-integration-section";
const origin = "http://integration-scene.test";
const server = setupServer(
  http.get(`${origin}/api/v1/integrations/service`, () =>
    HttpResponse.json({
      enabled: true,
      mcpEnabled: false,
      available: true,
      ip: "127.0.0.1",
      port: 8431,
      publicBaseUrl: "https://example.test/proxy/api/v1",
    }),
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
function show() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <SettingsLayout value>
          <APIIntegrationSection />
        </SettingsLayout>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}
it("连接配置只读展示已保存地址，编辑入口不折叠主要配置", async () => {
  show();
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "创建 API Key" })).toBeVisible();
  expect(
    await screen.findByText("https://example.test/proxy/api/v1"),
  ).toBeVisible();
  const copy = screen.getByRole("button", { name: "复制访问地址" });
  expect(copy).toBeVisible();
  expect(copy).toHaveClass("size-control-sm");
  expect(screen.getByRole("button", { name: "编辑连接配置" })).toBeVisible();
  expect(screen.queryByRole("spinbutton")).not.toBeInTheDocument();
  expect(screen.getByText("127.0.0.1")).toBeVisible();
  expect(screen.getByText("8431")).toBeVisible();
  expect(
    screen.queryByRole("heading", { name: "API 文档" }),
  ).not.toBeInTheDocument();
  const inset = (await screen.findByText("尚未创建 API Key。")).closest(
    '[data-slot="settings-inset"]',
  );
  expect(inset).toHaveTextContent("为每个应用分配独立的密钥");
  expect(inset?.querySelector('[aria-hidden="true"]')).toHaveTextContent(/^$/);
  expect(screen.getAllByRole("button", { name: "创建 API Key" })).toHaveLength(
    1,
  );
});
it("密钥列表上一次为空，刷新失败时只显示错误和重试操作", async () => {
  const { queryClient } = show();
  await screen.findByText("尚未创建 API Key。");
  server.use(
    http.get(`${origin}/api/v1/integrations/keys`, () =>
      HttpResponse.json({ message: "unavailable" }, { status: 503 }),
    ),
  );
  await queryClient.refetchQueries({
    queryKey: apiKeysOptions(1, 10).queryKey,
  });
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(screen.queryByText("尚未创建 API Key。")).toBeNull();
  expect(document.querySelector('[data-kind="credential"]')).toBeNull();
  expect(screen.getByRole("button", { name: "重试" })).toBeEnabled();
});

it("只有本页为空时保留分页，不显示未创建密钥的说明", async () => {
  server.use(
    http.get(`${origin}/api/v1/integrations/keys`, () =>
      HttpResponse.json({ resources: [], totalSize: 12 }),
    ),
  );
  show();
  expect(await screen.findByText("当前页没有密钥。")).toBeVisible();
  expect(screen.queryByText("尚未创建 API Key。")).not.toBeInTheDocument();
  expect(screen.getByRole("navigation")).toBeVisible();
});

it("监听切换失败保留有效地址与草稿，并可就近重试", async () => {
  server.use(
    http.put(`${origin}/api/v1/integrations/service`, () =>
      HttpResponse.json({ message: "occupied" }, { status: 503 }),
    ),
  );
  const user = userEvent.setup();
  show();
  await user.click(await screen.findByRole("button", { name: "编辑连接配置" }));
  const port = screen.getByLabelText("端口");
  await user.clear(port);
  await user.type(port, "18431");
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(port).toHaveValue(18431);
  expect(screen.getByText("https://example.test/proxy/api/v1")).toBeVisible();
  expect(screen.getByRole("button", { name: "保存" })).toBeEnabled();
});

it("密钥只提供修改和删除，删除后列表移除该密钥", async () => {
  let deleted = false;
  server.use(
    http.get(`${origin}/api/v1/integrations/keys`, () =>
      HttpResponse.json({
        resources: deleted
          ? []
          : [
              {
                id: "key-a",
                name: "团队检索",
                displayPrefix: "sk-test",
                enabled: true,
                revision: 3,
                grants: [
                  {
                    resourceKind: "knowledge",
                    resourceIds: ["kb-a"],
                    capabilities: ["retrieve"],
                  },
                ],
              },
            ],
        totalSize: deleted ? 0 : 1,
      }),
    ),
    http.get(`${origin}/api/v1/integrations/resources`, () =>
      HttpResponse.json({
        resources: [{ id: "kb-a", name: "团队知识库" }],
        totalSize: 1,
      }),
    ),
    http.delete(
      `${origin}/api/v1/integrations/keys/key-a`,
      async ({ request }) => {
        expect(await request.json()).toEqual({ expectedRevision: 3 });
        deleted = true;
        return HttpResponse.json({});
      },
    ),
  );
  const user = userEvent.setup();
  show();
  expect(await screen.findByText("团队检索")).toBeVisible();
  expect(screen.queryByText("团队知识库")).not.toBeInTheDocument();
  expect(screen.getByRole("list", { name: "访问密钥" })).toBeVisible();
  const details = screen.getByRole("button", { name: "详情" });
  expect(details).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByText("有效")).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "修改" }),
  ).not.toBeInTheDocument();
  await user.click(details);
  expect(details).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("button", { name: "修改" })).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "启用" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "撤销" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "轮换" }),
  ).not.toBeInTheDocument();
  const remove = screen.getByRole("button", { name: "删除" });
  expect(remove).toHaveAttribute("data-variant", "destructive");
  expect(remove).toHaveAttribute("data-size", "sm");
  await user.click(remove);
  const approval = screen.getByRole("dialog", { name: "删除 API Key" });
  expect(approval).toHaveTextContent("立即失效");
  expect(within(approval).getByRole("button", { name: "取消" })).toHaveFocus();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(remove).toHaveFocus());
  expect(deleted).toBe(false);
  await user.keyboard("{Enter}");
  await user.click(screen.getByRole("button", { name: "取消" }));
  await waitFor(() => expect(remove).toHaveFocus());
  expect(deleted).toBe(false);
  await user.click(remove);
  await user.click(await screen.findByRole("button", { name: "确认删除" }));
  expect(await screen.findByText("尚未创建 API Key。")).toBeVisible();
  await waitFor(() =>
    expect(screen.getByRole("button", { name: "创建 API Key" })).toHaveFocus(),
  );
});

it("API 分组仅挂载 API 服务和密钥，不重复加载 MCP 配置", async () => {
  const read = vi.fn();
  server.use(
    http.get(`${origin}/api/v1/integrations/service`, () => {
      read();
      return HttpResponse.json({
        enabled: true,
        mcpEnabled: false,
        available: true,
      });
    }),
  );
  show();
  expect(await screen.findByText("尚未创建 API Key。")).toBeVisible();
  expect(
    screen.queryByRole("switch", { name: "启用 MCP" }),
  ).not.toBeInTheDocument();
  expect(read).toHaveBeenCalledOnce();
  expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
});

it("共享服务失败时只显示一次错误和重试，密钥区域仍正常显示", async () => {
  server.use(
    http.get(`${origin}/api/v1/integrations/service`, () =>
      HttpResponse.json({}, { status: 503 }),
    ),
  );
  show();
  expect(await screen.findByRole("alert")).toBeVisible();
  expect(await screen.findByText("尚未创建 API Key。")).toBeVisible();
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(screen.getAllByRole("button", { name: "重试" })).toHaveLength(1);
  expect(
    screen.queryByRole("switch", { name: "启用 MCP" }),
  ).not.toBeInTheDocument();
});

it("API 保存仅刷新共享设置，保留 MCP 偏好，关闭再开启父开关恢复配置", async () => {
  let apiEnabled = true;
  const settings = () => ({
    enabled: apiEnabled,
    mcpEnabled: true,
    available: apiEnabled,
    ip: "127.0.0.1",
    port: 8431,
    publicBaseUrl: "https://example.test/proxy/api/v1",
  });
  let refreshing = false;
  server.use(
    http.get(`${origin}/api/v1/integrations/service`, async () => {
      if (refreshing) await delay(50);
      return HttpResponse.json(settings());
    }),
    http.put(`${origin}/api/v1/integrations/service`, async ({ request }) => {
      const body = await request.json();
      expect(body).not.toHaveProperty("mcpEnabled");
      apiEnabled = !apiEnabled;
      refreshing = true;
      return HttpResponse.json({});
    }),
  );
  const user = userEvent.setup();
  const { queryClient } = show();
  await screen.findByText("https://example.test/proxy/api/v1");
  await user.click(screen.getByRole("button", { name: "编辑连接配置" }));
  await user.click(screen.getByRole("switch", { name: "启用 API 服务" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(
      queryClient.getQueryData(integrationServiceOptions().queryKey),
    ).toMatchObject({ enabled: false, mcpEnabled: true }),
  );
  expect(
    screen.queryByRole("switch", { name: "启用 MCP" }),
  ).not.toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "复制 MCP 配置" }),
  ).not.toBeInTheDocument();
  await screen.findByRole("button", { name: "编辑连接配置" });
  expect(
    queryClient
      .getQueryCache()
      .findAll({ queryKey: integrationServiceQueryKey() }),
  ).toHaveLength(1);
  await user.click(screen.getByRole("button", { name: "编辑连接配置" }));
  await user.click(screen.getByRole("switch", { name: "启用 API 服务" }));
  await user.click(screen.getByRole("button", { name: "保存" }));
  await waitFor(() =>
    expect(
      queryClient.getQueryData(integrationServiceOptions().queryKey),
    ).toMatchObject({ enabled: true, mcpEnabled: true }),
  );
  await screen.findByRole("button", { name: "编辑连接配置" });
  expect(
    screen.queryByRole("switch", { name: "启用 MCP" }),
  ).not.toBeInTheDocument();
});

it("密钥使用Card行保留撤销/到期/日期且10-30-50服务端分页仍写URL", async () => {
  const pages: string[] = [];
  server.use(
    http.get(`${origin}/api/v1/integrations/keys`, ({ request }) => {
      pages.push(new URL(request.url).search);
      return HttpResponse.json({
        resources: [
          {
            id: "key-old",
            name: "已撤销客户端",
            displayPrefix: "sk-old",
            revokedAt: 1730000000000,
            createdAt: 1720000000000,
            lastUsedAt: 1725000000000,
            expiresAt: 1735000000000,
            revision: 2,
          },
        ],
        totalSize: 61,
      });
    }),
  );
  const user = userEvent.setup();
  show();
  const name = await screen.findByText("已撤销客户端");
  const card = name.closest('[data-slot="settings-card"]');
  expect(card).not.toBeNull();
  expect(screen.queryByRole("table")).not.toBeInTheDocument();
  expect(within(card as HTMLElement).getByText("已撤销")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "详情" }));
  for (const label of ["创建时间", "最近使用", "失效时间"])
    expect(within(card as HTMLElement).getByText(label)).toBeVisible();
  expect(
    within(card as HTMLElement).queryByRole("button", { name: "修改" }),
  ).not.toBeInTheDocument();
  expect(within(card as HTMLElement).getByText("sk-old…")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "下一页" }));
  await waitFor(() =>
    expect(
      pages.some(
        (query) => query.includes("pageNum=2") && query.includes("pageSize=10"),
      ),
    ).toBe(true),
  );
  await user.click(screen.getByRole("button", { name: "每页条数" }));
  for (const size of [10, 30, 50])
    expect(
      screen.getByRole("menuitemradio", { name: `每页 ${size} 条` }),
    ).toBeVisible();
  await user.click(screen.getByRole("menuitemradio", { name: "每页 30 条" }));
  await waitFor(() =>
    expect(
      pages.some(
        (query) => query.includes("pageNum=1") && query.includes("pageSize=30"),
      ),
    ).toBe(true),
  );
});
