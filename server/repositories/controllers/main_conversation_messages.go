package controllers

import (
	"cmp"
	"context"
	"math"
	"slices"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Message 按会话与消息双重定位，跨会话的引用不可见。
func (c *MainConversationController) Message(ctx context.Context, convID, msgID string) (models.MainConversationMessage, error) {
	row, found, err := c.FindMessage(ctx, convID, msgID)
	if err == nil && !found {
		err = status_error.ChatMessageNotFound
	}
	return row, err
}

// VisibleMessageContent 按字节读取可见消息的有限正文，保留 UTF-8 边界判断所需的字节。
func (c *MainConversationController) VisibleMessageContent(ctx context.Context, convID, messageID string, offset, limit int) (string, error) {
	if offset < 0 || offset == math.MaxInt || limit < 1 {
		return "", status_error.AgentInputInvalid
	}
	var row struct {
		// Content 是从请求字节位置读取的原正文片段。
		Content string
		// Size 是完整正文的 UTF-8 字节数。
		Size int
	}
	result := mainToolMessages(controllerDB(ctx, c.db).Model(&models.MainConversationMessage{})).
		Select("CASE WHEN "+models.MainConversationDispatchAssignmentPredicate+" THEN '' ELSE CAST(substr(CAST(content AS BLOB), ?, ?) AS TEXT) END AS content, "+
			"CASE WHEN "+models.MainConversationDispatchAssignmentPredicate+" THEN 0 ELSE length(CAST(content AS BLOB)) END AS size", offset+1, limit).
		Where("conversation_id = ? AND id = ? AND removed_at = 0 AND admission_pending = 0", convID, messageID).Limit(1).Find(&row)
	if result.Error != nil {
		return "", databaseError("public_message_content", messageID, result.Error)
	}
	if result.RowsAffected == 0 {
		return "", status_error.ChatMessageNotFound
	}
	if offset > row.Size {
		return "", status_error.AgentInputInvalid
	}
	return row.Content, nil
}

// FindMessage 使用原公开消息身份查找已有正文，区分尚未发布和查询失败。
func (c *MainConversationController) FindMessage(ctx context.Context, convID, msgID string) (models.MainConversationMessage, bool, error) {
	var row models.MainConversationMessage
	if err := controllerDB(ctx, c.db).Where("id = ? AND conversation_id = ?", msgID, convID).Limit(1).Find(&row).Error; err != nil {
		return row, false, databaseError("find_main_message", msgID, err)
	}
	return row, row.ID != "", nil
}

// FindWorkflowInput 依据已绑定的对话与实际执行定位唯一的原交办。
func (c *MainConversationController) FindWorkflowInput(ctx context.Context, conversationID, chatID, executionID string) (models.MainConversationMessage, error) {
	var row models.MainConversationMessage
	err := controllerDB(ctx, c.db).
		Where("source_execution_id = ? AND source_chat_id = ? AND conversation_id = ?", executionID, chatID, conversationID).
		Where("role = ? OR ("+models.MainConversationDispatchAssignmentPredicate+")", constants.MessageRoleUser).
		Order("sequence ASC").Limit(1).Find(&row).Error
	if err != nil {
		return row, databaseError("find_workflow_origin_input", executionID, err)
	}
	if row.ID == "" {
		return row, status_error.ChatReplyTargetUnavailable
	}
	return row, nil
}

// Append 在事务内保存发言或返回原发言；同键不得改变来源、引用或正文。
func (c *MainConversationController) Append(ctx context.Context, msg models.MainConversationMessage, kind, id string) (models.MainConversationMessage, bool, error) {
	if msg.ID == "" {
		return models.MainConversationMessage{}, false, status_error.BadRequest
	}
	db := controllerDB(ctx, c.db)
	// 当前事务读取会话最后位置。并发写者由业务事务的 SQLite busy 重试重新取位。
	var last models.MainConversationMessage
	if err := mainMessageTail(db, msg.ConversationID).Find(&last).Error; err != nil {
		return models.MainConversationMessage{}, false, databaseError("main_message_position", msg.ConversationID, err)
	}
	msg.Sequence = last.Sequence + 1
	return c.insertMessage(ctx, db, msg, kind, id)
}

func mainMessageTail(db *gorm.DB, conversationID string) *gorm.DB {
	return db.Model(&models.MainConversationMessage{}).Select("sequence").Where("conversation_id = ?", conversationID).Order("sequence DESC").Limit(1)
}

// AppendPartnerReply 直接按发件位置取会话尾序号。用户已清空这条发件记录时只保留收件方本地结果。
func (c *MainConversationController) AppendPartnerReply(ctx context.Context, senderID string, reply models.MainConversationMessage) error {
	db := controllerDB(ctx, c.db)
	var last models.MainConversationMessage
	position := db.Select("(?) AS sequence", mainMessageTail(db, reply.ConversationID)).
		Where("id = ? AND conversation_id = ? AND partner_waker_id = ? AND removed_at = 0", reply.ReplyToMessageID, reply.ConversationID, reply.SourceWakerID).
		Limit(1).Find(&last)
	if position.Error != nil {
		return databaseError("partner_reply_position", reply.ConversationID, position.Error)
	}
	if position.RowsAffected == 0 {
		return nil
	}
	reply.Sequence = last.Sequence + 1
	_, _, err := c.insertMessage(ctx, db, reply, "waker", senderID)
	return err
}

func (c *MainConversationController) insertMessage(ctx context.Context, db *gorm.DB, msg models.MainConversationMessage, kind, id string) (models.MainConversationMessage, bool, error) {
	res := db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "id"}}, DoNothing: true}).Create(&msg)
	if res.Error != nil {
		return models.MainConversationMessage{}, false, databaseError("append_main_message", msg.ConversationID, res.Error)
	}
	if res.RowsAffected != 0 {
		if !msg.AdmissionPending {
			if kind == "team" && !msg.DefaultConversation && !msg.IsDispatchAssignment() {
				if err := touchTeamConversation(db, msg); err != nil {
					return msg, false, err
				}
			}
			publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource(kind, id))
			if !msg.IsReadablePublication() && !isDefaultConversationInput(msg) && msg.Role != constants.MainConversationContextResetRole {
				c.publishReadingAttention(ctx, msg.ConversationID, kind, id)
			}
		}
		if msg.IsReadablePublication() {
			c.publishReadableMessage(ctx, msg, kind, id)
		}
		return msg, false, nil
	}
	prev, found, err := c.FindAppendReceipt(ctx, msg, false)
	if err != nil {
		return models.MainConversationMessage{}, false, err
	}
	if !found {
		return models.MainConversationMessage{}, false, status_error.CreateRequestConflict
	}
	return prev, true, nil
}

