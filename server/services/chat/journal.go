package chat

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"

	"github.com/JieWaZi/NeuxBot/server/constants"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	eventstream "github.com/JieWaZi/NeuxBot/server/internal/chat/eventstream"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ExecutionContext 是 Execution Core 准备一次工作所需的权威 Chat 快照。
type ExecutionContext struct {
	// Chat 是追平权威日志后的当前身份与执行摘要。
	Chat models.Chat
	// LastExecutionID 是最近助手执行或继承消息的原续接游标。
	LastExecutionID string
}

// StartedTurn 描述原生提交门禁或可靠入口需要原子接纳的首批事实和投影。
type StartedTurn struct {
	// NewChat 表示本批次需要建立新的 Chat JSONL。
	NewChat bool
	// Chat 是提交成功后需要建立或更新的 Chat 查询投影。
	Chat models.Chat
	// Execution 是本批次创建的执行查询投影。
	Execution models.Execution
	// Facts 是已经完成业务校验且保持稳定顺序的权威事实。
	Facts []eventlog.AppendInput
}

// DormantChat 描述只建立身份和冻结工作范围、尚未产生消息或执行的 Chat。
type DormantChat struct {
	// Chat 是需要建立的空闲 Chat 查询投影。
	Chat models.Chat
	// ProjectSources 是 Chat 工作区项目入口的权威冻结快照。
	ProjectSources []eventlog.ProjectSourceSnapshot
	// ThreadWorkspaceID 非空时表示 Chat 绑定 thread 级共享执行工作区。
	ThreadWorkspaceID string
}

// AcceptedTurn 是首批事实提交成功后的稳定结果。
type AcceptedTurn struct {
	// Chat 是已经推进到本批次最终 Sequence 的 Chat 投影。
	Chat models.Chat
	// Execution 是已经按接纳事实推进状态的执行投影。
	Execution models.Execution
}

// TerminalFact 描述一个 Execution 的唯一终态事实及其查询投影变化。
type TerminalFact struct {
	// Execution 是进入终态前的执行投影。
	Execution models.Execution
	// Type 是 completed、failed 或 canceled 终态事件类型。
	Type constants.ChatEventType
	// Data 是终态事实的完整 JSON 载荷。
	Data json.RawMessage
	// Status 是执行最终状态。
	Status constants.ExecutionStatus
	// ErrorCode 是失败时保存到查询投影的稳定错误码。
	ErrorCode string
}

// TerminalCommit 保存已经 durable、尚未公开的终态事实。
type TerminalCommit struct {
	// records 是等待在 Execution Registry 释放后发布的已提交记录。
	records []eventlog.Record
	// publishNotifications 在 Registry 释放后公开已提交的通知与结果变化。
	publishNotifications func()
}

