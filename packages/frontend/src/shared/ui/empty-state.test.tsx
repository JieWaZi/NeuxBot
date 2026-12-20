import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { i18n } from "@/shared/i18n";
import { EmptyProductPreview } from "./empty-product-preview";
import { EmptyResourcePreview } from "./empty-resource-preview";
import { EmptyState } from "./empty-state";
import { QueryState } from "./query-state";
import styles from "@/shared/styles/index.css?raw";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("读取期间显示骨架，失败只显示重试，成功空集合保留唯一操作", () => {
  const create = vi.fn();
  const retry = vi.fn();
  const empty = (
    <EmptyState
      scene="tasks"
      previewOnly
      title="还没有任务"
      actions={<button onClick={create}>创建任务</button>}
    />
  );
  const view = render(
    <QueryState pending emptyState={empty} onRetry={retry} />,
  );
  expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  expect(view.container.querySelector("[data-art]")).toBeNull();
  view.rerender(
    <QueryState
      error={new Error("读取失败")}
      emptyState={empty}
      onRetry={retry}
    />,
  );
  expect(view.container.querySelector("[data-art]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "重试" }));
  expect(retry).toHaveBeenCalledOnce();
  view.rerender(<QueryState emptyState={empty} onRetry={retry} />);
  expect(screen.queryByRole("alert")).toBeNull();
  const art = view.container.querySelector('[data-art="tasks"]');
  expect(screen.getByText("还没有任务").closest(".empty-copy")).toBeVisible();
  expect(art).toHaveAttribute("aria-hidden", "true");
  expect(art?.querySelector("button, a, [tabindex]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "创建任务" }));
  expect(create).toHaveBeenCalledOnce();
});

it("技能导入使用 Empty Calendar 的三个独立悬停区，离屏暂停且不占用焦点", () => {
  let visible = true;
  let update = () => {};
  const disconnect = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => (visible ? new DOMRect(0, 0, 200, 110) : new DOMRect()),
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: (entries: IntersectionObserverEntry[]) => void) {
        update = () => notify([]);
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
  const view = render(
    <EmptyState scene="skill-import-git" density="compact" title="等待扫描" />,
  );
  const art = view.container.querySelector('[data-art="skill-import"]');
  expect(art).toHaveAttribute("aria-hidden", "true");
  const svg = art?.querySelector(".ui-ec-art");
  expect(svg).toHaveAttribute("viewBox", "0 0 320 240");
  expect(
    svg?.querySelector(".ui-ec-back-left .ui-ec-card"),
  ).toBeInTheDocument();
  expect(
    svg?.querySelector(".ui-ec-back-right .ui-ec-card"),
  ).toBeInTheDocument();
  expect(svg?.querySelector(".ui-ec-front .ui-ec-blob")).toBeInTheDocument();
  expect(svg?.querySelectorAll(".ui-ec-front .ui-ec-bar")).toHaveLength(3);
  expect(svg).toHaveTextContent("GitHub");
  expect(svg).not.toHaveTextContent(/Calendar|Join meeting|EMPTY/);
  expect(art?.querySelector("button, a, input, [tabindex]")).toBeNull();
  expect(art).toHaveAttribute("data-playing");
  visible = false;
  act(update);
  expect(art).not.toHaveAttribute("data-playing");
  view.unmount();
  expect(disconnect).toHaveBeenCalledOnce();
});

it("减少动态效果时保留技能文件图和操作提示，不监听视区", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const observe = vi.fn();
  vi.stubGlobal("IntersectionObserver", observe);
  const view = render(
    <EmptyState
      scene="skill-import-zip"
      density="compact"
      title="等待扫描"
      description="选择来源"
    />,
  );
  const art = view.container.querySelector('[data-art="skill-import"]');
  expect(art).toHaveTextContent("SKILL.md");
  expect(art?.querySelector(".ui-ec-front")).toHaveTextContent("ZIP");
  expect(art).not.toHaveTextContent("GitHub");
  expect(art).not.toHaveAttribute("data-playing");
  expect(screen.getByText("选择来源")).toBeVisible();
  expect(observe).not.toHaveBeenCalled();
});

it("资源聚焦按字段顺序走一遍，离屏后取消计时，同一资源的重绘不重播", () => {
  vi.useFakeTimers();
  const observe = vi.fn();
  const disconnect = vi.fn();
  let update: () => void = () => {
    throw new Error("Missing observer");
  };
  let visible = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => (visible ? new DOMRect(0, 0, 394, 254) : new DOMRect()),
  );
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(notify: (entries: IntersectionObserverEntry[]) => void) {
        update = () => notify([]);
      }
      observe = observe;
      disconnect = disconnect;
    },
  );
  const view = render(<EmptyState scene="skills" title="技能" />);
  const art = view.container.querySelector("[data-art]");
  const focus = () =>
    art?.querySelector("[data-shown] .ui-iac__tag")?.textContent;
  expect(observe).toHaveBeenCalledWith(art?.parentElement);
  act(() => vi.advanceTimersByTime(500));
  expect(focus()).toBe("技能文件");
  act(() => vi.advanceTimersByTime(2500));
  expect(focus()).toBe("指令");
  view.rerender(<EmptyState scene="skills" title="还没有技能" />);
  expect(view.container.querySelector("[data-art]")).toBe(art);
  expect(focus()).toBe("指令");
  act(() => vi.advanceTimersByTime(2500));
  expect(focus()).toBe("基本信息");
  act(() => vi.advanceTimersByTime(5000));
  expect(focus()).toBe("技能文件");

  visible = false;
  act(update);
  visible = true;
  act(update);
  act(() => vi.advanceTimersByTime(3000));
  expect(focus()).toBe("指令");
  visible = false;
  act(update);
  expect(focus()).toBe("技能文件");
  view.rerender(<EmptyState scene="search" title="没有匹配的资源" />);
  expect(screen.getByRole("status")).toHaveTextContent("没有匹配的资源");
  expect(view.container.querySelector("[data-art]")).not.toBe(art);
  expect(disconnect).toHaveBeenCalledOnce();
});