func (c *MainConversationController) publishReadableMessage(ctx context.Context, msg models.MainConversationMessage, kind, id string) {
	ref := models.WorkRef{Kind: constants.WorkOwnerKindMainConversation, ID: msg.ConversationID}
	publishCommittedChange(ctx, c.db, "reading", eventsResource(string(ref.Kind), ref.ID))
	c.publishReadingAttention(ctx, ref.ID, kind, id)
	publishWorkLive(ctx, c.db, models.WorkBoardLiveEvent{
		Operation: constants.WorkLiveOperationPublished,
		Work:      ref,
		MessageID: msg.ID,
	})
}

// FindAppendReceipt 核对重投的原始请求，并返回首次提交的发言。
func (c *MainConversationController) FindAppendReceipt(ctx context.Context, msg models.MainConversationMessage, implicitReply bool) (models.MainConversationMessage, bool, error) {
	prev, found, err := c.FindMessage(ctx, msg.ConversationID, msg.ID)
	if err != nil || !found {
		return prev, found, err
	}
	isDispatchAcknowledgment := prev.SourceExecutionID != "" && prev.ID == models.MainConversationDispatchAcknowledgmentID(prev.ConversationID, prev.SourceChatID, prev.SourceExecutionID)
	// 发件和来信由调用方指定对端。答复的回址由宿主在首次发布时解析，重试复用原回执。
	checkAddress := msg.Role == constants.MainConversationPartnerSentRole || msg.Role == string(constants.MessageRoleUser)
	if prev.Content != msg.Content || prev.Role != msg.Role ||
		(prev.Role == string(constants.MessageRoleUser) && prev.DefaultConversation != msg.DefaultConversation) ||
		(prev.MemberWakerID != "" && prev.MemberWakerID != msg.MemberWakerID) ||
		prev.PartnerMessageID != msg.PartnerMessageID || prev.PartnerWakerID != msg.PartnerWakerID || (checkAddress && prev.PartnerConversationID != msg.PartnerConversationID) ||
		prev.SourceWakerID != msg.SourceWakerID || prev.SourceChatID != msg.SourceChatID || prev.SourceMessageID != msg.SourceMessageID || prev.SourceReadOnly != msg.SourceReadOnly ||
		(prev.SourceExecutionID != "" && prev.SourceExecutionID != msg.SourceExecutionID) || (!implicitReply && prev.ReplyToMessageID != msg.ReplyToMessageID) || prev.RequestedQuote() != msg.RequestedQuote() ||
		prev.ClarificationQuestionID != msg.ClarificationQuestionID || prev.RouterClarificationOriginID != msg.RouterClarificationOriginID ||
		!sameOptionalValue(prev.OriginalWork, msg.OriginalWork) || !sameOptionalValue(prev.WorkflowRun, msg.WorkflowRun) ||
		!slices.Equal(prev.AutomaticTaskReceipts, msg.AutomaticTaskReceipts) ||
		(!isDispatchAcknowledgment && prev.ProgressOnly != msg.ProgressOnly) || prev.RequestedDirectory != msg.RequestedDirectory || prev.InputDigest != msg.InputDigest {
		return models.MainConversationMessage{}, false, status_error.CreateRequestConflict
	}
	return prev, true, nil
}

// HasVisibleMessageAfter 判断指定位置之后是否已有一条可见发言。
func (c *MainConversationController) HasVisibleMessageAfter(ctx context.Context, conversationID string, sequence int64) (bool, error) {
	db := controllerDB(ctx, c.db)
	visible := mainTimelineMessages(db.Model(&models.MainConversationMessage{}).Select("1")).
		Where("conversation_id = ? AND sequence > ? AND removed_at = 0 AND admission_pending = ?", conversationID, sequence, false)
	var later bool
	if err := db.Raw("SELECT EXISTS (?)", visible).Scan(&later).Error; err != nil {
		return false, databaseError("check_later_main_messages", conversationID, err)
	}
	return later, nil
}

// DispatchAssignments 读取已加载用户原话关联的内部派工标识，用于定位工单活动。
func (c *MainConversationController) DispatchAssignments(ctx context.Context, conversationID string, inputs []string) ([]models.MainConversationMessage, error) {
	var rows []models.MainConversationMessage
	err := controllerDB(ctx, c.db).Select("id", "reply_to_message_id").
		Where("conversation_id = ? AND reply_to_message_id IN ? AND "+models.MainConversationDispatchAssignmentPredicate, conversationID, inputs).
		Find(&rows).Error
	if err != nil {
		return nil, databaseError("main_dispatch_assignment_anchors", conversationID, err)
	}
	return rows, nil
}

// FindPublishedBody 查找当前执行已交付的同一正文，优先使用可交付的结果，其次使用同一工单的进度报告。
func (c *MainConversationController) FindPublishedBody(ctx context.Context, convID, chatID, executionID, content string) (models.MainConversationMessage, error) {
	// 与报告的 strings.TrimSpace 采用同一组空白，同时保留原气泡的 Markdown。
	const whitespace = " \t\n\v\f\r\u0085\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000"
	var row models.MainConversationMessage
	err := mainPublicationQuery(controllerDB(ctx, c.db), convID, chatID, executionID).
		Where("id <> ?", models.MainConversationDispatchAcknowledgmentID(convID, chatID, executionID)).
		Where("removed_at = 0 AND trim(content, ?) = ?", whitespace, strings.TrimSpace(content)).
		Where(`progress_only = 0 OR EXISTS (SELECT 1 FROM work_ticket_reports AS report
			WHERE report.execution_id = ? AND report.status = ? AND report.message_id = main_conversation_messages.id)`,
			executionID, constants.WorkTicketStatusActive).
		Order("progress_only ASC, sequence ASC").Limit(1).Find(&row).Error
	if err != nil {
		return row, databaseError("find_main_published_body", executionID, err)
	}
	return row, nil
}

