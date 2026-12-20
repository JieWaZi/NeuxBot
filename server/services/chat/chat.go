package chat

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/projectsource"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// chatState 是一份 Chat JSONL 完整重放后的权威业务状态。
type chatState struct {
	// executions 保留每个已接纳回合的权威身份和终态，供稳定身份对账。
	executions map[string]*models.Execution
	// chat 是对话身份、工作范围和当前执行状态。
	chat models.Chat
	// profileOptimization 是 Chat 冻结的档案优化用途。
	profileOptimization bool
	// createRequestID 是普通 Chat 首次发送的客户端幂等标识。
	createRequestID string
	// createRequestHash 是普通 Chat 首次发送规范化业务内容的摘要。
	createRequestHash string
	// initialExecution 是首发建立的第一条 Execution，并随终态事件推进。
	initialExecution *models.Execution
	// projectSources 是接纳时冻结的真实项目来源与展示标签。
	projectSources []eventlog.ProjectSourceSnapshot
	// threadWorkspaceID 非空时表示 Chat 绑定 thread 级共享执行工作区。
	threadWorkspaceID string
}

// ChatSummary 是打开 Chat 时不重放完整 JSONL 的查询摘要。
type ChatSummary struct {
	// Chat 是对话元数据查询结果。
	Chat models.Chat `json:"chat"`
}

// MessageHistoryPage 是按消息创建序号向前读取的一页权威聊天历史。
type MessageHistoryPage struct {
	// 末轮执行标识
	ForkLatestExecutionID string `json:"forkLatestExecutionId,omitempty"`
	// Resources 是按创建顺序升序排列的消息窗口。
	Resources []messageview.Message `json:"resources"`
	// NextBeforeSequence 是继续读取更早消息时使用的稳定游标。
	NextBeforeSequence int64 `json:"nextBeforeSequence,omitempty"`
	// LatestSequence 是最新窗口实际覆盖到的 JSONL 事件游标。
	LatestSequence int64 `json:"latestSequence,omitempty"`
	// HasMore 表示当前窗口之前是否仍有更早消息。
	HasMore bool `json:"hasMore"`
}

// ListChatsInput 保存最近对话稳定游标分页条件。
type ListChatsInput struct {
	// ChatMode 仅在查询无伙伴的原生会话时指定。
	ChatMode string
	// WakerID 是需要筛选的伙伴标识。
	WakerID string
	// TeamID 筛选团队所属的普通会话，必须与伙伴标识互斥。
	TeamID string
	// Query 是可选的对话标题搜索词。
	Query string
	// BeforeUpdatedAt 是上一页末项的最近活动时间。
	BeforeUpdatedAt int64
	// BeforeID 是相同活动时间下的稳定标识游标。
	BeforeID string
	// Limit 是本次最多返回的 Chat 数量。
	Limit int
}

// ChatList 是最近对话的分页结果。
type ChatList struct {
	// Resources 是按最近活动倒序排列的 Chat 查询结果。
	Resources []models.Chat
	// NextBeforeUpdatedAt 是继续加载更早 Chat 的活动时间游标。
	NextBeforeUpdatedAt int64
	// NextBeforeID 是继续加载时相同活动时间下的稳定标识游标。
	NextBeforeID string
	// HasMore 表示当前页之前仍有更早 Chat。
	HasMore bool
}

// readChatRecords 统一读取一份 Chat 权威日志。
func (m *service) readChatRecords(chatID string) ([]eventlog.Record, error) {
	chatID = strings.TrimSpace(chatID)
	if chatID == "" {
		return nil, status_error.BadRequest
	}
	records, err := m.logStore.ReadAll(chatID)
	if err != nil {
		return nil, err
	}
	return records, nil
}

// loadChatState 读取并重放权威日志，调用方无需分别解释事件和查询索引。
func (m *service) loadChatState(
	chatID string,
) ([]eventlog.Record, chatState, error) {
	records, err := m.readChatRecords(chatID)
	if err != nil {
		return nil, chatState{}, err
	}
	state, err := replayChatState(records)
	if err != nil {
		logx.Errorf(
			"replay chat authority failed: chat_id=%s error=%v",
			strings.TrimSpace(chatID),
			err,
		)
		return nil, chatState{}, status_error.ChatLogError
	}
	return records, state, nil
}

// GetChatSummary 从查询索引返回打开 Chat 所需的有界摘要。
func (m *service) GetChatSummary(
	ctx context.Context,
	chatID string,
) (ChatSummary, error) {
	chatID = strings.TrimSpace(chatID)
	if err := m.catchUpLiveProjection(ctx, chatID); err != nil {
		return ChatSummary{}, err
	}
	return m.queryIndexes.getSummary(ctx, chatID)
}

// ValidListScope 要求查询范围明确限定为一位伙伴、一个团队或原生会话。
func ValidListScope(mode, wakerID, teamID string) bool {
	return mode == constants.ChatModeCLI && wakerID == "" && teamID == "" ||
		mode == "" && (wakerID == "") != (teamID == "")
}

// ListChats 返回选定范围内按活动时间倒序排列的会话。
func (m *service) ListChats(
	ctx context.Context,
	input ListChatsInput,
) (ChatList, error) {
	input.WakerID = strings.TrimSpace(input.WakerID)
	input.TeamID = strings.TrimSpace(input.TeamID)
	input.BeforeID = strings.TrimSpace(input.BeforeID)
	input.Query = strings.TrimSpace(input.Query)
	if len([]rune(input.Query)) > 120 || !ValidListScope(input.ChatMode, input.WakerID, input.TeamID) || input.BeforeUpdatedAt < 0 ||
		(input.BeforeUpdatedAt == 0) != (input.BeforeID == "") ||
		input.Limit < 1 || input.Limit > 100 {
		return ChatList{}, status_error.BadRequest
	}
	if input.ChatMode != constants.ChatModeCLI || m.queryIndexes.reading == nil || m.queryIndexes.transactionController == nil {
		return m.queryIndexes.readChatList(ctx, input)
	}
	// 原生会话没有伙伴摘要，列表页与该页的阅读游标使用同一快照。
	var page ChatList
	err := m.queryIndexes.transactionController.Transaction(ctx, func(tx context.Context) error {
		var err error
		page, err = m.queryIndexes.readChatList(tx, input)
		return err
	})
	return page, err
}

// CountMessagesByWakerGroupedByDay 从每 Chat 派生索引精确统计指定时区的消息活动。
func (m *service) CountMessagesByWakerGroupedByDay(
	ctx context.Context,
	wakerID string,
	startMs int64,
	endMs int64,
	loc *time.Location,
) (map[string]int64, error) {
	wakerID = strings.TrimSpace(wakerID)
	if wakerID == "" || startMs < 0 || endMs < startMs {
		return nil, status_error.BadRequest
	}
	if loc == nil {
		loc = time.Local
	}
	chatIDs, err := m.queryIndexes.chatController.ListIDsByWaker(ctx, wakerID)
	if err != nil {
		return nil, err
	}
	counts := make(map[string]int64)
	for _, chatID := range chatIDs {
		if err := ctx.Err(); err != nil {
			return nil, chatContextStatus(err)
		}
		times, readErr := m.logStore.MessageRecordedTimes(chatID, startMs, endMs)
		if readErr != nil {
			return nil, readErr
		}
		for _, recordedAt := range times {
			counts[time.UnixMilli(recordedAt).In(loc).Format("2006-01-02")]++
		}
	}
	return counts, nil
}

