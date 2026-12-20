import { GlassFolder } from "#affectui/glass-folder";
import {
  Bot,
  ChartNoAxesColumn,
  Clock3,
  File,
  FileText,
  Folder,
  GitFork,
  History,
  Inbox,
  KeyRound,
  ListChecks,
  MessageCircle,
  Network,
  Package,
  Plug,
  MessagesSquare,
  Search,
  Sparkles,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";
import { EmptyProductPreview } from "./empty-product-preview";
import { EmptyResourcePreview } from "./empty-resource-preview";
import { ModelWheel } from "./model-wheel";

// 分别设为 false 即可恢复工作流的 Inspect Composer 或知识库的 Glass Folder。
const WORKFLOW_AGENT_MODE = false;
const KNOWLEDGE_TAB_OVERLOAD = true;

export type IllustrationKind =
  | "account"
  | "agents"
  | "connection"
  | "connectors"
  | "conversations"
  | "credential"
  | "documents"
  | "files"
  | "graph"
  | "history"
  | "inbox"
  | "knowledge"
  | "models"
  | "partners"
  | "plugins"
  | "projects"
  | "search"
  | "skills"
  | "tasks"
  | "usage"
  | "workflow";

// 小分区使用设置中同一款滚轮。中间保留字段形态，上下只露出逐渐退远的行。
const fieldMarks = {
  account: UserRound,
  agents: Bot,
  connection: MessagesSquare,
  connectors: Plug,
  graph: Network,
  skills: FileText,
  plugins: Package,
  workflow: GitFork,
  conversations: MessageCircle,
  credential: KeyRound,
  history: History,
  inbox: Inbox,
  models: Sparkles,
  partners: Users,
  search: Search,
  tasks: ListChecks,
  usage: ChartNoAxesColumn,
} satisfies Record<string, LucideIcon>;

function FieldPreview({ kind }: { kind: keyof typeof fieldMarks }) {
  const Mark = fieldMarks[kind];
  const Edge = kind === "history" ? Clock3 : Mark;
  const marks =
    kind === "search"
      ? [Search, File, Folder, File, File]
      : [Mark, Edge, Edge, Edge, Edge];
  return (
    <div className="empty-art empty-fields" data-art={kind} aria-hidden="true">
      <ModelWheel
        still
        models={marks.map((Icon, index) => ({
          name: (
            <span
              className="empty-field"
              data-secondary={index !== 0 || undefined}
            />
          ),
          icon: <Icon strokeWidth={1.5} />,
        }))}
      />
    </div>
  );
}

export function EmptyIllustration({
  kind,
  compact = false,
}: {
  kind: IllustrationKind;
  compact?: boolean;
}) {
  if (!compact) {
    if (kind === "workflow" && WORKFLOW_AGENT_MODE)
      return <EmptyProductPreview kind={kind} />;
    if (kind === "knowledge" && KNOWLEDGE_TAB_OVERLOAD)
      return <EmptyProductPreview kind={kind} />;
  }

  switch (kind) {
    case "skills":
    case "plugins":
    case "connectors":
    case "workflow":
      // 局部工具列表与已安装资源不重复演示目录的首次操作。
      return compact ? (
        <FieldPreview kind={kind} />
      ) : (
        <EmptyResourcePreview key={kind} kind={kind} />
      );
    case "files":
    case "knowledge":
    case "documents":
    case "projects":
      return (
        <div
          className="empty-art empty-folder"
          data-art={kind}
          aria-hidden="true"
        >
          <GlassFolder label="" />
        </div>
      );
    default:
      return <FieldPreview kind={kind} />;
  }
}