// ConfirmWorkReportPublication 将新证实的同一份工单交付保留在原发言位置，并刷新关注状态。
func (c *MainConversationController) ConfirmWorkReportPublication(ctx context.Context, message models.MainConversationMessage, kind, id string) (models.MainConversationMessage, error) {
	result := controllerDB(ctx, c.db).Model(&models.MainConversationMessage{}).
		Where("id = ? AND conversation_id = ? AND source_chat_id = ? AND source_execution_id = ? AND progress_only = 1 AND "+mainPublicAnswer,
			message.ID, message.ConversationID, message.SourceChatID, message.SourceExecutionID).
		Updates(map[string]any{"progress_only": false, "partner_conversation_id": message.PartnerConversationID})
	if result.Error != nil {
		return message, databaseError("confirm_work_report_publication", message.ID, result.Error)
	}
	if result.RowsAffected != 1 {
		return message, status_error.WorkTicketAttemptUnavailable
	}
	message.ProgressOnly = false
	publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource(kind, id))
	if message.IsReadablePublication() {
		c.publishReadableMessage(ctx, message, kind, id)
	}
	return message, nil
}

func mainPublicationQuery(db *gorm.DB, convID, chatID, executionID string) *gorm.DB {
	return db.Where("conversation_id = ? AND source_chat_id = ? AND source_execution_id = ? AND role = ? AND admission_pending = 0",
		convID, chatID, executionID, constants.MessageRoleAssistant)
}

// HasAutomaticTaskReceipt 只核对原执行是否已提交定时任务回执。
func (c *MainConversationController) HasAutomaticTaskReceipt(ctx context.Context, conversationID, chatID, executionID string) (bool, error) {
	var row models.MainConversationMessage
	result := mainPublicationQuery(controllerDB(ctx, c.db), conversationID, chatID, executionID).
		Select("id").Where("automatic_task_receipts IS NOT NULL").Limit(1).Find(&row)
	if result.Error != nil {
		return false, databaseError("find_automatic_task_receipt", executionID, result.Error)
	}
	return row.ID != "", nil
}

// mainDispatchReceipt 以交办标识查唯一队列记录，校验原输入和实际来源。已排队不代表 Worker 已启动。
func mainDispatchReceipt(db *gorm.DB) *gorm.DB {
	return db.Model(&models.MainConversationInput{}).Select("1").
		Where("public_message_id = main_conversation_messages.id AND conversation_id = main_conversation_messages.conversation_id").
		Where("work_chat_id = main_conversation_messages.source_chat_id AND execution_id = main_conversation_messages.source_execution_id").
		Where("public_reply_id = main_conversation_messages.reply_to_message_id AND history_removed = 0").
		Where("status IN ?", []constants.MainConversationInputStatus{
			constants.MainConversationInputQueued, constants.MainConversationInputDispatching, constants.MainConversationInputAccepted,
		})
}

// mainInputResponses 先按本轮输入的回址找记录，再核对是哪一种交付。origin 由 mainPublicExecutionInputs 限定。
func mainInputResponses(db, condition *gorm.DB) *gorm.DB {
	return db.Table("main_conversation_messages INDEXED BY idx_main_conversation_messages_reply_to_message_id").Select("1").
		Where("reply_to_message_id = origin.id AND conversation_id = origin.conversation_id AND admission_pending = 0").
		Where(condition)
}

func workerDispatchCondition(db *gorm.DB) *gorm.DB {
	return db.Where("("+models.MainConversationDispatchAssignmentPredicate+" AND EXISTS (?))", mainDispatchReceipt(db))
}

// dispatchResponseCondition 伙伴发信和本地澄清可结算原话。旧版本的本地澄清没有送达发件伙伴。
func dispatchResponseCondition(db *gorm.DB) *gorm.DB {
	return workerDispatchCondition(db).
		Or("role = ? AND source_chat_id = origin.source_chat_id AND source_execution_id = origin.source_execution_id", constants.MainConversationPartnerSentRole).
		Or("role = ? AND origin.partner_waker_id = '' AND source_chat_id = '' AND router_clarification_origin_id = reply_to_message_id", constants.MessageRoleAssistant)
}

func hasInputResponse(db *gorm.DB, conversationID, chatID, executionID string, condition *gorm.DB) (bool, error) {
	var row models.MainConversationMessage
	err := mainPublicExecutionInputs(db, conversationID, chatID, executionID).
		Select("id").Where("EXISTS (?)", mainInputResponses(db, condition)).Limit(1).Find(&row).Error
	if err != nil {
		return false, databaseError("find_main_dispatch_response", executionID, err)
	}
	return row.ID != "", nil
}

// HasWorkerDispatch 只有已提交的交办和队列回执才能限制默认会话后续发言。
func (c *MainConversationController) HasWorkerDispatch(ctx context.Context, conversationID, chatID, executionID string) (bool, error) {
	db := controllerDB(ctx, c.db)
	return hasInputResponse(db, conversationID, chatID, executionID, workerDispatchCondition(db))
}

// HasDispatchResponse 核对本轮是否需要按每条公开输入分别结算。
func (c *MainConversationController) HasDispatchResponse(ctx context.Context, conversationID, chatID, executionID string) (bool, error) {
	db := controllerDB(ctx, c.db)
	return hasInputResponse(db, conversationID, chatID, executionID, dispatchResponseCondition(db))
}