// Journal 是 Execution Core 写入和读取 Chat 权威事实的内部接口。
//
// 调用方负责工作校验、Workspace、Context 和 Runtime 生命周期；Journal 负责 JSONL、
// SQLite 窄投影和已提交事件发布的一致顺序。
type Journal interface {
	// ReadSubmission 读取指定输入身份的已接纳回执，缺失返回 nil。
	ReadSubmission(context.Context, string, string) (*models.Execution, error)
	// ReadExecution 按原执行索引读取指定回合的权威生命周期。
	ReadExecution(context.Context, string, string) (models.Execution, error)
	// ReadInitialExecution 读取首发身份及精确首次执行。
	ReadInitialExecution(context.Context, string) (InitialExecutionState, error)
	// ReadHistoryCandidates 按原索引定位最近成功执行与继承消息，不读取执行正文。
	ReadHistoryCandidates(context.Context, string, int64, int) (eventlog.HistoryCandidateWindow, error)
	// ReadExecutionMessages 显式读取指定成功执行的输入与最终公开消息。
	ReadExecutionMessages(context.Context, string, string) ([]messageview.Message, error)
	// ReadReplyTarget 为当前用户输入定位普通或成员 Chat 中可引用的公开正文。
	ReadReplyTarget(context.Context, string, string) (ReplyTarget, error)
	// ReadSourceReplyTarget 读取获得主会话授权的隐藏工作记录内可引用的原消息。
	ReadSourceReplyTarget(context.Context, string, string) (ReplyTarget, error)
	// ReadWorkTicketReplyTarget 可引用已核验工单关联的仅附件或代码引用输入。
	ReadWorkTicketReplyTarget(context.Context, string, string, bool) (ReplyTarget, error)
	// ReadTeamReplyTarget 为负责人队列定位该对话中可引用的公开正文。
	ReadTeamReplyTarget(context.Context, string, string, string) (ReplyTarget, error)
	// ForkChat 创建独立原生会话并发布可恢复的继承历史。
	ForkChat(ctx context.Context, input ForkInput, fork NativeFork) (string, error)
	// LoadExecutionChat 返回追平权威日志后的 Chat 身份和当前执行状态，不加载历史消息。
	LoadExecutionChat(ctx context.Context, chatID string) (models.Chat, error)
	// LoadExecutionOrigin 只读创建事实，为工作区、接纳锁和团队入口提供永久归属。
	LoadExecutionOrigin(ctx context.Context, chatID string) (*eventlog.ChatCreatedData, error)
	// LoadExecutionContext 在取得执行位置后读取当前状态和续接游标。
	LoadExecutionContext(ctx context.Context, chatID string) (ExecutionContext, error)
	// InheritedExecutionID 定位还没有本地执行的分叉所继承的原生游标。
	InheritedExecutionID(ctx context.Context, chatID string) (string, error)
	// CommitAcceptedTurn 在可靠入口派发前提交 pending Execution 和输入事实。
	CommitAcceptedTurn(ctx context.Context, turn StartedTurn) (AcceptedTurn, error)
	// ReadExecutionRecords 返回 Chat 创建记录和指定执行的完整权威事实。
	ReadExecutionRecords(chatID string, executionID string) ([]eventlog.Record, error)
	// ReadRecords 返回完整 Chat 的权威记录。
	ReadRecords(chatID string) ([]eventlog.Record, error)
	// AppendExecutionFacts 提交完整 Runtime 消息、Invocation 或 Session 事实。
	AppendExecutionFacts(ctx context.Context, chatID string, facts []eventlog.AppendInput) ([]eventlog.Record, error)
	// AppendInteractionFact durable 提交原请求事实，协调器完成状态转换后再公开。
	AppendInteractionFact(chatID string, fact eventlog.AppendInput) (eventlog.Record, error)
	// PublishInteractionFact 追平权威请求事实并发布已提交变化。
	PublishInteractionFact(ctx context.Context, record eventlog.Record)
	// CommitTerminal 先 durable 提交终态并追平 SQLite，但暂不发布 committed SSE。
	CommitTerminal(ctx context.Context, fact TerminalFact) (TerminalCommit, error)
	// PublishTerminal 在 Execution Registry 已释放后公开 durable 终态。
	PublishTerminal(commit TerminalCommit)
	// PublishLive 发布不进入 JSONL 的安全有序消息增量。
	PublishLive(chatID string, event eventstream.PublicEvent)
}

