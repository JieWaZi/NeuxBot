import {
  parseReference,
  resolveFileReference,
} from "@/shared/workspace/file-reference";
import { useFileReference } from "@/shared/workspace/file-reference-link";
import { useAui, useAuiState } from "@assistant-ui/react";
import type { Editor } from "@tiptap/core";
import Mention from "@tiptap/extension-mention";
import Placeholder from "@tiptap/extension-placeholder";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import type { SuggestionOptions, SuggestionProps } from "@tiptap/suggestion";
import { Crown } from "lucide-react";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactPortal,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { pluginDetailHref } from "@/modules/plugin";
import {
  hasPlatformService,
  searchWorkspaceFiles,
  searchWorkspaceResourceFiles,
  subscribeFileDrop,
} from "@/shared/platform";
import { cn } from "@/shared/lib/cn";
import {
  ChatComposerAttachments,
  type ChatFileOpenRequest,
} from "./chat-attachment";
import type { ChatSkillOption } from "./chat-skill-reference";
import type { ChatConnectorOption } from "./chat-connector-reference";
import type {
  ChatWorkflowPicker,
  ChatWorkflowReference,
} from "./chat-workflow-reference";
import { chatComposerReferenceChipClass } from "./chat-reference-chip";
import type { ChatPluginIcon, ChatPluginOption } from "./chat-plugin-reference";
import type { BotPathFile } from "../runtime/chat-attachment-adapter";
import type {
  ChatReplyDraftEditor,
  ChatReplyReference,
} from "../runtime/chat-projection";
import type {
  ChatCodeReference,
  QueueDraftEditor,
} from "../runtime/chat-queue-store";
import {
  readWorkspaceFileDrag,
  workspaceFileDragType,
} from "../model/workspace-file-drag";
import { toast } from "@/shared/ui/sonner";
import { StaticAvatar } from "@/shared/ui/avatar";

type MentionItem = {
  id: string;
  label: string;
  description?: string;
  referenceType:
    "file" | "skill" | "connector" | "plugin" | "code" | "member" | "workflow";
  group?: string;
  pluginIcon?: ChatPluginIcon;
  member?: ChatMemberMentionOption;
};
const fileReferenceLimit = 20;
const contextReferenceSync = "chatContextReferenceSync";
const pluginMentionSelector = "a[data-chat-composer-plugin]";

export type ChatComposerContextReference = {
  id: string;
  label: string;
};
const noContextReferences: ChatComposerContextReference[] = [];

export type ChatMemberMentionOption = {
  avatar?: string;
  id: string;
  isLead: boolean;
  name: string;
};

export type ChatComposerDraftReference = {
  kind: "skill" | "plugin" | "connector";
  id: string;
};

export type ComposerInsertion =
  | "@"
  | "/"
  | "#"
  | {
      id: string;
      type: "plugin" | "connector";
    };

type ChatComposerInputProps = {
  insertRef?: RefObject<((item: ComposerInsertion) => void) | null>;
  autoFocus?: boolean;
  placeholder: string;
  ariaLabel: string;
  onValueChange?: () => void;
  className?: string;
  skills?: ChatSkillOption[];
  connectors?: ChatConnectorOption[];
  plugins?: ChatPluginOption[];
  onPluginSelectionChange?: (pluginIds: string[]) => void;
  selectedPluginIds?: string[];
  pluginsError?: boolean;
  workflowPicker?: ChatWorkflowPicker;
  fileRoots?: string[];
  fileScopePath?: string;
  fileScopeChatId?: string;
  members?: ChatMemberMentionOption[];
  onSkillSelectionChange?: (skillIds: string[]) => void;
  onConnectorSelectionChange?: (connectorIds: string[]) => void;
  onMemberMentionChange?: (wakerId?: string) => void;
  selectedSkillIds?: string[];
  selectedConnectorIds?: string[];
  skillsError?: boolean;
  connectorsError?: boolean;
  onAttachmentAdd?: (path: string) => Promise<void> | void;
  onAttachmentsRemove?: (paths: string[]) => Promise<void> | void;
  onAttachmentsChange?: () => void;
  onOpenFile?: (file: ChatFileOpenRequest) => void;
  onOpenPlugin?: (pluginId: string) => void;
  pluginHrefPrefix?: string;
  onSend?: (queueOnly: boolean) => void;
  /** 显式聊天命令在资源建议弹层打开时仍可按回车提交。 */
  sendBeforeSuggestions?: boolean;
  codeReferenceRequest?: ChatCodeReference;
  onCodeReferencesChange?: (
    references: ChatCodeReference[],
    codeReferenceOnly: boolean,
  ) => void;
  selectionScopeKey?: string;
  contextReferences?: ChatComposerContextReference[];
  onContextReferencesChange?: (ids: string[]) => void;
  draft?: string;
  draftReference?: ChatComposerDraftReference;
  registerReplyDraftEditor?: (editor: ChatReplyDraftEditor) => () => void;
  queueEditorRef?: RefObject<QueueDraftEditor | null>;
  replyTo?: ChatReplyReference;
  onReplyToChange?: (reply?: ChatReplyReference) => void;
  focusRef?: RefObject<(() => void) | null>;
  clearRevision?: number;
  restoreRevision?: number;
  disabled?: boolean;
};

function sameItems<T>(
  previous: readonly T[],
  current: readonly T[],
  equal: (item: T, other: T | undefined) => boolean = Object.is,
) {
  return (
    previous.length === current.length &&
    current.every((item, index) => equal(item, previous[index]))
  );
}

function sameCodeReference(
  reference: ChatCodeReference,
  previous?: ChatCodeReference,
) {
  return (
    previous !== undefined &&
    reference.id === previous.id &&
    reference.path === previous.path &&
    reference.startLine === previous.startLine &&
    reference.endLine === previous.endLine &&
    reference.content === previous.content
  );
}

// Tiptap 只为编辑器内的引用保存展示图标，发送仍使用独立的插件 ID。
function renderPluginMentionIcon(appearance?: ChatPluginIcon) {
  const light =
    appearance?.icons?.default ?? appearance?.icon ?? appearance?.icons?.dark;
  if (!light) return undefined;
  const dark = appearance?.icons?.dark ?? light;
  const media = document.createElement("span");
  media.className = "size-icon-inline grid shrink-0 place-items-center";
  media.setAttribute("aria-hidden", "true");
  const append = (src: string, visibility?: string) => {
    const image = document.createElement("img");
    image.src = src;
    image.alt = "";
    image.draggable = false;
    image.className = cn(
      "size-icon-inline col-start-1 row-start-1 object-contain",
      visibility,
    );
    media.append(image);
  };
  append(light, light === dark ? undefined : "dark:hidden");
  if (light !== dark) append(dark, "hidden dark:block");
  return media;
}

function extractText(editor: ReturnType<typeof useEditor>) {
  if (!editor) return "";
  const blocks: string[] = [];
  editor.state.doc.forEach((block) => {
    const parts: string[] = [];
    block.descendants((node) => {
      if (node.type.name === "text") parts.push(node.text ?? "");
      if (node.type.name === "hardBreak") parts.push("\n");
    });
    blocks.push(parts.join(""));
  });
  return blocks.join("\n");
}

function removeMemberMentions(editor: Editor) {
  const { doc, tr } = editor.state;
  doc.descendants((node, position) => {
    if (node.type.name === "mention" && node.attrs.referenceType === "member")
      tr.delete(
        tr.mapping.map(position),
        tr.mapping.map(position + node.nodeSize),
      );
  });
  if (!tr.docChanged) return false;
  editor.view.dispatch(
    tr.setMeta(contextReferenceSync, true).setMeta("addToHistory", false),
  );
  return true;
}