// RecentAvailableProject 按 Chat 最近活动顺序查找伙伴仍可使用的项目。
func (m *service) RecentAvailableProject(ctx context.Context, wakerID string) (string, error) {
	wakerID = strings.TrimSpace(wakerID)
	if wakerID == "" {
		return "", status_error.BadRequest
	}
	var beforeUpdatedAt int64
	var beforeID string
	const batchSize = 100
	for {
		rows, err := m.queryIndexes.chatController.ListRecentProjectCandidates(ctx, wakerID, beforeUpdatedAt, beforeID, batchSize)
		if err != nil {
			return "", err
		}
		if len(rows) == 0 {
			return "", nil
		}
		if m.projectController == nil {
			return "", status_error.ProjectServiceUnavailable
		}
		for _, row := range rows {
			_, getErr := m.projectController.Get(ctx, row.ProjectID)
			if getErr != nil {
				continue
			}
			directories, sourceErr := m.projectController.ListDirectories(ctx, row.ProjectID)
			if sourceErr != nil || len(directories) == 0 {
				continue
			}
			available := true
			for _, directory := range directories {
				available = available && projectsource.Available(directory.Source)
			}
			if available {
				return row.ProjectID, nil
			}
		}
		if len(rows) < batchSize {
			return "", nil
		}
		last := rows[len(rows)-1]
		beforeUpdatedAt, beforeID = last.UpdatedAt, last.ID
	}
}

// ReadMessageHistory 按 JSONL 创建游标分页读取普通消息。
func (m *service) ReadMessageHistory(
	ctx context.Context, chatID string, beforeSequence int64, limit int,
) (MessageHistoryPage, error) {
	return m.readMessageHistory(ctx, chatID, beforeSequence, 0, limit, false)
}

// ReadMessageTimeline 按创建游标读取时间线，可用日志上界固定未入页的历史。
func (m *service) ReadMessageTimeline(
	ctx context.Context, chatID string, beforeSequence, throughSequence int64, limit int,
) (MessageHistoryPage, error) {
	return m.readMessageHistory(ctx, chatID, beforeSequence, throughSequence, limit, true)
}

// ReadExecutionQuestionMessages 使用普通聊天的安全投影读取提问位置和处理结果。
func (m *service) ReadExecutionQuestionMessages(ctx context.Context, chatID string, executionIDs []string) (map[string][]messageview.Message, error) {
	journal, ok := m.logStore.(*conversationJournal)
	if !ok {
		return nil, status_error.ChatLogError
	}
	questions, err := journal.ReadExecutionQuestions(ctx, chatID, executionIDs)
	if err != nil {
		return nil, err
	}
	return projectExecutionQuestions(chatID, questions)
}

// ReadQuestionMessagesSince 按创建时间投影原问答及处理结果。
func (m *service) ReadQuestionMessagesSince(ctx context.Context, chatID string, since int64) (map[string][]messageview.Message, error) {
	journal, ok := m.logStore.(*conversationJournal)
	if !ok {
		return nil, status_error.ChatLogError
	}
	questions, err := journal.ReadQuestionsSince(ctx, chatID, since)
	if err != nil {
		return nil, err
	}
	return projectExecutionQuestions(chatID, questions)
}

func projectExecutionQuestions(chatID string, questions []conversation.TimelineQuestion) (map[string][]messageview.Message, error) {
	result := make(map[string][]messageview.Message)
	for _, question := range questions {
		message, err := messageview.ProjectQuestionMessage(factRecord(chatID, question.Request), factRecord(chatID, question.Outcome))
		if err != nil {
			return nil, err
		}
		result[message.ExecutionID] = append(result[message.ExecutionID], message)
	}
	return result, nil
}

func (m *service) readMessageHistory(
	ctx context.Context,
	chatID string,
	beforeSequence int64,
	throughSequence int64,
	limit int,
	includeQuestions bool,
) (MessageHistoryPage, error) {
	chatID = strings.TrimSpace(chatID)
	if chatID == "" || beforeSequence < 0 || limit < 1 || limit > 100 {
		return MessageHistoryPage{}, status_error.BadRequest
	}
	if err := ctx.Err(); err != nil {
		return MessageHistoryPage{}, chatContextStatus(err)
	}
	if journal, ok := m.logStore.(*conversationJournal); ok {
		if beforeSequence == 0 && throughSequence == 0 {
			m.restoreAutomaticTaskReceipts(ctx, chatID)
		}
		return journal.nativeHistory(ctx, chatID, beforeSequence, throughSequence, limit, includeQuestions)
	}
	if throughSequence != 0 {
		return MessageHistoryPage{}, status_error.ChatMessageCursorInvalid
	}
	window, err := m.logStore.ReadMessageWindow(chatID, beforeSequence, limit)
	if err != nil {
		return MessageHistoryPage{}, err
	}
	if len(window.Records) == 0 {
		return MessageHistoryPage{Resources: []messageview.Message{}}, nil
	}
	builder := messageview.NewPublicMessageViewBuilder()
	for _, record := range window.Records {
		if _, err = builder.Apply(record); err != nil {
			break
		}
	}
	messages := builder.Messages()
	if err != nil {
		logx.Errorf(
			"project chat message window failed: chat_id=%s error=%v",
			chatID,
			err,
		)
		return MessageHistoryPage{}, status_error.ChatLogError
	}
	page := MessageHistoryPage{
		ForkLatestExecutionID: builder.LatestForkExecutionID(),
		Resources:             messages,
		NextBeforeSequence:    window.NextBeforeSequence,
		LatestSequence:        window.LatestSequence,
		HasMore:               window.HasMore,
	}
	if beforeSequence > 0 {
		page.LatestSequence = 0
		page.ForkLatestExecutionID = ""
	}
	return page, nil
}

// GetMessageFileChange 从独立历史快照读取原消息文件的有界差异。
func (m *service) GetMessageFileChange(
	ctx context.Context,
	chatID string,
	messageID string,
	path string,
) (messageview.MessageFileChangeDiff, error) {
	chatID = strings.TrimSpace(chatID)
	messageID = strings.TrimSpace(messageID)
	if chatID == "" || messageID == "" || strings.TrimSpace(path) == "" {
		return messageview.MessageFileChangeDiff{}, status_error.BadRequest
	}
	if err := ctx.Err(); err != nil {
		return messageview.MessageFileChangeDiff{}, chatContextStatus(err)
	}
	return m.readRecordedFileDiff(ctx, chatID, messageID, path)
}

// chatContextStatus 把查询 Context 终态收敛为稳定状态错误。
func chatContextStatus(err error) error {
	if errors.Is(err, context.DeadlineExceeded) {
		return status_error.OperationTimeout
	}
	return status_error.OperationCanceled
}

