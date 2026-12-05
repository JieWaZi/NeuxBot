import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { expect, it } from "vitest";
import { TeamThreadPage } from "./team-thread-page";

it.each(["/teams/team-1", "/teams/team-1/threads/old-thread"])(
  "旧团队地址 %s 直接进入正式主会话",
  async (href) => {
    render(
      <MemoryRouter initialEntries={[href]}>
        <Routes>
          <Route path="/teams/:channelId/*" element={<TeamThreadPage />} />
          <Route path="/chat/main/team/team-1" element={<h1>团队主会话</h1>} />
        </Routes>
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole("heading", { name: "团队主会话" }),
    ).toBeVisible();
  },
);
