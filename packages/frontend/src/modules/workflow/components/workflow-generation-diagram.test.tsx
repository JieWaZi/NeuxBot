import { render } from "@testing-library/react";
import { expect, it } from "vitest";
import { WorkflowGenerationDiagram } from "./workflow-generation-diagram";

it("工作流生成只轻微点亮骨架，不显示深色扫描带、光斑或处理边框", () => {
  const { container, rerender } = render(
    <WorkflowGenerationDiagram
      motionEnabled
      progress={0.2}
      appearances={[0.9, 1, 1]}
    />,
  );
  const diagram = container.querySelector("svg");
  expect(
    container.querySelectorAll("[data-workflow-loading-phase]"),
  ).toHaveLength(3);
  expect(
    container.querySelector(
      "filter, circle, linearGradient, rect[stroke-width], .stroke-accent, .fill-accent, [data-workflow-loading-phase][opacity]",
    ),
  ).toBeNull();
  const firstFrame = diagram?.innerHTML;
  rerender(<WorkflowGenerationDiagram motionEnabled progress={0.7} />);
  expect(diagram?.innerHTML).not.toBe(firstFrame);
  rerender(<WorkflowGenerationDiagram progress={0.2} />);
  const still = diagram?.innerHTML;
  rerender(<WorkflowGenerationDiagram progress={0.7} />);
  expect(diagram?.innerHTML).toBe(still);
});