// DefaultReplyTarget 为未指定原话的首次发言查找唯一回址，先答后派时只绑定本轮。
func (c *MainConversationController) DefaultReplyTarget(ctx context.Context, msg models.MainConversationMessage) (string, error) {
	var extra models.MainConversationMessage
	err := mainPublicExecutionInputs(controllerDB(ctx, c.db), msg.ConversationID, msg.SourceChatID, msg.SourceExecutionID).
		Select("id").Where("id <> ?", msg.ReplyToMessageID).Limit(1).Find(&extra).Error
	if err != nil {
		return "", databaseError("find_additional_public_input", msg.SourceExecutionID, err)
	}
	if extra.ID == "" {
		return msg.ReplyToMessageID, nil
	}
	pending, err := c.pendingDispatchInputs(ctx, msg.ConversationID, msg.SourceChatID, msg.SourceExecutionID)
	if err != nil || len(pending) != 1 {
		return "", err
	}
	return pending[0].ID, nil
}

// UndeliveredDispatchInput 结算派工回合。未指定引用的同轮直答只能覆盖唯一剩余的公开输入。
func (c *MainConversationController) UndeliveredDispatchInput(ctx context.Context, conversationID, chatID, executionID string) (string, error) {
	pending, err := c.pendingDispatchInputs(ctx, conversationID, chatID, executionID)
	if err != nil || len(pending) == 0 {
		return "", err
	}
	if len(pending) == 1 {
		var answers []models.MainConversationMessage
		db := controllerDB(ctx, c.db).Table("main_conversation_messages INDEXED BY idx_main_conversation_messages_source_execution_id")
		err = mainPublicationQuery(db, conversationID, chatID, executionID).
			Select("id").Where("sequence > ? AND reply_to_message_id = '' AND progress_only = 0 AND default_conversation = 0", pending[0].Sequence).
			Where("source_read_only = 0 AND automatic_task_receipts IS NULL AND workflow_run IS NULL").
			Limit(2).Find(&answers).Error
		if err != nil {
			return "", databaseError("find_main_turn_answer", executionID, err)
		}
		if len(answers) == 1 {
			return "", nil
		}
	}
	return pending[0].ID, nil
}

// pendingDispatchInputs 最多读取两条未澄清、未派工且没有明确答复的公开输入，以判断回址是否唯一。
func (c *MainConversationController) pendingDispatchInputs(ctx context.Context, conversationID, chatID, executionID string) ([]models.MainConversationMessage, error) {
	db := controllerDB(ctx, c.db)
	covered := dispatchResponseCondition(db).
		Or("role = ? AND source_chat_id = origin.source_chat_id AND source_execution_id = origin.source_execution_id AND progress_only = 0", constants.MessageRoleAssistant)
	var rows []models.MainConversationMessage
	err := mainPublicExecutionInputs(db, conversationID, chatID, executionID).
		Select("id", "sequence").Where("NOT EXISTS (?)", mainInputResponses(db, covered)).Order("sequence DESC").Limit(2).Find(&rows).Error
	if err != nil {
		return nil, databaseError("find_undelivered_main_dispatch_input", executionID, err)
	}
	return rows, nil
}

// PublicExecutionInputs 最多读取两条本轮公开输入，用于判断派工是否必须指定原消息。
func (c *MainConversationController) PublicExecutionInputs(ctx context.Context, conversationID, chatID, executionID string) ([]models.MainConversationMessage, error) {
	var rows []models.MainConversationMessage
	err := mainPublicExecutionInputs(controllerDB(ctx, c.db), conversationID, chatID, executionID).Limit(2).Find(&rows).Error
	if err != nil {
		return nil, databaseError("read_dispatch_public_inputs", executionID, err)
	}
	return rows, nil
}

func mainPublicExecutionInputs(db *gorm.DB, conversationID, chatID, executionID string) *gorm.DB {
	return db.Table("main_conversation_messages AS origin INDEXED BY idx_main_conversation_messages_source_execution_id").
		Where("conversation_id = ? AND source_chat_id = ? AND source_execution_id = ? AND role = ? AND default_conversation = 0 AND admission_pending = 0",
			conversationID, chatID, executionID, constants.MessageRoleUser)
}

func sameOptionalValue[T comparable](a, b *T) bool {
	if a == nil || b == nil {
		return a == b
	}
	return *a == *b
}

// RemoveMessage 在调用方事务内移除公开时间线上的一条消息，同时保留原执行及收据。
func (c *MainConversationController) RemoveMessage(ctx context.Context, conversation models.MainConversation, messageID string) error {
	row, err := c.Message(ctx, conversation.ID, messageID)
	if err != nil || row.RemovedAt != 0 {
		return err
	}
	if row.AdmissionPending || row.Role == constants.MainConversationContextResetRole {
		return status_error.ChatMessageNotFound
	}
	result := controllerDB(ctx, c.db).Model(&models.MainConversationMessage{}).
		Where("id = ? AND conversation_id = ? AND removed_at = 0", messageID, conversation.ID).
		Update("removed_at", time.Now().UnixMilli())
	if result.Error != nil {
		return databaseError("remove_main_message", messageID, result.Error)
	}
	if result.RowsAffected == 0 {
		return nil
	}
	publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource(conversation.SubjectType, conversation.SubjectID))
	if row.IsReadablePublication() {
		publishCommittedChange(ctx, c.db, "reading", eventsResource(string(constants.WorkOwnerKindMainConversation), conversation.ID))
	}
	if !isDefaultConversationInput(row) {
		c.publishReadingAttention(ctx, conversation.ID, conversation.SubjectType, conversation.SubjectID)
	}
	return nil
}

