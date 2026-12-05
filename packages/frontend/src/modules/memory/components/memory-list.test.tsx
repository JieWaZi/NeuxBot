import { render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "@/shared/ui/tooltip";

import { MemoryList, splitMemoryContent } from "./memory-list";

describe("splitMemoryContent", () => {
  it("uses the first line as the timeline title", () => {
    expect(
      splitMemoryContent("在个人记忆中沉淀角色定位\n只在复杂任务时展开说明。"),
    ).toEqual({
      description: "只在复杂任务时展开说明。",
      title: "在个人记忆中沉淀角色定位",
    });
  });

  it("keeps a single paragraph as the title", () => {
    expect(splitMemoryContent("用户偏好深色模式")).toEqual({
      description: "",
      title: "用户偏好深色模式",
    });
  });
});

it("一页记忆共用星期格式器，重复渲染仍展示全部日期", () => {
  const items = Array.from({ length: 10 }, (_, i) => ({
    id: String(i),
    content: String(i),
    createdAt: 1_700_000_000_000 + i * 86_400_000,
  }));
  const list = () => (
    <TooltipProvider>
      <MemoryList
        items={items}
        onDelete={vi.fn()}
        onEdit={vi.fn()}
        onToggleCore={vi.fn()}
      />
    </TooltipProvider>
  );
  const original = Intl.DateTimeFormat;
  const created = vi.fn<(options?: Intl.DateTimeFormatOptions) => void>();
  Intl.DateTimeFormat = new Proxy(original, {
    construct(target, args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      created(args[1]);
      return new target(...args);
    },
  });
  try {
    const view = render(list());
    view.rerender(list());
    expect(view.container.querySelectorAll("time")).toHaveLength(items.length);
    const weekdays = created.mock.calls.filter(
      ([options]) => options?.weekday === "short",
    );
    expect(weekdays.length).toBeLessThanOrEqual(1);
    expect(
      view.container.querySelector("time")?.lastElementChild,
    ).not.toBeEmptyDOMElement();
  } finally {
    Intl.DateTimeFormat = original;
  }
});