// replayChatState 单次扫描权威日志并恢复所有核心业务状态与不变量。
func replayChatState(records []eventlog.Record) (chatState, error) {
	if len(records) == 0 ||
		records[0].Type != constants.ChatEventTypeCreated {
		return chatState{}, status_error.ChatLogCorrupted
	}
	var data eventlog.ChatCreatedData
	if err := json.Unmarshal(records[0].Data, &data); err != nil || data.ChatMode != "" && !data.ValidOwner() {
		return chatState{}, status_error.ChatLogCorrupted
	}
	last := records[len(records)-1]
	state := chatState{
		executions: map[string]*models.Execution{},
		chat: models.Chat{
			ID:                    records[0].ChatID,
			ChatMode:              data.ChatMode,
			ForkSourceChatID:      data.ForkSourceChatID,
			ForkSourceExecutionID: data.ForkSourceExecutionID,
			WakerID:               data.WakerID,
			TeamID:                data.TeamID,
			ProjectID:             data.ProjectID,
			ProjectName:           data.ProjectName,
			WorkspaceDirectory:    data.WorkspaceDirectory,
			AdditionalWorkingDirectories: append(
				[]string(nil),
				data.AdditionalWorkingDirectories...,
			),
			Title:                  data.Title,
			HiddenFromWakerHistory: data.HiddenFromWakerHistory,
			LatestSequence:         last.Sequence,
			CreatedAt:              records[0].RecordedAt,
			LastActivityAt:         records[0].RecordedAt,
			UpdatedAt:              last.RecordedAt,
		},
		profileOptimization: data.ProfileOptimization,
		createRequestID:     strings.TrimSpace(data.ClientRequestID),
		createRequestHash:   strings.TrimSpace(data.ClientRequestHash),
		projectSources:      append([]eventlog.ProjectSourceSnapshot(nil), data.ProjectSources...),
		threadWorkspaceID:   strings.TrimSpace(data.ThreadWorkspaceID),
	}
	if data.ForkConfiguration != nil {
		state.chat.LastAccountID = data.ForkConfiguration.AccountID
		state.chat.LastRuntimeID = data.ForkConfiguration.RuntimeID
		state.chat.LastModel = data.ForkConfiguration.Model
		state.chat.LastReasoning = data.ForkConfiguration.Reasoning
		state.chat.LastFast = data.ForkConfiguration.Fast
		state.chat.LastContextWindow = data.ForkConfiguration.ContextWindow
		state.chat.LastPermissionLevel = data.ForkConfiguration.PermissionLevel
	}
	var activeExecution *models.Execution

	// 所有核心状态共享这一次有序扫描，新增事件时只需要维护一套状态转换规则。
	for _, record := range records[1:] {
		if err := applyRetentionRecord(&state.chat, record); err != nil {
			return chatState{}, err
		}
		switch record.Type {
		case constants.ChatEventTypeUserMessageCreated:
			if record.MessageID == "" {
				return chatState{}, status_error.ChatLogCorrupted
			}
		case constants.ChatEventTypeTitleUpdated:
			var titleData eventlog.ChatTitleUpdatedData
			if err := json.Unmarshal(record.Data, &titleData); err != nil {
				return chatState{}, status_error.ChatLogCorrupted
			}
			if strings.TrimSpace(titleData.Title) == "" {
				return chatState{}, status_error.ChatLogCorrupted
			}
			state.chat.Title = titleData.Title
		case constants.ChatEventTypeExecutionCreated:
			if record.ExecutionID == "" {
				return chatState{}, status_error.ChatLogCorrupted
			}
			if activeExecution != nil || state.chat.ActiveExecutionID != "" {
				return chatState{}, status_error.ChatLogCorrupted
			}
			var executionData eventlog.ExecutionCreatedData
			if err := json.Unmarshal(record.Data, &executionData); err != nil {
				return chatState{}, status_error.ChatLogCorrupted
			}
			execution := models.Execution{AutomaticRunID: executionData.AutomaticRunID,
				IMReplyLinkID:     executionData.IMReplyLinkID,
				ID:                record.ExecutionID,
				ChatID:            record.ChatID,
				UserMessageID:     executionData.UserMessageID,
				PluginResources:   executionData.PluginResources,
				SubmissionID:      executionData.SubmissionID,
				SubmissionHash:    executionData.SubmissionHash,
				ParentExecutionID: executionData.ParentExecutionID,
				AccountID:         executionData.AccountID,
				RuntimeID:         executionData.RuntimeID,
				Model:             executionData.Model,
				Reasoning:         executionData.Reasoning,
				Fast:              executionData.Fast,
				ContextWindow:     executionData.ContextWindow,
				PermissionLevel:   executionData.PermissionLevel,
				WorkspaceReadOnly: executionData.WorkspaceReadOnly,
				Status:            constants.ExecutionStatusPending,
				Revision:          1,
				CreatedAt:         record.RecordedAt,
				UpdatedAt:         record.RecordedAt,
			}
			activeExecution = &execution
			if _, exists := state.executions[execution.ID]; exists {
				return chatState{}, status_error.ChatLogCorrupted
			}
			state.executions[execution.ID] = activeExecution
			if state.initialExecution == nil {
				state.initialExecution = activeExecution
			}
			state.chat.ActiveExecutionID = record.ExecutionID
			state.chat.LastExecutionStartedAt = record.RecordedAt
			state.chat.LastAccountID = executionData.AccountID
			state.chat.LastRuntimeID = executionData.RuntimeID
			state.chat.LastModel = executionData.Model
			state.chat.LastReasoning = executionData.Reasoning
			state.chat.LastFast = executionData.Fast
			state.chat.LastContextWindow = executionData.ContextWindow
			state.chat.LastPermissionLevel = executionData.PermissionLevel
		case constants.ChatEventTypeExecutionStarted:
			if activeExecution == nil || activeExecution.ID != record.ExecutionID {
				return chatState{}, status_error.ChatLogCorrupted
			}
			state.chat.LastExecutionStartedAt = record.RecordedAt
			activeExecution.Status = constants.ExecutionStatusRunning
			activeExecution.Revision++
			activeExecution.UpdatedAt = record.RecordedAt
		case constants.ChatEventTypeApprovalRequested:
			if state.chat.ActiveExecutionID != record.ExecutionID {
				return chatState{}, status_error.ChatLogCorrupted
			}
			var requested eventlog.ApprovalRequestedData
			if err := json.Unmarshal(record.Data, &requested); err != nil {
				return chatState{}, status_error.ChatLogCorrupted
			}
			// MCP 表单审批没有工具调用标识，请求和结果通过审批标识配对。
			if requested.ApprovalID == "" || len(requested.Options) == 0 {
				return chatState{}, status_error.ChatLogCorrupted
			}
			state.chat.PendingApprovals = append(
				state.chat.PendingApprovals,
				pendingApprovalProjection(requested, record.RecordedAt, record.Sequence),
			)
			state.chat.WaitingApproval = true
		case constants.ChatEventTypeApprovalResolved:
			var resolved eventlog.ApprovalResolvedData
			if err := json.Unmarshal(record.Data, &resolved); err != nil {
				return chatState{}, err
			}
			remaining := state.chat.PendingApprovals[:0]
			found := false
			for _, approval := range state.chat.PendingApprovals {
				if approval.ApprovalID == resolved.ApprovalID {
					found = true
					continue
				}
				remaining = append(remaining, approval)
			}
			if !found {
				return chatState{}, status_error.ChatLogCorrupted
			}
			state.chat.PendingApprovals = remaining
			state.chat.WaitingApproval = len(remaining) > 0
		case constants.ChatEventTypeElicitationRequested:
			if state.chat.ActiveExecutionID != record.ExecutionID {
				return chatState{}, status_error.ChatLogCorrupted
			}
			var requested eventlog.ElicitationRequestedData
			if err := json.Unmarshal(record.Data, &requested); err != nil {
				return chatState{}, status_error.ChatLogCorrupted
			}
			if requested.ElicitationID == "" || requested.Message == "" {
				return chatState{}, status_error.ChatLogCorrupted
			}
			state.chat.PendingElicitations = append(
				state.chat.PendingElicitations,
				pendingElicitationProjection(requested, record.RecordedAt, record.Sequence),
			)
			state.chat.WaitingElicitation = true
		case constants.ChatEventTypeElicitationResolved:
			var resolved eventlog.ElicitationResolvedData
			if err := json.Unmarshal(record.Data, &resolved); err != nil {
				return chatState{}, err
			}
			remaining := state.chat.PendingElicitations[:0]
			found := false
			for _, elicitation := range state.chat.PendingElicitations {
				if elicitation.ElicitationID == resolved.ElicitationID {
					found = true
					continue
				}
				remaining = append(remaining, elicitation)
			}
			if !found {
				return chatState{}, status_error.ChatLogCorrupted
			}
			state.chat.PendingElicitations = remaining
			state.chat.WaitingElicitation = len(remaining) > 0
		case constants.ChatEventTypeExecutionCompleted,
			constants.ChatEventTypeExecutionFailed,
			constants.ChatEventTypeExecutionCanceled:
			if activeExecution == nil || activeExecution.ID != record.ExecutionID {
				return chatState{}, status_error.ChatLogCorrupted
			}
			var finished eventlog.ExecutionFinishedData
			if err := json.Unmarshal(record.Data, &finished); err != nil {
				return chatState{}, status_error.ChatLogCorrupted
			}
			activeExecution.Status = finished.Status
			activeExecution.ErrorCode = finished.ErrorCode
			activeExecution.ErrorMessage = finished.ErrorMessage
			activeExecution.ErrorParams = finished.ErrorParams
			activeExecution.ErrorMessageSource = finished.ErrorMessageSource
			activeExecution.Revision++
			activeExecution.UpdatedAt = record.RecordedAt
			completedAt := record.RecordedAt
			activeExecution.CompletedAt = &completedAt
			state.chat.LastEndedExecutionID = record.ExecutionID
			state.chat.LastEndedExecutionStatus = finished.Status
			state.chat.LastEndedExecutionAt = &completedAt
			if state.chat.ActiveExecutionID == record.ExecutionID {
				state.chat.ActiveExecutionID = ""
				state.chat.PendingApprovals = []models.PendingApproval{}
				state.chat.WaitingApproval = false
				state.chat.PendingElicitations = []models.PendingElicitation{}
				state.chat.WaitingElicitation = false
			}
			activeExecution = nil

		}
	}
	return state, nil
}

