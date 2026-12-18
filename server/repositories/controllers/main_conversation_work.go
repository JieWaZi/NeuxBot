package controllers

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// ReserveWork 对同一会话、伙伴和范围只预留一个服务端工作 Chat。
func (c *MainConversationController) ReserveWork(ctx context.Context, convID, wakerID, scope string) (models.MainConversationWork, error) {
	return c.reserveWork(ctx, convID, wakerID, scope, "")
}

// ReplaceDefaultWork 在同一事务退出指定旧默认来源并保留下一次发送使用的来源。
func (c *MainConversationController) ReplaceDefaultWork(ctx context.Context, previous models.MainConversationWork) (models.MainConversationWork, error) {
	var replacement models.MainConversationWork
	err := c.transaction.Transaction(ctx, func(tx context.Context) error {
		db := controllerDB(tx, c.db)
		result := db.Model(&models.MainConversationWork{}).
			Where("work_chat_id = ? AND conversation_id = ? AND waker_id = ? AND scope_key = ?",
				previous.WorkChatID, previous.ConversationID, previous.WakerID, models.MainConversationDefaultScope).
			UpdateColumn("scope_key", previous.RetiredDefaultScope())
		if result.Error != nil {
			return databaseError("retire_main_default_work", previous.ConversationID, result.Error)
		}
		var err error
		replacement, err = c.ReserveWork(tx, previous.ConversationID, previous.WakerID, models.MainConversationDefaultScope)
		return err
	})
	return replacement, err
}

// ReserveExactWork 将已有持久派工身份与授权的来源工作绑定。
func (c *MainConversationController) ReserveExactWork(ctx context.Context, convID, wakerID, scope, chatID string) (models.MainConversationWork, error) {
	row, err := c.reserveWork(ctx, convID, wakerID, scope, chatID)
	if err == nil && row.WorkChatID != chatID {
		err = status_error.CreateRequestConflict
	}
	return row, err
}

func (c *MainConversationController) reserveWork(ctx context.Context, convID, wakerID, scope, chatID string) (models.MainConversationWork, error) {
	db := controllerDB(ctx, c.db)
	filter := models.MainConversationWork{ConversationID: convID, WakerID: wakerID, ScopeKey: scope}
	row, err := c.FindScopedWork(ctx, convID, wakerID, scope)
	if err != nil || row.WorkChatID != "" {
		return row, err
	}
	row = filter
	row.WorkChatID = chatID
	if row.WorkChatID == "" {
		row.WorkChatID = util.New()
	}
	res := db.Clauses(clause.OnConflict{Columns: []clause.Column{{Name: "conversation_id"}, {Name: "waker_id"}, {Name: "scope_key"}}, DoNothing: true}).Create(&row)
	if res.Error != nil {
		return row, databaseError("reserve_main_work", convID, res.Error)
	}
	if res.RowsAffected == 0 {
		row = models.MainConversationWork{}
		if err := db.Where(&filter).Take(&row).Error; err != nil {
			return row, databaseError("resolve_main_work", convID, err)
		}
	}
	return row, nil
}

// FindScopedWork 只读取主体和伙伴已分配的来源，不因读取分配新工作。
func (c *MainConversationController) FindScopedWork(ctx context.Context, convID, wakerID, scope string) (models.MainConversationWork, error) {
	var row models.MainConversationWork
	if err := controllerDB(ctx, c.db).Where("conversation_id = ? AND waker_id = ? AND scope_key = ?", convID, wakerID, scope).Limit(1).Find(&row).Error; err != nil {
		return row, databaseError("find_main_work_scope", convID, err)
	}
	return row, nil
}

// FindWork 使用工作 Chat 主键确定此来源是否由主会话拥有。
func (c *MainConversationController) FindWork(ctx context.Context, id string) (models.MainConversationWork, bool, error) {
	var row models.MainConversationWork
	if err := controllerDB(ctx, c.db).Where("work_chat_id = ?", id).Limit(1).Find(&row).Error; err != nil {
		return row, false, databaseError("find_main_work", id, err)
	}
	return row, row.WorkChatID != "", nil
}

