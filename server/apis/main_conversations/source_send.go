package main_conversations

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/apis/chats"
	"github.com/JieWaZi/NeuxBot/server/apis/uploads"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 发送工作来源消息
type SendMainConversationSourceMessage struct {
	ginx.MethodPost
	// 主体类型
	SubjectType string `in:"path" name:"subjectType" validate:"required,oneof=waker team"`
	// 主体标识
	SubjectID string `in:"path" name:"subjectId" validate:"required,max=32"`
	// 独立团队会话
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
	// 来源对话
	WorkChatID string `in:"path" name:"workChatId" validate:"required,max=32"`
	// 会话切换
	SwitchSession bool `in:"query" name:"switchSession"`
	// 来源消息
	Body chats.SendMessageRequest `in:"body"`
}

// 来源消息接纳回执
type MainConversationSourceAcceptance struct {
	// 来源对话
	Chat *models.Chat `json:"chat,omitempty"`
	// 开始的执行
	Execution *models.Execution `json:"execution,omitempty"`
	// 重放已接纳执行
	Replayed bool `json:"replayed,omitempty"`
	// 等待交给来源的输入
	QueuedInput *MainConversationQueuedInput `json:"queuedInput,omitempty"`
}

func (*SendMainConversationSourceMessage) Path() string {
	return "/:subjectType/:subjectId/sources/:workChatId/messages"
}

