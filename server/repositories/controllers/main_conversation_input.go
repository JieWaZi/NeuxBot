package controllers

import (
	"context"
	"encoding/json"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const openMainInputs = "status != 'accepted' AND status != 'failed'"

// WorkRoutingReservations 读取 Router 已选定来源、仍在首次接纳中的独立工单。
func (c *MainConversationController) WorkRoutingReservations(ctx context.Context, conversationID string, owners []string, defaultConversation bool, limit int) ([]models.MainConversationInput, error) {
	var rows []models.MainConversationInput
	if len(owners) == 0 {
		return rows, nil
	}
	query := workRoutingReservations(controllerDB(ctx, c.db), conversationID, defaultConversation).
		Where("router_waker_id IN ?", owners)
	err := query.Order("sequence DESC").Limit(limit).Find(&rows).Error
	return rows, mainInputDatabaseError("read_main_routing_work_reservations", conversationID, err)
}

// WorkRoutingReservation 读取同一主会话仍在接纳中的指定独立工单。
func (c *MainConversationController) WorkRoutingReservation(ctx context.Context, conversationID, ticketID string, defaultConversation bool) (models.MainConversationInput, error) {
	var row models.MainConversationInput
	err := workRoutingReservations(controllerDB(ctx, c.db), conversationID, defaultConversation).
		Where("public_message_id = ?", ticketID).Limit(1).Find(&row).Error
	return row, mainInputDatabaseError("read_main_routing_work_reservation", ticketID, err)
}

func workRoutingReservations(db *gorm.DB, conversationID string, defaultConversation bool) *gorm.DB {
	source := db.Model(&models.MainConversationWork{}).Select("work_chat_id").
		Where("work_chat_id = main_conversation_inputs.work_chat_id AND conversation_id = ?", conversationID).
		Where("(waker_id = main_conversation_inputs.router_waker_id OR (main_conversation_inputs.router_waker_id = '' AND json_extract(main_conversation_inputs.routed_source, '$.dispatchOriginId') <> ''))").
		Where("scope_key LIKE (? || main_conversation_inputs.public_message_id || ':%')", models.MainConversationRoutedScopePrefix)
	query := db.Model(&models.MainConversationInput{}).Where("conversation_id = ?", conversationID).Where(openMainInputs).
		Where("work_chat_id <> '' AND start_work = ? AND routed_source IS NOT NULL", true).
		Where("EXISTS (?)", source)
	if !defaultConversation {
		query = query.Where("default_conversation = ?", false)
	}
	return query
}

// MainConversationInputController 保存主会话接纳顺序和基于原状态的派发转换。
type MainConversationInputController struct {
	// db 提供主会话业务库默认连接。
	db *gorm.DB
	// tx 将来源核对与接纳顺序写入置于同一事务。
	tx TransactionController
}

// NewMainConversationInputController 构造主会话持久输入队列。
func NewMainConversationInputController(db *gorm.DB) *MainConversationInputController {
	return &MainConversationInputController{db: db, tx: NewTransactionController(dbhelper.NewGormTransactionManager(db))}
}

// inputReceiptFields 回执只投影公开摘要与交接身份。三个 JSON 字段与 Input、Options、RoutedSource 的序列化标签一致。
// 规则指令、附件路径和模型配置仍由工作者通过 Head 或 RoutingHead 读取。
const inputReceiptFields = "sequence,conversation_id,work_chat_id,router_waker_id,member_waker_id,public_message_id,execution_id," +
	"source_message_id,public_reply_id,ticket_reply_id,private_source,default_conversation,entry_point,request_hash," +
	"status,commit_started,created_at,error_code,history_removed,public_content AS content," +
	"json_extract(input,'$.submissionId') AS submission_id," +
	"coalesce(json_extract(options,'$.onboardingLanguage'),'') <> '' AS onboarding," +
	"coalesce(json_extract(routed_source,'$.dispatchOriginId'),'') <> '' AS assistant_dispatch"

// Receipt 按原标识读取单条回执，与同页查询共用字段和对外状态。
func (c *MainConversationInputController) Receipt(ctx context.Context, conversationID, messageID string) (models.MainConversationInputReceipt, error) {
	var receipt models.MainConversationInputReceipt
	result := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).Select(inputReceiptFields).
		Where("conversation_id = ? AND public_message_id = ?", conversationID, messageID).Limit(1).Find(&receipt)
	if result.Error != nil {
		return models.MainConversationInputReceipt{}, mainInputDatabaseError("read_main_input_receipt", messageID, result.Error)
	}
	if result.RowsAffected == 0 {
		return models.MainConversationInputReceipt{}, status_error.ChatMessageNotFound
	}
	receipt.NormalizeStatus()
	return receipt, nil
}

