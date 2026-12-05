import { afterEach, expect, it, vi } from "vitest";
import { observeContentPresentation } from "./content-presentation";

const nextFrame = async () => {
  await Promise.resolve();
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
};

function stubIntersection() {
  let deliver: IntersectionObserverCallback;
  const observe = vi.fn<(target: Element) => void>();
  const unobserve = vi.fn<(target: Element) => void>();
  const disconnect = vi.fn();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(callback: IntersectionObserverCallback) {
        deliver = callback;
      }
      observe = observe;
      unobserve = unobserve;
      disconnect = disconnect;
    },
  );
  return {
    observe,
    unobserve,
    disconnect,
    show: (target: Element, rectangle = new DOMRect(0, 0, 100, 32)) =>
      deliver(
        [
          {
            target,
            isIntersecting: true,
            intersectionRect: rectangle,
          } as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      ),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps 500 registered targets across unrelated mutations and relevant scrolls", async () => {
  const observer = stubIntersection();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const root = document.createElement("section");
  const sibling = document.createElement("aside");
  const rows = Array.from({ length: 500 }, () => {
    const row = document.createElement("p");
    row.dataset.readable = "true";
    return row;
  });
  root.append(...rows);
  document.body.append(root, sibling);
  const scan = vi.spyOn(root, "querySelectorAll");
  const measure = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect");
  measure.mockReturnValue(new DOMRect(0, 0, 100, 32));
  const change = vi.fn();
  const present = vi.fn();
  const dispose = observeContentPresentation({
    root,
    selector: "[data-readable]",
    onVisible: present,
    onChange: change,
  });
  try {
    expect(scan).toHaveBeenCalledTimes(1);
    expect(observer.observe).toHaveBeenCalledTimes(500);
    const first = rows[0];
    if (!first) throw new Error("Missing first reading target");
    observer.show(first);
    expect(present).toHaveBeenCalledExactlyOnceWith(first);
    scan.mockClear();
    measure.mockClear();
    change.mockClear();
    sibling.dataset.unrelated = "change";
    sibling.append(document.createElement("div"));
    sibling.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(scan).not.toHaveBeenCalled();
    expect(change).not.toHaveBeenCalled();
    expect(measure).not.toHaveBeenCalled();

    first.className = "streaming";
    first.style.opacity = "0.9";
    first.textContent = "正文增长";
    const addition = document.createElement("article");
    addition.append(document.createElement("p"));
    root.append(addition);
    await nextFrame();
    expect(scan).not.toHaveBeenCalled();
    expect(observer.observe).toHaveBeenCalledTimes(500);
    change.mockClear();
    measure.mockClear();

    for (let index = 0; index < 3; index += 1) {
      root.dispatchEvent(new Event("scroll"));
      await nextFrame();
    }
    expect(scan).not.toHaveBeenCalled();
    expect(change).toHaveBeenCalledTimes(3);
    const readingTargets = new Set<HTMLElement>(rows);
    expect(
      measure.mock.contexts.filter(
        (element) =>
          element instanceof HTMLElement && readingTargets.has(element),
      ),
    ).toEqual([first, first, first]);
    expect(present).toHaveBeenCalledTimes(1);

    const body = addition.firstElementChild;
    body?.setAttribute("data-readable", "true");
    await nextFrame();
    expect(observer.observe).toHaveBeenLastCalledWith(body);
    addition.remove();
    if (body) sibling.append(body);
    await nextFrame();
    expect(observer.unobserve).toHaveBeenCalledExactlyOnceWith(body);
    expect(scan).not.toHaveBeenCalled();
  } finally {
    dispose();
    root.remove();
    sibling.remove();
  }
});

it("observes delayed and changed targets and honors clipping, ancestry, focus and disposal", async () => {
  const observer = stubIntersection();
  const focus = vi.spyOn(document, "hasFocus").mockReturnValue(false);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(0, 0, 100, 32),
  );
  const clip = document.createElement("div");
  clip.style.overflowY = "hidden";
  clip.getBoundingClientRect = () => new DOMRect(0, 100, 100, 32);
  const root = document.createElement("section");
  clip.append(root);
  document.body.append(clip);
  const present = vi.fn();
  const dispose = observeContentPresentation({
    root,
    selector: "[data-sequence] [data-readable]",
    onVisible: present,
  });
  const row = document.createElement("article");
  const body = document.createElement("p");
  body.dataset.readable = "true";
  row.append(body);
  try {
    root.append(row);
    await nextFrame();
    expect(observer.observe).not.toHaveBeenCalled();
    row.dataset.sequence = "1";
    await nextFrame();
    expect(observer.observe).toHaveBeenCalledExactlyOnceWith(body);
    observer.show(body, new DOMRect(0, 0, 100, 0));
    expect(present).not.toHaveBeenCalled();
    observer.show(body);
    expect(present).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    window.dispatchEvent(new Event("focus"));
    expect(present).not.toHaveBeenCalled();
    clip.style.overflowY = "visible";
    await nextFrame();
    expect(present).toHaveBeenCalledExactlyOnceWith(body);

    clip.hidden = true;
    await nextFrame();
    clip.hidden = false;
    await nextFrame();
    expect(present.mock.calls).toEqual([[body], [body]]);
    delete row.dataset.sequence;
    await nextFrame();
    expect(observer.unobserve).toHaveBeenCalledExactlyOnceWith(body);
    clip.dataset.sequence = "2";
    await nextFrame();
    expect(observer.observe.mock.calls).toEqual([[body], [body]]);
    row.remove();
    observer.show(body);
    expect(present).toHaveBeenCalledTimes(2);
  } finally {
    dispose();
    clip.remove();
  }
  root.dispatchEvent(new Event("scroll"));
  window.dispatchEvent(new Event("focus"));
  observer.show(body);
  expect(observer.disconnect).toHaveBeenCalledTimes(1);
  expect(present).toHaveBeenCalledTimes(2);
});

it("reevaluates a complex selector on local changes without a scroll scan", async () => {
  const observer = stubIntersection();
  const root = document.createElement("section");
  const row = document.createElement("article");
  const body = document.createElement("p");
  row.append(body);
  root.append(row);
  document.body.append(root);
  const dispose = observeContentPresentation({
    root,
    selector: "article.shown > p",
    onVisible: vi.fn(),
  });
  try {
    expect(observer.observe).not.toHaveBeenCalled();
    row.classList.add("shown");
    await nextFrame();
    expect(observer.observe).toHaveBeenCalledExactlyOnceWith(body);
    const scan = vi.spyOn(root, "querySelectorAll");
    root.dispatchEvent(new Event("scroll"));
    await nextFrame();
    expect(scan).not.toHaveBeenCalled();
  } finally {
    dispose();
    root.remove();
  }
});
