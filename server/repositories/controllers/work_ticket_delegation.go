package controllers

import (
	"context"
	"encoding/json"
	"maps"
	"slices"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

// delegationBatchQuery 统一派单限额和收件的批次边界。父执行接纳回件后，下一批容量重新计算。
func (c *workTicketController) delegationBatchQuery(ctx context.Context, parentID string, generation int64, excludeConsumptionExecutionID string) (*gorm.DB, error) {
	db := controllerDB(ctx, c.db)
	consumptions := db.Where("ticket_id = ? AND consumes_delegation_returns = 1 AND confirmed_at IS NOT NULL", parentID)
	if excludeConsumptionExecutionID != "" {
		consumptions = consumptions.Where("execution_id <> ?", excludeConsumptionExecutionID)
	}
	var boundary models.WorkTicketInput
	if err := consumptions.Select("confirmed_at").Order("confirmed_at DESC").Limit(1).Find(&boundary).Error; err != nil {
		return nil, databaseError("read_work_ticket_delegation_consumption", parentID, err)
	}
	children := db.Where("parent_ticket_id = ? AND parent_generation = ?", parentID, generation)
	if boundary.ConfirmedAt != nil {
		executions := db.Model(&models.WorkTicketInput{}).Select("execution_id").
			Where("ticket_id = ? AND confirmed_at >= ?", parentID, *boundary.ConfirmedAt)
		// 已保存父执行的子单以逻辑接纳顺序为准，旧记录沿用登记时间。
		children = children.Where("(parent_execution_id IN (?) OR (parent_execution_id = '' AND created_at >= ?))", executions, *boundary.ConfirmedAt)
	}
	return children, nil
}

// DelegationBatchFull 检查当前委派批次是否已达上限，旧批次已结算的子单不占用名额。
func (c *workTicketController) DelegationBatchFull(ctx context.Context, parentID string, generation int64, limit int) (bool, error) {
	children, err := c.delegationBatchQuery(ctx, parentID, generation, "")
	if err != nil {
		return false, err
	}
	// 同批次只需证明第 limit 张工单存在，顺序无关。
	row, err := workTicketRow[models.WorkTicket](children.Select("id").Offset(limit-1), "check_work_ticket_delegation_limit", parentID)
	return row.ID != "", err
}

func (c *workTicketController) Delegations(ctx context.Context, parentID string, generation int64, excludeConsumptionExecutionID string, limit int) ([]models.WorkTicket, error) {
	children, err := c.delegationBatchQuery(ctx, parentID, generation, excludeConsumptionExecutionID)
	if err != nil {
		return nil, err
	}
	var rows []models.WorkTicket
	err = children.Order("id").Limit(limit).Find(&rows).Error
	if err != nil {
		err = databaseError("read_work_ticket_delegations", parentID, err)
	}
	return rows, err
}

func (c *workTicketController) LiveDelegationOwners(ctx context.Context, parents []models.WorkTicket) ([]models.WorkTicket, error) {
	keys := make([][]any, 0, len(parents))
	ids := make([]string, 0, len(parents))
	for _, parent := range parents {
		keys = append(keys, []any{parent.ID, parent.Generation})
		ids = append(ids, parent.ID)
	}
	var rows []models.WorkTicket
	err := controllerDB(ctx, c.db).Select("id", "generation", "owner_kind", "owner_id", "owner_waker_id", "work_chat_id").
		Where("parent_ticket_id IN ? AND (parent_ticket_id, parent_generation) IN ? AND status NOT IN ?",
			ids, keys, []constants.WorkTicketStatus{constants.WorkTicketStatusCompleted, constants.WorkTicketStatusStopped}).
		Find(&rows).Error
	if err != nil {
		err = databaseError("read_live_work_ticket_children", "", err)
	}
	return rows, err
}

func (c *workTicketController) TransferDelegations(ctx context.Context, parentID string, previous, next int64) error {
	err := controllerDB(ctx, c.db).Model(&models.WorkTicket{}).
		Where("parent_ticket_id = ? AND parent_generation = ?", parentID, previous).
		UpdateColumn("parent_generation", next).Error
	if err != nil {
		err = databaseError("transfer_work_ticket_child_return_authority", parentID, err)
	}
	return err
}

func (c *workTicketController) PendingDelegations(ctx context.Context, after string, limit int) ([]models.WorkTicket, error) {
	var rows []models.WorkTicket
	err := controllerDB(ctx, c.db).Where("parent_ticket_id <> '' AND generation = 0 AND status = ? AND id > ?", constants.WorkTicketStatusActive, after).
		Order("id").Limit(limit).Find(&rows).Error
	if err != nil {
		err = databaseError("read_pending_work_ticket_delegations", "", err)
	}
	return rows, err
}

func (c *workTicketController) WaitingDelegationParentIDs(ctx context.Context, after string, limit int) ([]string, error) {
	var ids []string
	err := controllerDB(ctx, c.db).Table("work_tickets INDEXED BY idx_work_ticket_awaiting_returns").
		Where("awaiting_delegation_returns = 1 AND id > ?", after).Order("id").Limit(limit).Pluck("id", &ids).Error
	if err != nil {
		return nil, databaseError("read_work_ticket_delegation_parents", "", err)
	}
	return ids, nil
}

func (c *workTicketController) DelegationReports(ctx context.Context, ids []string, limit int) ([]models.WorkTicketReport, error) {
	var rows []models.WorkTicketReport
	err := controllerDB(ctx, c.db).Where("ticket_id IN ? AND message_id = id AND reply_to_report_id = ''", ids).Order("id").Limit(limit).Find(&rows).Error
	if err != nil {
		err = databaseError("read_direct_work_ticket_returns", "", err)
	}
	return rows, err
}

func (c *workTicketController) DelegationTurnReports(ctx context.Context, executions []string, statuses []constants.WorkTicketStatus, after string, limit int) ([]models.WorkTicketReport, error) {
	var rows []models.WorkTicketReport
	err := controllerDB(ctx, c.db).Where("execution_id IN ? AND status IN ? AND message_id = id AND reply_to_report_id = '' AND id > ?", executions, statuses, after).
		Order("id").Limit(limit).Find(&rows).Error
	if err != nil {
		err = databaseError("read_work_ticket_delegation_turn_reports", "", err)
	}
	return rows, err
}

func (c *workTicketController) DelegationReplyForQuestion(ctx context.Context, reportID string) (models.WorkTicketReport, error) {
	var row models.WorkTicketReport
	err := controllerDB(ctx, c.db).Where("reply_to_report_id <> '' AND reply_to_report_id = ?", reportID).Limit(1).Find(&row).Error
	if err != nil {
		err = databaseError("read_work_ticket_delegation_reply", reportID, err)
	}
	return row, err
}

func (c *workTicketController) PendingDelegationReplies(ctx context.Context, after string, limit int) ([]models.WorkTicketReport, error) {
	var rows []models.WorkTicketReport
	err := controllerDB(ctx, c.db).Table("work_ticket_reports INDEXED BY idx_work_ticket_undelivered").
		Where("message_id = '' AND reply_to_report_id <> '' AND status = ? AND id > ?", constants.WorkTicketStatusWaiting, after).
		Order("id").Limit(limit).Find(&rows).Error
	if err != nil {
		err = databaseError("read_pending_work_ticket_delegation_replies", "", err)
	}
	return rows, err
}

func (c *workTicketController) BlockDelegationReply(ctx context.Context, reply models.WorkTicketReport) error {
	result := controllerDB(ctx, c.db).Model(&models.WorkTicketReport{}).
		Where("id = ? AND ticket_id = ? AND message_id = '' AND reply_to_report_id <> '' AND status = ?",
			reply.ID, reply.TicketID, constants.WorkTicketStatusWaiting).
		UpdateColumn("status", constants.WorkTicketStatusBlocked)
	return workTicketChanged(result, "block_delegation_reply", reply.ID)
}

func (c *workTicketController) ReserveDelegationExecution(ctx context.Context, previous, next models.WorkTicket) error {
	directories, _ := json.Marshal(next.AllowedDirectories)
	result := controllerDB(ctx, c.db).Model(&models.WorkTicket{}).
		Where("id = ? AND generation = 0 AND pending_execution_id = '' AND parent_ticket_id = ? AND status = ?",
			previous.ID, previous.ParentTicketID, constants.WorkTicketStatusActive).
		UpdateColumns(map[string]any{"pending_execution_id": next.PendingExecutionID, "working_directory": next.WorkingDirectory,
			"allowed_directories": string(directories), "permission_level": next.PermissionLevel, "updated_at": next.UpdatedAt})
	return workTicketChanged(result, "reserve_work_ticket_delegation", previous.ID)
}

func (c *workTicketController) DelegationBlocker(ctx context.Context, ticket models.WorkTicket) (models.WorkTicketReport, error) {
	return workTicketRow[models.WorkTicketReport](controllerDB(ctx, c.db).
		Where("ticket_id = ? AND execution_id = ? AND status = ? AND content = ? AND message_id = id AND reply_to_report_id = ''",
			ticket.ID, ticket.CurrentExecutionID, constants.WorkTicketStatusBlocked, ticket.Summary).Order("id").Limit(1),
		"read_work_ticket_delegation_blocker", ticket.ID)
}

// activityFields 只选取归属、状态、分支和标题。列表多读一个字符用于判断省略号，详情单独读取原工单。
// 目录、模型、委派补充上下文和回件摘要都不参与活动列表渲染。
const activityFields = "id,work_chat_id,status,updated_at,origin_kind,origin_id,owner_kind,owner_id,owner_waker_id," +
	"generation,current_execution_id,pending_execution_id,created_at,parent_ticket_id,parent_execution_id,delegator_waker_id," +
	"delegation_failed,awaiting_delegation_returns,transferred,substr(delegation_content,1,97) AS delegation_content"

// ActivityCandidates 读取主会话工单树与受托子单，调用方必须校验读取和跳转范围。
func (c *workTicketController) ActivityCandidates(ctx context.Context, conversationID, subjectType, subjectID string, rootMessageIDs ...string) ([]models.WorkTicket, error) {
	db := controllerDB(ctx, c.db)
	const limit = 100
	var rows []models.WorkTicket
	roots := db.Where("origin_kind = ? AND origin_id = ? AND origin_id <> '' AND parent_ticket_id = ''", constants.WorkTicketOriginMain, conversationID)
	if len(rootMessageIDs) == 0 {
		roots = roots.Order("created_at DESC, id DESC").Limit(limit)
	} else {
		var ticketIDs []string
		if err := db.Model(&models.WorkTicketInput{}).
			Where("origin_kind = ? AND origin_id = ? AND message_id IN ? AND confirmed_at IS NOT NULL", constants.WorkTicketOriginMain, conversationID, rootMessageIDs).
			Distinct().Pluck("ticket_id", &ticketIDs).Error; err != nil {
			return nil, databaseError("read_work_activity_root_inputs", conversationID, err)
		}
		roots = roots.Where("id IN ?", append(slices.Clone(rootMessageIDs), ticketIDs...))
	}
	if err := roots.Select(activityFields).Find(&rows).Error; err != nil {
		return nil, databaseError("read_work_activity_roots", conversationID, err)
	}
	seen := make(map[string]bool)
	for _, row := range rows {
		seen[row.ID] = true
	}
	frontier := append([]models.WorkTicket(nil), rows...)
	for depth := 0; len(frontier) > 0 && depth < constants.WorkTicketDelegationDepth; depth++ {
		ids := make([]string, 0, len(frontier))
		for _, row := range frontier {
			ids = append(ids, row.ID)
		}
		frontier = nil
		encoded, _ := json.Marshal(ids)
		children := db.Where("parent_ticket_id IN (SELECT value FROM json_each(?))", string(encoded))
		if len(rootMessageIDs) == 0 {
			children = children.Order("created_at DESC, id DESC").Limit(limit)
		} else if depth == 0 {
			// 只展开本页发出的分支。没有可定位输入的旧分支沿用根消息。
			sourceInputs := activitySourceInputs(db, conversationID).
				Select("execution_id").
				Where("execution_id = work_tickets.parent_execution_id AND ticket_id = work_tickets.parent_ticket_id")
			pageInputs := sourceInputs.Session(&gorm.Session{}).Where(activitySourceMessage+" IN ?", rootMessageIDs)
			children = children.Where("(EXISTS (?) OR (parent_ticket_id IN ? AND NOT EXISTS (?)))", pageInputs, rootMessageIDs, sourceInputs)
		}
		if err := children.Select(activityFields).Find(&frontier).Error; err != nil {
			return nil, databaseError("read_work_activity_children", conversationID, err)
		}
		for _, row := range frontier {
			if !seen[row.ID] {
				seen[row.ID] = true
				rows = append(rows, row)
			}
		}
	}
	if len(rootMessageIDs) != 0 {
		return rows, nil
	}
	if subjectType == "waker" || subjectType == "team" {
		var incoming []models.WorkTicket
		if err := activityRecipient(db, subjectType, subjectID).Select(activityFields).Where("parent_ticket_id <> ''").Order("created_at DESC, id DESC").Limit(limit).Find(&incoming).Error; err != nil {
			return nil, databaseError("read_work_activity_received", subjectID, err)
		}
		for _, row := range incoming {
			if !seen[row.ID] {
				rows = append(rows, row)
			}
		}
	}
	return rows, nil
}

// activityAncestors 按层补齐收件方看不到的上级工单。只读取归属和父子关系，不把父单加入可见列表。
func activityAncestors(db *gorm.DB, rows []models.WorkTicket) (map[string]models.WorkTicket, error) {
	byID := make(map[string]models.WorkTicket, len(rows))
	for _, row := range rows {
		byID[row.ID] = row
	}
	level := rows
	for depth := 0; len(level) > 0 && depth < constants.WorkTicketDelegationDepth; depth++ {
		var missing []string
		for _, row := range level {
			if _, found := byID[row.ParentTicketID]; !found && row.ParentTicketID != "" {
				missing = append(missing, row.ParentTicketID)
			}
		}
		if len(missing) == 0 {
			break
		}
		parents, err := readRelatedRows[models.WorkTicket](db, "id",
			"id,parent_ticket_id,parent_execution_id,origin_id,origin_kind,owner_kind,owner_id,owner_waker_id,transferred", missing)
		if err != nil {
			return nil, err
		}
		for _, row := range parents {
			byID[row.ID] = row
		}
		level = parents
	}
	return byID, nil
}

// SidebarQueuedWork 保留来源的队首身份，首次派工在工作记录可用前定位原公开输入。
type SidebarQueuedWork struct {
	// Input 是未完成交接的首条输入，不包含私有正文和执行配置。
	Input models.MainConversationInput
	// Origin 是首次派工对应的可见用户消息。
	Origin models.MainConversationMessage
	// ScopeID 是公开消息所属的独立团队会话标识。
	ScopeID string
}

// SidebarActivityCandidates 按归属查找排队、等待回件、执行中和最近结束的工作。
func (c *workTicketController) SidebarActivityCandidates(ctx context.Context, subjectType, subjectID string) ([]models.WorkTicket, map[string]SidebarQueuedWork, error) {
	db := controllerDB(ctx, c.db)
	origins := db.Model(&models.MainConversation{}).Select("id").
		Where("subject_type = ? AND subject_id = ? AND removed_at = 0", subjectType, subjectID)
	own := db.Where("parent_ticket_id = '' AND origin_id IN (?)", origins)
	incoming := activityRecipient(db, subjectType, subjectID).Where("parent_ticket_id <> ''")
	var rows []models.WorkTicket
	cutoff := time.Now().UnixMilli() - constants.SidebarCompletedWorkMillis
	// 公开答复、工单状态与执行终态可以分别提交。只按同一来源的当前执行取时间。
	execution := db.Model(&models.Chat{}).Select("1").
		Where("id = work_tickets.work_chat_id AND waker_id = work_tickets.owner_waker_id").
		Where("active_execution_id = work_tickets.current_execution_id OR (active_execution_id = '' AND last_ended_execution_id = work_tickets.current_execution_id AND last_ended_execution_at > ?)", cutoff)
	open := db.Where("status = ? AND current_execution_id = ''", constants.WorkTicketStatusActive).
		Or("pending_execution_id <> '' AND status <> ?", constants.WorkTicketStatusStopped).
		Or("awaiting_delegation_returns = 1 AND status IN ?", []constants.WorkTicketStatus{constants.WorkTicketStatusActive, constants.WorkTicketStatusWaiting})
	queued, err := sidebarQueuedWork(db, origins)
	if err != nil {
		return nil, nil, err
	}
	if len(queued) != 0 {
		ids, _ := json.Marshal(slices.Collect(maps.Keys(queued)))
		open = open.Or("work_chat_id IN (SELECT value FROM json_each(?)) AND status <> ?", string(ids), constants.WorkTicketStatusStopped)
	}
	err = db.Select(activityFields).Where("origin_kind = ? AND work_chat_id <> ''", constants.WorkTicketOriginMain).
		Where(own.Or(incoming)).
		Where(open.Or("current_execution_id <> '' AND EXISTS (?)", execution)).Find(&rows).Error
	if err != nil {
		return nil, nil, databaseError("read_sidebar_work_activity", subjectID, err)
	}
	return rows, queued, nil
}

func sidebarQueuedWork(db, origins *gorm.DB) (map[string]SidebarQueuedWork, error) {
	// 输入表包含完整历史。只在待交接索引上按来源选出队首，再按主键读取展示字段。
	heads := db.Table("main_conversation_inputs INDEXED BY idx_main_input_conversation_open").
		Select("MIN(sequence)").Where(openMainInputs).
		Where("conversation_id IN (?) AND work_chat_id <> '' AND history_removed = 0", origins).
		Where("(start_work = 1 OR ticket_reply_id <> '') AND entry_point <> ?", models.MainConversationTransferredReply).
		Group("work_chat_id")
	var inputs []models.MainConversationInput
	err := db.Select("conversation_id,work_chat_id,public_message_id,public_reply_id,execution_id,start_work,created_at").
		Where("sequence IN (?)", heads).Find(&inputs).Error
	if err != nil {
		return nil, databaseError("read_sidebar_work_queue", "", err)
	}
	if len(inputs) == 0 {
		return nil, nil
	}
	queued := make(map[string]SidebarQueuedWork, len(inputs))
	var messages, conversations []string
	for _, input := range inputs {
		queued[input.WorkChatID] = SidebarQueuedWork{Input: input}
		if input.StartWork && input.PublicReplyID != "" {
			messages = append(messages, input.PublicReplyID)
			conversations = append(conversations, input.ConversationID)
		}
	}
	// 只读取公开输入的标题，排队中的 Worker 指令不能作为侧栏预览。
	visible := db.Where("role = ? AND admission_pending = 0 AND removed_at = 0 AND default_conversation = 0", constants.MessageRoleUser)
	anchors, err := readRelatedRows[models.MainConversationMessage](visible, "id", "id,conversation_id,substr(content,1,97) AS content", messages)
	if err != nil {
		return nil, err
	}
	owners, err := readRelatedRows[models.MainConversation](db, "id", "id,scope_id", conversations)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]models.MainConversationMessage, len(anchors))
	for _, anchor := range anchors {
		byID[anchor.ID] = anchor
	}
	scopes := make(map[string]string, len(owners))
	for _, owner := range owners {
		scopes[owner.ID] = owner.ScopeID
	}
	for chatID, row := range queued {
		if origin := byID[row.Input.PublicReplyID]; row.Input.StartWork && origin.ConversationID == row.Input.ConversationID {
			row.Origin = origin
			row.ScopeID = scopes[origin.ConversationID]
			queued[chatID] = row
		}
	}
	return queued, nil
}