// Get 按公开消息标识读取完整提交，供附件恢复和重投对账。
func (c *MainConversationInputController) Get(ctx context.Context, conversationID, messageID string) (models.MainConversationInput, bool, error) {
	var row models.MainConversationInput
	result := controllerDB(ctx, c.db).Where("conversation_id = ? AND public_message_id = ?", conversationID, messageID).Limit(1).Find(&row)
	return row, result.RowsAffected == 1, mainInputDatabaseError("read_main_input_receipt", messageID, result.Error)
}

// HasDispatchFailureReply 核验宿主给原交办排入的失败答复。
func (c *MainConversationController) HasDispatchFailureReply(ctx context.Context, message models.MainConversationMessage) (bool, error) {
	var input models.MainConversationInput
	result := controllerDB(ctx, c.db).Select("sequence").
		Where("public_message_id = ? AND execution_id = ? AND work_chat_id = ? AND conversation_id = ? AND public_reply_id = ?",
			message.SourceExecutionID, message.SourceExecutionID, message.SourceChatID, message.ConversationID, message.ReplyToMessageID).
		Where("entry_point = ? AND private_source = 1 AND commit_started = 1 AND history_removed = 0 AND status <> ?",
			models.MainConversationDispatchFailure, constants.MainConversationInputFailed).Limit(1).Find(&input)
	return result.RowsAffected == 1, mainInputDatabaseError("find_dispatch_failure_reply", message.SourceExecutionID, result.Error)
}

// HasDispatchReturnWake 核验原交办和消费子单回件的执行仍属于同一根工单及当前来源。
func (c *MainConversationController) HasDispatchReturnWake(ctx context.Context, assignment, answer models.MainConversationMessage) (bool, error) {
	db := controllerDB(ctx, c.db)
	var inputs []models.WorkTicketInput
	err := db.Select("execution_id", "ticket_id", "generation", "consumes_delegation_returns").
		Where("execution_id IN ? AND confirmed_at IS NOT NULL", []string{assignment.SourceExecutionID, answer.SourceExecutionID}).
		Where("origin_kind = ? AND origin_id = ? AND work_chat_id = ? AND main_reply_message_id = ?",
			constants.WorkTicketOriginMain, answer.ConversationID, answer.SourceChatID, assignment.ID).
		Find(&inputs).Error
	if err != nil {
		return false, databaseError("read_dispatch_return_inputs", answer.SourceExecutionID, err)
	}
	if len(inputs) != 2 || inputs[0].TicketID != inputs[1].TicketID || inputs[0].Generation != inputs[1].Generation {
		return false, nil
	}
	wake := inputs[0]
	if wake.ExecutionID != answer.SourceExecutionID {
		wake = inputs[1]
	}
	if !wake.ConsumesDelegationReturns {
		return false, nil
	}
	var ticket models.WorkTicket
	result := db.Select("id").Where("id = ? AND generation = ? AND current_execution_id = ?", wake.TicketID, wake.Generation, wake.ExecutionID).
		Where("work_chat_id = ? AND owner_waker_id = ? AND parent_ticket_id = '' AND transferred = 0 AND status <> ?",
			answer.SourceChatID, answer.SourceWakerID, constants.WorkTicketStatusStopped).
		Limit(1).Find(&ticket)
	return result.RowsAffected == 1, mainInputDatabaseError("check_dispatch_return_ticket", wake.TicketID, result.Error)
}

// HasCommittedPrivateInput 核对这次来源执行确实从私有输入队列经过原生提交门。
func (c *MainConversationController) HasCommittedPrivateInput(ctx context.Context, work models.MainConversationWork, executionID string) (bool, error) {
	var row models.MainConversationInput
	result := controllerDB(ctx, c.db).Select("sequence").
		Where("execution_id = ? AND conversation_id = ? AND work_chat_id = ? AND private_source = ? AND commit_started = ? AND status <> ?",
			executionID, work.ConversationID, work.WorkChatID, true, true, constants.MainConversationInputFailed).
		Limit(1).Find(&row)
	return result.RowsAffected == 1, mainInputDatabaseError("read_private_main_input_execution", executionID, result.Error)
}

