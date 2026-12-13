package constants

//go:generate toolx gen enum TraceSpanKind

// TraceSpanKind 表示执行轨迹中的可观测阶段。
type TraceSpanKind string

const (
	// TraceSpanKindSubagent 表示已验证的委派成员执行。
	TraceSpanKindSubagent TraceSpanKind = "subagent"
	// TraceSpanKindPreparation 表示准备执行。
	TraceSpanKindPreparation TraceSpanKind = "preparation"
	// TraceSpanKindRuntime 表示原生运行。
	TraceSpanKindRuntime TraceSpanKind = "runtime"
	// TraceSpanKindThinking 表示思考输出。
	TraceSpanKindThinking TraceSpanKind = "thinking"
	// TraceSpanKindCommentary 表示过程说明。
	TraceSpanKindCommentary TraceSpanKind = "commentary"
	// TraceSpanKindAnswer 表示答复输出。
	TraceSpanKindAnswer TraceSpanKind = "answer"
	// TraceSpanKindTool 表示工具调用。
	TraceSpanKindTool TraceSpanKind = "tool"
	// TraceSpanKindApproval 表示等待审批。
	TraceSpanKindApproval TraceSpanKind = "approval"
	// TraceSpanKindQuestion 表示等待回答。
	TraceSpanKindQuestion TraceSpanKind = "question"
)
