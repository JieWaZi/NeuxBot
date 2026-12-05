import {
  useEffect,
  useEffectEvent,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

type SearchInput = Pick<
  ComponentProps<"input">,
  "value" | "onChange" | "onCompositionStart" | "onCompositionEnd" | "onBlur"
>;

/** 把正在编辑的文字保留在输入框，合成结束且输入停顿后统一提交路由和查询。 */
export function RouteSearchDraft({
  value,
  routeKey,
  active = true,
  delay = 250,
  children,
  onDraft,
  onCommit,
}: {
  value: string;
  routeKey: string;
  active?: boolean;
  delay?: number;
  children: (input: SearchInput) => ReactNode;
  onDraft?: (text: string) => void;
  onCommit: (text: string) => void;
}) {
  const [draft, setDraft] = useState({
    routeKey,
    text: value,
    composing: false,
    submitted: false,
  });
  if (draft.routeKey !== routeKey)
    setDraft({ routeKey, text: value, composing: false, submitted: false });
  function submitDraft() {
    if (!active || draft.submitted || draft.composing || draft.text === value)
      return;
    setDraft({ ...draft, submitted: true });
    onCommit(draft.text);
  }
  const commit = useEffectEvent((pending: typeof draft) => {
    if (pending === draft) submitDraft();
  });
  useEffect(() => {
    if (
      !active ||
      draft.routeKey !== routeKey ||
      draft.submitted ||
      draft.composing ||
      draft.text === value
    )
      return;
    const timer = window.setTimeout(() => commit(draft), delay);
    return () => window.clearTimeout(timer);
  }, [active, draft, routeKey, value, delay]);
  return children({
    value: draft.text,
    onChange: (event) => {
      const text = event.target.value;
      const composing =
        draft.composing ||
        Boolean((event.nativeEvent as InputEvent | undefined)?.isComposing);
      setDraft({ routeKey, text, composing, submitted: false });
      if (!composing) onDraft?.(text);
    },
    onCompositionStart: () => setDraft({ ...draft, composing: true }),
    onCompositionEnd: (event) => {
      const text = event.currentTarget.value;
      setDraft({ routeKey, text, composing: false, submitted: false });
      onDraft?.(text);
    },
    onBlur: (event) => {
      if (
        event.relatedTarget &&
        event.currentTarget.closest("label")?.contains(event.relatedTarget)
      )
        return;
      submitDraft();
    },
  });
}
