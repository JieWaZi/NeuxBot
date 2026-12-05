import type { ComponentProps, ReactNode } from "react";
import { useInRouterContext } from "react-router-dom";
import { useChatFork } from "./chat-fork";
import { ChatThread } from "./chat-thread";

type ThreadProps = ComponentProps<typeof ChatThread>;
type ForkSession = Omit<Parameters<typeof useChatFork>[0], "busy">;

type ChatConversationProps = Omit<ThreadProps, "fork" | "runtime"> & {
  /** 会话入口提供原 Chat、可分支的历史边界及当前授权。 */
  forkSession?: ForkSession;
} & (
    | { runtime: NonNullable<ThreadProps["runtime"]>; composer?: undefined }
    | {
        runtime?: never;
        /** 独立输入区管理自己的运行时，空值只展示正文。 */
        composer: Exclude<ReactNode, undefined>;
      }
  );

/** 普通聊天和来源工作记录共用消息、操作与输入区的装配。 */
export function ChatConversation({
  forkSession,
  composer,
  ...thread
}: ChatConversationProps) {
  const routed = useInRouterContext();
  return (
    <>
      {routed && forkSession ? (
        <ForkableChatConversation {...thread} session={forkSession} />
      ) : (
        <ChatThread {...thread} />
      )}
      {composer}
    </>
  );
}

function ForkableChatConversation({
  session,
  ...thread
}: Omit<ThreadProps, "fork"> & { session: ForkSession }) {
  const fork = useChatFork({
    ...session,
    busy: Boolean(
      thread.isRunning ||
      thread.pendingApprovals?.length ||
      thread.pendingElicitations?.length,
    ),
  });
  return <ChatThread {...thread} fork={fork} />;
}
