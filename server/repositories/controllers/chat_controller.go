package controllers

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ChatController 定义 Chat 查询投影的持久化操作。
type ChatController interface {
	// LinkedWorkDeletionExecutions 核对外部工单依赖并返回需要读取权威终态的执行。
	LinkedWorkDeletionExecutions(context.Context, []string, ChatDeletionScope) ([]WorkDeletionExecution, error)
	// ChatRetentionReader 提供使用相同归属条件的候选分页、选中项与计数。
	ChatRetentionReader
	// ExcludingRetentionChats 在同一查法中排除本次快照内未完成的活动或恢复操作。
	ExcludingRetentionChats(ids []string) ChatRetentionReader
	// IsRetentionCandidate 在删除围栏内复核当前投影及领域归属。
	IsRetentionCandidate(ctx context.Context, candidate ChatRetentionCandidate, cutoff int64) (bool, error)
	// DeleteRetentionCandidate 在同一事务内复核候选并删除其 Chat 索引和来源绑定。
	DeleteRetentionCandidate(ctx context.Context, candidate ChatRetentionCandidate, cutoff int64) error
	// ListRetentionBackfill 读取尚未核验活动时间的有界历史会话页。
	ListRetentionBackfill(context.Context, string, int) ([]ChatRetentionCandidate, error)
	// BackfillRetentionProjection 只更新仍处于原日志游标且未核验的保留字段。
	BackfillRetentionProjection(context.Context, string, int64, int64, bool) error
	// ListStorageChats 根据已计量的私有目录身份分批读取会话归属及展示字段。
	ListStorageChats(ctx context.Context, ids []string) ([]models.Chat, error)
	// ReadExecutionLocation 按原身份定位权威执行入口。
	ReadExecutionLocation(context.Context, string, string, string) (*models.ChatExecutionLocation, error)
	// ReadExecutionLocationCursor 返回执行定位已覆盖的持久游标。
	ReadExecutionLocationCursor(context.Context, string) (int64, error)
	// AdvanceExecutionLocations 在同一事务提交尾部定位及覆盖游标。
	AdvanceExecutionLocations(context.Context, string, int64, int64, []models.ChatExecutionLocation) error
	// Create 创建一条可由权威 JSONL 重建的 Chat 索引。
	Create(ctx context.Context, chat models.Chat) error
	// ReplaceProjection 在原恢复事务内重建派生索引，保留既有业务归属。
	ReplaceProjection(ctx context.Context, chat models.Chat) error
	// Get 按标识返回 Chat 索引。
	Get(ctx context.Context, id string) (models.Chat, error)
	// ListNavigationChats 批量读取已校验来源的会话导航字段。
	ListNavigationChats(ctx context.Context, ids []string) ([]models.Chat, error)
	// ListByWakerBefore 按稳定活动游标返回一位伙伴更早的 Chat。
	ListByWakerBefore(ctx context.Context, wakerID string, beforeUpdatedAt int64, beforeID string, limit int, titleQuery ...string) ([]models.Chat, error)
	// ListCLIBefore 按稳定活动游标读取原生会话。
	ListCLIBefore(ctx context.Context, beforeUpdatedAt int64, beforeID string, limit int, titleQuery string) ([]models.Chat, error)
	// ListByTeamBefore 按同一活动游标返回团队所属的普通 Chat。
	ListByTeamBefore(ctx context.Context, teamID string, beforeUpdatedAt int64, beforeID string, limit int, titleQuery ...string) ([]models.Chat, error)
	// ListRecentProjectCandidates 按稳定活动游标读取有界项目候选。
	ListRecentProjectCandidates(ctx context.Context, wakerID string, beforeUpdatedAt int64, beforeID string, limit int) ([]RecentProjectCandidate, error)
	// ListIDsByWaker 返回伙伴拥有的全部 Chat 标识。
	ListIDsByWaker(ctx context.Context, wakerID string) ([]string, error)
	// ListProjectionIDs 返回启动恢复需要和权威日志目录核对的 Chat 标识。
	ListProjectionIDs(ctx context.Context) ([]string, error)
	// CountByWaker 返回伙伴对话总数。
	CountByWaker(ctx context.Context, wakerID string) (int64, error)
	// CountActiveByWaker 返回伙伴普通对话中 active_execution_id 非空的数量。
	CountActiveByWaker(ctx context.Context, wakerID string) (int64, error)
	// HasActiveWakerWork 核对伙伴是否存在执行中会话，包括隐藏任务。
	HasActiveWakerWork(ctx context.Context, wakerID string) (bool, error)
	// ListActivitySummariesByWaker 批量返回伙伴普通 Chat 的聚合活动计数。
	ListActivitySummariesByWaker(
		ctx context.Context,
		wakerIDs []string,
	) (map[string]models.ActivitySummary, error)
	// CountCreatedByWakerGroupedByDay 返回时间窗内按自然日分组的 created_at 计数。
	CountCreatedByWakerGroupedByDay(ctx context.Context, wakerID string, startMs int64, endMs int64, loc *time.Location) (map[string]int64, error)
	// CountUpdatedByWakerBetween 返回 updated_at 落在时间窗内的对话数。
	CountUpdatedByWakerBetween(ctx context.Context, wakerID string, startMs int64, endMs int64) (int64, error)
	// AdvanceProjection 仅在当前游标匹配时原子推进由 JSONL 派生的字段。
	AdvanceProjection(ctx context.Context, id string, afterSequence int64, fields map[string]any) error
	// PublishChatAttention 发布已提交的原会话请求或结果身份。
	PublishChatAttention(context.Context, models.WorkBoardLiveEvent)
	// RecheckChatRequests 使已显示的请求提醒在执行结束后核对原状态。
	RecheckChatRequests(context.Context, string)
	// Delete 删除一条 Chat 索引。
	Delete(ctx context.Context, id string) error
	// ListByWakerForDelete 返回删除伙伴时需要清理的全部 Chat。
	ListByWakerForDelete(ctx context.Context, wakerID string) ([]models.Chat, error)
}