// Work 按服务端生成的工作 Chat 身份读取冻结的绑定。
func (c *MainConversationController) Work(ctx context.Context, id string) (models.MainConversationWork, error) {
	row, found, err := c.FindWork(ctx, id)
	if err == nil && !found {
		err = status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": id})
	}
	return row, err
}

// OwnedWorkSources 批量核对公开会话下的来源及其执行伙伴。
func (c *MainConversationController) OwnedWorkSources(ctx context.Context, conversationID string, candidates []string) ([]models.MainConversationWork, error) {
	if len(candidates) == 0 {
		return nil, nil
	}
	var sources []models.MainConversationWork
	if err := controllerDB(ctx, c.db).Model(&models.MainConversationWork{}).
		Where("conversation_id = ? AND work_chat_id IN ?", conversationID, candidates).
		Select("work_chat_id", "waker_id").Find(&sources).Error; err != nil {
		return nil, databaseError("find_main_owned_work_chats", conversationID, err)
	}
	return sources, nil
}

// WorkActivitySource 只在本次读事务内关联工作来源、当前授权与活动显示所需的 Chat 字段。
type WorkActivitySource struct {
	// Work 是来源绑定，调用方还须比对工单上的实际执行者。
	Work models.MainConversationWork
	// Owner 是仍允许该执行者接单的公开会话。
	Owner models.MainConversation
	// Chat 为空表示来源尚未创建工作记录，不能打开或读取委派正文。
	Chat *models.Chat
}

// WorkActivitySources 是一页活动的同一份读取结果，只供本次请求核验归属和生成可见内容。
type WorkActivitySources struct {
	// Chats 按工作 Chat 记录仍获授权的执行者和工作状态。
	Chats map[string]WorkActivitySource
	// Ancestors 用于回溯发起人，不能据此扩展用户可见的工单。
	Ancestors map[string]models.WorkTicket
	// Origins 只包含本页仍有效的公开地址及其主体。
	Origins map[string]models.MainConversation
	// Rosters 同时覆盖原地址所在团队与接手根单的团队。
	Rosters map[string]models.ChannelRoster
}

// TraceWorkSources 跳转要求已有工作记录，并沿用活动列表的来源授权。
func (c *MainConversationController) TraceWorkSources(ctx context.Context, chatIDs []string) (map[string]models.MainConversationWork, error) {
	page, err := workSources(controllerDB(ctx, c.db), chatIDs, nil, "id,waker_id,hidden_from_waker_history")
	if err != nil {
		return nil, err
	}
	allowed := make(map[string]models.MainConversationWork, len(page.Chats))
	for id, source := range page.Chats {
		if source.Chat != nil {
			allowed[id] = source.Work
		}
	}
	return allowed, nil
}

// ActivityWorkSources 补齐收件方引用的父单，把原地址和工作地址放在同一批中核对。
func (c *MainConversationController) ActivityWorkSources(ctx context.Context, rows []models.WorkTicket) (WorkActivitySources, error) {
	db := controllerDB(ctx, c.db)
	ancestors, err := activityAncestors(db, rows)
	if err != nil {
		return WorkActivitySources{}, err
	}
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.WorkChatID)
	}
	const fields = "id,waker_id,hidden_from_waker_history,title,last_runtime_id,active_execution_id,waiting_approval,waiting_elicitation," +
		"last_ended_execution_id,last_ended_execution_at,last_ended_execution_status,last_execution_started_at"
	return workSources(db, ids, ancestors, fields)
}

