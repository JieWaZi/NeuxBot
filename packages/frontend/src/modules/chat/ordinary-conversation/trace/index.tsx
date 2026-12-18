import { MessageActionButton } from "#affectui/message-actions-clean";
import {
  createContext,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { Dialog, DialogContent } from "@/shared/ui/dialog";
import { ToolCallsNetwork } from "#affectui/tool-calls-network-clean";
import {
  traceNetwork,
  useExecutionTrace,
  type TraceSource,
} from "./execution-trace";
import { useExecutionTraceLabels } from "./labels";

type Selection = TraceSource & { trigger: HTMLButtonElement; scopeId?: string };
function sameTrace(selected: TraceSource | undefined, source: TraceSource) {
  return (
    !!selected &&
    selected.chatId === source.chatId &&
    selected.executionId === source.executionId &&
    selected.conversationId === source.conversationId &&
    selected.defaultSubject?.subjectType ===
      source.defaultSubject?.subjectType &&
    selected.defaultSubject?.subjectId === source.defaultSubject?.subjectId &&
    selected.defaultSubject?.conversationId ===
      source.defaultSubject?.conversationId
  );
}
const TraceDialogContext = createContext<{
  id: string;
  selection?: Selection;
  toggle: (source: TraceSource, trigger: HTMLButtonElement) => void;
} | null>(null);

export function ExecutionTraceButton(source: TraceSource) {
  const dialog = useContext(TraceDialogContext);
  const labels = useExecutionTraceLabels();
  if (!dialog || !source.chatId || !source.executionId) return null;
  const expanded = sameTrace(dialog.selection, source);
  const label = expanded ? labels.close : labels.open;
  return (
    <MessageActionButton
      icon="trace"
      label={label}
      aria-haspopup="dialog"
      aria-expanded={expanded}
      aria-controls={expanded ? dialog.id : undefined}
      onClick={(event) => {
        event.stopPropagation();
        dialog.toggle(source, event.currentTarget);
      }}
    />
  );
}

export function ExecutionTraceProvider({
  children,
  scopeId,
  teamId,
}: {
  children: ReactNode;
  teamId?: string;
  scopeId?: string;
}) {
  const id = useId();
  const [selection, select] = useState<Selection>();
  const content = useRef<HTMLDivElement>(null);
  const restore = useRef<HTMLButtonElement | null>(null);
  if (selection && selection.scopeId !== scopeId) select(undefined);
  // 公开发言可能在弹窗打开时替换等待行。关闭后把焦点交回同一轮的新入口。
  const controls = useMemo(() => {
    function close() {
      restore.current = selection?.trigger.isConnected
        ? selection.trigger
        : (content.current?.querySelector<HTMLButtonElement>(
            `button[aria-controls="${id}"]`,
          ) ?? null);
      select(undefined);
    }
    return {
      id,
      selection,
      close,
      toggle(source: TraceSource, trigger: HTMLButtonElement) {
        if (sameTrace(selection, source)) close();
        else select({ ...source, trigger, scopeId });
      },
    };
  }, [selection, id, scopeId]);
  return (
    <TraceDialogContext value={controls}>
      <div ref={content} className="flex h-full min-h-0 w-full min-w-0 flex-1">
        {children}
      </div>
      <Dialog
        open={!!selection}
        onOpenChange={(open) => {
          if (!open) controls.close();
        }}
      >
        {selection && (
          <ExecutionTraceDialog
            key={JSON.stringify([
              selection.conversationId,
              selection.chatId,
              selection.executionId,
              selection.defaultSubject?.subjectType,
              selection.defaultSubject?.subjectId,
              selection.defaultSubject?.conversationId,
            ])}
            id={id}
            source={selection}
            teamId={teamId}
            restoreFocus={() => {
              restore.current?.focus({ preventScroll: true });
              restore.current = null;
            }}
          />
        )}
      </Dialog>
    </TraceDialogContext>
  );
}

function ExecutionTraceDialog({
  id,
  source,
  teamId,
  restoreFocus,
}: {
  id: string;
  source: TraceSource;
  teamId?: string;
  restoreFocus: () => void;
}) {
  const { query, offline } = useExecutionTrace(source, teamId);
  const labels = useExecutionTraceLabels();
  const { data } = query;
  const network = useMemo(
    () => data && traceNetwork(data, labels),
    [data, labels],
  );
  const [detail, setDetail] = useState<string | null>(null);
  const unavailable = data === null;
  const failure = unavailable || query.isError;
  return (
    <DialogContent
      id={id}
      title={labels.title}
      size="xl"
      aria-describedby={undefined}
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        restoreFocus();
      }}
      onEscapeKeyDown={(event) => {
        // Radix 在捕获阶段监听 Escape。先让搜索、时间范围与步骤详情各自关闭。
        const target = event.target;
        if (
          (target instanceof HTMLInputElement && target.value) ||
          (target instanceof HTMLElement && target.hasAttribute("data-brush"))
        ) {
          event.preventDefault();
        } else if (
          detail &&
          network?.calls.some((item) => item.id === detail)
        ) {
          event.preventDefault();
          setDetail(null);
        }
      }}
    >
      <div className="min-h-0 overflow-auto overscroll-contain px-4 pb-5 sm:px-6">
        {data?.coverage === "partial" && (
          <p className="type-ui text-muted-foreground pb-2">{labels.partial}</p>
        )}
        {failure ? (
          <div
            role="alert"
            className="type-body text-destructive flex flex-wrap items-center justify-between gap-2 p-3"
          >
            {unavailable ? labels.unavailable : labels.failed}
            <Button
              type="button"
              size="sm"
              variant="secondary"
              loading={query.isFetching}
              onClick={() => void query.refetch()}
            >
              {labels.retry}
            </Button>
          </div>
        ) : offline ? (
          <p role="status" className="type-ui text-warning p-3">
            {labels.offline}
          </p>
        ) : null}
        {query.isPending ? (
          <div
            role="status"
            aria-label={labels.title}
            aria-busy="true"
            className="space-y-4 p-3"
          >
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-5/6" />
          </div>
        ) : network ? (
          <ToolCallsNetwork
            {...network}
            labels={labels}
            title={labels.title}
            openId={detail}
            onOpenChange={setDetail}
            renderDetailContent={({ id }) => {
              const text = network.thinkingById.get(id);
              if (!text) return;
              return {
                label: labels.thinkingText,
                content: (
                  <p
                    dir="auto"
                    tabIndex={0}
                    className="type-body text-foreground focus-visible:ring-ring rounded-sm wrap-anywhere whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-inset"
                  >
                    {text}
                  </p>
                ),
              };
            }}
          />
        ) : !failure ? (
          <p role="status" className="type-body text-muted-foreground p-3">
            {labels.empty}
          </p>
        ) : null}
      </div>
    </DialogContent>
  );
}
