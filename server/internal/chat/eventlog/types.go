// Package eventlog defines Chat facts and read projection contracts.
package eventlog

import (
	"encoding/json"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/plugins"
	"github.com/JieWaZi/NeuxBot/server/internal/schedulecalc"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
)

// Record 是从聊天权威日志投影出的已提交事件信封。
type Record struct {
	// SchemaVersion 是解释当前事件信封所需的格式版本。
	SchemaVersion int `json:"schemaVersion"`
	// ChatID 是该事件所属 Chat 标识。
	ChatID string `json:"chatId"`
	// Sequence 是 Chat 内从 1 开始严格递增的游标。
	Sequence int64 `json:"sequence"`
	// RecordedAt 是事件提交到权威日志时的 Unix 毫秒时间。
	RecordedAt int64 `json:"recordedAt"`
	// Type 是事件的稳定业务类型。
	Type constants.ChatEventType `json:"type"`
	// MessageID 是事件关联的 Message 标识。
	MessageID string `json:"messageId,omitempty"`
	// ExecutionID 是事件关联的 Execution 标识。
	ExecutionID string `json:"executionId,omitempty"`
	// InvocationID 是事件关联的 Runtime Invocation 标识。
	InvocationID string `json:"invocationId,omitempty"`
	// Data 是事件类型定义的完整 JSON 载荷。
	Data json.RawMessage `json:"data,omitempty"`
}

// AppendInput 是尚未分配 Sequence 和提交时间的日志事件。
type AppendInput struct {
	// Type 是事件的稳定业务类型。
	Type constants.ChatEventType
	// MessageID 是事件关联的 Message 标识。
	MessageID string
	// ExecutionID 是事件关联的 Execution 标识。
	ExecutionID string
	// InvocationID 是事件关联的 Runtime Invocation 标识。
	InvocationID string
	// Data 是事件类型定义的完整 JSON 载荷。
	Data json.RawMessage
}

// FileChangesData 只引用已经耐久保存的执行文件成果，不复制内容与文件列表。
type FileChangesData struct {
	// RecordID 是 Chat 自有文件成果记录的稳定身份。
	RecordID string `json:"recordId"`
	// Version 是独立采集记录版本。
	Version int `json:"version"`
	// State 区分 pending、ready、partial、unavailable 和 incomplete。
	State string `json:"state"`
	// Reason 是采集失败或覆盖不足的稳定原因。
	Reason string `json:"reason,omitempty"`
	// TotalFiles 是完整枚举后已知的净变化文件数。
	TotalFiles int `json:"totalFiles"`
	// Complete 表示本轮授权采集范围已完整覆盖。
	Complete bool `json:"complete"`
	// Truncated 表示文件列表受展示上限截断。
	Truncated bool `json:"truncated,omitempty"`
}

// AgentCommandData 只记录安全业务动作与真实回执身份，不复制正文、路径或凭据。
type AgentCommandData struct {
	// CommandID 是 Core 返回并可与真实工具结果关联的命令身份。
	CommandID string `json:"commandId"`
	// Operation 是统一操作目录中的稳定身份。
	Operation string `json:"operation"`
	// Completion 区分同步提交、异步接纳和候选结果。
	Completion string `json:"completion"`
}

// ManagedResourceChangeData 只保存资源变更发生时的公开身份。
type ManagedResourceChangeData struct {
	// Action 是已提交的新建、修订、卸载或删除操作。
	Action string `json:"action"`
	// SkillID 标识来源技能。
	SkillID string `json:"skillId,omitempty"`
	// ConnectorID 标识发生变更的连接器。
	ConnectorID string `json:"connectorId,omitempty"`
	// OwnerWakerID 标识自有连接器的读取范围。
	OwnerWakerID string `json:"ownerWakerId,omitempty"`
	// VersionID 标识该操作涉及的库版本。
	VersionID string `json:"versionId,omitempty"`
	// Name 是变更发生时的资源名称。
	Name string `json:"name"`
}