func pendingApprovalProjection(
	requested eventlog.ApprovalRequestedData,
	requestedAt int64,
	requestedSequence int64,
) models.PendingApproval {
	locations := make([]models.PendingApprovalLocation, 0, len(requested.Locations))
	for _, location := range requested.Locations {
		var line *int
		if location.Line != nil {
			lineValue := *location.Line
			line = &lineValue
		}
		locations = append(locations, models.PendingApprovalLocation{
			Path: location.Path,
			Line: line,
		})
	}
	options := make([]models.PendingApprovalOption, 0, len(requested.Options))
	for _, option := range requested.Options {
		options = append(options, models.PendingApprovalOption{
			ID: option.ID, Name: option.Name, Kind: option.Kind,
		})
	}
	return models.PendingApproval{
		ApprovalID:        requested.ApprovalID,
		ToolCallID:        requested.ToolCallID,
		Title:             requested.Title,
		Kind:              requested.Kind,
		Summary:           requested.Summary,
		Command:           requested.Command,
		Locations:         locations,
		Options:           options,
		RequestedAt:       requestedAt,
		RequestedSequence: requestedSequence,
	}
}

func pendingElicitationProjection(
	requested eventlog.ElicitationRequestedData,
	requestedAt int64,
	requestedSequence int64,
) models.PendingElicitation {
	return models.PendingElicitation{
		AllowSkip:         requested.AllowSkip,
		ElicitationID:     requested.ElicitationID,
		ToolCallID:        requested.ToolCallID,
		Mode:              requested.Mode,
		Message:           requested.Message,
		RequestedSchema:   append(json.RawMessage(nil), requested.RequestedSchema...),
		URL:               requested.URL,
		RequestedAt:       requestedAt,
		RequestedSequence: requestedSequence,
	}
}

// RenameChat 先记录标题权威事实，再推进可重建的查询索引。
func (m *service) RenameChat(
	ctx context.Context,
	chatID string,
	title string,
) error {
	chatID = strings.TrimSpace(chatID)
	title = strings.Join(strings.Fields(strings.TrimSpace(title)), " ")
	if title == "" || len([]rune(title)) > 120 {
		return status_error.BadRequest
	}
	release, err := chatstorage.AcquireOperation(m.storage.Root(), chatID)
	if err != nil {
		return err
	}
	defer release()
	if _, _, err := m.loadChatState(chatID); err != nil {
		return err
	}
	records, err := m.eventCommitter.append(chatID, []eventlog.AppendInput{{
		Type: constants.ChatEventTypeTitleUpdated,
		Data: marshalData(eventlog.ChatTitleUpdatedData{
			Title: title,
		}),
	}})
	if err != nil {
		return err
	}
	last := records[len(records)-1]
	indexErr := m.queryIndexes.renameChat(ctx, chatID, title, last)
	m.eventCommitter.publishCommitted(records)
	return indexErr
}

// chatDeletionTarget 保存完成统一预检后的单个 Chat 删除范围。
type chatDeletionTarget struct {
	// chatID 是目标 Chat 标识。
	chatID string
	// wakerID 从 ChatCreated 恢复，只用于本次删除入口目录的归属快照。
	wakerID string
	// workspaceDirectory 是归属已经验证的受管执行目录。
	workspaceDirectory string
	// threadWorkspaceID 非空时表示目录属于 thread 级共享执行工作区。
	threadWorkspaceID string
	// threadWorkspaceDirectory 是团队对话工作区聚合根目录。
	threadWorkspaceDirectory string
}

// DeleteChat 删除 Chat 私有文件与查询索引，保留伙伴工作目录。
func (m *service) DeleteChat(ctx context.Context, chatID string) error {
	return m.DeleteChats(ctx, []string{chatID})
}

// DeleteChats 在统一预检全部目标后批量删除权威日志、查询索引和受管目录。
func (m *service) DeleteChats(ctx context.Context, chatIDs []string) error {
	return m.DeleteChatsAtomically(ctx, chatIDs, nil)
}

// DeleteChatsAtomically 先 staging 完整聚合目录，再原子提交 Chat 索引和上层聚合事实删除。
func (m *service) DeleteChatsAtomically(
	ctx context.Context,
	chatIDs []string,
	finalize func(context.Context) error,
) error {
	return m.DeleteChatsAtomicallyChecked(ctx, chatIDs, DeletionOptions{}, finalize)
}

// DeleteChatsAtomicallyChecked 在移除任何 Chat 索引或关联事实之前核对事务内的聚合依赖。
func (m *service) DeleteChatsAtomicallyChecked(ctx context.Context, chatIDs []string, options DeletionOptions, finalize func(context.Context) error) error {
	return m.deleteChatsAtomically(ctx, chatIDs, nil, finalize, nil, options)
}

func deletionOptions(options []DeletionOptions) DeletionOptions {
	if len(options) == 0 {
		return DeletionOptions{}
	}
	return options[0]
}

func (options DeletionOptions) commit(ctx context.Context, write func(context.Context) error) error {
	if options.Commit != nil {
		return options.Commit(ctx, write)
	}
	return write(ctx)
}