// HasPromotedRouterReply 核对对这条澄清的补充是否已交接给来源队列且尚未明确失败。
func (c *MainConversationController) HasPromotedRouterReply(ctx context.Context, conversationID, questionID string, defaultConversation bool) (bool, error) {
	var row models.MainConversationInput
	result := controllerDB(ctx, c.db).Select("sequence").
		Where("conversation_id = ? AND default_conversation = ?", conversationID, defaultConversation).
		Where("(public_reply_id = ? OR clarification_question_id = ?)", questionID, questionID).
		Where("router_waker_id <> '' AND work_chat_id <> '' AND status <> ?", constants.MainConversationInputFailed).
		Limit(1).Find(&row)
	return result.RowsAffected == 1, mainInputDatabaseError("read_promoted_main_router_reply", questionID, result.Error)
}

// ApplyInputAcceptanceTimes 保留本页用户气泡在队列中接纳的时间。
func (c *MainConversationController) ApplyInputAcceptanceTimes(ctx context.Context, conversationID string, messages []models.MainConversationMessage) error {
	inputs := make(map[string]int, len(messages))
	ids := make([]string, 0, len(messages))
	for i, message := range messages {
		if message.Role == string(constants.MessageRoleUser) {
			inputs[message.ID] = i
			ids = append(ids, message.ID)
		}
	}
	if len(ids) == 0 {
		return nil
	}
	var receipts []models.MainConversationInput
	err := controllerDB(ctx, c.db).Select("public_message_id", "created_at").
		Where("conversation_id = ? AND public_message_id IN ?", conversationID, ids).Find(&receipts).Error
	if err != nil {
		return mainInputDatabaseError("read_main_input_acceptance_times", conversationID, err)
	}
	for _, receipt := range receipts {
		if receipt.CreatedAt > 0 {
			messages[inputs[receipt.PublicMessageID]].CreatedAt = receipt.CreatedAt
		}
	}
	return nil
}

// Insert 核对原会话或来源身份后，原子写入接纳位置。
func (c *MainConversationInputController) Insert(ctx context.Context, row models.MainConversationInput) (models.MainConversationInput, error) {
	stored, _, err := c.InsertWithPublication(ctx, row, nil)
	return stored, err
}

// InsertWithPublication 在同一事务写入接纳位置和已指定的公开消息，返回是否复用了原队列位置。
func (c *MainConversationInputController) InsertWithPublication(ctx context.Context, row models.MainConversationInput, publish func(context.Context, models.MainConversationInput) error) (models.MainConversationInput, bool, error) {
	var stored models.MainConversationInput
	var replayed bool
	err := c.tx.Transaction(ctx, func(tx context.Context) error {
		db := controllerDB(tx, c.db)
		// 先用公开消息唯一键占位。同键重投只取原回执，不再要求已经退出的来源可以接新输入。
		queued := row
		queued.Status = constants.MainConversationInputQueued
		result := db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "public_message_id"}}, DoNothing: true}).Create(&queued)
		if result.Error != nil {
			return mainInputDatabaseError("enqueue_main_input", row.PublicMessageID, result.Error)
		}
		replayed = result.RowsAffected == 0
		if replayed {
			existing, found, err := c.Get(tx, row.ConversationID, row.PublicMessageID)
			if err != nil {
				return err
			}
			if !found {
				return status_error.CreateRequestConflict
			}
			stored = existing
			return nil
		}

		// 随队列发布的消息由发布方绑定来源。只有直接按地址排队的输入在此选择持久来源。
		if publish == nil {
			if err := c.checkInputSource(tx, db, &queued); err != nil {
				return err
			}
		}
		if queued.IsAssistantDispatch() {
			if err := c.checkMainDispatchCapacity(tx, db, queued); err != nil {
				return err
			}
		}
		stored = queued
		if publish == nil {
			return c.publishChange(tx, row.ConversationID)
		}
		if err := publish(tx, queued); err != nil {
			return err
		}
		// 公开消息已登记主会话变化，队列只补工作看板的变化。
		publishCommittedChange(tx, c.db, "work-board", eventsResource("global", ""))
		return nil
	})
	if err != nil {
		return models.MainConversationInput{}, false, err
	}
	return stored, replayed, nil
}