// ChatCreatedData 保存 Chat 建立时锁定的业务事实。
type ChatCreatedData struct {
	// ChatMode 是创建时确定的会话模式，空值沿用伙伴归属。
	ChatMode string `json:"chatMode,omitempty"`
	// ForkConfiguration 保存分叉点冻结的执行设置，继承历史本身不产生执行。
	ForkConfiguration *ExecutionCreatedData `json:"forkConfiguration,omitempty"`
	// ForkSourceChatID 是分叉来源会话，删除来源不影响本会话。
	ForkSourceChatID string `json:"forkSourceChatId,omitempty"`
	// ForkSourceExecutionID 是来源中被选择的结束回合。
	ForkSourceExecutionID string `json:"forkSourceExecutionId,omitempty"`
	// WakerID 是 Chat 永久绑定的伙伴标识，原生会话留空。
	WakerID string `json:"wakerId"`
	// TeamID 是拥有这个普通 Chat 的团队；个人 Chat 留空。
	TeamID string `json:"teamId,omitempty"`
	// ClientRequestID 是普通 Chat 首次发送用于确定重放的客户端标识；团队成员 Chat 为空。
	ClientRequestID string `json:"clientRequestId,omitempty"`
	// ClientRequestHash 是普通 Chat 首次发送规范化业务内容的摘要；团队成员 Chat 为空。
	ClientRequestHash string `json:"clientRequestHash,omitempty"`
	// ProjectID 是 Chat 首次发送时选择的项目标识，临时文件夹对话为空。
	ProjectID string `json:"projectId,omitempty"`
	// ProjectName 是 Chat 首次发送时冻结的项目或文件夹展示名称。
	ProjectName string `json:"projectName"`
	// WorkspaceDirectory 是 Chat 的实际执行目录，原生会话可使用项目默认目录。
	WorkspaceDirectory string `json:"workspaceDirectory"`
	// AdditionalWorkingDirectories 是首次发送时冻结并授权的真实目录，首项是用户终端起始目录。
	AdditionalWorkingDirectories []string `json:"additionalWorkingDirectories,omitempty"`
	// Title 是首次发送产生的本地临时标题。
	Title string `json:"title"`
	// ProjectSources 是工作区 projects/ 下全部来源入口的冻结快照。
	ProjectSources []ProjectSourceSnapshot `json:"projectSources,omitempty"`
	// HiddenFromWakerHistory 表示该 Chat 不进入伙伴普通对话列表。
	HiddenFromWakerHistory bool `json:"hiddenFromWakerHistory,omitempty"`
	// ProfileOptimization 表示该 Chat 及其分叉用于优化伙伴档案。
	ProfileOptimization bool `json:"profileOptimization,omitempty"`
	// ThreadWorkspaceID 非空时表示该 Chat 绑定 thread 级共享执行工作区。
	ThreadWorkspaceID string `json:"threadWorkspaceId,omitempty"`
}

// ValidOwner 只允许显式原生会话省略伙伴，防止缺失归属的日志被当作原生会话执行。
func (d ChatCreatedData) ValidOwner() bool {
	if d.ChatMode == constants.ChatModeCLI {
		return d.WakerID == "" && d.TeamID == "" && d.ThreadWorkspaceID == "" &&
			!d.HiddenFromWakerHistory && !d.ProfileOptimization
	}
	return d.ChatMode == "" && d.WakerID != ""
}

// ProjectSourceSnapshot 保存一个 Chat 工作区项目入口。
type ProjectSourceSnapshot struct {
	// EntryName 是工作区 projects/ 下的稳定入口名。
	EntryName string `json:"entryName"`
	// SourcePath 是首次发送时解析后的真实项目根目录。
	SourcePath string `json:"sourcePath"`
	// LoadInstructions 表示每次执行是否读取该来源的当前根指令。
	LoadInstructions bool `json:"loadInstructions"`
}