func activityRecipient(db *gorm.DB, subjectType, subjectID string) *gorm.DB {
	if subjectType == "waker" {
		return db.Where("owner_waker_id = ?", subjectID)
	}
	return db.Where("owner_kind = ? AND owner_id = ?", subjectType, subjectID)
}

// ActivitySourceInputs 核对父执行有可定位的公开交办，内部唤醒沿用持久化的原交办绑定。
func (c *workTicketController) ActivitySourceInputs(ctx context.Context, conversationID string, executionIDs []string) ([]models.WorkTicketInput, error) {
	if len(executionIDs) == 0 {
		return nil, nil
	}
	encoded, _ := json.Marshal(executionIDs)
	var inputs []models.WorkTicketInput
	if err := activitySourceInputs(controllerDB(ctx, c.db), conversationID).
		Select("execution_id", "ticket_id", "message_id", "main_reply_message_id").
		Where("execution_id IN (SELECT value FROM json_each(?))", string(encoded)).
		Find(&inputs).Error; err != nil {
		return nil, databaseError("read_work_activity_source_inputs", conversationID, err)
	}
	return inputs, nil
}

const activitySourceMessage = "COALESCE(NULLIF(work_ticket_inputs.main_reply_message_id, ''), work_ticket_inputs.message_id)"