// checkInputSource 分别核对待选路的公开地址、已移交的私有接续、已绑定的工作来源。
func (c *MainConversationInputController) checkInputSource(tx context.Context, db *gorm.DB, row *models.MainConversationInput) error {
	switch {
	case row.WorkChatID == "":
		var conversation models.MainConversation
		if err := db.Select("id").Where("id = ?", row.ConversationID).Limit(1).Find(&conversation).Error; err != nil {
			return mainInputDatabaseError("authorize_main_routing_input", row.ConversationID, err)
		}
		if conversation.ID == "" || row.RouterWakerID == "" {
			return status_error.ChatNotFound
		}
		if previous := row.Options.PreviousDefaultChatID; previous != "" {
			var work models.MainConversationWork
			result := db.Select("work_chat_id").Where("work_chat_id = ? AND conversation_id = ? AND waker_id = ?", previous, row.ConversationID, row.RouterWakerID).
				Where("(scope_key = ? OR scope_key LIKE ?)", models.MainConversationDefaultScope, models.MainConversationDefaultScope+":retired:%").
				Limit(1).Find(&work)
			if result.Error != nil || result.RowsAffected == 0 {
				if result.Error != nil {
					return mainInputDatabaseError("authorize_previous_default_source", previous, result.Error)
				}
				return status_error.ChatNotFound.WithField("chatId", previous)
			}
		}
	case row.EntryPoint == models.MainConversationTransferredReply:
		if row.StartWork || row.TicketReplyID == "" || row.TicketReplyID != row.PublicReplyID {
			return status_error.BadRequest
		}
		tickets, err := NewWorkTicketController(c.db).TicketsForMessages(tx, constants.WorkTicketOriginMain, row.ConversationID, []string{row.TicketReplyID})
		if err != nil {
			return err
		}
		if len(tickets) != 1 || !tickets[0].Ticket.Transferred || tickets[0].Ticket.WorkChatID != row.WorkChatID || tickets[0].Ticket.Status == constants.WorkTicketStatusStopped {
			return status_error.WorkTicketCannotContinue
		}
	default:
		var work models.MainConversationWork
		filter := db.Select("work_chat_id", "scope_key").Where("work_chat_id = ? AND conversation_id = ?", row.WorkChatID, row.ConversationID)
		if err := filter.Limit(1).Find(&work).Error; err != nil {
			return mainInputDatabaseError("authorize_main_input_source", row.WorkChatID, err)
		}
		if work.WorkChatID == "" {
			return status_error.ChatNotFound.WithField("chatId", row.WorkChatID)
		}
		// 普通输入准备期间可能已开始新对话，接纳时不能重新使用退出的默认来源。
		if work.IsRetiredDefaultSource() && !row.PrivateSource && !row.StartWork && row.PublicReplyID == "" {
			return status_error.CreateRequestConflict
		}
	}
	return nil
}

const mainDispatchRoot = "parent_ticket_id = '' AND transferred = 0"

// 与 idx_work_ticket_open_origin 的部分索引条件保持一致。
const openMainDispatchRoot = mainDispatchRoot + " AND (pending_execution_id <> '' OR awaiting_delegation_returns = 1)"

func activeMainDispatches(db *gorm.DB, conversationID string) (reserved, running *gorm.DB) {
	reserved = db.Table("work_tickets INDEXED BY idx_work_ticket_open_origin").
		Where("origin_kind = ? AND origin_id = ?", constants.WorkTicketOriginMain, conversationID).
		Where(openMainDispatchRoot)
	root := db.Model(&models.WorkTicket{}).Select("1").Where("id = work_ticket_inputs.ticket_id AND " + mainDispatchRoot)
	running = db.Table("work_ticket_inputs INDEXED BY idx_work_ticket_input_open_origin").
		Where("origin_kind = ? AND origin_id = ? AND confirmed_at IS NOT NULL AND finished_at IS NULL",
			constants.WorkTicketOriginMain, conversationID).
		Where("EXISTS (?)", root)
	return reserved, running
}

