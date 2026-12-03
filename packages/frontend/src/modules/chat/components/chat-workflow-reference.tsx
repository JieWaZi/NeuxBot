import { useQueryClient } from "@tanstack/react-query";
import type { AppendMessage, ThreadComposerRuntime } from "@assistant-ui/react";
import type { JSONContent } from "@tiptap/core";
import { useEffect, useReducer, useRef, useState } from "react";
import { listWorkflowsOptions } from "@/shared/api/generated/@tanstack/react-query.gen";
import { withLocalErrorSurface } from "@/shared/api/local-error-surface";
import {
  fileForFreshSubmission,
  pathFile,
  type BotPathFile,
} from "../runtime/chat-attachment-adapter";
import type { ChatReplyReference } from "../runtime/chat-projection";

export type ChatWorkflowReference = { id: string; name: string };
type ChatComposerDraft = {
  document?: JSONContent;
  attachments?: readonly BotPathFile[];
  uploads?: Set<Promise<void>>;
  replyTo?: { chatId: string; target: ChatReplyReference };
  pendingSubmission?: symbol;
  restoredSubmission?: symbol;
};
export type ChatComposerDrafts = Map<string, ChatComposerDraft>;
export type ChatWorkflowPicker = {
  search?: (text: string) => Promise<ChatWorkflowReference[]>;
  onSelectionChange: (
    selection: ChatWorkflowReference | undefined,
    referenceOnly: boolean,
  ) => void;
  draft?: JSONContent;
  restoredSubmission?: symbol;
  saveDraft?: (document?: JSONContent) => void;
  addPastedFiles?: (
    files: readonly File[],
    onAdded: () => void,
    onError: () => void,
  ) => Promise<void>;
  preserveTextDraft?: boolean;
};

const candidateLimit = 24;

function updateDraft(
  drafts: ChatComposerDrafts,
  key: string,
  changes: Partial<ChatComposerDraft>,
) {
  const draft = { ...drafts.get(key), ...changes };
  if (
    draft.document ||
    draft.attachments?.length ||
    draft.uploads?.size ||
    draft.replyTo
  ) {
    draft.pendingSubmission = undefined;
    drafts.set(key, draft);
  } else if (draft.pendingSubmission) drafts.set(key, draft);
  else drafts.delete(key);
}

export function hasChatComposerDraft(drafts: ChatComposerDrafts, key: string) {
  const draft = drafts.get(key);
  return Boolean(
    draft?.document ||
    draft?.attachments?.length ||
    draft?.uploads?.size ||
    draft?.replyTo,
  );
}

export function setChatComposerDraftReply(
  drafts: ChatComposerDrafts,
  key: string,
  replyTo: ChatComposerDraft["replyTo"],
) {
  updateDraft(drafts, key, { replyTo });
}

/** 页签只清空可编辑草稿，原提交有自己的文档与附件快照。 */
export function captureTeamComposerDraft(
  drafts: ChatComposerDrafts,
  key: string,
  message: AppendMessage,
  onRestored: () => void,
  { renewAttachments = false }: { renewAttachments?: boolean } = {},
) {
  const { document, replyTo } = drafts.get(key) ?? {};
  const attachments = (message.attachments ?? []).flatMap((attachment) => {
    const file = attachment.file as BotPathFile | undefined;
    return file?.botSourcePath
      ? [file]
      : attachment.content.flatMap((part) =>
          part.type === "file"
            ? [
                pathFile(part.data, {
                  name: attachment.name,
                  contentType: part.mimeType,
                }),
              ]
            : [],
        );
  });
  if (!document && !attachments.length && !replyTo) return;
  const pendingSubmission = Symbol();
  drafts.set(key, { pendingSubmission });
  return (rejected: boolean, restoreIfEmpty = false) => {
    const current = drafts.get(key);
    if (
      current?.pendingSubmission !== pendingSubmission &&
      !(rejected && restoreIfEmpty && !current)
    )
      return false;
    if (rejected) {
      drafts.set(key, {
        document,
        attachments:
          replyTo || renewAttachments
            ? attachments.map(fileForFreshSubmission)
            : attachments,
        replyTo,
        restoredSubmission: pendingSubmission,
      });
      onRestored();
      return true;
    }
    drafts.delete(key);
    return false;
  };
}

function composerFiles(composer: ThreadComposerRuntime): BotPathFile[] {
  return composer.getState().attachments.flatMap(({ file }) => {
    const source = file as BotPathFile | undefined;
    return source?.botSourcePath ? [source] : [];
  });
}

