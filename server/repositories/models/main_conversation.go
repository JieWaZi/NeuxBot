package models

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

// MainConversationDispatchAcknowledgmentKey is reserved for an admission notice, not a result.
const MainConversationDispatchAcknowledgmentKey = "\x00dispatch-ack"

// MainConversationAssignmentRole identifies an assignment marker in the client timeline.
const MainConversationAssignmentRole = "assignment"

// MainConversationDispatchAssignmentPredicate identifies the durable internal assignment rows.
const MainConversationDispatchAssignmentPredicate = "role = 'assistant' AND progress_only = 1 AND admission_submission_id <> ''"

// MainConversationMessageID uses JSON string boundaries so caller keys cannot alias another identity.
func MainConversationMessageID(parts ...string) string {
	data, _ := json.Marshal(parts)
	digest := sha256.Sum256(data)
	return hex.EncodeToString(digest[:16])
}

// MainConversationDispatchAcknowledgmentID identifies the notice independently of its wording.
func MainConversationDispatchAcknowledgmentID(conversationID, chatID, executionID string) string {
	return MainConversationMessageID("assistant", conversationID, chatID, executionID, MainConversationDispatchAcknowledgmentKey)
}

func init() {
	dbhelper.RegisterTable(&MainConversation{})
	dbhelper.RegisterTable(&MainConversationWork{})
	dbhelper.RegisterTable(&MainConversationMessage{})
	dbhelper.RegisterTable(&MainConversationReadCursor{})
}

// MainConversation 是伙伴或团队的公开对话。
type MainConversation struct {
	// 会话标识
	ID string `gorm:"size:32;primaryKey" json:"id"`
	// 主体类型
	SubjectType string `gorm:"size:12;not null;uniqueIndex:ux_public_conversation_scope,priority:1" json:"subjectType"`
	// 主体标识
	SubjectID string `gorm:"size:32;not null;uniqueIndex:ux_public_conversation_scope,priority:2" json:"subjectId"`
	// ScopeID 定位独立团队会话，固定主会话的范围为空。
	ScopeID string `gorm:"size:32;not null;default:'';uniqueIndex:ux_public_conversation_scope,priority:3" json:"-"`
	// Title 是独立团队会话的标题。
	Title string `gorm:"not null;default:''" json:"title,omitempty"`
	// ProjectID 是独立团队会话首次接纳的项目，供任务栏归类。
	ProjectID string `gorm:"size:32;not null;default:''" json:"-"`
	// ProjectName 在项目配置移除后保留原任务的分组名称。
	ProjectName string `gorm:"size:80;not null;default:''" json:"-"`
	// UpdatedAt 是独立团队会话最后一次公开发言的时间，草稿为零。
	UpdatedAt int64 `gorm:"not null;default:0;autoUpdateTime:false" json:"-"`
	// RemovedAt 保留已删除会话的地址，避免旧页签重新建立该会话。
	RemovedAt int64 `gorm:"not null;default:0" json:"-"`
	// HistoryGeneration 隔离手动开始新对话或清理历史前后的私有 Router 上下文。
	HistoryGeneration int64 `gorm:"not null;default:0" json:"-"`
}

// TableName 返回公开主会话表名。
func (MainConversation) TableName() string { return "main_conversations" }

// MainConversationWork 将执行时取得的范围与工作 Chat 绑定，多个回合可使用同一来源。
type MainConversationWork struct {
	// WorkChatID 是服务端为这份授权分配的隐藏工作 Chat 身份。
	WorkChatID string `gorm:"size:32;primaryKey" json:"workChatId"`
	// ConversationID 是工作获准发布到的唯一公开主会话。
	ConversationID string `gorm:"size:32;not null;uniqueIndex:ux_main_work_scope,priority:1" json:"conversationId"`
	// WakerID 是在此范围内实际执行工作的伙伴。
	WakerID string `gorm:"size:32;not null;uniqueIndex:ux_main_work_scope,priority:2" json:"wakerId"`
	// ScopeKey 是宿主根据冻结的工作范围及执行配置确定的键。
	ScopeKey string `gorm:"not null;uniqueIndex:ux_main_work_scope,priority:3" json:"-"`
}