// readDeletionDependencies 只在短事务外读取原执行日志。已确认的终态可以用于同一执行的提交复核。
func (m *service) readDeletionDependencies(ctx context.Context, chatIDs []string, scope controllers.ChatDeletionScope, check func(context.Context) error) (map[[2]string]bool, error) {
	var executions []controllers.WorkDeletionExecution
	if err := m.queryIndexes.transactionController.Transaction(ctx, func(tx context.Context) error {
		if check != nil {
			if err := check(tx); err != nil {
				return err
			}
		}
		var err error
		executions, err = m.queryIndexes.chatController.LinkedWorkDeletionExecutions(tx, chatIDs, scope)
		return err
	}); err != nil {
		return nil, err
	}
	finished := make(map[[2]string]bool, len(executions))
	for _, ref := range executions {
		key := [2]string{ref.ChatID, ref.ExecutionID}
		if _, found := finished[key]; found {
			continue
		}
		execution, err := m.ReadExecution(ctx, ref.ChatID, ref.ExecutionID)
		if hasStatusErrorCode(err, status_error.ChatNotFound.Code()) || hasStatusErrorCode(err, status_error.ExecutionNotFound.Code()) {
			// 原日志可能已按保留策略清除；只有同一工作输入的终态结算能够证明它已经结束。
			if !ref.Settled {
				return nil, status_error.TeamConversationLinkedWorkActive
			}
			finished[key] = true
			continue
		}
		if err != nil {
			return nil, err
		}
		switch execution.Status {
		case constants.ExecutionStatusCompleted, constants.ExecutionStatusFailed, constants.ExecutionStatusCanceled:
			finished[key] = false
		default:
			return nil, status_error.TeamConversationLinkedWorkActive
		}
	}
	return finished, nil
}

// verifyDeletionDependencies 重新读取数据库依赖，只允许预检已证实终态的外部执行。
func (m *service) verifyDeletionDependencies(tx context.Context, chatIDs []string, scope controllers.ChatDeletionScope, check func(context.Context) error, finished map[[2]string]bool) error {
	if check != nil {
		if err := check(tx); err != nil {
			return err
		}
	}
	executions, err := m.queryIndexes.chatController.LinkedWorkDeletionExecutions(tx, chatIDs, scope)
	if err != nil {
		return err
	}
	for _, ref := range executions {
		requiresSettlement, found := finished[[2]string{ref.ChatID, ref.ExecutionID}]
		if !found || (requiresSettlement && !ref.Settled) {
			return status_error.TeamConversationLinkedWorkActive
		}
	}
	return nil
}

// teamDeletionScope 固定现有日志清单，最终提交只核验准备后新登记的 Chat。
type teamDeletionScope struct {
	// teams 是本次实际被删除的团队标识。
	teams map[string]bool
	// observed 记录已读到归属或已列为删除目标的 Chat。
	observed map[string]bool
}

func (m *service) teamChatOwner(ctx context.Context, chatID string) (string, bool, error) {
	if err := ctx.Err(); err != nil {
		return "", false, chatContextStatus(err)
	}
	records, err := m.logStore.ReadAfter(chatID, 0, 1)
	if hasStatusErrorCode(err, status_error.ChatNotFound.Code()) {
		return "", false, nil
	}
	if err != nil {
		return "", false, err
	}
	var created eventlog.ChatCreatedData
	if len(records) != 1 || records[0].Type != constants.ChatEventTypeCreated || json.Unmarshal(records[0].Data, &created) != nil {
		return "", false, status_error.ChatLogCorrupted
	}
	return created.TeamID, true, nil
}

// planTeamChatDeletion 依据不可变的首个业务事件定位团队 Chat，包括查询投影尚未写入的首发。
func (m *service) planTeamChatDeletion(ctx context.Context, teams, chatIDs []string) ([]string, teamDeletionScope, error) {
	scope := teamDeletionScope{}
	if len(teams) == 0 {
		return chatIDs, scope, nil
	}
	ids, err := m.logStore.ListChatIDs()
	if err != nil {
		return nil, scope, err
	}
	scope.teams = make(map[string]bool, len(teams))
	for _, teamID := range teams {
		scope.teams[teamID] = true
	}
	scope.observed = make(map[string]bool, len(ids))
	for _, chatID := range chatIDs {
		scope.observed[chatID] = true
	}
	chatIDs = slices.Clone(chatIDs)
	for _, chatID := range ids {
		if scope.observed[chatID] {
			continue
		}
		owner, found, err := m.teamChatOwner(ctx, chatID)
		if err != nil {
			return nil, scope, err
		}
		scope.observed[chatID] = found
		if scope.teams[owner] {
			chatIDs = append(chatIDs, chatID)
		}
	}
	return chatIDs, scope, nil
}

func (m *service) verifyTeamChatDeletion(ctx context.Context, scope teamDeletionScope) error {
	for _, chatID := range m.logStore.KnownChatIDs() {
		if scope.observed[chatID] {
			continue
		}
		owner, _, err := m.teamChatOwner(ctx, chatID)
		if err != nil {
			return err
		}
		if scope.teams[owner] {
			return status_error.Conflict
		}
	}
	return nil
}

// IMDeletionResult 标识清理前仍可读取的一项 IM 终态结果。
type IMDeletionResult struct {
	// Execution 是权威回合终态及接纳时冻结的原 IM 关系。
	Execution models.Execution
	// TerminalSequence 是该终态事件在原 Chat 日志中的投递游标。
	TerminalSequence int64
}