it("减少动态效果保留原版选框与正文，页内小分区使用紧凑版", () => {
  const observe = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("IntersectionObserver", observe);
  const { container } = render(
    <>
      <EmptyState scene="connectors" title="连接器" />
      <EmptyState density="compact" scene="workflow" title="运行节点" />
    </>,
  );
  const preview = container.querySelector('[data-art="connectors"]');
  const compact = container.querySelector(
    '[data-illustrated="compact"] [data-art="workflow"]',
  );
  expect(compact?.querySelector(".ui-mw")).toBeInTheDocument();
  expect(compact?.querySelector("[data-row]")).toBeNull();
  expect(preview?.querySelector("[data-shown]")).toHaveTextContent("传输方式");
  expect(preview).toHaveTextContent("STDIO");
  expect(preview).toHaveTextContent("HTTP");
  expect(observe).not.toHaveBeenCalled();
  expect(styles).toContain("./empty-illustration.css");
  expect(styles).toContain("./empty-scenes.css");
});

it.each([
  ["skills", "SKILL.md"],
  ["plugins", "安装到伙伴"],
  ["connectors", "https://…/mcp"],
] as const)(
  "目录 %s 以产品内容演示三个区域，插画内不产生交互或样例数据",
  (scene, content) => {
    const { container } = render(
      <EmptyState scene={scene} title="空集合" description="下一步" />,
    );
    const art = container.querySelector("[data-art]");
    expect(art).toHaveAttribute("aria-hidden", "true");
    expect(art?.querySelectorAll("[data-row]")).toHaveLength(3);
    expect(art).toHaveTextContent(content);
    expect(art).not.toHaveTextContent(/GPT-6|Coder|checkout|Running|\$0\./);
    expect(art).not.toContainElement(screen.getByText("空集合"));
    expect(art).not.toContainElement(screen.getByText("下一步"));
    expect(
      art?.querySelector("button, a, [tabindex], textarea, input, [role]"),
    ).toBeNull();
  },
);

it.each(["history", "inbox", "credential", "search"] as const)(
  "%s 分区不显示文件夹、示例数据或资源引导",
  (scene) => {
    const { container } = render(<EmptyState scene={scene} title="空集合" />);
    const art = container.querySelector("[data-art]");
    expect(art).toHaveTextContent(/^$/);
    expect(art?.querySelector(".ui-fd, [data-row]")).toBeNull();
    expect(art?.querySelector(".ui-mw[data-still]")).toBeInTheDocument();
  },
);

it("工作流的 Inspect Composer 保留字段、正文和双语选框", async () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { container } = render(<EmptyResourcePreview kind="workflow" />);
  expect(container.querySelectorAll("[data-row]")).toHaveLength(3);
  expect(container.querySelector("[data-art]")).toHaveTextContent(
    "整理本周的会议记录",
  );
  const tag = () =>
    container.querySelector("[data-shown] .ui-iac__tag")?.textContent;
  const before = i18n.language;
  try {
    expect(tag()).toBe("目标");
    await act(async () => {
      await i18n.changeLanguage("en-US");
    });
    expect(tag()).toBe("Goal");
    expect(container.querySelector('[data-row="Goal"]')).toHaveTextContent(
      "meeting notes",
    );
    expect(container.querySelector("[data-art]")).not.toHaveTextContent(
      "工作目录",
    );
  } finally {
    await act(async () => {
      await i18n.changeLanguage(before);
    });
  }
});

