package work_tickets

import (
	"cmp"
	"context"
	"maps"
	"slices"
	"sort"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 查询伙伴或团队的工单活动
type ListWorkTicketActivity struct {
	ginx.MethodGet
	// 主体类型
	SubjectType string `in:"query" name:"subjectType" validate:"required,oneof=waker team"`
	// 主体标识
	SubjectID string `in:"query" name:"subjectId" validate:"required,max=32"`
	// 独立会话标识
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
	// 侧栏当前活动
	Sidebar bool `in:"query" name:"sidebar"`
	// 工单标识
	TicketID string `in:"query" name:"ticketId" validate:"omitempty,max=32"`
	// 原交办标识
	RootMessageIDs []string `in:"query" name:"rootMessageId" validate:"omitempty,max=100,dive,min=1,max=32"`
}

// 工单活动
type workTicketActivity struct {
	// 工单标识
	TicketID string `json:"ticketId"`
	// 直接父工单
	ParentTicketID string `json:"parentTicketId,omitempty"`
	// 来源主体类型
	SourceSubjectType string `json:"sourceSubjectType"`
	// 来源主体标识
	SourceSubjectID string `json:"sourceSubjectId"`
	// 来源独立会话
	SourceConversationID string `json:"sourceConversationId,omitempty"`
	// 公开交办消息
	SourceMessageID string `json:"sourceMessageId"`
	// 当前责任伙伴
	ExecutorWakerID string `json:"executorWakerId"`
	// 委派发起伙伴
	SenderWakerID string `json:"senderWakerId,omitempty"`
	// 工单创建时间
	CreatedAt int64 `json:"createdAt,omitempty"`
	// 本轮开始时间
	RoundStartedAt int64 `json:"roundStartedAt,omitempty"`
	// 执行结束时间
	CompletedAt int64 `json:"completedAt,omitempty"`
	// 工作标题
	Title string `json:"title"`
	// 委派正文
	Content string `json:"content,omitempty"`
	// 伙伴回信标识
	ReplyID string `json:"replyId,omitempty"`
	// 伙伴回信时间
	ReplyAt int64 `json:"replyAt,omitempty"`
	// 伙伴回信正文
	ReplyContent string `json:"replyContent,omitempty"`
	// 工作状态
	State string `json:"state"`
	// 实际运行时
	RuntimeID string `json:"runtimeId,omitempty"`
	// 工作会话标识
	WorkChatID string `json:"workChatId,omitempty"`
	// 工作主体类型
	WorkSubjectType string `json:"workSubjectType,omitempty"`
	// 工作主体标识
	WorkSubjectID string `json:"workSubjectId,omitempty"`
	// 工作独立会话
	WorkConversationID string `json:"workConversationId,omitempty"`
	// 受托工作
	Received bool `json:"received"`
}

// Path 返回受权工单活动查询入口。
func (*ListWorkTicketActivity) Path() string { return "/activity" }

// Validate 区分主体侧栏聚合和单会话查询。
func (o *ListWorkTicketActivity) Validate(*gin.Context) error {
	if (o.ConversationID != "" && o.SubjectType != "team") ||
		(o.Sidebar && (o.ConversationID != "" || o.TicketID != "" || len(o.RootMessageIDs) != 0)) {
		return status_error.BadRequest
	}
	return nil
}

// Output 按工单归属查询活动，单项查询可读取已授权工作记录里的原始委派正文。
func (o *ListWorkTicketActivity) Output(ctx *gin.Context) (interface{}, error) {
	request := ctx.Request.Context()
	var out []workTicketActivity
	var active map[string]string
	err := global.TransactionControllerManager.Transaction(request, func(tx context.Context) error {
		// 每次重读都从空页开始，避免事务重试沿用上一次的资格或执行状态。
		page := activityPage{query: o, store: controllers.NewWorkTicketController(global.DB)}
		rows, err := page.candidates(tx)
		if err != nil {
			return err
		}
		if err := page.loadSources(tx, rows); err != nil {
			return err
		}
		out, err = page.project(tx, rows)
		active = page.active
		return err
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	// SQLite 快照只指出可能活跃的执行。离开读事务后才向 Chat 日志确认运行状态。
	if err := o.confirmRunning(request, out, active); err != nil {
		return nil, ginx.WithStack(err)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].TicketID < out[j].TicketID })
	return out, nil
}

// activityPage 只在一次读事务中组装本页。相同来源、祖先、团队均复用该次读取结果。
type activityPage struct {
	// query 区分会话页、单项详情与侧栏。
	query *ListWorkTicketActivity
	// store 读取工单、父子关系和已确认的回件。
	store controllers.WorkTicketStore
	// conversationID 标识本次选中的公开地址，侧栏跨会话读取时为空。
	conversationID string
	// anchors 把本页用户输入和它派生的交办都映射到原消息。
	anchors map[string]string
	// inputs 按父执行找实际发出委派的那一轮。
	inputs map[string]models.WorkTicketInput
	// queued 是侧栏仍未对应工作记录的队首。
	queued map[string]controllers.SidebarQueuedWork
	// sources 是当前读事务核对过的工作来源、父链和主体。
	sources controllers.WorkActivitySources
	// replies 收集有权显示直接回件的子单。
	replies map[string]models.WorkTicket
	// active 指向需要在事务外核对的执行。
	active map[string]string
}

// candidates 先核对请求主体和独立会话，再按入口选取候选。分页时把派工引用还原到该页用户原话。
func (page *activityPage) candidates(tx context.Context) ([]models.WorkTicket, error) {
	o := page.query
	if err := global.ValidateWorkTicketSubject(tx, o.SubjectType, o.SubjectID); err != nil {
		return nil, err
	}
	var err error
	if o.Sidebar {
		var rows []models.WorkTicket
		rows, page.queued, err = page.store.SidebarActivityCandidates(tx, o.SubjectType, o.SubjectID)
		return rows, err
	}
	page.conversationID, err = o.readConversationID(tx)
	if err != nil {
		return nil, err
	}
	if o.TicketID != "" {
		row, err := page.store.Ticket(tx, o.TicketID)
		if err != nil || row.ID == "" {
			return nil, err
		}
		return []models.WorkTicket{row}, nil
	}
	ids := o.RootMessageIDs
	if len(ids) > 0 {
		assignments, err := global.MainConversationControllerManager.DispatchAssignments(tx, page.conversationID, ids)
		if err != nil {
			return nil, err
		}
		page.anchors = make(map[string]string, len(ids)+len(assignments))
		for _, id := range ids {
			page.anchors[id] = id
		}
		ids = slices.Clone(ids)
		for _, a := range assignments {
			if _, present := page.anchors[a.ReplyToMessageID]; present {
				page.anchors[a.ID] = a.ReplyToMessageID
				ids = append(ids, a.ID)
			}
		}
	}
	return page.store.ActivityCandidates(tx, page.conversationID, o.SubjectType, o.SubjectID, ids...)
}

// loadSources 只为本页读取工作状态。需要按公开原话分页时，额外批量取父执行的输入绑定。
func (page *activityPage) loadSources(tx context.Context, rows []models.WorkTicket) error {
	var err error
	page.sources, err = global.MainConversationControllerManager.ActivityWorkSources(tx, rows)
	if err != nil || page.anchors == nil {
		return err
	}
	var executions []string
	for _, row := range rows {
		if row.ParentExecutionID != "" {
			executions = append(executions, row.ParentExecutionID)
		}
	}
	inputs, err := page.store.ActivitySourceInputs(tx, page.conversationID, executions)
	if err != nil {
		return err
	}
	page.inputs = make(map[string]models.WorkTicketInput, len(inputs))
	for _, input := range inputs {
		page.inputs[input.ExecutionID] = input
	}
	return nil
}

// project 逐项核对可见性，最后补充未接纳的队首和直接回件。
func (page *activityPage) project(tx context.Context, rows []models.WorkTicket) ([]workTicketActivity, error) {
	o := page.query
	page.active = make(map[string]string)
	page.replies = make(map[string]models.WorkTicket)
	out := make([]workTicketActivity, 0, len(rows))
	for _, row := range rows {
		view, err := page.item(tx, row)
		if err != nil {
			return nil, err
		}
		if view != nil {
			out = append(out, *view)
			delete(page.queued, view.WorkChatID)
		}
	}
	// 首次接纳前没有可打开的工作记录。沿预留工单身份展示，点击定位原交办。
	for _, pending := range page.queued {
		if pending.Origin.ID == "" {
			continue
		}
		out = append(out, workTicketActivity{
			TicketID: pending.Input.PublicMessageID, State: "queued", CreatedAt: pending.Input.CreatedAt, RoundStartedAt: pending.Input.CreatedAt,
			SourceSubjectType: o.SubjectType, SourceSubjectID: o.SubjectID, SourceConversationID: pending.ScopeID,
			SourceMessageID: pending.Origin.ID, Title: activityTitle(pending.Origin.Content),
		})
	}

	return out, attachPartnerReplies(tx, page.store, out, page.replies, o.TicketID != "")
}

// item 从子单沿原父链找回发起人，再按请求主体、团队名册和工作来源决定可见字段。
func (page *activityPage) item(tx context.Context, row models.WorkTicket) (*workTicketActivity, error) {
	o := page.query
	root, branch, delegates, senderWakerID := page.ancestry(row)
	if root.ID == "" || root.ParentTicketID != "" || root.OriginKind != constants.WorkTicketOriginMain {
		return nil, nil
	}

	sourceMessageID, err := page.anchor(tx, root, branch)
	if err != nil || sourceMessageID == "" {
		return nil, err
	}
	source, known := page.sources.Origins[root.OriginID]
	if !known {
		return nil, nil
	}
	received := root.OriginID != page.conversationID
	if o.Sidebar {
		received = source.SubjectType != o.SubjectType || source.SubjectID != o.SubjectID
	}
	if received {
		isOwner := row.OwnerKind == o.SubjectType && row.OwnerID == o.SubjectID
		isExecutor := o.SubjectType == "waker" && row.OwnerWakerID == o.SubjectID
		if row.ParentTicketID == "" || (!isOwner && !isExecutor) {
			return nil, nil
		}
	}
	canOpen := canOpenDelegatedWork(page.sources.Rosters, source, root, delegates)
	if received && !canOpen {
		return nil, nil
	}
	view := workTicketActivity{
		TicketID: row.ID, ParentTicketID: row.ParentTicketID, CreatedAt: row.CreatedAt,
		SourceSubjectType: source.SubjectType, SourceSubjectID: source.SubjectID, SourceMessageID: sourceMessageID,
		SourceConversationID: source.ScopeID,
		ExecutorWakerID:      row.OwnerWakerID, SenderWakerID: senderWakerID, State: string(row.Status), Received: received,
	}
	if row.Status == constants.WorkTicketStatusActive && row.CurrentExecutionID == "" {
		view.State = "queued"
	}
	if row.Status == constants.WorkTicketStatusBlocked && row.DelegationFailed {
		view.State = "failed"
	} else if row.Status == constants.WorkTicketStatusWaiting && row.AwaitingDelegationReturns {
		view.State = "waiting_delegation"
	}
	receivedInConversation := !received || o.Sidebar || row.OriginKind == constants.WorkTicketOriginMain && row.OriginID == page.conversationID
	if canOpen {
		view.WorkSubjectType, view.WorkSubjectID = row.OwnerKind, row.OwnerID
		if dest, ok := page.sources.Chats[row.WorkChatID]; ok && dest.Work.WakerID == row.OwnerWakerID {
			if received && !o.Sidebar {
				receivedInConversation = dest.Owner.ID == page.conversationID
			}
			if !view.attachWork(row, dest, page.queued, page.active, o.Sidebar, o.TicketID != "") {
				return nil, nil
			}
		}
	}
	if o.Sidebar && view.WorkChatID == "" {
		return nil, nil
	}
	if !receivedInConversation {
		return nil, nil
	}
	// 普通伙伴只看自己发出的直接请求和获准打开的收件来源。
	if !received && !o.Sidebar && source.SubjectType == "waker" &&
		branch.ID == row.ID && row.ParentTicketID != "" && senderWakerID == source.SubjectID &&
		row.OwnerKind == "waker" && row.OwnerWakerID != senderWakerID && view.WorkChatID != "" &&
		row.Status == constants.WorkTicketStatusCompleted && row.CurrentExecutionID != "" {
		page.replies[row.CurrentExecutionID] = row
	}
	return &view, nil
}

func (page *activityPage) anchor(tx context.Context, root, branch models.WorkTicket) (string, error) {
	id := root.ID
	if input, ok := page.inputs[branch.ParentExecutionID]; ok && input.TicketID == root.ID {
		id = cmp.Or(input.MainReplyMessageID, input.MessageID)
	}
	if page.anchors != nil {
		return page.anchors[id], nil
	}
	if page.query.TicketID == "" || branch.ParentTicketID == "" {
		return id, nil
	}
	row, found, err := global.MainConversationControllerManager.FindMessage(tx, root.OriginID, id)
	if err != nil {
		return "", err
	}
	if found && row.IsDispatchAssignment() {
		return row.ReplyToMessageID, nil
	}
	return id, nil
}

func (o *ListWorkTicketActivity) confirmRunning(request context.Context, out []workTicketActivity, active map[string]string) error {
	if global.ChatService != nil {
		for i := range out {
			row := &out[i]
			executionID := active[row.TicketID]
			if executionID == "" {
				continue
			}
			execution, err := global.ChatService.ReadExecution(request, row.WorkChatID, executionID)
			if util.HasStatusCode(err, status_error.ChatNotFound) ||
				util.HasStatusCode(err, status_error.ExecutionNotFound) ||
				util.HasStatusCode(err, status_error.ChatLogNativeOutcomePending) {
				continue
			}
			if err != nil {
				return err
			}
			if execution.ChatID == row.WorkChatID && execution.ID == executionID && execution.Status == constants.ExecutionStatusRunning {
				row.State = string(constants.ExecutionStatusRunning)
				if o.Sidebar && row.RoundStartedAt == 0 {
					row.RoundStartedAt = execution.CreatedAt
				}
			}
		}
	}
	return nil
}

// canOpenDelegatedWork 保留原会话的可见范围，也核对移交后负责派工的团队。名册只在本次读事务内复用。
func canOpenDelegatedWork(rosters map[string]models.ChannelRoster, origin models.MainConversation, root models.WorkTicket, delegates []string) bool {
	if len(delegates) == 0 {
		return true
	}
	var teams []string
	if origin.SubjectType == "team" {
		teams = append(teams, origin.SubjectID)
	}
	if root.IsTeamOwnedMainRoot() && (origin.SubjectType != "team" || origin.SubjectID != root.OwnerID) {
		teams = append(teams, root.OwnerID)
	}
	for _, teamID := range teams {
		roster := rosters[teamID]
		if root.IsTeamOwnedMainRoot() && teamID == root.OwnerID && !roster.Team.AuthorizesWorkActor(root.OwnerWakerID, roster.Members) {
			return false
		}
		if !roster.AuthorizesDelegates(delegates) {
			return false
		}
	}
	return true
}

// attachWork 只接收当前执行者获准访问的来源。首次排队可以展示标题，正文和跳转要求已有工作 Chat。
func (view *workTicketActivity) attachWork(row models.WorkTicket, source controllers.WorkActivitySource, queued map[string]controllers.SidebarQueuedWork,
	activeExecutions map[string]string, sidebar, detail bool) bool {
	chat := source.Chat
	if chat == nil {
		if row.ParentTicketID != "" && row.Generation == 0 && row.CurrentExecutionID == "" && row.Status == constants.WorkTicketStatusActive {
			view.Title = activityTitle(row.DelegationContent)
		}
		return true
	}
	view.WorkChatID, view.WorkSubjectType, view.WorkSubjectID = chat.ID, source.Owner.SubjectType, source.Owner.SubjectID
	view.WorkConversationID = source.Owner.ScopeID
	if row.ParentTicketID != "" {
		view.Title = activityTitle(row.DelegationContent)
		if detail {
			view.Content = row.DelegationContent
		}
	}
	if view.Title == "" {
		view.Title = activityTitle(chat.Title)
	}
	view.RuntimeID = chat.LastRuntimeID
	if sidebar && row.CurrentExecutionID != "" && row.CurrentExecutionID == cmp.Or(chat.ActiveExecutionID, chat.LastEndedExecutionID) {
		view.RoundStartedAt = chat.LastExecutionStartedAt
	}
	if (sidebar || row.Status == constants.WorkTicketStatusActive) && chat.ActiveExecutionID == row.CurrentExecutionID && row.CurrentExecutionID != "" {
		switch {
		case chat.WaitingApproval:
			view.State = "waiting_approval"
		case chat.WaitingElicitation:
			view.State = "waiting_input"
		default:
			view.State = string(constants.ExecutionStatusPending)
			activeExecutions[row.ID] = chat.ActiveExecutionID
		}
	} else if pending, ok := queued[chat.ID]; ok && pending.Input.ExecutionID != row.CurrentExecutionID && row.Status != constants.WorkTicketStatusStopped {
		view.State = "queued"
		view.RoundStartedAt = pending.Input.CreatedAt
	} else if sidebar && !view.sidebarInactiveState(row, *chat) {
		return false
	}

	return true
}

// sidebarInactiveState 区分尚未执行、等待回件和本轮已结束，不改变公开历史的工单状态。
func (view *workTicketActivity) sidebarInactiveState(row models.WorkTicket, chat models.Chat) bool {
	switch {
	case row.PendingExecutionID != "" && row.Status != constants.WorkTicketStatusStopped:
		view.State = "queued"
		view.RoundStartedAt = row.UpdatedAt
	case row.CurrentExecutionID == "" && row.Status == constants.WorkTicketStatusActive:
		view.State = "queued"
		view.RoundStartedAt = row.CreatedAt
	case row.AwaitingDelegationReturns && (row.Status == constants.WorkTicketStatusWaiting || row.Status == constants.WorkTicketStatusActive):
		view.State = "waiting_delegation"
	case row.CurrentExecutionID != "" && chat.LastEndedExecutionID == row.CurrentExecutionID && chat.LastEndedExecutionAt != nil:
		view.CompletedAt = *chat.LastEndedExecutionAt
		switch {
		case chat.LastEndedExecutionStatus == constants.ExecutionStatusCanceled || row.Status == constants.WorkTicketStatusStopped:
			view.State = string(constants.ExecutionStatusCanceled)
		case chat.LastEndedExecutionStatus == constants.ExecutionStatusFailed || row.Status == constants.WorkTicketStatusBlocked:
			view.State = string(constants.ExecutionStatusFailed)
		case chat.LastEndedExecutionStatus == constants.ExecutionStatusCompleted:
			view.State = string(constants.ExecutionStatusCompleted)
		default:
			return false
		}
	default:
		return false
	}
	return true
}

// attachPartnerReplies 只投影已送达的完成回信，完整正文按单条活动的授权读取。
func attachPartnerReplies(ctx context.Context, store controllers.WorkTicketStore, activity []workTicketActivity, tickets map[string]models.WorkTicket, detail bool) error {
	if len(tickets) == 0 {
		return nil
	}
	executions := slices.Sorted(maps.Keys(tickets))
	replies := make(map[string]models.WorkTicketReport, len(tickets))
	for batch := range slices.Chunk(executions, 100) {
		reports, err := store.DelegationTurnReports(ctx, batch, []constants.WorkTicketStatus{constants.WorkTicketStatusCompleted}, "", len(batch)+1)
		if err != nil {
			return err
		}
		for _, report := range reports {
			if ticket := tickets[report.ExecutionID]; ticket.ID == report.TicketID {
				replies[ticket.ID] = report
			}
		}
	}
	for i := range activity {
		view := &activity[i]
		if report := replies[view.TicketID]; report.ID != "" {
			view.ReplyID, view.ReplyAt = report.ID, tickets[report.ExecutionID].UpdatedAt
			if detail {
				view.ReplyContent = report.Content
			}
		}
	}
	return nil
}

func (o *ListWorkTicketActivity) readConversationID(ctx context.Context) (string, error) {
	store := global.MainConversationControllerManager
	if o.ConversationID == "" {
		return store.SubjectConversationID(ctx, o.SubjectType, o.SubjectID)
	}
	conversation, err := store.Get(ctx, o.ConversationID)
	if err != nil {
		return "", err
	}
	if conversation.ScopeID != o.ConversationID || conversation.SubjectType != o.SubjectType || conversation.SubjectID != o.SubjectID {
		return "", status_error.ChatNotFound.WithParams(map[string]interface{}{"ChatID": o.ConversationID})
	}
	return conversation.ID, nil
}

func activityTitle(title string) string {
	title, _, _ = strings.Cut(strings.TrimSpace(title), "\n")
	runes := []rune(strings.TrimSpace(title))
	if len(runes) > 96 {
		return string(runes[:96]) + "…"
	}
	return string(runes)
}

func (page *activityPage) ancestry(row models.WorkTicket) (root, branch models.WorkTicket, delegates []string, senderWakerID string) {
	root, branch = row, row

	senderWakerID = row.DelegatorWakerID
	for depth := 0; root.ParentTicketID != "" && depth < workticket.MaximumDelegationDepth; depth++ {
		delegates = append(delegates, root.TeamDelegateID())
		branch = root
		root = page.sources.Ancestors[root.ParentTicketID]
		if root.ID == "" {
			break
		}
		// 旧工单未保存发起人，只能使用从未移交的直接父单负责人。
		if depth == 0 && senderWakerID == "" && !root.Transferred {
			senderWakerID = root.OwnerWakerID
		}
	}

	return
}

// SearchWorkDestinations 复用活动列表的父链和名册校验，只返回可打开的工作地址。
func SearchWorkDestinations(ctx context.Context, rows []models.WorkTicket, term string) ([]controllers.SearchEntry, error) {
	if len(rows) == 0 {
		return nil, nil
	}
	page := activityPage{query: &ListWorkTicketActivity{}, active: map[string]string{}, replies: map[string]models.WorkTicket{}}
	if err := page.loadSources(ctx, rows); err != nil {
		return nil, err
	}
	var items []controllers.SearchEntry
	for _, row := range rows {
		root, _, _, _ := page.ancestry(row)
		page.conversationID = root.OriginID
		view, err := page.item(ctx, row)
		if err != nil {
			return nil, err
		}
		if view == nil || view.WorkChatID == "" || !strings.Contains(strings.ToLower(view.Title), strings.ToLower(term)) {
			continue
		}
		item := controllers.SearchEntry{ID: view.WorkChatID, Title: view.Title, UpdatedAt: row.CreatedAt, ConversationID: view.WorkConversationID, LastRuntimeID: view.RuntimeID}
		switch view.WorkSubjectType {
		case "team":
			item.TeamID = view.WorkSubjectID
		case "waker":
			item.WakerID = view.WorkSubjectID
		default:
			continue
		}
		items = append(items, item)
	}
	return items, nil
}
