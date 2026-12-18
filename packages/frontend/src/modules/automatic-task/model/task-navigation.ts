import { chatHref } from "@/shared/lib/chat-navigation";
import { mainConversationHref } from "@/shared/lib/main-conversation-navigation";
import type { RunView } from "./types";

/** 工作流运行打开固定版本 Run，团队和伙伴运行打开各自会话。 */
export function automaticRunHref(run: RunView) {
  if (run.workflowRunId && run.configuration?.workflowId)
    return `/workflows/${run.configuration.workflowId}/runs/${run.workflowRunId}`;
  if (run.threadId && run.configuration?.channelId)
    return `/teams/${run.configuration.channelId}/threads/${run.threadId}`;
  if (run.configuration?.channelId && run.chatId)
    return mainConversationHref({
      kind: "team",
      id: run.configuration.channelId,
      workChatId: run.chatId,
    });
  return run.chatId
    ? chatHref(run.chatId, run.wakerId || "")
    : `/automatic-tasks/${run.taskId}`;
}

/** 在日历与详情之间切换时保留日期和筛选，清除仅属于前一个任务的状态。 */
export function automaticTaskHref(params: URLSearchParams, taskId?: string) {
  const calendar = new URLSearchParams(params);
  calendar.delete("historyPage");
  calendar.delete("run");
  calendar.delete("create");
  const search = calendar.toString();
  return (
    (taskId ? `/automatic-tasks/${taskId}` : "/automatic-tasks") +
    (search ? `?${search}` : "")
  );
}
