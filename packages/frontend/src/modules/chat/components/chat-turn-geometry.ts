const messageRowSelector = "[data-message-id]";

export function indexTurnRows(
  viewport: HTMLElement,
  turnIds: readonly string[],
) {
  const byId = new Map(
    Array.from(
      viewport.querySelectorAll<HTMLElement>(messageRowSelector),
      (element) => [element.dataset.messageId, element] as const,
    ),
  );
  const rows = turnIds.flatMap((id, index) => {
    const element = byId.get(id);
    return element ? [{ element, index }] : [];
  });
  return { byId, rows };
}

export function changesTurnRows(record: MutationRecord): boolean {
  return (
    record.attributeName === "data-message-id" ||
    [...record.addedNodes, ...record.removedNodes].some(
      (node) =>
        node instanceof Element &&
        (node.matches(messageRowSelector) ||
          node.querySelector(messageRowSelector)),
    )
  );
}

/** Message order is monotonic, so locate the reading turn without measuring every row. */
export function readingTurnIndex(
  viewport: HTMLElement,
  rows: ReturnType<typeof indexTurnRows>["rows"],
  viewportHeight = viewport.clientHeight,
): number {
  const readingLine =
    viewport.getBoundingClientRect().top + viewportHeight * 0.3;
  let low = 0;
  let high = rows.length - 1;
  let activeIndex = 0;
  while (low <= high) {
    const middle = Math.floor((low + high) / 2);
    const row = rows[middle];
    if (!row) break;
    if (row.element.getBoundingClientRect().top <= readingLine) {
      activeIndex = row.index;
      low = middle + 1;
    } else high = middle - 1;
  }
  return activeIndex;
}