func (c *MainConversationInputController) checkMainDispatchCapacity(ctx context.Context, db *gorm.DB, queued models.MainConversationInput) error {
	const limit = constants.MainConversationDispatchLimit
	target := queued.TicketReplyID
	occupied := make(map[string]bool, limit)
	reserved, running := activeMainDispatches(db, queued.ConversationID)
	for _, active := range []struct {
		// query 读取一种活跃占位。
		query *gorm.DB
		// column 是查询中定位根工单的列。
		column string
	}{{reserved, "id"}, {running, "ticket_id"}} {
		var ids []string
		if err := active.query.Session(&gorm.Session{}).Distinct(active.column).Limit(limit).Pluck(active.column, &ids).Error; err != nil {
			return mainInputDatabaseError("read_active_main_dispatches", queued.ConversationID, err)
		}
		for _, id := range ids {
			occupied[id] = true
		}
		if occupied[target] {
			return nil
		}
		if target != "" && len(ids) == limit {
			// 显式开工可以超过自动派工上限。被截断的活跃原单仍可续办。
			var match []string
			if err := active.query.Where(active.column+" = ?", target).Limit(1).Pluck(active.column, &match).Error; err != nil {
				return mainInputDatabaseError("read_active_main_dispatch", target, err)
			}
			if len(match) != 0 {
				return nil
			}
		}
	}
	if target != "" || len(occupied) < limit {
		if err := c.countQueuedMainDispatches(ctx, db, queued, occupied); err != nil {
			return err
		}
	}
	if len(occupied) < limit || occupied[target] {
		return nil
	}
	return status_error.MainConversationDispatchLimitReached.WithParams(map[string]interface{}{"Limit": limit})
}

// countQueuedMainDispatches 只读取未结算队列。直接发送的引用按执行接纳所用的消息关联解析。
func (c *MainConversationInputController) countQueuedMainDispatches(ctx context.Context, db *gorm.DB, queued models.MainConversationInput, occupied map[string]bool) error {
	const batch = 32
	pending := db.Model(&models.MainConversationInput{}).
		Select("sequence", "public_message_id", "work_chat_id", "start_work", "ticket_reply_id", "routed_source").
		Where("conversation_id = ? AND work_chat_id <> '' AND sequence <> ?", queued.ConversationID, queued.Sequence).
		Where(openMainInputs).Where("(start_work = 1 OR ticket_reply_id <> '') AND entry_point <> ?", models.MainConversationTransferredReply)
	target := queued.TicketReplyID
	tickets := NewWorkTicketController(c.db)
	var after int64
	for {
		var rows []models.MainConversationInput
		if err := pending.Session(&gorm.Session{}).Where("sequence > ?", after).Order("sequence ASC").Limit(batch).Find(&rows).Error; err != nil {
			return mainInputDatabaseError("read_queued_main_dispatches", queued.ConversationID, err)
		}
		var quotes []string
		for _, row := range rows {
			switch {
			case row.StartWork:
				occupied[row.PublicMessageID] = true
			case row.IsAssistantDispatch():
				occupied[row.TicketReplyID] = true
			default:
				quotes = append(quotes, row.TicketReplyID)
			}
		}
		if occupied[target] || (target == "" && len(occupied) >= constants.MainConversationDispatchLimit) {
			return nil
		}
		if len(quotes) != 0 {
			views, err := tickets.TicketsForMessages(ctx, constants.WorkTicketOriginMain, queued.ConversationID, quotes)
			if err != nil {
				return err
			}
			byMessage := make(map[string]models.WorkTicket, len(views))
			for _, view := range views {
				byMessage[view.MessageID] = view.Ticket
			}
			for _, row := range rows {
				if ticket, ok := byMessage[row.TicketReplyID]; ok && ticket.WorkChatID == row.WorkChatID &&
					!ticket.Transferred && ticket.Status != constants.WorkTicketStatusStopped {
					occupied[ticket.ID] = true
				}
			}
		}
		if len(rows) < batch || occupied[target] || (target == "" && len(occupied) >= constants.MainConversationDispatchLimit) {
			return nil
		}
		after = rows[len(rows)-1].Sequence
	}
}

// RoutingHead 读取该主会话最早的待路由输入。
func (c *MainConversationInputController) RoutingHead(ctx context.Context, conversationID string) (models.MainConversationInput, bool, error) {
	var row models.MainConversationInput
	result := controllerDB(ctx, c.db).Where("conversation_id = ? AND work_chat_id = ''", conversationID).Where(openMainInputs).
		Order("sequence ASC").Limit(1).Find(&row)
	return row, result.RowsAffected == 1, mainInputDatabaseError("read_main_routing_head", conversationID, result.Error)
}

// ActiveRoutingConversations 分页读取尚有待路由输入的主会话。
func (c *MainConversationInputController) ActiveRoutingConversations(ctx context.Context, after string, limit int) ([]string, error) {
	var ids []string
	err := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).
		Where("conversation_id > ? AND work_chat_id = ''", after).Where(openMainInputs).
		Distinct("conversation_id").Order("conversation_id ASC").Limit(limit).Pluck("conversation_id", &ids).Error
	return ids, mainInputDatabaseError("list_main_routing_lanes", after, err)
}