// deleteChatsAtomically 在同一组 Chat 排他边界内先执行一次文件准备，再进入可重试的数据库事务。
func (m *service) deleteChatsAtomically(ctx context.Context, chatIDs []string, prepare func() error, finalize func(context.Context) error, retention *retentionDeletion, options DeletionOptions) error {
	chatIDs, teamScope, err := m.planTeamChatDeletion(ctx, options.Scope.TeamIDs, chatIDs)
	if err != nil {
		return err
	}
	if len(teamScope.teams) != 0 {
		boundary := options
		options.Commit = func(ctx context.Context, commit func(context.Context) error) error {
			return boundary.commit(ctx, func(ctx context.Context) error {
				if err := m.verifyTeamChatDeletion(ctx, teamScope); err != nil {
					return err
				}
				return commit(ctx)
			})
		}
	}
	releaseOperation, operationErr := chatstorage.AcquireOperation(m.storage.Root(), chatIDs...)
	if operationErr != nil {
		return operationErr
	}
	defer releaseOperation()
	canonicalChatIDs := uniqueChatIDs(chatIDs)
	linked, err := m.readDeletionDependencies(ctx, canonicalChatIDs, options.Scope, options.Check)
	if err != nil {
		return err
	}
	if retention == nil {
		if m.prepareDelete != nil && options.Commit == nil {
			if err := m.queryIndexes.transactionController.Transaction(ctx, func(tx context.Context) error {
				return m.prepareDelete(tx, canonicalChatIDs)
			}); err != nil {
				return err
			}
		}
		if m.stopExecution != nil && options.Scope.WakerID == "" && !options.PreserveActive {
			for _, chatID := range canonicalChatIDs {
				if err := m.stopExecution(ctx, chatID); err != nil {
					return err
				}
			}
		}
	}
	targets := make([]chatDeletionTarget, 0, len(chatIDs))
	var imAdmissions []models.Execution
	var imResults []IMDeletionResult
	var ordinaryWorkOrigins []models.Chat
	seen := make(map[string]struct{}, len(chatIDs))
	threadTargets := make(map[string]struct{})
	for _, value := range chatIDs {
		chatID := strings.TrimSpace(value)
		if chatID == "" {
			return status_error.BadRequest
		}
		if _, duplicated := seen[chatID]; duplicated {
			continue
		}
		seen[chatID] = struct{}{}
		// 删除前从权威日志恢复冻结工作目录，不能信任可能落后的 SQLite。
		records, state, err := m.loadChatState(chatID)
		if retention != nil {
			if err != nil {
				return err
			}
			if err := m.checkRetention(ctx, retention.candidate, retention.cutoff, state); err != nil {
				return err
			}
		}
		if hasStatusErrorCode(err, status_error.ChatNotFound.Code()) {
			if prepare == nil {
				// 已有待回件的普通会话仍需核对原日志，缺失时保留待回件证据。
				ordinaryWorkOrigins = append(ordinaryWorkOrigins, models.Chat{ID: chatID})
			}
			// 私有文件由稳定 Chat 身份定位；日志缺失不留下附件和派生文件孤儿。
			private, pathErr := m.storage.ChatRoot(chatID)
			if pathErr != nil {
				return pathErr
			}
			if _, statErr := os.Lstat(private); statErr == nil {
				targets = append(targets, chatDeletionTarget{chatID: chatID})
			} else if !os.IsNotExist(statErr) {
				return status_error.ManagedWorkspaceError
			}
			continue
		}
		if err != nil {
			return err
		}
		chat := state.chat
		// Execution Core 必须先完成 durable 终态；Chat 不拥有 Runtime 生命周期。
		if chat.ActiveExecutionID != "" {
			if options.Scope.WakerID != "" {
				if chat.WakerID == options.Scope.WakerID {
					return status_error.WakerHasRunningWork
				}
				return status_error.ChannelHasActiveWork
			}
			return status_error.ChatHasActiveExecution
		}
		if m.preserveIMAdmissions != nil {
			for _, receipt := range state.executions {
				if receipt.IMReplyLinkID != "" && receipt.SubmissionID != "" {
					imAdmissions = append(imAdmissions, *receipt)
				}
			}
		}
		if m.preserveIMResults != nil {
			for _, record := range records {
				switch record.Type {
				case constants.ChatEventTypeExecutionCompleted, constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled:
					receipt := state.executions[record.ExecutionID]
					if receipt.IMReplyLinkID != "" {
						imResults = append(imResults, IMDeletionResult{Execution: *receipt, TerminalSequence: record.Sequence})
					}
				}
			}
		}
		if chat.WorkspaceDirectory == "" {
			return status_error.ChatDirectoryOwnershipInvalid
		}
		if chat.ChatMode == constants.ChatModeCLI {
			// 只清理 Conversations 下的私有文件。真实 cwd 可能已离线且不属于应用。
			targets = append(targets, chatDeletionTarget{chatID: chatID})
			continue
		}
		threadWorkspaceID := strings.TrimSpace(state.threadWorkspaceID)
		if threadWorkspaceID != "" {
			threadWorkspaceDirectory, pathErr := m.storage.TeamWorkspace(threadWorkspaceID)
			if pathErr != nil {
				return pathErr
			}
			leadWorkspace, leadPathErr := m.storage.TeamMemberWorkspace(threadWorkspaceID, chat.WakerID, true)
			memberWorkspace, memberPathErr := m.storage.TeamMemberWorkspace(threadWorkspaceID, chat.WakerID, false)
			if leadPathErr != nil || memberPathErr != nil ||
				(filepath.Clean(chat.WorkspaceDirectory) != filepath.Clean(leadWorkspace) &&
					filepath.Clean(chat.WorkspaceDirectory) != filepath.Clean(memberWorkspace)) {
				return status_error.ChatDirectoryOwnershipInvalid
			}
			if err := workspace.ValidateThreadMemberExecutionWorkspace(
				chat.WorkspaceDirectory,
				threadWorkspaceID,
				chatID,
				chat.WakerID,
			); err != nil {
				logx.Errorf(
					"validate managed thread member workspace deletion failed: chat_id=%s thread_id=%s error=%v",
					chatID,
					threadWorkspaceID,
					err,
				)
				return status_error.ChatDirectoryOwnershipInvalid
			}
			if err := workspace.ValidateThreadExecutionWorkspaceDeletion(
				threadWorkspaceDirectory,
				threadWorkspaceID,
			); err != nil {
				logx.Errorf(
					"validate managed thread workspace deletion failed: thread_id=%s error=%v",
					threadWorkspaceID,
					err,
				)
				return status_error.ChatDirectoryOwnershipInvalid
			}
			threadTargets[threadWorkspaceID] = struct{}{}
			targets = append(targets, chatDeletionTarget{
				chatID:                   chatID,
				wakerID:                  chat.WakerID,
				workspaceDirectory:       chat.WorkspaceDirectory,
				threadWorkspaceID:        threadWorkspaceID,
				threadWorkspaceDirectory: threadWorkspaceDirectory,
			})
			continue
		}
		if prepare == nil && !chat.HiddenFromWakerHistory {
			ordinaryWorkOrigins = append(ordinaryWorkOrigins, chat)
		}
		expectedWorkspace, pathErr := m.storage.AgentWorkspace(chat.WakerID)
		if pathErr != nil {
			return pathErr
		}
		if filepath.Clean(chat.WorkspaceDirectory) == filepath.Clean(expectedWorkspace) {
			if err := workspace.ValidateAgentWorkspaceDeletion(chat.WorkspaceDirectory, chat.WakerID); err != nil {
				return err
			}
		} else {
			owner, err := workspace.ReadExecutionWorkspaceOwner(chat.WorkspaceDirectory)
			if err != nil || owner.Kind != constants.IsolatedExecutionWorkspaceOwnerKind || owner.ChatID != chatID || owner.WakerID != chat.WakerID {
				return status_error.ChatDirectoryOwnershipInvalid
			}
		}
		targets = append(targets, chatDeletionTarget{
			chatID:             chatID,
			wakerID:            chat.WakerID,
			workspaceDirectory: chat.WorkspaceDirectory,
			threadWorkspaceID:  threadWorkspaceID,
		})
	}
	for threadID := range threadTargets {
		registered, err := m.logStore.ListThreadChatIDs(threadID)
		if err != nil {
			return err
		}
		for _, chatID := range registered {
			if _, exists := seen[chatID]; !exists {
				return status_error.BadRequest
			}
		}
	}
	closeThread := m.closeNativeThread
	if retention != nil {
		closeThread = m.closeIdleNativeThread
		// 已装配原生端口时缺少闲置核验能力，不能退回会取消活动回合的强制关闭。
		if closeThread == nil && m.closeNativeThread != nil {
			return status_error.ChatHasActiveExecution
		}
	}
	if closeThread != nil {
		for _, chatID := range canonicalChatIDs {
			if err := closeThread(ctx, chatID); err != nil {
				return err
			}
		}
	}
	// 日志暂存前先补齐 IM 收件与原 Chat 关系，再保存已结案的回复。
	if len(imAdmissions) > 0 {
		if err := m.queryIndexes.transactionController.Transaction(ctx, func(tx context.Context) error {
			return m.preserveIMAdmissions(tx, imAdmissions)
		}); err != nil {
			return err
		}
	}
	if len(imResults) > 0 {
		if err := m.preserveIMResults(ctx, imResults); err != nil {
			return err
		}
	}
	var preserveWorkReports func(context.Context) error
	if m.preserveOrdinaryOriginReports != nil && len(ordinaryWorkOrigins) > 0 {
		var err error
		preserveWorkReports, err = m.preserveOrdinaryOriginReports(ctx, ordinaryWorkOrigins, m.ReadExecutionRecords)
		if err != nil {
			return err
		}
	}
	beforeDelete := func(tx context.Context) error {
		if err := m.verifyDeletionDependencies(tx, canonicalChatIDs, options.Scope, options.Check, linked); err != nil {
			return err
		}
		// 伙伴的团队范围可在原生清理期间变化。只在复核后失败关联的 Workflow。
		if m.prepareDelete != nil && options.Commit != nil {
			if err := m.prepareDelete(tx, canonicalChatIDs); err != nil {
				return err
			}
		}
		if preserveWorkReports != nil {
			return preserveWorkReports(tx)
		}
		return nil
	}
	if len(targets) < len(canonicalChatIDs) {
		if err := m.finishCommittedChatDeletions(ctx, seen); err != nil {
			return err
		}
	}
	if len(targets) == 0 {
		if prepare != nil {
			if err := prepare(); err != nil {
				return err
			}
		}
		if err := options.commit(ctx, func(ctx context.Context) error {
			return m.queryIndexes.deleteChats(ctx, canonicalChatIDs, beforeDelete, finalize, nil)
		}); err != nil {
			return err
		}
		m.logStore.Forget(canonicalChatIDs)
		m.queueReviewDeletion(canonicalChatIDs)
		return m.cancelForksFromDeletedChats(seen)
	}
	// 只为仍存在的子 Chat 补发布标记，避免在清理缺失关联时重新创建日志。
	visible := make(map[string]struct{}, len(targets))
	for _, target := range targets {
		visible[target.chatID] = struct{}{}
	}
	if retention == nil {
		if err := m.sealVisibleForks(ctx, visible); err != nil {
			return err
		}
	}
	aggregates := make([]chatstorage.DeletionTarget, 0, len(threadTargets)+len(targets))
	for threadID := range threadTargets {
		aggregates = append(aggregates, chatstorage.DeletionTarget{
			Kind: chatstorage.AggregateKindTeam, AggregateID: threadID,
		})
	}
	for _, target := range targets {
		aggregates = append(aggregates, chatstorage.DeletionTarget{Kind: chatstorage.AggregateKindChat, AggregateID: target.chatID})
	}
	if prepare != nil {
		if err := prepare(); err != nil {
			return err
		}
	}
	// 团队目标已经包含成员子树；伙伴 prepare 也可能已将整个 Agents 目录 staging。
	// 只追加仍独立存在的当前 Chat 入口，沿同一 manifest 完成提交或回滚。
	for _, target := range targets {
		if target.threadWorkspaceID != "" || target.workspaceDirectory == "" || target.wakerID == "" {
			continue
		}
		directory := filepath.Join(target.workspaceDirectory, constants.ProjectEntriesDirectoryName, target.chatID)
		if _, err := os.Lstat(directory); os.IsNotExist(err) {
			continue
		} else if err != nil {
			return status_error.ManagedWorkspaceError
		}
		if err := workspace.ValidateProjectEntriesDeletion(directory, target.chatID); err != nil {
			return err
		}
		canonicalWorkspace, err := filepath.EvalSymlinks(target.workspaceDirectory)
		if err != nil {
			return status_error.ManagedWorkspaceError
		}
		aggregates = append(aggregates, chatstorage.DeletionTarget{Kind: chatstorage.AggregateKindChatProjectEntries, AggregateID: target.chatID, WakerID: target.wakerID, WorkspaceDirectory: canonicalWorkspace})
	}
	if err := m.deleteAggregatesAtomically(ctx, aggregates, canonicalChatIDs, beforeDelete, finalize, retention, options); err != nil {
		return err
	}
	if retention != nil {
		// 排他门内已经核对双方均无未完成分叉，不需要封存或撤销额外记录。
		return nil
	}
	return m.cancelForksFromDeletedChats(seen)
}

