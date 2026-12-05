import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const frontend = new URL("../packages/frontend/", import.meta.url);
const frontendRequire = createRequire(new URL("package.json", frontend));
// 复用项目已锁定的 Skia 绘图库栅格化原图集并烘焙预设色。
const pdfRequire = createRequire(
  frontendRequire.resolve("pdfjs-dist/package.json"),
);
const { createCanvas, loadImage } = pdfRequire("@napi-rs/canvas");
const directory = new URL("src/shared/companion/assets/", frontend);
const check = process.argv.includes("--check");
const materialImage = async (name) =>
  loadImage(
    await readFile(frontendRequire.resolve(`@neuxbot/bloub/assets/${name}`)),
  );
const readAtlas = async (name) =>
  loadImage(await readFile(new URL(name, directory)));

async function writeAtlas(name, image, scale = 1) {
  const canvas = createCanvas(image.width * scale, image.height * scale);
  const context = canvas.getContext("2d");
  if (scale < 1) context.imageSmoothingQuality = "high";
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  await savePng(name, canvas);
}

async function savePng(name, canvas) {
  const output = new URL(name, directory);
  const png = await canvas.encode("png");
  if (check) {
    if (!(await readFile(output)).equals(png))
      throw new Error(`图集已变化，请重新生成 ${name}`);
  } else {
    await writeFile(output, png);
  }
}

// 与运行时 Worker 使用同一份上游色阶和调色板，任意自定义色仍在运行时生成。
const bundle = await build({
  stdin: {
    contents: `export { PALETTE } from "@neuxbot/bloub/materials";
               export { tintRamp } from "@neuxbot/bloub/tint";`,
    resolveDir: fileURLToPath(frontend),
  },
  bundle: true,
  format: "esm",
  write: false,
  define: {
    "import.meta.url": JSON.stringify(
      pathToFileURL(frontendRequire.resolve("@neuxbot/bloub/materials")).href,
    ),
  },
});
const { PALETTE, tintRamp } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].contents).toString("base64")}`
);

async function writePalette(material, image, target) {
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  const gray = context.getImageData(0, 0, image.width, image.height).data;
  const tinted = context.createImageData(image.width, image.height);
  for (const color of PALETTE) {
    const ramp = tintRamp(color);
    for (let i = 0; i < gray.length; i += 4) {
      const offset = gray[i] * 3;
      tinted.data[i] = ramp[offset];
      tinted.data[i + 1] = ramp[offset + 1];
      tinted.data[i + 2] = ramp[offset + 2];
      tinted.data[i + 3] = gray[i + 3];
    }
    context.putImageData(tinted, 0, 0);
    await savePng(`${target}/${material}-${color.slice(1)}.png`, canvas);
  }
}

if (!check) {
  await mkdir(new URL("thumbnails/", directory), { recursive: true });
  await mkdir(new URL("palette/", directory), { recursive: true });
}
const particles = await materialImage("body-particles.svg");
const plush = await materialImage("body-plush.png");
await writeAtlas("body-particles.png", particles);
await writeAtlas("body-particles-thumbnail.png", particles, 0.5);
await writeAtlas("body-plush-thumbnail.png", plush, 0.5);
await writePalette(
  "plush",
  await readAtlas("body-plush-thumbnail.png"),
  "thumbnails",
);
await writePalette(
  "particles",
  await readAtlas("body-particles-thumbnail.png"),
  "thumbnails",
);
await writePalette("plush", plush, "palette");
await writePalette(
  "particles",
  await readAtlas("body-particles.png"),
  "palette",
);