// PromoteRoute 将已领取的原回执交给核准的工作来源。
func (c *MainConversationInputController) PromoteRoute(ctx context.Context, row models.MainConversationInput) (bool, error) {
	input, err := json.Marshal(row.Input)
	if err != nil {
		return false, status_error.InternalServerError
	}
	scope, err := json.Marshal(row.RoutedSource)
	if err != nil {
		return false, status_error.InternalServerError
	}
	result := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).
		Where("sequence = ? AND conversation_id = ? AND work_chat_id = '' AND status = ?", row.Sequence, row.ConversationID, constants.MainConversationInputDispatching).
		Updates(map[string]any{
			"status": constants.MainConversationInputQueued, "work_chat_id": row.WorkChatID, "commit_started": false, "restore_failures": 0,
			"input": string(input), "input_digest": row.InputDigest, "routed_source": string(scope),
			"public_reply_id": row.PublicReplyID, "ticket_reply_id": row.TicketReplyID, "start_work": row.StartWork,
			"clarification_question_id": row.ClarificationQuestionID,
		})
	return result.RowsAffected == 1, mainInputDatabaseError("promote_main_routing_input", row.PublicMessageID, result.Error)
}

// Head 读取原工作 Chat 最早的未交接输入。
func (c *MainConversationInputController) Head(ctx context.Context, chatID string) (models.MainConversationInput, bool, error) {
	var row models.MainConversationInput
	result := controllerDB(ctx, c.db).Where("work_chat_id = ?", chatID).Where(openMainInputs).
		Order("sequence ASC").Limit(1).Find(&row)
	return row, result.RowsAffected == 1, mainInputDatabaseError("read_main_input_head", chatID, result.Error)
}

// ActiveChats 分页读取尚有未交接输入的工作 Chat。
func (c *MainConversationInputController) ActiveChats(ctx context.Context, after string, limit int) ([]string, error) {
	var ids []string
	err := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).
		Where("work_chat_id > ?", after).Where(openMainInputs).
		Distinct("work_chat_id").Order("work_chat_id ASC").Limit(limit).Pluck("work_chat_id", &ids).Error
	return ids, mainInputDatabaseError("list_main_input_lanes", after, err)
}

// HoldsAttachments 核对待处理的原来源输入是否仍持有暂存附件。
func (c *MainConversationInputController) HoldsAttachments(ctx context.Context, chatID, messageID string) (bool, error) {
	var row models.MainConversationInput
	result := controllerDB(ctx, c.db).Select("work_chat_id", "options").Where("public_message_id = ?", messageID).
		Where(openMainInputs).Limit(1).Find(&row)
	return result.RowsAffected == 1 && row.AttachmentChatID() == chatID, mainInputDatabaseError("check_main_input_attachments", messageID, result.Error)
}

// MarkedInputs 分页读取已登记原生提交门的未交接来源输入。
func (c *MainConversationInputController) MarkedInputs(ctx context.Context, after int64, limit int) ([]models.MainConversationInput, error) {
	var rows []models.MainConversationInput
	err := controllerDB(ctx, c.db).Where(openMainInputs).
		Where("sequence > ? AND commit_started = 1 AND work_chat_id != ''", after).
		Order("sequence ASC").Limit(limit).Find(&rows).Error
	return rows, mainInputDatabaseError("list_main_input_recovery_claims", "", err)
}

// List 分页读取主会话或指定工作来源的待处理或失败回执。
func (c *MainConversationInputController) List(ctx context.Context, conversationID, workChatID string, after int64, limit int, failed, defaultConversation bool) ([]models.MainConversationInputReceipt, error) {
	rows := make([]models.MainConversationInputReceipt, 0)
	query := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).Select(inputReceiptFields).Where("conversation_id = ?", conversationID)
	if workChatID != "" && defaultConversation {
		query = query.Where("(private_source = 1 OR default_conversation = 1)")
	} else {
		query = query.Where("private_source = ? AND default_conversation = ?", workChatID != "", defaultConversation)
	}
	if failed {
		query = query.Where("status = 'failed' AND history_removed = 0").Order("sequence DESC")
		if after != 0 {
			query = query.Where("sequence < ?", after)
		}
	} else {
		query = query.Where(openMainInputs).Where("sequence > ?", after).Order("sequence ASC")
	}
	if workChatID != "" {
		query = query.Where("work_chat_id = ?", workChatID)
	} else {
		removed := controllerDB(ctx, c.db).Model(&models.MainConversationMessage{}).Select("1").
			Where("id = main_conversation_inputs.public_message_id AND conversation_id = ? AND removed_at <> 0", conversationID)
		query = query.Where("NOT EXISTS (?)", removed)
	}
	if err := query.Limit(limit).Find(&rows).Error; err != nil {
		return nil, mainInputDatabaseError("list_main_input_receipts", conversationID, err)
	}
	for i := range rows {
		rows[i].NormalizeStatus()
	}
	return rows, nil
}