func (m *service) finishCommittedChatDeletions(ctx context.Context, selected map[string]struct{}) error {
	m.deletionMu.Lock()
	defer m.deletionMu.Unlock()
	intents, err := m.deletionIntents.List(ctx)
	if err != nil {
		return err
	}
	for _, intent := range intents {
		if intent.State != "committed" || !slices.ContainsFunc(intent.ChatIDs, func(id string) bool {
			_, ok := selected[id]
			return ok
		}) {
			continue
		}
		if err := m.deletions.CommitPendingChats(intent.ID, intent.ChatIDs); err != nil {
			return err
		}
		if err := m.deletionIntents.Delete(ctx, intent.ID); err != nil {
			return err
		}
	}
	return nil
}

// DeleteProvisionalTeam 回滚未 ready 的 Team 聚合和可能只完成一部分的成员 Chat。
func (m *service) DeleteProvisionalTeam(
	ctx context.Context,
	threadID string,
	provisioningID string,
	chatIDs []string,
) error {
	threadID = strings.TrimSpace(threadID)
	provisioningID = strings.TrimSpace(provisioningID)
	expected := uniqueChatIDs(chatIDs)
	if threadID == "" || provisioningID == "" || len(expected) == 0 {
		return status_error.BadRequest
	}
	if err := m.storage.RollbackTeamProvisioning(provisioningID, threadID); err != nil {
		return err
	}
	teamRoot, err := m.storage.TeamRoot(threadID)
	if err != nil {
		return err
	}
	targets := []chatstorage.DeletionTarget{}
	if _, err := os.Lstat(teamRoot); err == nil {
		if err := workspace.ValidateThreadExecutionWorkspaceDeletion(teamRoot, threadID); err != nil {
			return err
		}
		targets = append(targets, chatstorage.DeletionTarget{Kind: chatstorage.AggregateKindTeam, AggregateID: threadID})
	} else if !errors.Is(err, os.ErrNotExist) {
		return status_error.ManagedWorkspaceError
	}
	expectedSet := make(map[string]struct{}, len(expected))
	for _, chatID := range expected {
		expectedSet[chatID] = struct{}{}
		_, state, err := m.loadChatState(chatID)
		if err != nil && !hasStatusErrorCode(err, status_error.ChatNotFound.Code()) {
			return err
		}
		if err == nil {
			if state.threadWorkspaceID != threadID {
				return status_error.ChatDirectoryOwnershipInvalid
			}
			if state.chat.ActiveExecutionID != "" {
				return status_error.ChatHasActiveExecution
			}
		}
		private, err := m.storage.ChatRoot(chatID)
		if err != nil {
			return err
		}
		if _, err := os.Lstat(private); err == nil {
			targets = append(targets, chatstorage.DeletionTarget{Kind: chatstorage.AggregateKindChat, AggregateID: chatID})
		} else if !errors.Is(err, os.ErrNotExist) {
			return status_error.ManagedWorkspaceError
		}
	}
	if err := m.validateProvisionalTeamLogs(threadID, expectedSet); err != nil {
		return err
	}
	if len(targets) == 0 {
		if err := m.queryIndexes.deleteChats(ctx, expected, nil, nil, nil); err != nil {
			return err
		}
		m.logStore.Forget(expected)
		return nil
	}
	return m.deleteAggregatesAtomically(ctx, targets, expected, nil, nil, nil, DeletionOptions{})
}

