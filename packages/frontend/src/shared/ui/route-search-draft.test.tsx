import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { RouteSearchDraft } from "./route-search-draft";
import { ResourcePageSearchField } from "./resource-page";

it("输入法合成期间保留草稿，结束后一次提交，后退取消待提交文字", () => {
  vi.useFakeTimers();
  const commit = vi.fn();
  const field = (routeKey: string, value: string) => (
    <RouteSearchDraft routeKey={routeKey} value={value} onCommit={commit}>
      {(props) => <input aria-label="draft" {...props} />}
    </RouteSearchDraft>
  );
  try {
    const view = render(field("current", ""));
    const input = screen.getByRole("textbox");
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "jilu" } });
    act(() => vi.advanceTimersByTime(500));
    expect(input).toHaveValue("jilu");
    expect(commit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "记录" } });
    fireEvent.compositionEnd(input);
    act(() => vi.advanceTimersByTime(250));
    expect(commit.mock.calls).toEqual([["记录"]]);
    view.rerender(field("committed", "记录"));
    fireEvent.change(input, { target: { value: "等待" } });
    view.rerender(field("previous", "返回"));
    act(() => vi.advanceTimersByTime(500));
    expect(input).toHaveValue("返回");
    expect(commit).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("清除按钮可立即清空文字，并只提交一次空搜索", () => {
  vi.useFakeTimers();
  const commit = vi.fn();
  try {
    render(
      <RouteSearchDraft routeKey="list" value="上一条搜索" onCommit={commit}>
        {(props) => <ResourcePageSearchField {...props} clearLabel="清空" />}
      </RouteSearchDraft>,
    );
    const input = screen.getByRole("searchbox");
    fireEvent.click(screen.getByRole("button", { name: "清空" }));
    expect(input).toHaveValue("");
    fireEvent.blur(input);
    act(() => vi.advanceTimersByTime(500));
    expect(commit.mock.calls).toEqual([[""]]);
  } finally {
    vi.useRealTimers();
  }
});
