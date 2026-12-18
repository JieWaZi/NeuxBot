import { createContext, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { userMessageBubbleClassName } from "./chat-layout";

export const MainQuestionContext = createContext(false);

export function MainQuestionBubble({
  id,
  busy,
  children,
}: {
  id: string;
  busy?: boolean;
  children: ReactNode;
}) {
  return (
    <article
      data-chat-elicitation-card
      data-chat-message-card
      data-message-id={id}
      aria-busy={busy || undefined}
      className="bg-message-card-background type-chat w-fit max-w-full min-w-0 space-y-2 rounded-xl rounded-ss-xs px-4 py-1.5 wrap-anywhere whitespace-pre-wrap"
    >
      {children}
    </article>
  );
}

export function MainQuestionResult({
  id,
  message,
  status,
  choicePrompt,
  rows,
}: {
  id: string;
  message?: string;
  status: string;
  choicePrompt?: string;
  rows: { key: string; question: string; title: string; answer: string }[];
}) {
  const { t } = useTranslation("chat");
  const answered = rows.filter((row) => row.answer);
  if (!answered.length) {
    return (
      <MainQuestionBubble id={id}>
        {message && <p dir="auto">{message}</p>}
        {rows.map(({ key, question }) =>
          question !== message ? (
            <p key={key} dir="auto">
              {question}
            </p>
          ) : null,
        )}
        <span className="type-ui text-muted-foreground">{status}</span>
      </MainQuestionBubble>
    );
  }

  const single = answered.length === 1 ? answered[0] : undefined;
  return (
    <article
      data-chat-elicitation-card
      data-message-id={id}
      data-role="user"
      className="flex min-w-0 flex-col items-end gap-1"
    >
      <p
        className="type-ui text-muted-foreground max-w-[78%] truncate pe-1"
        dir="auto"
        title={choicePrompt || message || single?.question}
      >
        {choicePrompt ??
          (single
            ? t("elicitation.answeredPrompt", { question: single.title })
            : t("elicitation.answeredQuestions", { total: answered.length }))}
      </p>
      <div className="max-w-[78%] min-w-0">
        <div
          data-chat-message-bubble
          className={`${userMessageBubbleClassName} rounded-se-xs`}
        >
          {single ? (
            <p dir="auto" className="wrap-anywhere whitespace-pre-wrap">
              {single.answer}
            </p>
          ) : (
            <dl className="space-y-2">
              {answered.map(({ key, title, answer }) => (
                <div key={key} className="wrap-anywhere whitespace-pre-wrap">
                  <dt
                    className="type-ui text-user-message-content/75"
                    dir="auto"
                  >
                    {title}
                  </dt>
                  <dd dir="auto">{answer}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      </div>
    </article>
  );
}
