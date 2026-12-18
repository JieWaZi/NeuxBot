package chat

import (
	"context"
	"encoding/json"
	"errors"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

// readingChanges holds the narrow projection changes prepared against a frozen log tail.
type readingChanges struct {
	// remove 是不再符合公开阅读资格的原消息身份。
	remove []string
	// rows 保存当前合格的公开消息索引行。
	rows []models.ChatReadableMessage
	// inheritedThrough 是新分叉继承的公开前缀。
	inheritedThrough int64
}

var errReadingCheckpointSuperseded = errors.New("reading checkpoint superseded")

// prepareReading reads only message identities affected by the frozen tail.
func (p *queryIndexStore) prepareReading(ctx context.Context, chatID string, tail []eventlog.Record, after, through int64) (readingChanges, error) {
	var changes readingChanges
	if p.reading == nil || len(tail) == 0 {
		return changes, nil
	}
	affected := map[string]bool{}
	for _, row := range tail {
		switch row.Type {
		case constants.ChatEventTypeMessageInherited, constants.ChatEventTypeUserMessageCreated:
			affected[row.MessageID] = true
		case constants.ChatEventTypeAssistantMessage, constants.ChatEventTypeRuntimeEvent, constants.ChatEventTypeExecutionFailed,
			constants.ChatEventTypeExecutionCompleted, constants.ChatEventTypeExecutionCanceled, constants.ChatEventTypeExecutionDelivery:
			id := row.MessageID
			if id == "" {
				id = row.ExecutionID
			}
			affected[id] = true
		default:
			if isNativeCheckpoint(row) {
				affected[row.MessageID] = true
			}
		}
	}
	delete(affected, "")
	for id := range affected {
		if err := ctx.Err(); err != nil {
			return changes, chatContextStatus(err)
		}
		message, err := p.readPublicMessageThrough(ctx, chatID, id, through)
		if errors.Is(err, errReadingCheckpointSuperseded) {
			if after == 0 {
				// 全量重建会替换阅读索引，需要每条原消息都完成投影。
				return changes, status_error.ReadingProjectionIncomplete
			}
			// 后续检查点会重新纳入同一消息，本窗口保留此前已提交的阅读行。
			continue
		}
		if err != nil {
			return changes, err
		}
		if message == nil || !message.Readable {
			changes.remove = append(changes.remove, id)
			continue
		}
		if message.Inherited {
			changes.inheritedThrough = max(changes.inheritedThrough, message.CreatedSequence)
		}
		changes.rows = append(changes.rows, models.ChatReadableMessage{ChatID: chatID, MessageID: id, OrderSequence: message.CreatedSequence, ExecutionID: message.ExecutionID, Kind: messageview.ReadingKind(*message), CreatedAt: message.CreatedAt})
	}
	slices.SortFunc(changes.rows, func(a, b models.ChatReadableMessage) int {
		if a.OrderSequence < b.OrderSequence {
			return -1
		}
		if a.OrderSequence > b.OrderSequence {
			return 1
		}
		return 0
	})
	return changes, nil
}

// readPublicMessageThrough never applies a body newer than the requested projection boundary.
func (p *queryIndexStore) readPublicMessageThrough(ctx context.Context, chatID, messageID string, through int64) (*messageview.Message, error) {
	journal, native := p.logStore.(*conversationJournal)
	var records []eventlog.Record
	var err error
	if native {
		records, err = journal.readMessageFacts(ctx, chatID, messageID)
	} else {
		records, err = p.logStore.ReadMessage(chatID, messageID)
	}
	if err != nil || len(records) < 2 {
		return nil, err
	}
	builder := messageview.NewPublicMessageViewBuilder()
	var stamp int64
	for _, r := range records {
		if r.Sequence > through {
			break
		}
		if _, err := builder.Apply(r); err != nil {
			return nil, err
		}
		stamp = r.RecordedAt
	}
	if native {
		stored, cursor, err := journal.ReadCurrentMessageCheckpointThrough(ctx, chatID, messageID, through)
		if err != nil && !errors.Is(err, status_error.ChatMessageNotFound) {
			return nil, err
		}
		if cursor > through {
			return nil, errReadingCheckpointSuperseded
		}
		if cursor > 0 {
			if err := builder.ReplaceStoredContent(stored, cursor, stamp); err != nil {
				return nil, err
			}
		}
	}
	return builder.PublicMessage(messageID), nil
}

// projectReadableMessages stores derived rows and a missing local cursor inside the Chat transaction.
func (p *queryIndexStore) projectReadableMessages(ctx context.Context, chatID string, changes readingChanges, replace bool, initial *int64) (int64, error) {
	if p.reading == nil {
		return 0, nil
	}
	latest, err := p.reading.Project(ctx, chatID, changes.remove, changes.rows, replace)
	if err != nil {
		return 0, err
	}
	if initial != nil {
		if err := p.reading.EnsureCursor(ctx, constants.LocalReaderID, chatID, *initial); err != nil {
			return 0, err
		}
	}
	return latest, nil
}

// CatchUpReading 由原会话投影负责定向追平。
func (m *service) CatchUpReading(ctx context.Context, chatID string) error {
	var generation uint64
	if m.readingRepair != nil {
		m.readingRepair.mu.Lock()
		generation = m.readingRepair.pending[chatID].generation
		m.readingRepair.mu.Unlock()
	}
	err := m.catchUpReadingProjection(ctx, chatID)
	if m.readingRepair != nil {
		if !m.readingRepair.recordOutcome(m, ctx, chatID, generation, err) && ctx.Err() == nil {
			m.registerReadingFailure(chatID, err)
		}
	}
	return err
}

// PublicReadingMessage 为精确系统提醒定位已提交公开消息。
func (m *service) PublicReadingMessage(ctx context.Context, chatID, messageID string) (*messageview.Message, error) {
	through, err := m.logStore.ReadLatestSequence(chatID)
	if err != nil {
		return nil, err
	}
	message, err := m.queryIndexes.readPublicMessageThrough(ctx, chatID, messageID, through)
	if errors.Is(err, errReadingCheckpointSuperseded) {
		return nil, status_error.ReadingProjectionIncomplete
	}
	return message, err
}

// PublicUserInputs 复用公开消息投影的路径脱敏与私有消息过滤，同一页同一来源只打开一次日志。
// 只返回当前用户亲自提交的输入。授权范围由主会话公开消息上保存的来源和消息标识确定。
func (m *service) PublicUserInputs(ctx context.Context, chatID string, ids []string) (map[string]*messageview.Message, error) {
	rows, err := m.logStore.ReadUserInputFacts(ctx, chatID, ids)
	if err != nil || len(rows) == 0 {
		return nil, err
	}
	builder := messageview.NewPublicMessageViewBuilder()
	for _, row := range rows {
		if _, err := builder.Apply(factRecord(chatID, row)); err != nil {
			return nil, err
		}
	}
	inputs := make(map[string]*messageview.Message, len(rows)-1)
	for _, id := range ids {
		input := builder.PublicMessage(id)
		if input != nil && input.ID == id && input.Role == constants.MessageRoleUser && input.Actor == string(constants.ChannelMessageActorUser) && !input.Inherited {
			inputs[id] = input
		}
	}
	return inputs, nil
}

// settleRecoveredExecution 先交给原领域核对交付，再用本地原生证据结算直接输入。
func (c *recoveryCoordinator) settleRecoveredExecution(ctx context.Context, chat models.Chat) (constants.ChatRecoveryIssue, error) {
	chatID, executionID := chat.ID, chat.ActiveExecutionID
	status := constants.ExecutionStatusCanceled
	kind := constants.ChatEventTypeExecutionCanceled
	data := eventlog.ExecutionFinishedData{Status: status, ExitCode: -1}
	if c.queryIndexes.reading != nil {
		kind = constants.ChatEventTypeExecutionFailed
		data.Status = constants.ExecutionStatusFailed
		data.ErrorCode = status_error.ReadingExecutionInterrupted.Key()
	}
	records, err := c.logStore.ReadMessage(chatID, executionID)
	if err != nil {
		return "", err
	}
	var input eventlog.ExecutionCreatedData
	canRecoverCompletion := true
	var evidenceErr error
	for _, record := range records {
		if record.Type == constants.ChatEventTypeExecutionCreated && record.ExecutionID == executionID {
			if json.Unmarshal(record.Data, &input) != nil {
				return "", status_error.ChatLogCorrupted
			}
		}
		if record.Type != constants.ChatEventTypeExecutionWatchdogStopRequested || record.ExecutionID != executionID {
			continue
		}
		var stop eventlog.WatchdogStopRequestedData
		if json.Unmarshal(record.Data, &stop) != nil {
			return "", status_error.ChatLogCorrupted
		}
		result, err := c.logStore.recoveryNativeOutcome(ctx, chatID, executionID)
		if err != nil {
			evidenceErr = err
			canRecoverCompletion = false
			break
		}
		kind = constants.ChatEventTypeExecutionFailed
		data.Status = constants.ExecutionStatusFailed
		data.ErrorCode = stop.ReasonCode
		data.ErrorMessageSource = constants.ErrorMessageSourceLocalized
		data.ErrorParams = map[string]interface{}{"Confirmed": result != nil && result.Turn.Status == acpmeta.NativeTurnCancelled, "Settled": true}
		// 巡检记录的是请求。只有原生先完成时，才继续走原领域的完成和交付核对。
		canRecoverCompletion = result != nil && result.Turn.Status == acpmeta.NativeTurnCompleted && result.Failure == nil
		break
	}
	recovered := false
	sourceHandled := false
	if canRecoverCompletion && c.recoverSource != nil {
		finished, handled, err := c.recoverSource(ctx, chat, input)
		evidenceErr = err
		sourceHandled = handled
		if err == nil && finished != nil {
			recovered = true
			data = *finished
			kind = constants.ChatEventTypeExecutionCompleted
			if data.Status == constants.ExecutionStatusFailed {
				kind = constants.ChatEventTypeExecutionFailed
			}
		}
	}
	if evidenceErr == nil && canRecoverCompletion && !sourceHandled && input.UserMessageID != "" && input.ParentExecutionID == "" {
		completed, err := c.recoverDirectCompletion(ctx, chat, input)
		evidenceErr = err
		if err == nil && completed {
			recovered = true
			kind = constants.ChatEventTypeExecutionCompleted
			data = eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted}
		}
	}
	if evidenceErr != nil {
		var failure *chatstorage.LogReadError
		if !errors.As(evidenceErr, &failure) || failure.ChatID != "" ||
			!hasStatusErrorCode(failure.Cause, status_error.ChatLogCorrupted.Code()) {
			return "", evidenceErr
		}
		// 公开执行确实接纳。只知原生证据损坏，按原身份记录结果待核对。
		kind = constants.ChatEventTypeExecutionFailed
		data = eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusFailed, ExitCode: -1,
			ErrorCode: status_error.ConversationInputUnconfirmed.Key(), ErrorMessageSource: constants.ErrorMessageSourceLocalized}
	}
	pending := chat.PendingElicitations
	facts := make([]eventlog.AppendInput, 0, len(pending)+1)
	for _, question := range pending {
		facts = append(facts, eventlog.AppendInput{
			Type: constants.ChatEventTypeElicitationResolved, ExecutionID: executionID,
			Data: marshalData(eventlog.ElicitationResolvedData{
				ElicitationID: question.ElicitationID, ToolCallID: question.ToolCallID,
				Result: constants.ElicitationResultInvalidated,
			}),
		})
	}
	// 先关闭未答问题，再以原执行身份提交唯一终态。中途失败时重放会移除已关闭的问题。
	const recoveryBatchSize = 64
	for batch := range slices.Chunk(facts, recoveryBatchSize) {
		if _, err := c.logStore.Append(chatID, batch); err != nil {
			return "", err
		}
	}
	terminal := eventlog.AppendInput{Type: kind, ExecutionID: executionID, Data: marshalData(data)}
	if evidenceErr != nil {
		return constants.ChatRecoveryIssueLogCorruptOrRecoveryFailed, c.logStore.settleCorruptNativeEvidence(ctx, chatID, terminal)
	}
	_, err = c.logStore.Append(chatID, []eventlog.AppendInput{terminal})
	if recovered {
		return "", err
	}
	return constants.ChatRecoveryIssueInterruptedExecutionCanceled, err
}

