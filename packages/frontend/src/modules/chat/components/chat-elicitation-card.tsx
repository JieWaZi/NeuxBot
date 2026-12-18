import { ExternalLink, Loader2, MessageCircleQuestion } from "lucide-react";
import {
  useContext,
  useCallback,
  useMemo,
  useState,
  type KeyboardEvent,
} from "react";
import { useTranslation } from "react-i18next";

import {
  MainQuestionContext,
  MainQuestionBubble,
  MainQuestionResult,
} from "./main-conversation-question-bubble";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { DecisionCard, type Decision } from "#affectui/decision-card-clean";
import { DecisionResult } from "../ordinary-conversation/controls/decision";
import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import {
  QuestionActions,
  QuestionCard,
  QuestionChoice,
  QuestionOptionLetter,
  QuestionResultHeader,
} from "@/shared/ui/question-card";
import type {
  BotChatMessage,
  ChatPendingElicitation,
} from "../runtime/chat-projection";
import { ChatApprovalCard } from "./chat-approval-card";

export type ElicitationSubmissionState = "idle" | "submitting" | "confirming";

type SchemaField = {
  key: string;
  title: string;
  description?: string;
  options: Array<{ value: string; label: string; description?: string }>;
  multiSelect: boolean;
  minItems: number;
  customKey?: string;
  secret?: boolean;
};

type ParsedSchema = {
  fields: SchemaField[];
  required: string[];
  answerGroups: { keys: string[]; exclusive: boolean }[];
};

type Question = NonNullable<BotChatMessage["question"]>;

type ChatElicitationCardProps = {
  elicitation: ChatPendingElicitation;
  resolution?: Question;
  submissionState?: ElicitationSubmissionState;
  waitingForTurn?: boolean;
  onResolve?: (
    elicitationId: string,
    content: Record<string, unknown>,
    declined: boolean,
  ) => void;
};

const legacyMCPApprovalMessage =
  /^Allow the [^\r\n]+ MCP server to run tool "[^"\r\n]+"\?$/;

/** 旧日志只保存表单和原生文案。命中时复用审批外观，选择仍回复原表单。 */
export function isLegacyMCPApproval({
  mode,
  message,
  requestedSchema,
}: ChatPendingElicitation) {
  if (
    mode !== "form" ||
    !message ||
    !legacyMCPApprovalMessage.test(message.trim())
  )
    return false;
  if (!requestedSchema || typeof requestedSchema !== "object") return false;
  const schema = requestedSchema as Record<string, unknown>;
  return (
    schema.type === "object" &&
    !!schema.properties &&
    typeof schema.properties === "object" &&
    !Array.isArray(schema.properties) &&
    Object.keys(schema.properties).length === 0 &&
    (schema.required === undefined ||
      (Array.isArray(schema.required) && schema.required.length === 0))
  );
}

