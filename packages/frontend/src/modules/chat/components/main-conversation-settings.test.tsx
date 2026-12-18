import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { beforeEach, expect, it, vi } from "vitest";
import type * as TeamModule from "@/modules/team";
import type * as GeneratedQueries from "@/shared/api/generated/@tanstack/react-query.gen";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { MainConversationSettingsContent } from "./main-conversation-settings";
import "./team-conversation-settings";

const { readPartner, readTeam } = vi.hoisted(() => ({
  readPartner: vi.fn(async () => ({ id: "pip", name: "Pip" })),
  readTeam: vi.fn(async () => ({
    channel: { id: "crew", name: "Crew", leadWakerId: "pip" },
    members: [
      { waker: { id: "pip", name: "Pip" } },
      { waker: { id: "kit", name: "Kit" } },
    ],
  })),
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock(
  "@/shared/api/generated/@tanstack/react-query.gen",
  async (original) => ({
    ...(await original<typeof GeneratedQueries>()),
    getWakerOptions: () => ({ queryKey: ["partner"], queryFn: readPartner }),
  }),
);
vi.mock("@/modules/waker", () => ({
  WakerDefaultModelAction: ({ disabled }: { disabled?: boolean }) => (
    <button disabled={disabled}>Default model</button>
  ),
  WakerIdentityForm: ({ waker }: { waker: { name: string } }) => (
    <input aria-label="Partner name" defaultValue={waker.name} />
  ),
  WakerProfileSection: ({ onBack }: { onBack: () => void }) => (
    <>
      <button type="button" onClick={onBack}>
        titlebar.back
      </button>
      <p>Editable instructions</p>
    </>
  ),
}));
vi.mock("@/modules/team", async (original) => ({
  ...(await original<typeof TeamModule>()),
  TeamFormDialog: () => <p>Team editor</p>,
  getChannelOptions: () => ({ queryKey: ["team"], queryFn: readTeam }),
}));
vi.mock("@/shared/ui/avatar", () => ({ StaticAvatar: () => null }));

function renderSettings(content: ReactNode) {
  const client = new QueryClient();
  const renderContent = (children: ReactNode) => (
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <TooltipProvider>{children}</TooltipProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
  const view = render(renderContent(content));
  return {
    rerender: (children: ReactNode) => view.rerender(renderContent(children)),
  };
}

beforeEach(() => {
  readPartner.mockClear();
  readTeam.mockClear();
});

it("opens instructions inside the partner pane and preserves the identity draft", async () => {
  const user = userEvent.setup();
  renderSettings(
    <MainConversationSettingsContent
      subject={{ subjectType: "waker", subjectId: "pip" }}
      active
    />,
  );
  const settings = screen.getByRole("region", { name: "partnerSettings" });
  const name = await within(settings).findByRole("textbox", {
    name: "Partner name",
  });
  expect(name).toHaveValue("Pip");
  await user.type(name, " draft");
  const instructions = within(settings).getByRole("button", {
    name: "profile.title",
  });
  const resourceRows = [
    "partnerNavigation.sections.memory",
    "partnerNavigation.sections.projects",
    "partnerNavigation.sections.resources",
    "title",
  ].map((name) => within(settings).getByRole("button", { name }));
  for (const row of [instructions, ...resourceRows]) {
    expect(row).toHaveClass("min-h-row-default", "px-3", "py-2");
    expect(row).not.toHaveClass("min-h-row-detail");
  }
  await user.click(instructions);
  expect(
    within(settings).getByText("Editable instructions"),
  ).toBeInTheDocument();
  expect(within(settings).queryByRole("textbox")).toBeNull();
  await user.click(
    within(settings).getByRole("button", { name: "titlebar.back" }),
  );
  expect(within(settings).getByRole("textbox")).toBe(name);
  expect(name).toHaveValue("Pip draft");
  await waitFor(() => expect(instructions).toHaveFocus());
  expect(
    within(settings).getByRole("button", {
      name: "partnerNavigation.sections.memory",
    }),
  ).toBeVisible();
});

it("waits until the settings pane is active before loading the partner", async () => {
  const subject = { subjectType: "waker", subjectId: "pip" } as const;
  const { rerender } = renderSettings(
    <MainConversationSettingsContent subject={subject} active={false} />,
  );
  expect(readPartner).not.toHaveBeenCalled();
  rerender(<MainConversationSettingsContent subject={subject} active />);
  expect(
    await screen.findByRole("textbox", { name: "Partner name" }),
  ).toHaveValue("Pip");
  expect(readPartner).toHaveBeenCalledOnce();
});

it("shows the team's real members and opens the existing team editor", async () => {
  const user = userEvent.setup();
  renderSettings(
    <MainConversationSettingsContent
      subject={{ subjectType: "team", subjectId: "crew" }}
      active
    />,
  );
  const settings = screen.getByRole("region", { name: "teamSettings" });
  expect(
    await within(settings).findByDisplayValue("Crew", undefined, {
      timeout: 5000,
    }),
  ).toBeInTheDocument();
  expect(
    within(settings).getByRole("heading", { name: "Pip" }),
  ).toBeInTheDocument();
  expect(
    within(settings).getByRole("heading", { name: "Kit" }),
  ).toBeInTheDocument();
  expect(
    within(settings).getAllByRole("img", { name: "form.lead" }),
  ).toHaveLength(1);
  await user.click(
    within(settings).getByRole("button", {
      name: "chat:teamSettingsAddMember",
    }),
  );
  expect(within(settings).getByText("Team editor")).toBeInTheDocument();
});