// CreateDormantChats 批量建立只有 chat.created 首事件的独立 Chat。
func (m *service) CreateDormantChats(
	ctx context.Context,
	inputs []DormantChat,
) ([]models.Chat, error) {
	if len(inputs) == 0 {
		return nil, status_error.BadRequest
	}
	createdChats := make([]models.Chat, 0, len(inputs))
	createdRecords := make([][]eventlog.Record, 0, len(inputs))
	rollbackLogs := func() {
		for _, chat := range createdChats {
			if err := m.logStore.Delete(chat.ID); err != nil {
				// 删除失败会由下次启动恢复成可查询孤儿 Chat，不能覆盖原始业务错误。
				continue
			}
		}
	}
	for _, input := range inputs {
		chat := input.Chat
		if strings.TrimSpace(chat.ID) == "" ||
			strings.TrimSpace(chat.WakerID) == "" ||
			strings.TrimSpace(chat.WorkspaceDirectory) == "" ||
			len(chat.AdditionalWorkingDirectories) == 0 ||
			chat.ActiveExecutionID != "" {
			rollbackLogs()
			return nil, status_error.BadRequest
		}

		records, err := m.eventCommitter.create(chat.ID, []eventlog.AppendInput{{
			Type: constants.ChatEventTypeCreated,
			Data: marshalData(eventlog.ChatCreatedData{
				WakerID:                      chat.WakerID,
				TeamID:                       chat.TeamID,
				ProjectID:                    chat.ProjectID,
				ProjectName:                  chat.ProjectName,
				WorkspaceDirectory:           chat.WorkspaceDirectory,
				AdditionalWorkingDirectories: append([]string(nil), chat.AdditionalWorkingDirectories...),
				Title:                        chat.Title,
				ProjectSources:               append([]eventlog.ProjectSourceSnapshot(nil), input.ProjectSources...),
				HiddenFromWakerHistory:       chat.HiddenFromWakerHistory,
				ThreadWorkspaceID:            strings.TrimSpace(input.ThreadWorkspaceID),
			}),
		}})
		if err != nil {
			_ = m.logStore.Delete(chat.ID)
			rollbackLogs()
			return nil, err
		}
		chat.LatestSequence = records[len(records)-1].Sequence
		chat.CreatedAt = records[0].RecordedAt
		chat.RetentionProtected = false
		chat.LastActivityAt = chat.CreatedAt
		chat.UpdatedAt = records[len(records)-1].RecordedAt
		createdChats = append(createdChats, chat)
		createdRecords = append(createdRecords, records)
	}
	if err := m.queryIndexes.createChats(ctx, createdChats); err != nil {
		rollbackLogs()
		return nil, err
	}
	for _, records := range createdRecords {
		m.eventCommitter.publishCommitted(records)
	}
	return createdChats, nil
}

// CommitAcceptedTurn 在 Runtime 派发前原子提交 pending Execution 和输入事实。
func (m *service) CommitAcceptedTurn(
	ctx context.Context,
	turn StartedTurn,
) (AcceptedTurn, error) {
	records, err := m.commitTurnFacts(turn)
	if err != nil {
		return AcceptedTurn{}, err
	}
	last := records[len(records)-1]
	chat := turn.Chat
	for _, r := range records {
		if r.Type == constants.ChatEventTypeExecutionCreated || r.Type == constants.ChatEventTypeExecutionStarted {
			chat.LastExecutionStartedAt = r.RecordedAt
		}
		if contributesWorkActivity(r) {
			chat.LastActivityAt = max(chat.LastActivityAt, r.RecordedAt)
		}
	}
	chat.LatestSequence = last.Sequence
	chat.ActiveExecutionID = turn.Execution.ID
	chat.LastAccountID = turn.Execution.AccountID
	chat.LastRuntimeID = turn.Execution.RuntimeID
	chat.LastModel = turn.Execution.Model
	chat.LastReasoning = turn.Execution.Reasoning
	chat.LastFast = turn.Execution.Fast
	chat.LastContextWindow = turn.Execution.ContextWindow
	chat.LastPermissionLevel = turn.Execution.PermissionLevel
	chat.UpdatedAt = last.RecordedAt
	m.projectStartedMessage(ctx, turn.NewChat, chat, records[0].Sequence-1)
	m.eventCommitter.publishCommitted(records)
	return AcceptedTurn{Chat: chat, Execution: turn.Execution}, nil
}

// LoadExecutionChat 返回追平权威日志后的 Chat 身份，不构建历史消息或私有 Diff。
func (m *service) LoadExecutionChat(ctx context.Context, chatID string) (models.Chat, error) {
	summary, err := m.GetChatSummary(ctx, chatID)
	if err == nil {
		return summary.Chat, nil
	}
	if !hasStatusErrorCode(err, status_error.ChatNotFound.Code()) {
		return models.Chat{}, err
	}
	// 查询索引可以重建；仅明确缺失时回到权威状态，数据库故障不能退回陈旧授权。
	_, state, err := m.loadChatState(chatID)
	if err != nil {
		return models.Chat{}, err
	}
	m.queryIndexes.ensureChatState(ctx, state)
	return state.chat, nil
}