async function searchFiles(
  roots: readonly string[],
  query: string,
  scopePath?: string,
  chatId?: string,
): Promise<MentionItem[]> {
  const results = await Promise.all(
    roots.map((root, index) =>
      chatId && hasPlatformService("workspace")
        ? searchWorkspaceResourceFiles(
            chatId,
            query,
            fileReferenceLimit,
            index === 0 ? (scopePath ?? "") : "",
            root,
          )
        : searchWorkspaceFiles(
            root,
            query,
            fileReferenceLimit,
            index === 0 ? scopePath : "",
          ),
    ),
  );
  const candidates = [
    ...new Map(
      results.flatMap((entries, index) =>
        entries.map(
          (entry) =>
            [entry.path, { ...entry, root: roots[index] ?? "" }] as const,
        ),
      ),
    ).values(),
  ]
    .sort((left, right) => left.relativePath.localeCompare(right.relativePath))
    .slice(0, fileReferenceLimit);
  const references = await Promise.all(
    candidates.map(async (entry) => {
      const candidate = parseReference(
        chatId && hasPlatformService("workspace")
          ? entry.relativePath
          : entry.path,
        "path",
      );
      if (candidate?.kind !== "file") return undefined;
      const result = await resolveFileReference(candidate, {
        chatId,
        baseDirectory: entry.root,
        workspaceRoot: roots[0] ?? "",
        sourceRoots: roots.slice(1),
      });
      if (result.status !== "resolved") return undefined;
      return {
        id: result.file.canonicalPath,
        label: result.file.displayPath,
        description: result.file.canonicalPath,
        referenceType: "file" as const,
      };
    }),
  );
  return [
    ...new Map(
      references
        .filter((item) => item !== undefined)
        .map((item) => [item.id, item]),
    ).values(),
  ];
}

type ComposerSuggestionProps = Pick<
  SuggestionProps<MentionItem, MentionItem>,
  "editor" | "query" | "items" | "clientRect" | "command" | "loading"
>;

function renderSuggestion(
  title: string,
  emptyMessage: () => string,
  loadingMessage?: () => string,
  options?: {
    pendingItems?: (query: string) => MentionItem[];
    memberPresentation?: {
      leadLabel: string;
      setPortals: (portals: ReactPortal[]) => void;
    };
  },
): NonNullable<SuggestionOptions<MentionItem>["render"]> {
  const { pendingItems, memberPresentation } = options ?? {};
  return () => {
    let popup: HTMLDivElement | undefined;
    let memberHosts = new Map<string, HTMLSpanElement>();
    let selectedIndex = 0;
    let currentItems: MentionItem[] = [];
    let execute: ((item: MentionItem) => void) | undefined;
    let latestProps: ComposerSuggestionProps | undefined;

    const positionPopup = () => {
      if (!popup || !latestProps) return;
      const inputRect = latestProps.editor.view.dom.getBoundingClientRect();
      const caretRect = latestProps.clientRect?.();
      const left = inputRect.left || caretRect?.left || 0;
      popup.style.left = `${Math.max(8, left)}px`;
      popup.style.top = "auto";
      popup.style.bottom = `${Math.max(8, window.innerHeight - inputRect.top + 8)}px`;
      popup.style.width = `${Math.min(400, Math.max(240, inputRect.width || 400))}px`;
    };

    const scrollSelectedIntoView = () => {
      const selectedButton = popup?.querySelectorAll<HTMLButtonElement>(
        'button[role="option"]',
      )[selectedIndex];
      if (
        selectedButton &&
        typeof selectedButton.scrollIntoView === "function"
      ) {
        selectedButton.scrollIntoView({ block: "nearest" });
      }
    };

    const render = (props: ComposerSuggestionProps) => {
      latestProps = props;
      currentItems =
        props.loading && pendingItems ? pendingItems(props.query) : props.items;
      execute = props.command;
      selectedIndex = Math.min(
        selectedIndex,
        Math.max(0, currentItems.length - 1),
      );
      if (!popup) {
        popup = document.createElement("div");
        popup.className =
          "border-border bg-surface-elevated fixed z-50 max-h-80 overflow-y-auto overflow-x-hidden rounded-lg border p-1 shadow-sm";
        popup.setAttribute("role", "listbox");
        popup.setAttribute("aria-label", title);
      }
      const list = popup;
      const nextMemberHosts = new Map<string, HTMLSpanElement>();
      const memberPortals: ReactPortal[] = [];
      popup.replaceChildren();
      popup.setAttribute("aria-busy", String(Boolean(props.loading)));
      const heading = document.createElement("div");
      heading.className =
        "text-muted-foreground type-caption px-2 py-1.5 font-medium";
      heading.textContent = title;
      popup.append(heading);
      const showLoading = props.loading && loadingMessage;
      if (showLoading) {
        const loading = document.createElement("div");
        loading.className =
          "text-muted-foreground type-body px-2 py-3 text-center";
        loading.setAttribute("role", "status");
        loading.textContent = showLoading();
        popup.append(loading);
      }
      if (currentItems.length === 0 && !showLoading) {
        const empty = document.createElement("div");
        empty.className =
          "text-muted-foreground type-body px-2 py-3 text-center";
        empty.textContent = emptyMessage();
        popup.append(empty);
      } else {
        let group: string | undefined;
        let itemContainer = list;
        currentItems.forEach((item, index) => {
          if (item.group !== group) {
            itemContainer = list;
            if (item.group) {
              const section = document.createElement("div");
              section.setAttribute("role", "group");
              section.setAttribute("aria-label", item.group);
              const groupHeading = heading.cloneNode() as HTMLDivElement;
              groupHeading.setAttribute("aria-hidden", "true");
              groupHeading.textContent = item.group;
              section.append(groupHeading);
              list.append(section);
              itemContainer = section;
            }
          }
          group = item.group;
          const button = document.createElement("button");
          button.type = "button";
          button.className = cn(
            "type-body flex w-full items-center gap-2 rounded-md px-2 py-1 text-left outline-none",
            item.member ? "min-h-row-default" : "min-h-row-rich",
          );
          if (index === selectedIndex) button.classList.add("bg-muted");
          button.setAttribute("role", "option");
          button.setAttribute("aria-selected", String(index === selectedIndex));
          if (item.member && memberPresentation) {
            const { id, name, avatar, isLead } = item.member;
            const host = memberHosts.get(id) ?? document.createElement("span");
            host.className = "flex min-w-0 items-center gap-2";
            nextMemberHosts.set(id, host);
            button.append(host);
            if (isLead) {
              button.setAttribute(
                "aria-description",
                memberPresentation.leadLabel,
              );
            }
            memberPortals.push(
              createPortal(
                <>
                  <StaticAvatar name={name} src={avatar} size="sm" />
                  <span className="truncate font-medium">{name}</span>
                  {isLead && (
                    <Crown
                      aria-hidden="true"
                      className="text-content-secondary size-icon-sm shrink-0"
                      strokeWidth={1.5}
                    />
                  )}
                </>,
                host,
                id,
              ),
            );
          } else {
            const icon = renderPluginMentionIcon(item.pluginIcon);
            if (icon) button.append(icon);
            const text = document.createElement("span");
            text.className = "min-w-0";
            const label = document.createElement("span");
            label.className = "block truncate font-medium";
            label.textContent = item.label;
            text.append(label);
            if (item.description) {
              const description = document.createElement("span");
              description.className =
                "text-muted-foreground type-caption block truncate";
              description.textContent = item.description;
              text.append(description);
            }
            button.append(text);
          }
          button.addEventListener("mousedown", (event) =>
            event.preventDefault(),
          );
          button.addEventListener("click", () => execute?.(item));
          itemContainer.append(button);
        });
      }
      if (memberHosts.size || nextMemberHosts.size) {
        memberHosts = nextMemberHosts;
        memberPresentation?.setPortals(memberPortals);
      }
      positionPopup();
      scrollSelectedIntoView();
    };

    const show = (props: NonNullable<typeof latestProps>) => {
      render(props);
      if (popup && !popup.isConnected) {
        document.body.append(popup);
        positionPopup();
      }
    };
    return {
      onBeforeStart: loadingMessage ? show : undefined,
      onBeforeUpdate: loadingMessage ? show : undefined,
      onStart: show,
      onUpdate: render,
      onKeyDown: ({ event }) => {
        if (event.key === "ArrowDown") {
          selectedIndex = Math.min(
            selectedIndex + 1,
            Math.max(0, currentItems.length - 1),
          );
          if (latestProps) render(latestProps);
          return true;
        }
        if (event.key === "ArrowUp") {
          selectedIndex = Math.max(selectedIndex - 1, 0);
          if (latestProps) render(latestProps);
          return true;
        }
        if (event.key === "Enter" && currentItems[selectedIndex]) {
          const item = currentItems[selectedIndex];
          if (!item) return false;
          execute?.(item);
          return true;
        }
        return event.key === "Escape";
      },
      onExit: () => {
        popup?.remove();
        popup = undefined;
        if (memberHosts.size) {
          memberHosts.clear();
          memberPresentation?.setPortals([]);
        }
      },
    };
  };
}

