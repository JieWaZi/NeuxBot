import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { URL } from "node:url";
import { build, createServer } from "vite";
import { bloubTexturePreload } from "./bloub-assets.ts";

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(path.join(tmpdir(), "neuxbot-bloub-assets-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const frontend = path.join(root, "packages/frontend");
  const renderer = path.join(root, "desktop");
  const dependency = path.join(root, "node_modules/@neuxbot/bloub");
  const assets = path.join(dependency, "neuxbot/materials");
  const localAssets = path.join(frontend, "src/shared/companion/assets");
  await mkdir(localAssets, { recursive: true });
  await mkdir(renderer, { recursive: true });
  await mkdir(assets, { recursive: true });
  await mkdir(path.join(dependency, "neuxbot/src/materials"), {
    recursive: true,
  });
  await writeFile(path.join(frontend, "package.json"), '{"private":true}');
  await writeFile(
    path.join(dependency, "package.json"),
    JSON.stringify({
      name: "@neuxbot/bloub",
      type: "module",
      exports: {
        "./materials": "./neuxbot/src/materials/catalogue.ts",
        "./assets/*": "./neuxbot/materials/*",
      },
    }),
  );
  await writeFile(path.join(assets, "body-plush.png"), Buffer.alloc(8192, 1));
  await writeFile(
    path.join(assets, "body-balloon.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg"><rect width="8" height="8"/>${" ".repeat(8192)}</svg>`,
  );
  await writeFile(
    path.join(assets, "body-particles.svg"),
    `<svg xmlns="http://www.w3.org/2000/svg">${" ".repeat(8192)}</svg>`,
  );
  await writeFile(
    path.join(localAssets, "body-particles.png"),
    Buffer.alloc(8192, 3),
  );
  await writeFile(
    path.join(dependency, "neuxbot/src/materials/catalogue.ts"),
    `export const TEXTURES = {
      plush: new URL("../../materials/body-plush.png", import.meta.url).href,
      balloon: new URL("../../materials/body-balloon.svg", import.meta.url).href,
      particles: new URL("../../materials/body-particles.svg", import.meta.url).href,
    };`,
  );
  const desktopHTML = await readFile(
    new URL("../../desktop/index.html", import.meta.url),
    "utf8",
  );
  const preload = desktopHTML.match(/<link\s+rel="preload"[\s\S]*?\/>/)?.[0];
  assert.ok(preload);
  const html = `<!doctype html><html><head>${preload}</head><body><script type="module" src="/main.ts"></script></body></html>`;
  await writeFile(path.join(renderer, "index.html"), html);
  await writeFile(
    path.join(renderer, "main.ts"),
    `import { TEXTURES } from "@neuxbot/bloub/materials";
     globalThis.textures = TEXTURES;
     import("@neuxbot/bloub/materials").then(x => globalThis.again = x.TEXTURES);`,
  );
  return { root, frontend, renderer, html };
}

test("Bloub 首帧预载共用软胶素材，粒子仅发布透明栅格图集", async (t) => {
  const { frontend, renderer } = await fixture(t);
  for (const base of ["./", "/"]) {
    const result = await build({
      root: renderer,
      configFile: false,
      logLevel: "silent",
      base,
      plugins: [bloubTexturePreload(frontend)],
      build: { write: false },
    });
    const assets = result.output.filter(
      (item) =>
        item.type === "asset" &&
        /body-(plush|particles|balloon)/.test(item.fileName),
    );
    assert.equal(assets.length, 3);
    const plush = assets.find((item) => item.fileName.includes("body-plush"));
    const particles = assets.find((item) =>
      item.fileName.includes("body-particles"),
    );
    const balloon = assets.find((item) =>
      item.fileName.includes("body-balloon"),
    );
    assert.ok(plush && particles && balloon);
    assert.ok(particles.fileName.endsWith(".png"));
    assert.deepEqual(Buffer.from(particles.source), Buffer.alloc(8192, 3));
    const html = String(
      result.output.find((item) => item.fileName === "index.html").source,
    );
    assert.ok(html.includes(`href="${base}${balloon.fileName}"`));
    const javascript = result.output
      .filter((item) => item.type === "chunk")
      .map((item) => item.code)
      .join("\n");
    assert.ok(javascript.includes(path.basename(plush.fileName)));
    assert.ok(javascript.includes(path.basename(particles.fileName)));
    assert.ok(javascript.includes(path.basename(balloon.fileName)));
    assert.ok(!javascript.includes("data:image"));
  }
});

test("Bloub 开发时预载和纹理使用同一个软胶 URL，粒子对应新图集", async (t) => {
  const { root, frontend, renderer, html } = await fixture(t);
  const server = await createServer({
    root: renderer,
    configFile: false,
    logLevel: "silent",
    plugins: [bloubTexturePreload(frontend)],
    optimizeDeps: { exclude: ["@neuxbot/bloub"] },
    server: { middlewareMode: true, fs: { allow: [root] } },
  });
  try {
    const page = await server.transformIndexHtml("/", html);
    const main = await server.transformRequest("/main.ts");
    await server.waitForRequestsIdle();
    const imported = main.code.match(/from "([^"]+)"/)?.[1];
    assert.ok(imported);
    const catalogue = await server.transformRequest(imported);
    const textureURL = catalogue.code.match(/balloon: new URL\("([^"]+)"/)?.[1];
    assert.ok(textureURL?.startsWith("/@fs/"));
    assert.ok(page.includes(`href="${textureURL}"`));
    assert.match(
      catalogue.code,
      /particles: new URL\("[^"]+\/body-particles\.png"/,
    );
  } finally {
    await server.close();
  }
});
