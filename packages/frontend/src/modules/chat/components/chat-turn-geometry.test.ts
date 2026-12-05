import { describe, expect, it, vi } from "vitest";
import { indexTurnRows, readingTurnIndex } from "./chat-turn-geometry";

describe("reading turn geometry", () => {
  it("reuses one DOM scan and reads logarithmic geometry for successive scrolls over 200 turns", () => {
    const viewport = document.createElement("div");
    Object.defineProperty(viewport, "clientHeight", { value: 1000 });
    const measurements = vi.fn();
    const ids = Array.from({ length: 200 }, (_, index) => `message-${index}`);
    let scrollTop = 10_000;
    for (const [index, id] of ids.entries()) {
      const row = document.createElement("div");
      row.dataset.messageId = id;
      row.getBoundingClientRect = () => {
        measurements();
        return new DOMRect(0, index * 100 - scrollTop, 800, 100);
      };
      viewport.append(row);
    }
    const scan = vi.spyOn(viewport, "querySelectorAll");
    const { rows } = indexTurnRows(viewport, ids);
    expect(readingTurnIndex(viewport, rows)).toBe(103);
    scrollTop = 1_500;
    expect(readingTurnIndex(viewport, rows)).toBe(18);
    scrollTop = 18_000;
    expect(readingTurnIndex(viewport, rows)).toBe(183);
    expect(scan).toHaveBeenCalledTimes(1);
    expect(measurements.mock.calls.length).toBeLessThanOrEqual(24);
    viewport.replaceChildren();
    expect(readingTurnIndex(viewport, indexTurnRows(viewport, ids).rows)).toBe(
      0,
    );
  });
});