// Claim 持久领取队首输入，保证每个序列同一时间只有一个派发者。
func (c *MainConversationInputController) Claim(ctx context.Context, sequence int64) (bool, error) {
	db := controllerDB(ctx, c.db)
	earlier := db.Table("main_conversation_inputs AS earlier").Select("1").
		Where("earlier.work_chat_id = main_conversation_inputs.work_chat_id AND earlier.sequence < main_conversation_inputs.sequence").
		Where("earlier.work_chat_id != '' OR earlier.conversation_id = main_conversation_inputs.conversation_id").
		Where(openMainInputs)
	// 未路由的输入可能继续同一主体的独立工单，或进入原伙伴的默认来源。
	source := db.Model(&models.MainConversationWork{}).Select("work_chat_id").
		Where("work_chat_id = main_conversation_inputs.work_chat_id AND conversation_id = routing.conversation_id").
		Where("(scope_key = ? AND waker_id = routing.router_waker_id) OR (scope_key LIKE ? AND main_conversation_inputs.start_work = 0)",
			models.MainConversationDefaultScope, models.MainConversationRoutedScopePrefix+"%")
	earlierRouting := db.Table("main_conversation_inputs AS routing INDEXED BY idx_main_input_conversation_open").Select("1").
		Where("routing.conversation_id = main_conversation_inputs.conversation_id AND routing.work_chat_id = '' AND routing.start_work = 0").
		Where("routing.sequence < main_conversation_inputs.sequence").
		Where("EXISTS (?)", source).
		Where(openMainInputs)
	result := db.Model(&models.MainConversationInput{}).
		Where("sequence = ? AND status = ?", sequence, constants.MainConversationInputQueued).
		Where("NOT EXISTS (?)", earlier).
		Where("NOT EXISTS (?)", earlierRouting).
		Updates(map[string]any{"status": constants.MainConversationInputDispatching, "error_code": ""})
	return result.RowsAffected == 1, mainInputDatabaseError("claim_main_input", "", result.Error)
}

// SourcesWaitingForRouting 返回待较早路由结果才能继续领取的来源。
func (c *MainConversationInputController) SourcesWaitingForRouting(ctx context.Context, routing models.MainConversationInput) ([]string, error) {
	if routing.StartWork {
		return nil, nil
	}
	db := controllerDB(ctx, c.db)
	sources := db.Model(&models.MainConversationWork{}).Select("work_chat_id").Where("conversation_id = ?", routing.ConversationID).
		Where("(scope_key = ? AND waker_id = ?) OR (scope_key LIKE ? AND main_conversation_inputs.start_work = 0)",
			models.MainConversationDefaultScope, routing.RouterWakerID, models.MainConversationRoutedScopePrefix+"%")
	var chats []string
	err := db.Model(&models.MainConversationInput{}).Where("conversation_id = ? AND sequence > ?", routing.ConversationID, routing.Sequence).
		Where("work_chat_id IN (?)", sources).Where(openMainInputs).Distinct("work_chat_id").Pluck("work_chat_id", &chats).Error
	return chats, mainInputDatabaseError("read_sources_waiting_for_routing", routing.PublicMessageID, err)
}

// MarkCommitting 持久登记当前领取已到达原生提交门。
func (c *MainConversationInputController) MarkCommitting(ctx context.Context, sequence int64) (bool, error) {
	result := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).
		Where("sequence = ? AND status = ? AND commit_started = ?", sequence, constants.MainConversationInputDispatching, false).
		Update("commit_started", true)
	return result.RowsAffected == 1, mainInputDatabaseError("mark_main_input_commit", "", result.Error)
}