// chatController 使用 GORM 实现 Chat 查询投影。
type chatController struct {
	// retentionExcluded 是本次候选查询共享的短时活动与隔离身份快照。
	retentionExcluded []string
	// db 是未进入事务时使用的默认数据库连接。
	db *gorm.DB
}

// RecentProjectCandidate 是最近项目查询所需的最小 Chat 投影。
type RecentProjectCandidate struct {
	// ID 是 Chat 的稳定标识。
	ID string `gorm:"column:id"`
	// UpdatedAt 是 Chat 最近活动时间。
	UpdatedAt int64 `gorm:"column:updated_at"`
	// ProjectID 是 Chat 创建时冻结的项目标识。
	ProjectID string `gorm:"column:project_id"`
}

// chatIDRow 是只读取 Chat 标识的最小数据库行。
type chatIDRow struct {
	// ID 是 Chat 的稳定标识。
	ID string `gorm:"column:id"`
}

// wakerActivityRow 是伙伴活动计数聚合查询使用的数据库行。
type wakerActivityRow struct {
	// WakerID 是聚合计数所属伙伴标识。
	WakerID string `gorm:"column:waker_id"`
	// WaitingCount 是等待审批或输入的 Chat 数量。
	WaitingCount int `gorm:"column:waiting_count"`
	// RunningCount 是存在活跃执行且未等待审批或输入的 Chat 数量。
	RunningCount int `gorm:"column:running_count"`
}

// NewChatController 创建 Chat Repository Controller。
func NewChatController(db *gorm.DB) ChatController {
	return &chatController{db: db}
}

// ListActivitySummariesByWaker 批量返回伙伴普通 Chat 的聚合活动计数。
func (c *chatController) ListActivitySummariesByWaker(
	ctx context.Context,
	wakerIDs []string,
) (map[string]models.ActivitySummary, error) {
	summaries := make(map[string]models.ActivitySummary, len(wakerIDs))
	for _, wakerID := range wakerIDs {
		summaries[wakerID] = models.ActivitySummary{}
	}
	if len(wakerIDs) == 0 {
		return summaries, nil
	}

	rows := make([]wakerActivityRow, 0, len(wakerIDs))
	err := controllerDB(ctx, c.db).
		Model(&models.Chat{}).
		Select(`waker_id,
			SUM(CASE WHEN waiting_approval = 1 OR waiting_elicitation = 1 THEN 1 ELSE 0 END) AS waiting_count,
			SUM(CASE
				WHEN active_execution_id <> ''
					AND NOT (waiting_approval = 1 OR waiting_elicitation = 1) THEN 1
				ELSE 0
			END) AS running_count`).
		Where("waker_id IN ? AND hidden_from_waker_history = ?", wakerIDs, false).
		Group("waker_id").
		Find(&rows).Error
	if err != nil {
		return nil, databaseError("list_waker_activity_summaries", "wakers", err)
	}
	for _, row := range rows {
		summaries[row.WakerID] = models.ActivitySummary{
			RunningCount: row.RunningCount,
			WaitingCount: row.WaitingCount,
		}
	}
	return summaries, nil
}

