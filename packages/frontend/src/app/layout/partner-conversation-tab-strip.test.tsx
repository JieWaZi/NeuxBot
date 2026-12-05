import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { Waker } from "@/modules/waker";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { PartnerConversationTabStrip } from "./partner-conversation-tab-strip";

it("固定主会话页签在伙伴资料就绪前保留空的头像槽", () => {
  const client = new QueryClient();
  const tree = (partner?: Waker) => (
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <PartnerConversationTabStrip
          ariaLabel="聊天页签"
          activeTabId=""
          tabs={[]}
          owner={{ kind: "waker", id: "partner" }}
          partners={partner ? [partner] : []}
          loadingPartners={!partner}
          loadingTeams={false}
          collapseMainTab={false}
          showingSource={false}
          missingQueries={new Set()}
          onSelect={vi.fn()}
          onOpenMain={vi.fn()}
          onClose={vi.fn()}
          onCloseOthers={vi.fn()}
        />
      </TooltipProvider>
    </QueryClientProvider>
  );
  const view = render(tree());
  const tab = screen.getByRole("tab");
  expect(tab.querySelector("[data-companion-avatar]")).toBeNull();
  expect(tab.firstElementChild).toHaveClass("size-avatar-xs");

  view.rerender(
    tree({
      id: "partner",
      name: "Lumi",
      avatar: "bloub:plush:triangle:neutre:8b5cf6",
    }),
  );
  expect(screen.getByRole("tab", { name: "Lumi" })).toBe(tab);
  expect(tab.querySelector("[data-companion-avatar]")).toHaveAttribute(
    "data-shape",
    "triangle",
  );
  view.unmount();
  client.clear();
});