// ChatTitleUpdatedData 保存用户确认后的 Chat 展示标题。
type ChatTitleUpdatedData struct {
	// Title 是标准化并通过长度校验的新标题。
	Title string `json:"title"`
}

// AttachmentReference 是一条经过路径校验并可以安全重放的附件引用。
type AttachmentReference struct {
	// Partial 标记失败或停止时仍然有效的部分成果。
	Partial bool `json:"partial,omitempty"`
	// Name 是向用户和 Agent 展示的原始文件名。
	Name string `json:"name"`
	// Path 是相对 Chat 工作目录的稳定路径。
	Path string `json:"path"`
	// MediaType 是根据扩展名推断的 MIME 类型。
	MediaType string `json:"mediaType,omitempty"`
	// Managed 表示文件是否位于 NeuxBot 归属目录。
	Managed bool `json:"managed"`
}

// MessageSkillReference 冻结用户发送消息时明确选择的技能展示信息。
type MessageSkillReference struct {
	// ID 是技能包的稳定标识，用于打开技能详情。
	ID string `json:"id"`
	// Name 是发送时技能包的展示名称。
	Name string `json:"name"`
	// Version 是发送时实际交付给 Runtime 的技能版本号。
	Version string `json:"version"`
}

// MessageConnectorReference 冻结用户发送消息时明确选择的 MCP 连接器展示信息。
type MessageConnectorReference struct {
	// ID 是连接器的稳定标识，用于打开连接器详情。
	ID string `json:"id"`
	// Name 是发送时连接器的展示名称。
	Name string `json:"name"`
}

// CodeReference 保存整文件路径引用或连续文本区间快照。
type CodeReference struct {
	// Path 是整文件的工作区相对路径或代码片段发送时使用的路径。
	Path string `json:"path"`
	// StartLine 是选区起始的一基行号，整文件引用为零。
	StartLine int `json:"startLine"`
	// EndLine 是选区结束的一基行号，整文件引用为零。
	EndLine int `json:"endLine"`
	// Content 是发送时冻结的选中文本，整文件引用为空。
	Content string `json:"content"`
}

// 消息引用
type MessageReply struct {
	// 消息标识
	MessageID string `json:"messageId" validate:"required"`
	// 原消息角色
	Role constants.MessageRole `json:"role" validate:"required"`
	// 来源伙伴
	SourceWakerID string `json:"sourceWakerId,omitempty"`
	// 引用预览
	Preview string `json:"preview" validate:"required"`
}

// MessageCreatedData 保存一条用户输入消息的完整内容。
type MessageCreatedData struct {
	// MainConversationTriggerID 是主会话入口转交本轮工作时的原公开输入标识。
	MainConversationTriggerID string `json:"mainConversationTriggerId,omitempty"`
	// SubmissionID 关联调用方为这次输入提供的既有幂等身份；无标识的程序性输入为空。
	SubmissionID string `json:"submissionId,omitempty"`
	// Role 是消息发送方。
	Role constants.MessageRole `json:"role"`
	// Actor 是产生该输入的入口无关语义参与者。
	Actor string `json:"actor,omitempty"`
	// SourceWakerID 是跨 Chat 投递的参与者消息原始伙伴标识，普通输入为空。
	SourceWakerID string `json:"sourceWakerId,omitempty"`
	// SourceChatID 是跨 Chat 投递的参与者消息原始 Chat 标识，普通输入为空。
	SourceChatID string `json:"sourceChatId,omitempty"`
	// Truncated 表示跨 Chat 投递的正文只包含受限预览，不能作为完整行动依据。
	Truncated bool `json:"truncated,omitempty"`
	// Content 是用户输入文本。
	Content string `json:"content"`
	// AttachmentOnly 表示正文是附件的界面提示。
	AttachmentOnly bool `json:"attachmentOnly,omitempty"`
	// CodeReferenceOnly 表示正文是代码引用的界面提示。
	CodeReferenceOnly bool `json:"codeReferenceOnly,omitempty"`
	// ReplyTo 是这轮输入引用的历史消息及发送时的预览。
	ReplyTo *MessageReply `json:"replyTo,omitempty"`
	// Attachments 是保持用户选择顺序的本地文件引用。
	Attachments []AttachmentReference `json:"attachments,omitempty"`
	// Skills 是本轮用户明确选择的技能快照。
	Skills []MessageSkillReference `json:"skills,omitempty"`
	// Plugins 是本轮用户明确选择的插件快照。
	Plugins []plugins.Snapshot `json:"plugins,omitempty"`
	// Connectors 是本轮用户明确选择的 MCP 连接器快照。
	Connectors []MessageConnectorReference `json:"connectors,omitempty"`
	// CodeReferences 是本轮用户选择的有序整文件或代码片段引用。
	CodeReferences []CodeReference `json:"codeReferences,omitempty"`
	// Workflow 保存用户这次明确选择的工作流版本及发送时名称。
	Workflow *workinput.WorkflowReference `json:"workflow,omitempty"`
}