// activitySourceInputs 只允许有效公开消息成为委派展示锚点。
func activitySourceInputs(db *gorm.DB, conversationID string) *gorm.DB {
	publicInput := db.Model(&models.MainConversationMessage{}).Select("id").
		Where("id = "+activitySourceMessage).
		Where("conversation_id = ? AND role = ? AND removed_at = 0 AND admission_pending = 0", conversationID, constants.MessageRoleUser)
	return db.Model(&models.WorkTicketInput{}).
		Where("origin_kind = ? AND origin_id = ? AND confirmed_at IS NOT NULL", constants.WorkTicketOriginMain, conversationID).
		Where("EXISTS (?)", publicInput)
}

// PublishActivityChange 用无内容的事件更新发起会话和接收伙伴的活动投影。
func (c *workTicketController) PublishActivityChange(ctx context.Context, ticket models.WorkTicket) {
	db := controllerDB(ctx, c.db)
	root := ticket
	// 变更事件只需要根地址，逐级定位时不读取任何交办、背景或报告正文。
	for depth := 0; root.ParentTicketID != "" && depth < constants.WorkTicketDelegationDepth; depth++ {
		query := db.Select("id", "parent_ticket_id", "origin_kind", "origin_id").Where("id = ?", root.ParentTicketID)
		parent, err := workTicketRow[models.WorkTicket](query, "read_work_activity_parent", root.ParentTicketID)
		if err != nil || parent.ID == "" {
			return
		}
		root = parent
	}
	if root.OriginKind != constants.WorkTicketOriginMain || root.ParentTicketID != "" {
		return
	}
	var owner models.MainConversation
	if err := db.Select("subject_type", "subject_id").Where("id = ?", root.OriginID).Take(&owner).Error; err != nil {
		return
	}
	publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource(owner.SubjectType, owner.SubjectID))
	if ticket.ParentTicketID != "" && ticket.OwnerWakerID != "" && (owner.SubjectType != "waker" || owner.SubjectID != ticket.OwnerWakerID) {
		publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource("waker", ticket.OwnerWakerID))
	}
	if ticket.ParentTicketID != "" && ticket.OwnerKind == "team" && (owner.SubjectType != "team" || owner.SubjectID != ticket.OwnerID) {
		publishCommittedChange(ctx, c.db, constants.MainConversationEventTopic, eventsResource("team", ticket.OwnerID))
	}
}

