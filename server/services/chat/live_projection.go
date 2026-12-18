package chat

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// projectStartedMessage 依据已提交的 Chat 状态投影本轮接纳，原生与普通入口共用同一处理。
func (m *service) projectStartedMessage(ctx context.Context, isNew bool, chat models.Chat, after int64) {
	if isNew {
		m.queryIndexes.writeInitialIndexes(ctx, chat)
		return
	}
	m.projectChatUpdate(ctx, chat.ID, after, chat.LatestSequence, map[string]any{
		"last_activity_at":          chat.LastActivityAt,
		"active_execution_id":       chat.ActiveExecutionID,
		"last_execution_started_at": chat.LastExecutionStartedAt,
		"last_runtime_id":           chat.LastRuntimeID,
		"last_account_id":           chat.LastAccountID,
		"last_model":                chat.LastModel,
		"last_reasoning":            chat.LastReasoning,
		"last_fast":                 chat.LastFast,
		"last_context_window":       chat.LastContextWindow,
		"last_permission_level":     chat.LastPermissionLevel,
		"updated_at":                chat.UpdatedAt,
	})
}

// projectChatCursor 只推进本批事件的游标、更新时间与有效工作活动。
func (m *service) projectChatCursor(chatID string, records []eventlog.Record) {
	last := records[len(records)-1]
	fields := map[string]any{"updated_at": last.RecordedAt}
	var activity int64
	for _, record := range records {
		if contributesWorkActivity(record) {
			activity = max(activity, record.RecordedAt)
		}
	}
	if activity > 0 {
		fields["last_activity_at"] = activity
	}
	m.projectChatUpdate(context.Background(), chatID, records[0].Sequence-1, last.Sequence, fields)
}

// projectChatUpdate 只在游标连续时写入本批字段。并发提交或前批尚未投影时，从权威日志补齐到本批末尾。
func (m *service) projectChatUpdate(ctx context.Context, chatID string, after, through int64, fields map[string]any) {
	fields["latest_sequence"] = through
	err := m.queryIndexes.advanceChatReading(ctx, chatID, after, fields, nil)
	if hasStatusErrorCode(err, status_error.Conflict.Code()) {
		err = m.catchUpProjectionThrough(ctx, chatID, through)
	}
	if err != nil {
		m.queryIndexes.reportProjectionFailure(chatID, err)
	}
}

// catchUpLiveProjection 修复当前查询投影并追平权威日志，保留正在运行的执行。
// Runtime 消息与原生提问可以同时提交；晚到的查询投影不能隐藏已持久化的待答请求。
// 本次读取固定日志快照；并发提交推进游标后只补齐剩余事件，不追赶后来追加的日志。
func (m *service) catchUpLiveProjection(ctx context.Context, chatID string) error {
	return m.catchUpProjectionThrough(ctx, chatID, 0)
}

func (m *service) catchUpProjectionThrough(ctx context.Context, chatID string, through int64) error {
	if err := ctx.Err(); err != nil {
		return chatContextStatus(err)
	}
	indexed, err := m.readLiveProjection(ctx, chatID)
	if err != nil {
		return err
	}
	limit := 0
	if through > 0 {
		if through <= indexed.LatestSequence {
			return nil
		}
		limit = int(through - indexed.LatestSequence)
	}
	tail, err := m.eventCommitter.store.ReadAfter(chatID, indexed.LatestSequence, limit)
	if err != nil {
		if hasStatusErrorCode(err, status_error.ChatEventCursorInvalid.Code()) ||
			(indexed.LatestSequence > 0 && hasStatusErrorCode(err, status_error.ChatNotFound.Code())) {
			// 既有物化游标证明这个地址曾拥有日志，不能当作从未物化的预留来源。
			return &chatstorage.LogReadError{ChatID: chatID, Cause: status_error.ChatLogCorrupted}
		}
		return err
	}
	for len(tail) > 0 {
		if err := ctx.Err(); err != nil {
			return chatContextStatus(err)
		}
		projection := currentProjection{chat: indexed}
		if err := applyProjectionTail(&projection, tail); err != nil {
			return err
		}
		fields := chatProjectionFields(projection.chat)
		if m.queryIndexes.reading == nil {
			err = m.queryIndexes.transactionController.Transaction(ctx, func(tx context.Context) error {
				return m.queryIndexes.chatController.AdvanceProjection(tx, chatID, indexed.LatestSequence, fields)
			})
		} else {
			err = m.queryIndexes.advanceChatReading(ctx, chatID, indexed.LatestSequence, fields, tail)
		}
		if err == nil {
			return nil
		}
		if !hasStatusErrorCode(err, status_error.Conflict.Code()) {
			return err
		}
		if err := ctx.Err(); err != nil {
			return chatContextStatus(err)
		}
		indexed, err = m.readLiveProjection(ctx, chatID)
		if err != nil {
			return err
		}
		// CAS 冲突表示旧游标已失效；保留其他提交者的状态，只重放尚未覆盖的快照尾部。
		for len(tail) > 0 && tail[0].Sequence <= indexed.LatestSequence {
			tail = tail[1:]
		}
	}
	return nil
}