// MainConversationTurn 是宿主为本轮工具绑定的公开地址、工作来源和执行。只在内存传递。
type MainConversationTurn struct {
	// Conversation 限定可见的时间线及通知对象。
	Conversation MainConversation
	// Work 是本轮已预留的工作来源和实际执行人。
	Work MainConversationWork
	// ExecutionID 是本轮发言与工具回执的作用域。
	ExecutionID string
	// PublicMessageID 是默认回复的公开输入，私有追问为空。
	PublicMessageID string
}

// Turn 将已解析的工作来源与本轮输入绑定。工具请求只能指定本轮获准处理的消息。
func (w MainConversationWork) Turn(conv MainConversation, executionID, publicID string) MainConversationTurn {
	return MainConversationTurn{Conversation: conv, Work: w, ExecutionID: executionID, PublicMessageID: publicID}
}

// MainConversationDefaultScope identifies the persisted Chat shared by unscoped turns of one subject and partner.
const MainConversationDefaultScope = "main:default"

// RetiredDefaultScope 保留不可读来源的默认会话归属，同时让出当前来源的查找键。
func (w MainConversationWork) RetiredDefaultScope() string {
	return MainConversationDefaultScope + ":retired:" + w.WorkChatID
}

// IsDefaultSource 判断当前或已退出的默认来源，历史消息仍指向原来源。
func (w MainConversationWork) IsDefaultSource() bool {
	return w.ScopeKey == MainConversationDefaultScope || w.IsRetiredDefaultSource()
}

// IsRetiredDefaultSource 判断此来源是否已退出默认 Chat 的接纳。
func (w MainConversationWork) IsRetiredDefaultSource() bool {
	return w.WorkChatID != "" && w.ScopeKey == w.RetiredDefaultScope()
}

// MainConversationRoutedScopePrefix 标记一个独立工单专属的来源 Chat。
const MainConversationRoutedScopePrefix = "ticket:"

// MainConversationDelegatedScopePrefix 标记受托工单专属的来源 Chat。
const MainConversationDelegatedScopePrefix = "delegation:"

// TableName 返回工作来源绑定表名。
func (MainConversationWork) TableName() string { return "main_conversation_work" }

