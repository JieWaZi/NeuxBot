import { memo, useCallback, useState, type ComponentProps } from "react";
import { ChatPageContent } from "./chat-page";

type ChatProps = ComponentProps<typeof ChatPageContent>;
type RetainedProps = Omit<ChatProps, "presentationScopeKey"> & {
  entry: NonNullable<ChatProps["entry"]>;
  draftBinding?: { scopeKey: string; chatId: string };
  closedChatIds?: readonly string[];
};
type RetainedInstance = {
  props: RetainedProps;
  instanceId: string;
  retain?: boolean;
};

function retainPrevious(instances: RetainedInstance[]) {
  // 保留上一条空闲会话以便快速往返；草稿和正在交接的资源沿用原实例。
  let previousIdle: RetainedInstance | undefined;
  return instances.filter((item) => {
    if (!item.props.chatId) return false;
    if (item.retain) return true;
    previousIdle ??= item;
    return previousIdle === item;
  });
}

/** 单个业务 Scene 内切换 Chat 时，保留与普通 Chat Scene 相同的实例生命周期。 */
export function RetainedChatPageContent(props: RetainedProps) {
  const [state, setState] = useState<{
    current: RetainedInstance;
    previous: RetainedInstance[];
  }>({ current: { props, instanceId: props.entry.scopeKey }, previous: [] });
  const changeRetention = useCallback((instanceId: string, retain: boolean) => {
    setState((current) => {
      const update = (item: RetainedInstance) =>
        item.instanceId === instanceId && Boolean(item.retain) !== retain
          ? { ...item, retain }
          : item;
      const active = update(current.current);
      const previous = current.previous.map(update);
      if (
        active === current.current &&
        previous.every((item, index) => item === current.previous[index])
      )
        return current;
      return { current: active, previous: retainPrevious(previous) };
    });
  }, []);
  if (state.current.props !== props) {
    const sameScope =
      state.current.props.entry.scopeKey === props.entry.scopeKey;
    const bindingDraft =
      !state.current.props.chatId &&
      Boolean(props.chatId) &&
      ((props.draftBinding !== undefined &&
        props.draftBinding.chatId === props.chatId &&
        props.draftBinding.scopeKey === state.current.props.entry.scopeKey) ||
        state.current.props.entry.isHistoryLoading);
    const returning = state.previous.find(
      (item) => item.props.entry.scopeKey === props.entry.scopeKey,
    );
    setState({
      current: {
        ...(sameScope || bindingDraft ? state.current : returning),
        props,
        instanceId:
          sameScope || bindingDraft
            ? state.current.instanceId
            : (returning?.instanceId ?? props.entry.scopeKey),
      },
      previous: retainPrevious(
        (sameScope || bindingDraft
          ? state.previous
          : [
              state.current,
              ...state.previous.filter(
                (item) => item.props.entry.scopeKey !== props.entry.scopeKey,
              ),
            ]
        ).filter(
          (item) => !props.closedChatIds?.includes(item.props.chatId ?? ""),
        ),
      ),
    });
  }
  return (
    <div className="relative h-full min-h-0 min-w-0">
      {[...state.previous, state.current].map(({ props: item, instanceId }) => (
        <RetainedChatInstance
          key={instanceId}
          item={item}
          instanceId={instanceId}
          selected={item.entry.scopeKey === props.entry.scopeKey}
          changeRetention={changeRetention}
        />
      ))}
    </div>
  );
}

const RetainedChatInstance = memo(function RetainedChatInstance({
  item,
  instanceId,
  selected,
  changeRetention,
}: {
  item: RetainedProps;
  instanceId: string;
  selected: boolean;
  changeRetention: (id: string, retain: boolean) => void;
}) {
  const onRetentionChange = useCallback(
    (retain: boolean) => changeRetention(instanceId, retain),
    [changeRetention, instanceId],
  );
  return (
    <div
      className={
        selected
          ? "absolute inset-0"
          : "pointer-events-none invisible absolute inset-0"
      }
      aria-hidden={!selected}
      inert={!selected}
    >
      <ChatPageContent
        {...item}
        presentationScopeKey={instanceId}
        entry={{
          ...item.entry,
          active: selected,
          history: selected ? item.entry.history : undefined,
          mainContent: selected
            ? item.entry.mainContent
            : item.entry.mainContent && {
                ...item.entry.mainContent,
                content: null,
              },
          onRetentionChange,
        }}
      />
    </div>
  );
});
