package controllers

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// WorkflowCreationController 保存创作会话、输入接纳锚点和版本批注。
type WorkflowCreationController interface {
	// CreateCreationSession 在派发前保存能力与身份。
	CreateCreationSession(context.Context, models.WorkflowCreationSession) error
	// GetCreationSession 读取会话归属与当前输入身份。
	GetCreationSession(context.Context, string) (models.WorkflowCreationSession, error)
	// ReadCreationContext 读取尚需派发的同一输入所冻结的执行上下文。
	ReadCreationContext(context.Context, string, string, string) ([]workinput.Instruction, error)
	// ListCreationSessions 读取工作流实际创作会话。
	ListCreationSessions(context.Context, string) ([]models.WorkflowCreationSession, error)
	// UpdateCreationSession 冻结下一轮身份、输入与配置。
	UpdateCreationSession(context.Context, models.WorkflowCreationSession) error
	// AcceptCreationSession 只补齐同一输入的 Chat 和执行关联，并返回关系是否变化。
	AcceptCreationSession(context.Context, models.WorkflowCreationSession, string) (bool, error)
	// DeleteCreationSessionsByChatID 删除已移除 Chat 的创作会话关系，不删除工作流或共享目录。
	DeleteCreationSessionsByChatID(context.Context, string) error
	// RecordCreationSave 在源码事务中记录真实保存回执。
	RecordCreationSave(context.Context, string, string) error
	// CreateAnnotation 插入用户要求。
	CreateAnnotation(context.Context, models.WorkflowAnnotation) error
	// ListAnnotations 读取有界批注。
	ListAnnotations(context.Context, string) ([]models.WorkflowAnnotation, error)
	// ListFilteredAnnotations 在数据库中先按未处理状态和来源版本筛选，再读取有界结果。
	ListFilteredAnnotations(context.Context, string, string, string) ([]models.WorkflowAnnotation, error)
	// ResolveAnnotations 只在成功保存事务中处理同一工作流的批注。
	ResolveAnnotations(context.Context, string, []string, string) error
}

// workflowCreationController 使用上层统一事务连接。
type workflowCreationController struct {
	// db 是默认连接。
	db *gorm.DB
}

// NewWorkflowCreationController 构造创作持久边界。
func NewWorkflowCreationController(db *gorm.DB) WorkflowCreationController {
	return &workflowCreationController{db: db}
}
func (c *workflowCreationController) CreateCreationSession(ctx context.Context, value models.WorkflowCreationSession) error {
	if err := controllerDB(ctx, c.db).Create(&value).Error; err != nil {
		return databaseError("create_workflow_creation", value.ID, err)
	}
	return nil
}
func (c *workflowCreationController) GetCreationSession(ctx context.Context, id string) (models.WorkflowCreationSession, error) {
	var value models.WorkflowCreationSession
	err := controllerDB(ctx, c.db).Omit("ContextInstructions").Where("id = ?", id).First(&value).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return value, status_error.WorkflowNotFound
	}
	if err != nil {
		return value, databaseError("get_workflow_creation", id, err)
	}
	return value, nil
}

func (c *workflowCreationController) ReadCreationContext(ctx context.Context, sessionID, requestID, executionID string) ([]workinput.Instruction, error) {
	var value models.WorkflowCreationSession
	err := controllerDB(ctx, c.db).Select("context_instructions").
		Where("id = ? AND request_id = ? AND active_execution_id = ?", sessionID, requestID, executionID).Take(&value).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, status_error.WorkflowStateConflict
	}
	if err != nil {
		return nil, databaseError("read_workflow_creation_context", sessionID, err)
	}
	return value.ContextInstructions, nil
}

func (c *workflowCreationController) ListCreationSessions(ctx context.Context, id string) ([]models.WorkflowCreationSession, error) {
	var rows []struct {
		// WorkflowCreationSession 提供历史列表的公开信息和来源定位。
		models.WorkflowCreationSession `gorm:"embedded"`
		// StoredDefaults 逐条解码，配置损坏只影响对应的历史项。
		StoredDefaults []byte
	}
	if err := controllerDB(ctx, c.db).Model(&models.WorkflowCreationSession{}).
		Select("id, definition_id, waker_id, chat_id, active_execution_id, accepted_execution_id, request_id, last_saved_revision_id, created_at, updated_at, defaults AS stored_defaults").
		Where("definition_id = ?", id).Order("created_at DESC, id DESC").Limit(50).Scan(&rows).Error; err != nil {
		return nil, databaseError("list_workflow_creations", id, err)
	}
	values := make([]models.WorkflowCreationSession, 0, len(rows))
	for _, row := range rows {
		var defaults *models.WorkflowExecutionDefaults
		if json.Unmarshal(row.StoredDefaults, &defaults) != nil || defaults == nil {
			continue
		}
		row.Defaults = *defaults
		values = append(values, row.WorkflowCreationSession)
	}
	return values, nil
}
func (c *workflowCreationController) UpdateCreationSession(ctx context.Context, value models.WorkflowCreationSession) error {
	result := controllerDB(ctx, c.db).Model(&value).Where("id = ?", value.ID).
		Select("active_execution_id", "request_id", "content", "context_instructions", "defaults").Updates(&value)
	if result.Error != nil {
		return databaseError("update_workflow_creation", value.ID, result.Error)
	}
	if result.RowsAffected != 1 {
		return status_error.WorkflowStateConflict
	}
	return nil
}