// LoadExecutionOrigin 只读取首条创建事实，不提前捕获仍在变化的上一轮状态。
func (m *service) LoadExecutionOrigin(ctx context.Context, chatID string) (*eventlog.ChatCreatedData, error) {
	if err := ctx.Err(); err != nil {
		return nil, chatContextStatus(err)
	}
	records, err := m.logStore.ReadAfter(chatID, 0, 1)
	if err != nil {
		return nil, err
	}
	var created eventlog.ChatCreatedData
	if len(records) != 1 || records[0].Type != constants.ChatEventTypeCreated || json.Unmarshal(records[0].Data, &created) != nil || created.WakerID == "" {
		return nil, status_error.ChatLogCorrupted
	}
	return &created, nil
}

// LoadExecutionContext 在取得执行位置后读取当前状态，避免把之前看到的活跃执行误判为未结算日志。
func (m *service) LoadExecutionContext(ctx context.Context, chatID string) (ExecutionContext, error) {
	chat, err := m.LoadExecutionChat(ctx, chatID)
	if err != nil {
		return ExecutionContext{}, err
	}
	lastID := chat.ActiveExecutionID
	if lastID == "" {
		lastID = chat.LastEndedExecutionID
	}
	if lastID == "" && chat.ForkSourceChatID != "" {
		lastID, err = m.InheritedExecutionID(ctx, chatID)
	}
	return ExecutionContext{Chat: chat, LastExecutionID: lastID}, err
}

// InheritedExecutionID 跳过继承页中的普通消息，只接受带原生分叉结果的边界。
func (m *service) InheritedExecutionID(ctx context.Context, chatID string) (string, error) {
	for before := int64(0); ; {
		if err := ctx.Err(); err != nil {
			return "", chatContextStatus(err)
		}
		window, err := m.logStore.ReadCompletedHistoryCandidates(chatID, before, 128)
		if err != nil {
			return "", err
		}
		for _, candidate := range window.Resources {
			if !candidate.Inherited {
				continue
			}
			records, err := m.logStore.ReadAfter(chatID, candidate.Sequence-1, 1)
			if err != nil {
				return "", err
			}
			var inherited messageview.InheritedMessage
			if len(records) != 1 || json.Unmarshal(records[0].Data, &inherited) != nil {
				return "", status_error.ChatLogCorrupted
			}
			if inherited.ForkBoundary == nil {
				continue
			}
			if inherited.ForkBoundary.Session.Provider == "" || inherited.ForkBoundary.Session.SessionID == "" {
				return "", status_error.ChatLogCorrupted
			}
			return candidate.MessageID, nil
		}
		if !window.HasMore {
			return "", nil
		}
		before = window.NextBeforeSequence
	}
}

// ReadHistoryCandidates 只在明确冷交接时定位最近成功轮，失败执行整体跳过。
func (m *service) ReadHistoryCandidates(ctx context.Context, chatID string, before int64, limit int) (eventlog.HistoryCandidateWindow, error) {
	if err := ctx.Err(); err != nil {
		return eventlog.HistoryCandidateWindow{}, chatContextStatus(err)
	}
	return m.logStore.ReadCompletedHistoryCandidates(chatID, before, limit)
}

// commitTurnFacts 按新建或续发语义提交一批已校验事实。
func (m *service) commitTurnFacts(turn StartedTurn) ([]eventlog.Record, error) {
	if len(turn.Facts) == 0 {
		return nil, status_error.BadRequest
	}
	if turn.NewChat {
		return m.eventCommitter.create(turn.Chat.ID, turn.Facts)
	}
	return m.eventCommitter.append(turn.Chat.ID, turn.Facts)
}