// ConfirmUserAdmission 使用预留回执确认公开交办。只有把待确认改为已确认的写者才能发送事件。
func (c *MainConversationController) ConfirmUserAdmission(ctx context.Context, pending models.MainConversationMessage, kind, id string) (row models.MainConversationMessage, err error) {
	if !pending.AdmissionPending {
		return pending, nil
	}
	if pending.Role != string(constants.MessageRoleUser) {
		return pending, status_error.BadRequest
	}
	err = c.transaction.Transaction(ctx, func(tx context.Context) error {
		row = pending
		db := controllerDB(tx, c.db)
		// 公开顺序只在确认时决定。已有更新的可见消息时，把延迟接纳的交办放到最新一页。
		later, err := c.HasVisibleMessageAfter(tx, row.ConversationID, row.Sequence)
		if err != nil {
			return err
		}
		if later {
			var last models.MainConversationMessage
			if err := db.Select("sequence").Where("conversation_id = ?", row.ConversationID).Order("sequence DESC").Limit(1).Find(&last).Error; err != nil {
				return databaseError("read_main_admission_position", row.ConversationID, err)
			}
			row.Sequence = last.Sequence + 1
		}
		result := db.Model(&models.MainConversationMessage{}).
			Where("id = ? AND conversation_id = ? AND admission_pending = 1", row.ID, row.ConversationID).
			Updates(map[string]any{"admission_pending": false, "sequence": row.Sequence})
		if result.Error != nil {
			return databaseError("confirm_main_admission", row.ID, result.Error)
		}
		if result.RowsAffected == 0 {
			// 回复和重启恢复可以先于原调用完成，重放只取首次确认的位置。
			row, err = c.Message(tx, pending.ConversationID, pending.ID)
			return err
		}
		row.AdmissionPending = false
		if kind == "team" && !row.DefaultConversation {
			if err := touchTeamConversation(db, row); err != nil {
				return err
			}
		}
		publishCommittedChange(tx, c.db, constants.MainConversationEventTopic, eventsResource(kind, id))
		if !row.DefaultConversation {
			c.publishReadingAttention(tx, row.ConversationID, kind, id)
		}
		return nil
	})
	return row, err
}

// PendingUserAdmissions 有界读取仍需核对来源日志的交办。
func (c *MainConversationController) PendingUserAdmissions(ctx context.Context, conversationID, after string, limit int) ([]models.MainConversationMessage, error) {
	var rows []models.MainConversationMessage
	query := controllerDB(ctx, c.db).Select("id", "conversation_id", "source_chat_id", "source_execution_id", "admission_pending", "admission_submission_id",
		"role", "sequence", "default_conversation", "created_at", "content").
		Where("admission_pending = 1 AND removed_at = 0 AND id > ?", after)
	if conversationID != "" {
		// 前台只补齐当前主体已活动或刚结算的工作。启动恢复核对全部未确认记录。
		query = query.Where("conversation_id = ? AND EXISTS (SELECT 1 FROM chats WHERE chats.id = main_conversation_messages.source_chat_id AND "+
			"(chats.active_execution_id = main_conversation_messages.source_execution_id OR chats.last_ended_execution_id = main_conversation_messages.source_execution_id))", conversationID)
	}
	if err := query.Order("id").Limit(limit).Find(&rows).Error; err != nil {
		return nil, databaseError("list_pending_main_admissions", conversationID, err)
	}
	return rows, nil
}

// Messages 从最近窗口向前分页，结果按序号从小到大展示。
func (c *MainConversationController) Messages(ctx context.Context, id string, before int64, limit int) ([]models.MainConversationMessage, bool, error) {
	return c.messages(ctx, id, before, limit, false, 0)
}

// ToolMessages 只装载公共工具呈现的字段和有界的 UTF-8 正文前缀。
func (c *MainConversationController) ToolMessages(ctx context.Context, id string, before int64, limit, contentBytes int) ([]models.MainConversationMessage, bool, error) {
	return c.messages(ctx, id, before, limit, false, contentBytes)
}

// QuestionInputAnchors 找到当前会话中允许公开相应执行的原交办。
func (c *MainConversationController) QuestionInputAnchors(ctx context.Context, conversationID string, executions []string, defaultConversation bool) ([]models.MainConversationMessage, error) {
	var anchors []models.MainConversationMessage
	for batch := range slices.Chunk(executions, 100) {
		var rows []models.MainConversationMessage
		if err := controllerDB(ctx, c.db).Select("id", "conversation_id", "role", "source_chat_id", "source_execution_id").
			Where("conversation_id = ? AND default_conversation = ? AND removed_at = 0 AND admission_pending = 0", conversationID, defaultConversation).
			Where("role = ? OR ("+models.MainConversationDispatchAssignmentPredicate+")", constants.MessageRoleUser).
			Where("source_execution_id IN ? OR (source_execution_id = '' AND id IN ?)", batch, batch).
			Order("sequence ASC").Find(&rows).Error; err != nil {
			return nil, databaseError("read_main_question_inputs", conversationID, err)
		}
		anchors = append(anchors, rows...)
	}
	return anchors, nil
}

// DefaultMessages 读取默认会话的发言及已公开的 Router 问答。
func (c *MainConversationController) DefaultMessages(ctx context.Context, id string, before int64, limit int) ([]models.MainConversationMessage, bool, error) {
	return c.messages(ctx, id, before, limit, true, 0)
}

// MainConversationMessageWindow 是同一时间线中有界、有序的消息页。
type MainConversationMessageWindow struct {
	// Messages 按稳定序号从旧到新排列。
	Messages []models.MainConversationMessage
	// HasMore 表示本页之前还有可见消息。
	HasMore bool
	// HasNewer 表示本页之后还有可见消息。
	HasNewer bool
}

// MessagesAround 在同一快照中读取可见目标及其两侧的相邻消息。
func (c *MainConversationController) MessagesAround(ctx context.Context, id, messageID string, limit int, defaultConversation bool) (MainConversationMessageWindow, error) {
	page := MainConversationMessageWindow{}
	db := controllerDB(ctx, c.db)
	var target models.MainConversationMessage
	at := mainConversationMessagesQuery(db, id, defaultConversation, false).
		Select("sequence").Where("id = ?", messageID).Limit(1).Find(&target)
	if at.Error != nil {
		return page, databaseError("locate_main_conversation_message", id, at.Error)
	}
	if at.RowsAffected == 0 {
		return page, nil
	}
	older, hasMore, err := c.messages(ctx, id, target.Sequence, limit/2, defaultConversation, 0)
	if err != nil {
		return page, err
	}
	newer, hasNewer, err := readMainConversationMessages(
		mainConversationMessagesQuery(db, id, defaultConversation, false).Where("sequence >= ?", target.Sequence),
		limit-len(older), true,
	)
	if err != nil {
		return page, databaseError("read_main_conversation_message_window", id, err)
	}
	if remaining := limit - len(older) - len(newer); remaining > 0 && hasMore {
		// 接近最新边界时把未用的窗口位置留给更早的相邻消息。
		extra, more, err := c.messages(ctx, id, older[0].Sequence, remaining, defaultConversation, 0)
		if err != nil {
			return page, err
		}
		older, hasMore = append(extra, older...), more
	}
	return MainConversationMessageWindow{Messages: append(older, newer...), HasMore: hasMore, HasNewer: hasNewer}, nil
}