// AutomaticTaskReceipt 是聊天中已保存定时任务的快照。
type AutomaticTaskReceipt struct {
	// ReceiptID 标识原命令。
	ReceiptID string `json:"receiptId"`
	// TaskID 定位任务详情。
	TaskID string `json:"taskId"`
	// Name 是提交时的任务名称。
	Name string `json:"name"`
	// WakerName 是提交时的执行伙伴名称。
	WakerName string `json:"wakerName"`
	// WorkflowName 是工作流任务保存时的执行目标名称。
	WorkflowName string `json:"workflowName,omitempty"`
	// InstructionPreview 是有长度上限的任务指令。
	InstructionPreview string `json:"instructionPreview"`
	// Schedule 是提交时使用的计划。
	Schedule schedulecalc.AutomaticTaskSchedule `json:"schedule"`
	// NextRunAt 是提交时的下次运行时间，单位为 Unix 毫秒。
	NextRunAt int64 `json:"nextRunAt,omitempty"`
	// Updated 表示修改了现有任务。
	Updated bool `json:"updated,omitempty"`
	// Enabled 表示提交时已启用。
	Enabled bool `json:"enabled"`
}

// ExecutionDeliveryData 对同一答复追加已确认的领域交付。
type ExecutionDeliveryData struct {
	// SourceID 是已交付的原领域运行身份。
	SourceID string `json:"sourceId"`
	// AutomaticTaskReceipt 是在当前回合提交的定时任务快照。
	AutomaticTaskReceipt *AutomaticTaskReceipt `json:"automaticTaskReceipt,omitempty"`
	// Attachments 只引用已经提交的会话文件。
	Attachments []AttachmentReference `json:"attachments,omitempty"`
	// Summary 是根据同一次运行结果补写的正文。
	Summary string `json:"summary,omitempty"`
	// WorkTicketReport 表示正文是工单的已发布报告，SourceID 是原报告收据。
	WorkTicketReport bool `json:"workTicketReport,omitempty"`
	// WorkTicketExecutionID 记录转交后撰写此报告的工作执行，与原会话中的收件消息分离。
	WorkTicketExecutionID string `json:"workTicketExecutionId,omitempty"`
	// SourceChatID 定位实际撰写转交报告的来源。
	SourceChatID string `json:"sourceChatId,omitempty"`
	// SourceWakerID 是实际撰写转交报告的伙伴。
	SourceWakerID string `json:"sourceWakerId,omitempty"`
	// SummaryFallback 表示正文是已确认结果的直接呈现，仍允许补写用户语言的总结。
	SummaryFallback bool `json:"summaryFallback,omitempty"`
}