func (c *workflowCreationController) AcceptCreationSession(ctx context.Context, value models.WorkflowCreationSession, liveExecutionID string) (bool, error) {
	db := controllerDB(ctx, c.db)
	var current models.WorkflowCreationSession
	if err := db.Select("id", "definition_id", "chat_id", "active_execution_id", "accepted_execution_id", "request_id").
		Where("id = ?", value.ID).Limit(1).Find(&current).Error; err != nil {
		return false, databaseError("read_creation_work_link", value.ID, err)
	}
	if current.ID == "" || current.DefinitionID != value.DefinitionID ||
		current.RequestID != value.RequestID || current.ActiveExecutionID != value.AcceptedExecutionID ||
		(current.ChatID != "" && current.ChatID != value.ChatID) {
		return false, status_error.WorkflowStateConflict
	}
	if current.ChatID == value.ChatID && current.AcceptedExecutionID == value.AcceptedExecutionID {
		return false, nil
	}
	result := db.Model(&models.WorkflowCreationSession{}).
		Where("id = ? AND active_execution_id = ? AND request_id = ?", current.ID, current.ActiveExecutionID, current.RequestID).
		Updates(map[string]any{"chat_id": value.ChatID, "accepted_execution_id": value.AcceptedExecutionID})
	if result.Error != nil {
		return false, databaseError("accept_workflow_creation", value.ID, result.Error)
	}
	if result.RowsAffected != 1 {
		return false, status_error.WorkflowStateConflict
	}
	// 首次接纳的关联可能晚于交互事件，监听方按原执行对账。
	if current.ChatID == "" {
		publishCommittedChange(ctx, c.db, "work-board", eventsResource("chat", value.ChatID))
		publishLinkedChatAttention(ctx, c.db, eventsResource("chat", value.ChatID), liveExecutionID)
	}
	return true, nil
}

func (c *workflowCreationController) RecordCreationSave(ctx context.Context, id, revisionID string) error {
	if err := controllerDB(ctx, c.db).Model(&models.WorkflowCreationSession{}).Where("id = ?", id).Updates(map[string]any{"last_saved_revision_id": revisionID}).Error; err != nil {
		return databaseError("record_workflow_creation_save", id, err)
	}
	return nil
}
func (c *workflowCreationController) CreateAnnotation(ctx context.Context, value models.WorkflowAnnotation) error {
	if err := controllerDB(ctx, c.db).Create(&value).Error; err != nil {
		return databaseError("create_workflow_annotation", value.ID, err)
	}
	return nil
}
func (c *workflowCreationController) ListAnnotations(ctx context.Context, id string) ([]models.WorkflowAnnotation, error) {
	return c.ListFilteredAnnotations(ctx, id, "", "")
}
func (c *workflowCreationController) ListFilteredAnnotations(ctx context.Context, id, status, revisionID string) ([]models.WorkflowAnnotation, error) {
	values := []models.WorkflowAnnotation{}
	query := controllerDB(ctx, c.db).Where("definition_id = ?", id)
	if status == "pending" {
		query = query.Where("resolved_revision_id = ''")
	}
	if status == "resolved" {
		query = query.Where("resolved_revision_id <> ''")
	}
	if revisionID != "" {
		query = query.Where("base_revision_id = ?", revisionID)
	}
	if err := query.Order("created_at DESC, id DESC").Limit(500).Find(&values).Error; err != nil {
		return nil, databaseError("list_workflow_annotations", id, err)
	}
	return values, nil
}
func (c *workflowCreationController) ResolveAnnotations(ctx context.Context, id string, ids []string, revisionID string) error {
	if len(ids) == 0 {
		return nil
	}
	values := []models.WorkflowAnnotation{}
	db := controllerDB(ctx, c.db)
	if err := db.Where("definition_id = ? AND id IN ? AND resolved_revision_id = ''", id, ids).Find(&values).Error; err != nil {
		return databaseError("read_workflow_annotations", id, err)
	}
	if len(values) != len(ids) {
		return status_error.WorkflowStateConflict
	}
	if err := db.Model(&models.WorkflowAnnotation{}).Where("definition_id = ? AND id IN ? AND resolved_revision_id = ''", id, ids).Updates(map[string]any{"resolved_revision_id": revisionID}).Error; err != nil {
		return databaseError("resolve_workflow_annotations", id, err)
	}
	return nil
}

// DeleteCreationSessionsByChatID 与上层 Chat 删除事务共同提交关系移除。
func (c *workflowCreationController) DeleteCreationSessionsByChatID(ctx context.Context, chatID string) error {
	if err := controllerDB(ctx, c.db).Where("chat_id = ?", chatID).Delete(&models.WorkflowCreationSession{}).Error; err != nil {
		return databaseError("delete_workflow_creations_by_chat", chatID, err)
	}
	return nil
}
