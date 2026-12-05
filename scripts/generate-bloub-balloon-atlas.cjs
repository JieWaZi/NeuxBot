const { app, BrowserWindow } = require("electron");
const { createRequire } = require("node:module");
const { mkdtempSync } = require("node:fs");
const { readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const frontend = join(__dirname, "../packages/frontend");
const frontendRequire = createRequire(join(frontend, "package.json"));
const colors = ["80c5b7", "e68ba7"];
const check = process.argv.includes("--check");
const compareNative = process.argv.includes("--compare-native");
const profile = mkdtempSync(join(tmpdir(), "neux-bloub-balloon-"));
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.on("window-all-closed", () => {});

const asDataUrl = (mime, bytes) =>
  `data:${mime};base64,${bytes.toString("base64")}`;

async function renderAtlases(shader, mask, colors, originals) {
  const { bakeBalloonMaterial } = await import(shader);
  const result = [];
  for (const color of colors) {
    result.push(await bakeBalloonMaterial(mask, `#${color}`));
  }
  if (!originals.length) return result;

  async function readPixels(url) {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { naturalWidth: width, naturalHeight: height } = image;
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.drawImage(image, 0, 0);
    return { width, height, rgba: ctx.getImageData(0, 0, width, height).data };
  }

  return Promise.all(
    result.map(async (url, index) => {
      const [native, saved] = await Promise.all([
        readPixels(url),
        readPixels(originals[index]),
      ]);
      if (native.width !== saved.width || native.height !== saved.height)
        throw new Error(`气球图集尺寸不一致 ${colors[index]}`);

      let differentPixels = 0;
      let maxRgbDifference = 0;
      let maxAlphaDifference = 0;
      for (let pixel = 0; pixel < native.rgba.length; pixel += 4) {
        let changed = false;
        for (let channel = 0; channel < 4; channel++) {
          const diff = Math.abs(
            native.rgba[pixel + channel] - saved.rgba[pixel + channel],
          );
          changed ||= diff > 0;
          if (channel === 3)
            maxAlphaDifference = Math.max(maxAlphaDifference, diff);
          else maxRgbDifference = Math.max(maxRgbDifference, diff);
        }
        if (changed) differentPixels++;
      }
      return {
        color: colors[index],
        width: native.width,
        height: native.height,
        differentPixels,
        maxRgbDifference,
        maxAlphaDifference,
      };
    }),
  );
}

async function main() {
  const files = colors.map((color) =>
    join(frontend, `src/shared/companion/assets/body-balloon-${color}.png`),
  );
  let window;
  try {
    const [shader, mask] = await Promise.all([
      readFile(frontendRequire.resolve("@neuxbot/bloub/balloon")),
      readFile(
        frontendRequire.resolve("@neuxbot/bloub/assets/body-balloon.svg"),
      ),
    ]);
    await app.whenReady();
    window = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, backgroundThrottling: false },
    });
    await window.loadURL("data:text/html,<title>Bloub balloon atlas</title>");
    const originals = compareNative
      ? await Promise.all(
          files.map(async (file) =>
            asDataUrl("image/png", await readFile(file)),
          ),
        )
      : [];
    const args = [
      asDataUrl("text/javascript", shader),
      asDataUrl("image/svg+xml", mask),
      colors,
      originals,
    ];
    const result = await window.webContents.executeJavaScript(
      `(${renderAtlases.toString()})(...${JSON.stringify(args)})`,
    );
    if (compareNative) {
      for (const atlas of result) console.log(JSON.stringify(atlas));
      return;
    }
    for (const [index, file] of files.entries()) {
      const dataUrl = result[index];
      const prefix = "data:image/png;base64,";
      if (!dataUrl.startsWith(prefix))
        throw new Error(`无法生成气球图集 ${colors[index]}`);
      const png = Buffer.from(dataUrl.slice(prefix.length), "base64");
      if (check) {
        if (!(await readFile(file)).equals(png))
          throw new Error(`气球图集已变化，请重新生成 ${file}`);
      } else {
        await writeFile(file, png);
      }
      console.log(`${colors[index]} ${png.byteLength} B`);
    }
  } finally {
    window?.destroy();
    await rm(profile, { recursive: true, force: true });
  }
}

main().then(
  () => app.exit(0),
  (error) => {
    console.error(error);
    app.exit(1);
  },
);