// DecodeAutomaticTaskReceipt 使用原命令标识恢复同一份冻结快照。
func DecodeAutomaticTaskReceipt(id string, data map[string]any) (*AutomaticTaskReceipt, error) {
	value, present := data[constants.AutomaticTaskReceiptDataKey]
	if !present {
		return nil, nil
	}
	card, ok := value.(AutomaticTaskReceipt)
	if !ok {
		raw, err := json.Marshal(value)
		if err != nil || json.Unmarshal(raw, &card) != nil {
			return nil, status_error.ChatLogRecordInvalid
		}
	}
	if id == "" || card.TaskID == "" || card.Name == "" || card.Schedule.Timezone == "" {
		return nil, status_error.ChatLogRecordInvalid
	}
	card.ReceiptID = id
	return &card, nil
}

// IsTransferredWorkReport 标识在收件会话中拥有独立消息的转交回件。
func (d ExecutionDeliveryData) IsTransferredWorkReport() bool {
	return d.WorkTicketReport && d.WorkTicketExecutionID != "" &&
		d.SourceChatID != "" && d.SourceWakerID != ""
}

// ExecutionCreatedData 保存一次执行创建时冻结的选择。
type ExecutionCreatedData struct {
	// EntryPoint 是宿主核实后冻结的普通工作台来源。
	EntryPoint string `json:"entryPoint,omitempty"`
	// RequestedAt 是服务端收到输入的 Unix 毫秒时间，用于包含会话准备的整轮计时。
	RequestedAt int64 `json:"requestedAt,omitempty"`
	// SteerExecutionID 保存追加输入与上一执行的展示关联。
	SteerExecutionID string `json:"steerExecutionId,omitempty"`

	// AutomaticRunID 是服务端冻结的自动任务来源，随原执行事实恢复。
	AutomaticRunID string `json:"automaticRunId,omitempty"`
	// IMReplyLinkID 是本次接纳冻结的原 IM 会话标识，随执行事实恢复。
	IMReplyLinkID string `json:"imReplyLinkId,omitempty"`
	// SubmissionID 是入口无关的稳定输入身份，写入同一权威执行事实。
	SubmissionID string `json:"submissionId,omitempty"`
	// SubmissionHash 是规范化输入和冻结配置的摘要，拒绝同键异内容。
	SubmissionHash string `json:"submissionHash,omitempty"`
	// AccountID 是本次冻结的账号标识；空值使用智能体默认配置。
	AccountID string `json:"accountId,omitempty"`
	// UserMessageID 是触发执行的用户消息标识。
	UserMessageID string `json:"userMessageId"`
	// ParentExecutionID 是触发本次执行的父执行标识，普通用户回合为空。
	ParentExecutionID string `json:"parentExecutionId,omitempty"`
	// RuntimeID 是用户选择的开放 Runtime 标识。
	RuntimeID string `json:"runtimeId"`
	// Model 是本次执行选择的模型标识。
	Model string `json:"model"`
	// Reasoning 是本次执行选择的推理强度。
	Reasoning string `json:"reasoning"`
	// Fast 是本次执行冻结的 Fast 意图。
	Fast *bool `json:"fast,omitempty"`
	// ContextWindow 是执行冻结的原生上下文档位。
	ContextWindow string `json:"contextWindow,omitempty"`
	// PermissionLevel 是本次发送冻结的跨 Runtime 产品权限等级。
	PermissionLevel constants.PermissionLevel `json:"permissionLevel"`
	// PluginResources 是接纳时冻结的插件身份、版本与配置修订。
	PluginResources []plugins.Snapshot `json:"pluginResources,omitempty"`
	// WorkspaceReadOnly 表示本次 Runtime 只能读取工作区且不能申请文件修改。
	WorkspaceReadOnly bool `json:"workspaceReadOnly,omitempty"`
}

// ApprovalOptionData 保存 ACP Agent 提供的一项安全审批选择。
type ApprovalOptionData struct {
	// ID 是必须原样回传 ACP Agent 的选项标识。
	ID string `json:"id"`
	// Name 是 ACP Agent 提供的用户可见名称。
	Name string `json:"name"`
	// Kind 是 ACP Agent 提供的选项类别；未知值原样保留。
	Kind string `json:"kind"`
}

