import { act, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import "@/shared/i18n";
import { WorkflowResourceCollection } from "./workflow-route-entry";

const { activeScene, loadCollection, loadDetail } = vi.hoisted(() => ({
  activeScene: vi.fn(() => false),
  loadCollection: vi.fn(),
  loadDetail: vi.fn(),
}));

vi.mock("@/shared/workspace/app-scene-workspace", () => ({
  useRouteSceneActive: activeScene,
}));

vi.mock("./pages/workflow-list-page", () => {
  loadCollection();
  return {
    WorkflowResourceCollection: ({ search }: { search: string }) => (
      <p>工作流目录 {search}</p>
    ),
  };
});

vi.mock("./pages/workflow-detail-page", () => {
  loadDetail();
  return { WorkflowDetailPage: () => <p>工作流详情</p> };
});

it("目录首次激活才独立加载，显示最新筛选并复用已完成的模块", async () => {
  const view = render(
    <WorkflowResourceCollection search="旧筛选" filters={null} />,
  );
  await act(() => vi.dynamicImportSettled());
  expect(loadCollection).not.toHaveBeenCalled();
  expect(loadDetail).not.toHaveBeenCalled();

  activeScene.mockReturnValue(true);
  view.rerender(<WorkflowResourceCollection search="新筛选" filters={null} />);
  expect(screen.getByRole("status")).toHaveAttribute("aria-busy", "true");
  await act(() => vi.dynamicImportSettled());
  expect(screen.getByText("工作流目录 新筛选")).toBeVisible();
  expect(loadCollection).toHaveBeenCalledTimes(1);
  expect(loadDetail).not.toHaveBeenCalled();

  view.unmount();
  render(<WorkflowResourceCollection search="重新打开" filters={null} />);
  expect(screen.getByText("工作流目录 重新打开")).toBeVisible();
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
});