// readLiveProjection 从权威前缀修复单条损坏的 Chat 查询行，保留已经提交的阅读投影和正在运行的执行。
func (m *service) readLiveProjection(ctx context.Context, chatID string) (models.Chat, error) {
	for {
		indexed, err := m.queryIndexes.chatController.Get(ctx, chatID)
		if !hasStatusErrorCode(err, status_error.ChatLogIndexCorrupted.Code()) {
			return indexed, err
		}
		through := indexed.LatestSequence
		if through <= 0 {
			return models.Chat{}, err
		}
		records, err := m.logStore.ReadAfter(chatID, 0, int(through))
		if hasStatusErrorCode(err, status_error.ChatNotFound.Code()) || (err == nil && (len(records) == 0 || records[len(records)-1].Sequence != through)) {
			return models.Chat{}, &chatstorage.LogReadError{ChatID: chatID, Cause: status_error.ChatLogCorrupted}
		}
		if err != nil {
			return models.Chat{}, err
		}
		state, err := replayChatState(records)
		if err != nil {
			return models.Chat{}, err
		}
		var current models.Chat
		advanced := false
		err = m.queryIndexes.transactionController.Transaction(ctx, func(tx context.Context) error {
			advanced = false
			var err error
			current, err = m.queryIndexes.chatController.Get(tx, chatID)
			if !hasStatusErrorCode(err, status_error.ChatLogIndexCorrupted.Code()) {
				return err
			}
			// 只替换仍处于该前缀的行，避免覆盖并发推进或重建已删除地址。
			if current.LatestSequence != through {
				advanced = current.LatestSequence > through
				if advanced {
					return nil
				}
				return err
			}
			state.chat.LatestReadableSequence = current.LatestReadableSequence
			if err := m.queryIndexes.chatController.ReplaceProjection(tx, state.chat); err != nil {
				return err
			}
			current = state.chat
			return nil
		})
		if err != nil || !advanced {
			return current, err
		}
	}
}

func chatProjectionFields(current models.Chat) map[string]any {
	return map[string]any{
		"title": current.Title, "active_execution_id": current.ActiveExecutionID,
		"last_account_id": current.LastAccountID, "last_runtime_id": current.LastRuntimeID,
		"last_model": current.LastModel, "last_reasoning": current.LastReasoning, "last_fast": current.LastFast,
		"last_context_window": current.LastContextWindow, "last_permission_level": current.LastPermissionLevel,
		"waiting_approval": current.WaitingApproval, "pending_approvals": string(marshalData(current.PendingApprovals)),
		"waiting_elicitation": current.WaitingElicitation, "pending_elicitations": string(marshalData(current.PendingElicitations)),
		"retention_protected": current.RetentionProtected, "last_activity_at": current.LastActivityAt,
		"latest_sequence": current.LatestSequence, "updated_at": current.UpdatedAt,
		"last_execution_started_at":   current.LastExecutionStartedAt,
		"last_ended_execution_id":     current.LastEndedExecutionID,
		"last_ended_execution_status": current.LastEndedExecutionStatus,
		"last_ended_execution_at":     current.LastEndedExecutionAt,
	}
}