// MessagesAfter 从独占游标向最新方向读取紧邻的一页，结果按序号升序。
func (c *MainConversationController) MessagesAfter(ctx context.Context, id string, after int64, limit int, defaultConversation bool) (MainConversationMessageWindow, error) {
	page := MainConversationMessageWindow{}
	db := controllerDB(ctx, c.db)
	rows, hasNewer, err := readMainConversationMessages(
		mainConversationMessagesQuery(db, id, defaultConversation, false).Where("sequence > ?", after), limit, true,
	)
	if err != nil {
		return page, databaseError("read_newer_main_conversation_messages", id, err)
	}
	page.Messages, page.HasNewer = rows, hasNewer
	if after == 0 || len(rows) == 0 {
		return page, nil
	}
	var earlier models.MainConversationMessage
	before := mainConversationMessagesQuery(db, id, defaultConversation, false).
		Select("sequence").Where("sequence <= ?", after).Limit(1).Find(&earlier)
	if before.Error != nil {
		return page, databaseError("check_earlier_main_conversation_messages", id, before.Error)
	}
	page.HasMore = before.RowsAffected != 0
	return page, nil
}

// LatestRouterExchange 定位同一会话范围最近的用户输入或 Router 答复。隐藏发言保留其对待澄清状态的影响。
func (c *MainConversationController) LatestRouterExchange(ctx context.Context, conversationID string, before int64, defaultConversation bool) (models.MainConversationMessage, error) {
	var row models.MainConversationMessage
	query := controllerDB(ctx, c.db).Select("id", "role", "content", "reply_to_message_id", "router_clarification_origin_id", "sequence", "removed_at").
		Where("conversation_id = ? AND admission_pending = 0", conversationID).
		Where("role = ? OR (default_conversation = ? AND (role = ? OR ("+routerPublicReply+")))", constants.MainConversationContextResetRole, defaultConversation, constants.MessageRoleUser)
	if before > 0 {
		query = query.Where("sequence < ?", before)
	}
	if err := query.Order("sequence DESC").Limit(1).Find(&row).Error; err != nil {
		return row, databaseError("find_latest_main_router_exchange", conversationID, err)
	}
	return row, nil
}

// WorkRoutingRequests 批量读取仍可用于选定工作来源的原交办。
func (c *MainConversationController) WorkRoutingRequests(ctx context.Context, conversationID string, ids []string) ([]models.MainConversationMessage, error) {
	var rows []models.MainConversationMessage
	if len(ids) == 0 {
		return rows, nil
	}
	err := controllerDB(ctx, c.db).Select("id", "source_chat_id", "content", "default_conversation").
		Where("id IN ? AND conversation_id = ? AND removed_at = 0 AND admission_pending = 0", ids, conversationID).
		Where("role = ? OR ("+models.MainConversationDispatchAssignmentPredicate+")", constants.MessageRoleUser).
		Find(&rows).Error
	if err != nil {
		return nil, databaseError("read_main_router_ticket_requests", conversationID, err)
	}
	return rows, nil
}

func isDefaultConversationInput(message models.MainConversationMessage) bool {
	return message.DefaultConversation && message.Role == string(constants.MessageRoleUser)
}

func mainTimelineMessages(query *gorm.DB) *gorm.DB {
	return query.Where("role <> ? AND NOT (default_conversation = 1 AND role = ?) AND NOT ("+models.MainConversationDispatchAssignmentPredicate+")", constants.MainConversationContextResetRole, constants.MessageRoleUser)
}

// mainToolMessages 保留模型续办所需的派工身份。正文由工具查询单独裁剪。
func mainToolMessages(query *gorm.DB) *gorm.DB {
	return query.Where("role <> ? AND NOT (default_conversation = 1 AND role = ?)", constants.MainConversationContextResetRole, constants.MessageRoleUser)
}

// Router 答复直接关联原输入，具有工作来源的报告属于各自原记录。
const routerPublicReply = "source_chat_id = '' AND source_read_only = 0 AND original_work IS NULL AND workflow_run IS NULL AND reply_to_message_id <> ''"

func (c *MainConversationController) messages(ctx context.Context, id string, before int64, limit int, defaultConversation bool, contentBytes int) ([]models.MainConversationMessage, bool, error) {
	query := mainConversationMessagesQuery(controllerDB(ctx, c.db), id, defaultConversation, contentBytes > 0)
	if before > 0 {
		query = query.Where("sequence < ?", before)
	}
	if contentBytes > 0 {
		assignment := models.MainConversationDispatchAssignmentPredicate
		query = query.Select("id, CASE WHEN "+assignment+" THEN ? WHEN role = 'user' AND partner_waker_id <> '' THEN 'partner' ELSE role END AS role, partner_waker_id, created_at, reply_to_message_id, sequence, "+
			"CASE WHEN "+assignment+" THEN '' ELSE CAST(substr(CAST(content AS BLOB), 1, ?) AS TEXT) END AS content",
			models.MainConversationAssignmentRole, contentBytes)
	}
	rows, more, err := readMainConversationMessages(query, limit, false)
	if err != nil {
		return nil, false, databaseError("main_conversation_messages", id, err)
	}
	return rows, more, nil
}

