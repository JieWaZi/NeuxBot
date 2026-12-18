package main_conversations

import (
	"context"
	"sort"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/logx"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 获取主会话
type GetMainConversation struct {
	ginx.MethodGet
	// 主体类型
	SubjectType string `in:"path" name:"subjectType" validate:"required,oneof=waker team"`
	// 主体标识
	SubjectID string `in:"path" name:"subjectId" validate:"required,max=32"`
	// 独立团队会话
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
	// 消息游标
	BeforeSequence int64 `in:"query" name:"beforeSequence" validate:"min=0"`
	// 向新游标
	AfterSequence *int64 `in:"query" name:"afterSequence" validate:"omitempty,min=0"`
	// 定位消息
	AroundMessageID string `in:"query" name:"aroundMessageId" validate:"omitempty,max=32"`
	// 分页上限
	Limit int `in:"query" name:"limit" validate:"min=0,max=100"`
	// 默认会话
	DefaultConversation bool `in:"query" name:"defaultConversation"`
}

// 主会话消息
type MainConversationResponse struct {
	// 会话身份
	models.MainConversation
	// 消息列表
	Messages []MainConversationTimelineMessage `json:"messages"`
	// 团队问答
	TeamQuestions []MainConversationQuestion `json:"teamQuestions,omitempty"`
	// 活跃工作
	ActiveWork []models.MainConversationActivity `json:"activeWork"`
	// 默认来源
	DefaultSource *MainConversationSessionSource `json:"defaultSource,omitempty"`
	// 主会话历史版本
	HistoryVersion *int64 `json:"historyVersion,omitempty"`
	// 历史操作核对的默认来源
	HistoryDefaultSourceID string `json:"historyDefaultSourceId,omitempty"`
	// 可压缩上下文
	CanCompactHistory bool `json:"canCompactHistory,omitempty"`
	// 已接纳但未进入工作记录的交办
	PendingInputs []MainConversationQueuedInput `json:"pendingInputs,omitempty"`
	// 等待工作启动或直属回件的交办
	WaitingReplyInputIDs []string `json:"waitingReplyInputIds,omitempty"`
	// 待回信的发件
	PendingPartnerMessages []models.PendingPartnerMessage `json:"pendingPartnerMessages,omitempty"`
	// 更早记录
	HasMore bool `json:"hasMore"`
	// 上页游标
	NextBeforeSequence int64 `json:"nextBeforeSequence,omitempty"`
	// 更新记录
	HasNewer *bool `json:"hasNewer,omitempty"`
	// 下页游标
	NextAfterSequence int64 `json:"nextAfterSequence,omitempty"`
}

// 工作来源续接配置
type MainConversationSessionSource struct {
	// 来源标识
	ID string `json:"id"`
	// 上次智能体
	LastRuntimeID string `json:"lastRuntimeId"`
	// 上次账号
	LastAccountID string `json:"lastAccountId"`
}

// 主会话发言
type MainConversationTimelineMessage struct {
	// 公开发言
	models.MainConversationMessage
	// 可读发言
	Readable bool `json:"readable,omitempty"`
	// 轨迹回合
	TraceExecutionID string `json:"traceExecutionId,omitempty"`
	// 分支回合
	ForkExecutionID string `json:"forkExecutionId,omitempty"`
	// 历史提问
	Questions []messageview.MessageQuestion `json:"questions,omitempty"`
	// 失败原因码
	FailureCode string `json:"failureCode,omitempty"`
	// 原始正文
	InputContent *string `json:"inputContent,omitempty"`
	// 附件列表
	Attachments []eventlog.AttachmentReference `json:"attachments,omitempty"`
	// 仅附件
	AttachmentOnly bool `json:"attachmentOnly,omitempty"`
	// 代码引用
	CodeReferences []eventlog.CodeReference `json:"codeReferences,omitempty"`
	// 仅代码引用
	CodeReferenceOnly bool `json:"codeReferenceOnly,omitempty"`
}

// Path 返回主体的固定主会话地址。
func (*GetMainConversation) Path() string { return "/:subjectType/:subjectId" }

// Validate 确认定位和两个方向的游标只选择其中一种。
func (g *GetMainConversation) Validate(ctx *gin.Context) error {
	before := g.BeforeSequence != 0
	around := g.AroundMessageID != ""
	if ctx != nil && ctx.Request != nil {
		params := ctx.Request.URL.Query()
		before = before || params.Has("beforeSequence")
		if params.Has("aroundMessageId") && !around {
			return status_error.BadRequest
		}
	}
	if before && (around || g.AfterSequence != nil) || around && g.AfterSequence != nil {
		return status_error.BadRequest
	}
	return nil
}

// Output 打开主体唯一主会话并分页读取已接纳的公开消息。
// @err[BadRequest][40000000001][请求参数无效]
// @err[WakerNotFound][40400000001][伙伴不存在]
// @err[ChannelNotFound][40400000012][团队不存在]
func (g *GetMainConversation) Output(ctx *gin.Context) (interface{}, error) {
	// 1. 先确定公开地址并对账上次接纳，日志读取不占用页面查询事务。
	request := selectConversation(ctx.Request.Context(), g.SubjectType, g.SubjectID, g.ConversationID)
	conversation, err := global.MainConversationService.Ensure(request, g.SubjectType, g.SubjectID)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	if global.ChatService != nil {
		if err := global.MainConversationService.RecoverUserAdmissions(request, conversation.ID, global.ChatService.ReadSubmission); err != nil {
			logx.Warn("reconcile_main_conversation_admissions: ", err)
		}
	}

	// 2. 在同一数据库快照内读取消息、活动和等待关系。遇到数据库重试时整页重新生成。
	latest := g.BeforeSequence == 0 && g.AfterSequence == nil && g.AroundMessageID == ""
	var snapshot mainTimelineSnapshot
	err = global.TransactionControllerManager.Transaction(request, func(tx context.Context) error {
		snapshot = mainTimelineSnapshot{page: MainConversationResponse{MainConversation: conversation}}
		return g.readTimelineSnapshot(tx, &snapshot, latest)
	})
	if err != nil {
		return nil, ginx.WithStack(err)
	}

	// 3. 离开事务后才访问原生历史，按来源补全用户输入、问题和真实执行结果。
	if err := g.projectTimeline(request, &snapshot, latest); err != nil {
		return nil, ginx.WithStack(err)
	}
	return snapshot.page, nil
}

// mainTimelineSnapshot 将本页的数据库事实与待展示内容关联，避免拼入另一次刷新的执行状态。
type mainTimelineSnapshot struct {
	// page 保存公开页面及其翻页位置。
	page MainConversationResponse
	// messages 是按序排列的公开消息，尚未读取原始附件和问题。
	messages []models.MainConversationMessage
	// failures 仅含本页没有收到答复的执行候选。
	failures map[string]controllers.MainConversationFailureCandidate
}

// readTimelineSnapshot 同一页的工作状态和发言来自同一个读事务，历史翻页不查最新队列和压缩状态。
func (g *GetMainConversation) readTimelineSnapshot(tx context.Context, snapshot *mainTimelineSnapshot, latest bool) error {
	page := &snapshot.page
	conversation := page.MainConversation
	window, err := g.messageWindow(tx, conversation.ID)
	if err != nil {
		return err
	}
	rows := window.Messages
	active, err := global.MainConversationControllerManager.ActiveWork(tx, conversation.ID)
	if err != nil {
		return err
	}
	snapshot.failures, err = global.MainConversationControllerManager.UnansweredFailures(tx, conversation.ID, rows)
	if err != nil {
		return err
	}
	snapshot.messages, page.HasMore = rows, window.HasMore
	if g.AfterSequence != nil || g.AroundMessageID != "" {
		page.HasNewer = &window.HasNewer
	}
	page.ActiveWork = make([]models.MainConversationActivity, 0, len(active))
	for _, work := range active {
		if work.DefaultConversation == g.DefaultConversation {
			page.ActiveWork = append(page.ActiveWork, work)
		}
	}
	if err := attachMainWorkflowRuns(tx, conversation.ID, rows); err != nil {
		return err
	}
	if err := global.MainConversationControllerManager.ApplyInputAcceptanceTimes(tx, conversation.ID, rows); err != nil {
		return err
	}
	if latest && global.MainConversationInputQueue != nil {
		var waitingReplyInputs *[]string
		if g.SubjectType == "waker" {
			waitingReplyInputs = &page.WaitingReplyInputIDs
		}
		page.PendingInputs, err = readPendingMainInputs(tx, conversation.ID, "", rows, g.DefaultConversation, waitingReplyInputs)
		if err != nil {
			return err
		}
	}
	if latest && g.SubjectType == "waker" && !g.DefaultConversation {
		page.PendingPartnerMessages, err = global.MainConversationControllerManager.PendingPartnerMessages(tx, conversation.ID)
		if err != nil {
			return err
		}
	}
	if latest && g.SubjectType == "waker" && global.WorkTicketService != nil {
		waiting, err := global.MainConversationControllerManager.WaitingMainReplyInputs(tx, conversation.ID, g.DefaultConversation)
		if err != nil {
			return err
		}
		page.WaitingReplyInputIDs = append(page.WaitingReplyInputIDs, waiting...)
	}
	if window.HasMore {
		page.NextBeforeSequence = rows[0].Sequence
	}
	if window.HasNewer {
		page.NextAfterSequence = rows[len(rows)-1].Sequence
	}

	if latest && global.ChatControllerManager != nil {
		return g.readTimelineHistory(tx, page)
	}
	return nil
}

// readTimelineHistory 确定可显示的默认工作来源以及历史压缩范围。
func (g *GetMainConversation) readTimelineHistory(tx context.Context, page *MainConversationResponse) error {
	conversation := page.MainConversation
	version, err := global.MainConversationControllerManager.PartnerHistoryVersion(tx, conversation.ID)
	if err != nil {
		return err
	}
	page.HistoryVersion = &version
	if g.SubjectType == "team" {
		works, err := global.MainConversationControllerManager.TeamDefaultWorks(tx, conversation.ID, false)
		if err != nil {
			return err
		}
		compactable, err := compactableTeamChats(tx, conversation, works)
		if err != nil {
			return err
		}
		page.CanCompactHistory = len(compactable) > 0
	}
	work, err := global.MainConversationService.DefaultSource(tx, conversation)
	if err != nil {
		return err
	}
	if g.SubjectType == "waker" {
		page.HistoryDefaultSourceID = work.WorkChatID
	}
	if work.WorkChatID != "" {
		chat, err := global.ChatControllerManager.Get(tx, work.WorkChatID)
		if err != nil && !util.HasStatusCode(err, status_error.ChatNotFound) {
			return err
		}
		if chat.HiddenFromWakerHistory && chat.WakerID == work.WakerID {
			page.DefaultSource = &MainConversationSessionSource{ID: chat.ID, LastRuntimeID: chat.LastRuntimeID, LastAccountID: chat.LastAccountID}
		}
	}
	return nil
}

// projectTimeline 只为已纳入当前公开页面的记录装配原生内容。
func (g *GetMainConversation) projectTimeline(request context.Context, snapshot *mainTimelineSnapshot, latest bool) error {
	page := &snapshot.page
	conversation, messages := page.MainConversation, snapshot.messages
	if latest && global.ChatService != nil {
		if err := markRunningMainWork(request, page.ActiveWork, global.ChatService.ReadExecution); err != nil {
			return err
		}
	}
	var questionActivity []models.MainConversationActivity
	isTeam := conversation.SubjectType == "team"
	if isTeam && latest {
		questionActivity = page.ActiveWork
	}
	questions, err := readMainQuestions(request, conversation.ID, messages, questionActivity)
	if err != nil {
		return err
	}
	page.Messages = make([]MainConversationTimelineMessage, 0, len(messages))
	if isTeam {
		if latest && page.HasMore {
			if err := readRecentTeamQuestions(request, conversation.ID, messages, g.DefaultConversation, questions); err != nil {
				return err
			}
		}
		page.TeamQuestions = questions.teamTimeline()
	} else if page.HasMore {
		if err := questions.resolveEarlierInputs(request, conversation.ID, messages, g.DefaultConversation); err != nil {
			return err
		}
	}
	inputs, err := timelineInputs(request, messages)
	if err != nil {
		return err
	}
	for _, row := range messages {
		message := timelineMessage(row, inputs[row.ID])
		if isTeam && conversation.ScopeID != "" && !g.DefaultConversation && !row.DefaultConversation &&
			!row.SourceReadOnly && !row.AdmissionPending && row.SourceChatID != "" && row.RemovedAt == 0 {
			message.TraceExecutionID = row.SourceExecutionID
		}
		if turn := questions[row.SourceChatID][publicInputExecution(row)]; !isTeam && turn.inputID == row.ID {
			for _, question := range turn.messages {
				if question.Question.Result != "" {
					message.Questions = append(message.Questions, *question.Question)
				}
			}
		}
		if failure, exists := snapshot.failures[row.ID]; exists {
			if err := message.addUnansweredFailure(request, failure); err != nil {
				return err
			}
		}
		page.Messages = append(page.Messages, message)
	}
	return nil
}

func (g *GetMainConversation) messageWindow(ctx context.Context, conversationID string) (controllers.MainConversationMessageWindow, error) {
	limit := pageSize(g.Limit)
	if g.AroundMessageID != "" {
		return global.MainConversationControllerManager.MessagesAround(ctx, conversationID, g.AroundMessageID, limit, g.DefaultConversation)
	}
	if g.AfterSequence != nil {
		return global.MainConversationControllerManager.MessagesAfter(ctx, conversationID, *g.AfterSequence, limit, g.DefaultConversation)
	}
	rows, hasMore, err := global.MainConversationService.Messages(ctx, conversationID, g.BeforeSequence, limit, g.DefaultConversation)
	return controllers.MainConversationMessageWindow{Messages: rows, HasMore: hasMore}, err
}

func attachMainWorkflowRuns(ctx context.Context, conversationID string, rows []models.MainConversationMessage) error {
	if global.WorkflowRunControllerManager == nil {
		return nil
	}
	positions := make(map[string]int, len(rows))
	var ids []string
	for i, row := range rows {
		if row.Role == string(constants.MessageRoleUser) && row.SourceChatID != "" {
			positions[row.ID] = i
			ids = append(ids, row.ID)
		}
	}
	runs, err := global.WorkflowRunControllerManager.ListMainWorkflowRuns(ctx, conversationID, ids)
	if err != nil {
		return err
	}
	for _, run := range runs {
		rows[positions[run.ConclusionReplyID]].WorkflowRun = &models.MainConversationWorkflowRun{DefinitionID: run.DefinitionID, RunID: run.ID}
	}
	return nil
}

func readPendingMainInputs(ctx context.Context, conversationID, source string, messages []models.MainConversationMessage, defaultConversation bool, waitingReplyInputs *[]string) ([]MainConversationQueuedInput, error) {
	const batchSize = 100
	queue := global.MainConversationInputQueue
	receipts, err := queue.ListFailed(ctx, conversationID, source, 0, 20, defaultConversation)
	if err != nil {
		return nil, err
	}
	for after := int64(0); ; {
		batch, err := queue.List(ctx, conversationID, source, after, batchSize, defaultConversation)
		if err != nil {
			return nil, err
		}
		receipts = append(receipts, batch...)
		if len(batch) < batchSize {
			break
		}
		after = batch[len(batch)-1].Sequence
	}
	seen := make(map[string]struct{}, len(messages))
	for _, row := range messages {
		seen[row.ID] = struct{}{}
	}
	sort.Slice(receipts, func(i, j int) bool { return receipts[i].Sequence < receipts[j].Sequence })
	inputs := make([]MainConversationQueuedInput, 0, len(receipts))
	for _, receipt := range receipts {
		if receipt.EntryPoint == models.MainConversationDispatchFailure {
			continue
		}
		_, exists := seen[receipt.PublicMessageID]
		if receipt.AssistantDispatch && (!exists || receipt.ErrorCode == "") {
			if waitingReplyInputs != nil && !receipt.HistoryRemoved && receipt.Status == constants.MainConversationInputQueued {
				*waitingReplyInputs = append(*waitingReplyInputs, receipt.PublicMessageID)
			}
			continue // 派工使用已有结构化记录，失败回执更新该记录。
		}
		// 建档输入已经公开时，仍需提供原输入的等待和失败状态。
		if !exists || receipt.Onboarding || receipt.ErrorCode != "" {
			inputs = append(inputs, publicQueuedInput(receipt))
		}
	}
	return inputs, nil
}

// markRunningMainWork 从来源日志核对主会话当前真正开始的交办。
func markRunningMainWork(ctx context.Context, active []models.MainConversationActivity, read func(context.Context, string, string) (models.Execution, error)) error {
	for i := range active {
		work := &active[i]
		if !work.FromMain || work.WaitingApproval || work.WaitingElicitation {
			continue
		}
		state, err := read(ctx, work.WorkChatID, work.ExecutionID)
		if isUnavailableSourceHistory(err) || util.HasStatusCode(err, status_error.ChatLogNativeOutcomePending) {
			continue
		}
		if err != nil {
			return err
		}
		work.Running = state.ChatID == work.WorkChatID && state.ID == work.ExecutionID && state.Status == constants.ExecutionStatusRunning
	}
	return nil
}

func publicInputExecution(row models.MainConversationMessage) string {
	if row.SourceChatID == "" {
		return ""
	}
	if row.IsDispatchAssignment() {
		return row.SourceExecutionID
	}
	if row.Role == string(constants.MessageRoleAssistant) && row.SourceExecutionID != "" &&
		row.ID == models.MainConversationMessageID(row.Role, row.ConversationID, row.SourceChatID, row.SourceExecutionID, constants.WakerOnboardingStartedKey) {
		return row.SourceExecutionID
	}
	if row.Role != string(constants.MessageRoleUser) {
		return ""
	}
	if row.SourceExecutionID != "" {
		return row.SourceExecutionID
	}
	// 早期交办使用公开输入标识作为同轮执行标识。
	return row.ID
}

func isUnavailableSourceHistory(err error) bool {
	for _, unavailable := range []status_error.StatusError{
		status_error.ChatNotFound, status_error.ExecutionNotFound, status_error.ChatLogError,
		status_error.ChatLogCorrupted, status_error.ChatLogIndexCorrupted,
	} {
		if util.HasStatusCode(err, unavailable) {
			return true
		}
	}
	return false
}

// addUnansweredFailure 核验原执行及交办身份后才公开失败码与来源头像。
func (m *MainConversationTimelineMessage) addUnansweredFailure(ctx context.Context, failure controllers.MainConversationFailureCandidate) error {
	if m.Role == constants.MainConversationPartnerSentRole && failure.Rejected {
		m.FailureCode = status_error.ConversationReplyDeliveryFailed.Key()
		return nil
	}
	outcome, err := global.ChatService.ReadExecutionOutcome(ctx, failure.ChatID, failure.ExecutionID)
	if err != nil {
		// 来源缺失或损坏时，主会话仍可读取已经保存的公开正文。
		if isUnavailableSourceHistory(err) {
			return nil
		}
		return err
	}
	execution := outcome.Execution
	if execution.Status != constants.ExecutionStatusFailed || execution.ChatID != failure.ChatID || execution.ID != failure.ExecutionID {
		return nil
	}
	if m.Role == constants.MainConversationPartnerSentRole {
		// 对端的错误详情和模型配置保留在收件方，只标明本次消息未能取得回复。
		if execution.SubmissionID == m.ID && execution.ID == mainconversation.UserMessageID(m.PartnerConversationID, m.ID) {
			m.FailureCode = status_error.ConversationReplyDeliveryFailed.Key()
		}
		return nil
	}
	if execution.SubmissionID != "" && m.ID == mainconversation.UserMessageID(m.ConversationID, execution.SubmissionID) {
		m.FailureCode = publicFailureCode(outcome)
		m.SourceWakerID = failure.WakerID
	}
	return nil
}

// timelineInputs 只按本页已登记的来源取原文，每个来源一次。伙伴来信和派工摘要不读取私有来源。
func timelineInputs(ctx context.Context, rows []models.MainConversationMessage) (map[string]*messageview.Message, error) {
	byChat := make(map[string][]int)
	for i := range rows {
		row := &rows[i]
		if row.Role == string(constants.MessageRoleUser) && row.PartnerWakerID == "" && row.SourceChatID != "" && row.SourceMessageID != "" &&
			row.RemovedAt == 0 && !row.AdmissionPending {
			byChat[row.SourceChatID] = append(byChat[row.SourceChatID], i)
		}
	}
	inputs := make(map[string]*messageview.Message, len(byChat))
	for chatID, group := range byChat {
		ids := make([]string, 0, len(group))
		for _, index := range group {
			row := &rows[index]
			ids = append(ids, row.SourceMessageID)
		}
		messages, err := global.ChatService.PublicUserInputs(ctx, chatID, ids)
		if isUnavailableSourceHistory(err) || util.HasStatusCode(err, status_error.ChatMessageNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, index := range group {
			row := &rows[index]
			if input := messages[row.SourceMessageID]; input != nil {
				inputs[row.ID] = input
			}
		}
	}
	return inputs, nil
}

// timelineMessage 将公开摘要与已授权的用户原文合并，来源不可读时仍展示公开摘要。
func timelineMessage(row models.MainConversationMessage, input *messageview.Message) MainConversationTimelineMessage {
	if row.IsDispatchAssignment() {
		row.Role, row.Content = models.MainConversationAssignmentRole, ""
		return MainConversationTimelineMessage{MainConversationMessage: row, ForkExecutionID: row.SourceExecutionID}
	}
	result := MainConversationTimelineMessage{MainConversationMessage: row, Readable: row.IsReadablePublication()}
	if row.IsPublicAnswer() && !row.SourceReadOnly {
		result.ForkExecutionID = row.SourceExecutionID
	}
	if input == nil {
		return result
	}
	result.InputContent = &input.Content
	result.Attachments, result.AttachmentOnly = input.Attachments, input.AttachmentOnly
	result.CodeReferences, result.CodeReferenceOnly = input.CodeReferences, input.CodeReferenceOnly
	return result
}

func pageSize(n int) int {
	if n == 0 {
		return 50
	}
	return n
}

// publicFailureCode 只允许本地化目录中的身份；工作日志里的原生文本及参数均留在来源中。
func publicFailureCode(outcome chat.ExecutionOutcome) string {
	key := outcome.Execution.ErrorCode
	if key == status_error.RuntimeExecutionFailed.Key() && outcome.ErrorParams["ModelUnavailable"] == true {
		return string(constants.RuntimeFailureCodeModelUnavailable)
	}
	if key != "" && key != status_error.RuntimeExecutionFailed.Key() {
		for code := range status_error.MessageTemplates()["en"] {
			if code.Key() == key {
				return key
			}
		}
	}
	for _, candidate := range []constants.RuntimeFailureCode{outcome.FailureCode, constants.RuntimeFailureCode(key)} {
		if candidate != constants.RuntimeFailureCodeUnspecified && candidate != constants.RuntimeFailureCodeExecutionFailed {
			if _, err := candidate.MarshalText(); err == nil {
				return string(candidate)
			}
		}
	}
	return status_error.RuntimeExecutionFailed.Key()
}