// recoverDirectCompletion 只结算直接输入的 Chat 终态，原 IM 和调度交付继续读取各自关联。
func (c *recoveryCoordinator) recoverDirectCompletion(ctx context.Context, chat models.Chat, input eventlog.ExecutionCreatedData) (bool, error) {
	// 原接纳冻结的 IM 或自动运行身份允许隐藏和团队所属的直接执行。
	if input.AutomaticRunID == "" && input.IMReplyLinkID == "" && (chat.HiddenFromWakerHistory || chat.TeamID != "") {
		return false, nil
	}
	records, err := c.logStore.ReadMessage(chat.ID, input.UserMessageID)
	if err != nil {
		return false, err
	}
	for _, record := range records {
		if record.Type != constants.ChatEventTypeUserMessageCreated || record.MessageID != input.UserMessageID {
			continue
		}
		var user eventlog.MessageCreatedData
		if json.Unmarshal(record.Data, &user) != nil {
			return false, status_error.ChatLogCorrupted
		}
		actorMatches := user.Actor == "" || user.Actor == "user"
		if input.AutomaticRunID != "" {
			actorMatches = user.Actor == constants.AutomaticTaskActor && input.IMReplyLinkID == ""
		}
		if user.Role != constants.MessageRoleUser || !actorMatches || user.Workflow != nil {
			return false, nil
		}
		completed, err := c.logStore.recoverNativeCompletion(ctx, chat.ID, chat.ActiveExecutionID)
		if errors.Is(err, status_error.ChatLogNativeOutcomePending) {
			return false, nil
		}
		return completed, err
	}
	return false, nil
}

// readProjectionSequence validates the original Chat checkpoint before reading its fixed tail.
func readProjectionSequence(fields map[string]any) (int64, error) {
	switch value := fields["latest_sequence"].(type) {
	case int64:
		return value, nil
	case json.Number:
		return value.Int64()
	default:
		return 0, status_error.ChatLogIndexCorrupted
	}
}