func mainConversationMessagesQuery(db *gorm.DB, id string, defaultConversation, toolView bool) *gorm.DB {
	query := db.Model(&models.MainConversationMessage{}).
		Where("conversation_id = ? AND removed_at = 0 AND admission_pending = ?", id, false)
	if defaultConversation {
		return query.Where("default_conversation = 1 OR role = ? OR (role = ? AND source_chat_id = '') OR ("+routerPublicReply+")", constants.MainConversationContextResetRole, constants.MessageRoleUser)
	}
	if toolView {
		return mainToolMessages(query)
	}
	// Desktop projects assignment rows as markers and retains their stable source anchors.
	return query.Where("NOT (default_conversation = 1 AND role = ?)", constants.MessageRoleUser)
}

func readMainConversationMessages(query *gorm.DB, limit int, ascending bool) ([]models.MainConversationMessage, bool, error) {
	rows := []models.MainConversationMessage{}
	order := "sequence DESC"
	if ascending {
		order = "sequence ASC"
	}
	if err := query.Order(order).Limit(limit + 1).Find(&rows).Error; err != nil {
		return nil, false, err
	}
	more := len(rows) > limit
	if more {
		rows = rows[:limit]
	}
	if !ascending {
		slices.Reverse(rows)
	}
	return rows, more, nil
}

// WorkInputTriggers 按原消息身份批量定位本来源的主会话用户输入。
func (c *MainConversationController) WorkInputTriggers(ctx context.Context, work models.MainConversationWork, inputIDs []string) ([]models.MainConversationMessage, error) {
	if len(inputIDs) == 0 {
		return nil, nil
	}
	var rows []models.MainConversationMessage
	err := controllerDB(ctx, c.db).
		Table("main_conversation_messages INDEXED BY sqlite_autoindex_main_conversation_messages_1").
		Select("id", "content", "source_execution_id", "source_message_id", "admission_submission_id", "admission_pending", "removed_at", "default_conversation").
		Where("id IN ? AND conversation_id = ? AND source_chat_id = ? AND role = ?", inputIDs, work.ConversationID, work.WorkChatID, constants.MessageRoleUser).
		Find(&rows).Error
	if err != nil {
		return nil, databaseError("find_work_input_triggers", work.WorkChatID, err)
	}
	return rows, nil
}

// WorkPublications 按来源和当前页执行身份读取已发布的真实发言。
func (c *MainConversationController) WorkPublications(ctx context.Context, work models.MainConversationWork, executionIDs []string) ([]models.MainConversationMessage, error) {
	if len(executionIDs) == 0 {
		return nil, nil
	}
	db := controllerDB(ctx, c.db)
	publications := func(indexedTable string) *gorm.DB {
		return db.Table(indexedTable).
			Select("id", "content", "sequence", "source_execution_id", "reply_to_message_id", "progress_only").
			Where("conversation_id = ? AND source_chat_id = ? AND role = ? AND NOT ("+models.MainConversationDispatchAssignmentPredicate+")", work.ConversationID, work.WorkChatID, constants.MessageRoleAssistant)
	}
	var rows, legacy []models.MainConversationMessage
	// 未运行 ANALYZE 的桌面库可能优先扫描整条会话时间线，因此明确当前页使用的定位索引。
	if err := publications("main_conversation_messages INDEXED BY idx_main_conversation_messages_source_execution_id").
		Where("source_execution_id IN ?", executionIDs).Find(&rows).Error; err != nil {
		return nil, databaseError("find_work_publications", work.WorkChatID, err)
	}
	// 早期主会话以公开用户交办的 ID 作为执行 ID。仅当回复目标确实是
	// 同一来源且使用该身份的用户交办时，才为未记录执行身份的发言补齐归属。
	origins := db.Table("main_conversation_messages INDEXED BY sqlite_autoindex_main_conversation_messages_1").Select("id").
		Where("conversation_id = ? AND source_chat_id = ? AND role = ?", work.ConversationID, work.WorkChatID, constants.MessageRoleUser).
		Where("id IN ? AND (source_execution_id = '' OR source_execution_id = id)", executionIDs)
	if err := publications("main_conversation_messages INDEXED BY idx_main_conversation_messages_reply_to_message_id").
		Where("source_execution_id = '' AND reply_to_message_id IN (?)", origins).Find(&legacy).Error; err != nil {
		return nil, databaseError("find_legacy_work_publications", work.WorkChatID, err)
	}
	for i := range legacy {
		legacy[i].SourceExecutionID = legacy[i].ReplyToMessageID
	}
	rows = append(rows, legacy...)
	slices.SortFunc(rows, func(first, second models.MainConversationMessage) int {
		return cmp.Compare(first.Sequence, second.Sequence)
	})
	return rows, nil
}

// MainConversationFailureCandidate 定位尚未公开答复的交办及待核验的权威终态。
type MainConversationFailureCandidate struct {
	// Rejected 表示对方收件后队列已明确拒绝执行，尚无原生执行日志。
	Rejected bool
	// ChatID 是实际工作的来源会话。
	ChatID string
	// ExecutionID 是本轮交办对应的执行身份。
	ExecutionID string
	// WakerID 是接纳时绑定到该来源的实际执行伙伴。
	WakerID string
}