// ReadExecutionRecords 通过消息索引读取指定执行，保留实时投影所需的 Chat 路径范围。
func (m *service) ReadExecutionRecords(chatID string, executionID string) ([]eventlog.Record, error) {
	chatID = strings.TrimSpace(chatID)
	executionID = strings.TrimSpace(executionID)
	if chatID == "" || executionID == "" {
		return nil, status_error.BadRequest
	}
	location, _, err := m.locateExecution(context.Background(), chatID, executionID, "")
	if err != nil {
		return nil, err
	}
	if location == nil {
		return nil, status_error.ExecutionNotFound
	}
	records, err := m.logStore.ReadMessageAt(chatID, location.Sequence)
	if err != nil {
		return nil, err
	}
	for _, record := range records {
		if (record.Type == constants.ChatEventTypeExecutionCreated && record.ExecutionID == executionID) || (record.Type == constants.ChatEventTypeMessageInherited && record.MessageID == executionID) {
			return records, nil
		}
	}
	return nil, status_error.ExecutionNotFound
}

// ReadRecords 返回实时消息投影所需的当前权威记录。
func (m *service) ReadRecords(chatID string) ([]eventlog.Record, error) {
	return m.readChatRecords(chatID)
}

// AppendExecutionFacts 提交非终态执行事实并推进对应的 SQLite 窄投影。
func (m *service) AppendExecutionFacts(
	_ context.Context,
	chatID string,
	facts []eventlog.AppendInput,
) ([]eventlog.Record, error) {
	if len(facts) == 0 {
		return nil, status_error.BadRequest
	}
	records, err := m.eventCommitter.append(chatID, facts)
	if err != nil {
		return nil, err
	}
	m.projectChatCursor(chatID, records)
	m.eventCommitter.publishCommitted(records)
	return records, nil
}

// AppendInteractionFact durable 提交原请求事实，协调器完成状态转换后再公开。
func (m *service) AppendInteractionFact(
	chatID string,
	fact eventlog.AppendInput,
) (eventlog.Record, error) {
	records, err := m.eventCommitter.appendDurable(chatID, []eventlog.AppendInput{fact})
	if err != nil {
		return eventlog.Record{}, err
	}
	return records[0], nil
}

// PublishInteractionFact 在原请求协调器完成内存转换后公开权威事实。
func (m *service) PublishInteractionFact(ctx context.Context, record eventlog.Record) {
	// 权威事实已经提交；原请求取消不能撤销其投影与通知发布，收尾仍有独立期限。
	commitCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), constants.ChatInteractionProjectionTimeoutMillis*time.Millisecond)
	defer cancel()
	projectionErr := m.catchUpProjectionThrough(commitCtx, record.ChatID, record.Sequence)
	if projectionErr != nil {
		m.queryIndexes.reportProjectionFailure(record.ChatID, projectionErr)
	}
	m.eventCommitter.publishCommitted([]eventlog.Record{record})

	change := models.WorkBoardLiveEvent{ChatID: record.ChatID, ExecutionID: record.ExecutionID}
	switch record.Type {
	case constants.ChatEventTypeApprovalRequested, constants.ChatEventTypeElicitationRequested:
		if projectionErr != nil {
			return
		}
		change.Operation = "request_opened"
	case constants.ChatEventTypeApprovalResolved, constants.ChatEventTypeElicitationResolved:
		change.Operation = "request_closed"
	default:
		return
	}
	var identity struct {
		// ApprovalID 是原审批身份。
		ApprovalID string `json:"approvalId"`
		// ElicitationID 是原输入请求身份。
		ElicitationID string `json:"elicitationId"`
	}
	if json.Unmarshal(record.Data, &identity) != nil {
		return
	}
	change.RequestID, change.RequestKind = identity.ApprovalID, "approval"
	if identity.ElicitationID != "" {
		change.RequestID, change.RequestKind = identity.ElicitationID, "input"
	}
	if change.RequestID != "" {
		m.queryIndexes.chatController.PublishChatAttention(commitCtx, change)
	}
}