// workSources 先按绑定核对会话和当前主体，再区分尚未物化的 Chat 与已存在但身份不符的 Chat。
func workSources(db *gorm.DB, chatIDs []string, ancestors map[string]models.WorkTicket, fields string) (WorkActivitySources, error) {
	sources, err := readRelatedRows[models.MainConversationWork](db, "work_chat_id", "work_chat_id,conversation_id,waker_id", chatIDs)
	if err != nil {
		return WorkActivitySources{}, err
	}
	owners, err := readWorkOwners(db, sources, ancestors)
	if err != nil {
		return WorkActivitySources{}, err
	}
	targets := owners.targets(sources)
	allowed := make(map[string]WorkActivitySource, len(targets))
	ids := make([]string, 0, len(targets))
	for id, target := range targets {
		if target.Authorized {
			allowed[id] = WorkActivitySource{Work: target.Work, Owner: target.Owner}
			ids = append(ids, id)
		}
	}
	chats, err := readRelatedRows[models.Chat](db, "id", fields, ids)
	if err != nil {
		return WorkActivitySources{}, err
	}
	for i := range chats {
		chat := &chats[i]
		source := allowed[chat.ID]
		if !chat.HiddenFromWakerHistory || chat.WakerID != source.Work.WakerID {
			delete(allowed, chat.ID)
			continue
		}
		source.Chat = chat
		allowed[chat.ID] = source
	}
	return WorkActivitySources{Chats: allowed, Ancestors: ancestors, Origins: owners.conversations, Rosters: owners.rosters}, nil
}

// RecentQuestionSources 限定为当前公开会话内在窗口起点之后有日志更新的工作来源。
func (c *MainConversationController) RecentQuestionSources(ctx context.Context, conversationID string, since int64) ([]models.MainConversationWork, error) {
	db := controllerDB(ctx, c.db)
	updated := db.Model(&models.Chat{}).Select("1").
		Where("id = main_conversation_work.work_chat_id AND updated_at >= ?", since)
	var sources []models.MainConversationWork
	if err := db.Where("conversation_id = ? AND EXISTS (?)", conversationID, updated).
		Select("work_chat_id", "waker_id").Find(&sources).Error; err != nil {
		return nil, databaseError("find_recent_main_question_sources", conversationID, err)
	}
	return sources, nil
}

// ListMainWorkChatIDs 列出整队删除时应按 Chat 归属安全清理的工作记录。
func (c *channelController) ListMainWorkChatIDs(ctx context.Context, id string) ([]string, error) {
	db := controllerDB(ctx, c.db)
	conversations := db.Model(&models.MainConversation{}).Select("id").Where("subject_type = 'team' AND subject_id = ? AND removed_at = 0", id)
	var ids []string
	if err := db.Model(&models.MainConversationWork{}).Where("conversation_id IN (?)", conversations).Pluck("work_chat_id", &ids).Error; err != nil {
		return nil, databaseError("list_team_main_work", id, err)
	}
	return ids, nil
}

// releaseMainWorkChat 使来源资格随工作 Chat 一起失效，公开正文仍由主会话持有。
func releaseMainWorkChat(db *gorm.DB, chatID string) error {
	if err := db.Where("work_chat_id = ?", chatID).Delete(&models.MainConversationInput{}).Error; err != nil {
		return databaseError("delete_main_work_inputs", chatID, err)
	}
	if err := db.Where("work_chat_id = ?", chatID).Delete(&models.MainConversationWork{}).Error; err != nil {
		return databaseError("release_main_work_chat", chatID, err)
	}
	return nil
}

// mainWorkRequestTarget 保留原来源绑定和仍允许用户操作的主体名称。
type mainWorkRequestTarget struct {
	// Work 是隐藏来源 Chat 的主会话和实际执行伙伴。
	Work models.MainConversationWork
	// Owner 是来源绑定的公开会话。
	Owner models.MainConversation
	// Authorized 表示会话存在且仍允许绑定的伙伴操作。
	Authorized bool
	// Title 只提供已授权会话的显示名称，留空不影响授权判定。
	Title string
}

// mainWorkRequestTargets 为工作看板和待处理摘要核对来源，无需读取工单树。
func mainWorkRequestTargets(db *gorm.DB, sources []models.MainConversationWork) (map[string]mainWorkRequestTarget, error) {
	owners, err := readWorkOwners(db, sources, nil)
	if err != nil {
		return nil, err
	}
	return owners.targets(sources), nil
}

