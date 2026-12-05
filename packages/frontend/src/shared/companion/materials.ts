import { TEXTURES as materialTextures } from "@neuxbot/bloub/materials";
import particlesThumbnail from "./assets/body-particles-thumbnail.png";
import plushThumbnail from "./assets/body-plush-thumbnail.png";

export { materialTextures };
export type CompanionTextureResolution = "full" | "thumbnail";
export const navigationMaterialTextures = {
  plush: plushThumbnail,
  particles: particlesThumbnail,
  balloon: materialTextures.balloon,
};

/** 材质共用面部坐标；身体边界由 Bloub 绘图层统一校准。 */
export function materialViewBox(): string {
  return "-158 -158 316 316";
}