// CommitTerminal 先 durable 提交终态并追平 SQLite，但暂不发布 committed SSE。
func (m *service) CommitTerminal(
	ctx context.Context,
	fact TerminalFact,
) (TerminalCommit, error) {
	records, err := m.eventCommitter.appendDurable(fact.Execution.ChatID, []eventlog.AppendInput{{
		Type:        fact.Type,
		ExecutionID: fact.Execution.ID,
		Data:        append(json.RawMessage(nil), fact.Data...),
	}})
	if errors.Is(err, status_error.ChatLogIdempotencyConflict) {
		// 有竞争的结算只能沿原执行核对已提交终态。不同结果不能覆盖它或驱动后续回件。
		prior, readErr := m.readCommittedTerminal(ctx, fact.Execution.ChatID, fact.Execution.ID)
		if readErr != nil {
			return TerminalCommit{}, readErr
		}
		if projectErr := m.catchUpProjectionThrough(ctx, prior.ChatID, prior.Sequence); projectErr != nil {
			m.queryIndexes.reportProjectionFailure(prior.ChatID, projectErr)
		}
	}
	if err != nil {
		return TerminalCommit{}, err
	}
	notificationContext, publishNotifications := events.HoldCommitEvents(context.Background())
	// 命令和 Runtime 消息可以并发追加，逐事件 CAS 可能落后；从耐久尾部补齐全部字段。
	record := records[len(records)-1]
	if err := m.catchUpProjectionThrough(notificationContext, record.ChatID, record.Sequence); err != nil {
		m.queryIndexes.reportProjectionFailure(record.ChatID, err)
	} else if reading := m.queryIndexes.reading; reading != nil {
		m.queryIndexes.chatController.RecheckChatRequests(notificationContext, record.ChatID)
		if record.Type == constants.ChatEventTypeExecutionCompleted || record.Type == constants.ChatEventTypeExecutionFailed {
			messageID := record.MessageID
			if messageID == "" {
				messageID = record.ExecutionID
			}
			failed := record.Type == constants.ChatEventTypeExecutionFailed
			if readable, _ := reading.HasMessage(notificationContext, record.ChatID, messageID, record.ExecutionID, failed); readable {
				operation := "completed"
				if failed {
					operation = "failed"
				}
				m.queryIndexes.chatController.PublishChatAttention(notificationContext, models.WorkBoardLiveEvent{
					Operation: operation, ChatID: record.ChatID, MessageID: messageID, ExecutionID: record.ExecutionID,
				})
			}
		}
	}
	return TerminalCommit{records: records, publishNotifications: publishNotifications}, nil
}

// readCommittedTerminal 通过定位索引读取同一 Execution 的终态，避免重读消息正文。
func (m *service) readCommittedTerminal(ctx context.Context, chatID, executionID string) (eventlog.Record, error) {
	window, err := m.readExecutionWindow(ctx, chatID, executionID)
	if err != nil {
		return eventlog.Record{}, err
	}
	for _, record := range window.Records {
		if record.ExecutionID != executionID {
			continue
		}
		switch record.Type {
		case constants.ChatEventTypeExecutionCompleted, constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled:
			return record, nil
		}
	}
	return eventlog.Record{}, status_error.ChatLogCorrupted
}

// PublishTerminal 在 Execution Registry 已释放后公开 durable 终态。
func (m *service) PublishTerminal(commit TerminalCommit) {
	m.eventCommitter.publishCommitted(commit.records)
	if m.reviewTerminal != nil {
		for _, record := range commit.records {
			switch record.Type {
			case constants.ChatEventTypeExecutionCompleted, constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled:
				m.reviewTerminal(record.ChatID)
			}
		}
	}
	if commit.publishNotifications != nil {
		commit.publishNotifications()
	}
}

// PublishLive 发布不进入 JSONL 的安全有序消息增量。
func (m *service) PublishLive(chatID string, event eventstream.PublicEvent) {
	m.subscriptions.publishLive(chatID, event)
}

// cloneExecution 复制可选的首次执行，避免调用方修改 Chat Service 的重放状态。
func cloneExecution(execution *models.Execution) *models.Execution {
	if execution == nil {
		return nil
	}
	clone := *execution
	if execution.CompletedAt != nil {
		completedAt := *execution.CompletedAt
		clone.CompletedAt = &completedAt
	}
	return &clone
}
