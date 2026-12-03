package controllers

import (
	"context"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

func listTeamConversations(db *gorm.DB, teamID string, before int64, beforeID string, limit int, titleQuery []string) ([]models.Chat, error) {
	query := db.Model(&models.MainConversation{}).
		Where("subject_type = 'team' AND subject_id = ? AND scope_id <> '' AND removed_at = 0 AND updated_at > 0", teamID)
	if len(titleQuery) != 0 && titleQuery[0] != "" {
		query = query.Where("instr(lower(title), lower(?)) > 0", titleQuery[0])
	}
	if before != 0 {
		query = query.Where("updated_at < ? OR (updated_at = ? AND id < ?)", before, before, beforeID)
	}
	var rows []models.MainConversation
	if err := query.Order("updated_at DESC, id DESC").Limit(limit).Find(&rows).Error; err != nil {
		return nil, databaseError("list_team_conversations", teamID, err)
	}
	if len(rows) == 0 {
		return nil, nil
	}
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	activity, err := activeMainWork(db, ids)
	if err != nil {
		return nil, err
	}
	result := make([]models.Chat, 0, len(rows))
	for _, row := range rows {
		item := models.Chat{ID: row.ID, TeamID: teamID, TeamConversation: true, Title: row.Title, UpdatedAt: row.UpdatedAt, ProjectID: row.ProjectID, ProjectName: row.ProjectName}
		for _, work := range activity[row.ID] {
			item.ActiveExecutionID = work.ExecutionID
			item.WaitingApproval = item.WaitingApproval || work.WaitingApproval
			item.WaitingElicitation = item.WaitingElicitation || work.WaitingElicitation
		}
		result = append(result, item)
	}
	return result, nil
}

func touchTeamConversation(db *gorm.DB, msg models.MainConversationMessage) error {
	fields := map[string]any{"updated_at": gorm.Expr("MAX(updated_at, ?)", msg.CreatedAt)}
	if msg.Role == string(constants.MessageRoleUser) {
		line, _, _ := strings.Cut(strings.TrimSpace(msg.Content), "\n")
		title := []rune(strings.TrimSpace(line))
		fields["title"] = gorm.Expr("COALESCE(NULLIF(title,''), ?)", string(title[:min(80, len(title))]))
		if msg.SourceChatID != "" {
			var source models.Chat
			if err := db.Select("project_id, project_name").Where("id = ?", msg.SourceChatID).Limit(1).Find(&source).Error; err != nil {
				return databaseError("read_team_task_project", msg.SourceChatID, err)
			}
			if source.ProjectID != "" {
				fields["project_id"] = gorm.Expr("COALESCE(NULLIF(project_id, ''), ?)", source.ProjectID)
				fields["project_name"] = gorm.Expr("CASE WHEN project_id = '' THEN ? ELSE project_name END", source.ProjectName)
			}
		}
	}
	err := db.Model(&models.MainConversation{}).
		Where("id = ? AND scope_id <> '' AND removed_at = 0", msg.ConversationID).UpdateColumns(fields).Error
	if err != nil {
		return databaseError("touch_team_conversation", msg.ConversationID, err)
	}
	return nil
}

// RenameTeamConversation updates the title of the selected independent team conversation.
func (c *MainConversationController) RenameTeamConversation(ctx context.Context, teamID, id, title string) error {
	title = strings.TrimSpace(title)
	if title == "" || len([]rune(title)) > 120 {
		return status_error.BadRequest
	}
	result := controllerDB(ctx, c.db).Model(&models.MainConversation{}).
		Where("id = ? AND subject_type = 'team' AND subject_id = ? AND scope_id <> '' AND removed_at = 0", id, teamID).
		UpdateColumn("title", title)
	if result.Error != nil {
		return databaseError("rename_team_conversation", id, result.Error)
	}
	if result.RowsAffected == 0 {
		return mainConversationNotFound(id)
	}
	c.publishTeamConversationChange(ctx, teamID, id)
	return nil
}

// TeamConversationDeletionSources 核对公开地址后返回其工作 Chat，包括尚未物化的来源。
func (c *MainConversationController) TeamConversationDeletionSources(ctx context.Context, teamID, id string) ([]string, error) {
	if err := c.CheckTeamConversationDeletion(ctx, teamID, id); err != nil {
		return nil, err
	}
	db := controllerDB(ctx, c.db)
	var ids []string
	if err := db.Model(&models.MainConversationWork{}).Where("conversation_id = ?", id).Pluck("work_chat_id", &ids).Error; err != nil {
		return nil, databaseError("list_team_conversation_sources", id, err)
	}
	return ids, nil
}

// CheckTeamConversationDeletion 在移除来源之前复核独立会话的身份和待处理输入。
func (c *MainConversationController) CheckTeamConversationDeletion(ctx context.Context, teamID, id string) error {
	conversation, err := c.Get(ctx, id)
	if err != nil {
		return err
	}
	if conversation.SubjectType != "team" || conversation.SubjectID != teamID || conversation.ScopeID != id {
		return mainConversationNotFound(id)
	}
	db := controllerDB(ctx, c.db)
	var pending int64
	if err := db.Model(&models.MainConversationInput{}).Where("conversation_id = ?", id).Where(openMainInputs).Count(&pending).Error; err != nil {
		return databaseError("check_team_conversation_pending", id, err)
	}
	if pending != 0 {
		return status_error.ChatHasActiveExecution
	}
	return nil
}

// DeleteTeamConversation clears public history inside the same transaction as the work logs.
func (c *MainConversationController) DeleteTeamConversation(ctx context.Context, teamID, id string) error {
	db := controllerDB(ctx, c.db)
	result := db.Model(&models.MainConversation{}).
		Where("id = ? AND subject_type = 'team' AND subject_id = ? AND scope_id <> '' AND removed_at = 0", id, teamID).
		UpdateColumns(map[string]any{"removed_at": time.Now().UnixMilli(), "title": ""})
	if result.Error != nil {
		return databaseError("remove_team_conversation", id, result.Error)
	}
	if result.RowsAffected == 0 {
		return mainConversationNotFound(id)
	}
	if err := deleteMainConversationData(db, id); err != nil {
		return err
	}
	c.publishTeamConversationChange(ctx, teamID, id)
	return nil
}

func (c *MainConversationController) publishTeamConversationChange(ctx context.Context, teamID, id string) {
	team := eventsResource("team", teamID)
	publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, team)
	c.publishReadingAttention(ctx, id, "team", teamID)
}
