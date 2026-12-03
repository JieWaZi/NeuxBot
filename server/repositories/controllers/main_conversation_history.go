package controllers

import (
	"context"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// PartnerHistoryVersion 返回当前主时间线的写入上界，包含已移除行以避免重放旧确认。
func (c *MainConversationController) PartnerHistoryVersion(ctx context.Context, conversationID string) (int64, error) {
	var sequence int64
	err := controllerDB(ctx, c.db).Model(&models.MainConversationMessage{}).
		Where("conversation_id = ?", conversationID).Select("COALESCE(MAX(sequence), 0)").Scan(&sequence).Error
	if err != nil {
		return 0, databaseError("main_history_version", conversationID, err)
	}
	return sequence, nil
}

// GuardPartnerHistory 排除仍在排队、运行或等待处理的公开工作。
func (c *MainConversationController) GuardPartnerHistory(ctx context.Context, conversationID string) error {
	active, err := c.ActiveWork(ctx, conversationID)
	if err != nil {
		return err
	}
	if len(active) > 0 {
		return status_error.ChatHasActiveExecution
	}
	return c.GuardPartnerQueue(ctx, conversationID, "")
}

// GuardPartnerQueue 核对指定来源，或整个会话，是否仍有未结算的输入。
func (c *MainConversationController) GuardPartnerQueue(ctx context.Context, conversationID, chatID string) error {
	var pending []int64
	db := controllerDB(ctx, c.db)
	query := db.Model(&models.MainConversationInput{}).Where("conversation_id = ?", conversationID).Where(openMainInputs)
	if chatID != "" {
		var active []string
		if err := db.Model(&models.Chat{}).Where("id = ? AND active_execution_id <> ''", chatID).Limit(1).Pluck("id", &active).Error; err != nil {
			return databaseError("guard_partner_default_activity", conversationID, err)
		}
		if len(active) > 0 {
			return status_error.ChatHasActiveExecution
		}
		query = query.Where("work_chat_id = ?", chatID)
	}
	if err := query.Limit(1).Pluck("sequence", &pending).Error; err != nil {
		return databaseError("guard_main_history", conversationID, err)
	}
	if len(pending) > 0 {
		return status_error.ChatHasActiveExecution
	}
	return nil
}

// PartnerDefaultChatIDs 枚举当前与历史默认 Chat，独立工作范围拥有自己的生命周期。
func (c *MainConversationController) PartnerDefaultChatIDs(ctx context.Context, conversationID, wakerID string) ([]string, error) {
	var sources []string
	err := controllerDB(ctx, c.db).Model(&models.MainConversationWork{}).
		Where("conversation_id = ? AND waker_id = ? AND (scope_key = ? OR scope_key LIKE ?)", conversationID, wakerID, models.MainConversationDefaultScope, models.MainConversationDefaultScope+":retired:%").
		Order("work_chat_id").Pluck("work_chat_id", &sources).Error
	if err != nil {
		return nil, databaseError("list_default_history", conversationID, err)
	}
	return sources, nil
}

// ClearPartnerHistory 在 Chat 删除事务内移除时间线可见内容并保留原提交身份。
func (c *MainConversationController) ClearPartnerHistory(ctx context.Context, conversation models.MainConversation, version int64) error {
	db := controllerDB(ctx, c.db)
	now := time.Now().UnixMilli()
	result := db.Model(&models.MainConversationMessage{}).
		Where("conversation_id = ? AND sequence <= ?", conversation.ID, version).
		Updates(map[string]any{"removed_at": gorm.Expr("CASE WHEN removed_at = 0 THEN ? ELSE removed_at END", now), "content": ""})
	if result.Error != nil {
		return databaseError("clear_main_history", conversation.ID, result.Error)
	}
	if err := db.Model(&models.MainConversationInput{}).
		Where("conversation_id = ? AND (private_source = 0 OR default_conversation = 1) AND status IN (?, ?)", conversation.ID, constants.MainConversationInputAccepted, constants.MainConversationInputFailed).
		Updates(map[string]any{"history_removed": true, "public_content": "", "input": gorm.Expr("json_object('submissionId', COALESCE(json_extract(input, '$.submissionId'), ''))")}).Error; err != nil {
		return databaseError("clear_main_input_history", conversation.ID, err)
	}
	if err := db.Model(&models.MainConversation{}).Where("id = ?", conversation.ID).
		UpdateColumn("history_generation", gorm.Expr("history_generation + 1")).Error; err != nil {
		return databaseError("clear_main_history_generation", conversation.ID, err)
	}
	publishCommittedChange(ctx, c.db, "reading", eventsResource(string(constants.WorkOwnerKindMainConversation), conversation.ID))
	c.PublishPartnerDefaultChanged(ctx, conversation)
	c.publishReadingAttention(ctx, conversation.ID, conversation.SubjectType, conversation.SubjectID)
	return nil
}

// PublishPartnerDefaultChanged 通知原会话查询刷新当前默认来源。
func (c *MainConversationController) PublishPartnerDefaultChanged(ctx context.Context, conversation models.MainConversation) {
	publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource(conversation.SubjectType, conversation.SubjectID))
}