// MainConversationMessage 是用户输入或明确发往主会话的一条发言。
type MainConversationMessage struct {
	// 消息顺序
	Sequence int64 `gorm:"not null;uniqueIndex:ux_main_timeline,priority:2;index:idx_main_conversation_readable,priority:2,where:role = 'assistant'" json:"sequence"`
	// 消息标识
	ID string `gorm:"size:32;primaryKey;index:idx_main_pending_admissions,where:admission_pending = 1" json:"id"`
	// 会话标识
	ConversationID string `gorm:"size:32;not null;uniqueIndex:ux_main_timeline,priority:1;index:idx_main_conversation_readable,priority:1" json:"conversationId"`
	// 发送角色
	Role string `gorm:"size:12;not null" json:"role"`
	// 消息正文
	Content string `gorm:"type:text;not null" json:"content"`
	// 来源对话
	SourceChatID string `gorm:"size:32;not null" json:"sourceChatId"`
	// SourceExecutionID 指向接纳交办或发布答复的来源执行，历史交办沿用公开消息标识。
	SourceExecutionID string `gorm:"size:32;not null;default:'';index" json:"-"`
	// SourceMessageID 指向来源对话中冻结附件和代码引用的原输入，纯文本和旧记录留空。
	SourceMessageID string `gorm:"size:32;not null;default:''" json:"-"`
	// 只读来源
	SourceReadOnly bool `gorm:"not null;default:false" json:"sourceReadOnly,omitempty"`
	// 发言伙伴
	SourceWakerID string `gorm:"size:32;not null" json:"sourceWakerId,omitempty"`
	// 往来伙伴
	PartnerWakerID string `gorm:"size:32;not null;default:''" json:"partnerWakerId,omitempty"`
	// 对端消息
	PartnerMessageID string `gorm:"size:32;not null;default:''" json:"partnerMessageId,omitempty"`
	// PartnerConversationID 保存往来会话地址。受托方的本地答复沿用来信回址，发起方收到的正文留空。
	PartnerConversationID string `gorm:"size:32;not null;default:''" json:"-"`
	// 点名成员
	MemberWakerID string `gorm:"size:32;not null;default:''" json:"memberWakerId,omitempty"`
	// ReplyToMessageID 关联原输入，即使相邻发言省略引用也保留。
	ReplyToMessageID string `gorm:"size:32;not null;index" json:"replyToMessageId,omitempty"`
	// ClarificationQuestionID 记录用户直接补充信息时所回答的澄清问题。
	ClarificationQuestionID string `gorm:"size:32;not null;default:''" json:"-"`
	// RouterClarificationOriginID 保留重复澄清所针对的原交办。
	RouterClarificationOriginID string `gorm:"size:32;not null;default:''" json:"-"`
	// DefaultConversation 将用户输入限定在默认会话，并将对应答复纳入同一记录。
	DefaultConversation bool `gorm:"not null;default:false" json:"-"`
	// QuoteReply 记录首次发布时的引用展示决定。
	QuoteReply bool `gorm:"not null;default:false" json:"quoteReply,omitempty"`
	// QuoteRequested 记录发言工具的原始引用请求，供同键重投核对。
	QuoteRequested bool `gorm:"not null;default:false" json:"-"`
	// ProgressOnly 标记用于告知进展的发言，结算时仍需交付答复。
	ProgressOnly bool `gorm:"not null;default:false" json:"-"`
	// 原会话工单
	OriginalWork *MainConversationOriginalWork `gorm:"type:text;serializer:json" json:"originalWork,omitempty"`
	// 工作流运行
	WorkflowRun *MainConversationWorkflowRun `gorm:"type:text;serializer:json" json:"workflowRun,omitempty"`
	// AutomaticTaskReceipts 是这条发言核验后的定时任务快照。
	AutomaticTaskReceipts []eventlog.AutomaticTaskReceipt `gorm:"type:text;serializer:json" json:"automaticTaskReceipts,omitempty"`
	// RequestedDirectory 保存用户提交时选择的临时路径，供重投核对原请求。
	RequestedDirectory string `gorm:"type:text;not null" json:"-"`
	// InputDigest 核对重投时的原始消息、附件引用与执行选项。
	InputDigest string `gorm:"size:64;not null;default:''" json:"-"`
	// AdmissionPending 表示已预留提交键，还未确认来源日志接纳。
	AdmissionPending bool `gorm:"not null;default:false" json:"-"`
	// AdmissionSubmissionID 让恢复只读取来源的接纳回执。
	AdmissionSubmissionID string `gorm:"size:64;not null;default:''" json:"-"`
	// 创建时间
	CreatedAt int64 `gorm:"autoCreateTime:milli" json:"createdAt"`
	// RemovedAt 记录消息从主会话移除的时间，保留执行来源和发布收据。
	RemovedAt int64 `gorm:"not null;default:0" json:"-"`
}

// MainConversationOriginalWork 保留回投报告对应的已删除普通会话与原交办身份。
type MainConversationOriginalWork struct {
	// 原对话标识
	ChatID string `json:"chatId"`
	// 原工单标识
	TicketID string `json:"ticketId"`
	// 原对话标题
	Title string `json:"title,omitempty"`
}

// MainConversationWorkflowRun 定位回件所对应的工作流运行详情。
type MainConversationWorkflowRun struct {
	// 工作流标识
	DefinitionID string `json:"definitionId"`
	// 运行标识
	RunID string `json:"runId"`
}

// MainConversationRecipient 定位用户为自动运行选定的公开会话主体。
type MainConversationRecipient struct {
	// 主体类型
	SubjectType string `json:"subjectType" validate:"required,oneof=waker team"`
	// 主体标识
	SubjectID string `json:"subjectId" validate:"required,max=32"`
}