// RetryRestoreFailure 记录本阶段恢复失败并保留原接纳顺序和提交门。
func (c *MainConversationInputController) RetryRestoreFailure(ctx context.Context, row models.MainConversationInput) (bool, error) {
	updates := map[string]any{"restore_failures": row.RestoreFailures + 1}
	if row.WorkChatID != "" && !row.CommitStarted {
		updates["status"] = constants.MainConversationInputQueued
	}
	result := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).
		Where("sequence = ? AND status = ? AND commit_started = ? AND restore_failures = ?", row.Sequence, row.Status, row.CommitStarted, row.RestoreFailures).
		Updates(updates)
	return result.RowsAffected == 1, mainInputDatabaseError("retry_main_input_restore", row.PublicMessageID, result.Error)
}

// Settle 根据本次已观测状态登记交接结果，并清除已结算输入的内部参数。
func (c *MainConversationInputController) Settle(ctx context.Context, row models.MainConversationInput, status constants.MainConversationInputStatus, code string) (bool, error) {
	return c.settle(ctx, row, status, code, nil)
}

// SettleRouting 同时读取解除路由阻塞的待处理来源。
func (c *MainConversationInputController) SettleRouting(ctx context.Context, row models.MainConversationInput, status constants.MainConversationInputStatus, code string) (bool, []string, error) {
	var sources []string
	applied, err := c.settle(ctx, row, status, code, &sources)
	return applied, sources, err
}

func (c *MainConversationInputController) settle(ctx context.Context, row models.MainConversationInput, status constants.MainConversationInputStatus, code string, routingSources *[]string) (bool, error) {
	updates := map[string]any{"status": status, "error_code": code}
	switch status {
	case constants.MainConversationInputQueued:
		updates["commit_started"] = false
	case constants.MainConversationInputAccepted, constants.MainConversationInputFailed:
		// Keep the original key and public receipt. Runtime selections and local references belong
		// only to the outstanding delivery, while accepted text is owned by the public timeline.
		compact, err := json.Marshal(workinput.Input{SubmissionID: row.Input.SubmissionID})
		if err != nil {
			return false, status_error.InternalServerError
		}
		updates["input"], updates["options"] = string(compact), "{}"
		updates["requested_directory"], updates["ticket_reply_id"] = "", ""
		if row.EntryPoint != models.MainConversationTransferredReply && row.EntryPoint != models.MainConversationDispatchFailure {
			updates["entry_point"] = ""
		}
		updates["routed_source"], updates["input_digest"] = nil, ""
		if status == constants.MainConversationInputAccepted {
			updates["public_content"] = ""
		}
	}
	var applied bool
	update := func(ctx context.Context) error {
		result := controllerDB(ctx, c.db).Model(&models.MainConversationInput{}).
			Where("sequence = ? AND status = ? AND commit_started = ?", row.Sequence, row.Status, row.CommitStarted).
			Updates(updates)
		applied = result.RowsAffected == 1
		if result.Error != nil {
			return databaseError("settle_main_input", row.PublicMessageID, result.Error)
		}
		if applied && (status != constants.MainConversationInputQueued || code != "") {
			if routingSources != nil {
				var err error
				*routingSources, err = c.SourcesWaitingForRouting(ctx, row)
				if err != nil {
					return err
				}
			}
			if status == constants.MainConversationInputFailed && (row.IsPartnerInbox() || row.IsAssistantDispatch() || row.EntryPoint == models.MainConversationDispatchFailure) {
				publishInboxActivity(ctx, c.db, row.ExecutionID)
			}
			return c.publishChange(ctx, row.ConversationID)
		}
		return nil
	}
	if status == constants.MainConversationInputQueued && code == "" {
		err := update(ctx)
		return applied, err
	}
	err := c.tx.Transaction(ctx, update)
	return applied, err
}

func (c *MainConversationInputController) publishChange(ctx context.Context, conversationID string) error {
	if _, enabled := c.db.Get(eventPublisherSetting); !enabled {
		return nil
	}
	var owner models.MainConversation
	err := controllerDB(ctx, c.db).Select("id", "subject_type", "subject_id").Where("id = ?", conversationID).Limit(1).Find(&owner).Error
	if err != nil {
		return databaseError("find_main_input_subject", conversationID, err)
	}
	if owner.ID != "" {
		publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource(owner.SubjectType, owner.SubjectID))
		publishCommittedChange(ctx, c.db, "work-board", eventsResource("global", ""))
	}
	return nil
}

func mainInputDatabaseError(operation, resource string, err error) error {
	if err == nil {
		return nil
	}
	return databaseError(operation, resource, err)
}
