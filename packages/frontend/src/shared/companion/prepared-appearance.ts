import { useEffect, useMemo, useState } from "react";
import { materialTexture } from "@neuxbot/bloub/material-texture";
import {
  avatarColors,
  companionAppearance,
  companionAvatar,
  type AvatarMaterial,
  type CompanionAppearance,
} from "./appearance";
import {
  materialTextures,
  navigationMaterialTextures,
  type CompanionTextureResolution,
} from "./materials";
import { requestTextureTint } from "./texture-tint-client";

type LoadedTexture = {
  status: "ready";
  url: string;
  image: HTMLImageElement;
};
type PreparedTexture = LoadedTexture | { status: "error" };
type TextureEntry = {
  pending: Promise<PreparedTexture>;
  controller: AbortController;
  consumers: number;
  prewarming?: true;
  ready?: LoadedTexture;
};
type PreparedAppearance = {
  request: string;
  appearance: CompanionAppearance;
  status: "pending" | "preview" | "ready" | "error";
  texture?: string;
};

// 目录缩略图按工作区生命周期保留，其他就绪图集沿用最近使用上限。
const textures = new Map<string, TextureEntry>();
const navigationRetains = new Map<string, number>();
const readyKeys = new Set<string>();
const READY_TEXTURE_LIMIT = 12;
const textureKey = (source: string, color: string) => `${source}|${color}`;
// 看板固定色沿用相同的 Bloub 着色结果，首次显示时直接解码透明图集。
const bakedBalloonTextures = import.meta.glob<string>(
  "./assets/body-balloon-*.png",
  { eager: true, import: "default", query: "?url" },
);
const paletteColors = new Set<string>(avatarColors);
// 生产索引只有带版本的 URL。开发模式直接寻址，避免 Vite 为每张图片加载一个 JS 模块。
const paletteUrls = import.meta.env.PROD
  ? import("./palette-texture-urls").then(
      (module) => module.paletteTextureUrls,
      (): Record<string, string> => ({}),
    )
  : undefined;

function retainReady(key: string) {
  readyKeys.delete(key);
  if (navigationRetains.has(key)) return;
  readyKeys.add(key);
  if (readyKeys.size <= READY_TEXTURE_LIMIT) return;
  const oldest = readyKeys.values().next().value;
  if (oldest === undefined) return;
  readyKeys.delete(oldest);
  textures.delete(oldest);
}

function decode(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  if (typeof image.decode === "function") {
    image.src = url;
    return image.decode().then(() => image);
  }
  return new Promise((resolve, reject) => {
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("companion: texture unavailable"));
    image.src = url;
  });
}

async function loadTexture(
  source: string,
  color: string,
  material: AvatarMaterial,
  signal: AbortSignal,
): Promise<PreparedTexture> {
  const colorHex = color.slice(1);
  const directory =
    source === materialTextures[material] ? "palette" : "thumbnails";
  let baked: string | undefined;
  if (material === "balloon") {
    baked = bakedBalloonTextures[`./assets/body-balloon-${colorHex}.png`];
  } else if (paletteColors.has(color)) {
    const path = `./assets/${directory}/${material}-${colorHex}.png`;
    baked = paletteUrls
      ? (await paletteUrls)[path]
      : new URL(/* @vite-ignore */ path, import.meta.url).href;
    signal.throwIfAborted();
  }
  if (baked) {
    const image = await decode(baked).catch(() => undefined);
    signal.throwIfAborted();
    if (image) return { status: "ready", url: baked, image };
  }
  const pendingTint =
    material === "balloon"
      ? undefined
      : requestTextureTint({ source, color }, signal);
  const tinted = pendingTint ? await pendingTint : undefined;
  signal.throwIfAborted();
  const url = tinted ?? (await materialTexture(material, color));
  signal.throwIfAborted();
  return { status: "ready", url, image: await decode(url) };
}

function prepareTexture(
  source: string,
  color: string,
  material: AvatarMaterial,
): TextureEntry {
  const key = textureKey(source, color);
  const cached = textures.get(key);
  if (cached) {
    if (cached.ready) retainReady(key);
    return cached;
  }
  const controller = new AbortController();
  const { signal } = controller;
  const entry: TextureEntry = {
    controller,
    consumers: 0,
    pending: loadTexture(source, color, material, signal)
      .catch((): PreparedTexture => ({ status: "error" }))
      .then((result) => {
        if (textures.get(key) !== entry) return result;
        if (result.status === "ready") {
          entry.ready = result;
          retainReady(key);
        } else textures.delete(key);
        return result;
      }),
  };
  textures.set(key, entry);
  return entry;
}

function retainTexture(
  source: string,
  color: string,
  material: AvatarMaterial,
) {
  const entry = prepareTexture(source, color, material);
  entry.consumers++;
  let retained = true;
  return {
    entry,
    release() {
      if (!retained) return;
      retained = false;
      entry.consumers--;
      if (
        entry.consumers ||
        entry.ready ||
        entry.prewarming ||
        material === "balloon"
      )
        return;
      // 同一提交中卸载再挂载时允许接续已有请求。
      queueMicrotask(() => {
        const key = textureKey(source, color);
        if (
          entry.consumers ||
          entry.ready ||
          entry.prewarming ||
          textures.get(key) !== entry
        )
          return;
        textures.delete(key);
        entry.controller.abort();
      });
    },
  };
}

