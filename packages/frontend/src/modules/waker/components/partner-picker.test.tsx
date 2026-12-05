import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "@/shared/i18n";
import { PartnerPicker } from "./partner-picker";

vi.mock("../api/waker-queries", () => ({
  getWakerOptions: () => ({
    queryKey: ["picker-owner"],
    queryFn: async () => {
      throw new Error("refresh failed");
    },
  }),
  listWakersOptions: ({
    query,
  }: {
    query: { pageSize: number; query: string };
  }) => ({
    queryKey:
      query.pageSize === 10
        ? ["picker-action", query.query]
        : ["picker-partners"],
    queryFn: async () => ({ resources: [] }),
  }),
}));
afterEach(cleanup);

it("keeps the selected partner visible when background refresh fails", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["picker-owner"], { id: "w1", name: "已知伙伴" });
  render(
    <QueryClientProvider client={client}>
      <PartnerPicker
        onlyPartner="w1"
        selected={["w1"]}
        selectionMode="single"
        onChange={vi.fn()}
      />
    </QueryClientProvider>,
  );
  await waitFor(() =>
    expect(client.getQueryState(["picker-owner"])?.status).toBe("error"),
  );
  expect(screen.getByRole("radio", { name: "已知伙伴" })).toBeChecked();
  expect(screen.getByRole("button", { name: "重试" })).toBeVisible();
});

it.each([10, 11])("任务选择最多展示十位伙伴，目录总数为 %s", async (total) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const partners = Array.from({ length: total }, (_, index) => ({
    id: `w${index + 1}`,
    name: `伙伴 ${index + 1}`,
  }));
  client.setQueryData(["picker-action", ""], {
    resources: partners,
    totalSize: total,
  });
  client.setQueryData(["picker-action", "伙伴 11"], {
    resources: partners.slice(10),
    totalSize: 1,
  });
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <PartnerPicker
        selected={[]}
        onChange={onChange}
        actionTrigger={<button type="button">新建任务</button>}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "新建任务" }));
  const popup = await screen.findByRole("dialog", { name: "选择伙伴" });
  expect(within(popup).getAllByRole("button")).toHaveLength(10);
  expect(
    within(popup)
      .getByRole("button", { name: "伙伴 1" })
      .querySelector("svg[data-companion-avatar]"),
  ).toBeInTheDocument();
  const search = within(popup).queryByRole("searchbox");
  expect(Boolean(search)).toBe(total > 10);
  expect(onChange).not.toHaveBeenCalled();
  if (search) fireEvent.change(search, { target: { value: "伙伴 11" } });
  fireEvent.click(within(popup).getByRole("button", { name: `伙伴 ${total}` }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith([`w${total}`]);
  await waitFor(() => expect(popup).not.toBeInTheDocument());
});

it("browses partners with arrow keys and confirms the focused partner explicitly", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(["picker-partners"], {
    resources: [
      { id: "w1", name: "第一位" },
      { id: "w2", name: "第二位" },
    ],
  });
  const onChange = vi.fn();
  render(
    <QueryClientProvider client={client}>
      <PartnerPicker
        variant="select"
        selectionMode="single"
        triggerProps={{ appearance: "settings" }}
        label="选择伙伴"
        selected={["w1"]}
        onChange={onChange}
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "选择伙伴" }));
  const first = await screen.findByRole("radio", { name: "第一位" });
  const second = screen.getByRole("radio", { name: "第二位" });
  first.focus();
  fireEvent.keyDown(first, { key: "ArrowDown" });
  await waitFor(() => expect(second).toHaveFocus());
  fireEvent.keyUp(second, { key: "ArrowDown" });
  expect(onChange).not.toHaveBeenCalled();
  expect(first).toBeChecked();
  fireEvent.keyDown(second, { key: "Enter" });
  expect(onChange).toHaveBeenCalledExactlyOnceWith(["w2"]);
  await waitFor(() => expect(second).not.toBeInTheDocument());
});
