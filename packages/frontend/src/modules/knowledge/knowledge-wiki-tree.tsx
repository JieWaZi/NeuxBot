import { useMemo, useState, type KeyboardEvent, type ReactNode } from "react";
import {
  FolderPlus,
  FilePlus2,
  MoreVertical,
  Pencil,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@/shared/ui/dropdown-menu";
import { Button } from "@/shared/ui/button";
import { EmptyState } from "@/shared/ui/empty-state";
import { FileTreeRow } from "@/shared/ui/file-tree-row";
import { SearchField } from "@/shared/ui/search-field";
import { SegmentedControl } from "@/shared/ui/segmented-control";
import { WorkspaceFileTypeIcon } from "@/shared/workspace/workspace-file-type-icon";
import { IconAction } from "./knowledge-controls";
import type { WikiPageEntry, WikiTheme } from "./knowledge-wiki-queries";
import { useCopy } from "./use-copy";
import { useWikiCopy } from "./use-wiki-copy";

type DirectoryFolder = WikiTheme & { id: string };

function buildFolderTree(
  themes: WikiTheme[],
  contents: WikiPageEntry[],
  rows: WikiPageEntry[],
) {
  const occupied = new Set([
    ...contents.map((page) => page.themeId),
    ...themes.map((theme) => theme.parentId),
  ]);
  const folders = themes.filter(
    (theme): theme is DirectoryFolder =>
      Boolean(theme.id) &&
      (theme.systemKey !== "unclassified" || occupied.has(theme.id)),
  );
  const foldersById = new Map(folders.map((folder) => [folder.id, folder]));
  const children = new Map<string, DirectoryFolder[]>();
  const roots: DirectoryFolder[] = [];
  for (const folder of folders) {
    const parent = folder.parentId;
    if (!parent || !foldersById.has(parent)) {
      roots.push(folder);
    } else {
      const siblings = children.get(parent);
      if (siblings) siblings.push(folder);
      else children.set(parent, [folder]);
    }
  }

  // 折叠只改变呈现。独立遍历归属关系，保留循环中无法从根到达的目录。
  const reachable = new Set<string>();
  function markReachable(root: DirectoryFolder) {
    const pending = [root];
    for (let folder = pending.pop(); folder; folder = pending.pop()) {
      if (reachable.has(folder.id)) continue;
      reachable.add(folder.id);
      for (const child of children.get(folder.id) ?? []) pending.push(child);
    }
  }
  roots.forEach(markReachable);
  for (const folder of folders) {
    if (!reachable.has(folder.id)) {
      roots.push(folder);
      markReachable(folder);
    }
  }

  const pagesByFolder = new Map<string, WikiPageEntry[]>();
  const rootPages: WikiPageEntry[] = [];
  for (const page of rows) {
    const parent = page.themeId;
    if (!parent || !foldersById.has(parent)) {
      rootPages.push(page);
    } else {
      const siblings = pagesByFolder.get(parent);
      if (siblings) siblings.push(page);
      else pagesByFolder.set(parent, [page]);
    }
  }
  const counts = new Map<string, number>();
  for (const [parent, pages] of pagesByFolder) {
    const visited = new Set<string>();
    let id: string | undefined = parent;
    while (id && !visited.has(id)) {
      visited.add(id);
      counts.set(id, (counts.get(id) ?? 0) + pages.length);
      id = foldersById.get(id)?.parentId;
    }
  }
  return { children, roots, pagesByFolder, rootPages, counts };
}

export function KnowledgeWikiTree({
  pages,
  themes,
  selectedPage,
  onPage,
  onFolder,
  onCreate,
  onFolderAction,
  writable,
  tab: controlledTab,
  onTabChange,
  sourceCount = 0,
  feedback,
  sourceDirectory,
  sourceQuery = "",
  onSourceQuery,
}: {
  pages: WikiPageEntry[];
  themes: WikiTheme[];
  selectedPage: string;
  onPage: (id: string) => void;
  onFolder: (id: string) => void;
  onCreate: (kind: "page" | "folder") => void;
  onFolderAction: (
    kind: "create" | "rename" | "delete",
    folder: WikiTheme,
  ) => void;
  writable: boolean;
  tab?: string;
  onTabChange?: (tab: string) => void;
  sourceCount?: number;
  feedback?: ReactNode;
  sourceDirectory?: ReactNode;
  sourceQuery?: string;
  onSourceQuery?: (query: string) => void;
}) {
  const t = useWikiCopy();
  const copy = useCopy();
  const [query, setQuery] = useState("");
  const [localTab, setLocalTab] = useState("knowledge");
  const tab = controlledTab ?? localTab;
  function setTab(next: string) {
    setLocalTab(next);
    onTabChange?.(next);
  }
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const search = query.trim();
  const showIndex =
    tab === "knowledge" && (!search || t("index").includes(search));
  const { index, contents, articles, summaries } = useMemo(() => {
    const contents: WikiPageEntry[] = [];
    const articles: WikiPageEntry[] = [];
    const summaries: WikiPageEntry[] = [];
    let index: WikiPageEntry | undefined;
    for (const page of pages) {
      if (page.pageType === "index") {
        index ??= page;
      } else {
        contents.push(page);
        (page.pageType === "summary" ? summaries : articles).push(page);
      }
    }
    return { index, contents, articles, summaries };
  }, [pages]);
  const rows = useMemo(() => {
    if (tab === "raw") return [];
    const entries = tab === "summaries" ? summaries : articles;
    if (!search) return entries;
    const needle = search.toLocaleLowerCase();
    return entries.filter((page) =>
      `${page.title} ${page.summary} ${page.slug}`
        .toLocaleLowerCase()
        .includes(needle),
    );
  }, [articles, search, summaries, tab]);
  const directory = useMemo(
    () =>
      tab === "raw" || tab === "summaries"
        ? undefined
        : buildFolderTree(themes, contents, rows),
    [contents, rows, tab, themes],
  );
  function toggle(id: string) {
    setClosed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    const buttons = Array.from(
      event.currentTarget.querySelectorAll<HTMLButtonElement>(
        '[role="treeitem"]',
      ),
    );
    const index = buttons.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    const next =
      event.key === "ArrowDown"
        ? index + 1
        : event.key === "ArrowUp"
          ? index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? buttons.length - 1
              : -1;
    if (next >= 0) {
      event.preventDefault();
      buttons[Math.min(next, buttons.length - 1)]?.focus();
    }
  }
  function pageRow(page: WikiPageEntry, depth: number) {
    return (
      <FileTreeRow
        key={page.id}
        className="w-full"
        depth={depth}
        selected={page.id === selectedPage}
        aria-label={page.title || page.slug || ""}
        icon={
          <WorkspaceFileTypeIcon
            isDirectory={false}
            name={`${page.title}.md`}
          />
        }
        onClick={() => {
          onFolder(page.themeId ?? "");
          if (page.id) onPage(page.id);
        }}
      >
        <span className="truncate">{page.title || page.slug}</span>
      </FileTreeRow>
    );
  }
  const rendered = new Set<string>();
  function folderRow(folder: DirectoryFolder, depth: number) {
    const count = directory?.counts.get(folder.id) ?? 0;
    if (rendered.has(folder.id) || (search && !count)) return null;
    rendered.add(folder.id);
    const expanded = Boolean(search) || !closed.has(folder.id);
    return (
      <div key={folder.id} role="none">
        <div className="group/wiki-folder flex min-w-0 items-center">
          <FileTreeRow
            directory
            expanded={expanded}
            className="w-full"
            depth={depth}
            aria-label={folder.name}
            onClick={() => {
              onFolder(folder.id);
              toggle(folder.id);
            }}
            onKeyDown={(event) => {
              if (
                (event.key === "ArrowRight" && !expanded) ||
                (event.key === "ArrowLeft" && expanded)
              ) {
                event.preventDefault();
                toggle(folder.id);
              }
            }}
            icon={
              <WorkspaceFileTypeIcon
                isDirectory
                isOpen={expanded}
                name={folder.name ?? ""}
              />
            }
          >
            <span className="flex min-w-0 items-center justify-between gap-2">
              <span className="truncate">{folder.name}</span>
              {count > 0 && (
                <span className="type-caption text-muted-foreground">
                  {count}
                </span>
              )}
            </span>
          </FileTreeRow>
          {writable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("folderActions", { name: folder.name ?? "" })}
                  className="opacity-0 group-focus-within/wiki-folder:opacity-100 group-hover/wiki-folder:opacity-100 data-[state=open]:opacity-100"
                >
                  <MoreVertical />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  onSelect={() => onFolderAction("create", folder)}
                >
                  <FolderPlus />
                  {t("createSubfolder")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  onSelect={() => onFolderAction("rename", folder)}
                >
                  <Pencil />
                  {t("renameFolder")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => onFolderAction("delete", folder)}
                >
                  <Trash2 />
                  {t("deleteFolder")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {expanded && (
          <div role="group">
            {directory?.children
              .get(folder.id)
              ?.map((child) => folderRow(child, depth + 1))}
            {directory?.pagesByFolder
              .get(folder.id)
              ?.map((page) => pageRow(page, depth + 1))}
          </div>
        )}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <SearchField
        width="full"
        containerClassName="shrink-0"
        aria-label={tab === "raw" ? copy("sourcePageSearch") : t("search")}
        placeholder={tab === "raw" ? copy("sourcePageSearch") : t("search")}
        value={tab === "raw" ? sourceQuery : query}
        clearLabel={t("clearSearch")}
        onChange={(event) =>
          tab === "raw"
            ? onSourceQuery?.(event.target.value)
            : setQuery(event.target.value)
        }
      />

      <div className="min-h-control-md flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2">
        <SegmentedControl
          size="sm"
          value={tab}
          onValueChange={setTab}
          ariaLabel={t("directory")}
          options={[
            {
              value: "knowledge",
              label: t("knowledge", {
                count: articles.length + (index ? 1 : 0),
              }),
            },
            {
              value: "summaries",
              label: t("summaries", { count: summaries.length }),
            },
            ...(onTabChange
              ? [
                  {
                    value: "raw",
                    label: t("originals", { count: sourceCount }),
                  },
                ]
              : []),
          ]}
        />
        {tab !== "raw" && writable && (
          <div className="flex items-center gap-1">
            <IconAction
              label={t("createFolder")}
              icon={FolderPlus}
              onClick={() => onCreate("folder")}
            />
            <IconAction
              label={t("createPage")}
              icon={FilePlus2}
              onClick={() => onCreate("page")}
            />
          </div>
        )}
      </div>
      {tab === "raw"
        ? sourceDirectory
        : (feedback ?? (
            <div
              className="scrollbar-hidden min-h-0 flex-1 overflow-y-auto"
              role="tree"
              aria-label={t("directory")}
              onKeyDown={keyboard}
            >
              {showIndex && (
                <FileTreeRow
                  className="w-full"
                  aria-label={t("index")}
                  selected={!selectedPage || selectedPage === index?.id}
                  icon={
                    <WorkspaceFileTypeIcon
                      isDirectory={false}
                      name="index.md"
                    />
                  }
                  onClick={() => {
                    onFolder("");
                    onPage(index?.id ?? "");
                  }}
                >
                  <span className="truncate">{t("index")}</span>
                </FileTreeRow>
              )}
              {tab === "summaries" ? (
                rows.map((p) => pageRow(p, 0))
              ) : (
                <>
                  {directory?.roots.map((folder) => folderRow(folder, 0))}
                  {directory?.rootPages.map((page) => pageRow(page, 0))}
                </>
              )}
              {!rows.length && search && !showIndex && (
                <EmptyState
                  scene="search"
                  density="compact"
                  title={t("noMatch")}
                />
              )}
            </div>
          ))}
    </div>
  );
}
