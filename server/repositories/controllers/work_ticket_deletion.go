package controllers

import (
	"context"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// ChatDeletionScope 包括随 Chat 一并移除的公开会话主体。
type ChatDeletionScope struct {
	// TeamIDs 包括显式删除或因伙伴删除而移除的团队。
	TeamIDs []string
	// WakerID 是本次删除的伙伴，空值表示保留伙伴主会话。
	WakerID string
	// ConversationID 定位单独删除的公开团队会话。
	ConversationID string
}

// WorkDeletionExecution 是删除前必须核验权威终态的一次外部执行。
type WorkDeletionExecution struct {
	// ChatID 定位执行所在的原工作记录。
	ChatID string
	// ExecutionID 精确定位外部工单当前的执行。
	ExecutionID string
	// Settled 表明同一身份的工单输入已记录执行终态。
	Settled bool
}

// LinkedWorkDeletionExecutions 核对工单接续和回件关系，返回仍需核验的准确外部执行。
func (c *chatController) LinkedWorkDeletionExecutions(ctx context.Context, chatIDs []string, scope ChatDeletionScope) ([]WorkDeletionExecution, error) {
	db := controllerDB(ctx, c.db)
	var conversationIDs []string
	if scope.WakerID != "" {
		if err := db.Model(&models.MainConversation{}).Where("subject_type = ? AND subject_id = ?", "waker", scope.WakerID).Pluck("id", &conversationIDs).Error; err != nil {
			return nil, databaseError("read_work_deletion_waker_conversations", scope.WakerID, err)
		}
	}
	for teamIDs := range slices.Chunk(scope.TeamIDs, 100) {
		var ids []string
		if err := db.Model(&models.MainConversation{}).Where("subject_type = ? AND subject_id IN ?", "team", teamIDs).Pluck("id", &ids).Error; err != nil {
			return nil, databaseError("read_work_deletion_team_conversations", "", err)
		}
		conversationIDs = append(conversationIDs, ids...)
	}
	if scope.ConversationID != "" {
		conversationIDs = append(conversationIDs, scope.ConversationID)
	}
	return linkedWorkDeletionExecutions(db, chatIDs, conversationIDs)
}

// linkedWorkDeletionExecutions 沿父子关系查找仍由外部会话接续的工作，包括已结案工单的子单。
func linkedWorkDeletionExecutions(db *gorm.DB, chatIDs, conversationIDs []string) ([]WorkDeletionExecution, error) {
	local := make(map[string]bool, len(chatIDs))
	for _, id := range chatIDs {
		local[id] = true
	}
	const fields = "id, work_chat_id, generation, status, current_execution_id, pending_execution_id, delegation_failed, parent_ticket_id, parent_generation, parent_execution_id, created_at"
	var level []models.WorkTicket
	for batch := range slices.Chunk(chatIDs, 100) {
		var roots []models.WorkTicket
		if err := db.Select(fields).Where("work_chat_id IN ?", batch).Find(&roots).Error; err != nil {
			return nil, databaseError("read_chat_work_deletion_roots", "", err)
		}
		level = append(level, roots...)
	}
	for batch := range slices.Chunk(conversationIDs, 100) {
		var roots []models.WorkTicket
		if err := db.Select(fields).Where("origin_kind = ? AND origin_id IN ?", constants.WorkTicketOriginMain, batch).Find(&roots).Error; err != nil {
			return nil, databaseError("read_conversation_work_deletion_roots", "", err)
		}
		level = append(level, roots...)
	}
	if err := checkExternalWorkReturnReaders(db, level); err != nil {
		return nil, err
	}
	seen := make(map[string]bool, len(level))
	var executions []WorkDeletionExecution
	executionTickets := make(map[string]models.WorkTicket)
	for len(level) != 0 {
		var parents []string
		for _, ticket := range level {
			if seen[ticket.ID] {
				continue
			}
			seen[ticket.ID] = true
			parents = append(parents, ticket.ID)
			if ticket.WorkChatID == "" || local[ticket.WorkChatID] {
				continue
			}
			if ticket.PendingExecutionID != "" || ticket.Status == constants.WorkTicketStatusActive || ticket.Status == constants.WorkTicketStatusWaiting ||
				(ticket.Status == constants.WorkTicketStatusBlocked && !ticket.DelegationFailed) {
				return nil, status_error.TeamConversationLinkedWorkActive
			}
			if ticket.CurrentExecutionID != "" {
				executions = append(executions, WorkDeletionExecution{ChatID: ticket.WorkChatID, ExecutionID: ticket.CurrentExecutionID})
				executionTickets[ticket.CurrentExecutionID] = ticket
			}
		}
		level = nil
		for batch := range slices.Chunk(parents, 100) {
			var children []models.WorkTicket
			if err := db.Select(fields).Where("parent_ticket_id IN ?", batch).Find(&children).Error; err != nil {
				return nil, databaseError("read_linked_work_deletion_children", "", err)
			}
			level = append(level, children...)
		}
	}
	for batch := range slices.Chunk(executions, 100) {
		ids := make([]string, 0, len(batch))
		for _, ref := range batch {
			ids = append(ids, ref.ExecutionID)
		}
		var inputs []models.WorkTicketInput
		if err := db.Select("execution_id", "ticket_id", "work_chat_id", "generation").Where("execution_id IN ? AND confirmed_at IS NOT NULL AND finished_at IS NOT NULL", ids).Find(&inputs).Error; err != nil {
			return nil, databaseError("read_linked_work_deletion_settlement", "", err)
		}
		settled := make(map[string]string, len(inputs))
		for _, input := range inputs {
			ticket := executionTickets[input.ExecutionID]
			if ticket.ID == input.TicketID && ticket.Generation == input.Generation {
				settled[input.ExecutionID] = input.WorkChatID
			}
		}
		for i, ref := range batch {
			batch[i].Settled = settled[ref.ExecutionID] == ref.ChatID
		}
	}
	return executions, nil
}

// checkExternalWorkReturnReaders 保留其他会话的父工单仍需消费的子单和回件。
func checkExternalWorkReturnReaders(db *gorm.DB, deleting []models.WorkTicket) error {
	local := make(map[string]bool, len(deleting))
	for _, child := range deleting {
		local[child.ID] = true
	}
	var external []models.WorkTicket
	for _, child := range deleting {
		if child.ParentTicketID != "" && !local[child.ParentTicketID] {
			external = append(external, child)
		}
	}
	for batch := range slices.Chunk(external, 100) {
		var parentIDs []string
		var keys [][]any
		for _, child := range batch {
			parentIDs = append(parentIDs, child.ParentTicketID)
			keys = append(keys, []any{child.ParentTicketID, child.ParentGeneration})
		}
		var readers []models.WorkTicket
		if err := db.Select("id", "generation", "awaiting_delegation_returns", "current_execution_id").
			Where("id IN ? AND (id, generation) IN ? AND (awaiting_delegation_returns = 1 OR current_execution_id <> '')", parentIDs, keys).Find(&readers).Error; err != nil {
			return databaseError("read_linked_work_deletion_return_readers", "", err)
		}
		if len(readers) == 0 {
			continue
		}
		if err := checkUnconsumedWorkReturns(db, batch, readers); err != nil {
			return err
		}
	}
	return nil
}

// checkUnconsumedWorkReturns 按委派批次的持久接纳顺序排除已被父单消费的子单。
func checkUnconsumedWorkReturns(db *gorm.DB, children, parents []models.WorkTicket) error {
	protected, err := activeReturnConsumers(db, parents)
	if err != nil {
		return err
	}
	parentIDs := make([]string, 0, len(parents))
	generation := make(map[string]int64, len(parents))
	var activeExecutions []string
	for _, parent := range parents {
		if executionID := protected[parent.ID]; executionID != "" {
			activeExecutions = append(activeExecutions, executionID)
		} else if !parent.AwaitingDelegationReturns {
			continue
		}
		parentIDs = append(parentIDs, parent.ID)
		generation[parent.ID] = parent.Generation
	}
	if len(parentIDs) == 0 {
		return nil
	}
	var consumption []models.WorkTicketInput
	query := db.Select("ticket_id, MAX(confirmed_at) AS confirmed_at").Where("ticket_id IN ? AND consumes_delegation_returns = 1 AND confirmed_at IS NOT NULL", parentIDs)
	if len(activeExecutions) != 0 {
		// 续跑已接纳回件，但模型仍按引用读取正文。它结束前保留自己刚接纳的那一批。
		query = query.Where("execution_id NOT IN ?", activeExecutions)
	}
	if err := query.Group("ticket_id").Find(&consumption).Error; err != nil {
		return databaseError("read_linked_work_deletion_consumption", "", err)
	}
	cutoffs := make(map[string]int64, len(consumption))
	for _, input := range consumption {
		cutoffs[input.TicketID] = *input.ConfirmedAt
	}
	var executions []string
	executionParents := make(map[string]string)
	for _, child := range children {
		parentGeneration, exists := generation[child.ParentTicketID]
		if !exists || parentGeneration != child.ParentGeneration {
			continue
		}
		cutoff, consumed := cutoffs[child.ParentTicketID]
		if !consumed || (child.ParentExecutionID == "" && child.CreatedAt >= cutoff) {
			return status_error.TeamConversationLinkedWorkActive
		}
		if child.ParentExecutionID != "" {
			executions = append(executions, child.ParentExecutionID)
			executionParents[child.ParentExecutionID] = child.ParentTicketID
		}
	}
	if len(executions) == 0 {
		return nil
	}
	var inputs []models.WorkTicketInput
	if err := db.Select("execution_id", "ticket_id", "confirmed_at").Where("execution_id IN ? AND ticket_id IN ? AND confirmed_at IS NOT NULL", executions, parentIDs).
		Find(&inputs).Error; err != nil {
		return databaseError("read_linked_work_deletion_parent_executions", "", err)
	}
	for _, input := range inputs {
		if executionParents[input.ExecutionID] == input.TicketID && *input.ConfirmedAt >= cutoffs[input.TicketID] {
			return status_error.TeamConversationLinkedWorkActive
		}
	}
	return nil
}

// activeReturnConsumers 核对父工单的准确当前回合是否仍会读取刚接纳的回件。
func activeReturnConsumers(db *gorm.DB, parents []models.WorkTicket) (map[string]string, error) {
	byExecution := make(map[string]models.WorkTicket, len(parents))
	var executionIDs []string
	for _, parent := range parents {
		if parent.CurrentExecutionID != "" {
			executionIDs = append(executionIDs, parent.CurrentExecutionID)
			byExecution[parent.CurrentExecutionID] = parent
		}
	}
	if len(executionIDs) == 0 {
		return nil, nil
	}
	var inputs []models.WorkTicketInput
	if err := db.Select("execution_id", "ticket_id", "generation").Where("execution_id IN ? AND consumes_delegation_returns = 1 AND confirmed_at IS NOT NULL AND finished_at IS NULL", executionIDs).
		Find(&inputs).Error; err != nil {
		return nil, databaseError("read_linked_work_deletion_active_consumers", "", err)
	}
	protected := make(map[string]string, len(inputs))
	for _, input := range inputs {
		parent := byExecution[input.ExecutionID]
		if parent.ID == input.TicketID && parent.Generation == input.Generation {
			protected[parent.ID] = input.ExecutionID
		}
	}
	return protected, nil
}

func (c *workTicketController) PendingConclusionsForChats(ctx context.Context, chatIDs []string) ([]models.WorkTicketReport, error) {
	var rows []models.WorkTicketReport
	db := controllerDB(ctx, c.db)
	inputs := db.Model(&models.WorkTicketInput{}).Select("execution_id").
		Where("origin_kind = ? AND origin_id IN ? AND confirmed_at IS NOT NULL", constants.WorkTicketOriginChat, chatIDs)
	if err := db.Where("execution_id IN (?) AND message_id = '' AND status = ?", inputs, constants.WorkTicketStatusCompleted).
		Order("id").Find(&rows).Error; err != nil {
		return nil, databaseError("list_conclusions_for_origin_deletion", "", err)
	}
	return rows, nil
}

func (c *workTicketController) PreserveDeletedOriginReceipt(ctx context.Context, report models.WorkTicketReport) error {
	result := controllerDB(ctx, c.db).Model(&models.WorkTicketReport{}).
		Where("id = ? AND (message_id = '' OR message_id = ?) AND delivery_conversation_id = ''", report.ID, report.MessageID).
		UpdateColumns(map[string]any{"message_id": report.MessageID, "delivery_conversation_id": report.DeliveryConversationID})
	return workTicketChanged(result, "preserve_deleted_origin_report_receipt", report.ID)
}

func (c *workTicketController) MarkOrdinaryTicketOriginDeleted(ctx context.Context, origin models.Chat) error {
	result := controllerDB(ctx, c.db).Model(&models.WorkTicket{}).
		Where("origin_kind = ? AND origin_id = ? AND transferred = ? AND parent_ticket_id = '' AND deleted_origin IS NULL",
			constants.WorkTicketOriginChat, origin.ID, true).
		Select("deleted_origin").UpdateColumns(&models.WorkTicket{
		DeletedOrigin: &models.WorkTicketDeletedOrigin{WakerID: origin.WakerID, Title: origin.Title},
	})
	if result.Error != nil {
		return databaseError("mark_work_ticket_origin_deleted", origin.ID, result.Error)
	}
	return nil
}

// deleteChatWorkTickets 保留删除事务已核实的结案回执及其关联，其余工单事实随原记录清理。
func deleteChatWorkTickets(db *gorm.DB, chatID string) error {
	tickets := db.Model(&models.WorkTicket{}).Select("id").Where("work_chat_id = ?", chatID).
		Where("NOT (transferred = 1 AND current_execution_id = '' AND status IN ?)",
			[]constants.WorkTicketStatus{constants.WorkTicketStatusActive, constants.WorkTicketStatusBlocked})
	if err := db.Where("ticket_id IN (?) AND delivery_conversation_id = ''", tickets).Delete(&models.WorkTicketReport{}).Error; err != nil {
		return databaseError("delete_work_ticket_reports", chatID, err)
	}
	retainedReports := db.Model(&models.WorkTicketReport{}).Where("ticket_id IN (?) AND delivery_conversation_id <> ''", tickets)
	if err := db.Where("ticket_id IN (?) AND execution_id NOT IN (?)", tickets, retainedReports.Select("execution_id")).Delete(&models.WorkTicketInput{}).Error; err != nil {
		return databaseError("delete_work_ticket_inputs", chatID, err)
	}
	inputs := db.Model(&models.WorkTicketInput{}).Select("1").Where("ticket_id = work_ticket_attempts.ticket_id AND generation = work_ticket_attempts.generation")
	if err := db.Where("ticket_id IN (?) AND NOT EXISTS (?)", tickets, inputs).Delete(&models.WorkTicketAttempt{}).Error; err != nil {
		return databaseError("delete_work_ticket_attempts", chatID, err)
	}
	if err := db.Where("id IN (?) AND id NOT IN (?)", tickets, retainedReports.Select("ticket_id")).Delete(&models.WorkTicket{}).Error; err != nil {
		return databaseError("delete_chat_work_tickets", chatID, err)
	}
	return nil
}