// validateProvisionalTeamLogs 拒绝删除计划成员集合以外的任何 Team 日志文件。
func (m *service) validateProvisionalTeamLogs(
	threadID string,
	expected map[string]struct{},
) error {
	ids, err := m.logStore.ListThreadChatIDs(threadID)
	if err != nil {
		return err
	}
	for _, chatID := range ids {
		if _, allowed := expected[chatID]; !allowed {
			return status_error.ChatDirectoryOwnershipInvalid
		}
	}

	return nil
}

// deleteAggregatesAtomically 用统一 deletion intent 提交已经完成归属预检的聚合删除。
func (m *service) deleteAggregatesAtomically(
	ctx context.Context,
	aggregates []chatstorage.DeletionTarget,
	canonicalChatIDs []string,
	preserve func(context.Context) error,
	finalize func(context.Context) error,
	retention *retentionDeletion,
	options DeletionOptions,
) error {
	intentID := util.New()
	staged, err := m.stageChatDeletion(ctx, intentID, aggregates, canonicalChatIDs, retention)
	if err != nil {
		return err
	}
	commitFacts := func(transactionContext context.Context) error {
		if retention != nil && m.prepareDelete != nil {
			if err := m.prepareDelete(transactionContext, canonicalChatIDs); err != nil {
				return err
			}
		}
		if finalize != nil {
			if err := finalize(transactionContext); err != nil {
				return err
			}
		}
		return m.deletionIntents.MarkCommitted(transactionContext, intentID, time.Now().UnixMilli())
	}
	// 文件暂存和回收各自持有协调器锁，取得团队提交锁时不占用文件协调器。
	err = options.commit(ctx, func(ctx context.Context) error {
		return m.queryIndexes.deleteChats(ctx, canonicalChatIDs, preserve, commitFacts, retention)
	})
	m.deletionMu.Lock()
	defer m.deletionMu.Unlock()
	if err != nil {
		if rollbackErr := staged.Rollback(); rollbackErr != nil {
			logx.Errorf("rollback failed chat aggregate deletion failed: error=%v", rollbackErr)
			return rollbackErr
		}
		if refreshErr := m.logStore.RefreshCatalog(); refreshErr != nil {
			return refreshErr
		}
		if cleanupErr := m.deletionIntents.Delete(ctx, intentID); cleanupErr != nil {
			logx.Errorf("cleanup rolled back chat deletion intent failed: intent_id=%s error=%v", intentID, cleanupErr)
		}
		return err
	}
	if retention != nil {
		retention.committed = true
	}
	m.logStore.Forget(canonicalChatIDs)
	m.queueReviewDeletion(canonicalChatIDs)
	if err := staged.Commit(); err != nil {
		return err
	}
	if err := m.deletionIntents.Delete(ctx, intentID); err != nil {
		logx.Errorf("cleanup committed chat deletion intent failed: intent_id=%s error=%v", intentID, err)
	}
	return nil
}

func (m *service) stageChatDeletion(ctx context.Context, intentID string, aggregates []chatstorage.DeletionTarget, chatIDs []string, retention *retentionDeletion) (*chatstorage.StagedDeletion, error) {
	m.deletionMu.Lock()
	defer m.deletionMu.Unlock()
	if retention != nil {
		if err := ctx.Err(); err != nil {
			return nil, err
		}
		// 释放空闲连接可能提交最后一批原生结果，暂存前核验日志版本。
		latest, err := m.logStore.ReadLatestSequence(retention.candidate.ChatID)
		if err != nil {
			return nil, err
		}
		if latest != retention.candidate.Sequence {
			return nil, status_error.ChatLogVersionConflict
		}
		allowed, err := retention.allow(ctx, retention.candidate.ChatID)
		if err != nil {
			return nil, err
		}
		if !allowed {
			return nil, status_error.ChatLogVersionConflict
		}
	}
	if err := m.deletionIntents.CreatePrepared(ctx, models.ChatDeletionIntent{
		ID: intentID, State: "prepared", ChatIDs: chatIDs,
	}); err != nil {
		return nil, err
	}
	staged, err := m.deletions.Stage(intentID, aggregates, chatIDs)
	if err != nil {
		if cleanupErr := m.deletionIntents.Delete(ctx, intentID); cleanupErr != nil {
			logx.Errorf("cleanup unstaged chat deletion intent failed: intent_id=%s error=%v", intentID, cleanupErr)
		}
	}
	return staged, err
}

func uniqueChatIDs(values []string) []string {
	seen := make(map[string]struct{}, len(values))
	result := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, exists := seen[value]; exists {
			continue
		}
		seen[value] = struct{}{}
		result = append(result, value)
	}
	sort.Strings(result)
	return result
}

// DeleteWakerChats 从权威日志枚举伙伴的对话，和级联团队的 Chat 一次取得删除所有权。
func (m *service) DeleteWakerChats(ctx context.Context, wakerID string, relatedChatIDs []string, prepare func([]string) (func() error, error), finalize func(context.Context) error, options ...DeletionOptions) error {
	wakerID = strings.TrimSpace(wakerID)
	if wakerID == "" {
		return status_error.BadRequest
	}
	_, release, err := chatstorage.AcquireWakerDeletion(ctx, m.storage.Root(), wakerID)
	if err != nil {
		return err
	}
	defer release()
	chatIDs, err := m.logStore.ListChatIDs()
	if err != nil {
		logx.Errorf("list chat authority failed: waker_id=%s error=%v", wakerID, err)
		return status_error.ChatLogError
	}
	targetIDs := make([]string, 0)
	for _, chatID := range chatIDs {
		_, state, loadErr := m.loadChatState(chatID)
		if hasStatusErrorCode(loadErr, status_error.ChatNotFound.Code()) {
			// 全局地址登记可能尚未落日志或已被其他删除清理，不阻断伙伴级联删除。
			continue
		}
		if loadErr != nil {
			return loadErr
		}
		if state.chat.WakerID != wakerID {
			continue
		}
		// 团队 Chat 属于不可拆分的历史聚合，由团队删除流程统一管理。
		if state.threadWorkspaceID != "" {
			continue
		}
		if state.chat.ActiveExecutionID != "" {
			return status_error.WakerHasRunningWork
		}
		targetIDs = append(targetIDs, chatID)
	}
	if prepare == nil || finalize == nil {
		return status_error.BadRequest
	}
	var settle func() error
	allTargets := append(targetIDs, relatedChatIDs...)
	boundary := deletionOptions(options)
	boundary.Scope.WakerID = wakerID
	deletionErr := m.deleteChatsAtomically(ctx, allTargets, func() error {
		var err error
		settle, err = prepare(append([]string(nil), targetIDs...))
		return err
	}, finalize, nil, boundary)
	var settleErr error
	if settle != nil {
		settleErr = settle()
	}
	if err := errors.Join(deletionErr, settleErr); err != nil {
		return err
	}
	return m.cancelUnpublishedForksForWaker(wakerID)
}

// CountUserMessages 只统计当前会话实际记录的用户输入，不累计继承消息或平台收件重试。
func (m *service) CountUserMessages(ctx context.Context, chatID string) (int64, error) {
	if err := ctx.Err(); err != nil {
		return 0, chatContextStatus(err)
	}
	return m.logStore.CountUserMessages(chatID)
}