func (c *workTicketController) publishDelegationAttentionChange(ctx context.Context, previous, next models.WorkTicket) {
	pending := func(ticket models.WorkTicket) bool {
		return (ticket.ParentTicketID != "" && ticket.CurrentExecutionID == "" && ticket.Status == constants.WorkTicketStatusActive) ||
			(ticket.AwaitingDelegationReturns && ticket.Status == constants.WorkTicketStatusWaiting)
	}
	if pending(previous) != pending(next) || (pending(next) && previous.WorkChatID != next.WorkChatID) {
		publishCommittedChange(ctx, c.db, "work-board", eventsResource("global", ""))
		if previous.AwaitingDelegationReturns && !next.AwaitingDelegationReturns {
			publishInboxActivity(ctx, c.db, previous.CurrentExecutionID)
		}
	}
}

// DelegationRoster 只读取授权所需的身份，不加载运行配置。
func (c *workTicketController) DelegationRoster(ctx context.Context, teamID string) (models.ChannelRoster, error) {
	db := controllerDB(ctx, c.db)
	var roster models.ChannelRoster
	if err := db.Select("id", "lead_waker_id").Where("id = ?", teamID).Limit(1).Find(&roster.Team).Error; err != nil {
		return roster, databaseError("work_ticket_delegate_team", teamID, err)
	}
	if roster.Team.ID == "" {
		return roster, nil
	}
	if err := db.Select("channel_id", "waker_id").Where("channel_id = ?", teamID).Find(&roster.Members).Error; err != nil {
		return roster, databaseError("work_ticket_delegate_member", teamID, err)
	}
	return roster, nil
}