// Output 在原工作范围续聊，来源内输入只在原 Chat 接纳。
// @err[ChatNotFound][40400000005][工作对话不存在]
// @err[BadRequest][40000000001][输入无效]
// @err[ChatReplyTargetUnavailable][40400007202][引用的消息不可用]
// @err[CreateRequestConflict][40900000023][同一提交的请求内容不同]
// @err[WorkTicketCannotContinue][40900007211][工单当前无法继续]
// @err[WorkTicketAttemptUnavailable][40900007212][这轮执行已无权更新工单]
// @err[RuntimeSessionStartFailed][50000000054][无法新建智能体会话]
// @err[RuntimeSessionRestoreFailed][50000000055][无法恢复已有的智能体会话]
// @err[DatabaseOperationCancelled][40800001001][数据库操作已取消]
// @err[DatabaseError][50000000002][数据库操作失败]
// @err[DatabaseBusy][50300001001][数据库暂忙]
func (op *SendMainConversationSourceMessage) Output(httpCtx *gin.Context) (interface{}, error) {
	if op.Body.NativeSteer {
		return nil, status_error.RuntimePolicyUnsupported
	}
	result, err := op.send(httpCtx)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

// send 在已选定的 Chat 续聊。排队与直接启动使用同一份输入和回址。
func (op *SendMainConversationSourceMessage) send(httpCtx *gin.Context) (MainConversationSourceAcceptance, error) {
	var result MainConversationSourceAcceptance
	input, selected := op.Body.WorkInput()
	if input.SubmissionID == "" || (op.SwitchSession &&
		(op.SubjectType != "waker" || !op.Body.StartNewSession || input.SteerExecutionID != "")) {
		return result, status_error.BadRequest
	}
	if op.SwitchSession {
		selected.HistorySourceChatID = op.WorkChatID
	}
	executionContext := selectConversation(httpCtx.Request.Context(), op.SubjectType, op.SubjectID, op.ConversationID)
	ctx, locks, err := lockMainSubmission(executionContext, op.SubjectType, op.SubjectID, input.SubmissionID)
	if err != nil {
		return result, err
	}
	defer locks.close()

	// 1. 从授权来源确定原地址。先查已接纳的队列和执行，再读本次可能已改变的配置。
	source, work, err := sourceChat(ctx, op.SubjectType, op.SubjectID, op.WorkChatID)
	if err != nil {
		return result, err
	}
	item, identity, err := sourceInput(work, input, selected, op.Body.StartWork)
	if err != nil {
		return result, err
	}
	queued, err := replayMainConversationInput(ctx, work.ConversationID, identity)
	if err != nil || queued != nil {
		return MainConversationSourceAcceptance{QueuedInput: queued}, err
	}
	saved, err := priorMainInput(ctx, &item)
	if err != nil {
		return result, err
	}
	if saved.ID != "" {
		accepted, err := replaySourceExecution(ctx, &item, saved)
		if err != nil {
			return result, err
		}
		if accepted != nil {
			return MainConversationSourceAcceptance{Chat: &source, Execution: accepted, Replayed: true}, nil
		}
		// 公开输入已有预留，恢复首次约定的来源消息，不能把它改为私有追问。
		item.SourceMessageID = saved.SourceMessageID
		item.PrivateSource = false
	}

	// 2. 沿用工作来源的模型选择。只有新提交且无需同轮追加的输入才允许入队。
	options, err := op.sourceOptions(ctx, source, selected)
	if err != nil {
		return result, err
	}
	if global.MainConversationInputQueue != nil && saved.ID == "" && input.SteerExecutionID == "" {
		if input.ReplyToMessageID != "" {
			if item.StartWork {
				return result, status_error.BadRequest
			}
			if err := validateQueuedSourceReply(ctx, work, input.ReplyToMessageID); err != nil {
				return result, err
			}
		}
		result.QueuedInput, err = enqueueMainConversationInput(ctx, httpCtx, options, item, source)
		return result, err
	}

	// 3. 直接启动也走相同的成员接纳边界。原生准备期间不占用团队操作门。
	locks.releaseTeam()
	intent := op.sourceIntent(work, item, options)
	intent.ClaimAttachments = uploads.ClaimContinuation(httpCtx, intent.Input)
	accepted, err := global.ExecutionService.Start(executionContext, intent)
	if err != nil {
		return result, err
	}
	if saved.AdmissionPending && accepted.Replayed {
		if err := confirmSourceExecution(executionContext, &item, saved, accepted.Execution); err != nil {
			return result, err
		}
	}
	return MainConversationSourceAcceptance{Chat: &accepted.Chat, Execution: &accepted.Execution, Replayed: accepted.Replayed}, nil
}

// sourceInput 从调用方原始选择派生提交身份。来源模型默认值和运行中的配置都不参与摘要。
func sourceInput(work models.MainConversationWork, input execution.WorkInput, selected execution.WorkOptions, start bool) (models.MainConversationInput, requestidempotency.Identity, error) {
	content, err := publicInputContent(input)
	if err != nil {
		return models.MainConversationInput{}, requestidempotency.Identity{}, err
	}
	request := []any{execution.MainConversationSourceEntryPoint, work.WorkChatID, input, selected}
	if start {
		request = append(request, map[string]bool{"startWork": true})
	}
	identity, err := requestidempotency.NewSubmission(input.SubmissionID, request)
	if err != nil {
		return models.MainConversationInput{}, identity, err
	}
	publicID := mainconversation.UserMessageID(work.ConversationID, input.SubmissionID)
	// 退出的默认来源仍保留历史归属，但只有当前默认来源接收新的默认会话输入。
	atDefault := work.ScopeKey == mainconversation.DefaultWorkScope && !start && input.SteerExecutionID == ""
	item := models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, PublicMessageID: publicID,
		ExecutionID: identity.ResourceID("main-conversation-source", work.WorkChatID), SourceMessageID: richSourceMessageID(publicID, input),
		StartWork: start, EntryPoint: execution.MainConversationSourceEntryPoint, PrivateSource: !atDefault && !start, DefaultConversation: atDefault,
		PublicContent: content, RequestHash: identity.Hash, Input: input,
	}
	if !start && input.ReplyToMessageID == "" && input.Workflow == nil && input.SteerExecutionID == "" {
		item.TicketReplyID = mainconversation.RoutedWorkTicketID(work.ScopeKey)
	}
	return item, identity, nil
}

