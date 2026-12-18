package models

import (
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func init() {
	dbhelper.RegisterTable(&MainConversationInput{})
}

// MainConversationTransferredReply 区分原址引用的续办与对接手来源的常规访问。
const MainConversationTransferredReply = "main-transferred-reply"

// MainConversationDispatchFailure 标记交给发起方模型处理的独立派工失败回件。
const MainConversationDispatchFailure = "main-dispatch-failure"

// MainConversationInput 是主会话已接纳、等待路由或交给来源 Chat 的完整输入。
type MainConversationInput struct {
	// Sequence 是数据库分配的接纳顺序，路由和来源各自按此顺序领取。
	Sequence int64 `gorm:"primaryKey;autoIncrement;index:idx_main_input_boot_claim,where:commit_started = 1 AND status != 'accepted' AND status != 'failed';index:idx_main_input_conversation_open,priority:2,where:status != 'accepted' AND status != 'failed';index:idx_main_input_conversation_failed,priority:2,where:status = 'failed';index:idx_main_input_work,priority:2;index:idx_main_input_open,priority:2,where:status != 'accepted' AND status != 'failed'"`
	// ConversationID 是公开主会话标识。
	ConversationID string `gorm:"size:32;not null;index;index:idx_main_input_conversation_open,priority:1,where:status != 'accepted' AND status != 'failed';index:idx_main_input_conversation_failed,priority:1,where:status = 'failed'"`
	// WorkChatID 是已经冻结工作范围的真实 Chat 标识，路由前为空。
	WorkChatID string `gorm:"size:32;not null;index:idx_main_input_work,priority:1;index:idx_main_input_open,priority:1,where:status != 'accepted' AND status != 'failed'"`
	// RouterWakerID 是接纳时负责判断新消息的伙伴，直接发送到来源时为空。
	RouterWakerID string `gorm:"size:32;not null;default:''"`
	// MemberWakerID 记录用户显式点名的成员，供排队和发布时展示。
	MemberWakerID string `gorm:"size:32;not null;default:''"`
	// InputDigest 是待路由输入的原摘要，派工后保存已选接纳路径的摘要。
	InputDigest string `gorm:"size:64;not null;default:''"`
	// RoutedSource 是路由派工所选的范围，供首次物化已预留的工作 Chat。
	RoutedSource *MainConversationRoutedSource `gorm:"type:text;serializer:json"`
	// PublicMessageID 是原公开用户发言标识，也用于队列重投查重。
	PublicMessageID string `gorm:"size:32;not null;uniqueIndex"`
	// ExecutionID 是两种原发送入口各自预留的执行标识。
	ExecutionID string `gorm:"size:32;not null;index:idx_main_input_execution"`
	// SourceMessageID 是交办在来源 Chat 中预留的用户消息标识。
	SourceMessageID string `gorm:"size:32;not null"`
	// PublicReplyID 是公开用户发言所引用的原消息标识。
	PublicReplyID string `gorm:"size:32;not null"`
	// ClarificationQuestionID 标记本次补充所接续的待答澄清。
	ClarificationQuestionID string `gorm:"size:32;not null;default:''"`
	// TicketReplyID 是执行层用于恢复工单关联的公开消息标识。
	TicketReplyID string `gorm:"size:32;not null"`
	// StartWork 表示入口已确定本轮需要创建工单。
	StartWork bool `gorm:"not null"`
	// PrivateSource 将续聊和待处理正文保留在原工作对话。
	PrivateSource bool `gorm:"not null;default:false"`
	// DefaultConversation 将待处理用户输入留在默认会话。
	DefaultConversation bool `gorm:"not null;default:false"`
	// EntryPoint 是主会话交办或来源续聊的原入口标记。
	EntryPoint string `gorm:"size:32;not null"`
	// PublicContent 是已经校验的公开消息正文。
	PublicContent string `gorm:"type:text;not null"`
	// RequestedDirectory 保留公开接纳用于重投核对的本次目录参数。
	RequestedDirectory string `gorm:"type:text;not null"`
	// RequestHash 核对入口原始请求和附件引用。
	RequestHash string `gorm:"size:64;not null"`
	// Input 保存完整输入及固定附件、代码和能力引用。
	Input workinput.Input `gorm:"type:text;serializer:json;not null"`
	// Options 保存原入口已经冻结的 Runtime 选择。
	Options MainConversationInputOptions `gorm:"type:text;serializer:json;not null"`
	// Status 是持久队列的当前交接状态。
	Status constants.MainConversationInputStatus `gorm:"size:20;not null"`
	// CommitStarted 表示此领取已到达 Chat 权威日志提交边界。
	CommitStarted bool `gorm:"not null;default:false"`
	// RestoreFailures 记录本阶段原生会话恢复失败的次数，重启后继续使用原重试预算。
	RestoreFailures int `gorm:"not null;default:0"`
	// CreatedAt 是 Core 持久接纳输入的 Unix 毫秒时间。
	CreatedAt int64 `gorm:"not null;autoCreateTime:milli"`
	// ErrorCode 是可展示的失败或对账错误标识。
	ErrorCode string `gorm:"size:32;not null;default:''"`
	// HistoryRemoved 隐藏已随主会话历史清理的输入回执，保留幂等身份。
	HistoryRemoved bool `gorm:"not null;default:false"`
}

// MainConversationRoutedSource 描述一次已核准派工的来源范围。
type MainConversationRoutedSource struct {
	// Acknowledgment 是接纳工作后公开的准备说明。
	Acknowledgment string `json:"acknowledgment,omitempty"`
	// Shared 表示使用持久伙伴 Chat，复核时沿用其独立于单条输入的范围标识。
	Shared bool `json:"shared,omitempty"`
	// ProjectID 是工作区项目标识，临时目录和受管工作区为空。
	ProjectID string `json:"projectId,omitempty"`
	// WorkingDirectory 是本次交办授权的真实目录。
	WorkingDirectory string `json:"workingDirectory,omitempty"`
	// ScopeKey 是路由时授权范围的版本，用于物化前核对项目配置。
	ScopeKey string `json:"scopeKey"`
	// InboxModelSelected 表示收件时已按指定的程序、模型或难度选定配置，后续派工可继承。
	InboxModelSelected bool `json:"inboxModelSelected,omitempty"`
	// DispatchOriginID 是默认 Chat 发起独立工作时所绑定的原公开用户消息。
	DispatchOriginID string `json:"dispatchOriginId,omitempty"`
}

// TableName 返回主会话输入队列表名。
func (MainConversationInput) TableName() string { return "main_conversation_inputs" }

// MainConversationInputOptions 保存主会话两个输入入口可选择的非凭据配置。
type MainConversationInputOptions struct {
	// PreviousDefaultChatID 是直接默认输入排队前的来源，保留原配置和附件暂存归属。
	PreviousDefaultChatID string `json:"previousDefaultChatId,omitempty"`
	// BusyInputMode 是主会话接纳时确定的忙碌输入策略。
	BusyInputMode string `json:"busyInputMode,omitempty"`
	// PlanBeforeLongWork 是主会话接纳时确定的执行前计划偏好。
	PlanBeforeLongWork bool `json:"planBeforeLongWork,omitempty"`
	// AccountID 是本机的账号配置标识。
	AccountID string `json:"accountId,omitempty"`
	// RuntimeID 是接纳时选中的智能体程序。
	RuntimeID string `json:"runtimeId"`
	// Model 是本轮明确选中的模型标识。
	Model string `json:"model,omitempty"`
	// DefaultSourceModel 是仅在路由回到常驻来源时使用的入队前选择。
	DefaultSourceModel string `json:"defaultSourceModel,omitempty"`
	// DefaultSourceReasoning 是常驻来源选择模型时输入明确指定的推理强度。
	DefaultSourceReasoning string `json:"defaultSourceReasoning,omitempty"`
	// Reasoning 是本轮选中的推理强度。
	Reasoning string `json:"reasoning,omitempty"`
	// Fast 是本轮选择的 Fast 开关。
	Fast *bool `json:"fast,omitempty"`
	// ContextWindow 是本轮选中的原生上下文窗口档位。
	ContextWindow string `json:"contextWindow,omitempty"`
	// PermissionLevel 是本轮确定的权限等级。
	PermissionLevel constants.PermissionLevel `json:"permissionLevel"`
	// WorkspaceReadOnly 保留本轮已有的工作目录写入限制。
	WorkspaceReadOnly bool `json:"workspaceReadOnly,omitempty"`
	// ConfigurationResolved 保留合法的空选项，派发时沿用冻结配置。
	ConfigurationResolved bool `json:"configurationResolved"`
	// SessionPolicy 是显式选择的续接或新建策略。
	SessionPolicy constants.RuntimeSessionPolicy `json:"sessionPolicy,omitempty"`
	// HistorySourceChatID 将显式交接限制在路由实际选中的同一个来源。
	HistorySourceChatID string `json:"historySourceChatId,omitempty"`
	// HistoryTurns 是显式新建会话时要保留的历史回合数。
	HistoryTurns int `json:"historyTurns,omitempty"`
	// HistoryMode 是显式新建会话时的上下文交接方式。
	HistoryMode constants.HistoryMode `json:"historyMode,omitempty"`
	// SummaryModel 是显式摘要交接所选模型。
	SummaryModel string `json:"summaryModel,omitempty"`
	// SummaryReasoning 是显式摘要交接所选推理强度。
	SummaryReasoning string `json:"summaryReasoning,omitempty"`
	// OnboardingLanguage 是这条输入触发伙伴建档时的界面语言。
	OnboardingLanguage string `json:"onboardingLanguage,omitempty"`
}

// IsAssistantDispatch 表示默认 Chat 已从一条公开消息派出工作，接手时不再重复发布用户发言。
func (q MainConversationInput) IsAssistantDispatch() bool {
	return q.RoutedSource != nil && q.RoutedSource.DispatchOriginID != ""
}

// IsPartnerInbox 标识由另一位伙伴投递、需要独占接收方回合的来信。
func (q MainConversationInput) IsPartnerInbox() bool {
	return q.Input.Actor == constants.MainConversationPartnerActor
}

// IsPublicInput 区分主会话公开输入与只在来源或默认会话内展示的输入。
func (q MainConversationInput) IsPublicInput() bool {
	return !q.PrivateSource && !q.DefaultConversation
}

// AttachmentChatID 返回接纳时暂存附件的来源，自动接力后仍按原归属回收。
func (q MainConversationInput) AttachmentChatID() string {
	if q.Options.PreviousDefaultChatID != "" {
		return q.Options.PreviousDefaultChatID
	}
	return q.WorkChatID
}

// MainConversationInputReceipt 是公开队列回执，供提交、重投和恢复读取。
type MainConversationInputReceipt struct {
	// 接纳顺序
	Sequence int64 `json:"sequence"`
	// 主会话标识
	ConversationID string `json:"conversationId"`
	// 来源对话标识
	WorkChatID string `json:"workChatId"`
	// 原提交标识
	SubmissionID string `json:"submissionId"`
	// 原公开消息标识
	PublicMessageID string `json:"publicMessageId"`
	// 原执行标识
	ExecutionID string `json:"executionId"`
	// 接纳状态
	Status constants.MainConversationInputStatus `json:"status"`
	// 公开输入
	Content string `json:"content"`
	// 接纳时间
	CreatedAt int64 `json:"createdAt"`
	// 交接错误标识
	ErrorCode string `json:"errorCode,omitempty"`
	// RequestHash 用于比较同键重投的原始请求内容。
	RequestHash string `json:"-"`
	// SourceMessageID 是来源 Chat 中预留的原用户消息身份。
	SourceMessageID string `json:"-"`
	// PublicReplyID 是公开输入实际引用的原消息。
	PublicReplyID string `json:"-"`
	// TicketReplyID 是续办时原工单的标识。
	TicketReplyID string `json:"-"`
	// RouterWakerID 在路由阶段标记尚无可公开的来源。
	RouterWakerID string `json:"-"`
	// MemberWakerID 是原公开交办点名的成员。
	MemberWakerID string `json:"-"`
	// PrivateSource 表示仅在原工作对话中展示的续聊。
	PrivateSource bool `json:"-"`
	// DefaultConversation 将待处理回执限定在默认会话。
	DefaultConversation bool `json:"-"`
	// EntryPoint 是派工与来源直接续聊的可信接纳入口。
	EntryPoint string `json:"-"`
	// Onboarding 标识仍在等待建档后执行的已接纳消息。
	Onboarding bool `json:"-"`
	// HistoryRemoved 标记该请求已清理，仍用于阻止重复派发。
	HistoryRemoved bool `json:"-"`
	// CommitStarted 从队列原行带出提交门，派工回执可据此核对工单是否已先于队列确认。
	CommitStarted bool `json:"-"`
	// AssistantDispatch 表示回执属于内部派工，正文由来源工作记录提供。
	AssistantDispatch bool `json:"-"`
}

// NormalizeStatus 对外只呈现可确认的交接状态。领取队首不代表执行已经接纳。
func (r *MainConversationInputReceipt) NormalizeStatus() {
	if r.Status == constants.MainConversationInputDispatching {
		r.Status = constants.MainConversationInputQueued
	}
}

// Receipt 从当前已提交的输入构造回执，无需再从数据库读取。
func (q MainConversationInput) Receipt() MainConversationInputReceipt {
	receipt := MainConversationInputReceipt{
		Sequence: q.Sequence, ConversationID: q.ConversationID, WorkChatID: q.WorkChatID,
		SubmissionID: q.Input.SubmissionID, PublicMessageID: q.PublicMessageID, ExecutionID: q.ExecutionID,
		Status: q.Status, Content: q.PublicContent, ErrorCode: q.ErrorCode, CreatedAt: q.CreatedAt,
		RequestHash: q.RequestHash, SourceMessageID: q.SourceMessageID, PublicReplyID: q.PublicReplyID, RouterWakerID: q.RouterWakerID,
		TicketReplyID: q.TicketReplyID,
		MemberWakerID: q.MemberWakerID,
		PrivateSource: q.PrivateSource, DefaultConversation: q.DefaultConversation, EntryPoint: q.EntryPoint,
		Onboarding: q.Options.OnboardingLanguage != "", HistoryRemoved: q.HistoryRemoved,
		CommitStarted: q.CommitStarted, AssistantDispatch: q.IsAssistantDispatch(),
	}
	receipt.NormalizeStatus()
	return receipt
}