function completed(
  request: string,
  appearance: CompanionAppearance,
  texture: PreparedTexture,
  status: PreparedAppearance["status"] = texture.status,
): PreparedAppearance {
  return {
    request,
    appearance,
    status,
    texture: texture.status === "ready" ? texture.url : undefined,
  };
}

function sameAppearance(left: PreparedAppearance, right: PreparedAppearance) {
  return (
    left.request === right.request &&
    left.status === right.status &&
    left.texture === right.texture
  );
}

function appearanceTextureSource(
  { material, color }: CompanionAppearance,
  resolution: CompanionTextureResolution,
) {
  const full = materialTextures[material];
  if (resolution === "full") return full;
  const thumbnail = navigationMaterialTextures[material];
  if (textures.has(textureKey(thumbnail, color))) return thumbnail;
  return textures.get(textureKey(full, color))?.ready ? full : thumbnail;
}

/** 目录和头像组件共用同一份解码结果与在途任务。 */
export function prewarmNavigationAvatar(avatar: string): Promise<void> {
  const { material, color } = companionAppearance(avatar);
  const entry = prepareTexture(
    navigationMaterialTextures[material],
    color,
    material,
  );
  entry.prewarming = true;
  return entry.pending.then(() => undefined);
}

export function retainNavigationAvatarTextures(avatars: readonly string[]) {
  const keys = new Set(
    avatars.map((avatar) => {
      const { material, color } = companionAppearance(avatar);
      return textureKey(navigationMaterialTextures[material], color);
    }),
  );
  for (const key of keys) {
    navigationRetains.set(key, (navigationRetains.get(key) ?? 0) + 1);
    readyKeys.delete(key);
  }
  return () => {
    for (const key of keys) {
      const count = navigationRetains.get(key) ?? 0;
      if (count > 1) navigationRetains.set(key, count - 1);
      else {
        navigationRetains.delete(key);
        if (textures.get(key)?.ready) retainReady(key);
      }
    }
  };
}

/** 用户打开资料卡时开始准备同一外观，卡片挂载后接续共享请求。 */
export function prepareShowcaseTextures(
  avatar: string | undefined,
  name: string,
): () => void {
  const { color, material } = companionAppearance(
    companionAvatar(avatar, name),
  );
  const source = materialTextures[material];
  const preview =
    material !== "balloon" && !textures.get(textureKey(source, color))?.ready
      ? retainTexture(navigationMaterialTextures[material], color, material)
      : undefined;
  const full = retainTexture(source, color, material);
  return () => {
    preview?.release();
    full.release();
  };
}

/** 只在纹理可显示后提交整套外观；准备期间保留上一套完整身体和表情。 */
export function usePreparedAppearance(
  request: string,
  resolution: CompanionTextureResolution = "full",
  previewTextureWhileLoading = false,
  load = true,
): PreparedAppearance {
  const requested = useMemo(() => companionAppearance(request), [request]);
  const source = appearanceTextureSource(requested, resolution);
  const { material, color } = requested;
  const previewSource =
    resolution === "full" && material !== "balloon"
      ? navigationMaterialTextures[material]
      : undefined;
  const ready = textures.get(textureKey(source, color))?.ready;
  const finished = useMemo(
    () => ready && completed(request, requested, ready),
    [request, requested, ready],
  );
  const previewAtlas = previewSource
    ? textures.get(textureKey(previewSource, color))?.ready
    : undefined;
  const preview = useMemo(
    () =>
      previewAtlas && completed(request, requested, previewAtlas, "preview"),
    [request, requested, previewAtlas],
  );
  const [shown, setShown] = useState<PreparedAppearance>(
    () =>
      finished ??
      preview ?? { request, appearance: requested, status: "pending" },
  );
  const available =
    finished ??
    (shown.request !== request || shown.status === "pending"
      ? preview
      : undefined);
  if (available && !sameAppearance(shown, available)) setShown(available);
  useEffect(() => {
    if (!load) return;
    let live = true;
    const releases: (() => void)[] = [];
    function observe(url: string) {
      const texture = retainTexture(url, color, material);
      releases.push(texture.release);
      return texture.entry;
    }
    function publish(
      texture: PreparedTexture,
      status?: PreparedAppearance["status"],
    ) {
      if (!live) return;
      const next = completed(request, requested, texture, status);
      setShown((previous) => {
        const alreadyFull =
          status === "preview" &&
          previous.request === request &&
          previous.status === "ready";
        return alreadyFull || sameAppearance(previous, next) ? previous : next;
      });
    }
    async function showTexture() {
      // 预制缩略图直接解码，自定义色先将缩略图排入同材质 Worker。
      const atlas =
        previewSource &&
        !textures.get(textureKey(source, color))?.ready &&
        (previewTextureWhileLoading ||
          textures.has(textureKey(previewSource, color)))
          ? observe(previewSource)
          : undefined;
      const entry = observe(source);
      let settled = false;
      if (atlas) {
        void atlas.pending.then((texture) => {
          if (!settled && texture.status === "ready")
            publish(texture, "preview");
        });
      }
      const texture = await entry.pending;
      settled = true;
      if (!live) return;
      if (texture.status === "error" && atlas) {
        const fallback = await atlas.pending;
        if (fallback.status === "ready") {
          publish(fallback, "error");
          return;
        }
      }
      publish(texture);
    }
    void showTexture();
    return () => {
      live = false;
      for (const release of releases) release();
    };
  }, [
    request,
    requested,
    source,
    color,
    material,
    load,
    previewSource,
    previewTextureWhileLoading,
  ]);
  return available ?? shown;
}
