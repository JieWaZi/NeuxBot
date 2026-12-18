import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ResourceGradient } from "./resource-gradient";

const loseContext = vi.fn();
const colors = vi.fn();
const coordinates = vi.fn();
const context = vi.fn();
let rect: DOMRect;
let reduced: MediaQueryList;

beforeEach(() => {
  vi.clearAllMocks();
  document.documentElement.dataset.theme = "light";
  rect = new DOMRect(0, 0, 880, 160);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    () => rect,
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  reduced = Object.assign(new EventTarget(), {
    matches: false,
    media: "(prefers-reduced-motion: reduce)",
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  });
  vi.stubGlobal("matchMedia", () => reduced);
  context.mockReturnValue({
    createProgram: () => ({}),
    createBuffer: () => ({}),
    createShader: () => ({}),
    shaderSource: vi.fn(),
    compileShader: vi.fn(),
    attachShader: vi.fn(),
    linkProgram: vi.fn(),
    getProgramParameter: () => true,
    useProgram: vi.fn(),
    bindBuffer: vi.fn(),
    bufferData: vi.fn(),
    getAttribLocation: () => 0,
    enableVertexAttribArray: vi.fn(),
    vertexAttribPointer: vi.fn(),
    getUniformLocation: (_program: unknown, name: string) => name,
    uniform1f: vi.fn(),
    uniform2f: coordinates,
    uniform3fv: colors,
    viewport: vi.fn(),
    drawArrays: vi.fn(),
    readPixels: vi.fn(),
    getExtension: () => ({ loseContext }),
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
    context,
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.theme;
});

it.each([
  ["1inch", "iris", 3.7, 1.9],
  ["Feishu", "lagoon", 0, 0],
  ["Slack", "apricot", -2.3, 4.1],
] as const)(
  "keeps one stable %s backdrop across renders",
  (seed, variant, x, y) => {
    const { container, rerender, unmount } = render(
      <ResourceGradient seed={seed} />,
    );
    const gradient = container.querySelector("[data-gradient]");
    expect(gradient).toHaveAttribute("data-gradient", variant);
    expect(gradient).toHaveAttribute("aria-hidden", "true");
    expect(coordinates).toHaveBeenCalledWith("uOffset", x, y);
    rerender(<ResourceGradient seed={seed} />);
    expect(container.querySelectorAll("canvas")).toHaveLength(1);
    expect(context).toHaveBeenCalledTimes(1);
    unmount();
    expect(loseContext).toHaveBeenCalledTimes(1);
  },
);

it("updates the palette in place on theme changes", async () => {
  render(<ResourceGradient seed="1inch" />);
  expect(colors).toHaveBeenCalledWith("uC0", [248 / 255, 247 / 255, 1]);
  document.documentElement.dataset.theme = "dark";
  await waitFor(() =>
    expect(colors).toHaveBeenCalledWith("uC0", [17 / 255, 17 / 255, 19 / 255]),
  );
  expect(context).toHaveBeenCalledTimes(1);
});

it("releases the canvas offscreen, while hidden and on reduced motion changes", async () => {
  const visibility = vi
    .spyOn(document, "visibilityState", "get")
    .mockReturnValue("visible");
  const { container } = render(<ResourceGradient seed="Feishu" />);
  const fallback = container.querySelector(".ui-irg-fallback");
  expect(fallback).toBeInTheDocument();
  rect = new DOMRect(0, -200, 880, 160);
  window.dispatchEvent(new Event("resize"));
  await waitFor(() => expect(loseContext).toHaveBeenCalledTimes(1));
  expect(container.querySelector("canvas")).toBeNull();
  rect = new DOMRect(0, 0, 880, 160);
  window.dispatchEvent(new Event("resize"));
  await waitFor(() => expect(context).toHaveBeenCalledTimes(2));

  visibility.mockReturnValue("hidden");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(loseContext).toHaveBeenCalledTimes(2);
  visibility.mockReturnValue("visible");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(context).toHaveBeenCalledTimes(3);

  Object.assign(reduced, { matches: true });
  act(() => {
    reduced.dispatchEvent(new Event("change"));
  });
  expect(loseContext).toHaveBeenCalledTimes(3);
  expect(container.querySelector("canvas")).toBeNull();
  expect(fallback).toBeInTheDocument();
});

it("keeps the CSS gradient without creating WebGL in reduced motion", () => {
  Object.assign(reduced, { matches: true });
  const { container } = render(<ResourceGradient seed="Slack" />);
  expect(container.querySelector(".ui-irg-fallback")).toBeInTheDocument();
  expect(context).not.toHaveBeenCalled();
});
