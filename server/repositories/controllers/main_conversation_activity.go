package controllers

import (
	"context"
	"encoding/json"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// ActiveWork 读取本会话当前回合及其公开发言状态，独立于消息分页。
func (c *MainConversationController) ActiveWork(ctx context.Context, conversationID string) ([]models.MainConversationActivity, error) {
	db := controllerDB(ctx, c.db)
	result, err := activeMainWork(db, []string{conversationID})
	active := result[conversationID]
	if err != nil || len(active) == 0 {
		return []models.MainConversationActivity{}, err
	}

	executions := make([]string, 0, len(active))
	bySourceExecution := make(map[[2]string]int, len(active))
	for i, work := range active {
		executions = append(executions, work.ExecutionID)
		bySourceExecution[[2]string{work.WorkChatID, work.ExecutionID}] = i
	}
	encoded, _ := json.Marshal(executions)
	var public []models.MainConversationActivity
	// 已预留输入可确定来源范围。输入标识和发言状态只取已确认记录。
	if err := db.Table("main_conversation_messages INDEXED BY idx_main_conversation_messages_source_execution_id").
		Select("source_chat_id AS work_chat_id, source_execution_id AS execution_id, "+
			"MAX(role = ? AND id = source_execution_id AND admission_pending = 0) AS from_main, "+
			"MAX(role = ? AND default_conversation = 1) AS default_conversation, "+
			"COALESCE(MAX(CASE WHEN role = ? AND admission_pending = 0 AND removed_at = 0 AND id = source_execution_id THEN id END), "+
			"MAX(CASE WHEN role = ? AND admission_pending = 0 AND removed_at = 0 THEN id ELSE '' END)) AS input_message_id, "+
			"MAX("+mainPublicAnswer+" AND admission_pending = 0) AS has_public_reply",
			constants.MessageRoleUser, constants.MessageRoleUser, constants.MessageRoleUser, constants.MessageRoleUser).
		Where("conversation_id = ? AND source_execution_id IN (SELECT value FROM json_each(?))", conversationID, string(encoded)).
		Group("source_chat_id, source_execution_id").Find(&public).Error; err != nil {
		return nil, databaseError("active_main_work_publications", conversationID, err)
	}
	for _, row := range public {
		if i, ok := bySourceExecution[[2]string{row.WorkChatID, row.ExecutionID}]; ok {
			active[i].FromMain, active[i].InputMessageID, active[i].HasPublicReply = row.FromMain, row.InputMessageID, row.HasPublicReply
			active[i].DefaultConversation = row.DefaultConversation
		}
	}
	if err := applyMainWorkInputAnchors(db, conversationID, active); err != nil {
		return nil, err
	}
	return active, nil
}

// WaitingMainReplyInputs 读取正在等待直属回件的根工单输入，供时间线延续等待提示。
func (c *MainConversationController) WaitingMainReplyInputs(ctx context.Context, conversationID string, defaultConversation bool) ([]string, error) {
	db := controllerDB(ctx, c.db)
	parents := db.Model(&models.WorkTicket{}).Select("current_execution_id").
		Where("origin_kind = ? AND origin_id = ? AND parent_ticket_id = '' AND awaiting_delegation_returns = 1",
			constants.WorkTicketOriginMain, conversationID).
		Where("status IN ?", []constants.WorkTicketStatus{constants.WorkTicketStatusActive, constants.WorkTicketStatusWaiting})
	var ids []string
	anchors := db.Model(&models.MainConversationMessage{}).Select("id").
		Where("id = "+activitySourceMessage).
		Where("conversation_id = ? AND default_conversation = ? AND removed_at = 0 AND admission_pending = 0", conversationID, defaultConversation).
		Where("role = ? OR ("+models.MainConversationDispatchAssignmentPredicate+")", constants.MessageRoleUser)
	if err := db.Model(&models.WorkTicketInput{}).
		Where("execution_id IN (?) AND origin_kind = ? AND origin_id = ? AND confirmed_at IS NOT NULL",
			parents, constants.WorkTicketOriginMain, conversationID).
		Where("EXISTS (?)", anchors).
		Distinct().Pluck(activitySourceMessage, &ids).Error; err != nil {
		return nil, databaseError("read_main_reply_wait_inputs", conversationID, err)
	}
	return ids, nil
}

func applyMainWorkInputAnchors(db *gorm.DB, conversationID string, active []models.MainConversationActivity) error {
	var executions []string
	for _, work := range active {
		if work.InputMessageID == "" && !work.FromMain {
			executions = append(executions, work.ExecutionID)
		}
	}
	if len(executions) == 0 {
		return nil
	}
	encoded, _ := json.Marshal(executions)
	var inputs []models.WorkTicketInput
	if err := db.Select("execution_id", "work_chat_id", "main_reply_message_id").
		Where("origin_kind = ? AND origin_id = ? AND confirmed_at IS NOT NULL AND main_reply_message_id <> ''", constants.WorkTicketOriginMain, conversationID).
		Where("execution_id IN (SELECT value FROM json_each(?))", string(encoded)).Find(&inputs).Error; err != nil {
		return databaseError("read_active_main_work_anchors", conversationID, err)
	}
	if len(inputs) == 0 {
		return nil
	}
	byExecution := make(map[[2]string]string, len(inputs))
	anchorIDs := make([]string, 0, len(inputs))
	for _, input := range inputs {
		byExecution[[2]string{input.WorkChatID, input.ExecutionID}] = input.MainReplyMessageID
		anchorIDs = append(anchorIDs, input.MainReplyMessageID)
	}
	encoded, _ = json.Marshal(anchorIDs)
	var anchors []models.MainConversationMessage
	if err := db.Select("id", "source_chat_id", "default_conversation", "removed_at").
		Where("conversation_id = ? AND admission_pending = 0", conversationID).
		Where("role = ? OR (role = ? AND progress_only = 1 AND admission_submission_id <> '')", constants.MessageRoleUser, constants.MessageRoleAssistant).
		Where("id IN (SELECT value FROM json_each(?))", string(encoded)).Find(&anchors).Error; err != nil {
		return databaseError("read_active_main_work_anchor_messages", conversationID, err)
	}
	byID := make(map[string]models.MainConversationMessage, len(anchors))
	for _, row := range anchors {
		byID[row.ID] = row
	}
	for i := range active {
		work := &active[i]
		row := byID[byExecution[[2]string{work.WorkChatID, work.ExecutionID}]]
		if row.ID == "" || row.SourceChatID != work.WorkChatID {
			continue
		}
		work.DefaultConversation = row.DefaultConversation
		if row.RemovedAt == 0 {
			work.InputMessageID = row.ID
		}
	}
	return nil
}

// activeMainWork 一次读取当前范围内活动的来源；尚未物化或已结束的工作不形成状态。
func activeMainWork(db *gorm.DB, conversationIDs []string) (map[string][]models.MainConversationActivity, error) {
	result := map[string][]models.MainConversationActivity{}
	if len(conversationIDs) == 0 {
		return result, nil
	}
	owned := db.Model(&models.MainConversationWork{}).Select("work_chat_id").Where("conversation_id IN ?", conversationIDs)
	var active []models.MainConversationActivity
	err := db.Model(&models.Chat{}).Select("id AS work_chat_id, title, last_runtime_id AS runtime_id, active_execution_id AS execution_id, waker_id AS source_waker_id, waiting_approval, waiting_elicitation, "+
		"CASE WHEN waiting_approval THEN COALESCE(json_array_length(NULLIF(pending_approvals,'')),0) ELSE 0 END + "+
		"CASE WHEN waiting_elicitation THEN COALESCE(json_array_length(NULLIF(pending_elicitations,'')),0) ELSE 0 END AS request_count").
		Where("id IN (?) AND hidden_from_waker_history = ? AND active_execution_id <> ''", owned, true).Order("id").Find(&active).Error
	if err != nil {
		return nil, databaseError("active_main_work", "", err)
	}
	if len(active) == 0 {
		return result, nil
	}
	ids := make([]string, 0, len(active))
	for _, work := range active {
		ids = append(ids, work.WorkChatID)
	}
	encoded, _ := json.Marshal(ids)
	var sources []models.MainConversationWork
	if err := db.Select("conversation_id", "work_chat_id", "waker_id", "scope_key").Where("work_chat_id IN (SELECT value FROM json_each(?))", string(encoded)).Find(&sources).Error; err != nil {
		return nil, databaseError("active_main_work_owners", "", err)
	}
	owners := make(map[string]models.MainConversationWork, len(sources))
	for _, source := range sources {
		owners[source.WorkChatID] = source
	}
	var waitingSources []models.MainConversationWork
	for _, work := range active {
		if source := owners[work.WorkChatID]; source.ConversationID != "" && (work.WaitingApproval || work.WaitingElicitation) {
			waitingSources = append(waitingSources, source)
		}
	}
	waiting, err := mainWorkRequestTargets(db, waitingSources)
	if err != nil {
		return nil, err
	}
	for _, work := range active {
		if target, hasRequest := waiting[work.WorkChatID]; hasRequest && !target.Authorized {
			continue
		}
		if source := owners[work.WorkChatID]; source.ConversationID != "" && source.WakerID == work.SourceWakerID {
			work.DefaultSource = source.ScopeKey == models.MainConversationDefaultScope
			result[source.ConversationID] = append(result[source.ConversationID], work)
		}
	}
	return result, nil
}

// mainWorkCounts 为侧栏提供正在运行的来源数和待交接工作，待答请求由看板统一统计。
func mainWorkCounts(db *gorm.DB, subjects []string) (map[string]MainConversationSubjectActivity, error) {
	var convs []models.MainConversation
	if err := db.Select("id", "subject_id", "subject_type").Where("subject_type IN ? AND subject_id IN ? AND scope_id = ''", []string{"waker", "team"}, subjects).Find(&convs).Error; err != nil {
		return nil, databaseError("main_work_subjects", "", err)
	}
	ids := make([]string, 0, len(convs))
	for _, conv := range convs {
		ids = append(ids, conv.ID)
	}
	active, err := activeMainWork(db, ids)
	if err != nil {
		return nil, err
	}
	pending := make(map[string]bool, len(ids))
	if len(ids) != 0 {
		inbox, err := pendingPartnerMessages(db, ids)
		if err != nil {
			return nil, err
		}
		for id := range inbox {
			pending[id] = true
		}
		var queued []string
		if err := db.Model(&models.MainConversationInput{}).Where("conversation_id IN ?", ids).
			Where(openMainInputs).Distinct("conversation_id").Pluck("conversation_id", &queued).Error; err != nil {
			return nil, databaseError("main_work_pending_inputs", "", err)
		}
		for _, id := range queued {
			pending[id] = true
		}
		delegations := db.Model(&models.WorkTicket{}).Select("1").
			Where("work_chat_id = main_conversation_work.work_chat_id AND owner_waker_id = main_conversation_work.waker_id").
			Where("(parent_ticket_id <> '' AND current_execution_id = '' AND status = ?) OR (awaiting_delegation_returns AND status = ?)",
				constants.WorkTicketStatusActive, constants.WorkTicketStatusWaiting)
		var pendingDelegations []string
		if err := db.Model(&models.MainConversationWork{}).Where("conversation_id IN ? AND EXISTS (?)", ids, delegations).
			Distinct("conversation_id").Pluck("conversation_id", &pendingDelegations).Error; err != nil {
			return nil, databaseError("main_work_pending_delegations", "", err)
		}
		for _, id := range pendingDelegations {
			pending[id] = true
		}
	}
	counts := make(map[string]MainConversationSubjectActivity, len(convs))
	for _, conv := range convs {
		summary := MainConversationSubjectActivity{SubjectType: conv.SubjectType, HasPendingInput: pending[conv.ID]}
		for _, work := range active[conv.ID] {
			if !work.WaitingApproval && !work.WaitingElicitation {
				if summary.RunningChats == nil {
					summary.RunningChats = make(map[string]bool)
				}
				summary.RunningChats[work.WorkChatID] = true
			}
		}
		counts[conv.SubjectID] = summary
	}
	return counts, nil
}

// mainWorkSubject 按已授权的来源及实际执行者读取事件应通知的公开主体。
func mainWorkSubject(db *gorm.DB, chatID, wakerID string) (models.MainConversation, error) {
	var owner models.MainConversation
	source := db.Model(&models.MainConversationWork{}).Select("conversation_id").Where("work_chat_id=? AND waker_id=?", chatID, wakerID)
	err := db.Select("id", "subject_id", "subject_type").Where("id IN (?)", source).Limit(1).Find(&owner).Error
	return owner, err
}