// ApprovalLocationData 保存 ACP 声明的一处安全文件位置。
type ApprovalLocationData struct {
	// Path 是 ACP 提供的文件路径。
	Path string `json:"path"`
	// Line 是 ACP 提供的可选无符号行号；为空表示未提供。
	Line *int `json:"line,omitempty"`
}

// ApprovalRequestedData 保存一次等待用户处理的安全审批请求。
type ApprovalRequestedData struct {
	// ApprovalID 是 NeuxBot 为本次 ACP 回调生成的稳定交互标识。
	ApprovalID string `json:"approvalId"`
	// ToolCallID 关联对应工具调用，MCP 表单审批时为空。
	ToolCallID string `json:"toolCallId"`
	// Title 是 ACP Agent 提供的安全操作标题。
	Title string `json:"title"`
	// Kind 是 ACP Agent 提供的工具类别。
	Kind string `json:"kind,omitempty"`
	// Summary 是 ACP Agent 提供或由标准字段形成的安全摘要。
	Summary string `json:"summary,omitempty"`
	// Command 是从 ACP 标准命令字段提取并限制长度的安全展示摘要。
	Command string `json:"command,omitempty"`
	// Locations 是 ACP Agent 提供的安全文件位置。
	Locations []ApprovalLocationData `json:"locations,omitempty"`
	// Options 是 ACP Agent 允许用户选择的全部有效选项。
	Options []ApprovalOptionData `json:"options"`
}

// ApprovalResolvedData 保存一次审批的权威处理结果。
type ApprovalResolvedData struct {
	// ApprovalID 是被处理的 NeuxBot 审批标识。
	ApprovalID string `json:"approvalId"`
	// ToolCallID 关联对应工具调用，MCP 表单审批时为空。
	ToolCallID string `json:"toolCallId"`
	// OptionID 是用户选择的 ACP 选项标识，取消或失效时为空。
	OptionID string `json:"optionId,omitempty"`
	// OptionName 是用户选择的 ACP 选项名称，取消或失效时为空。
	OptionName string `json:"optionName,omitempty"`
	// OptionKind 是用户选择的 ACP 选项类别，取消或失效时为空。
	OptionKind string `json:"optionKind,omitempty"`
	// Command 是本次审批对应的受限命令展示摘要。
	Command string `json:"command,omitempty"`
	// Result 是 selected、cancelled 或 invalidated。
	Result constants.ApprovalResult `json:"result"`
}

// ElicitationRequestedData 保存一次等待用户提交的结构化输入请求。
type ElicitationRequestedData struct {
	// CommandRequestID 是 CLI 问答的原请求身份；原生请求为空。
	CommandRequestID string `json:"commandRequestId,omitempty"`
	// CommandDigest 拒绝原请求身份的异内容重放。
	CommandDigest string `json:"commandDigest,omitempty"`
	// AllowSkip 是 CLI 问答冻结的跳过约束；原生请求不设置。
	AllowSkip *bool `json:"allowSkip,omitempty"`
	// ElicitationID 是 NeuxBot 生成的稳定交互标识。
	ElicitationID string `json:"elicitationId"`
	// ToolCallID 是对应 ACP 工具调用标识，URL 模式可能为空。
	ToolCallID string `json:"toolCallId,omitempty"`
	// Mode 是 form 或 url。
	Mode string `json:"mode"`
	// Message 是 Agent 提供的用户可见说明。
	Message string `json:"message"`
	// RequestedSchema 是 form 模式下的 JSON Schema 对象。
	RequestedSchema json.RawMessage `json:"requestedSchema,omitempty"`
	// URL 是 url 模式下需要用户访问的地址。
	URL string `json:"url,omitempty"`
}