function replaceWorkflowReference(
  editor: Editor,
  workflow: ChatWorkflowReference,
  range: { from: number; to: number },
) {
  editor
    .chain()
    .focus()
    .command(({ tr, commands }) => {
      const existing: { from: number; to: number }[] = [];
      tr.doc.descendants((node, position) => {
        if (
          node.type.name === "mention" &&
          node.attrs.referenceType === "workflow"
        )
          existing.push({ from: position, to: position + node.nodeSize });
      });
      for (const item of existing.reverse()) tr.delete(item.from, item.to);
      return commands.insertContentAt(
        { from: tr.mapping.map(range.from), to: tr.mapping.map(range.to) },
        {
          type: "mention",
          attrs: {
            id: workflow.id,
            label: workflow.name,
            referenceType: "workflow",
            mentionSuggestionChar: "#",
          },
        },
      );
    })
    .run();
}

/**
 * 使用 TipTap Mention 节点承载文件、Skill、MCP 和业务上下文引用。
 * Mention 是原子节点，因此正文与引用共享同一条编辑器文档，不会因 React 列表重排。
 */
// TipTap 在初始化时固定扩展选项，按编辑器更新占位文字可保留原草稿和选区。
const editorPlaceholders = new WeakMap<Editor, string>();

export function ChatComposerInput({
  autoFocus = false,
  placeholder,
  ariaLabel,
  onValueChange,
  className,
  skills = [],
  connectors = [],
  plugins = [],
  selectedPluginIds = [],
  onPluginSelectionChange,
  pluginsError = false,
  workflowPicker,
  fileRoots = [],
  fileScopePath,
  fileScopeChatId,
  members = [],
  onSkillSelectionChange,
  onConnectorSelectionChange,
  onMemberMentionChange,
  selectedSkillIds = [],
  selectedConnectorIds = [],
  skillsError = false,
  connectorsError = false,
  onAttachmentAdd,
  onAttachmentsRemove,
  onAttachmentsChange,
  onOpenFile,
  onOpenPlugin,
  pluginHrefPrefix,
  onSend,
  sendBeforeSuggestions,
  codeReferenceRequest,
  onCodeReferencesChange,
  selectionScopeKey,
  contextReferences = noContextReferences,
  onContextReferencesChange,
  draft,
  draftReference,
  registerReplyDraftEditor,
  queueEditorRef,
  replyTo,
  onReplyToChange,
  focusRef,
  insertRef,
  clearRevision = 0,
  restoreRevision = 0,
  disabled = false,
}: ChatComposerInputProps) {
  const { t } = useTranslation("chat");
  const workflowsEnabled = Boolean(workflowPicker?.search);
  const aui = useAui();
  const threadDisabled = useAuiState((state) => state.thread.isDisabled);
  const callbacksRef = useRef({
    aui,
    onAttachmentAdd,
    onAttachmentsRemove,
    onAttachmentsChange,
    onOpenFile,
    onOpenPlugin,
    onSkillSelectionChange,
    onPluginSelectionChange,
    onConnectorSelectionChange,
    onMemberMentionChange,
    onValueChange,
    onSend,
    sendBeforeSuggestions,
    onCodeReferencesChange,
    onContextReferencesChange,
    selectionScopeKey,
  });
  const selectedResources = {
    skillIds: selectedSkillIds,
    pluginIds: selectedPluginIds,
    connectorIds: selectedConnectorIds,
  };
  const selectedResourcesRef = useRef(selectedResources);
  const draftReferencesRef = useRef({
    selectionScopeKey,
    ...selectedResources,
    contextIds: contextReferences.map(({ id }) => id),
    codeReferences: [] as ChatCodeReference[],
    codeReferenceOnly: false,
    workflow: undefined as ChatWorkflowReference | undefined,
    workflowOnly: false,
  });
  const skillsRef = useRef(skills);
  const pluginsRef = useRef(plugins);
  const pluginHrefPrefixRef = useRef(pluginHrefPrefix);
  const pluginsErrorRef = useRef(pluginsError);
  const workflowPickerRef = useRef(workflowPicker);
  const workflowSearchFailedRef = useRef(false);
  const connectorsRef = useRef(connectors);
  const fileRootsRef = useRef(fileRoots);
  const fileScopePathRef = useRef(fileScopePath);
  const fileScopeChatIdRef = useRef(fileScopeChatId);
  const fileSearchFailedRef = useRef(false);
  const membersRef = useRef(members);
  const selectedMemberIdRef = useRef("");
  const isComposingRef = useRef(false);
  const dropTargetRef = useRef<HTMLDivElement>(null);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [memberSuggestionPortals, setMemberSuggestionPortals] = useState<
    ReactPortal[]
  >([]);
  const [, refreshAttachments] = useReducer(
    (revision: number) => revision + 1,
    0,
  );
  const compositionGuardRef = useRef(false);
  const skillsErrorRef = useRef(skillsError);
  const connectorsErrorRef = useRef(connectorsError);
  const disabledRef = useRef(disabled);
  const insertedCodeReferenceIDsRef = useRef(new Set<string>());
  const sentDocumentRef = useRef<ReturnType<Editor["getJSON"]> | undefined>(
    undefined,
  );
  const handledDraftRef = useRef<string | undefined>(draft ? undefined : draft);
  const handledDraftReferenceRef = useRef("");
  const handledClearRevisionRef = useRef(clearRevision);
  const handledRestoreRevisionRef = useRef(restoreRevision);
  const workflowRestoration = workflowPicker?.restoredSubmission;
  const handledWorkflowRestoration = useRef(workflowRestoration);

  useLayoutEffect(() => {
    callbacksRef.current = {
      aui,
      onAttachmentAdd,
      onAttachmentsRemove,
      onAttachmentsChange,
      onOpenFile,
      onOpenPlugin,
      onSkillSelectionChange,
      onPluginSelectionChange,
      onConnectorSelectionChange,
      onMemberMentionChange,
      onValueChange,
      onSend,
      sendBeforeSuggestions,
      onCodeReferencesChange,
      onContextReferencesChange,
      selectionScopeKey,
    };
    // 外部恢复可以更新选择，下次文档变化仍按文档校正实际发送内容。
    const selectedResources = {
      skillIds: selectedSkillIds,
      pluginIds: selectedPluginIds,
      connectorIds: selectedConnectorIds,
    };
    for (const field of ["skillIds", "pluginIds", "connectorIds"] as const)
      if (
        !sameItems(
          selectedResourcesRef.current[field],
          selectedResources[field],
        )
      )
        draftReferencesRef.current[field] = selectedResources[field];
    selectedResourcesRef.current = selectedResources;
    skillsRef.current = skills;
    pluginsRef.current = plugins;
    pluginHrefPrefixRef.current = pluginHrefPrefix;
    pluginsErrorRef.current = pluginsError;
    workflowPickerRef.current = workflowPicker;
    connectorsRef.current = connectors;
    fileRootsRef.current = fileRoots;
    fileScopePathRef.current = fileScopePath;
    fileScopeChatIdRef.current = fileScopeChatId;
    membersRef.current = members;
    skillsErrorRef.current = skillsError;
    connectorsErrorRef.current = connectorsError;
    disabledRef.current = disabled;
  }, [
    aui,
    onContextReferencesChange,
    plugins,
    pluginHrefPrefix,
    selectionScopeKey,
    pluginsError,
    workflowPicker,
    connectors,
    connectorsError,
    disabled,
    fileRoots,
    fileScopePath,
    fileScopeChatId,
    members,
    onOpenPlugin,
    onAttachmentAdd,
    onAttachmentsRemove,
    onAttachmentsChange,
    onPluginSelectionChange,
    onConnectorSelectionChange,
    onMemberMentionChange,
    onOpenFile,
    onSend,
    sendBeforeSuggestions,
    onSkillSelectionChange,
    onValueChange,
    onCodeReferencesChange,
    selectedConnectorIds,
    selectedPluginIds,
    selectedSkillIds,
    skills,
    skillsError,
  ]);

  const notifyAttachmentsChanged = useCallback(() => {
    refreshAttachments();
    callbacksRef.current.onAttachmentsChange?.();
  }, []);

  useEffect(() => {
    return subscribeFileDrop((event) => {
      if (disabled) return;
      const target =
        dropTargetRef.current?.closest<HTMLElement>(
          "[data-chat-composer-surface]",
        ) ?? dropTargetRef.current;
      if (event.type === "leave") {
        setIsDraggingFile(false);
        return;
      }
      if (!target) return;
      const rect = target.getBoundingClientRect();
      const x = event.position.x;
      const y = event.position.y;
      const isInside =
        x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      setIsDraggingFile(isInside && event.type !== "drop");
      if (event.type === "drop" && isInside) {
        // 等页面的 drop 处理结束后再更新附件，避免原生捕获阶段抢先提交状态。
        window.setTimeout(() => {
          void (async () => {
            for (const path of event.paths) {
              await callbacksRef.current.onAttachmentAdd?.(path);
              notifyAttachmentsChanged();
            }
          })();
        }, 0);
      }
    });
  }, [disabled, notifyAttachmentsChanged]);

  const removeComposerAttachment = useCallback(
    async (path: string) => {
      if (!path) return;
      if (callbacksRef.current.onAttachmentsRemove) {
        await callbacksRef.current.onAttachmentsRemove([path]);
      } else {
        const attachments = aui.composer.getState().attachments;
        for (let index = attachments.length - 1; index >= 0; index--) {
          const attachment = attachments[index];
          const sourcePath = (attachment?.file as BotPathFile | undefined)
            ?.botSourcePath;
          if (sourcePath !== path) continue;
          await aui.composer.attachment({ index }).remove();
        }
      }
    },
    [aui],
  );

  const markCompositionStart = useCallback(() => {
    isComposingRef.current = true;
    compositionGuardRef.current = false;
  }, []);
  const markCompositionEnd = useCallback(() => {
    isComposingRef.current = false;
    compositionGuardRef.current = true;
    window.setTimeout(() => {
      compositionGuardRef.current = false;
    }, 120);
  }, []);

  const hasMemberSuggestions = members.length > 0;
  const fileSuggestion = useMemo(
    () =>
      ({
        char: "@",
        allowedPrefixes: [" "],
        items: async ({ query }) => {
          const normalizedQuery = query.toLowerCase();
          const memberItems = selectedMemberIdRef.current
            ? []
            : membersRef.current
                .filter((member) =>
                  [
                    member.name,
                    t(member.isLead ? "team.lead" : "team.member"),
                  ].some((value) =>
                    value.toLowerCase().includes(normalizedQuery),
                  ),
                )
                .map((member) => ({
                  id: member.id,
                  label: member.name,
                  member,
                  referenceType: "member" as const,
                }));
          fileSearchFailedRef.current = false;
          let files: MentionItem[] = [];
          try {
            files = await searchFiles(
              fileRootsRef.current,
              query,
              fileScopePathRef.current,
              fileScopeChatIdRef.current,
            );
          } catch {
            fileSearchFailedRef.current = true;
          }
          return [...memberItems, ...files];
        },
        command: ({ editor, range, props }) => {
          editor
            .chain()
            .focus()
            .insertContentAt(range, {
              type: "mention",
              attrs: {
                id: props.id,
                label: props.label,
                path: props.referenceType === "file" ? props.id : "",
                referenceType: props.referenceType,
                mentionSuggestionChar: "@",
              },
            })
            .run();
        },
        render: renderSuggestion(
          hasMemberSuggestions ? t("team.mentionMenu") : t("fileReferenceMenu"),
          // 菜单渲染器在 React 渲染后才读取最新搜索状态。
          // eslint-disable-next-line react-hooks/refs
          () =>
            hasMemberSuggestions
              ? t("team.mentionEmpty")
              : fileSearchFailedRef.current
                ? t("workspace.filesLoadError")
                : fileRootsRef.current.length === 0
                  ? t("noWorkspaceFiles")
                  : t("noMatchingFiles"),
          () => t("fileReferenceLoading"),
          {
            memberPresentation: {
              leadLabel: t("team.lead"),
              setPortals: setMemberSuggestionPortals,
            },
          },
        ),
      }) as SuggestionOptions<MentionItem>,
    [hasMemberSuggestions, t],
  );
  const skillSuggestion = useMemo(
    () =>
      ({
        char: "/",
        allowedPrefixes: [" "],
        items: ({ query }) =>
          [
            ...pluginsRef.current.map((plugin) => ({
              ...plugin,
              plugin: true as const,
            })),
            ...skillsRef.current.map((skill) => ({
              ...skill,
              plugin: false as const,
            })),
          ]
            .filter((skill) =>
              [skill.id, skill.name, skill.description].some((value) =>
                value.toLowerCase().includes(query.toLowerCase()),
              ),
            )
            .map((skill) => ({
              id: skill.id,
              label: skill.name,
              description: skill.description,
              referenceType: skill.plugin
                ? ("plugin" as const)
                : ("skill" as const),
              pluginIcon: skill.plugin
                ? { icon: skill.icon, icons: skill.icons }
                : undefined,
            })),
        command: ({ editor, range, props }) => {
          editor
            .chain()
            .focus()
            .insertContentAt(range, {
              type: "mention",
              attrs: {
                id: props.id,
                label: props.label,
                referenceType: props.referenceType,
                pluginIcon: props.pluginIcon,
                mentionSuggestionChar: "/",
              },
            })
            .run();
        },
        // The suggestion renderer outlives React renders, so read the latest query state from the ref.
        // eslint-disable-next-line react-hooks/refs
        render: renderSuggestion(t("plugin:title"), () =>
          skillsErrorRef.current ? t("skillsLoadError") : t("noMatchingSkills"),
        ),
      }) as SuggestionOptions<MentionItem>,
    [t],
  );
  const resourceSuggestion = useMemo<
    Omit<SuggestionOptions<MentionItem>, "editor">
  >(() => {
    const connectorItems = (query: string): MentionItem[] =>
      connectorsRef.current
        .filter((connector) =>
          [connector.id, connector.name, connector.description].some((value) =>
            value.toLowerCase().includes(query.toLowerCase()),
          ),
        )
        .map((connector) => ({
          id: connector.id,
          label: connector.name,
          description: connector.description,
          referenceType: "connector",
          group: workflowsEnabled ? t("connectors") : undefined,
        }));
    return {
      char: "#",
      allowedPrefixes: [" "],
      items: async ({ query, signal }) => {
        const items = connectorItems(query);
        const picker = workflowPickerRef.current;
        workflowSearchFailedRef.current = false;
        if (!picker?.search) return items;
        try {
          const workflows = await picker.search(query);
          return [
            ...items,
            ...workflows.map((workflow) => ({
              id: workflow.id,
              label: workflow.name,
              referenceType: "workflow" as const,
              group: t("workflow.group"),
            })),
          ];
        } catch {
          if (!signal.aborted) workflowSearchFailedRef.current = true;
          return items;
        }
      },
      command: ({ editor, range, props }) => {
        if (props.referenceType === "workflow") {
          replaceWorkflowReference(
            editor,
            { id: props.id, name: props.label },
            range,
          );
          return;
        }
        editor
          .chain()
          .focus()
          .insertContentAt(range, {
            type: "mention",
            attrs: {
              id: props.id,
              label: props.label,
              referenceType: "connector",
              mentionSuggestionChar: "#",
            },
          })
          .run();
      },
      render: renderSuggestion(
        workflowsEnabled ? t("resourceReferenceMenu") : t("connectors"),
        // TipTap invokes these callbacks when the editor menu is open.
        // eslint-disable-next-line react-hooks/refs
        () =>
          workflowSearchFailedRef.current
            ? t("workflow.loadError")
            : connectorsErrorRef.current
              ? t("connectorsLoadError")
              : t(
                  workflowsEnabled
                    ? "noMatchingResources"
                    : "noMatchingConnectors",
                ),
        workflowsEnabled ? () => t("workflow.loading") : undefined,
        // eslint-disable-next-line react-hooks/refs
        { pendingItems: workflowsEnabled ? connectorItems : undefined },
      ),
    };
  }, [t, workflowsEnabled]);

  const editor = useEditor({
    autofocus: autoFocus ? "end" : false,
    extensions: [
      StarterKit.configure({
        heading: false,
        blockquote: false,
        codeBlock: false,
        horizontalRule: false,
        dropcursor: false,
      }),
      Placeholder.configure({
        placeholder: ({ editor }) =>
          editorPlaceholders.get(editor) ?? placeholder,
      }),
      Mention.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            referenceType: { default: "file" },
            mentionSuggestionChar: { default: "@" },
            path: { default: "" },
            startLine: { default: 0 },
            endLine: { default: 0 },
            content: { default: "" },
            pluginIcon: {
              default: null,
              rendered: false,
              parseHTML: () => null,
            },
          };
        },
        // TipTap keeps these callbacks for the editor lifetime; their refs are refreshed in the effect above.
        // eslint-disable-next-line react-hooks/refs
      }).configure({
        HTMLAttributes: { class: "chat-composer-mention" },
        deleteTriggerWithBackspace: true,
        renderText: ({ node }) => `${node.attrs.label ?? node.attrs.id}`,
        renderHTML: ({ node }) => {
          const id = String(node.attrs.id ?? "");
          const label = String(node.attrs.label ?? id);
          if (node.attrs.referenceType === "plugin") {
            const icon = renderPluginMentionIcon(node.attrs.pluginIcon);
            return [
              "a",
              {
                class:
                  "bg-action-quiet-hover text-content-primary type-body focus-visible:ring-ring inline-flex max-w-full items-center gap-1 rounded-md px-2 py-0.5 font-medium outline-none hover:underline focus-visible:ring-2",
                href: pluginHrefPrefixRef.current
                  ? pluginHrefPrefixRef.current + encodeURIComponent(id)
                  : pluginDetailHref(id),
                tabindex: 0,
                "data-chat-composer-reference": id,
                "data-chat-composer-reference-type": "plugin",
                "data-chat-composer-plugin": id,
              },
              ...(icon ? [icon] : []),
              ["span", { class: "truncate" }, label],
            ];
          }
          return [
            "span",
            {
              class: cn(
                chatComposerReferenceChipClass,
                node.attrs.referenceType === "skill" &&
                  "bg-accent-surface text-accent-content",
                node.attrs.referenceType === "connector" &&
                  "bg-success/12 text-success",
                node.attrs.referenceType === "code" &&
                  "bg-success/12 text-success",
                node.attrs.referenceType === "member" &&
                  "bg-accent-surface text-accent-content",
              ),
              "data-chat-composer-reference": node.attrs.id,
              title:
                node.attrs.referenceType === "file" ||
                node.attrs.referenceType === "code"
                  ? node.attrs.path || node.attrs.id
                  : undefined,
              "data-chat-composer-reference-type": node.attrs.referenceType,
              "data-chat-composer-skill":
                node.attrs.referenceType === "skill"
                  ? node.attrs.id
                  : undefined,
              "data-chat-composer-plugin":
                node.attrs.referenceType === "plugin"
                  ? node.attrs.id
                  : undefined,
              "data-chat-composer-connector":
                node.attrs.referenceType === "connector"
                  ? node.attrs.id
                  : undefined,
              "data-chat-composer-code-reference":
                node.attrs.referenceType === "file" ? node.attrs.id : undefined,
              "data-chat-composer-member":
                node.attrs.referenceType === "member"
                  ? node.attrs.id
                  : undefined,
            },
            ...(node.attrs.referenceType === "workflow"
              ? [
                  [
                    "http://www.w3.org/2000/svg svg",
                    {
                      viewBox: "0 0 24 24",
                      class: "size-icon-xs shrink-0",
                      fill: "none",
                      stroke: "currentColor",
                      "stroke-width": "1.5",
                      "stroke-linecap": "round",
                      "stroke-linejoin": "round",
                      "aria-hidden": "true",
                    },
                    [
                      "rect",
                      { x: "3", y: "3", width: "8", height: "8", rx: "2" },
                    ],
                    ["path", { d: "M7 11v4a2 2 0 0 0 2 2h4" }],
                    [
                      "rect",
                      { x: "13", y: "13", width: "8", height: "8", rx: "2" },
                    ],
                  ] as const,
                ]
              : []),
            node.attrs.referenceType === "member"
              ? ["span", { class: "truncate" }, `@${label}`]
              : label,
          ];
        },
        suggestions: [fileSuggestion, skillSuggestion, resourceSuggestion],
      }),
    ],
    content: workflowPicker?.draft ?? "",
    onCreate: ({ editor: createdEditor }) => {
      Object.defineProperty(createdEditor.view.dom, "value", {
        configurable: true,
        get: () => extractText(createdEditor),
        set: (value: string) => {
          createdEditor.commands.setContent(value);
        },
      });
      if (workflowPickerRef.current?.draft) syncDraft(createdEditor, false);
    },
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": ariaLabel,
        ...(workflowsEnabled
          ? { "aria-description": t("workflow.referenceHint") }
          : {}),
        "aria-multiline": "true",
        "data-chat-composer-input": "true",
        class: cn(
          "block max-h-40 w-full overflow-x-hidden overflow-y-auto overscroll-contain px-1 py-0 outline-none [overflow-wrap:anywhere]",
          insertRef ? "type-body text-foreground" : "type-label",
          className,
        ),
      },
      // 插件标签由下方 DOM click 在当前 Scene 导航，跳过编辑器链接扩展的 window.open。
      handleClick: (_view, _position, event) =>
        event.target instanceof Element &&
        Boolean(event.target.closest(pluginMentionSelector)),
      handleKeyDown: (view, event) => {
        if (disabledRef.current) return true;
        if (event.key !== "Enter") return false;
        if (
          event.isComposing ||
          isComposingRef.current ||
          compositionGuardRef.current
        ) {
          // 已由输入法处理的 Enter 不再交给编辑器的换行快捷键。
          return true;
        }
        const pluginLink =
          event.target instanceof Element
            ? event.target.closest<HTMLAnchorElement>(pluginMentionSelector)
            : null;
        if (pluginLink) {
          pluginLink.click();
          event.preventDefault();
          return true;
        }
        if (event.shiftKey) {
          event.preventDefault();
          editor?.commands.splitBlock();
          return true;
        }
        if (
          !callbacksRef.current.sendBeforeSuggestions &&
          view.dom.querySelector("[data-decoration-id]")
        )
          return false;
        event.preventDefault();
        if (callbacksRef.current.onSend) {
          callbacksRef.current.onSend(event.ctrlKey);
        } else {
          callbacksRef.current.aui.composer.send();
        }
        return true;
      },
      handleDOMEvents: {
        click: (_view, event) => {
          const navigate = callbacksRef.current.onOpenPlugin;
          if (
            !navigate ||
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey ||
            !(event.target instanceof Element)
          )
            return false;
          const pluginId = event.target
            .closest(pluginMentionSelector)
            ?.getAttribute("data-chat-composer-plugin");
          if (!pluginId) return false;
          event.preventDefault();
          navigate(pluginId);
          return true;
        },
        compositionstart: () => {
          markCompositionStart();
          return false;
        },
        compositionend: () => {
          markCompositionEnd();
          return false;
        },
      },
    },
    onUpdate: ({ editor: nextEditor, transaction }) => {
      syncDraft(
        nextEditor,
        transaction.docChanged && !transaction.getMeta(contextReferenceSync),
      );
    },
  });

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return;
    if (editorPlaceholders.get(editor) === placeholder) return;
    editorPlaceholders.set(editor, placeholder);
    editor.view.dispatch(editor.state.tr);
  }, [editor, placeholder]);

  function syncDraft(nextEditor: Editor, syncContext: boolean) {
    const text = extractText(nextEditor);
    const codeReferences: ChatCodeReference[] = [];
    const skillIDs = new Set<string>();
    const pluginIDs = new Set<string>();
    const connectorIDs = new Set<string>();
    const contextIDs = new Set<string>();
    let memberID = "";
    let workflow: ChatWorkflowReference | undefined;
    nextEditor.state.doc.descendants((node) => {
      if (node.type.name !== "mention") return;
      const referenceID = String(node.attrs.id ?? "");
      switch (node.attrs.referenceType) {
        case "file":
          if (referenceID) {
            codeReferences.push({
              id: referenceID,
              path: referenceID,
            });
          }
          break;
        case "skill":
          if (referenceID) skillIDs.add(referenceID);
          break;
        case "plugin":
          if (referenceID) pluginIDs.add(referenceID);
          break;
        case "connector":
          if (referenceID) connectorIDs.add(referenceID);
          break;
        case "context":
          if (referenceID) contextIDs.add(referenceID);
          break;
        case "code":
          codeReferences.push({
            id: referenceID || undefined,
            path: String(node.attrs.path),
            startLine: Number(node.attrs.startLine),
            endLine: Number(node.attrs.endLine),
            content: String(node.attrs.content),
          });
          break;
        case "member":
          if (!memberID && referenceID) memberID = referenceID;
          break;
        case "workflow":
          if (referenceID)
            workflow = {
              id: referenceID,
              name: String(node.attrs.label ?? ""),
            };
          break;
      }
    });
    if (
      memberID &&
      !membersRef.current.length &&
      removeMemberMentions(nextEditor)
    )
      return;
    const hasText = Boolean(text.trim());
    const codeReferenceOnly =
      !hasText && !workflow && codeReferences.length > 0;
    const workflowOnly = Boolean(workflow && !hasText);
    const callbacks = callbacksRef.current;
    const previous = draftReferencesRef.current;
    const current = {
      selectionScopeKey: callbacks.selectionScopeKey,
      skillIds: [...skillIDs],
      pluginIds: [...pluginIDs],
      connectorIds: [...connectorIDs],
      contextIds: [...contextIDs],
      codeReferences,
      codeReferenceOnly,
      workflow,
      workflowOnly,
    };
    const scopeChanged =
      previous.selectionScopeKey !== current.selectionScopeKey;
    const memberChanged = selectedMemberIdRef.current !== memberID;
    draftReferencesRef.current = current;
    selectedMemberIdRef.current = memberID;
    nextEditor.view.dom.setAttribute("value", text);
    callbacks.aui.composer.setText(
      hasText
        ? text
        : workflow
          ? t("workflow.referenceOnlyMessage")
          : codeReferenceOnly
            ? t("codeReferenceOnlyMessage")
            : text,
    );
    if (scopeChanged || !sameItems(previous.pluginIds, current.pluginIds))
      callbacks.onPluginSelectionChange?.(current.pluginIds);
    if (scopeChanged || !sameItems(previous.skillIds, current.skillIds))
      callbacks.onSkillSelectionChange?.(current.skillIds);
    if (scopeChanged || !sameItems(previous.connectorIds, current.connectorIds))
      callbacks.onConnectorSelectionChange?.(current.connectorIds);
    if (
      scopeChanged ||
      previous.codeReferenceOnly !== codeReferenceOnly ||
      !sameItems(previous.codeReferences, codeReferences, sameCodeReference)
    )
      callbacks.onCodeReferencesChange?.(codeReferences, codeReferenceOnly);
    if (syncContext && !sameItems(previous.contextIds, current.contextIds))
      callbacks.onContextReferencesChange?.(current.contextIds);
    if (memberChanged) callbacks.onMemberMentionChange?.(memberID || undefined);
    const picker = workflowPickerRef.current;
    picker?.saveDraft?.(
      workflow || (picker.preserveTextDraft && !nextEditor.isEmpty)
        ? nextEditor.getJSON()
        : undefined,
    );
    if (
      scopeChanged ||
      previous.workflow?.id !== workflow?.id ||
      previous.workflow?.name !== workflow?.name ||
      previous.workflowOnly !== workflowOnly
    )
      picker?.onSelectionChange(workflow, workflowOnly);
    callbacks.onValueChange?.();
  }

  useImperativeHandle(
    queueEditorRef,
    (): QueueDraftEditor => ({
      capture: () => editor?.getJSON(),
      restore(document, reply, replace) {
        if (
          !editor?.isEditable ||
          editor.isDestroyed ||
          (reply && !onReplyToChange)
        )
          return;
        const { attachments } = aui.composer.getState();
        if (!replace && (!editor.isEmpty || attachments.length || replyTo))
          return "occupied";
        if (attachments.length)
          void aui.composer
            .clearAttachments()
            .catch(() => toast.error(t("attachmentFailed")));
        onReplyToChange?.(reply);
        editor
          .chain()
          .setContent(document)
          .focus("end", { scrollIntoView: false })
          .run();
        return "restored";
      },
    }),
    [aui, editor, onReplyToChange, replyTo, t],
  );

  useImperativeHandle(
    focusRef,
    () => () => {
      if (editor && !editor.isDestroyed && editor.isEditable)
        editor.view.focus();
    },
    [editor],
  );

  // 工具栏和键入共用 TipTap 的建议入口。使用编辑器保留的选区，避免菜单焦点重置光标。
  useImperativeHandle(
    insertRef,
    () => (item: ComposerInsertion) => {
      if (
        !editor ||
        editor.isDestroyed ||
        !editor.isEditable ||
        isComposingRef.current
      )
        return;
      const { $from } = editor.state.selection;
      if (typeof item === "string") {
        const prefix =
          $from.parentOffset && !$from.nodeBefore?.text?.endsWith(" ")
            ? " "
            : "";
        editor
          .chain()
          .focus()
          .insertContent(prefix + item)
          .run();
        return;
      }
      const choices: ChatPluginOption[] =
        item.type === "plugin" ? pluginsRef.current : connectorsRef.current;
      const option = choices.find((choice) => choice.id === item.id);
      if (!option) return;
      const transaction = editor.state.tr;
      editor.state.doc.descendants((node, pos) => {
        if (
          node.type.name === "mention" &&
          node.attrs.referenceType === item.type &&
          node.attrs.id === item.id
        ) {
          transaction.delete(
            transaction.mapping.map(pos),
            transaction.mapping.map(pos + node.nodeSize),
          );
        }
      });
      if (transaction.docChanged) {
        editor.view.dispatch(transaction);
        editor.view.focus();
        return;
      }
      editor
        .chain()
        .focus()
        .insertContent({
          type: "mention",
          attrs: {
            id: option.id,
            label: option.name,
            referenceType: item.type,
            pluginIcon:
              item.type === "plugin"
                ? { icon: option.icon, icons: option.icons }
                : undefined,
            mentionSuggestionChar: item.type === "connector" ? "#" : "/",
          },
        })
        .run();
    },
    [editor],
  );

  const memberMentionsEnabled = members.length > 0;
  useLayoutEffect(() => {
    if (!memberMentionsEnabled && editor && !editor.isDestroyed)
      removeMemberMentions(editor);
  }, [editor, memberMentionsEnabled]);

  useLayoutEffect(() => {
    if (!registerReplyDraftEditor || !editor) return;
    return registerReplyDraftEditor({
      capture: () => {
        const document = editor.getJSON();
        return () => {
          if (editor.isDestroyed) return;
          editor
            .chain()
            .setMeta(contextReferenceSync, true)
            .setContent(document)
            .run();
        };
      },
      isEmpty: () => !editor.isDestroyed && editor.isEmpty,
    });
  }, [editor, registerReplyDraftEditor]);

  useLayoutEffect(() => {
    if (
      !editor ||
      editor.isDestroyed ||
      draft === undefined ||
      handledDraftRef.current === draft
    )
      return;
    const applyDraft = () => {
      if (editor.isDestroyed) return;
      handledDraftRef.current = draft;
      // 外部建议也是编辑器文档，由 onUpdate 同步普通 Chat 的发送状态。
      editor
        .chain()
        .setMeta(contextReferenceSync, true)
        .setContent({
          type: "doc",
          content: [
            {
              type: "paragraph",
              content: draft ? [{ type: "text", text: draft }] : [],
            },
          ],
        })
        .run();
    };
    if (editor.isInitialized) applyDraft();
    else editor.on("create", applyDraft);
    return () => {
      editor.off("create", applyDraft);
    };
  }, [draft, editor]);

  // 来源草稿的引用等待真实可用资料；一次性写入现有 Mention 文档，不会随刷新或删除重插。
  useEffect(() => {
    if (!editor || editor.isDestroyed || !draftReference) return;
    const key = `${draftReference.kind}:${draftReference.id}`;
    if (handledDraftReferenceRef.current === key) return;
    const options: Record<
      ChatComposerDraftReference["kind"],
      ChatPluginOption[]
    > = {
      skill: skills,
      plugin: plugins,
      connector: connectors,
    };
    const option = options[draftReference.kind].find(
      (item) => item.id === draftReference.id,
    );
    if (!option) return;
    const apply = () => {
      if (editor.isDestroyed || handledDraftReferenceRef.current === key)
        return;
      handledDraftReferenceRef.current = key;
      editor
        .chain()
        .setMeta(contextReferenceSync, true)
        .setMeta("addToHistory", false)
        .insertContentAt(1, [
          {
            type: "mention",
            attrs: {
              id: option.id,
              label: option.name,
              referenceType: draftReference.kind,
              pluginIcon:
                draftReference.kind === "plugin"
                  ? { icon: option.icon, icons: option.icons }
                  : undefined,
              mentionSuggestionChar:
                draftReference.kind === "connector" ? "#" : "/",
            },
          },
          { type: "text", text: " " },
        ])
        .run();
    };
    if (editor.isInitialized) apply();
    else editor.on("create", apply);
    return () => {
      editor.off("create", apply);
    };
  }, [editor, draftReference, skills, plugins, connectors]);

  useLayoutEffect(() => {
    if (!editor || handledClearRevisionRef.current === clearRevision) return;
    handledClearRevisionRef.current = clearRevision;
    sentDocumentRef.current = editor.getJSON();
    editor.chain().setMeta(contextReferenceSync, true).clearContent().run();
  }, [clearRevision, editor]);

  useLayoutEffect(() => {
    if (!editor || handledRestoreRevisionRef.current === restoreRevision)
      return;
    handledRestoreRevisionRef.current = restoreRevision;
    const sentDocument = sentDocumentRef.current;
    sentDocumentRef.current = undefined;
    if (sentDocument)
      editor
        .chain()
        .setMeta(contextReferenceSync, true)
        .setContent(sentDocument)
        .run();
  }, [editor, restoreRevision]);

  useLayoutEffect(() => {
    if (
      !editor ||
      !workflowRestoration ||
      handledWorkflowRestoration.current === workflowRestoration
    )
      return;
    handledWorkflowRestoration.current = workflowRestoration;
    const document = workflowPicker?.draft;
    if (document)
      editor
        .chain()
        .setMeta(contextReferenceSync, true)
        .setContent(document)
        .run();
  }, [editor, workflowPicker, workflowRestoration]);

  useEffect(() => {
    if (!editor) return;
    const sync = () => {
      if (editor.isDestroyed) return;
      const references = contextReferences;
      const expected = new Map(
        references.map((reference) => [reference.id, reference]),
      );
      const existing = new Set<string>();
      const positions: {
        position: number;
        size: number;
        id: string;
        label: string;
      }[] = [];
      editor.state.doc.descendants((node, position) => {
        if (
          node.type.name !== "mention" ||
          node.attrs.referenceType !== "context"
        )
          return;
        positions.push({
          position,
          size: node.nodeSize,
          id: String(node.attrs.id),
          label: String(node.attrs.label),
        });
      });
      // 外部选择是文档投影，不额外占据撤销历史；撤销用户删除仍会回写真实选择。
      const transaction = editor.state.tr
        .setMeta(contextReferenceSync, true)
        .setMeta("addToHistory", false);
      for (const item of positions.reverse()) {
        const reference = expected.get(item.id);
        if (!reference || existing.has(item.id))
          transaction.delete(item.position, item.position + item.size);
        else {
          existing.add(item.id);
          if (item.label !== reference.label)
            transaction.setNodeMarkup(item.position, undefined, {
              ...editor.state.doc.nodeAt(item.position)?.attrs,
              label: reference.label,
            });
        }
      }
      const mention = editor.schema.nodes.mention;
      if (!mention) return;
      const additions = references.filter(
        (reference) => !existing.has(reference.id),
      );
      if (additions.length)
        transaction.insert(
          transaction.selection.from,
          additions.map((reference) =>
            mention.create({
              ...reference,
              referenceType: "context",
              mentionSuggestionChar: "",
            }),
          ),
        );
      if (transaction.docChanged) editor.view.dispatch(transaction);
    };
    if (editor.isInitialized) sync();
    else editor.on("create", sync);
    return () => {
      editor.off("create", sync);
    };
  }, [contextReferences, editor, draft, clearRevision, restoreRevision]);

  const codeReferenceCandidate = parseReference(
    codeReferenceRequest?.path ?? "",
    "path",
  );
  const codeReferenceQuery = useFileReference(
    codeReferenceCandidate?.kind === "file"
      ? codeReferenceCandidate
      : undefined,
    {
      chatId: fileScopeChatId,
      baseDirectory: fileRoots[0] ?? "",
      workspaceRoot: fileRoots[0] ?? "",
      sourceRoots: fileRoots.slice(1),
    },
  );
  const codeReferenceFile =
    codeReferenceQuery.data?.status === "resolved"
      ? codeReferenceQuery.data.file
      : undefined;
  useEffect(() => {
    if (!editor || !codeReferenceRequest || codeReferenceQuery.isFetching)
      return;
    const referenceID = codeReferenceRequest.id ?? "";
    if (referenceID && insertedCodeReferenceIDsRef.current.has(referenceID)) {
      return;
    }
    if (referenceID) insertedCodeReferenceIDsRef.current.add(referenceID);
    const label = `${codeReferenceFile?.displayPath ?? codeReferenceRequest.path} (${codeReferenceRequest.startLine}-${codeReferenceRequest.endLine})`;
    editor
      .chain()
      .focus()
      .insertContent({
        type: "mention",
        attrs: {
          ...codeReferenceRequest,
          id: referenceID || crypto.randomUUID(),
          label,
          referenceType: "code",
          mentionSuggestionChar: "",
        },
      })
      .run();
  }, [
    codeReferenceRequest,
    codeReferenceFile,
    codeReferenceQuery.isFetching,
    editor,
  ]);

  useEffect(() => {
    if (!editor) return;
    const editable = !disabled && !threadDisabled;
    editor.setEditable(editable);
    // 保留文档的禁用输入仍需让建议插件退出，避免浮层留在审批界面上方。
    if (!editable) editor.view.dispatch(editor.state.tr);
  }, [disabled, editor, threadDisabled]);

  if (!editor) {
    return (
      <div
        aria-busy="true"
        aria-label={ariaLabel}
        aria-readonly="true"
        className={cn(
          "text-muted-foreground type-body h-control-lg w-full cursor-text px-1 py-2",
          className,
        )}
        role="textbox"
      >
        {placeholder}
      </div>
    );
  }
  return (
    <div
      ref={dropTargetRef}
      data-chat-composer-dropzone
      data-file-dragging={isDraggingFile}
      className="w-full"
      onPasteCapture={(event) => {
        const files = Array.from(event.clipboardData.files);
        if (!files.length) return;
        event.preventDefault();
        event.stopPropagation();
        if (disabled || aui.thread.getState().isDisabled) return;
        const onError = () => toast.error(t("attachmentFailed"));
        if (workflowPicker?.addPastedFiles) {
          void workflowPicker.addPastedFiles(
            files,
            notifyAttachmentsChanged,
            onError,
          );
          return;
        }
        const composer = aui.composer;
        void (async () => {
          for (const file of files) {
            try {
              await composer.addAttachment(file);
              notifyAttachmentsChanged();
            } catch {
              onError();
            }
          }
        })();
      }}
      onDragOverCapture={(event) => {
        if (event.dataTransfer.types.includes(workspaceFileDragType)) {
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
          return;
        }
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
      }}
      onDropCapture={(event) => {
        if (event.dataTransfer.types.includes(workspaceFileDragType)) {
          event.preventDefault();
          event.stopPropagation();
          const dropped = readWorkspaceFileDrag(
            event.dataTransfer.getData(workspaceFileDragType),
          );
          if (
            disabled ||
            !dropped ||
            dropped.chatId !== fileScopeChatIdRef.current ||
            !fileRootsRef.current.includes(dropped.rootPath)
          )
            return;
          const candidate = parseReference(dropped.path, "path");
          if (candidate?.kind !== "file") return;
          void resolveFileReference(candidate, {
            chatId: fileScopeChatIdRef.current,
            baseDirectory: dropped.rootPath,
            workspaceRoot: fileRootsRef.current[0] ?? "",
            sourceRoots: fileRootsRef.current.slice(1),
          })
            .then((result) => {
              if (result.status !== "resolved") {
                toast.error(t("fileReference.unavailable"));
                return;
              }
              editor
                .chain()
                .focus()
                .insertContent({
                  type: "mention",
                  attrs: {
                    id: result.file.canonicalPath,
                    label: result.file.displayPath,
                    path: result.file.canonicalPath,
                    referenceType: "file",
                    mentionSuggestionChar: "@",
                  },
                })
                .run();
            })
            .catch(() => toast.error(t("fileReference.unavailable")));
          return;
        }
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <div className="flex flex-wrap gap-1 pb-2 in-data-[composer-compact]:empty:hidden in-data-[ordinary-input]:empty:hidden">
        <ChatComposerAttachments
          onOpenFile={onOpenFile}
          onRemove={async (path) => {
            await removeComposerAttachment(path);
            // 附件运行时的订阅状态会在删除 Promise 结束后的事件轮次更新。
            window.setTimeout(notifyAttachmentsChanged, 0);
          }}
        />
      </div>
      <EditorContent
        editor={editor}
        className="w-full overflow-hidden"
        onCompositionStart={markCompositionStart}
        onCompositionEnd={markCompositionEnd}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          if (
            event.nativeEvent.isComposing ||
            isComposingRef.current ||
            compositionGuardRef.current
          ) {
            event.preventDefault();
          }
        }}
        onChange={(event) => {
          const target = event.target as HTMLDivElement & { value?: string };
          const value = target.value;
          if (typeof value === "string" && value !== extractText(editor)) {
            editor.commands.setContent(value);
          }
        }}
      />
      {memberSuggestionPortals}
    </div>
  );
}