// Create 创建一条可由权威 JSONL 重建的 Chat 索引。
func (c *chatController) Create(
	ctx context.Context,
	chat models.Chat,
) error {
	err := controllerDB(ctx, c.db).
		Clauses(clause.OnConflict{DoNothing: true}).
		Create(&chat).Error
	if err != nil {
		return databaseError(
			"create_chat_projection",
			"chat_id="+chat.ID,
			err,
		)
	}
	publishCommittedChange(ctx, c.db, "work-board", eventsResource("chat", chat.ID))
	return nil
}

// Get 按标识返回 Chat 索引。
func (c *chatController) Get(
	ctx context.Context,
	id string,
) (models.Chat, error) {
	db := controllerDB(ctx, c.db)
	var chat models.Chat
	err := db.Where("id = ?", id).First(&chat).Error
	if err == nil {
		return chat, nil
	}
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return models.Chat{}, status_error.ChatNotFound.WithParams(
			map[string]interface{}{"ChatID": id},
		)
	}
	var syntax *json.SyntaxError
	var shape *json.UnmarshalTypeError
	if errors.As(err, &syntax) || errors.As(err, &shape) {
		// 恢复仍需核对旧游标，单独读取标量避免依赖损坏的查询字段。
		var identity models.Chat
		identityErr := db.Select("id", "latest_sequence", "latest_readable_sequence").Where("id = ?", id).First(&identity).Error
		if identityErr == nil {
			return identity, status_error.ChatLogIndexCorrupted
		}
		if errors.Is(identityErr, gorm.ErrRecordNotFound) {
			return models.Chat{}, status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": id})
		}
		err = identityErr
	}
	return models.Chat{}, databaseError(
		"get_chat",
		"chat_id="+id,
		err,
	)
}

func (c *chatController) ListNavigationChats(ctx context.Context, ids []string) ([]models.Chat, error) {
	return readRelatedRows[models.Chat](controllerDB(ctx, c.db), "id", "id, waker_id, title, updated_at, last_runtime_id, last_model, active_execution_id, waiting_approval, waiting_elicitation", ids)
}

// ListByWakerBefore 按稳定活动游标返回一位伙伴更早的 Chat。
func (c *chatController) ListByWakerBefore(
	ctx context.Context,
	wakerID string,
	beforeUpdatedAt int64,
	beforeID string,
	limit int,
	titleQuery ...string,
) ([]models.Chat, error) {
	query := controllerDB(ctx, c.db).Where("waker_id = ? AND team_id = '' AND chat_mode = ''", wakerID)
	return listVisibleChatsBefore(query, beforeUpdatedAt, beforeID, limit, titleQuery)
}

func (c *chatController) ListCLIBefore(ctx context.Context, beforeUpdatedAt int64, beforeID string, limit int, titleQuery string) ([]models.Chat, error) {
	query := controllerDB(ctx, c.db).Where("chat_mode = ? AND waker_id = '' AND team_id = ''", constants.ChatModeCLI)
	return listVisibleChatsBefore(query, beforeUpdatedAt, beforeID, limit, []string{titleQuery})
}

func (c *chatController) ListByTeamBefore(ctx context.Context, teamID string, beforeUpdatedAt int64, beforeID string, limit int, titleQuery ...string) ([]models.Chat, error) {
	db := controllerDB(ctx, c.db)
	chats, err := listVisibleChatsBefore(db.Where("team_id = ?", teamID), beforeUpdatedAt, beforeID, limit, titleQuery)
	if err != nil {
		return nil, err
	}
	public, err := listTeamConversations(db, teamID, beforeUpdatedAt, beforeID, limit, titleQuery)
	if err != nil {
		return nil, err
	}
	chats = append(chats, public...)
	slices.SortFunc(chats, func(a, b models.Chat) int {
		if order := cmp.Compare(b.UpdatedAt, a.UpdatedAt); order != 0 {
			return order
		}
		return cmp.Compare(b.ID, a.ID)
	})
	return chats[:min(limit, len(chats))], nil
}

