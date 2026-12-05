type ObjectURL = { url: string; consumers: number };

const imageTypesByExtension = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
};
const imageTypes = new Set(Object.values(imageTypesByExtension));
const objectURLs = new WeakMap<Blob, ObjectURL>();

export function isWorkspaceRasterMedia(mediaType: string) {
  return imageTypes.has(mediaType);
}

export function isWorkspaceMarkdownImagePath(path: string) {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase();
  return (
    extension !== undefined && Object.hasOwn(imageTypesByExtension, extension)
  );
}

/** 按授权查询返回的 Blob 实例复用地址，最后一个视图离开时释放。 */
export function bindWorkspaceImageSource(
  element: HTMLImageElement,
  source: string | Blob,
) {
  if (typeof source === "string") {
    element.src = source;
    return () => element.removeAttribute("src");
  }

  const existing = objectURLs.get(source);
  const entry = existing ?? { url: URL.createObjectURL(source), consumers: 0 };
  if (!existing) objectURLs.set(source, entry);
  entry.consumers += 1;
  element.src = entry.url;
  return () => {
    element.removeAttribute("src");
    entry.consumers -= 1;
    if (entry.consumers === 0) {
      objectURLs.delete(source);
      URL.revokeObjectURL(entry.url);
    }
  };
}

/** Blob 固定读取时的字节。可直接使用原缓冲区时省去额外数组拷贝。 */
export function workspaceImageBlob(bytes: Uint8Array, mediaType: string) {
  const buffer = bytes.buffer;
  const view =
    buffer instanceof ArrayBuffer
      ? new Uint8Array(buffer, bytes.byteOffset, bytes.byteLength)
      : Uint8Array.from(bytes);
  return new Blob([view], { type: mediaType });
}
