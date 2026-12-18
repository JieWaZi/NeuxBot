import { fireEvent, render, screen, within } from "@testing-library/react";
import { Link, MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { SidebarWorkLayout, useSidebarWorkMotion } from "./sidebar-work-motion";
import { SidebarWorkScope, SidebarWorkTree } from "./sidebar-work-tree";

const { arriving, child, parent, ticketActivity } = vi.hoisted(() => ({
  arriving: { visible: false, createdAt: 2 },
  ticketActivity: vi.fn(),
  child: {
    ticketId: "child",
    parentTicketId: "root",
    title: "Review",
    state: "running",
    workChatId: "private" as string | undefined,
    workSubjectType: "waker",
    workSubjectId: "recipient",
    received: true,
    senderWakerId: "requester",
    sourceSubjectType: "team",
    sourceSubjectId: "team",
  },
  parent: {
    ticketId: "root",
    title: "Release",
    state: "running",
    sourceSubjectType: "team",
    sourceSubjectId: "team",
    sourceConversationId: "a".repeat(32),
    sourceMessageId: "origin",
    workChatId: "independent-work",
    workSubjectType: "team",
    workSubjectId: "team",
    workConversationId: "a".repeat(32),
  },
}));
vi.mock("@/modules/chat/api/work-ticket-activity", () => ({
  useWorkTicketActivity: (...args: [string, string, boolean, unknown]) => {
    ticketActivity(...args);
    return {
      data:
        args[1] === "team"
          ? [parent, { ...child, received: false }]
          : [
              child,
              ...(arriving.visible
                ? [
                    {
                      ...child,
                      ticketId: "new",
                      title: "Follow up",
                      createdAt: arriving.createdAt,
                    },
                  ]
                : []),
            ],
    };
  },
}));

const workList = (
  kind: "team" | "waker",
  id: string,
  search = "",
  captureLayout?: ReturnType<typeof useSidebarWorkMotion>["capture"],
) => (
  <section aria-label={id}>
    <SidebarWorkTree
      id={id}
      kind={kind}
      search={search}
      captureLayout={captureLayout}
      sourceName={(key) =>
        key === "waker:requester"
          ? "直接发起人"
          : key === "team:team"
            ? "原始团队"
            : undefined
      }
      renderOwner={
        search
          ? undefined
          : (disclosure) => (
              <button type="button" {...disclosure}>
                {id}
              </button>
            )
      }
    />
  </section>
);

function WorkMotionFixture({ active = true }: { active?: boolean }) {
  const { viewport, capture } = useSidebarWorkMotion(active);
  return (
    <MemoryRouter>
      <TooltipProvider>
        <div ref={viewport} data-testid="work-viewport">
          {workList("waker", "recipient", "", capture)}
          {workList("team", "team", "", capture)}
        </div>
      </TooltipProvider>
    </MemoryRouter>
  );
}

function LongWorkMotionFixture({
  ids,
  clipped,
}: {
  ids: readonly string[];
  clipped: boolean;
}) {
  const { viewport, capture } = useSidebarWorkMotion(true);
  return (
    <div ref={viewport} data-testid="long-work-viewport">
      <SidebarWorkLayout capture={capture} visible ticketIds={ids}>
        <div data-sidebar-work-motion-list={clipped || undefined}>
          {ids.map((id) => (
            <div key={id} data-sidebar-work-motion-row={id} />
          ))}
        </div>
      </SidebarWorkLayout>
    </div>
  );
}

const tree = (search = "") => (
  <MemoryRouter>
    <TooltipProvider>
      {workList("team", "team", search)}
      {workList("waker", "recipient", search)}
    </TooltipProvider>
  </MemoryRouter>
);

describe("sidebar delegated work", () => {
  it("主会话和来源往返只更新工单高亮，不重新计算各主体的工作列表", () => {
    const home = "/chat/main/waker/recipient";
    render(
      <MemoryRouter initialEntries={[home]}>
        <TooltipProvider>
          {workList("team", "team")}
          {workList("waker", "recipient")}
          {workList("waker", "requester")}
          <Link to={home}>返回主会话</Link>
        </TooltipProvider>
      </MemoryRouter>,
    );
    const work = screen.getByRole("link", { name: /^Review/ });
    expect(work).not.toHaveAttribute("aria-current");
    ticketActivity.mockClear();

    fireEvent.click(work);
    expect(work).toHaveAttribute("aria-current", "page");
    fireEvent.click(screen.getByRole("link", { name: "返回主会话" }));
    expect(work).not.toHaveAttribute("aria-current");
    expect(ticketActivity).not.toHaveBeenCalled();
  });

  it("暂停及恢复工作查询时复用没有工单的身份行", () => {
    const renderOwner = vi.fn(() => <button type="button">伙伴</button>);
    const captureLayout = () => undefined;
    function Owner({ active }: { active: boolean }) {
      return (
        <MemoryRouter>
          <SidebarWorkScope value={{ active, captureLayout }}>
            <SidebarWorkTree
              kind="waker"
              id="recipient"
              renderOwner={renderOwner}
            />
          </SidebarWorkScope>
        </MemoryRouter>
      );
    }
    child.state = "completed";
    try {
      const { rerender } = render(<Owner active />);
      const button = screen.getByRole("button", { name: "伙伴" });
      expect(renderOwner).toHaveBeenCalledTimes(1);
      rerender(<Owner active={false} />);
      expect(ticketActivity).toHaveBeenLastCalledWith(
        "waker",
        "recipient",
        false,
        { sidebar: true },
      );
      rerender(<Owner active />);
      expect(ticketActivity).toHaveBeenLastCalledWith(
        "waker",
        "recipient",
        true,
        { sidebar: true },
      );
      expect(screen.getByRole("button", { name: "伙伴" })).toBe(button);
      expect(renderOwner).toHaveBeenCalledTimes(1);
    } finally {
      child.state = "running";
    }
  });

  it("shows the delegated row only under the recipient until it settles", () => {
    const { rerender } = render(tree());
    expect(ticketActivity).toHaveBeenCalledWith("team", "team", true, {
      sidebar: true,
    });
    const sender = within(screen.getByRole("region", { name: "team" }));
    const receiver = within(screen.getByRole("region", { name: "recipient" }));
    for (const scope of [sender, receiver]) {
      const disclosure = scope.getByRole("button");
      const panel = document.getElementById(
        disclosure.getAttribute("aria-controls") ?? "",
      );
      expect(disclosure).toHaveAttribute("aria-expanded", "true");
      expect(panel).toHaveAttribute("data-state", "open");
      expect(panel).not.toHaveAttribute("inert");
    }
    expect(sender.queryByText("Review")).toBeNull();
    expect(sender.getByRole("link")).toHaveAttribute(
      "href",
      `/chat/main/team/team/${parent.workConversationId}?source=independent-work`,
    );
    const assigned = receiver.getByRole("link");
    expect(receiver.getByRole("img", { name: /运行中|Running/ })).toHaveClass(
      "motion-safe:animate-spin",
    );
    expect(assigned).toHaveAttribute(
      "href",
      "/chat/main/waker/recipient?source=private",
    );
    child.state = "waiting_approval";
    rerender(tree());
    expect(receiver.getByRole("link")).toBe(assigned);
    expect(
      receiver.getByRole("img", { name: /待审批|Needs approval/ }),
    ).toBeVisible();
    child.state = "waiting_input";
    rerender(tree());
    expect(receiver.getByRole("link")).toBe(assigned);
    expect(
      receiver.getByRole("img", { name: /待回答|Needs reply/ }),
    ).toBeVisible();
    const fold = receiver.getByRole("button", { name: "recipient" });
    const panel = document.getElementById(
      fold.getAttribute("aria-controls") ?? "",
    );
    fireEvent.click(fold);
    expect(receiver.queryByRole("link")).toBeNull();
    expect(panel).toHaveAttribute("inert");
    expect(assigned).toBeInTheDocument();
    expect(fold).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(fold);
    expect(receiver.getByRole("link")).toBe(assigned);
    child.state = "completed";
    rerender(tree());
    expect(fold).not.toHaveAttribute("aria-expanded");
    expect(fold).not.toHaveAttribute("aria-controls");
    expect(receiver.queryByRole("link")).toBeNull();
    child.state = "running";
  });

  it("opens again for new work after a manual collapse", () => {
    const { rerender } = render(tree());
    const receiver = within(screen.getByRole("region", { name: "recipient" }));
    const original = receiver.getByRole("link", { name: /Review/ });
    const disclosure = receiver.getByRole("button");
    fireEvent.click(disclosure);
    rerender(tree());
    expect(disclosure).toHaveAttribute("aria-expanded", "false");
    expect(receiver.queryByRole("link")).toBeNull();

    arriving.visible = true;
    try {
      rerender(tree());
      expect(disclosure).toHaveAttribute("aria-expanded", "true");
      expect(receiver.getAllByRole("link")[0]).toHaveTextContent("Follow up");
      expect(receiver.getByRole("link", { name: /Review/ })).toBe(original);
    } finally {
      arriving.visible = false;
    }
    rerender(tree());
    expect(receiver.getByRole("link", { name: /Review/ })).toBe(original);
  });

  it("moves surviving task and owner rows from their visible positions", () => {
    const rowSelector = "[data-sidebar-work-motion-row]";
    const zoom = 1.25;
    const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
    bounds.mockImplementation(function (this: HTMLElement) {
      const viewport = this.closest('[data-testid="work-viewport"]');
      if (!viewport) return new DOMRect();
      if (viewport === this) return new DOMRect(0, 0, 220, 400);
      const rows = [...viewport.querySelectorAll(rowSelector)];
      if (this.hasAttribute("data-sidebar-work-motion-list")) {
        const tasks = [...this.querySelectorAll(rowSelector)];
        const first = tasks[0] ? rows.indexOf(tasks[0]) : 0;
        return new DOMRect(0, first * 32 * zoom, 220, tasks.length * 32 * zoom);
      }
      const shift =
        Number.parseFloat(this.style.translate.split(" ")[1] ?? "") || 0;
      return new DOMRect(
        0,
        (rows.indexOf(this) * 32 + shift) * zoom,
        220,
        32 * zoom,
      );
    });
    const slides: {
      row: HTMLElement;
      start: Keyframe["translate"];
      cancel: () => void;
    }[] = [];
    const animate = vi.fn(function (this: HTMLElement, frames: Keyframe[]) {
      const slide = {
        row: this,
        start: frames[0]?.translate,
        cancel: vi.fn(() => {
          this.style.removeProperty("translate");
        }),
      };
      slides.push(slide);
      return slide;
    });
    const originalAnimate = Object.getOwnPropertyDescriptor(
      HTMLElement.prototype,
      "animate",
    );
    Object.defineProperty(HTMLElement.prototype, "animate", {
      configurable: true,
      value: animate,
    });
    const style = document.documentElement.style;
    const previousDuration = style.getPropertyValue("--duration-standard");
    style.setProperty("--duration-standard", "220ms");
    const preference = Object.assign(new EventTarget(), { matches: false });
    vi.stubGlobal("matchMedia", () => preference);
    try {
      const { rerender, unmount } = render(<WorkMotionFixture />);
      Object.defineProperty(
        screen.getByTestId("work-viewport"),
        "currentCSSZoom",
        {
          value: zoom,
        },
      );
      const review = screen.getByRole("link", { name: /Review/ });
      const reviewRow = review.closest<HTMLLIElement>("li");
      const teamRow = screen
        .getByRole("region", { name: "team" })
        .querySelector(rowSelector);
      if (!reviewRow || !teamRow) throw new Error("Missing motion rows");
      review.focus();
      expect(animate).not.toHaveBeenCalled();

      arriving.visible = true;
      rerender(<WorkMotionFixture />);
      expect(animate).not.toHaveBeenCalled();

      arriving.createdAt = -1;
      rerender(<WorkMotionFixture />);
      const firstSlide = slides.find(({ row }) => row === reviewRow);
      expect(firstSlide?.start).toBe("0px 32px");
      expect(review).toHaveFocus();

      child.state = "waiting_approval";
      rerender(<WorkMotionFixture />);
      expect(animate).toHaveBeenCalledTimes(2);
      expect(firstSlide?.cancel).not.toHaveBeenCalled();

      reviewRow.style.translate = "0px 16px";
      arriving.createdAt = 2;
      rerender(<WorkMotionFixture />);
      expect(firstSlide?.cancel).toHaveBeenCalledOnce();
      expect(slides.findLast(({ row }) => row === reviewRow)?.start).toBe(
        "0px -16px",
      );
      expect(review).toHaveFocus();

      arriving.visible = false;
      child.state = "completed";
      rerender(<WorkMotionFixture />);
      expect(screen.queryByRole("link", { name: /Review/ })).toBeNull();
      const teamSlide = slides.findLast(({ row }) => row === teamRow);
      expect(teamSlide?.start).toBe("0px 64px");

      preference.matches = true;
      preference.dispatchEvent(new Event("change"));
      expect(teamSlide?.cancel).toHaveBeenCalledOnce();
      const moveCount = slides.length;
      child.state = "running";
      arriving.visible = true;
      rerender(<WorkMotionFixture />);
      arriving.createdAt = -1;
      rerender(<WorkMotionFixture />);
      expect(slides).toHaveLength(moveCount);

      preference.matches = false;
      preference.dispatchEvent(new Event("change"));
      arriving.visible = false;
      child.state = "completed";
      rerender(<WorkMotionFixture />);
      const finalSlide = slides.findLast(({ row }) => row === teamRow);
      expect(finalSlide).not.toBe(teamSlide);
      rerender(<WorkMotionFixture active={false} />);
      expect(finalSlide?.cancel).toHaveBeenCalledOnce();
      unmount();
    } finally {
      child.state = "running";
      arriving.visible = false;
      arriving.createdAt = 2;
      vi.unstubAllGlobals();
      bounds.mockRestore();
      if (originalAnimate)
        Object.defineProperty(
          HTMLElement.prototype,
          "animate",
          originalAnimate,
        );
      else Reflect.deleteProperty(HTMLElement.prototype, "animate");
      style.setProperty("--duration-standard", previousDuration);
    }
  });

  it.each([
    {
      name: "滚动后的列表",
      clipped: false,
      removed: "240",
      slides: 4,
      reads: 60,
    },
    {
      name: "正在展开的分组",
      clipped: true,
      removed: "0",
      slides: 1,
      reads: 30,
    },
  ])(
    "$name 只读取视区附近布局，移除工单后可见行继续滑动",
    ({ clipped, removed, slides, reads }) => {
      const ids = Array.from({ length: 500 }, (_, index) => String(index));
      const bounds = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
      let measuredRows = 0;
      bounds.mockImplementation(function (this: HTMLElement) {
        if (this.dataset.testid === "long-work-viewport")
          return new DOMRect(0, 0, 220, 160);
        if (this.hasAttribute("data-sidebar-work-motion-list"))
          return new DOMRect(0, 0, 220, 64);
        if (this.dataset.sidebarWorkMotionRow === undefined)
          return new DOMRect();
        measuredRows++;
        const siblings = [...(this.parentElement?.children ?? [])];
        const first = clipped ? 0 : 239;
        return new DOMRect(0, (siblings.indexOf(this) - first) * 32, 220, 32);
      });
      const animate = vi.fn(() => ({ cancel: vi.fn() }));
      const originalAnimate = Object.getOwnPropertyDescriptor(
        HTMLElement.prototype,
        "animate",
      );
      Object.defineProperty(HTMLElement.prototype, "animate", {
        configurable: true,
        value: animate,
      });
      const style = document.documentElement.style;
      const previousDuration = style.getPropertyValue("--duration-standard");
      style.setProperty("--duration-standard", "220ms");
      try {
        const { rerender } = render(
          <LongWorkMotionFixture ids={ids} clipped={clipped} />,
        );
        rerender(
          <LongWorkMotionFixture
            ids={ids.filter((id) => id !== removed)}
            clipped={clipped}
          />,
        );
        expect(measuredRows).toBeLessThanOrEqual(reads);
        expect(animate).toHaveBeenCalledTimes(slides);
        expect(animate).toHaveBeenCalledWith(
          [{ translate: "0px 32px" }, { translate: "0px 0px" }],
          expect.objectContaining({ duration: 220 }),
        );
      } finally {
        bounds.mockRestore();
        if (originalAnimate)
          Object.defineProperty(
            HTMLElement.prototype,
            "animate",
            originalAnimate,
          );
        else Reflect.deleteProperty(HTMLElement.prototype, "animate");
        style.setProperty("--duration-standard", previousDuration);
      }
    },
  );

  it.each(["pending", "queued", "waiting_delegation"])(
    "keeps the original source accessible while %s",
    (state) => {
      const { rerender } = render(tree());
      const sender = within(screen.getByRole("region", { name: "team" }));
      const link = sender.getByRole("link", { name: /Release/ });
      parent.state = state;
      try {
        rerender(tree());
        expect(sender.getByRole("link", { name: /Release/ })).toBe(link);
        expect(link.querySelector("[data-history-status]")).toHaveAttribute(
          "data-history-status",
          state,
        );
        expect(sender.getByRole("button")).toHaveAttribute(
          "aria-expanded",
          "true",
        );
      } finally {
        parent.state = "running";
      }
    },
  );

  it.each(["active", "waiting"])(
    "hides %s work and its disclosure when no visible work remains",
    (state) => {
      const { rerender } = render(tree());
      const sender = within(screen.getByRole("region", { name: "team" }));
      expect(sender.getByRole("link", { name: /Release/ })).toBeVisible();

      parent.state = state;
      try {
        rerender(tree());
        expect(sender.queryByText("Release")).toBeNull();
        expect(sender.getByRole("button")).not.toHaveAttribute("aria-expanded");
      } finally {
        parent.state = "running";
      }
    },
  );

  it("search shows the direct requester and preserves the received task link permissions", () => {
    const before = child.workChatId;
    child.workChatId = undefined;
    render(tree("直接发起人"));
    expect(screen.getByText("Review")).toBeVisible();
    expect(screen.getByTitle(/Review\s+来自 直接发起人/)).toBeVisible();
    expect(screen.queryByTitle(/来自 原始团队/)).toBeNull();
    expect(screen.queryByText("Release")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    child.workChatId = before;
  });
});
