import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { MemoryRouter } from "react-router-dom";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { client } from "@/shared/api/generated/client.gen";
import type {
  GetChannelResponse,
  UpdateChannelSettingsData,
} from "@/shared/api/generated/types.gen";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { TeamConversationSettings } from "./team-conversation-settings";
import "@/shared/i18n";

const base = "http://127.0.0.1:8080";
const teamId = "design-team";
const memoryPath = `${base}/api/v1/memory/teams/${teamId}/memories`;
const server = setupServer();
beforeAll(() => {
  client.setConfig({ baseUrl: base });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderTeamSettings() {
  const queries = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queries}>
      <MemoryRouter>
        <TooltipProvider>
          <TeamConversationSettings
            active
            busy={false}
            subject={{ subjectType: "team", subjectId: teamId }}
            history={{ version: 4, hasHistory: true }}
          />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

it("从成员行改设负责人并在确认后移除成员", async () => {
  const user = userEvent.setup();
  let leadWakerId = "lead";
  const memberConfig = {
    runtimeId: "codex",
    permissionLevel: "full-access",
    accountId: "selected-account",
    model: "selected-model",
    reasoning: "high",
    fast: true,
  } as const;
  let members: NonNullable<GetChannelResponse["members"]> = [
    { ...memberConfig, waker: { id: "lead", name: "负责人甲" } },
    { ...memberConfig, waker: { id: "member", name: "成员乙" } },
    { ...memberConfig, waker: { id: "third", name: "成员丙" } },
  ];
  const changes: UpdateChannelSettingsData["body"][] = [];
  server.use(
    http.get(`${base}/api/v1/channels/${teamId}`, () =>
      HttpResponse.json({
        channel: { id: teamId, name: "设计团队", leadWakerId },
        members,
      }),
    ),
    http.get(memoryPath, () => HttpResponse.json({ resources: [] })),
    http.get(`${base}/api/v1/automatic-tasks`, () =>
      HttpResponse.json({ resources: [] }),
    ),
    http.patch(
      `${base}/api/v1/channels/${teamId}/settings`,
      async ({ request }) => {
        const body =
          (await request.json()) as UpdateChannelSettingsData["body"];
        changes.push(body);
        const membership = body.membership;
        if (!membership) return new HttpResponse(null, { status: 400 });
        leadWakerId = membership.leadWakerId;
        members = members.filter(({ waker }) =>
          membership.members.some(({ wakerId }) => wakerId === waker?.id),
        );
        return HttpResponse.json({ success: true });
      },
    ),
  );
  renderTeamSettings();

  const originalLead = await screen.findByRole("heading", { name: "负责人甲" });
  expect(
    screen.getByRole("img", { name: "团队负责人" }).closest("section"),
  ).toBe(originalLead.closest("section"));
  const remove = screen.getByRole("button", { name: "移除负责人甲" });
  expect(remove).toHaveAttribute("aria-disabled", "true");

  const promote = screen.getByRole("button", {
    name: "将成员乙设为团队负责人",
  });
  promote.focus();
  await user.keyboard("{Enter}");
  await waitFor(() =>
    expect(
      screen.getByRole("img", { name: "团队负责人" }).closest("section"),
    ).toBe(screen.getByRole("heading", { name: "成员乙" }).closest("section")),
  );
  expect(changes[0]).toEqual({
    membership: {
      leadWakerId: "member",
      members: ["lead", "member", "third"].map((wakerId) => ({
        wakerId,
        ...memberConfig,
      })),
    },
  });

  await user.click(remove);
  const dialog = await screen.findByRole("dialog", { name: "移除团队成员？" });
  await user.click(within(dialog).getByRole("button", { name: "取消" }));
  expect(changes).toHaveLength(1);
  expect(originalLead).toBeVisible();
  await user.click(remove);
  await user.click(screen.getByRole("button", { name: "确认移除" }));
  await waitFor(() => expect(originalLead).not.toBeInTheDocument());
  expect(changes[1]?.membership).toEqual({
    leadWakerId: "member",
    members: ["member", "third"].map((wakerId) => ({
      wakerId,
      ...memberConfig,
    })),
  });
  expect(screen.getByRole("button", { name: "移除成员丙" })).toHaveAttribute(
    "aria-disabled",
    "true",
  );
});

it("shows the team identity and creates a memory through the team's settings", async () => {
  const records: { id: string; content: string }[] = [];
  const changes: unknown[] = [];
  let projectSelected = false;
  let taskEnabled = true;
  server.use(
    http.get(`${base}/api/v1/channels/${teamId}`, () =>
      HttpResponse.json({
        channel: { id: teamId, name: "设计团队", leadWakerId: "lead" },
        members: [
          { waker: { id: "lead", name: "负责人甲" } },
          { waker: { id: "member", name: "成员乙" } },
        ],
      }),
    ),
    http.patch(
      `${base}/api/v1/channels/${teamId}/settings`,
      async ({ request }) => {
        changes.push(await request.json());
        return HttpResponse.json({ success: true });
      },
    ),
    http.get(`${base}/api/v1/projects`, ({ request }) => {
      const params = new URL(request.url).searchParams;
      expect(params.get("selectionTeamId")).toBe(teamId);
      const resources =
        params.get("selectedOnly") === "true" && !projectSelected
          ? []
          : [
              {
                id: "reviews",
                name: "评审库",
                available: true,
                selected: projectSelected,
              },
            ];
      return HttpResponse.json({ resources, totalSize: resources.length });
    }),
    http.put(
      `${base}/api/v1/projects/reviews/team-selections/${teamId}`,
      async ({ request }) => {
        expect(await request.json()).toEqual({ selected: true });
        projectSelected = true;
        return HttpResponse.json({ success: true });
      },
    ),
    http.get(`${base}/api/v1/automatic-tasks`, ({ request }) => {
      expect(new URL(request.url).searchParams.get("channelId")).toBe(teamId);
      return HttpResponse.json({
        resources: [
          {
            id: "review",
            name: "团队评审提醒",
            wakerId: "lead",
            channelId: teamId,
            trigger: "api",
            revision: 2,
            enabled: taskEnabled,
          },
        ],
        totalSize: 1,
      });
    }),
    http.put(
      `${base}/api/v1/wakers/lead/automatic-tasks/review/enabled`,
      async ({ request }) => {
        expect(await request.json()).toEqual({ revision: 2, enabled: false });
        taskEnabled = false;
        return HttpResponse.json({ success: true });
      },
    ),
    http.get(memoryPath, ({ request }) => {
      const resources =
        new URL(request.url).searchParams.get("core") === "true" ? [] : records;
      return HttpResponse.json({ resources, totalSize: resources.length });
    }),
    http.post(memoryPath, async ({ request }) => {
      const body = await request.json();
      if (
        !body ||
        typeof body !== "object" ||
        !("content" in body) ||
        typeof body.content !== "string"
      ) {
        return new HttpResponse(null, { status: 400 });
      }
      records.push({ id: "a1", content: body.content });
      return HttpResponse.json({ success: true });
    }),
  );
  const user = userEvent.setup();
  renderTeamSettings();
  expect(await screen.findByDisplayValue("设计团队")).toBeVisible();
  expect(screen.getByRole("img", { name: "团队成员" })).toBeVisible();
  expect(screen.getByText("成员乙")).toBeVisible();
  expect(screen.queryByRole("button", { name: "编辑团队" })).toBeNull();
  const name = screen.getByDisplayValue("设计团队");
  await user.clear(name);
  await user.type(name, "产品团队");
  await user.type(screen.getByLabelText("简介"), "设计交付");
  await user.tab();
  await waitFor(() =>
    expect(changes.at(-1)).toEqual({
      identity: { name: "产品团队", description: "设计交付" },
    }),
  );
  expect(screen.queryByRole("button", { name: "开始" })).toBeNull();
  await user.click(screen.getByRole("button", { name: "高级" }));
  expect(screen.getByRole("button", { name: "开始" })).toBeVisible();
  await user.click(screen.getByRole("button", { name: "后退" }));

  await user.click(screen.getByRole("button", { name: "项目" }));
  await user.click(await screen.findByRole("button", { name: "选用已有项目" }));
  await user.click(await screen.findByRole("button", { name: "选用评审库" }));
  await waitFor(() => expect(projectSelected).toBe(true));
  await user.click(screen.getByRole("button", { name: "后退" }));
  expect(await screen.findByText("评审库")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "后退" }));
  await user.click(screen.getByRole("button", { name: /自动任务/ }));
  const toggle = await screen.findByRole("switch", {
    name: "启停 团队评审提醒",
  });
  expect(toggle).toBeChecked();
  await user.click(toggle);
  await waitFor(() => expect(toggle).not.toBeChecked());
  expect(screen.queryByRole("link", { name: /自动任务/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "后退" }));
  await user.click(screen.getByRole("button", { name: /记忆/ }));
  await user.click(screen.getByRole("button", { name: "新建记忆" }));
  await user.type(
    screen.getByLabelText("记忆内容"),
    "团队周报使用统一日期格式",
  );
  await user.click(screen.getByRole("button", { name: "保存" }));
  expect(await screen.findByText("团队周报使用统一日期格式")).toBeVisible();
  await user.click(screen.getByRole("button", { name: "后退" }));
  await waitFor(() => expect(screen.getByText("已保存 1 条")).toBeVisible());
}, 30_000);