it("工作流仅在可见时演示一次，失去可见性时清理未完成的演示", () => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
  let visible = true;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => (visible ? new DOMRect(0, 0, 512, 288) : new DOMRect()),
  );
  const view = render(<EmptyProductPreview kind="workflow" />);
  const preview = () => view.container.querySelector(".ui-agmd");
  const changeVisibility = (next: boolean) => {
    visible = next;
    fireEvent(window, new Event("resize"));
    act(() => vi.advanceTimersToNextFrame());
  };
  expect(preview()).not.toHaveAttribute("data-still");
  act(() => vi.advanceTimersByTime(400));
  expect(preview()).toHaveAttribute("data-demo");
  view.rerender(<EmptyProductPreview kind="workflow" />);
  act(() => vi.advanceTimersByTime(4900));
  expect(preview()).not.toHaveAttribute("data-demo");
  changeVisibility(false);
  expect(preview()).toHaveAttribute("data-still");
  changeVisibility(true);
  act(() => vi.advanceTimersByTime(400));
  expect(preview()).toHaveAttribute("data-demo");
  changeVisibility(false);
  expect(preview()).toHaveAttribute("data-still");
  expect(vi.getTimerCount()).toBe(0);
});

it("减少动态效果时保留工作流的步骤和知识库三层内容，切换语言后同步更新", async () => {
  const observer = vi.fn();
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  vi.stubGlobal("IntersectionObserver", observer);
  const { container } = render(
    <>
      <EmptyProductPreview kind="workflow" />
      <EmptyProductPreview kind="knowledge" />
    </>,
  );
  const workflow = container.querySelector('[data-art="workflow"]');
  const knowledge = container.querySelector('[data-art="knowledge"]');
  for (const art of [workflow, knowledge]) {
    expect(art).toHaveAttribute("aria-hidden", "true");
    expect(art?.querySelector("[data-still]")).toBeInTheDocument();
    expect(
      art?.querySelector("button, a, [tabindex], textarea, input, [role]"),
    ).toBeNull();
  }
  expect(observer).not.toHaveBeenCalled();
  expect(workflow).toHaveTextContent("整理本周的会议记录，生成周报");
  expect(workflow?.querySelector(".ui-agmd__steps")).toHaveTextContent(
    "整理记录提取待办生成周报",
  );
  expect(knowledge?.querySelectorAll(".ui-to-tab")).toHaveLength(3);
  expect(knowledge?.querySelector(".ui-to-content-1")).toHaveTextContent(
    "原件会议记录周五发布",
  );
  expect(knowledge?.querySelector(".ui-to-content-2")).toHaveTextContent(
    "摘要周五发布",
  );
  expect(knowledge?.querySelector(".ui-to-content-3")).toHaveTextContent(
    "知识发布计划周五发布",
  );
  const before = i18n.language;
  try {
    await act(async () => {
      await i18n.changeLanguage("en-US");
    });
    expect(workflow).toHaveTextContent(
      "Turn meeting notes into a weekly report",
    );
    expect(knowledge).toHaveTextContent("Launch plan");
    expect(knowledge).not.toHaveTextContent("周五发布");
  } finally {
    await act(async () => {
      await i18n.changeLanguage(before);
    });
  }
});

it("每个文件夹独立引用自己的纸页、蒙版和光影", () => {
  const { container } = render(
    <>
      <EmptyState scene="knowledge" density="compact" title="知识库" />
      <EmptyState scene="files" title="文件" />
    </>,
  );
  const ids = Array.from(
    container.querySelectorAll("[data-art] [id]"),
    (el) => el.id,
  );
  expect(ids.length).toBeGreaterThan(0);
  expect(new Set(ids).size).toBe(ids.length);
  for (const art of container.querySelectorAll("[data-art]")) {
    expect(art.querySelectorAll(".ui-fd-doc")).toHaveLength(3);
    expect(art.querySelector(".ui-fd-front")).toBeInTheDocument();
    for (const [, id] of art.innerHTML.matchAll(/url\(#([^)]+)\)/g)) {
      expect(art.querySelector(`[id="${id}"]`)).not.toBeNull();
    }
    for (const use of art.querySelectorAll("use")) {
      expect(
        art.querySelector(`[id="${use.getAttribute("href")?.slice(1)}"]`),
      ).not.toBeNull();
    }
  }
});

it("项目、已安装资源和自动任务共用紧凑玻璃插画布局，图层引用在各自实例内解析", () => {
  const { container } = render(
    <>
      <EmptyState scene="projects" density="compact" title="项目" />
      <EmptyState scene="installed-resources" density="compact" title="资源" />
      <EmptyState scene="automatic-tasks" density="compact" title="自动任务" />
    </>,
  );
  const scenes = container.querySelectorAll(
    '[data-illustrated="compact"] .empty-glass',
  );
  expect(scenes).toHaveLength(3);
  expect(scenes[0]?.querySelector(".ui-fd-front")).toBeInTheDocument();
  expect(scenes[1]?.querySelectorAll(".glass-tile")).toHaveLength(3);
  expect(scenes[2]?.querySelector(".glass-hands")).toBeInTheDocument();
  for (const art of scenes) {
    expect(art).toHaveAttribute("aria-hidden", "true");
    expect(art.querySelector("button, a, [tabindex]")).toBeNull();
    for (const [, id] of art.innerHTML.matchAll(
      /(?:url\(#|href="#)([^)"]+)/g,
    )) {
      expect(art).toContainElement(document.getElementById(id ?? ""));
    }
  }
});
