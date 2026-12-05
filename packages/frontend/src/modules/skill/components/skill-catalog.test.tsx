import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import "@/shared/i18n";
import {
  listLibrarySkillsQueryKey,
  listWakerSkillsQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import { SkillResourceCollection } from "../pages/skill-resource-collection";
import { SkillCatalog } from "./skill-catalog";
import type { SkillSummary } from "../model/types";

const scene = vi.hoisted(() => ({ active: true }));

vi.mock("@/shared/workspace/app-scene-workspace", () => ({
  useRouteSceneActive: () => scene.active,
}));
vi.mock("@/shared/api/use-query-events", () => ({
  useQueryEvents: () => undefined,
}));
vi.mock("./skill-card", () => ({
  SkillCard: ({
    skill,
    category,
  }: {
    skill: SkillSummary;
    category: string;
  }) => <span data-category={category}>{skill.name}</span>,
}));

afterEach(() => {
  scene.active = true;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows a skill in each selected category and keeps untagged skills separate", () => {
  const base: SkillSummary = {
    id: "review",
    name: "审查",
    description: "",
    source: "zip",
    enabled: false,
    affectedWakerCount: 0,
    version: "1.0.0",
    updatedAt: "",
  };
  const props = {
    skills: [
      { ...base, categories: ["开发", "写作"] },
      { ...base, id: "other", name: "其他" },
      {
        ...base,
        id: "installed",
        name: "已安装审查",
        categories: ["写作"],
        affectedWakerCount: 1,
      },
    ],
    wakerId: "",
    paginationKey: "all",
    onCategoryChange: vi.fn(),
    onEnabledChange: vi.fn(),
  };
  const view = render(<SkillCatalog {...props} category={null} />);
  expect(
    within(screen.getByRole("region", { name: "开发" })).getByText("审查"),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "写作" })).getByText("审查"),
  ).toBeVisible();
  for (const name of ["开发", "写作"]) {
    expect(
      within(screen.getByRole("region", { name })).getByText("审查"),
    ).toHaveAttribute("data-category", name);
  }
  expect(
    within(screen.getByRole("region", { name: "未分类" })).getByText("其他"),
  ).toBeVisible();
  expect(
    within(screen.getByRole("region", { name: "我的技能" })).getByText(
      "已安装审查",
    ),
  ).toBeVisible();
  for (const name of ["开发", "写作", "未分类"]) {
    expect(
      within(screen.getByRole("region", { name })).getByRole("heading"),
    ).toHaveTextContent(`${name}1`);
  }
  view.rerender(<SkillCatalog {...props} category="写作" />);
  expect(screen.getAllByText("审查")).toHaveLength(1);
  expect(screen.getByText("审查")).toHaveAttribute("data-category", "写作");
  expect(screen.getByText("已安装审查")).toHaveAttribute(
    "data-category",
    "写作",
  );
  expect(screen.queryByText("其他")).not.toBeInTheDocument();
});

it.each([
  ["global", ""],
  ["partner", "partner-1"],
])(
  "reuses the %s catalog order across pagination and scene visibility",
  async (_, wakerId) => {
    let intersect: (() => void) | undefined;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(private callback: IntersectionObserverCallback) {}
        observe(target: Element) {
          intersect = () =>
            this.callback(
              [{ target, isIntersecting: true } as IntersectionObserverEntry],
              this as unknown as IntersectionObserver,
            );
        }
        disconnect() {
          intersect = undefined;
        }
      },
    );
    const resources = Array.from({ length: 60 }, (_, index) => {
      const number = String(60 - index).padStart(2, "0");
      return {
        skill: {
          id: number,
          name: `目录技能 ${number}`,
          source: "git",
          categories: ["开发"],
        },
      };
    });
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Infinity, retry: false } },
    });
    const queryKey = (search: string) =>
      wakerId
        ? listWakerSkillsQueryKey(
            withLocalErrorSurface({
              path: { wakerId },
              query: { query: search },
            }),
          )
        : [
            ...listLibrarySkillsQueryKey({
              query: { query: search, pageSize: 100 },
            }),
            "catalog",
          ];
    client.setQueryData(queryKey(""), resources);
    const catalog = (search = "") => (
      <QueryClientProvider client={client}>
        <SkillResourceCollection
          wakerId={wakerId}
          category="开发"
          search={search}
          onInstall={() => undefined}
        />
      </QueryClientProvider>
    );
    const compare = vi.spyOn(String.prototype, "localeCompare");
    const comparisons = () =>
      compare.mock.calls.filter(([name]) => name.startsWith("目录技能 "))
        .length;
    const view = render(catalog());
    expect(screen.getByText("目录技能 24")).toBeVisible();
    expect(screen.queryByText("目录技能 25")).not.toBeInTheDocument();
    expect(comparisons()).toBeGreaterThan(0);

    compare.mockClear();
    expect(intersect).toBeDefined();
    act(() => intersect?.());
    expect(screen.getByText("目录技能 48")).toBeVisible();
    const paginationComparisons = comparisons();

    compare.mockClear();
    scene.active = false;
    view.rerender(catalog());
    expect(intersect).toBeUndefined();
    scene.active = true;
    view.rerender(catalog());
    expect(screen.getByText("目录技能 48")).toBeVisible();
    expect({
      paginationComparisons,
      visibilityComparisons: comparisons(),
    }).toEqual({
      paginationComparisons: 0,
      visibilityComparisons: 0,
    });

    const [first, ...remaining] = resources;
    if (!first) throw new Error("Missing catalog fixture");
    const updated = { skill: { ...first.skill, name: "目录技能 00" } };
    act(() => client.setQueryData(queryKey(""), [updated, ...remaining]));
    expect(await screen.findByText("目录技能 00")).toBeVisible();
    client.setQueryData(queryKey("60"), [updated, first]);
    view.rerender(catalog("60"));
    expect(screen.getByText("目录技能 60")).toBeVisible();
    expect(screen.queryByText("目录技能 00")).not.toBeInTheDocument();
  },
);
