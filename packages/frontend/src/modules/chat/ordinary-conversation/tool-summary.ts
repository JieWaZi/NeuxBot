import type { TFunction } from "i18next";
import type { ThinkingStep } from "@/shared/ui/thinking-state-clean";
import {
  toolActionOf,
  toolCategoryOf,
  type ChatToolArgs,
  type ToolAction,
  type ToolCategory,
} from "../runtime/chat-projection";

// 新消息优先使用动作码。与旧分类含义相同的动作共用文案和聚合位置。
const actionKeys = {
  read_file: "file_read",
  search_files: "file_search",
  modify_file: "file_modify",
  execute_command: "command",
  call_service: "mcp",
  use_skill: "skill",
  list_files: "list_files",
  write_file: "write_file",
  view_image: "view_image",
  run_tests: "run_tests",
  check_project: "check_project",
  build_project: "build_project",
  format_code: "format_code",
  inspect_git: "inspect_git",
  fetch_web: "fetch_web",
  search_web: "search_web",
} as const satisfies Record<Exclude<ToolAction, "other">, string>;

type ToolStatus = ChatToolArgs["status"] | "interrupted";
type SummaryTool = {
  id: string;
  status: ToolStatus;
  category?: ToolCategory;
  action?: ToolAction;
  summary?: ChatToolArgs["safeSummary"];
};

/** 思考或阶段文字划分工具段。每段只列出不同的操作，活动项留在末尾。 */
export function createToolSummary(t: TFunction<"chat">) {
  const steps: ThinkingStep[] = [];
  const tools = new Map<string, ThinkingStep>();
  const running: ThinkingStep[] = [];
  let completed: ThinkingStep | undefined;
  let lastToolLabel: string | undefined;

  function addTool({ id, status, category, action, summary }: SummaryTool) {
    const code = toolActionOf(action);
    const key = code === "other" ? toolCategoryOf(category) : actionKeys[code];
    const network =
      key === "network" ||
      key === "search_web" ||
      key === "fetch_web" ||
      Boolean(summary?.sources?.length);
    const group = `${key}:${status}:${network}`;
    let step = tools.get(group);
    if (!step) {
      const label =
        status === "interrupted"
          ? t("ordinary.interrupted", { action: t(`toolCategory.${key}`) })
          : t(`toolPhrase.${status === "completed" ? "past" : status}.${key}`);
      step = { id, label, network };
      tools.set(group, step);
      if (status === "running") running.push(step);
      else if (network || status !== "completed") steps.push(step);
      else if (completed) completed.label += t("toolPhrase.separator") + label;
      else {
        completed = { id, label };
        steps.push(completed);
      }
    }
    lastToolLabel = step.label;
    if (network) {
      if (summary?.domain) (step.domains ??= []).push(summary.domain);
      if (summary?.sources?.length)
        (step.sources ??= []).push(...summary.sources);
    }
  }

  function addStep(step: ThinkingStep) {
    steps.push(...running, step);
    tools.clear();
    running.length = 0;
    completed = undefined;
    lastToolLabel = undefined;
  }

  function finish() {
    return {
      steps: running.length ? [...steps, ...running] : steps,
      currentLabel: running.at(-1)?.label ?? lastToolLabel,
    };
  }

  return { addTool, addStep, finish };
}
