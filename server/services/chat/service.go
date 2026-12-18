package chat

import (
	"context"
	"encoding/json"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/changes"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/memory/reviewstate"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// DeletionOptions 界定随 Chat 删除的公开来源和最终数据库提交边界。
type DeletionOptions struct {
	// Scope 指明实际移除的公开会话和主体。
	Scope controllers.ChatDeletionScope
	// PreserveActive 拒绝删除仍活跃的 Chat，保留其原执行。
	PreserveActive bool
	// Check 复核已准备的聚合删除计划，发生变化时保留现有记录。
	Check func(context.Context) error
	// Commit 仅在文件准备完成后协调聚合删除事务。
	Commit func(context.Context, func(context.Context) error) error
}

// Service 集中声明 Chat 对外提供的全部业务能力。
//
// 调用方只依赖这些稳定用例和公开结果，不需要理解 JSONL、SQLite 查询索引、
// Runtime 重试、Session 恢复或事件适配实现。
type Service interface {
	// ChatRetentionReader 排除活跃接纳、投影隔离及恢复记录后查询过期候选。
	controllers.ChatRetentionReader
	// SetRetentionProtection 将用户选择追加到权威会话日志。
	SetRetentionProtection(ctx context.Context, chatID string, protected bool) error
	// DeleteChatIfExpired 在会话排他门内复核候选；allow 在已有删除协调器开始暂存之前确认本项策略授权。
	// 返回 true 表示数据库删除已经提交，此时错误表示仍有待回收文件。
	DeleteChatIfExpired(ctx context.Context, candidate controllers.ChatRetentionCandidate, cutoff int64, allow func(context.Context, string) (bool, error)) (bool, error)
	// CatchUpReading 追平单个会话的原查询投影。
	CatchUpReading(context.Context, string) error
	// ReadingIncompleteReason 返回指定 Chat 的当前投影健康原因。
	ReadingIncompleteReason([]string) string
	// IsolatedReadingIDs 返回暂不能核验原日志的会话身份。
	IsolatedReadingIDs() []string
	// PublicReadingMessage 返回指定持久公开消息。
	PublicReadingMessage(context.Context, string, string) (*messageview.Message, error)
	// PublicUserInputs 按一页公开来源标识批量读取同一 Chat 的原用户消息。
	PublicUserInputs(context.Context, string, []string) (map[string]*messageview.Message, error)
	// ReadExecutionMessages 返回指定执行的公开消息。
	ReadExecutionMessages(context.Context, string, string) ([]messageview.Message, error)
	// ReadExecutionQuestionMessages 按回合返回原日志中的安全问答投影及其创建位置。
	ReadExecutionQuestionMessages(context.Context, string, []string) (map[string][]messageview.Message, error)
	// ReadQuestionMessagesSince 按创建时间返回原问答和处理结果。
	ReadQuestionMessagesSince(context.Context, string, int64) (map[string][]messageview.Message, error)
	// ReadExecutionOutcome 读取指定执行最后一次持久调用的终止和失败事实。
	ReadExecutionOutcome(context.Context, string, string) (ExecutionOutcome, error)
	// ReadExecution 按稳定身份读取任意已接纳回合的权威事实。
	ReadExecution(context.Context, string, string) (models.Execution, error)
	// ReadInitialExecution 返回首次执行、所属工作区及当前交互事实，不投影消息正文。
	ReadInitialExecution(context.Context, string) (InitialExecutionState, error)
	// ReadSubmission 按原输入身份读取已接纳回执，缺失返回 nil。
	ReadSubmission(context.Context, string, string) (*models.Execution, error)
	// ForkChat 事务化复制继承历史，并在原生分叉完成后公开子会话。
	ForkChat(ctx context.Context, input ForkInput, fork NativeFork) (string, error)
	// Start 完成权威日志恢复并开始接受新的 Chat 执行。
	Start(ctx context.Context) error
	// Close 取消全部执行并等待内部资源退出。
	Close()
	// RecoveryHealth 返回最近一次启动恢复的健康快照。
	RecoveryHealth() RecoveryHealth
	// CreateDormantChats 批量建立只有 chat.created 首事件的独立 Chat。
	CreateDormantChats(ctx context.Context, chats []DormantChat) ([]models.Chat, error)
	// AppendParticipantMessages 把外部参与者消息幂等写入已有 Chat，不启动 Runtime。
	AppendParticipantMessages(ctx context.Context, chatID string, messages []ParticipantMessageInput) error

	// GetChatSummary 返回打开 Chat 所需的有界摘要。
	GetChatSummary(ctx context.Context, chatID string) (ChatSummary, error)
	// ListChats 返回一位伙伴的最近 Chat。
	ListChats(ctx context.Context, input ListChatsInput) (ChatList, error)
	// RecentAvailableProject 返回伙伴最近使用且仍可用的项目。
	RecentAvailableProject(ctx context.Context, wakerID string) (string, error)
	// CountMessagesByWakerGroupedByDay 从每 Chat 索引统计伙伴消息活动。
	CountMessagesByWakerGroupedByDay(ctx context.Context, wakerID string, startMs int64, endMs int64, loc *time.Location) (map[string]int64, error)
	// CountUserMessages 从权威日志索引统计真实用户输入，排除成员报告和系统协调消息。
	CountUserMessages(ctx context.Context, chatID string) (int64, error)
	// ReadMessageHistory 返回指定创建游标之前的消息窗口。
	ReadMessageHistory(ctx context.Context, chatID string, beforeSequence int64, limit int) (MessageHistoryPage, error)
	// ReadMessageTimeline 读取界面消息及问答项，团队页可提供冻结日志上界。
	ReadMessageTimeline(ctx context.Context, chatID string, beforeSequence, throughSequence int64, limit int) (MessageHistoryPage, error)
	// SetMainConversationSourceModel 保存来源下一轮模型选择及其原时间线变更。
	SetMainConversationSourceModel(ctx context.Context, chatID, model string) (string, *MainConversationSourceModelChange, error)
	// ReadMainConversationSourceModel 返回当前 Runtime 和账号上的已选模型。
	ReadMainConversationSourceModel(ctx context.Context, source models.Chat) (string, error)
	// ReadMainConversationSourceModelChanges 读取当前来源历史窗口的模型变更。
	ReadMainConversationSourceModelChanges(ctx context.Context, chatID string, from, before int64) ([]MainConversationSourceModelChange, error)
	// ReadTeamReplyTarget 按同一团队主会话中的已公开消息身份读取引用。
	ReadTeamReplyTarget(ctx context.Context, threadID, leadChatID, messageID string) (ReplyTarget, error)
	// ReadManagedResourceChanges 只读取已提交的资源变更及其原时间线位置。
	ReadManagedResourceChanges(ctx context.Context, chatID string, fromSequence int64) ([]ManagedResourceChange, error)
	// GetMessageFileChange 按原消息授权范围读取独立快照的有界文件差异。
	GetMessageFileChange(ctx context.Context, chatID string, messageID string, path string) (messageview.MessageFileChangeDiff, error)
	// GetMessageFileChanges 读取独立快照提供的文件成果摘要。
	GetMessageFileChanges(context.Context, string, string) (changes.Summary, error)
	// ListEvents 返回持久化游标之后的安全公开事件。
	ListEvents(ctx context.Context, chatID string, after int64, limit int) ([]PublicEvent, error)
	// SubscribeExecutionEvents 只观察精确执行生命周期，先注册后补偿且不生成消息视图。
	SubscribeExecutionEvents(ctx context.Context, chatID string, executionID string) (Subscription, error)
	// SubscribeEvents 衔接持久化历史与后续实时公开事件。
	SubscribeEvents(ctx context.Context, chatID string, after int64) (Subscription, error)

	// RenameChat 记录新的 Chat 标题。
	RenameChat(ctx context.Context, chatID string, title string) error
	// DeleteChat 删除权威日志、查询索引和归属可验证的受管目录。
	DeleteChat(ctx context.Context, chatID string) error
	// DeleteChats 在统一预检全部目标后批量删除权威日志、查询索引和受管目录。
	DeleteChats(ctx context.Context, chatIDs []string) error
	// DeleteChatsAtomically 让上层聚合事实与 Chat 索引在同一事务提交后再最终清理 staging。
	DeleteChatsAtomically(ctx context.Context, chatIDs []string, finalize func(context.Context) error) error
	// DeleteChatsAtomicallyChecked 在同一事务内先核对聚合依赖，再清理 Chat 索引并提交领域事实。
	DeleteChatsAtomicallyChecked(ctx context.Context, chatIDs []string, options DeletionOptions, finalize func(context.Context) error) error
	// DeleteProvisionalTeam 回滚未 ready 的 Team 聚合和可能只完成一部分的成员 Chat。
	DeleteProvisionalTeam(ctx context.Context, threadID string, provisioningID string, chatIDs []string) error
	// DeleteWakerChats 持有一次排他边界，将伙伴及相关团队 Chat 连同 finalize 的领域事实原子删除。
	DeleteWakerChats(ctx context.Context, wakerID string, relatedChatIDs []string, prepare func([]string) (func() error, error), finalize func(context.Context) error, options ...DeletionOptions) error
}

// Module 是组合根同时交给查询入口和 Execution Core 的完整 Chat 模块。
type Module interface {
	// BindManagedResourceChanges 将来源聊天附着到资源命令的原子回执。
	BindManagedResourceChanges(chat models.Chat, executionID string, bindings []capability.Binding) []capability.Binding
	// ReadReviewTurnStarts 读取合格终态的位置和时间。
	ReadReviewTurnStarts(context.Context, string, int64, int64, reviewstate.Admission, int) ([]reviewstate.Turn, error)
	// ReadReviewTurns 读取按持久终态排序的合格证据。
	ReadReviewTurns(context.Context, string, int64, int64, reviewstate.Admission, int) ([]reviewstate.Turn, error)
	// ListReviewChatIDs 返回有持久复盘授权的会话标识。
	ListReviewChatIDs(context.Context) ([]string, error)
	// PublishExecutionDelivery 将领域已确认的结果交付给原答复。
	PublishExecutionDelivery(context.Context, ExecutionDelivery) error
	// CheckOccupiedWorkspace 拒绝修改仍有执行或文件收尾所有者的伙伴空间。
	CheckOccupiedWorkspace(ctx context.Context, wakerID string, occupied []string) error
	// InheritedAttachmentPaths 返回旧分叉已由权威继承事实确认的受管附件路径。
	InheritedAttachmentPaths(ctx context.Context, chatID string) (map[string]string, error)
	// InitializeReadingBaseline 建立历史索引，期间不产生新的运行结果。
	InitializeReadingBaseline(context.Context) error
	// Service 提供 Chat 查询、恢复与元数据用例。
	Service
	// Journal 只交给 Execution Core 读写权威事实。
	Journal
}

// service 是 Service 的唯一实现，维护权威日志顺序、查询投影与事件订阅。
type service struct {
	// managedCommands 保存资源命令回执和投影确认。
	managedCommands controllers.AgentCommandController
	// publishAutomaticTaskReceipt 核对原执行来自公开交办时将定时规则快照回投主会话。
	publishAutomaticTaskReceipt func(context.Context, string, string, string, eventlog.AutomaticTaskReceipt) (bool, error)
	// freezeReview 在普通 Chat 接纳时冻结当前复盘授权。
	freezeReview func(context.Context, models.Chat) *reviewstate.Admission
	// reviewTerminal 在接纳的轮次结束后唤醒复盘。
	reviewTerminal func(string)
	// reviewDeleted 撤销来源聊天的复盘授权。
	reviewDeleted func(string)
	// storage 统一确定普通 Chat 与团队成员 Chat 的日志和工作区地址。
	storage *chatstorage.Layout
	// deletions 管理整聚合 staging、数据库提交后的清理和崩溃恢复。
	deletions *chatstorage.DeletionCoordinator
	// deletionIntents 持久化 prepared/committed 删除提交事实。
	deletionIntents controllers.ChatDeletionIntentController
	// deletionMu 保证分片清理期间其他删除不会隐藏仍可能回滚的 Chat。
	deletionMu sync.Mutex
	// pendingForks 是从权威操作文件重建的未完成分叉查询索引。
	pendingForks pendingForkIndex
	// closeIdleNativeThread 仅释放没有接纳、回合或分叉的会话原生资源。
	closeIdleNativeThread func(context.Context, string) error
	// closeNativeThread 在删除围栏内释放会话拥有的原生连接及租约。
	closeNativeThread func(context.Context, string) error
	// prepareDelete 在短事务中将关联领域任务置为失败。
	prepareDelete func(context.Context, []string) error
	// stopExecution 结束目标会话原生执行并等待其日志收尾。
	stopExecution func(context.Context, string) error
	// preserveIMAdmissions 在清理权威日志前保留已接纳的外部收件事实。
	preserveIMAdmissions func(context.Context, []models.Execution) error
	// preserveIMResults 在独占删除门内保存源日志尚未投递的 IM 结果。
	preserveIMResults func(context.Context, []IMDeletionResult) error
	// preserveOrdinaryOriginReports 核对普通会话的原结案收据，并返回可与删除原子提交的操作。
	preserveOrdinaryOriginReports func(context.Context, []models.Chat, func(string, string) ([]eventlog.Record, error)) (func(context.Context) error, error)
	// logStore 持久化每个对话的权威追加日志。
	logStore chatJournalStorage
	// eventCommitter 固化 JSONL 提交后的发布和消息位置索引顺序。
	eventCommitter *eventCommitter
	// projectController 解析首次发送选择的项目和冻结目录范围。
	projectController controllers.ProjectController
	// queryIndexes 集中封装全部可从 JSONL 重建的 SQLite 查询索引。
	queryIndexes *queryIndexStore
	// subscriptions 维护持久化事件和 transient 快照的进程内订阅者。
	subscriptions *subscriptionHub
	// recovery 负责启动时以 JSONL 为权威校准全部 SQLite 查询索引。
	recovery *recoveryCoordinator
	// readingRepair 管理活进程的投影修复队列。
	readingRepair *readingRepair
	// beforeRecovery 在原日志目录恢复后执行一次性历史基线。
	beforeRecovery func(context.Context, Module) error
}

var _ Service = (*service)(nil)
var _ Module = (*service)(nil)

// Config 声明构造 Chat Service 所需的稳定外部依赖。
type Config struct {
	// ForkPublications 按来源授权读取分支所需的公开答复。
	ForkPublications ForkPublicationReader
	// ManagedCommands 读取并结算已提交的资源命令。
	ManagedCommands controllers.AgentCommandController
	// PublishAutomaticTaskReceipt 在实际发起的公开会话中保存同一命令快照。
	PublishAutomaticTaskReceipt func(context.Context, string, string, string, eventlog.AutomaticTaskReceipt) (bool, error)
	// FreezeReview 捕获已授权的配置及功能代次。
	FreezeReview func(context.Context, models.Chat) *reviewstate.Admission
	// ReviewTerminal 观察已提交的终态。
	ReviewTerminal func(string)
	// ReviewDeleted 观察权威聊天删除。
	ReviewDeleted func(string)
	// BeforeRecovery 在处理原中断工作之前建立历史阅读事实。
	BeforeRecovery func(context.Context, Module) error
	// RecoverSourceExecution 交付已验证的公开来源结果，留给 Chat 统一提交执行终态。
	RecoverSourceExecution SourceExecutionRecovery
	// CloseIdleNativeThread 在过期清理中核对原生占用并仅关闭闲置连接。
	CloseIdleNativeThread func(context.Context, string) error
	// CloseNativeThread 在文件暂存前关闭目标会话的原生连接。
	CloseNativeThread func(context.Context, string) error
	// PrepareDelete 在删除门的短事务中将关联任务置为失败。
	PrepareDelete func(context.Context, []string) error
	// StopExecution 结束目标会话原生执行并等待其日志收尾。
	StopExecution func(context.Context, string) error
	// PreserveIMAdmissions 以权威回执补齐尚未挂接的 IM 收件。
	PreserveIMAdmissions func(context.Context, []models.Execution) error
	// PreserveIMResults 在删除源日志前将准确的终态结果保存到独立投递队列。
	PreserveIMResults func(context.Context, []IMDeletionResult) error
	// PreserveOrdinaryOriginReports 在日志暂存前核对已结案的待投报告。
	PreserveOrdinaryOriginReports func(context.Context, []models.Chat, func(string, string) ([]eventlog.Record, error)) (func(context.Context) error, error)
	// ResetUsageProjection 在权威分片清理后使旧用量投影失效。
	ResetUsageProjection func(context.Context) error
	// Conversations 是原生与公开会话共用的权威存储。
	Conversations *conversation.Store
	// StorageDirectory 是 Chat 与 Team 聚合目录共同使用的应用数据根目录。
	StorageDirectory string
	// Projects 读取 Chat 列表最近使用项目的查询投影。
	Projects controllers.ProjectController
	// QueryIndexes 提供全部可从 JSONL 重建的 SQLite 查询索引。
	QueryIndexes QueryIndexDependencies
}

// SourceExecutionRecovery 核对原执行和接纳归属，返回领域是否接管结算及它确认的可选终态。
type SourceExecutionRecovery func(context.Context, Journal, models.Chat, eventlog.ExecutionCreatedData) (*eventlog.ExecutionFinishedData, bool, error)

// QueryIndexDependencies 汇集具有“可落后、可重建”语义的 Repository Controller。
type QueryIndexDependencies struct {
	// Reading 保存 Chat 可读索引与用户游标。
	Reading controllers.ChatReadingController
	// Chats 持久化 Chat 主查询索引。
	Chats controllers.ChatController
	// Transactions 提供跨查询索引替换的数据库事务边界。
	Transactions controllers.TransactionController
	// DeletionIntents 持久化文件 staging 与数据库事务之间的提交标记。
	DeletionIntents controllers.ChatDeletionIntentController
}

// New 校验显式配置并创建尚未绑定进程生命周期的 Chat Service。
func New(config Config) (Module, error) {
	if config.Projects == nil ||
		config.QueryIndexes.Chats == nil ||
		config.QueryIndexes.Transactions == nil ||
		config.QueryIndexes.DeletionIntents == nil {
		return nil, status_error.BadRequest
	}
	return newService(config)
}

// newService 创建具体实现，供包内契约测试检查内部不变量。
func newService(config Config) (*service, error) {
	storageDirectory := strings.TrimSpace(config.StorageDirectory)
	if storageDirectory == "" {
		return nil, status_error.ChatLogError
	}
	storage, err := chatstorage.NewLayout(storageDirectory)
	if err != nil {
		return nil, err
	}
	store := config.Conversations
	if store == nil {
		store, err = conversation.NewStore(storageDirectory)
		if err != nil {
			return nil, err
		}
	} else if store.Root() != storage.Root() {
		return nil, status_error.ChatLogError
	}
	logStore := &conversationJournal{Store: store, forkPublications: config.ForkPublications}
	deletions, err := chatstorage.NewDeletionCoordinator(storage)
	if err != nil {
		return nil, err
	}
	deletions.SetChatCleanup(func(stagedLogs map[string]string) error {
		ctx := context.Background()
		purgedSessions, err := store.PurgeDeletedChatNativeRecords(ctx, stagedLogs)
		if err != nil {
			return err
		}
		if purgedSessions && config.ResetUsageProjection != nil {
			return config.ResetUsageProjection(ctx)
		}
		return nil
	})
	// 订阅中心和查询索引只在 Service 内部共享，对调用方保持单一 Interface。
	subscriptions := newSubscriptionHub()
	queryIndexes := newQueryIndexStore(
		config.QueryIndexes.Chats,
		config.QueryIndexes.Transactions,
	)
	queryIndexes.reading = config.QueryIndexes.Reading
	queryIndexes.logStore = logStore
	implementation := &service{freezeReview: config.FreezeReview, reviewTerminal: config.ReviewTerminal, reviewDeleted: config.ReviewDeleted,
		managedCommands:               config.ManagedCommands,
		publishAutomaticTaskReceipt:   config.PublishAutomaticTaskReceipt,
		storage:                       storage,
		deletions:                     deletions,
		deletionIntents:               config.QueryIndexes.DeletionIntents,
		closeNativeThread:             config.CloseNativeThread,
		prepareDelete:                 config.PrepareDelete,
		stopExecution:                 config.StopExecution,
		preserveIMAdmissions:          config.PreserveIMAdmissions,
		preserveIMResults:             config.PreserveIMResults,
		preserveOrdinaryOriginReports: config.PreserveOrdinaryOriginReports,
		logStore:                      logStore,
		projectController:             config.Projects,
		queryIndexes:                  queryIndexes,
		closeIdleNativeThread:         config.CloseIdleNativeThread,
		eventCommitter: newEventCommitter(
			logStore,
			subscriptions,
		),
		subscriptions: subscriptions,
	}
	implementation.recovery = newRecoveryCoordinator(logStore, queryIndexes)
	if config.RecoverSourceExecution != nil {
		implementation.recovery.recoverSource = func(ctx context.Context, item models.Chat, input eventlog.ExecutionCreatedData) (*eventlog.ExecutionFinishedData, bool, error) {
			return config.RecoverSourceExecution(ctx, implementation, item, input)
		}
	}
	implementation.beforeRecovery = config.BeforeRecovery
	queryIndexes.deleted = func(chatID string) {
		subscriptions.closeChat(chatID)
		implementation.forgetDeletedReading(chatID)
		implementation.recovery.clearPendingSettlement(chatID)
	}
	if queryIndexes.reading != nil {
		implementation.readingRepair = newReadingRepair()
		queryIndexes.failed = implementation.registerReadingFailure
	}
	return implementation, nil
}

// Start 先完成权威日志恢复，再允许 Execution Core 接纳新工作。
func (m *service) Start(ctx context.Context) error {
	if err := m.deletions.Resume(func(intentID string, chatIDs []string) (bool, error) {
		intent, exists, err := m.deletionIntents.Get(ctx, intentID)
		if err != nil {
			return false, err
		}
		if !exists {
			return false, nil
		}
		if !slices.Equal(intent.ChatIDs, chatIDs) {
			return false, status_error.ChatLogCorrupted
		}
		return intent.State == "committed", nil
	}, func(intentID string) error {
		return m.deletionIntents.Delete(ctx, intentID)
	}); err != nil {
		return err
	}
	orphanedIntents, err := m.deletionIntents.List(ctx)
	if err != nil {
		return err
	}
	for _, intent := range orphanedIntents {
		if err := m.deletionIntents.Delete(ctx, intent.ID); err != nil {
			return err
		}
	}
	if err := m.logStore.RefreshCatalog(); err != nil {
		return err
	}
	if err := m.recoverForks(ctx); err != nil {
		return err
	}
	if err := m.logStore.RefreshCatalog(); err != nil {
		return err
	}
	if m.beforeRecovery != nil {
		if err := m.beforeRecovery(ctx, m); err != nil {
			return err
		}
	}
	if err := m.recovery.reconcileAll(ctx); err != nil {
		return err
	}
	if err := m.recoverFileChanges(ctx); err != nil {
		return err
	}
	m.recoverManagedResourceChanges(ctx, "")
	if m.readingRepair != nil {
		for _, diagnostic := range m.RecoveryHealth().Chats {
			if readingIsolated(diagnostic) {
				m.readingRepair.isolated[diagnostic.ChatID] = true
			} else {
				delete(m.readingRepair.isolated, diagnostic.ChatID)
			}
			if _, pending := m.recovery.pendingSettlement(diagnostic.ChatID); pending {
				m.enqueueReadingRepair(diagnostic.ChatID, true)
			}
		}
	}
	m.startReadingRepair(ctx)
	return nil
}

// Close 关闭全部进程内事件订阅。
func (m *service) Close() {
	if m.readingRepair != nil && m.readingRepair.cancel != nil {
		m.readingRepair.cancel()
		<-m.readingRepair.done
		m.readingRepair.cancel = nil
		m.readingRepair.done = nil
	}
	m.subscriptions.closeAll()
	if journal, ok := m.logStore.(*conversationJournal); ok {
		journal.Store.Close()
	}
}

func marshalData(value interface{}) json.RawMessage {
	data, err := eventlog.MarshalData(value)
	if err != nil {
		panic(err)
	}
	return data
}
