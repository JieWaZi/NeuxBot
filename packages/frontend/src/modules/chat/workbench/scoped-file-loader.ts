import { i18n } from "@/shared/i18n";
import {
  openWorkspaceResourceScope,
  readWorkspaceResource,
  statWorkspaceResource,
  type WorkspaceFileContent,
} from "@/shared/platform";
import {
  isWorkspaceRasterMedia,
  workspaceImageBlob,
} from "@/shared/workspace/workspace-image-source";

const textLimit = 10 * 1024 * 1024;
const imageLimit = 50 * 1024 * 1024;
const base64Chunk = 24 * 1024;

export type WorkspaceFilePreviewContent = WorkspaceFileContent & {
  image?: Blob;
};

function encodeBase64(bytes: Uint8Array): string {
  let encoded = "";
  for (let offset = 0; offset < bytes.length; offset += base64Chunk) {
    encoded += btoa(
      String.fromCharCode(...bytes.subarray(offset, offset + base64Chunk)),
    );
  }
  return encoded;
}

/** Chat 范围内的预览适配层；Office/PDF bytes 保留给后续独立 renderer。 */
export async function readScopedFilePreview(
  chatId: string,
  rootPath: string,
  relativePath: string,
  signal?: AbortSignal,
): Promise<WorkspaceFilePreviewContent> {
  const scope = await openWorkspaceResourceScope(chatId);
  signal?.throwIfAborted();
  const info = await statWorkspaceResource(scope.id, relativePath, rootPath);
  signal?.throwIfAborted();
  if (!info) throw new Error(i18n.t("common:errors.fileDeleted"));
  const name = relativePath.split(/[\\/]/).at(-1) ?? relativePath;
  const image = info.mediaType.startsWith("image/");
  const document =
    info.mediaType === "application/pdf" ||
    info.mediaType === "application/msword" ||
    info.mediaType.startsWith("application/vnd.") ||
    info.mediaType === "text/csv" ||
    info.mediaType === "text/tab-separated-values";
  const base = {
    name,
    relativePath,
    mediaType: info.mediaType,
    size: info.size,
    version: info.version,
  };
  if (document) return { ...base, kind: "binary" };
  if (info.size > (image ? imageLimit : textLimit))
    return { ...base, kind: "too_large" };
  const file = await readWorkspaceResource(
    scope.id,
    relativePath,
    signal,
    rootPath,
  );
  if (image) {
    const actual = {
      ...base,
      version: file.version,
      mediaType: file.mediaType,
      size: file.size,
    };
    if (!file.mediaType.startsWith("image/"))
      return { ...actual, kind: "binary" };
    if (Math.max(file.size, file.bytes.byteLength) > imageLimit)
      return { ...actual, kind: "too_large" };
    if (isWorkspaceRasterMedia(file.mediaType))
      return {
        ...actual,
        kind: "image",
        image: workspaceImageBlob(file.bytes, file.mediaType),
      };
    // SVG 等其他格式维持 data URL 的独立来源，避免获得同源 Blob 文档。
    return {
      ...actual,
      kind: "image",
      dataUrl: `data:${file.mediaType};base64,${encodeBase64(file.bytes)}`,
    };
  }
  try {
    return {
      ...base,
      version: file.version,
      kind: "text",
      mediaType: "text/plain; charset=utf-8",
      content: new TextDecoder("utf-8", { fatal: true }).decode(file.bytes),
    };
  } catch {
    return { ...base, version: file.version, kind: "binary" };
  }
}
