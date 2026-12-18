import {
  lazy,
  Suspense,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { useVisibleScene } from "@/shared/api/chat-reading";
import { ContentVisibility } from "@/shared/lib/content-visibility";
import type { WorkspaceFileView } from "@/shared/workspace/workspace-tab";
import { bindWorkspaceImageSource } from "@/shared/workspace/workspace-image-source";
import { WorkspaceHTMLPreview } from "./workspace-html-preview";
import { WorkspaceMarkdownPreview } from "../workbench/editor/workspace-markdown-preview";
import type { WorkspaceFilePreviewContent } from "../workbench/scoped-file-loader";
import { WorkspacePreviewLoading } from "../workbench/workspace-preview-loading";

const PdfPreview = lazy(() =>
  import("../workbench/pdfjs/pdfjs-preview").then((module) => ({
    default: module.PdfJsPreview,
  })),
);
const DocxPreview = lazy(() =>
  import("../workbench/office/docx-preview").then((module) => ({
    default: module.DocxPreview,
  })),
);
const PptxPreview = lazy(() =>
  import("../workbench/office/pptx-preview").then((module) => ({
    default: module.PptxPreview,
  })),
);
const ExcelPreview = lazy(() =>
  import("../workbench/excel/excel-preview").then((module) => ({
    default: module.ExcelPreview,
  })),
);

type FilePreviewProps = {
  active?: boolean;
  file: WorkspaceFilePreviewContent;
  path: string;
  rootPath: string;
  refreshToken: number;
  imageScale: number;
  scopeChatId?: string;
  htmlInteractive?: boolean;
};

type FileViewAdapter = {
  matches: (path: string, file?: WorkspaceFilePreviewContent) => boolean;
  views: readonly WorkspaceFileView[];
  defaultView: WorkspaceFileView;
  canEdit?: boolean;
  hasOutline?: boolean;
  canZoom?: boolean;
  renderPreview?: (props: FilePreviewProps) => ReactNode;
};

function WorkspaceImagePreview({
  file,
  active = true,
  imageScale,
}: Pick<FilePreviewProps, "file" | "active" | "imageScale">) {
  const contentVisible = useContext(ContentVisibility);
  const sceneVisible = useVisibleScene();
  const visible = active && contentVisible && sceneVisible;
  const image = useRef<HTMLImageElement>(null);
  const source = file.image ?? file.dataUrl;
  useEffect(() => {
    if (visible && source && image.current)
      return bindWorkspaceImageSource(image.current, source);
  }, [visible, source]);
  return (
    <div className="grid min-h-full min-w-full place-items-center p-4">
      <img
        ref={image}
        alt={file.name}
        decoding="async"
        className="max-w-none select-none"
        draggable={false}
        style={{
          transform: `scale(${imageScale})`,
          transformOrigin: "center",
        }}
      />
    </div>
  );
}

const fileViewAdapters: readonly FileViewAdapter[] = [
  {
    matches: (path) => /\.pdf$/i.test(path),
    views: ["preview"],
    defaultView: "preview",
    renderPreview: ({ file, rootPath, path, refreshToken, scopeChatId }) => (
      <Suspense fallback={<WorkspacePreviewLoading />}>
        <PdfPreview
          key={`${rootPath}/${path}:${file.version ?? refreshToken}`}
          chatId={scopeChatId}
          rootPath={rootPath}
          path={path}
          title={file.name}
        />
      </Suspense>
    ),
  },
  {
    matches: (path) => /\.docx$/i.test(path),
    views: ["preview"],
    defaultView: "preview",
    renderPreview: ({ file, rootPath, path, refreshToken, scopeChatId }) => (
      <Suspense fallback={<WorkspacePreviewLoading layout="text" />}>
        <DocxPreview
          key={`${rootPath}/${path}:${file.version ?? refreshToken}`}
          chatId={scopeChatId}
          rootPath={rootPath}
          path={path}
          title={file.name}
        />
      </Suspense>
    ),
  },
  {
    matches: (path) => /\.pptx$/i.test(path),
    views: ["preview"],
    defaultView: "preview",
    renderPreview: ({ file, rootPath, path, refreshToken, scopeChatId }) => (
      <Suspense fallback={<WorkspacePreviewLoading />}>
        <PptxPreview
          key={`${rootPath}/${path}:${file.version ?? refreshToken}`}
          chatId={scopeChatId}
          rootPath={rootPath}
          path={path}
          title={file.name}
        />
      </Suspense>
    ),
  },
  {
    matches: (path) => /\.(?:xlsx|xls|csv|tsv)$/i.test(path),
    views: ["preview"],
    defaultView: "preview",
    renderPreview: ({ file, rootPath, path, refreshToken, scopeChatId }) => (
      <Suspense fallback={<WorkspacePreviewLoading layout="rows" />}>
        <ExcelPreview
          key={`${rootPath}/${path}:${file.version ?? refreshToken}`}
          chatId={scopeChatId}
          rootPath={rootPath}
          path={path}
          title={file.name}
        />
      </Suspense>
    ),
  },
  {
    matches: (path) => /\.(?:md|markdown)$/i.test(path),
    views: ["code", "preview"],
    defaultView: "preview",
    canEdit: true,
    hasOutline: true,
    renderPreview: ({ file, path, rootPath, scopeChatId }) => (
      <WorkspaceMarkdownPreview
        source={file.content ?? ""}
        path={path}
        rootPath={rootPath}
        chatId={scopeChatId}
      />
    ),
  },
  {
    matches: (path) => /\.(?:html?|xhtml)$/i.test(path),
    views: ["code", "preview"],
    defaultView: "code",
    canEdit: true,
    renderPreview: ({
      active,
      file,
      rootPath,
      path,
      refreshToken,
      scopeChatId,
      htmlInteractive,
    }) => (
      <WorkspaceHTMLPreview
        active={active}
        interactive={htmlInteractive}
        key={`${rootPath}/${path}`}
        rootPath={rootPath}
        path={path}
        content={file.content ?? ""}
        refreshToken={refreshToken}
        chatId={scopeChatId}
      />
    ),
  },
  {
    matches: (_path, file) => file?.kind === "image",
    views: ["preview"],
    defaultView: "preview",
    canZoom: true,
    renderPreview: ({ file, active, imageScale }) => (
      <WorkspaceImagePreview
        file={file}
        active={active}
        imageScale={imageScale}
      />
    ),
  },
];

const textAdapter: FileViewAdapter = {
  matches: () => true,
  views: ["code"],
  defaultView: "code",
  canEdit: true,
};

/** 类型差异集中在适配器；查看器只消费模式、工具能力与渲染入口。 */
export function resolveFileViewAdapter(
  path: string,
  file?: WorkspaceFilePreviewContent,
): FileViewAdapter {
  return (
    fileViewAdapters.find((adapter) => adapter.matches(path, file)) ??
    textAdapter
  );
}
