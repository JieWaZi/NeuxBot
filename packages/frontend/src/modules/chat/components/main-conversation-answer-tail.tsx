import { useSyncExternalStore } from "react";
import type {
  ConversationSubject,
  PublicMessage,
} from "../api/main-conversation";
import type { MainConversationProfile } from "../model/main-conversation-message-data";
import {
  continuesMainReply,
  mainConversationWorkRequest,
  type MainConversationWork,
} from "../model/main-conversation-message-group";
import type { ChatFileOpenRequest } from "./chat-attachment";
import { PublicConversationMessage } from "./main-conversation-message";
import { MainConversationWait } from "./main-conversation-wait";

export type MainAnswerPreview = {
  id: string;
  conversationId: string;
  workChatId: string;
  executionId: string;
  inputMessageId: string;
  content: string;
};

const noAnswers = new Map<string, MainAnswerPreview>();

/** 临时正文按帧合并，只通知消费尾部的组件。 */
export function createMainConversationAnswerPreviews() {
  const listeners = new Set<() => void>();
  let current: ReadonlyMap<string, MainAnswerPreview> = noAnswers;
  let pending: Map<string, MainAnswerPreview> | undefined;
  let frame: number | undefined;
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const cancelPending = () => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pending = undefined;
  };
  return {
    push(answer: MainAnswerPreview, activeExecutions: ReadonlySet<string>) {
      pending ??= new Map(current);
      for (const id of pending.keys()) {
        if (!activeExecutions.has(id)) pending.delete(id);
      }
      pending.set(answer.executionId, answer);
      frame ??= requestAnimationFrame(() => {
        const next = pending;
        frame = undefined;
        pending = undefined;
        if (!next) return;
        current = next;
        notify();
      });
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => current,
    cancelPending,
    clear() {
      cancelPending();
      if (current === noAnswers) return;
      current = noAnswers;
      notify();
    },
  };
}

export function MainConversationAnswerTail({
  previews,
  tailAvatar,
  subject,
  conversationId,
  active,
  activeWork,
  committed,
  waits,
  waitingForPartner,
  profiles,
  openFile,
  openSource,
}: {
  tailAvatar?: PublicMessage;
  previews: ReturnType<typeof createMainConversationAnswerPreviews>;
  subject: ConversationSubject;
  conversationId?: string;
  active: boolean;
  activeWork?: readonly MainConversationWork[];
  committed: ReadonlyMap<PublicMessage["id"], PublicMessage>;
  waitingForPartner: boolean;
  waits: readonly { row: PublicMessage; waitingWork?: MainConversationWork }[];
  profiles: ReadonlyMap<string, MainConversationProfile | undefined>;
  openFile: (request: ChatFileOpenRequest) => void;
  openSource: (workChatId: string, messageId?: string) => void;
}) {
  const answers = useSyncExternalStore(previews.subscribe, previews.snapshot);
  if (!active) return null;
  const inTeam = subject.subjectType === "team";
  const visibleAnswers = (activeWork ?? []).flatMap((work) => {
    const answer = work.executionId ? answers.get(work.executionId) : undefined;
    const input = answer && committed.get(answer.inputMessageId);
    if (
      !answer ||
      answer.conversationId !== conversationId ||
      committed.has(answer.id) ||
      input?.role !== "user" ||
      input.sourceChatId !== work.workChatId ||
      answer.workChatId !== work.workChatId ||
      work.inputMessageId !== answer.inputMessageId ||
      work.defaultConversation
    ) {
      return [];
    }
    return [{ answer, work }];
  });
  const previewedInputs = new Set(
    visibleAnswers.map(({ answer }) => answer.inputMessageId),
  );
  // 发件可能已翻到旧页。个人会话始终共用一个尾部提示。
  const personalWait = !inTeam
    ? waits.findLast(({ row }) => row.id && !previewedInputs.has(row.id))
    : undefined;
  return (
    <>
      {visibleAnswers.map(({ answer, work }, index) => (
        <PublicConversationMessage
          key={answer.id}
          subject={subject}
          row={{
            id: answer.id,
            role: "assistant",
            content: answer.content,
            sourceChatId: answer.workChatId,
            traceExecutionId: answer.executionId,
            sourceWakerId: work.sourceWakerId,
          }}
          partner={profiles.get(
            inTeam ? (work.sourceWakerId ?? "") : subject.subjectId,
          )}
          active={active}
          continued={
            !subject.conversationId &&
            continuesMainReply(
              index === 0 ? tailAvatar : visibleAnswers[index - 1]?.work,
              work,
              !inTeam,
            )
          }
          avatarActivity={
            work.hasPublicReply
              ? undefined
              : (mainConversationWorkRequest(work) ?? "working")
          }
          preview
          openFile={openFile}
        />
      ))}
      {inTeam
        ? waits.map(({ row, waitingWork }) =>
            row.id && !previewedInputs.has(row.id) ? (
              <MainConversationWait
                key={`reply-wait:${row.id}`}
                subject={subject}
                work={waitingWork}
                memberWakerId={row.memberWakerId}
                openSource={(workChatId) => openSource(workChatId, row.id)}
              />
            ) : null,
          )
        : (waitingForPartner || personalWait) && (
            <MainConversationWait
              key="reply-wait"
              subject={subject}
              work={personalWait?.waitingWork}
              openSource={(workChatId) =>
                openSource(workChatId, personalWait?.row.id)
              }
            />
          )}
    </>
  );
}
