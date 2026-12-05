import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { normalizePath } from "vite";
import type { Plugin } from "vite";

const welcomeTexture = "@neuxbot/bloub/assets/body-balloon.svg";
const particleTexture = "@neuxbot/bloub/assets/body-particles.svg";

/** HTML 资产不经过包解析器；先解析公开导出，再由 Vite 与纹理模块共用资产。 */
export function bloubTexturePreload(frontendDirectory: string): Plugin {
  const frontendRequire = createRequire(
    path.join(frontendDirectory, "package.json"),
  );
  const catalogue = frontendRequire.resolve("@neuxbot/bloub/materials");
  const catalogueDirectory = path.dirname(catalogue);
  const particleSource = normalizePath(
    path.relative(catalogueDirectory, frontendRequire.resolve(particleTexture)),
  );
  const particleRaster = normalizePath(
    path.relative(
      catalogueDirectory,
      path.join(
        frontendDirectory,
        "src/shared/companion/assets/body-particles.png",
      ),
    ),
  );
  return {
    name: "neuxbot-bloub-texture-preload",
    enforce: "pre",
    async load(id) {
      if (normalizePath(id.split("?")[0] ?? "") !== normalizePath(catalogue))
        return;
      // 目录仍由 Bloub 提供。粒子素材需使用可在 Worker 中解码的同尺寸透明图集。
      const code = await readFile(catalogue, "utf8");
      if (!code.includes(particleSource))
        this.error(`Bloub 图集地址已变化 ${particleSource}`);
      return code.replace(particleSource, particleRaster);
    },
    transformIndexHtml: {
      order: "pre",
      handler(html, context) {
        if (!html.includes(welcomeTexture)) return;
        const texture = frontendRequire.resolve(welcomeTexture);
        const href = context.server
          ? `/@fs/${normalizePath(texture).replace(/^\//, "")}`
          : normalizePath(
              path.relative(path.dirname(context.filename), texture),
            );
        return html.replace(welcomeTexture, href);
      },
    },
  };
}
