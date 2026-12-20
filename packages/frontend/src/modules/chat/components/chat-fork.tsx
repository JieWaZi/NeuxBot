import { MessageActionButton } from "#affectui/message-actions-clean";
import { useOrdinaryConversation } from "../ordinary-conversation/context";
import { createContext, useCallback, useContext, useMemo } from "react";
import {
  useIsMutating,
  useMutation,
  useInfiniteQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import { Shuffle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useNavigate } from "react-router-dom";
import { showPendingNotification } from "@/shared/ui/notification-store";
import { toast } from "@/shared/ui/sonner";

import {
  ChatPanelContext,
  withChatPanelOwner,
} from "@/shared/workspace/chat-panel-navigation";
import {
  forkChatMutation,
  searchWorkspaceInfiniteQueryKey,
} from "@/shared/api/generated/@tanstack/react-query.gen";
import type { GithubComJieWaZiNeuxBotServerInternalChatMessageviewMessage as ChatMessage } from "@/shared/api/generated/types.gen";
import { chatMessagesInfiniteOptions } from "../api/chat-queries";
import { toApiError } from "@/shared/api/errors";
import { chatHref } from "@/shared/lib/chat-navigation";
import { Button } from "@/shared/ui/button";
import { DropdownMenuItem } from "@/shared/ui/dropdown-menu";

// 同一查询客户端中的菜单和回复操作栏共用请求身份及即时互斥。
const operations = new WeakMap<
  QueryClient,
  { pending: Set<string>; requests: Map<string, string> }
>();

const requestStoragePrefix = "chat-fork-request:";

function forkUnavailableReason(
  code: string | undefined,
  t: ReturnType<typeof useTranslation<"chat">>["t"],
) {
  switch (code) {
    case "team":
      return t("forkUnavailableTeam");
    case "busy":
      return t("forkUnavailableBusy");
    case "unfinished":
      return t("forkUnavailableUnfinished");
    case "session_missing":
      return t("forkUnavailableSessionMissing");
    case "session_changed":
      return t("forkUnavailableSessionChanged");
    case "latest_only":
      return t("forkUnavailableLatestOnly");
    default:
      return t("forkUnavailablePositionMissing");
  }
}

function storedRequestId(key: string): string | null {
  try {
    return localStorage.getItem(requestStoragePrefix + key);
  } catch {
    return null;
  }
}

function saveRequestId(key: string, value: string) {
  try {
    localStorage.setItem(requestStoragePrefix + key, value);
  } catch {
    // 存储不可用时，同一窗口仍使用查询客户端中的请求身份。
  }
}

function clearRequestId(key: string) {
  try {
    localStorage.removeItem(requestStoragePrefix + key);
  } catch {
    // 已完成的请求不再依赖本地存储。
  }
}

type ForkTarget = {
  executionId: string;
  available: boolean;
  latest: boolean;
  reasonCode?: string;
};

/** head 基线始终包含全会话末尾；旧页只追加在其之前。 */
export function messageForkTargets(
  messages: readonly ChatMessage[],
  latest: string | undefined,
): ForkTarget[] {
  return messages.flatMap((message) => {
    const executionId = message.inherited ? message.id : message.executionId;
    if (!executionId || !message.fork) return [];
    const isLatest = executionId === latest;
    const outdated = Boolean(message.fork.latestOnly && !isLatest);
    return [
      {
        executionId,
        latest: isLatest,
        available: Boolean(message.fork.available && !outdated),
        reasonCode: outdated ? "latest_only" : message.fork.reasonCode,
      },
    ];
  });
}

type ForkControls = {
  targets: ReadonlyMap<string, ForkTarget>;
  latestTarget?: ForkTarget;
  pending: boolean;
  busy: boolean;
  fork: (executionId: string) => Promise<void>;
};

export const ChatForkContext = createContext<ForkControls | undefined>(
  undefined,
);

export function useChatFork({
  chatId,
  wakerId,
  busy = false,
  enabled = true,
  messages,
  latestExecutionId,
}: {
  chatId?: string;
  wakerId?: string;
  busy?: boolean;
  enabled?: boolean;
  messages: readonly ChatMessage[];
  latestExecutionId?: string;
}): ForkControls {
  const { t } = useTranslation("chat");
  const navigate = useNavigate();
  const panel = useContext(ChatPanelContext);
  const queryClient = useQueryClient();
  const active = Boolean(chatId) && enabled;
  const mutationKey = ["chat-fork", chatId];
  const { mutateAsync } = useMutation({ ...forkChatMutation(), mutationKey });
  const pending = useIsMutating({ mutationKey }) > 0;
  let operation = operations.get(queryClient);
  if (!operation) {
    operation = {
      pending: new Set<string>(),
      requests: new Map<string, string>(),
    };
    operations.set(queryClient, operation);
  }

  const targets = useMemo(() => {
    const byExecution = new Map<string, ForkTarget>();
    if (active) {
      for (const target of messageForkTargets(messages, latestExecutionId)) {
        if (!byExecution.has(target.executionId))
          byExecution.set(target.executionId, target);
      }
    }
    return byExecution;
  }, [active, latestExecutionId, messages]);
  const latestTarget = latestExecutionId
    ? targets.get(latestExecutionId)
    : undefined;
  const fork = useCallback(
    async (executionId: string) => {
      if (!chatId || busy || operation.pending.has(chatId)) return;
      operation.pending.add(chatId);
      const key = `${chatId}:${executionId}`;
      const clientRequestId =
        operation.requests.get(key) ??
        storedRequestId(key) ??
        crypto.randomUUID();
      operation.requests.set(key, clientRequestId);
      saveRequestId(key, clientRequestId);
      const finishNotice = showPendingNotification(t("forkPending"));
      let doneLabel: string | undefined;
      try {
        const result = await mutateAsync({
          path: { chatId },
          body: { executionId, clientRequestId },
        });
        if (!result.chatId) {
          toast.error(t("forkFailed"));
          return;
        }
        void queryClient.invalidateQueries({ queryKey: ["chats", "list"] });
        operation.requests.delete(key);
        clearRequestId(key);
        void queryClient.resetQueries({
          queryKey: searchWorkspaceInfiniteQueryKey(),
        });
        navigate(chatHref(result.chatId, wakerId ?? ""), {
          state: withChatPanelOwner(undefined, panel),
        });
        doneLabel = t("forkCreated");
      } catch (error) {
        const failure = toApiError(error);
        toast.error(
          failure.code === "NETWORK" ? t("forkFailed") : failure.message,
        );
      } finally {
        operation.pending.delete(chatId);
        finishNotice(doneLabel);
      }
    },
    [
      busy,
      chatId,
      mutateAsync,
      navigate,
      operation,
      panel,
      queryClient,
      t,
      wakerId,
    ],
  );
  return useMemo(
    () => ({ targets, latestTarget, pending, busy, fork }),
    [targets, latestTarget, pending, busy, fork],
  );
}

export function MessageForkAction({ message }: { message: ChatMessage }) {
  const { t } = useTranslation("chat");
  const ordinary = useOrdinaryConversation();
  const controls = useContext(ChatForkContext);
  const id = message.inherited ? message.id : message.executionId || message.id;
  const status = message.status;
  if (
    !controls ||
    controls.busy ||
    !id ||
    !status ||
    !["completed", "failed", "canceled"].includes(status)
  )
    return null;
  const target = controls.targets.get(id);
  if (!target) return null;
  const reason = target.available
    ? t("forkHere")
    : forkUnavailableReason(target.reasonCode, t);
  if (ordinary)
    return (
      <MessageActionButton
        icon="fork"
        label={t("forkHere")}
        tip={reason}
        disabled={!target.available || controls.pending}
        onClick={() => void controls.fork(target.executionId)}
      />
    );
  return (
    <span className="inline-flex" title={reason}>
      <Button
        type="button"
        size="icon-sm"
        variant="ghost"
        aria-label={t("forkHere")}
        disabled={!target.available || controls.pending}
        onClick={() => void controls.fork(target.executionId)}
      >
        <Shuffle />
      </Button>
    </span>
  );
}

export function PublicMessageForkMenuItem({
  chatId,
  wakerId,
  executionId,
  busy,
}: {
  chatId: string;
  wakerId: string;
  executionId: string;
  busy?: boolean;
}) {
  const { t } = useTranslation("chat");
  const controls = useChatFork({ chatId, wakerId, busy, messages: [] });
  return (
    <DropdownMenuItem
      title={busy ? t("forkUnavailableBusy") : undefined}
      disabled={busy || controls.pending}
      onSelect={() => void controls.fork(executionId)}
    >
      <Shuffle aria-hidden="true" />
      {t("forkPublicMessage")}
    </DropdownMenuItem>
  );
}

function ForkMenuAction({
  controls,
  busy = false,
}: {
  controls?: ForkControls;
  busy?: boolean;
}) {
  const { t } = useTranslation("chat");
  const target = controls?.latestTarget;
  return (
    <span
      className="block"
      title={
        busy
          ? t("forkUnavailableBusy")
          : target?.available
            ? undefined
            : forkUnavailableReason(target?.reasonCode, t)
      }
    >
      <DropdownMenuItem
        disabled={!target?.available || controls?.pending || busy}
        onSelect={() => {
          if (target?.executionId) void controls?.fork(target.executionId);
        }}
      >
        <Shuffle />
        {t("forkCurrent")}
      </DropdownMenuItem>
    </span>
  );
}

// 用户打开且会话空闲才挂载读取；每次挂载核对同一来源，不能把新鲜 running 缓存当成终态。
function IdleChatForkMenuItem({
  chatId,
  wakerId,
}: {
  chatId: string;
  wakerId?: string;
}) {
  const query = useInfiniteQuery({
    ...chatMessagesInfiniteOptions(chatId),
    refetchOnMount: "always",
  });
  const controls = useChatFork({
    chatId,
    wakerId,
    messages: [...(query.data?.pages ?? [])]
      .reverse()
      .flatMap((page) => page.resources ?? []),
    latestExecutionId: query.data?.pages[0]?.forkLatestExecutionId,
    enabled: query.isSuccess && query.isFetchedAfterMount && !query.isFetching,
  });
  return <ForkMenuAction controls={controls} />;
}

export function ChatForkMenuItem({
  chatId,
  wakerId,
  enabled,
  busy = false,
}: {
  chatId: string;
  wakerId?: string;
  enabled: boolean;
  busy?: boolean;
}) {
  return enabled && !busy ? (
    <IdleChatForkMenuItem chatId={chatId} wakerId={wakerId} />
  ) : (
    <ForkMenuAction busy={busy} />
  );
}
