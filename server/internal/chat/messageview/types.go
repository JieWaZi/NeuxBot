// Package messageview 将权威 Chat 事件构建为跨 Runtime 的安全消息视图。
package messageview

import (
	"encoding/json"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/changes"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/usage"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
)

// MessageRuntimeEvent 是附着到 Assistant 消息的完整 Runtime 事件视图。
type MessageRuntimeEvent struct {
	// Sequence 是该事件在 Chat JSONL 中的权威游标。
	Sequence int64 `json:"sequence"`
	// RecordedAt 是事件提交到权威日志时的 Unix 毫秒时间。
	RecordedAt int64 `json:"recordedAt"`
	// InvocationID 是产生该事件的 Runtime Invocation 标识。
	InvocationID string `json:"invocationId,omitempty"`
	// Type 是 Runtime SDK 的开放事件类型。
	Type constants.RuntimeEventType `json:"type"`
	// Data 是该 Runtime 事件未经界面裁剪的完整载荷。
	Data json.RawMessage `json:"data"`
}

// ToolFileChangeSummary 是单个项目文件的安全变更摘要。
type ToolFileChangeSummary struct {
	// Path 是位于锁定工作目录内的项目相对路径。
	Path string `json:"path"`
	// AddedLines 是标准 diff 推导出的新增行数。
	AddedLines int `json:"addedLines,omitempty"`
	// DeletedLines 是标准 diff 推导出的删除行数。
	DeletedLines int `json:"deletedLines,omitempty"`
}

// MessageFileChangeDiff 是独立工作区快照生成的有界文件差异。
type MessageFileChangeDiff struct {
	// Path 是仍在当前授权范围内的原始文件绝对路径。
	Path string `json:"path"`
	// OldContent 仅兼容旧内部快照，不进入公开接口。
	OldContent string `json:"-"`
	// NewContent 仅兼容旧内部快照，不进入公开接口。
	NewContent string `json:"-"`
	// Comparison 是独立工作区快照提供的有界差异，前端直接渲染。
	Comparison *changes.Diff `json:"comparison,omitempty"`
}

// ToolSafeSummary 是聊天接口允许展示的受限工具摘要。
type ToolSafeSummary struct {
	// Path 是位于锁定工作目录内的项目相对路径。
	Path string `json:"path,omitempty"`
	// 来源域名
	Domain string `json:"domain,omitempty"`
	// 安全来源链接
	Sources []string `json:"sources,omitempty"`
	// AddedLines 是工具明确结构化提供的新增行数。
	AddedLines *int `json:"addedLines,omitempty"`
	// DeletedLines 是工具明确结构化提供的删除行数。
	DeletedLines *int `json:"deletedLines,omitempty"`
	// Files 是标准 diff 推导出的有序文件变更摘要。
	Files []ToolFileChangeSummary `json:"files,omitempty"`
}

// ToolApprovalResult 是一次工具审批的安全展示结果。
type ToolApprovalResult struct {
	// Result 是 selected、cancelled 或 invalidated。
	Result constants.ApprovalResult `json:"result"`
	// OptionKind 是 ACP 提供的选项类别，取消或失效时为空。
	OptionKind string `json:"optionKind,omitempty"`
	// OptionName 是 ACP 提供的用户可见选项名称，取消或失效时为空。
	OptionName string `json:"optionName,omitempty"`
	// Command 是本次审批对应的受限命令展示摘要。
	Command string `json:"command,omitempty"`
}

// MessageRunMetrics 是聊天界面可安全展示的执行时间与 Token 用量摘要。
type MessageRunMetrics struct {
	// TokenUsage 是原生调用用量。
	TokenUsage *MessageTokenUsage `json:"tokenUsage,omitempty"`
	// LatestRequestOutputTokens 是末次输出量。
	LatestRequestOutputTokens *int64 `json:"latestRequestOutputTokens,omitempty"`
	// StartedAt 是 Host 确认执行开始的 Unix 毫秒时间。
	StartedAt int64 `json:"startedAt,omitempty"`
	// DurationMs 是从 Host 执行开始到终态提交的墙钟毫秒数。
	DurationMs int64 `json:"durationMs,omitempty"`
	// InputTokens 是扣除缓存命中后的输入 Token 数。
	InputTokens int64 `json:"inputTokens,omitempty"`
	// OutputTokens 是 Runtime 报告的输出 Token 数。
	OutputTokens int64 `json:"outputTokens,omitempty"`
	// ReasoningOutputTokens 是 Runtime 单独报告的推理输出 Token 数。
	ReasoningOutputTokens int64 `json:"reasoningOutputTokens,omitempty"`
	// CacheReadTokens 是 Runtime 报告的缓存读取 Token 数。
	CacheReadTokens int64 `json:"cacheReadTokens,omitempty"`
	// CacheCreationTokens 是 Runtime 报告的缓存写入 Token 数。
	CacheCreationTokens int64 `json:"cacheCreationTokens,omitempty"`
	// ContextUsedTokens 是当前原生 Session 占用的上下文 Token 数。
	ContextUsedTokens int64 `json:"contextUsedTokens,omitempty"`
	// ContextWindowTokens 是当前模型可用的上下文窗口上限。
	ContextWindowTokens int64 `json:"contextWindowTokens,omitempty"`
}

