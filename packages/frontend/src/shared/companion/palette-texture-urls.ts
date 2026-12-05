export const paletteTextureUrls = import.meta.glob<string>(
  ["./assets/palette/*.png", "./assets/thumbnails/*.png"],
  { eager: true, import: "default", query: "?url" },
);