func listVisibleChatsBefore(query *gorm.DB, beforeUpdatedAt int64, beforeID string, limit int, titleQuery []string) ([]models.Chat, error) {
	query = query.Where("hidden_from_waker_history = ?", false)
	if len(titleQuery) > 0 {
		if keyword := strings.TrimSpace(titleQuery[0]); keyword != "" {
			query = query.Where("instr(lower(title), lower(?)) > 0", keyword)
		}
	}
	if beforeUpdatedAt > 0 && beforeID != "" {
		query = query.Where(
			"updated_at < ? OR (updated_at = ? AND id < ?)",
			beforeUpdatedAt,
			beforeUpdatedAt,
			beforeID,
		)
	}
	var chats []models.Chat
	err := query.
		Order("updated_at DESC").
		Order("id DESC").
		Limit(limit).
		Find(&chats).Error
	if err != nil {
		return nil, databaseError(
			"list_chats_by_activity_cursor",
			beforeID,
			err,
		)
	}
	return chats, nil
}

// ListRecentProjectCandidates 按活动时间与标识倒序返回有界候选。
func (c *chatController) ListRecentProjectCandidates(ctx context.Context, wakerID string, beforeUpdatedAt int64, beforeID string, limit int) ([]RecentProjectCandidate, error) {
	var rows []RecentProjectCandidate
	query := controllerDB(ctx, c.db).Model(&models.Chat{}).Select("id, updated_at, project_id").
		Where("waker_id = ? AND project_id <> '' AND hidden_from_waker_history = ?", wakerID, false)
	if beforeID != "" {
		query = query.Where("updated_at < ? OR (updated_at = ? AND id < ?)", beforeUpdatedAt, beforeUpdatedAt, beforeID)
	}
	err := query.Order("updated_at DESC").Order("id DESC").Limit(limit).Find(&rows).Error
	if err != nil {
		return nil, databaseError("list_recent_chat_project_candidates", "waker_id="+wakerID, err)
	}
	return rows, nil
}

// ListIDsByWaker 返回伙伴拥有的全部 Chat 标识。
func (c *chatController) ListIDsByWaker(
	ctx context.Context,
	wakerID string,
) ([]string, error) {
	var rows []chatIDRow
	err := controllerDB(ctx, c.db).
		Model(&models.Chat{}).
		Select("id").
		Where("waker_id = ?", wakerID).
		Order("id ASC").
		Find(&rows).Error
	if err != nil {
		return nil, databaseError(
			"list_chat_ids_by_waker",
			"waker_id="+wakerID,
			err,
		)
	}
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ID)
	}
	return ids, nil
}

// ListProjectionIDs 读取原查询投影的全部标识，不读取正文或执行详情。
func (c *chatController) ListProjectionIDs(ctx context.Context) ([]string, error) {
	var ids []string
	if err := controllerDB(ctx, c.db).Model(&models.Chat{}).Order("id").Pluck("id", &ids).Error; err != nil {
		return nil, databaseError("list_chat_projection_ids", "", err)
	}
	return ids, nil
}

// CountByWaker 返回伙伴对话总数。
func (c *chatController) CountByWaker(
	ctx context.Context,
	wakerID string,
) (int64, error) {
	var count int64
	err := controllerDB(ctx, c.db).
		Model(&models.Chat{}).
		Where("waker_id = ?", wakerID).
		Count(&count).Error
	if err != nil {
		return 0, databaseError(
			"count_chats_by_waker",
			"waker_id="+wakerID,
			err,
		)
	}
	return count, nil
}

// CountActiveByWaker 返回伙伴普通对话中 active_execution_id 非空的数量。
func (c *chatController) CountActiveByWaker(
	ctx context.Context,
	wakerID string,
) (int64, error) {
	var count int64
	err := controllerDB(ctx, c.db).
		Model(&models.Chat{}).
		Where("waker_id = ? AND active_execution_id <> '' AND hidden_from_waker_history = ?", wakerID, false).
		Count(&count).Error
	if err != nil {
		return 0, databaseError(
			"count_active_chats_by_waker",
			"waker_id="+wakerID,
			err,
		)
	}
	return count, nil
}

