import {
  render,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { ThemeProvider, useTheme } from "@/shared/theme";
import { PluginIcon } from "./plugin-icon";

afterEach(cleanup);
it("无品牌图的插件复用分类颜色与图标，未分类统一使用积木", () => {
  const view = render(<PluginIcon category="设计" />);
  expect(view.container.firstElementChild).toHaveClass(
    "bg-resource-category-design",
  );
  expect(view.container.querySelector("svg")).toHaveClass("lucide-swatch-book");
  view.rerender(<PluginIcon />);
  expect(view.container.firstElementChild).toHaveClass(
    "bg-resource-category-tools",
  );
  expect(view.container.querySelector("svg")).toHaveClass("lucide-blocks");
});
it("uses only the supplied package icon for catalog, detail and install sizes", () => {
  const icon = "data:image/png;base64,iVBORw0KGgo=";
  const { container, rerender } = render(<PluginIcon pkg={{ icon }} />);
  expect(container.querySelector("img")).toHaveAttribute("src", icon);
  rerender(<PluginIcon pkg={{ manifest: { name: "no-icon" } }} hero />);
  expect(container.querySelector("img")).not.toBeInTheDocument();
});
it("keeps a single declared icon visible in both themes", () => {
  const icon = "data:image/png;base64,default";
  const { container } = render(
    <PluginIcon pkg={{ presentation: { icons: { default: icon } } }} />,
  );
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.querySelector("img")).toHaveAttribute("src", icon);
  expect(container.querySelector("img")).not.toHaveClass("dark:hidden");
});
it("mounts one theme asset and falls back when only the dark asset exists", () => {
  const light = "data:image/png;base64,light",
    dark = "data:image/png;base64,dark";
  const { container, rerender } = render(
    <PluginIcon pkg={{ presentation: { icons: { default: light, dark } } }} />,
  );
  const images = container.querySelectorAll("img");
  expect(images).toHaveLength(1);
  expect(images[0]).toHaveAttribute("src", light);
  rerender(<PluginIcon pkg={{ presentation: { icons: { dark } } }} />);
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.querySelector("img")).not.toHaveClass("dark:hidden");
});
it("uses browse theme icons ahead of the legacy single-icon fallback", () => {
  const light = "data:image/png;base64,light";
  const dark = "data:image/png;base64,dark";
  const { container, rerender } = render(
    <PluginIcon
      icon={light}
      icons={{ default: light, dark }}
      size="navigation"
    />,
  );
  const images = container.querySelectorAll("img");
  expect(images).toHaveLength(1);
  expect(images[0]).toHaveAttribute("src", light);

  rerender(<PluginIcon icon={light} icons={{ default: light }} />);
  expect(container.querySelectorAll("img")).toHaveLength(1);
  expect(container.querySelector("img")).not.toHaveClass("dark:hidden");
});

it("switches the one image with the application theme and loads catalog images lazily", async () => {
  const light = "data:image/png;base64,light";
  const dark = "data:image/png;base64,dark";
  function SwitchTheme() {
    const { setMode } = useTheme();
    return <button onClick={() => setMode("dark")}>Change theme</button>;
  }
  const preference = "bot.ui.theme";
  const original = localStorage.getItem(preference);
  const applied = document.documentElement.getAttribute("data-theme");
  const originalColorScheme = document.documentElement.style.colorScheme;
  localStorage.setItem(preference, "light");
  try {
    const { container } = render(
      <ThemeProvider>
        <SwitchTheme />
        <PluginIcon icons={{ default: light, dark }} />
      </ThemeProvider>,
    );
    const image = container.querySelector("img");
    expect(image).toHaveAttribute("src", light);
    expect(image).toHaveAttribute("loading", "lazy");
    fireEvent.click(screen.getByRole("button", { name: "Change theme" }));
    await waitFor(() => expect(image).toHaveAttribute("src", dark));
    expect(container.querySelectorAll("img")).toHaveLength(1);
  } finally {
    if (original === null) localStorage.removeItem(preference);
    else localStorage.setItem(preference, original);
    if (applied === null)
      document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", applied);
    document.documentElement.style.colorScheme = originalColorScheme;
  }
});
