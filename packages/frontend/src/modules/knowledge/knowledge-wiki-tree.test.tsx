import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, it, vi } from "vitest";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { KnowledgeWikiTree } from "./knowledge-wiki-tree";
import type { WikiPage, WikiTheme } from "./knowledge-wiki-queries";

it("系统未分类随内容出现和消失，保留普通空目录", () => {
  const themes = [
    { id: "system", name: "未分类", systemKey: "unclassified" },
    { id: "manual", name: "普通空目录" },
    { id: "same-name", name: "未分类" },
  ];
  const view = (pages: WikiPage[], folders: WikiTheme[] = themes) => (
    <TooltipProvider>
      <KnowledgeWikiTree
        pages={pages}
        themes={folders}
        selectedPage=""
        onPage={vi.fn()}
        onFolder={vi.fn()}
        onCreate={vi.fn()}
        onFolderAction={vi.fn()}
        writable={false}
      />
    </TooltipProvider>
  );
  const { rerender } = render(view([]));
  expect(
    screen.queryByRole("button", { name: "列表视图" }),
  ).not.toBeInTheDocument();
  expect(screen.getAllByRole("treeitem", { name: "未分类" })).toHaveLength(1);
  expect(screen.getByRole("treeitem", { name: "普通空目录" })).toBeVisible();

  rerender(view([{ id: "page", title: "待分类页面", themeId: "system" }]));
  expect(screen.getAllByRole("treeitem", { name: "未分类" })).toHaveLength(2);
  expect(screen.getByRole("treeitem", { name: "待分类页面" })).toBeVisible();

  rerender(
    view([], [...themes, { id: "child", name: "子目录", parentId: "system" }]),
  );
  expect(screen.getAllByRole("treeitem", { name: "未分类" })).toHaveLength(2);
  expect(screen.getByRole("treeitem", { name: "子目录" })).toBeVisible();

  rerender(view([]));
  expect(screen.getAllByRole("treeitem", { name: "未分类" })).toHaveLength(1);
});

it("目录搜索命中索引时不误报无结果，清除查询后保留创建入口", async () => {
  const user = userEvent.setup();
  const onCreate = vi.fn();
  const { container } = render(
    <TooltipProvider>
      <KnowledgeWikiTree
        pages={[]}
        themes={[]}
        selectedPage=""
        onPage={vi.fn()}
        onFolder={vi.fn()}
        onCreate={onCreate}
        onFolderAction={vi.fn()}
        writable
      />
    </TooltipProvider>,
  );
  const search = screen.getByRole("searchbox");
  await user.type(search, "索引");
  expect(screen.getByRole("treeitem", { name: "索引" })).toBeVisible();
  expect(screen.queryByText("没有匹配的 Wiki 页面")).toBeNull();
  await user.type(search, "外");
  expect(screen.getByRole("status")).toHaveTextContent("没有匹配的 Wiki 页面");
  expect(container.querySelector('[data-art="search"]')).toBeInTheDocument();
  await user.clear(search);
  expect(screen.getByRole("treeitem", { name: "索引" })).toBeVisible();
  expect(container.querySelector('[data-art="search"]')).toBeNull();
  await user.click(screen.getByRole("button", { name: "新建页面" }));
  expect(onCreate).toHaveBeenCalledExactlyOnceWith("page");
});

it("按父目录建立索引并保留孤立页面", () => {
  let parentReads = 0;
  const themes = Array.from({ length: 40 }, (_, index) => ({
    id: `folder-${index}`,
    name: `目录 ${index}`,
  }));
  const pages = Array.from({ length: 41 }, (_, index) => ({
    id: `page-${index}`,
    title: `文章 ${index}`,
    get themeId() {
      parentReads += 1;
      return `folder-${index}`;
    },
  }));
  render(
    <TooltipProvider>
      <KnowledgeWikiTree
        pages={pages}
        themes={themes}
        selectedPage=""
        onPage={vi.fn()}
        onFolder={vi.fn()}
        onCreate={vi.fn()}
        onFolderAction={vi.fn()}
        writable={false}
      />
    </TooltipProvider>,
  );
  const child = screen.getByRole("treeitem", { name: "文章 39" });
  expect(child.closest('[role="group"]')).not.toBeNull();
  const orphan = screen.getByRole("treeitem", { name: "文章 40" });
  expect(orphan.closest('[role="group"]')).toBeNull();
  expect(parentReads).toBeLessThanOrEqual(pages.length * 2);
});