func (c *chatController) HasActiveWakerWork(ctx context.Context, wakerID string) (bool, error) {
	var ids []string
	err := controllerDB(ctx, c.db).Model(&models.Chat{}).
		Where("waker_id = ? AND active_execution_id <> ''", wakerID).
		Limit(1).Pluck("id", &ids).Error
	if err != nil {
		return false, databaseError("find_active_waker_work", "waker_id="+wakerID, err)
	}
	return len(ids) > 0, nil
}

// CountCreatedByWakerGroupedByDay 返回时间窗内按自然日分组的 created_at 计数。
func (c *chatController) CountCreatedByWakerGroupedByDay(
	ctx context.Context,
	wakerID string,
	startMs int64,
	endMs int64,
	loc *time.Location,
) (map[string]int64, error) {
	if loc == nil {
		loc = time.Local
	}
	var rows []struct {
		// CreatedAt 是对话建立时的 Unix 毫秒时间。
		CreatedAt int64 `gorm:"column:created_at"`
	}
	err := controllerDB(ctx, c.db).
		Model(&models.Chat{}).
		Select("created_at").
		Where(
			"waker_id = ? AND created_at >= ? AND created_at <= ?",
			wakerID,
			startMs,
			endMs,
		).
		Find(&rows).Error
	if err != nil {
		return nil, databaseError(
			"count_chats_created_by_waker_grouped_by_day",
			"waker_id="+wakerID,
			err,
		)
	}
	counts := make(map[string]int64, len(rows))
	for _, row := range rows {
		day := time.UnixMilli(row.CreatedAt).In(loc).Format("2006-01-02")
		counts[day]++
	}
	return counts, nil
}

// CountUpdatedByWakerBetween 返回 updated_at 落在时间窗内的对话数。
func (c *chatController) CountUpdatedByWakerBetween(
	ctx context.Context,
	wakerID string,
	startMs int64,
	endMs int64,
) (int64, error) {
	var count int64
	err := controllerDB(ctx, c.db).
		Model(&models.Chat{}).
		Where(
			"waker_id = ? AND updated_at >= ? AND updated_at <= ?",
			wakerID,
			startMs,
			endMs,
		).
		Count(&count).Error
	if err != nil {
		return 0, databaseError(
			"count_chats_updated_by_waker_between",
			"waker_id="+wakerID,
			err,
		)
	}
	return count, nil
}

// AdvanceProjection 仅在当前游标匹配时原子推进由 JSONL 派生的字段。
func (c *chatController) AdvanceProjection(
	ctx context.Context,
	id string,
	afterSequence int64,
	fields map[string]any,
) error {
	publish, err := c.chatAttentionChanges(ctx, id, fields)
	if err != nil {
		return err
	}
	if activity, ok := fields["last_activity_at"].(int64); ok {
		// 系统时钟回拨不能使已核验的工作活动倒退。
		fields["last_activity_at"] = gorm.Expr("MAX(last_activity_at, ?)", activity)
	}
	result := controllerDB(ctx, c.db).
		Model(&models.Chat{}).
		Where("id = ? AND latest_sequence = ?", id, afterSequence).
		Updates(fields)
	if result.Error != nil {
		return databaseError(
			"update_chat_projection",
			"chat_id="+id,
			result.Error,
		)
	}
	if result.RowsAffected == 0 {
		return status_error.Conflict
	}
	publish()
	return nil
}

// Delete 删除一条 Chat 索引。
func (c *chatController) Delete(ctx context.Context, id string) error {
	return c.deleteChat(ctx, id, false)
}