// workOwners 将本次读取的主体与团队名册用于同页所有来源。伙伴显示名称可为空，身份按键存在性判定。
type workOwners struct {
	// conversations 仅保留会话和主体都仍然存在的地址。
	conversations map[string]models.MainConversation
	// partners 按伙伴身份保存可见名称。
	partners map[string]string
	// rosters 是团队负责人和当前成员，供来源与委派两处核验。
	rosters map[string]models.ChannelRoster
}

// readWorkOwners 先汇集候选的工作地址与原地址，再按表读取伙伴、团队、名册。缺失主体只影响对应地址。
func readWorkOwners(db *gorm.DB, sources []models.MainConversationWork, tickets map[string]models.WorkTicket) (workOwners, error) {
	var result workOwners
	var wakerIDs, teamIDs []string
	conversationIDs := make([]string, 0, len(sources))
	for _, source := range sources {
		conversationIDs = append(conversationIDs, source.ConversationID)
	}
	for _, ticket := range tickets {
		if ticket.ParentTicketID == "" && ticket.OriginKind == constants.WorkTicketOriginMain {
			conversationIDs = append(conversationIDs, ticket.OriginID)
			if ticket.IsTeamOwnedMainRoot() {
				teamIDs = append(teamIDs, ticket.OwnerID)
			}
		}
	}
	owners, err := readRelatedRows[models.MainConversation](db.Where("removed_at = 0"), "id", "id,subject_type,subject_id,scope_id,title", conversationIDs)
	if err != nil {
		return result, err
	}
	for _, owner := range owners {
		switch owner.SubjectType {
		case "waker":
			wakerIDs = append(wakerIDs, owner.SubjectID)
		case "team":
			teamIDs = append(teamIDs, owner.SubjectID)
		}
	}
	wakers, err := readRelatedRows[models.Waker](db, "id", "id,name", wakerIDs)
	if err != nil {
		return result, err
	}
	teams, err := readRelatedRows[models.Channel](db, "id", "id,name,lead_waker_id", teamIDs)
	if err != nil {
		return result, err
	}
	members, err := readRelatedRows[models.ChannelMember](db, "channel_id", "channel_id,waker_id", teamIDs)
	if err != nil {
		return result, err
	}
	result.partners = make(map[string]string, len(wakers))
	for _, waker := range wakers {
		result.partners[waker.ID] = waker.Name
	}
	result.rosters = make(map[string]models.ChannelRoster, len(teams))
	for _, team := range teams {
		result.rosters[team.ID] = models.ChannelRoster{Team: team}
	}
	for _, member := range members {
		if roster, ok := result.rosters[member.ChannelID]; ok {
			roster.Members = append(roster.Members, member)
			result.rosters[member.ChannelID] = roster
		}
	}
	result.conversations = make(map[string]models.MainConversation, len(owners))
	for _, owner := range owners {
		_, partner := result.partners[owner.SubjectID]
		_, team := result.rosters[owner.SubjectID]
		if (owner.SubjectType == "waker" && partner) || (owner.SubjectType == "team" && team) {
			result.conversations[owner.ID] = owner
		}
	}
	return result, nil
}

// targets 只在主体和实际执行人都获准时提供标题。未授权来源仍可用于过滤已有待办。
func (owners workOwners) targets(sources []models.MainConversationWork) map[string]mainWorkRequestTarget {
	targets := make(map[string]mainWorkRequestTarget, len(sources))
	for _, source := range sources {
		owner := owners.conversations[source.ConversationID]
		target := mainWorkRequestTarget{Work: source, Owner: owner}
		switch owner.SubjectType {
		case "waker":
			if owner.SubjectID == source.WakerID {
				target.Authorized, target.Title = true, owners.partners[owner.SubjectID]
			}
		case "team":
			roster := owners.rosters[owner.SubjectID]
			if roster.Team.AuthorizesWorkActor(source.WakerID, roster.Members) {
				target.Authorized, target.Title = true, roster.Team.Name
				if owner.Title != "" {
					target.Title = owner.Title
				}
			}
		}
		targets[source.WorkChatID] = target
	}
	return targets
}
