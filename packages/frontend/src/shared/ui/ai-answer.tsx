import {
  AIAnswer as CleanAnswer,
  type AnswerSource as CleanSource,
} from "#affectui/ai-answer-clean";
import {
  createContext,
  memo,
  useContext,
  useMemo,
  useState,
  useRef,
  useLayoutEffect,
  useId,
  useCallback,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";
import { useContentVisibility } from "@/shared/lib/content-presentation";
import { ContentVisibility } from "@/shared/lib/content-visibility";
import { WebReferenceLink } from "@/shared/workspace/file-reference-link";

export type AnswerSource = CleanSource & { number: string; href: string };
type RegisterSources = (
  id: string,
  sources: readonly AnswerSource[],
) => () => void;
const Register = createContext<RegisterSources | null>(null);
const Citation = createContext<((href: string) => ReactNode) | null>(null);

// Markdown 的同一次解析提供正文和可核验的链接，连续正文片段共用一排来源。
export function AnswerSources({
  sources,
}: {
  sources: readonly AnswerSource[];
}) {
  const id = useId();
  const register = useContext(Register);
  useLayoutEffect(() => register?.(id, sources), [register, id, sources]);
  return null;
}

export function AnswerCitation({ source }: { source: AnswerSource }) {
  const cite = useContext(Citation);
  return (
    cite?.(source.href) ?? (
      <WebReferenceLink href={source.href}>{source.number}</WebReferenceLink>
    )
  );
}

const AnimateText = createContext(false);
// 每帧最多追加一次，限制长段落中的动画节点数，旧片段合并回普通文本。
const maxAnimatedChunks = 32;

// 以实际到达的片段为边界，连续中文也能渐显。只记录最近的分界，正文始终直接来自 Markdown。
export const AnswerStreamText = memo(function AnswerStreamText({
  text,
}: {
  text: string;
}) {
  const animate = useContext(AnimateText);
  const [previous, setPrevious] = useState(() => ({
    text,
    starts: animate ? [0] : [],
  }));
  if (previous.text !== text || (!animate && previous.starts.length)) {
    const appended = animate && text.startsWith(previous.text);
    setPrevious({
      text,
      starts: appended
        ? [
            ...previous.starts.slice(1 - maxAnimatedChunks),
            previous.text.length,
          ]
        : [],
    });
    return text;
  }
  const { starts } = previous;
  if (!starts.length) return text;
  return (
    <>
      {text.slice(0, starts[0])}
      {starts.map((start, i) => (
        <span className="ui-ansc__w" key={start}>
          {text.slice(start, starts[i + 1])}
        </span>
      ))}
    </>
  );
});

export function AIAnswer({
  answer,
  streaming,
  framed = false,
}: {
  answer: ReactNode;
  streaming: boolean;
  framed?: boolean;
}) {
  const { t, i18n } = useTranslation("chat");
  const active = useContext(ContentVisibility);
  const bodyRef = useRef<HTMLDivElement>(null);
  const animate = useContentVisibility(bodyRef, streaming && active);
  const [groups, setGroups] = useState(
    () => new Map<string, readonly AnswerSource[]>(),
  );
  const register = useCallback<RegisterSources>((id, items) => {
    setGroups((previous) => new Map(previous).set(id, items));
    return () =>
      setGroups((previous) => {
        const next = new Map(previous);
        next.delete(id);
        return next;
      });
  }, []);
  const sources = useMemo(() => {
    const unique = new Map<string, AnswerSource>();
    for (const items of groups.values())
      for (const source of items)
        if (!unique.has(source.href)) unique.set(source.href, source);
    return [...unique.values()];
  }, [groups]);
  const english = i18n.resolvedLanguage === "en-US";
  return (
    <CleanAnswer
      framed={framed}
      answer=""
      sources={streaming ? [] : sources}
      streaming={streaming}
      animate={animate}
      host={{
        bodyRef,
        link: WebReferenceLink,
        sourcesLabel: t("answerSources"),
        moreLabel: english ? "more" : "更多",
        collapseLabel: english ? "less" : "收起",
        markdown: (cite) => (
          <Register value={register}>
            <Citation value={cite}>
              <AnimateText value={animate}>{answer}</AnimateText>
            </Citation>
          </Register>
        ),
      }}
    />
  );
}
