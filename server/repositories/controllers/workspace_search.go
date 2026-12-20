package controllers

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// WorkspaceSearchController 在已有业务表上读取全局搜索候选，不维护第二份目录。
type WorkspaceSearchController interface {
	// Search 按每组独立窗口投影名称和导航地址。
	Search(context.Context, string, int, int) (WorkspaceSearchPage, error)
	// SearchTicketCandidates 按创建时间和标识游标读取下一批待核验工单。
	SearchTicketCandidates(context.Context, string, int64, string, int) ([]models.WorkTicket, error)
}

type workspaceSearchController struct {
	// db 是事务外的默认数据库。
	db *gorm.DB
}

// NewWorkspaceSearchController 装配工作区搜索。
func NewWorkspaceSearchController(db *gorm.DB) WorkspaceSearchController {
	return &workspaceSearchController{db: db}
}

// SearchEntry 是全局搜索的只读导航摘要。
type SearchEntry struct {
	// 资源标识
	ID string `json:"id"`
	// 展示名称
	Title string `json:"title"`
	// 角色名称
	RoleName string `json:"roleName,omitempty"`
	// 伙伴标识
	WakerID string `json:"wakerId,omitempty"`
	// 团队标识
	TeamID string `json:"teamId,omitempty"`
	// 会话标识
	ConversationID string `json:"conversationId,omitempty"`
	// 智能体标识
	LastRuntimeID string `json:"lastRuntimeId,omitempty"`
	// 活动时间
	UpdatedAt int64 `json:"updatedAt,omitempty"`
}

// WorkspaceSearchPage 仅包含可以直接按匹配结果分页的资源。
type WorkspaceSearchPage struct {
	// Chats 是可见的普通和原生会话。
	Chats []SearchEntry
	// Conversations 是公开团队会话。
	Conversations []SearchEntry
	// Partners 按名称和角色匹配伙伴。
	Partners []SearchEntry
	// Teams 按名称匹配团队。
	Teams []SearchEntry
	// Skills 只含独立技能。
	Skills []SearchEntry
	// Connectors 只含连接器名称。
	Connectors []SearchEntry
	// Workflows 是工作流定义摘要。
	Workflows []SearchEntry
	// Tasks 跨执行者和日历区间匹配自动任务。
	Tasks []SearchEntry
}

// Search 每组多取一项供调用方判断是否有下一页。空词只需最近会话。
func (c *workspaceSearchController) Search(ctx context.Context, term string, offset, limit int) (WorkspaceSearchPage, error) {
	db := controllerDB(ctx, c.db)
	var page WorkspaceSearchPage
	term = strings.TrimSpace(term)
	read := func(dest *[]SearchEntry, query *gorm.DB, fields, predicate string, args ...any) error {
		if term != "" {
			query = query.Where(predicate, args...)
		}
		if err := query.Select(fields).Order("updated_at DESC, id DESC").Offset(offset).Limit(limit + 1).Find(dest).Error; err != nil {
			return databaseError("search_workspace", "", err)
		}
		return nil
	}
	const titleMatch = "instr(lower(title),lower(?)) > 0"
	const nameMatch = "instr(lower(name),lower(?)) > 0"
	const resourceMatch = nameMatch + " OR instr(lower(description),lower(?)) > 0"
	chats := db.Model(&models.Chat{}).Where("hidden_from_waker_history = ?", false).
		Where("team_id <> '' OR (chat_mode = '' AND waker_id <> '') OR (chat_mode = ? AND waker_id = '' AND team_id = '')", constants.ChatModeCLI)
	// 未命中时也只扫描已有的标题索引，避免为每个会话读取完整记录。
	titles := db.Model(&models.Chat{}).Select("id").Where(titleMatch, term)
	if err := read(&page.Chats, chats, "id,title,waker_id,team_id,last_runtime_id,updated_at", "id IN (?)", titles); err != nil {
		return page, err
	}
	public := db.Model(&models.MainConversation{}).Where("subject_type = 'team' AND scope_id <> '' AND removed_at = 0 AND updated_at > 0")
	if err := read(&page.Conversations, public, "id,title,subject_id AS team_id,scope_id AS conversation_id,updated_at", titleMatch, term); err != nil {
		return page, err
	}
	if term == "" {
		return page, nil
	}
	if err := read(&page.Partners, db.Model(&models.Waker{}), "id,name AS title,role_name", nameMatch+" OR instr(lower(role_name),lower(?)) > 0", term, term); err != nil {
		return page, err
	}
	if err := read(&page.Teams, db.Model(&models.Channel{}), "id,name AS title", nameMatch, term); err != nil {
		return page, err
	}
	skills := db.Model(&models.SkillPackage{}).Where("built_in = ? AND source IN ?", false, independentSkillSources)
	if err := read(&page.Skills, skills, "id,name AS title", resourceMatch, term, term); err != nil {
		return page, err
	}
	if err := read(&page.Connectors, db.Model(&models.MCPConnector{}), "id,name AS title,owner_waker_id AS waker_id", resourceMatch, term, term); err != nil {
		return page, err
	}
	if err := read(&page.Workflows, db.Model(&models.WorkflowDefinition{}), "id,title", titleMatch+" OR instr(lower(description),lower(?)) > 0 OR instr(lower(when_to_use),lower(?)) > 0", term, term, term); err != nil {
		return page, err
	}
	tasks := automaticTaskQuery(db, AutomaticTaskFilter{}).Where("deleting = ?", false)
	if err := read(&page.Tasks, tasks, "id,name AS title", nameMatch, term); err != nil {
		return page, err
	}
	return page, nil
}

// SearchTicketCandidates 用标题前缀缩小候选窗口，显示标题和来源授权由活动列表的规则核验。
func (c *workspaceSearchController) SearchTicketCandidates(ctx context.Context, term string, before int64, beforeID string, limit int) ([]models.WorkTicket, error) {
	db := controllerDB(ctx, c.db)
	query := db.Model(&models.WorkTicket{}).Where("origin_kind = ? AND work_chat_id <> ''", constants.WorkTicketOriginMain)
	if beforeID != "" {
		query = query.Where("(created_at, id) < (?, ?)", before, beforeID)
	}
	work := db.Model(&models.Chat{}).Select("1").Where("chats.id = work_tickets.work_chat_id AND hidden_from_waker_history = ?", true).
		Where("instr(lower(substr(title,1,97)),lower(?)) > 0", term)
	var rows []models.WorkTicket
	if err := query.Select(activityFields).
		Where("EXISTS (?) OR (parent_ticket_id <> '' AND instr(lower(substr(delegation_content,1,97)),lower(?)) > 0)", work, term).
		Order("created_at DESC, id DESC").Limit(limit).Find(&rows).Error; err != nil {
		return nil, databaseError("search_workspace_tickets", "", err)
	}
	return rows, nil
}
