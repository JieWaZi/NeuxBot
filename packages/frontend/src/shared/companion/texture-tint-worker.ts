import { tintRamp } from "@neuxbot/bloub/tint";
import type { TextureTintRequest } from "./texture-tint-client";

type TintAtlas = {
  canvas: OffscreenCanvas;
  context: OffscreenCanvasRenderingContext2D;
  grayscale: ImageData;
};

// 毛绒和粒子各自共用固定灰图集，换色后仍保留原始像素作为下一次的输入。
const atlases = new Map<string, TintAtlas>();

async function readAtlas(source: string): Promise<TintAtlas> {
  const cached = atlases.get(source);
  if (cached) return cached;
  const response = await fetch(source);
  if (!response.ok) throw new Error("companion: texture unavailable");
  const image = await createImageBitmap(await response.blob());
  try {
    const canvas = new OffscreenCanvas(image.width, image.height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("companion: canvas unavailable");
    context.drawImage(image, 0, 0);
    const grayscale = context.getImageData(0, 0, image.width, image.height);
    const atlas = { canvas, context, grayscale };
    atlases.set(source, atlas);
    return atlas;
  } finally {
    image.close();
  }
}

function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("companion: texture encoding failed"));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

async function tintTexture({ source, color }: TextureTintRequest) {
  const { canvas, context, grayscale } = await readAtlas(source);
  const tint = tintRamp(color);
  const pixels = context.createImageData(grayscale.width, grayscale.height);
  for (let index = 0; index < grayscale.data.length; index += 4) {
    const gray = (grayscale.data[index] ?? 0) * 3;
    pixels.data[index] = tint[gray] ?? 0;
    pixels.data[index + 1] = tint[gray + 1] ?? 0;
    pixels.data[index + 2] = tint[gray + 2] ?? 0;
    pixels.data[index + 3] = grayscale.data[index + 3] ?? 0;
  }
  context.putImageData(pixels, 0, 0);
  // PNG 保留图集的像素和透明度，且可更快完成高纹理图集的编码。
  return dataUrl(await canvas.convertToBlob({ type: "image/png" }));
}

globalThis.onmessage = async ({ data }: MessageEvent<TextureTintRequest>) => {
  const url = await tintTexture(data).catch(() => undefined);
  globalThis.postMessage(url);
};
