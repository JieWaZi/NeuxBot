import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { OverflowText } from "./overflow-text";

const renderPopover = vi.hoisted(() => vi.fn());
vi.mock(import("./popover"), async (load) => {
  const module = await load();
  return {
    ...module,
    Popover: (props: ComponentProps<typeof module.Popover>) => {
      renderPopover();
      return <module.Popover {...props} />;
    },
  };
});

it("defers geometry reads until an overflow hint is requested", async () => {
  const scroll = vi
    .spyOn(HTMLElement.prototype, "scrollWidth", "get")
    .mockReturnValue(240);
  const width = vi
    .spyOn(HTMLElement.prototype, "clientWidth", "get")
    .mockReturnValue(120);
  onTestFinished(() => {
    scroll.mockRestore();
    width.mockRestore();
  });
  const view = render(<OverflowText tabIndex={0}>目录名称</OverflowText>);
  view.rerender(<OverflowText tabIndex={0}>新目录名称</OverflowText>);
  expect({
    scroll: scroll.mock.calls.length,
    width: width.mock.calls.length,
  }).toEqual({ scroll: 0, width: 0 });
  expect(renderPopover).not.toHaveBeenCalled();
  const label = screen.getByText("新目录名称");
  act(() => label.focus());
  expect(await screen.findByRole("tooltip")).toHaveTextContent("新目录名称");
  expect(label).toHaveFocus();
  expect(scroll).toHaveBeenCalled();
  expect(renderPopover).toHaveBeenCalled();
  act(() => label.blur());
  expect(screen.queryByRole("tooltip")).toBeNull();
  renderPopover.mockClear();
  scroll.mockClear();
  scroll.mockReturnValue(100);
  fireEvent.pointerOver(label, { pointerType: "mouse" });
  expect(scroll).toHaveBeenCalledTimes(1);
  expect(renderPopover).not.toHaveBeenCalled();
});
