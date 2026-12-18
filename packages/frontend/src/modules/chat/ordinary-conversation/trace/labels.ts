import { useTranslation } from "react-i18next";
import type { NetworkLabels } from "#affectui/tool-calls-network-clean";

export type ExecutionTraceLabels = NetworkLabels & {
  title: string;
  open: string;
  close: string;
  empty: string;
  failed: string;
  retry: string;
  unavailable: string;
  offline: string;
  partial: string;
  thinkingText: string;
  run: string;
  phases: Record<string, string>;
  toolNames: Record<string, string>;
};

const zh: ExecutionTraceLabels = {
  title: "执行轨迹",
  open: "查看执行轨迹",
  close: "关闭执行轨迹",
  empty: "本轮没有轨迹记录",
  failed: "未能读取执行轨迹",
  retry: "重试",
  unavailable: "执行轨迹不可用",
  offline: "连接中断，轨迹可能未更新",
  partial: "部分记录",
  thinkingText: "思考正文",
  run: "本轮执行",
  kind: {
    subagent: "成员执行",
    stage: "阶段",
    llm: "模型调用",
    tool: "工具调用",
  },
  status: {
    queued: "排队中",
    running: "运行中",
    waiting: "等待回应",
    done: "已完成",
    failed: "失败",
    canceled: "已取消",
    interrupted: "已中断",
    unknown: "未知",
  },
  all: "全部",
  stages: "阶段",
  name: "名称",
  agent: "执行者",
  type: "类型",
  waterfall: "时间线",
  details: "详情",
  input: "输入",
  output: "输出",
  copy: (name) => `复制${name}`,
  copied: "已复制",
  showAll: "显示全部",
  timing: "耗时",
  total: "合计",
  show: "筛选步骤",
  search: "筛选步骤",
  searchLabel: "按名称或执行者筛选",
  clear: "清除",
  range: "时间范围，方向键移动，Shift 加方向键调整长度，Esc 清除",
  timeline: "时间线，可拖动或按方向键选择时间范围",
  reset: "清除筛选",
  noMatch: "没有匹配的步骤",
  added: "个新步骤",
  duration: "耗时",
  started: "起点",
  spans: "步骤",
  closeDetails: "关闭详情",
  tools: "工具",
  errors: "失败",
  tokens: "Token",
  phases: {
    preparation: "准备",
    runtime: "运行",
    thinking: "思考",
    commentary: "进度说明",
    answer: "生成回答",
    approval: "等待审批",
    question: "等待回答",
  },
  toolNames: {
    "Read file": "读取文件",
    "Edit file": "编辑文件",
    Search: "搜索",
    "Run command": "运行命令",
    "Fetch web page": "获取网页",
    "Use tool": "使用工具",
  },
};
const en: ExecutionTraceLabels = {
  title: "Execution trace",
  open: "View execution trace",
  close: "Close execution trace",
  empty: "No trace recorded for this turn",
  failed: "Couldn’t load the trace",
  retry: "Retry",
  unavailable: "Trace unavailable",
  offline: "Disconnected. The trace may be out of date.",
  partial: "Partial trace",
  thinkingText: "Thinking text",
  run: "This turn",
  kind: {
    subagent: "Member run",
    stage: "Stage",
    llm: "Model call",
    tool: "Tool call",
  },
  status: {
    queued: "Queued",
    running: "Running",
    waiting: "Waiting for input",
    done: "Completed",
    failed: "Failed",
    canceled: "Canceled",
    interrupted: "Interrupted",
    unknown: "Unknown",
  },
  all: "All",
  stages: "Stages",
  name: "Name",
  agent: "Agent",
  type: "Type",
  waterfall: "Waterfall",
  details: "Details",
  input: "Input",
  output: "Output",
  copy: (name) => `Copy ${name.toLowerCase()}`,
  copied: "Copied",
  showAll: "Show all",
  timing: "Timing",
  total: "Total",
  show: "Show",
  search: "Filter steps",
  searchLabel: "Filter by name or agent",
  clear: "Clear",
  range:
    "Time range – arrows move it, Shift arrows resize it, Escape clears it",
  timeline: "Timeline – drag to pick a time range, or press an arrow key",
  reset: "Clear filters",
  noMatch: "No matching steps",
  added: "new",
  duration: "Duration",
  started: "Started",
  spans: "Steps",
  closeDetails: "Close details",
  tools: "Tools",
  errors: "Errors",
  tokens: "Tokens",
  phases: {
    preparation: "Prepare",
    runtime: "Run",
    thinking: "Think",
    commentary: "Progress update",
    answer: "Generate answer",
    approval: "Await approval",
    question: "Await answer",
  },
  toolNames: {},
};

export function useExecutionTraceLabels() {
  const { i18n } = useTranslation("chat");
  return i18n.resolvedLanguage === "en-US" ? en : zh;
}