// ElicitationResolvedData 保存一次结构化输入的权威处理结果。
type ElicitationResolvedData struct {
	// ElicitationID 是被处理的 NeuxBot 交互标识。
	ElicitationID string `json:"elicitationId"`
	// ToolCallID 是对应 ACP 工具调用标识。
	ToolCallID string `json:"toolCallId,omitempty"`
	// Content 是用户提交的表单内容，拒绝或取消时为空。
	Content map[string]any `json:"content,omitempty"`
	// Result 是 accepted、declined、cancelled 或 invalidated。
	Result constants.ElicitationResult `json:"result"`
}

// RuntimeEventData 保存 Runtime SDK 交付的完整归一化事件。
type RuntimeEventData struct {
	// Type 是 Runtime SDK 的开放事件类型。
	Type constants.RuntimeEventType `json:"type"`
	// Data 是该 Runtime 事件类型对应的完整载荷。
	Data json.RawMessage `json:"data"`
	// MessageRevision 是该事件应用后 Assistant 消息的单调递增修订号。
	MessageRevision int64 `json:"messageRevision"`
}

// RuntimeMessageContent 保存完整执行消息中的一项跨 Runtime 归一化内容。
type RuntimeMessageContent struct {
	// Type 是展示投影能够解释的开放内容类型。
	Type constants.RuntimeEventType `json:"type"`
	// Data 是该内容类型对应的完整归一化载荷。
	Data json.RawMessage `json:"data"`
}

// RuntimeMessageData 保存 Runtime 已经完整交付的一条执行消息。
type RuntimeMessageData struct {
	// Content 按 Runtime 原始发生顺序保存消息内容。
	Content []RuntimeMessageContent `json:"content"`
	// MessageRevision 是整条消息应用后 Assistant 展示消息的修订号。
	MessageRevision int64 `json:"messageRevision"`
}

// ExecutionStartedData 保存本轮准备结束时的原生接纳边界。
type ExecutionStartedData struct {
	// StartedAt 是执行进入原生提交前的 Unix 毫秒时间。
	StartedAt int64 `json:"startedAt"`
}

// ExecutionFinishedData 保存执行终态和失败诊断。
type ExecutionFinishedData struct {
	// RuntimeEndedAt 是原生调用返回时的 Unix 毫秒时间，先于持久化收尾和交付。
	RuntimeEndedAt int64 `json:"runtimeEndedAt,omitempty"`
	// Status 是执行最终生命周期状态。
	Status constants.ExecutionStatus `json:"status"`
	// ErrorCode 是失败时供前端映射的稳定错误码。
	ErrorCode string `json:"errorCode,omitempty"`
	// ErrorMessage 是不包含秘密值的失败说明。
	ErrorMessage string `json:"errorMessage,omitempty"`
	// ErrorMessageSource 明确区分公开原生原因与应用本地化正文；空值仅用于旧记录。
	ErrorMessageSource constants.ErrorMessageSource `json:"errorMessageSource,omitempty"`
	// FailureCode 是与公开应用身份分开的原生执行失败分类。
	FailureCode constants.RuntimeFailureCode `json:"failureCode,omitempty"`
	// ErrorParams 是稳定错误模板使用的安全参数。
	ErrorParams map[string]interface{} `json:"errorParams,omitempty"`
	// ExitCode 是 Runtime 主进程退出码。
	ExitCode int `json:"exitCode"`
	// Signal 是平台可以识别时的进程终止信号。
	Signal string `json:"signal,omitempty"`
	// MessageRevision 是终态前实时消息快照已经到达的最后修订号。
	MessageRevision int64 `json:"messageRevision,omitempty"`
}

