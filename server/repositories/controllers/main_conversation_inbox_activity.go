package controllers

import (
	"context"
	"encoding/json"
	"maps"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// PendingPartnerMessages 只返回发件方自己的消息标识和对方是否正在处理这封信。
func (c *MainConversationController) PendingPartnerMessages(ctx context.Context, conversationID string) ([]models.PendingPartnerMessage, error) {
	bySender, err := pendingPartnerMessages(controllerDB(ctx, c.db), []string{conversationID})
	return bySender[conversationID], err
}

// 从未结束的工作反查发件，避免翻页丢失等待，也不让旧的无回信记录永久占用头像。
func pendingPartnerMessages(db *gorm.DB, senders []string) (map[string][]models.PendingPartnerMessage, error) {
	running, err := partnerLiveExecutions(db)
	if err != nil || len(running) == 0 {
		return nil, err
	}
	inbox, err := pendingInboxOrigins(db, running)
	if err != nil || len(inbox) == 0 {
		return nil, err
	}
	// 只返回发件方保留的公开消息，双方任一侧清空历史后都不再展示。
	ids := slices.Collect(maps.Keys(inbox))
	encoded, _ := json.Marshal(ids)
	var sent []models.MainConversationMessage
	if err := db.Model(&models.MainConversationMessage{}).Select("id,conversation_id,partner_message_id").
		Where("id IN (?)", db.Model(&models.MainConversationMessage{}).Select("partner_message_id").
			Where("id IN (SELECT value FROM json_each(?)) AND partner_conversation_id IN ? AND removed_at = 0", string(encoded), senders)).
		Where("role = ? AND removed_at = 0", constants.MainConversationPartnerSentRole).Order("sequence").Find(&sent).Error; err != nil {
		return nil, databaseError("read_partner_pending_messages", "", err)
	}
	result := make(map[string][]models.PendingPartnerMessage)
	for _, row := range sent {
		result[row.ConversationID] = append(result[row.ConversationID], models.PendingPartnerMessage{MessageID: row.ID, Running: inbox[row.PartnerMessageID]})
	}
	return result, nil
}

// partnerLiveExecutions 从活跃索引读取候选，队列交接与实际启动短暂重合时以运行状态为准。
func partnerLiveExecutions(db *gorm.DB) (map[string]bool, error) {
	// 排队、待审批和等待子单都保留等待提示。只有正在运行的来源播放思考动效。
	var live []struct {
		// ID 是队列预留或来源正在使用的执行标识。
		ID string
		// Running 表示这一轮当前正在处理输入。
		Running bool
	}
	queued := db.Table("main_conversation_inputs INDEXED BY idx_main_input_open").Select("execution_id AS id, 0 AS running").Where(openMainInputs)
	active := db.Table("chats INDEXED BY idx_chats_active_execution_id").Select("active_execution_id AS id, NOT (waiting_approval OR waiting_elicitation) AS running").
		Where("active_execution_id > '' AND hidden_from_waker_history = 1")
	waiting := db.Table("work_tickets INDEXED BY idx_work_ticket_open_origin").Select("current_execution_id AS id, 0 AS running").
		Where(openMainDispatchRoot).
		Where("origin_kind = ? AND awaiting_delegation_returns = 1 AND status IN ?", constants.WorkTicketOriginMain, []constants.WorkTicketStatus{constants.WorkTicketStatusActive, constants.WorkTicketStatusWaiting})
	if err := db.Raw("? UNION ALL ? UNION ALL ?", queued, active, waiting).Scan(&live).Error; err != nil {
		return nil, databaseError("read_partner_live_work", "", err)
	}
	if len(live) == 0 {
		return nil, nil
	}
	running := make(map[string]bool, len(live))
	for _, work := range live {
		running[work.ID] = running[work.ID] || work.Running
	}
	return running, nil
}

// pendingInboxOrigins 将收件和独立派工统一定位到原来信。只读取身份，不读取收件方正文。
func pendingInboxOrigins(db *gorm.DB, running map[string]bool) (map[string]bool, error) {
	encoded, _ := json.Marshal(slices.Collect(maps.Keys(running)))
	ids := string(encoded)
	// 首次执行与公开消息同号。工单续跑和失败回报各自保留原回址。
	var anchors []struct {
		// ExecutionID 是本轮执行。
		ExecutionID string
		// MessageID 是来信或由它发起的交办。
		MessageID string
	}
	tickets := db.Model(&models.WorkTicketInput{}).Select("execution_id, main_reply_message_id AS message_id").
		Where("execution_id IN (SELECT value FROM json_each(?)) AND consumes_delegation_returns = 1 AND main_reply_message_id <> ''", ids)
	failures := db.Model(&models.MainConversationInput{}).Select("execution_id,public_reply_id AS message_id").
		Where("public_message_id IN (SELECT value FROM json_each(?)) AND entry_point = ?", ids, models.MainConversationDispatchFailure)
	if err := db.Raw("? UNION ALL ?", tickets, failures).Scan(&anchors).Error; err != nil {
		return nil, databaseError("read_partner_return_anchors", "", err)
	}
	if len(anchors) > 0 {
		for _, anchor := range anchors {
			running[anchor.MessageID] = running[anchor.MessageID] || running[anchor.ExecutionID]
		}
		encoded, _ = json.Marshal(slices.Collect(maps.Keys(running)))
	}
	answered := db.Table("main_conversation_messages AS answer INDEXED BY idx_main_conversation_messages_reply_to_message_id").Select("1").
		Where("answer.reply_to_message_id = main_conversation_messages.id AND answer.conversation_id = main_conversation_messages.conversation_id").
		Where("answer.role = ? AND answer.progress_only = 0 AND answer.source_read_only = 0 AND answer.admission_pending = 0", constants.MessageRoleAssistant)
	var origins []struct {
		// MessageID 是来信或独立交办的公开消息。
		MessageID string
		// InboxID 是接收方的原来信。
		InboxID string
	}
	err := db.Model(&models.MainConversationMessage{}).
		Select("id AS message_id, CASE WHEN role = ? THEN id ELSE reply_to_message_id END AS inbox_id", constants.MessageRoleUser).
		Where("id IN (SELECT value FROM json_each(?)) AND removed_at = 0", string(encoded)).
		Where("(role = ? AND partner_message_id <> '') OR ("+models.MainConversationDispatchAssignmentPredicate+")", constants.MessageRoleUser).
		Where("NOT EXISTS (?)", answered).Find(&origins).Error
	if err != nil {
		return nil, databaseError("read_partner_inbox_origins", "", err)
	}
	// 同一封来信的多个交办分别结算，发件行只展示一次。
	inbox := make(map[string]bool, len(origins))
	for _, origin := range origins {
		inbox[origin.InboxID] = inbox[origin.InboxID] || running[origin.MessageID]
	}
	return inbox, nil
}

// publishInboxActivity 只通知相关发件方刷新。已交付的回信由公开消息事件通知。
func publishInboxActivity(ctx context.Context, database *gorm.DB, executions ...string) {
	if _, enabled := database.Get(eventPublisherSetting); !enabled {
		return
	}
	db := controllerDB(ctx, database)
	changed := make(map[string]bool, len(executions))
	for _, id := range executions {
		if id != "" {
			changed[id] = true
		}
	}
	inbox, err := pendingInboxOrigins(db, changed)
	if err != nil || len(inbox) == 0 {
		return
	}
	ids := slices.Collect(maps.Keys(inbox))
	var senders []string
	if err := db.Model(&models.MainConversationMessage{}).Where("id IN ? AND partner_waker_id <> '' AND removed_at = 0", ids).Distinct().Pluck("partner_waker_id", &senders).Error; err != nil {
		_ = databaseError("read_pending_inbox_senders", "", err)
		return
	}
	for _, sender := range senders {
		publishCommittedChange(ctx, database, constants.MainConversationEventTopic, eventsResource("waker", sender))
	}
}