// MessageTokenUsage exposes token usage and coverage for one canonical invocation.
type MessageTokenUsage struct {
	// InvocationID is the canonical digest for deduplication across continuations.
	InvocationID string `json:"invocationId"`
	// Source identifies the primary native usage observation.
	Source string `json:"source,omitempty"`
	// Coverage describes the scope of the primary observation.
	Coverage string `json:"coverage,omitempty"`
	// Complete says the invocation and its additive counters are fully covered.
	Complete bool `json:"complete"`
	// TokenMetrics contains known counters and complete totals.
	usage.TokenMetrics
}

// MessageDisplayPart 是聊天接口返回的最小跨 Runtime 展示部件。
// 工具展示身份包含 Runtime 调用作用域；原生工具标识用于审批与原生定位。
type MessageDisplayPart struct {
	// 展示片段标识
	ID string `json:"id"`
	// 片段类型
	Type constants.MessageDisplayPartType `json:"type"`
	// 片段正文
	Text string `json:"text,omitempty"`
	// 原生工具标识
	ToolCallID string `json:"toolCallId,omitempty"`
	// 工具类别
	ToolCategory constants.MessageToolCategory `json:"toolCategory,omitempty"`
	// 工具动作
	ToolAction constants.MessageToolAction `json:"toolAction,omitempty"`
	// 工具完成文案
	ToolLabel string `json:"toolLabel,omitempty"`
	// 工具运行文案
	ToolLoadingLabel string `json:"toolLoadingLabel,omitempty"`
	// 工具状态
	ToolStatus constants.MessageToolStatus `json:"toolStatus,omitempty"`
	// 工具安全摘要
	ToolSafeSummary *ToolSafeSummary `json:"toolSafeSummary,omitempty"`
	// 工具审批结果
	ToolApprovalResult *ToolApprovalResult `json:"toolApprovalResult,omitempty"`
	// nativeMessageID 标识此文本部件的原生来源，用于实时增量与历史重放的合并。
	nativeMessageID string
}

// MessageFork 是消息操作可使用的安全分叉能力。
type MessageFork struct {
	// 可用状态
	Available bool `json:"available"`
	// 仅限末轮
	LatestOnly bool `json:"latestOnly,omitempty"`
	// 禁用原因
	ReasonCode string `json:"reasonCode,omitempty"`
}

// MessageQuestion 是原结构化输入请求及其安全处理结果。
type MessageQuestion struct {
	// 问题标识
	ElicitationID string `json:"elicitationId"`
	// 输入模式
	Mode string `json:"mode"`
	// 问题说明
	Message string `json:"message"`
	// 表单结构
	RequestedSchema map[string]any `json:"requestedSchema,omitempty"`
	// 访问地址
	URL string `json:"url,omitempty"`
	// 允许跳过
	AllowSkip *bool `json:"allowSkip,omitempty"`
	// 处理结果
	Result constants.ElicitationResult `json:"result,omitempty"`
	// 公开答案
	Answers map[string]any `json:"answers,omitempty"`
}