// UnansweredFailures 只对本页未获公开答复的用户交办和伙伴发件批量匹配失败索引及归属。
func (c *MainConversationController) UnansweredFailures(ctx context.Context, conversationID string, page []models.MainConversationMessage) (map[string]MainConversationFailureCandidate, error) {
	result, err := c.unansweredUserFailures(ctx, conversationID, page)
	if err != nil {
		return nil, err
	}
	// 只按本页发件绑定的收件标识查看处理结果。已回信的发件不受收件方后续错误影响。
	sent := make(map[string]models.MainConversationMessage)
	var ids []string
	for _, row := range page {
		if row.Role == constants.MainConversationPartnerSentRole && row.ConversationID == conversationID && row.PartnerMessageID != "" {
			sent[row.PartnerMessageID] = row
			ids = append(ids, row.PartnerMessageID)
		}
	}
	if len(ids) == 0 {
		return result, nil
	}
	db := controllerDB(ctx, c.db)
	var inputs []models.MainConversationInput
	err = db.Select("public_message_id", "work_chat_id", "conversation_id", "execution_id", "status", "request_hash").
		Where("public_message_id IN ? AND execution_id = public_message_id AND history_removed = 0", ids).
		Where("status = ? OR EXISTS (?)", constants.MainConversationInputFailed,
			db.Model(&models.ChatReadableMessage{}).Select("1").Where("kind = 'failure' AND chat_id = main_conversation_inputs.work_chat_id AND message_id = main_conversation_inputs.execution_id AND execution_id = message_id")).
		Find(&inputs).Error
	if err != nil {
		return nil, databaseError("find_partner_inbox_failure", conversationID, err)
	}
	if len(inputs) == 0 {
		return result, nil
	}
	var failed []string
	for _, input := range inputs {
		failed = append(failed, sent[input.PublicMessageID].ID)
	}
	var answers []string
	if err := db.Model(&models.MainConversationMessage{}).Where("conversation_id = ? AND reply_to_message_id IN ? AND role = ? AND source_read_only = 1 AND partner_message_id <> ''",
		conversationID, failed, constants.MessageRoleAssistant).Pluck("reply_to_message_id", &answers).Error; err != nil {
		return nil, databaseError("find_partner_inbox_answers", conversationID, err)
	}
	if result == nil {
		result = make(map[string]MainConversationFailureCandidate)
	}
	for _, input := range inputs {
		row := sent[input.PublicMessageID]
		if row.PartnerConversationID == input.ConversationID && row.InputDigest == input.RequestHash && !slices.Contains(answers, row.ID) {
			result[row.ID] = MainConversationFailureCandidate{
				ChatID: input.WorkChatID, ExecutionID: input.ExecutionID, Rejected: input.Status == constants.MainConversationInputFailed,
			}
		}
	}
	return result, nil
}

func (c *MainConversationController) unansweredUserFailures(ctx context.Context, conversationID string, page []models.MainConversationMessage) (map[string]MainConversationFailureCandidate, error) {
	var inputIDs []string
	var replyKeys [][]any
	inputs := make(map[string]models.MainConversationMessage, len(page))
	for _, row := range page {
		if row.Role != string(constants.MessageRoleUser) || row.SourceChatID == "" {
			continue
		}
		if row.SourceExecutionID == "" {
			row.SourceExecutionID = row.ID
		}
		inputIDs = append(inputIDs, row.ID)
		// 历史发言未保存执行身份，但发布时已校验来源。
		replyKeys = append(replyKeys, []any{row.ID, row.SourceChatID, row.SourceExecutionID}, []any{row.ID, row.SourceChatID, ""})
		inputs[row.ID] = row
	}
	if len(inputIDs) == 0 {
		return nil, nil
	}
	db := controllerDB(ctx, c.db)
	var answered []string
	// SQLite 否则可能沿会话时间线扫描全部旧消息，而当前页的回复目标已有索引。
	if err := db.Table("main_conversation_messages INDEXED BY idx_main_conversation_messages_reply_to_message_id").Distinct("reply_to_message_id").
		Where("conversation_id = ? AND role IN ? AND reply_to_message_id IN ?", conversationID,
			[]string{string(constants.MessageRoleAssistant), constants.MainConversationPartnerSentRole}, inputIDs).
		Where("progress_only = 0").
		Where("(reply_to_message_id, source_chat_id, source_execution_id) IN ?", replyKeys).Find(&answered).Error; err != nil {
		return nil, databaseError("find_main_conversation_replies", conversationID, err)
	}
	for _, id := range answered {
		delete(inputs, id)
	}
	var pairs [][]any
	for _, row := range inputs {
		pairs = append(pairs, []any{row.SourceChatID, row.SourceExecutionID})
	}
	if len(pairs) == 0 {
		return nil, nil
	}
	var failures []models.ChatReadableMessage
	if err := db.Select("chat_id", "execution_id").Where("kind = 'failure' AND execution_id = message_id AND (chat_id, message_id) IN ?", pairs).Find(&failures).Error; err != nil {
		return nil, databaseError("find_main_conversation_failures", conversationID, err)
	}
	if len(failures) == 0 {
		return nil, nil
	}
	failed := make(map[[2]string]bool, len(failures))
	chatIDs := make([]string, 0, len(failures))
	owners := make(map[string]string, len(failures))
	for _, failure := range failures {
		failed[[2]string{failure.ChatID, failure.ExecutionID}] = true
		if _, seen := owners[failure.ChatID]; !seen {
			owners[failure.ChatID] = ""
			chatIDs = append(chatIDs, failure.ChatID)
		}
	}
	var works []models.MainConversationWork
	if err := db.Select("conversation_id", "work_chat_id", "waker_id").Where("work_chat_id IN ?", chatIDs).Find(&works).Error; err != nil {
		return nil, databaseError("find_main_conversation_failure_sources", conversationID, err)
	}
	for _, work := range works {
		if work.ConversationID == conversationID {
			owners[work.WorkChatID] = work.WakerID
		}
	}
	result := make(map[string]MainConversationFailureCandidate, len(failures))
	for id, input := range inputs {
		if wakerID := owners[input.SourceChatID]; wakerID != "" && failed[[2]string{input.SourceChatID, input.SourceExecutionID}] {
			result[id] = MainConversationFailureCandidate{ChatID: input.SourceChatID, ExecutionID: input.SourceExecutionID, WakerID: wakerID}
		}
	}
	return result, nil
}

// HasPublicExecution 按已接纳且未移除的公开来源核验独立团队会话中的轨迹访问。
func (c *MainConversationController) HasPublicExecution(ctx context.Context, conversationID, chatID, executionID string) (bool, error) {
	var row models.MainConversationMessage
	result := controllerDB(ctx, c.db).Table("main_conversation_messages INDEXED BY idx_main_conversation_messages_source_execution_id").
		Select("id").Where("source_execution_id = ? AND conversation_id = ? AND source_chat_id = ?", executionID, conversationID, chatID).
		Where("removed_at = 0 AND admission_pending = 0 AND default_conversation = 0 AND source_read_only = 0").
		Limit(1).Find(&row)
	if result.Error != nil {
		return false, databaseError("check_public_execution", executionID, result.Error)
	}
	return row.ID != "", nil
}
