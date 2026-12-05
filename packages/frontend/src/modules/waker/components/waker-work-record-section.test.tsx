import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import "@/shared/i18n";

import { WakerWorkRecordSection } from "./waker-work-record-section";

describe("WakerWorkRecordSection", () => {
  it("展示工作记录接口返回的自动任务总数", async () => {
    render(
      <WakerWorkRecordSection
        workRecordQuery={{
          data: { activeChats: 1, totalChats: 2, totalAutomaticTasks: 3 },
          isPending: false,
          isError: false,
        }}
      />,
    );

    const taskLabel = await screen.findByText("自动任务");
    const taskStat = taskLabel.closest("div.min-w-0");
    expect(taskStat).toBeInstanceOf(HTMLElement);
    if (!(taskStat instanceof HTMLElement)) return;
    expect(within(taskStat).getByText("3")).toBeInTheDocument();
  });
});