// WatchdogStopRequestedData 保存该执行的巡检证据，由宿主结算记录确认实际结果。
type WatchdogStopRequestedData struct {
	// ExecutionID 固定发出停止请求时持有占位的执行。
	ExecutionID string `json:"executionId"`
	// ReasonCode 是安全、可本地化的巡检触发原因。
	ReasonCode string `json:"reasonCode"`
	// RequestedAt 是宿主校验原尝试并请求停止时的 Unix 毫秒。
	RequestedAt int64 `json:"requestedAt"`
	// LastProgressAt 是最近一次有效进展的 Unix 毫秒。
	LastProgressAt int64 `json:"lastProgressAt"`
}

// MarshalData 将类型安全载荷编码为日志 Data。
func MarshalData(value interface{}) (json.RawMessage, error) {
	return json.Marshal(value)
}

// ExecutionWindow 是指定执行的生命周期和调用事实，不包含消息正文。
type ExecutionWindow struct {
	// Records 包含 Chat 创建及所选执行的状态事实。
	Records []Record
	// StartSequence 是所选执行创建事实的持久序号。
	StartSequence int64
	// LatestSequence 是本次读取已覆盖的原日志游标。
	LatestSequence int64
}

// ExecutionFactPositions 只引用已经被原日志定位投影覆盖的事实位置。
type ExecutionFactPositions struct {
	// StartSequence 是 execution.created 的原序号。
	StartSequence int64
	// LifecycleSequences 是 execution.started 与终态的原序号。
	LifecycleSequences []int64
	// LatestSequence 是上述定位完整覆盖的日志游标。
	LatestSequence int64
}

// ExecutionIndexPosition 保存一次未覆盖尾部中的事实位置，不包含正文或执行状态。
type ExecutionIndexPosition struct {
	// Sequence 是原日志记录的位置。
	Sequence int64
	// ExecutionStartSequence 是所属 execution.created 的位置。
	ExecutionStartSequence int64
	// Lifecycle 表示执行启动或终态事实。
	Lifecycle bool
}

// ExecutionIndexTail 保存定位投影尚未覆盖的原索引尾部。
type ExecutionIndexTail struct {
	// Records 只包含消息入口信封及涉及执行的创建配置。
	Records []Record
	// Positions 是尾部新增的生命周期与调用位置。
	Positions []ExecutionIndexPosition
	// LatestSequence 是该尾部已覆盖的原日志游标。
	LatestSequence int64
}

// HistoryCandidate 是原索引定位的成功执行或继承消息，尚未读取消息正文。
type HistoryCandidate struct {
	// MessageID 是原执行的助手身份或继承消息身份。
	MessageID string
	// UserMessageID 是真实执行关联的原用户输入身份，继承消息为空。
	UserMessageID string
	// Sequence 是该执行或消息在原日志中的创建位置。
	Sequence int64
	// Inherited 表示候选来自独立继承消息而非本 Chat 执行。
	Inherited bool
}

// HistoryCandidateWindow 是最近成功完整轮次的有界候选页。
type HistoryCandidateWindow struct {
	// Resources 按原创建顺序倒序返回候选。
	Resources []HistoryCandidate
	// NextBeforeSequence 是继续查找更早候选的原位置游标。
	NextBeforeSequence int64
	// HasMore 表示仍有更早原索引位置可检查。
	HasMore bool
}

// ProjectionWindow 保存公开事件适配器所需的最小前缀与游标后事实。
type ProjectionWindow struct {
	// Records 包含 Chat 创建记录、必要的当前执行前缀和游标后事实。
	Records []Record
	// LatestSequence 是读取时权威 JSONL 的最大连续序号。
	LatestSequence int64
}

// MessageWindow 保存一页消息对应的连续权威事实范围。
type MessageWindow struct {
	// Records 包含 Chat 创建记录和选中消息的完整连续事实。
	Records []Record
	// NextBeforeSequence 是继续读取更早消息时使用的创建序号。
	NextBeforeSequence int64
	// LatestSequence 是读取时权威 JSONL 的最大连续序号。
	LatestSequence int64
	// HasMore 表示当前窗口之前仍有更早消息。
	HasMore bool
}