func (c *chatController) deleteChat(ctx context.Context, id string, preserveWorkHistory bool) error {
	db := controllerDB(ctx, c.db)
	var bindings []models.IMBinding
	var affectedEntities []events.Resource
	var mainOwner models.MainConversation
	value, registered := c.db.Get(eventPublisherSetting)
	publisher, publishesEvents := value.(events.Publisher)
	if registered && publishesEvents && publisher != nil {
		// 删除前保留会话的活动范围，提交后无需再读已经移除的索引行。
		var chat models.Chat
		if err := db.Select("id", "chat_mode", "waker_id", "team_id", "hidden_from_waker_history").Where("id = ?", id).Find(&chat).Error; err != nil {
			return databaseError("capture_deleted_chat_activity", "chat_id="+id, err)
		}
		if chat.ID != "" && !chat.HiddenFromWakerHistory {
			if chat.TeamID != "" {
				affectedEntities = append(affectedEntities, eventsResource("channel", chat.TeamID))
			} else if chat.WakerID != "" {
				affectedEntities = append(affectedEntities, eventsResource("waker", chat.WakerID))
			} else if chat.ChatMode == constants.ChatModeCLI {
				affectedEntities = append(affectedEntities, eventsResource("chat", chat.ID))
			}
		}
		if chat.HiddenFromWakerHistory {
			var err error
			mainOwner, err = mainWorkSubject(db, id, chat.WakerID)
			if err != nil {
				return databaseError("capture_deleted_main_input_owner", id, err)
			}
		}
		// 团队成员关系在聚合删除末尾才清理，在此前捕获受影响的 IM 会话范围。
		threads := db.Model(&models.ChannelThreadMember{}).Select("thread_id").Where("chat_id = ?", id)
		links := db.Model(&models.IMConversationLink{}).Select("binding_id").Where("chat_id = ? OR thread_id IN (?)", id, threads)
		if err := db.Select("id", "connection_id").Where("id IN (?)", links).Find(&bindings).Error; err != nil {
			return databaseError("capture_deleted_chat_im_bindings", "chat_id="+id, err)
		}
	}
	if !preserveWorkHistory {
		if err := deleteChatWorkTickets(db, id); err != nil {
			return err
		}
	}
	if err := releaseMainWorkChat(db, id); err != nil {
		return err
	}
	if err := deleteChatProjectionRows(db, id); err != nil {
		return err
	}
	publishCommittedChange(ctx, c.db, "work-board", eventsResource("chat", id), affectedEntities...)
	if mainOwner.ID != "" {
		publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource(mainOwner.SubjectType, mainOwner.SubjectID))
	}
	connections := make(map[string]bool, len(bindings))
	for _, binding := range bindings {
		publishCommittedChange(ctx, c.db, "im", eventsResource("binding", binding.ID))
		if !connections[binding.ConnectionID] {
			connections[binding.ConnectionID] = true
			publishCommittedChange(ctx, c.db, "im", eventsResource("connection", binding.ConnectionID))
		}
	}
	return nil
}

// ReplaceProjection 从权威历史重建现有 Chat 的可查询字段，不执行会话删除。
func (c *chatController) ReplaceProjection(ctx context.Context, chat models.Chat) error {
	if err := deleteChatProjectionRows(controllerDB(ctx, c.db), chat.ID); err != nil {
		return err
	}
	return c.Create(ctx, chat)
}

func deleteChatProjectionRows(db *gorm.DB, id string) error {
	// 执行定位的覆盖位置属于同一可重建投影。
	if err := db.Where("chat_id = ?", id).Delete(&models.ChatExecutionLocation{}).Error; err != nil {
		return databaseError("delete_chat_execution_locations", "chat_id="+id, err)
	}
	if err := db.Where("chat_id = ?", id).Delete(&models.ChatExecutionLocationCursor{}).Error; err != nil {
		return databaseError("delete_chat_execution_location_cursor", "chat_id="+id, err)
	}
	if err := db.Where("id = ?", id).Delete(&models.Chat{}).Error; err != nil {
		return databaseError("delete_chat_projection", "chat_id="+id, err)
	}
	return nil
}

// ListByWakerForDelete 返回删除伙伴时需要清理的全部 Chat。
func (c *chatController) ListByWakerForDelete(
	ctx context.Context,
	wakerID string,
) ([]models.Chat, error) {
	var chats []models.Chat
	err := controllerDB(ctx, c.db).
		Where("waker_id = ?", wakerID).
		Order("id ASC").
		Find(&chats).Error
	if err != nil {
		return nil, databaseError(
			"list_chats_for_delete",
			"waker_id="+wakerID,
			err,
		)
	}
	return chats, nil
}
