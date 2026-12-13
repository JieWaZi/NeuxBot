import { Check, ChevronDown } from "lucide-react";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

type DecisionRow = {
  key: string;
  question: string;
  answer: string;
  description?: string;
};

export function DecisionResult({
  id,
  message,
  status,
  accepted,
  rows,
}: {
  id: string;
  message?: string;
  status: string;
  accepted: boolean;
  rows: DecisionRow[];
}) {
  const { t } = useTranslation("chat");
  const answered = rows.filter((row) => row.answer);
  const first = rows[0];
  if (!accepted || !answered.length)
    return (
      <div
        data-chat-elicitation-card
        data-message-id={id}
        className="type-body text-muted-foreground flex min-w-0 items-center gap-2 py-2"
      >
        <span className="shrink-0">{status}</span>
        <span className="min-w-0 truncate" dir="auto">
          {message || first?.question}
        </span>
      </div>
    );

  const single = rows.length === 1 ? first : undefined;
  const description = single?.description?.trim();
  const heading = (
    <>
      <Check
        aria-hidden
        className="size-icon-sm text-success mt-0.5 shrink-0"
      />
      {single ? (
        <span className="min-w-0 break-words whitespace-pre-wrap">
          <span className="sr-only">{status}</span>
          <bdi>{message || single.question}</bdi>
          <bdi className="text-foreground ms-2 font-medium">
            {single.answer}
          </bdi>
        </span>
      ) : (
        <span>
          {answered.length === 1
            ? t("elicitation.answeredOne")
            : t("elicitation.answeredQuestions", { total: answered.length })}
        </span>
      )}
    </>
  );
  if (single && !description)
    return (
      <div
        data-chat-elicitation-card
        data-message-id={id}
        className="type-body text-muted-foreground flex min-w-0 items-start gap-2 py-2"
      >
        {heading}
      </div>
    );

  return (
    <details
      data-chat-elicitation-card
      data-message-id={id}
      className="group/decision type-body text-muted-foreground min-w-0"
    >
      <summary className="hover:text-foreground focus-visible:ring-ring flex cursor-pointer list-none items-start gap-2 rounded-md py-2 outline-none focus-visible:ring-2">
        {heading}
        <ChevronDown
          aria-hidden
          className="size-icon-sm mt-0.5 shrink-0 group-open/decision:rotate-180"
        />
      </summary>
      {single ? (
        <p
          className="type-ui ms-6 pb-2 break-words whitespace-pre-wrap"
          dir="auto"
        >
          {description}
        </p>
      ) : (
        <dl className="grid grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-4 gap-y-1 ps-6 pb-2 break-words whitespace-pre-wrap">
          {answered.map((row) => (
            <Fragment key={row.key}>
              <dt dir="auto">{row.question}</dt>
              <dd dir="auto" className="text-foreground font-medium">
                {row.answer}
              </dd>
            </Fragment>
          ))}
        </dl>
      )}
    </details>
  );
}