function parseRequestedSchema(raw: unknown): ParsedSchema | null {
  if (!raw || typeof raw !== "object") return null;
  const schema = raw as Record<string, unknown>;
  const properties = schema.properties;
  if (!properties || typeof properties !== "object") return null;

  const customByQuestion = new Map<string, string>();
  for (const [key, value] of Object.entries(
    properties as Record<string, unknown>,
  )) {
    if (!key.endsWith("_custom")) continue;
    if (!value || typeof value !== "object") continue;
    const field = value as Record<string, unknown>;
    const meta = field._meta as Record<string, unknown> | undefined;
    const askMeta = meta?._askUserQuestionCustomAnswer as
      Record<string, unknown> | undefined;
    const questionId =
      typeof askMeta?.questionId === "string"
        ? askMeta.questionId
        : key.replace(/_custom$/, "");
    customByQuestion.set(questionId, key);
  }

  const fields: SchemaField[] = [];
  for (const [key, value] of Object.entries(
    properties as Record<string, unknown>,
  )) {
    if (key.endsWith("_custom") || key.endsWith("__other")) continue;
    if (!value || typeof value !== "object") continue;
    const field = value as Record<string, unknown>;
    const title =
      typeof field.title === "string" && field.title.trim() ? field.title : key;
    const description =
      typeof field.description === "string" ? field.description : undefined;
    const codexMeta = (field._meta as Record<string, unknown> | undefined)
      ?.codex as Record<string, unknown> | undefined;
    if (codexMeta?.isOtherAnswer) continue;
    const secret = Boolean(codexMeta?.isSecret);
    const options = extractOptions(field);
    const multiSelect =
      field.type === "array" ||
      (Array.isArray(field.type) && field.type.includes("array"));
    fields.push({
      key,
      title,
      description,
      options,
      multiSelect,
      minItems: typeof field.minItems === "number" ? field.minItems : 0,
      customKey:
        customByQuestion.get(key) ??
        findOtherFieldKey(key, properties as Record<string, unknown>),
      secret,
    });
  }
  if (!fields.length) return null;
  const required = requiredKeys(schema.required);
  // 已发出的单选卡使用 oneOf，多选卡使用 anyOf 并允许补充「其他」。
  const answerGroups = (
    Array.isArray(schema.allOf) ? schema.allOf : []
  ).flatMap((group: unknown) => {
    if (!group || typeof group !== "object" || Object.keys(group).length !== 1)
      return [];
    const exclusive = "oneOf" in group;
    const choices = exclusive
      ? group.oneOf
      : "anyOf" in group
        ? group.anyOf
        : undefined;
    if (!Array.isArray(choices)) return [];
    const keys = choices.flatMap((option: unknown) => {
      if (
        !option ||
        typeof option !== "object" ||
        !("required" in option) ||
        Object.keys(option).length !== 1
      )
        return [];
      const keys = requiredKeys(option.required);
      return keys.length === 1 ? keys : [];
    });
    return keys.length > 1 && keys.length === choices.length
      ? [{ keys, exclusive }]
      : [];
  });
  return { fields, required, answerGroups };
}

function requiredKeys(raw: unknown): string[] {
  return Array.isArray(raw)
    ? raw.filter((key): key is string => typeof key === "string")
    : [];
}

function findOtherFieldKey(
  questionId: string,
  properties: Record<string, unknown>,
): string | undefined {
  const candidate = `${questionId}__other`;
  if (properties[candidate]) return candidate;
  for (const [key, value] of Object.entries(properties)) {
    if (!value || typeof value !== "object") continue;
    const field = value as Record<string, unknown>;
    const codexMeta = (field._meta as Record<string, unknown> | undefined)
      ?.codex as Record<string, unknown> | undefined;
    if (codexMeta?.isOtherAnswer && codexMeta.questionId === questionId) {
      return key;
    }
  }
  return undefined;
}

function extractOptions(field: Record<string, unknown>) {
  const enumValues = Array.isArray(field.enum)
    ? field.enum
    : (field.items as Record<string, unknown> | undefined)?.enum;
  if (Array.isArray(enumValues)) {
    return enumValues.flatMap((value) =>
      typeof value === "string"
        ? [{ value, label: value, description: undefined }]
        : [],
    );
  }
  const source =
    (Array.isArray(field.oneOf) && field.oneOf) ||
    ((field.items as Record<string, unknown> | undefined)
      ?.anyOf as unknown[]) ||
    [];
  return source.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const option = entry as Record<string, unknown>;
    const value =
      typeof option.const === "string"
        ? option.const
        : typeof option.title === "string"
          ? option.title
          : "";
    if (!value) return [];
    return [
      {
        value,
        label:
          typeof option.title === "string" && option.title.trim()
            ? option.title
            : value,
        description:
          typeof option.description === "string"
            ? option.description
            : undefined,
      },
    ];
  });
}