/** 主聊和成员各用原 Composer，暂存中的粘贴随草稿在页签间交接。 */
export function useTeamComposerDraftAttachments(
  composer: ThreadComposerRuntime,
  drafts: ChatComposerDrafts,
  scopeKey: string,
  enabled = true,
) {
  type AttachmentRestoration = {
    composer: ThreadComposerRuntime;
    scopeKey: string;
    submission?: symbol;
    pending: Promise<unknown>;
  };
  const draft = drafts.get(scopeKey);
  const restoredSubmission = draft?.restoredSubmission;
  const [completedRestoration, setCompletedRestoration] =
    useState<AttachmentRestoration>();
  const [, refreshUploads] = useReducer((version: number) => version + 1, 0);
  const restoration = useRef<AttachmentRestoration>(undefined);
  useEffect(() => {
    if (!enabled) {
      restoration.current = undefined;
      return;
    }
    let active = true;
    let restoring = true;
    let previous:
      ReturnType<ThreadComposerRuntime["getState"]>["attachments"] | undefined;
    const save = () => {
      if (!active || restoring) return;
      const { attachments } = composer.getState();
      if (previous === attachments) return;
      previous = attachments;
      updateDraft(drafts, scopeKey, { attachments: composerFiles(composer) });
    };
    if (
      restoration.current?.composer !== composer ||
      restoration.current.scopeKey !== scopeKey ||
      restoration.current.submission !== restoredSubmission
    ) {
      const draft = drafts.get(scopeKey);
      const next: AttachmentRestoration = {
        composer,
        scopeKey,
        submission: restoredSubmission,
        pending:
          draft?.attachments?.length || draft?.uploads?.size
            ? Promise.allSettled(draft.uploads ?? []).then(async () => {
                if (restoration.current !== next) return;
                const currentFiles = new Set(
                  composerFiles(composer).map((file) => file.botSourcePath),
                );
                await Promise.allSettled(
                  (drafts.get(scopeKey)?.attachments ?? [])
                    .filter((file) => !currentFiles.has(file.botSourcePath))
                    .map((file) => composer.addAttachment(file)),
                );
              })
            : Promise.resolve(),
      };
      restoration.current = next;
    }
    const restore = restoration.current;
    void restore.pending.then(() => {
      if (!active) return;
      restoring = false;
      save();
      setCompletedRestoration(restore);
    });
    const unsubscribe = composer.subscribe(save);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [composer, drafts, enabled, restoredSubmission, scopeKey]);
  const addPastedFiles = async (
    files: readonly File[],
    onAdded: () => void,
    onError: () => void,
  ) => {
    const uploads = drafts.get(scopeKey)?.uploads ?? new Set<Promise<void>>();
    // 移交使用同一组未完成的上传。完成时以草稿当前归属为准。
    const owner = () =>
      [...drafts].find(([, draft]) => draft.uploads === uploads);
    const pending = (async () => {
      for (const file of files) {
        try {
          await composer.addAttachment(file);
          const sourcePath = (file as BotPathFile).botSourcePath;
          const draft = owner();
          if (
            draft &&
            sourcePath &&
            !draft[1].attachments?.some(
              (item) => item.botSourcePath === sourcePath,
            )
          ) {
            updateDraft(drafts, draft[0], {
              attachments: [
                ...(draft[1].attachments ?? []),
                file as BotPathFile,
              ],
            });
          }
          if (draft?.[0] === scopeKey) onAdded();
        } catch {
          onError();
        }
      }
    })();
    uploads.add(pending);
    updateDraft(drafts, scopeKey, { uploads });
    refreshUploads();
    try {
      await pending;
    } finally {
      uploads.delete(pending);
      const draft = owner();
      if (draft && uploads.size === 0)
        updateDraft(drafts, draft[0], { uploads: undefined });
      refreshUploads();
    }
  };
  return {
    addPastedFiles,
    attachmentsPending:
      enabled &&
      Boolean(
        draft?.uploads?.size ||
        (draft?.attachments?.length &&
          (completedRestoration?.composer !== composer ||
            completedRestoration.scopeKey !== scopeKey ||
            completedRestoration.submission !== restoredSubmission)),
      ),
  };
}

export function useChatWorkflowPicker(
  drafts: ChatComposerDrafts,
  scopeKey: string,
  enabled: boolean,
  { preserveTextDraft = false }: { preserveTextDraft?: boolean } = {},
) {
  const client = useQueryClient();
  const [{ workflow, workflowOnly }, setSelection] = useState<{
    workflow?: ChatWorkflowReference;
    workflowOnly: boolean;
  }>({ workflowOnly: false });
  const picker: ChatWorkflowPicker | undefined =
    enabled || preserveTextDraft
      ? {
          draft: drafts.get(scopeKey)?.document,
          restoredSubmission: drafts.get(scopeKey)?.restoredSubmission,
          preserveTextDraft,
          saveDraft(document) {
            updateDraft(drafts, scopeKey, { document });
          },
          onSelectionChange(workflow, workflowOnly) {
            setSelection((current) =>
              current.workflow?.id === workflow?.id &&
              current.workflow?.name === workflow?.name &&
              current.workflowOnly === workflowOnly
                ? current
                : { workflow, workflowOnly },
            );
          },
          search: enabled
            ? async (text) => {
                const search = text.trim().slice(0, 200);
                const matches: ChatWorkflowReference[] = [];
                let before: number | undefined;
                let beforeId: string | undefined;
                do {
                  const page = await client.fetchQuery({
                    ...listWorkflowsOptions(
                      withLocalErrorSurface({
                        query: {
                          search,
                          limit: candidateLimit,
                          before,
                          beforeId,
                        },
                      }),
                    ),
                    staleTime: 1_000,
                  });
                  for (const item of page.items ?? []) {
                    if (item.id && item.currentRevisionId && item.title)
                      matches.push({ id: item.id, name: item.title });
                  }
                  before = page.nextBefore;
                  beforeId = page.nextBeforeId;
                } while (matches.length < candidateLimit && before && beforeId);
                return matches.slice(0, candidateLimit);
              }
            : undefined,
        }
      : undefined;
  return { workflow, workflowOnly, picker };
}