func replaySourceExecution(ctx context.Context, item *models.MainConversationInput, saved models.MainConversationMessage) (*models.Execution, error) {
	if saved.SourceChatID != item.WorkChatID || saved.InputDigest != item.RequestHash {
		return nil, status_error.CreateRequestConflict
	}
	accepted, err := global.ChatService.ReadSubmission(ctx, item.WorkChatID, item.Input.SubmissionID)
	if err != nil || accepted == nil || !saved.AdmissionPending {
		return accepted, err
	}
	return accepted, confirmSourceExecution(ctx, item, saved, *accepted)
}

func confirmSourceExecution(ctx context.Context, item *models.MainConversationInput, saved models.MainConversationMessage, run models.Execution) error {
	withTicket := item.StartWork || item.Input.ReplyToMessageID != "" || item.TicketReplyID != ""
	_, err := confirmMainSubmission(ctx, saved, run, withTicket)
	return err
}

func (op *SendMainConversationSourceMessage) sourceOptions(ctx context.Context, source models.Chat, selected execution.WorkOptions) (execution.WorkOptions, error) {
	if op.SubjectType == "team" {
		assignment := SendMainConversationMessage{SubjectType: op.SubjectType, SubjectID: op.SubjectID}
		actor, err := assignment.selectTeamActor(ctx, source.WakerID, &selected)
		return actor.options, err
	}
	partner, err := global.WakerControllerManager.Get(ctx, source.WakerID)
	if err != nil {
		return execution.WorkOptions{}, err
	}
	actor, err := partnerActor(ctx, partner, &selected)
	options := actor.options
	if err == nil && options.Model == "" {
		options.Model, err = sourceModelDefault(ctx, source, options)
	}
	return options, err
}

// sourceIntent 私有追问只提交到工作记录，默认会话和显式开工还需在原址接纳。
func (op *SendMainConversationSourceMessage) sourceIntent(work models.MainConversationWork, item models.MainConversationInput, options execution.WorkOptions) execution.WorkIntent {
	input := item.Input
	target := item.PublicMessageID
	if item.PrivateSource {
		target = ""
		input.ContextInstructions = append(input.ContextInstructions, mainconversation.PrivateSourceInstruction())
	}
	service := global.MainConversationService
	conv := models.MainConversation{ID: work.ConversationID, SubjectType: op.SubjectType, SubjectID: op.SubjectID}
	options.EntryPoint = item.EntryPoint
	options.ToolCapabilities = execution.MainConversationTools(work.Turn(conv, item.ExecutionID, target), service)
	admit := func(ctx context.Context, commit func(context.Context) error) error {
		if item.PrivateSource {
			return commit(ctx)
		}
		item.InputDigest = item.RequestHash
		_, err := service.AdmitUser(ctx, op.SubjectType, op.SubjectID, item, commit)
		return err
	}
	return execution.WorkIntent{
		ExecutionID: item.ExecutionID, UserMessageID: item.SourceMessageID, Chat: execution.MainConversationTarget(work, nil),
		Input: input, Options: options, Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		AdmissionBoundary: service.WorkAdmission(conv, work, false, admit),
		Ticket:            execution.MainConversationTicket(conv, item, service),
	}
}

func validateQueuedSourceReply(ctx context.Context, work models.MainConversationWork, messageID string) error {
	if global.WorkTicketService != nil {
		address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: work.ConversationID}
		_, found, err := global.WorkTicketService.ForSourceMessage(ctx, address, work.WorkChatID, messageID)
		if err != nil {
			return err
		}
		if found {
			_, err := global.ChatService.ReadWorkTicketReplyTarget(ctx, work.WorkChatID, messageID, true)
			return err
		}
	}
	_, err := global.ChatService.ReadSourceReplyTarget(ctx, work.WorkChatID, messageID)
	return err
}