export function ChatElicitationCard({
  elicitation,
  resolution,
  submissionState = "idle",
  waitingForTurn = false,
  onResolve,
}: ChatElicitationCardProps) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  const main = useContext(MainQuestionContext);
  const FormCard = main ? MainQuestionBubble : QuestionCard;
  const elicitationId = elicitation.elicitationId ?? "";
  const parsedSchema = useMemo(
    () => parseRequestedSchema(elicitation.requestedSchema),
    [elicitation.requestedSchema],
  );
  const [values, setValues] = useState<Record<string, string | string[]>>({});
  const [customFields, setCustomFields] = useState<Record<string, boolean>>({});

  const updateValue = useCallback((key: string, value: string | string[]) => {
    setValues((current) => ({ ...current, [key]: value }));
  }, []);

  const content = useMemo(() => {
    const content: Record<string, unknown> = {};
    for (const field of parsedSchema?.fields ?? []) {
      const value = values[field.key];
      if (field.multiSelect) {
        const selected = Array.isArray(value) ? value : value ? [value] : [];
        if (selected.length || !field.minItems) content[field.key] = selected;
      } else if (typeof value === "string" && value.trim()) {
        content[field.key] = field.options.length ? value : value.trim();
      }
      if (field.customKey) {
        const customValue = values[field.customKey];
        if (typeof customValue === "string" && customValue.trim()) {
          content[field.customKey] = customValue.trim();
        }
      }
    }
    return content;
  }, [parsedSchema?.fields, values]);
  const canSubmitAnswer = (content: Record<string, unknown>) =>
    !parsedSchema ||
    (parsedSchema.required.every((key) => Object.hasOwn(content, key)) &&
      parsedSchema.answerGroups.every(({ keys, exclusive }) => {
        const count = keys.filter((key) => Object.hasOwn(content, key)).length;
        return exclusive ? count === 1 : count > 0;
      }) &&
      parsedSchema.fields.every((field) => {
        const selection = content[field.key];
        if (Array.isArray(selection) && selection.length < field.minItems)
          return false;
        return (
          !field.multiSelect ||
          !field.minItems ||
          !field.customKey ||
          !customFields[field.key] ||
          Object.hasOwn(content, field.customKey)
        );
      }));
  const canSubmit = canSubmitAnswer(content);
  const submit = useCallback(() => {
    if (!elicitationId || !canSubmit) return;
    onResolve?.(elicitationId, content, false);
  }, [canSubmit, content, elicitationId, onResolve]);

  const decline = useCallback(() => {
    if (!elicitationId) return;
    onResolve?.(elicitationId, {}, true);
  }, [elicitationId, onResolve]);

  const mainChoice =
    main && parsedSchema?.fields.some((field) => field.options.length > 0);
  const singleChoice =
    mainChoice && parsedSchema?.fields.length === 1
      ? parsedSchema.fields[0]
      : undefined;
  const isSubmitting = submissionState !== "idle";
  const disabled = isSubmitting || waitingForTurn;
  const queueStatus =
    (ordinary || mainChoice) && isSubmitting ? (
      <p className="type-ui text-muted-foreground" role="status">
        {submissionState === "confirming"
          ? t("approval.confirming")
          : t("approval.submitting")}
      </p>
    ) : waitingForTurn ? (
      <p className="text-muted-foreground type-ui">
        {t("elicitation.waitingForTurn")}
      </p>
    ) : null;
  const submitOnEnter = (event: KeyboardEvent<HTMLInputElement>) => {
    if (
      event.key !== "Enter" ||
      event.nativeEvent.isComposing ||
      event.keyCode === 229
    )
      return;
    event.preventDefault();
    event.stopPropagation();
    if (!disabled) submit();
  };

  const message = elicitation.message?.trim();
  const choicePrompt = singleChoice
    ? singleChoice.description ||
      (singleChoice.title === singleChoice.key && message) ||
      singleChoice.title
    : undefined;
  const showMessage =
    message &&
    message !== choicePrompt &&
    !parsedSchema?.fields.some(
      (field) =>
        field.title.trim() === message || field.description?.trim() === message,
    );

  if (!resolution?.result && isLegacyMCPApproval(elicitation)) {
    return (
      <div data-chat-elicitation-card data-message-id={elicitationId}>
        <ChatApprovalCard
          approval={{
            approvalId: elicitationId,
            title: message,
            options: [
              { id: "accept", kind: "allow_once" },
              ...(elicitation.allowSkip === false
                ? []
                : [{ id: "decline", kind: "reject_once" }]),
            ],
          }}
          current={1}
          total={1}
          hotkeys={false}
          disabled={waitingForTurn || !onResolve}
          submissionState={submissionState}
          onResolve={(_id, optionId) =>
            optionId === "accept" ? submit() : decline()
          }
        />
        {!isSubmitting && queueStatus}
      </div>
    );
  }

  if (resolution?.result) {
    const fields = parsedSchema?.fields ?? [];
    const resultLabel = t(`elicitation.result.${resolution.result}`);
    const rows = fields.map((field) => {
      const question = choicePrompt ?? fieldQuestion(field);
      const value = resolution.answers?.[field.key];
      const custom = field.customKey
        ? resolution.answers?.[field.customKey]
        : undefined;
      const answers = field.secret
        ? []
        : (Array.isArray(value) ? value : [value]).flatMap((item) => {
            if (typeof item !== "string" || !item.trim()) return [];
            const index = field.options.findIndex(
              (option) => option.value === item,
            );
            return [
              {
                label: field.options[index]?.label ?? item,
                index: index < 0 ? field.options.length : index,
              },
            ];
          });
      if (!field.secret && typeof custom === "string" && custom.trim()) {
        answers.push({ label: custom, index: field.options.length });
      }
      return { field, question, answers };
    });
    const hasVisibleAnswer =
      resolution.result === "accepted" &&
      rows.some(({ answers }) => answers.length);
    if (main && fields.length && (!mainChoice || hasVisibleAnswer)) {
      return (
        <MainQuestionResult
          id={elicitationId}
          status={resultLabel}
          message={message}
          choicePrompt={choicePrompt}
          rows={rows.map(({ field, question, answers }) => ({
            key: field.key,
            title: field.title === field.key ? question : field.title,
            question,
            answer:
              resolution.result === "accepted"
                ? answers
                    .map(({ label }) => label)
                    .join(t("elicitation.answerSeparator"))
                : "",
          }))}
        />
      );
    }
    if (ordinary || mainChoice) {
      return (
        <DecisionResult
          id={elicitationId}
          status={resultLabel}
          accepted={resolution.result === "accepted"}
          message={choicePrompt ?? (showMessage ? message : undefined)}
          rows={rows.map(({ field, question, answers }) => ({
            key: field.key,
            question,
            answer: answers
              .map(({ label }) => label)
              .join(t("elicitation.answerSeparator")),
            description: field.options.length
              ? answers
                  .map(({ index }) => field.options[index]?.description)
                  .filter(Boolean)
                  .join("\n")
              : field.description,
          }))}
        />
      );
    }
    return (
      <QuestionCard id={elicitationId} busy={isSubmitting}>
        {showMessage || fields.length === 0 ? (
          <QuestionResultHeader status={resultLabel}>
            {showMessage ? (
              <p className="type-title min-w-0 font-medium break-words whitespace-pre-wrap">
                {message}
              </p>
            ) : null}
          </QuestionResultHeader>
        ) : null}
        {rows.map(({ field, question, answers }, fieldIndex) => (
          <div key={field.key} className="space-y-1">
            <QuestionResultHeader
              status={
                !showMessage && fieldIndex === 0 ? resultLabel : undefined
              }
            >
              <p className="type-label min-w-0 font-medium break-words whitespace-pre-wrap">
                {question}
              </p>
            </QuestionResultHeader>
            {field.options.length === 0 && field.description ? (
              <p className="text-muted-foreground type-caption break-words whitespace-pre-wrap">
                {field.description}
              </p>
            ) : null}
            {answers.length > 0 ? (
              <ul className="type-body space-y-1">
                {answers.map((answer) => (
                  <li
                    key={`${answer.index}:${answer.label}`}
                    className="flex items-start gap-2 break-words whitespace-pre-wrap"
                  >
                    <QuestionOptionLetter index={answer.index} selected />
                    <span className="min-w-0">{answer.label}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
      </QuestionCard>
    );
  }

  if (elicitation.mode === "url" && elicitation.url) {
    return (
      <QuestionCard id={elicitationId} busy={isSubmitting}>
        <div className="flex items-start gap-2">
          <MessageCircleQuestion className="text-muted-foreground mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 space-y-1">
            <p className="type-label">{elicitation.message}</p>
            <a
              href={elicitation.url}
              target="_blank"
              rel="noreferrer"
              className="text-link type-caption inline-flex items-center gap-1 break-all hover:underline"
            >
              {elicitation.url}
              <ExternalLink className="size-3.5 shrink-0" />
            </a>
          </div>
        </div>
        {queueStatus}
        <div className="flex flex-wrap justify-end gap-2">
          {(!ordinary || elicitation.allowSkip !== false) && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={decline}
            >
              {t("elicitation.decline")}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={disabled}
            onClick={() => onResolve?.(elicitationId, {}, false)}
          >
            {isSubmitting ? (
              <Loader2 className="size-4 animate-spin" />
            ) : (
              t("elicitation.continue")
            )}
          </Button>
        </div>
      </QuestionCard>
    );
  }

  const choose = (field: SchemaField, value: string) => {
    const previous = values[field.key];
    if (field.multiSelect) {
      const selected = Array.isArray(previous) ? previous : [];
      updateValue(
        field.key,
        selected.includes(value)
          ? selected.filter((item) => item !== value)
          : [...selected, value],
      );
      return;
    }
    updateValue(field.key, value);
    if (field.customKey) updateValue(field.customKey, "");
    setCustomFields((current) => ({ ...current, [field.key]: false }));
  };
  const directChoice = singleChoice && !singleChoice.multiSelect;
  const task = directChoice && showMessage ? message : undefined;
  const actions = (
    <QuestionActions
      canSubmit={canSubmit}
      disabled={disabled}
      submitting={isSubmitting}
      onSkip={elicitation.allowSkip !== false ? decline : undefined}
      onSubmit={directChoice ? undefined : submit}
    />
  );

  if ((ordinary || mainChoice) && parsedSchema) {
    const decisions: Decision[] = parsedSchema.fields.map((field) => {
      const value = values[field.key];
      const question = choicePrompt ?? fieldQuestion(field);
      const custom = field.options.length > 0;
      const inputKey = custom ? field.customKey : field.key;
      const inputValue = inputKey && values[inputKey];
      return {
        id: field.key,
        question,
        task: field.multiSelect
          ? t("elicitation.multipleChoiceHint")
          : !custom
            ? field.description
            : task,
        options: field.options.map((option) => ({
          id: option.value,
          title: option.label,
          summary: option.description,
        })),
        form: {
          selected: Array.isArray(value) ? value : value ? [value] : [],
          multiple: field.multiSelect,
          disabled,
          input: inputKey
            ? {
                label: custom ? t("elicitation.other") : question,
                placeholder: custom
                  ? t("elicitation.otherPlaceholder")
                  : t("elicitation.answerPlaceholder"),
                secret: field.secret,
                value: typeof inputValue === "string" ? inputValue : "",
                onChange: (text) => {
                  updateValue(inputKey, text);
                  if (custom && !field.multiSelect && text.trim())
                    updateValue(field.key, "");
                },
                onSubmit: !disabled && canSubmit ? submit : undefined,
              }
            : undefined,
        },
      };
    });
    return (
      <article
        data-chat-elicitation-card
        data-message-id={elicitationId}
        aria-busy={isSubmitting || undefined}
        className={
          main ? "max-w-chat-question w-full min-w-0 space-y-2" : undefined
        }
      >
        {showMessage && !task && <p>{message}</p>}
        <DecisionCard
          key={elicitationId}
          decisions={decisions}
          actions={actions}
          labels={{
            needsYou: t("waitingElicitation"),
            later: t("collapseProcess"),
            show: t("elicitation.show"),
            previous: t("elicitation.previous"),
            next: t("elicitation.nextQuestion"),
            of: (current, total) => `${current} / ${total}`,
            waiting: (count) => String(count),
            send: t("elicitation.submitAnswer"),
          }}
          onDecide={(id, answer) => {
            const field = parsedSchema.fields.find((item) => item.key === id);
            if (
              !disabled &&
              field &&
              typeof answer === "object" &&
              answer.option !== undefined
            ) {
              choose(field, answer.option);
              // 点选时本轮 state 仍是旧草稿。单选与自填互斥，只提交这次选择。
              if (directChoice && elicitationId && answer.option.trim()) {
                const selected = { [field.key]: answer.option };
                if (canSubmitAnswer(selected))
                  onResolve?.(elicitationId, selected, false);
              }
            }
          }}
        />
        {queueStatus}
      </article>
    );
  }

  return (
    <FormCard id={elicitationId} busy={isSubmitting}>
      {showMessage ? (
        <p
          className={
            main
              ? undefined
              : "type-title font-medium break-words whitespace-pre-wrap"
          }
        >
          {message}
        </p>
      ) : null}
      {parsedSchema ? (
        <div className={main ? "space-y-3 py-1" : "space-y-5 p-1"}>
          {parsedSchema.fields.map((field) => {
            const customKey = field.customKey;
            const customOpen = Boolean(customFields[field.key]);
            const question = fieldQuestion(field);
            const currentValue = values[field.key];
            return (
              <fieldset
                key={field.key}
                className="min-w-0 space-y-2"
                disabled={disabled}
              >
                <legend
                  className={
                    main
                      ? "type-label mb-1 font-medium"
                      : "type-title mb-2 font-medium break-words whitespace-pre-wrap"
                  }
                >
                  {question}
                </legend>
                {field.options.length === 0 && field.description ? (
                  <p className="text-muted-foreground type-caption">
                    {field.description}
                  </p>
                ) : null}
                {field.multiSelect ? (
                  <p className="text-muted-foreground type-caption">
                    {t("elicitation.multipleChoiceHint")}
                  </p>
                ) : null}
                {field.options.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    {field.options.map((option, index) => {
                      const selected = field.multiSelect
                        ? Array.isArray(currentValue) &&
                          currentValue.includes(option.value)
                        : currentValue === option.value;
                      return (
                        <QuestionChoice
                          key={option.value}
                          index={index}
                          label={option.label}
                          description={option.description}
                          selected={selected}
                          disabled={disabled}
                          onClick={() => choose(field, option.value)}
                        />
                      );
                    })}
                    {customKey ? (
                      <QuestionChoice
                        index={field.options.length}
                        label={t("elicitation.other")}
                        selected={customOpen}
                        disabled={disabled}
                        onClick={() => {
                          setCustomFields((current) => ({
                            ...current,
                            [field.key]: !customOpen,
                          }));
                          if (customOpen) updateValue(customKey, "");
                          if (!field.multiSelect) updateValue(field.key, "");
                        }}
                      />
                    ) : null}
                  </div>
                ) : (
                  <Input
                    aria-label={question}
                    placeholder={t("elicitation.answerPlaceholder")}
                    onKeyDown={submitOnEnter}
                    type={field.secret ? "password" : "text"}
                    value={typeof currentValue === "string" ? currentValue : ""}
                    disabled={disabled}
                    onChange={(event) =>
                      updateValue(field.key, event.target.value)
                    }
                  />
                )}
                {customKey && customOpen ? (
                  <div className="pl-8">
                    <Input
                      aria-label={t("elicitation.other")}
                      type={field.secret ? "password" : "text"}
                      placeholder={t("elicitation.otherPlaceholder")}
                      onKeyDown={submitOnEnter}
                      value={
                        typeof values[customKey] === "string"
                          ? values[customKey]
                          : ""
                      }
                      disabled={disabled}
                      onChange={(event) =>
                        updateValue(customKey, event.target.value)
                      }
                    />
                  </div>
                ) : null}
              </fieldset>
            );
          })}
        </div>
      ) : null}
      {queueStatus}
      {actions}
    </FormCard>
  );
}

function fieldQuestion(field: SchemaField) {
  return field.options.length > 0
    ? field.description || field.title
    : field.title;
}