// Message 是从权威事件重放出的聊天消息视图。
type Message struct {
	// EventDeliveryFailed 标记仅带通用错误提示的事件交付失败，供来源历史核对正式答复。
	EventDeliveryFailed bool `json:"-"`
	// NativeCompleted 表示同一执行持有正常结束的原生回执，不覆盖业务终态。
	NativeCompleted bool `json:"-"`
	// MainConversationTriggerID 供已授权的来源历史核对原公开输入，不进入通用聊天协议。
	MainConversationTriggerID string `json:"-"`
	// 接续执行标识
	SteerExecutionID string `json:"steerExecutionId,omitempty"`

	// 分叉能力
	Fork *MessageFork `json:"fork,omitempty"`
	// InheritedSourceID 保留直接来源的消息身份，用于补读旧分支遗漏的公开答复。
	InheritedSourceID string `json:"-"`
	// Inherited 标记从来源会话复制的历史，不计作本会话的新执行。
	Inherited bool `json:"inherited,omitempty"`
	// ID 是消息的稳定标识。
	ID string `json:"id"`
	// 输入提交标识
	SubmissionID string `json:"submissionId,omitempty"`
	// Role 是消息发送方。
	Role constants.MessageRole `json:"role"`
	// Actor 是产生用户输入的入口无关参与者，用于聚合视图隐藏内部协调输入。
	Actor string `json:"actor,omitempty"`
	// SourceWakerID 是跨 Chat 投递消息的原始伙伴标识，用于展示真实作者。
	SourceWakerID string `json:"sourceWakerId,omitempty"`
	// SourceChatID 是跨 Chat 投递消息的原始 Chat 标识，用于下钻完整执行。
	SourceChatID string `json:"sourceChatId,omitempty"`
	// Truncated 表示正文只是受限预览，负责人不得把它视为完整报告。
	Truncated bool `json:"truncated,omitempty"`
	// Content 是截至当前日志游标构建出的完整文本。
	Content string `json:"content"`
	// 仅附件
	AttachmentOnly bool `json:"attachmentOnly,omitempty"`
	// 代码引用提示
	CodeReferenceOnly bool `json:"codeReferenceOnly,omitempty"`
	// 引用消息
	ReplyTo *eventlog.MessageReply `json:"replyTo,omitempty"`
	// 问题卡
	Question *MessageQuestion `json:"question,omitempty"`
	// AutomaticTaskReceipts 是本轮已提交的定时任务快照。
	AutomaticTaskReceipts []eventlog.AutomaticTaskReceipt `json:"automaticTaskReceipts,omitempty"`
	// Attachments 是用户消息携带的有序附件引用。
	Attachments []eventlog.AttachmentReference `json:"attachments,omitempty"`
	// Skills 是用户发送消息时明确选择的技能快照。
	Skills []eventlog.MessageSkillReference `json:"skills,omitempty"`
	// Plugins 是接纳时冻结的插件身份、版本与配置修订。
	Plugins []plugins.Snapshot `json:"plugins,omitempty"`
	// Connectors 是用户发送消息时明确选择的 MCP 连接器快照。
	Connectors []eventlog.MessageConnectorReference `json:"connectors,omitempty"`
	// CodeReferences 是用户消息携带的有序整文件或代码片段引用。
	CodeReferences []eventlog.CodeReference `json:"codeReferences,omitempty"`
	// 工作流引用
	Workflow *workinput.WorkflowReference `json:"workflow,omitempty"`
	// RuntimeEvents 是仅供 Core 内部构建消息视图使用的有序完整 Runtime 事件。
	RuntimeEvents []MessageRuntimeEvent `json:"-"`
	// DisplayParts 是供聊天界面渲染的最小跨 Runtime 展示视图。
	DisplayParts []MessageDisplayPart `json:"displayParts,omitempty"`
	// FileChangeRecord 指向独立快照产生的唯一文件成果，列表与内容按需读取。
	FileChangeRecord *eventlog.FileChangesData `json:"fileChangeRecord,omitempty"`
	// FileChangeDiffs 是仅供 Core 按需读取、不会进入聊天消息接口的执行级文件差异。
	FileChangeDiffs []MessageFileChangeDiff `json:"-"`
	// Revision 是最后一次改变公开消息快照的权威事件序号。
	Revision int64 `json:"revision"`
	// LiveRevision 是完整内容已持久化覆盖的实时消息版本，交互事实不冒充正文覆盖。
	LiveRevision int64 `json:"liveRevision"`
	// CreatedSequence 是持久公开消息的建立序号，决定分页和阅读顺序。
	CreatedSequence int64 `json:"createdSequence"`
	// Readable 表示该持久消息具有用户可读正文或公开失败。
	Readable bool `json:"readable"`
	// ExecutionID 是 Assistant 消息对应的执行标识。
	ExecutionID string `json:"executionId,omitempty"`
	// Status 是 Assistant 消息对应执行的当前状态。
	Status constants.ExecutionStatus `json:"status,omitempty"`
	// RunMetrics 是 Assistant 消息对应执行的安全时间与用量摘要。
	RunMetrics *MessageRunMetrics `json:"runMetrics,omitempty"`
	// ErrorCode 是失败时供界面映射的稳定错误码。
	ErrorCode string `json:"errorCode,omitempty"`
	// ErrorMessage 是失败时供用户诊断的简明说明。
	ErrorMessage string `json:"errorMessage,omitempty"`
	// ErrorMessageSource 明确区分公开原生原因与应用本地化正文；空值仅用于旧记录。
	ErrorMessageSource constants.ErrorMessageSource `json:"errorMessageSource,omitempty"`
	// ErrorParams 是稳定错误模板使用的安全参数。
	ErrorParams map[string]interface{} `json:"errorParams,omitempty"`
	// CreatedAt 是消息建立时的 Unix 毫秒时间。
	CreatedAt int64 `json:"createdAt"`
	// UpdatedAt 是消息最近收到持久化事件时的 Unix 毫秒时间。
	UpdatedAt int64 `json:"updatedAt"`
}

// InheritedMessage 是只写入权威日志的继承快照，私有差异不进入公开消息 JSON。
type InheritedMessage struct {
	// FileChangeRoots 冻结已复制历史快照的原授权根，来源删除后仍按原范围读取。
	FileChangeRoots []string `json:"fileChangeRoots,omitempty"`
	// SourceMessageID 保留直接来源 Chat 中的消息身份，供权威历史追溯。
	SourceMessageID string `json:"sourceMessageId"`
	// ForkBoundary 仅在继承末尾保存子原生 Session 的检查点，允许再次分叉。
	ForkBoundary *agent.NativeForkBoundary `json:"forkBoundary,omitempty"`
	// ForkConfiguration 是该检查点对应的冻结执行选择。
	ForkConfiguration *eventlog.ExecutionCreatedData `json:"forkConfiguration,omitempty"`
	// Message 保存重新分配身份的安全展示信息。
	Message
	// Diffs 保留按需读取的原生文件差异。
	Diffs []MessageFileChangeDiff `json:"inheritedDiffs,omitempty"`
}