// TableName 返回按稳定序号读取的公开消息表名。
func (MainConversationMessage) TableName() string { return "main_conversation_messages" }

// RequestedQuote 返回原始引用意图，旧记录沿用此前直接保存的引用展示值。
func (m MainConversationMessage) RequestedQuote() bool { return m.QuoteRequested || m.QuoteReply }

// IsDispatchAssignment 表示默认 Chat 经持久队列创建的助手交办。
func (m MainConversationMessage) IsDispatchAssignment() bool {
	return m.Role == string(constants.MessageRoleAssistant) && m.ProgressOnly && m.AdmissionSubmissionID != ""
}

// IsPublicAnswer 判断公开发言能否用于交付、引用和来源跳转。
func (m MainConversationMessage) IsPublicAnswer() bool {
	return m.Role == string(constants.MessageRoleAssistant) && m.RemovedAt == 0 && !m.IsDispatchAssignment()
}

// IsReadablePublication 判断发言是否计入本会话的用户阅读边界。来信处理记录只在原发起方提醒。
func (m MainConversationMessage) IsReadablePublication() bool {
	return m.IsPublicAnswer() && m.PartnerConversationID == ""
}

// 主会话阅读游标
type MainConversationReadCursor struct {
	// 阅读者
	ReaderID string `gorm:"size:32;primaryKey" json:"-"`
	// 主会话标识
	ConversationID string `gorm:"size:32;primaryKey;index" json:"conversationId"`
	// 已读序号
	ThroughSequence int64 `gorm:"not null;default:0" json:"throughSequence"`
	// 未读代次
	UnreadGeneration int64 `gorm:"not null;default:0" json:"unreadGeneration"`
	// 保持未读
	HoldUnread bool `gorm:"not null;default:false" json:"holdUnread"`
	// 更新时间
	UpdatedAt int64 `gorm:"not null;autoUpdateTime:false" json:"updatedAt"`
}

// TableName 返回主会话阅读位置表。
func (MainConversationReadCursor) TableName() string { return "main_conversation_read_cursors" }

// 主会话阅读状态
type MainConversationReadingState struct {
	// 阅读游标
	MainConversationReadCursor
	// 未读消息数
	UnreadMessageCount int64 `json:"unreadMessageCount"`
	// 首条未读消息
	FirstUnreadMessageID string `json:"firstUnreadMessageID,omitempty"`
	// 最后可读消息
	LatestReadableMessageID string `json:"latestReadableMessageID,omitempty"`
}

// 主会话活跃工作
type MainConversationActivity struct {
	// 伙伴默认会话
	DefaultSource bool `json:"defaultSource,omitempty"`
	// 工作对话
	WorkChatID string `json:"workChatId"`
	// 工作标题
	Title string `json:"title,omitempty"`
	// 智能体标识
	RuntimeID string `json:"runtimeId,omitempty"`
	// 主交办运行中
	Running bool `json:"running,omitempty"`
	// FromMain 表示本轮由主会话直接交办，原输入从时间线移除后仍保留归属。
	FromMain bool `json:"-"`
	// 默认会话交办
	DefaultConversation bool `json:"defaultConversation,omitempty"`
	// 活跃执行
	ExecutionID string `json:"executionId"`
	// 公开交办消息
	InputMessageID string `json:"inputMessageId,omitempty"`
	// 已有公开答复
	HasPublicReply bool `json:"hasPublicReply"`
	// 执行伙伴
	SourceWakerID string `json:"sourceWakerId"`
	// 等待审批
	WaitingApproval bool `json:"waitingApproval,omitempty"`
	// 等待补充输入
	WaitingElicitation bool `json:"waitingElicitation,omitempty"`
	// RequestCount 是等待请求数量，仅用于执行主体活动摘要。
	RequestCount int64 `json:"-"`
}

// PendingPartnerMessage 待回信的发件
type PendingPartnerMessage struct {
	// 发件标识
	MessageID string `json:"messageId"`
	// 对方执行中
	Running bool `json:"running"`
}
