package main_conversations

import (
	"cmp"
	"context"

	"github.com/JieWaZi/NeuxBot/server/apis/chats"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// 发送主会话消息
type SendMainConversationMessage struct {
	ginx.MethodPost
	// 主体类型
	SubjectType string `in:"path" name:"subjectType" validate:"required,oneof=waker team"`
	// 主体标识
	SubjectID string `in:"path" name:"subjectId" validate:"required,max=32"`
	// 独立团队会话
	ConversationID string `in:"query" name:"conversationId" validate:"omitempty,len=32"`
	// 消息内容
	Body MainConversationInput `in:"body"`
}

// 主会话输入
type MainConversationInput struct {
	// 提交标识
	SubmissionID string `json:"submissionId" validate:"required,max=64"`
	// 消息正文
	Content string `json:"content,omitempty"`
	// 消息输入
	Message *chats.MessageRequest `json:"message,omitempty"`
	// 引用消息
	ReplyToMessageID string `json:"replyToMessageId,omitempty" validate:"max=32"`
	// 点名成员
	MemberWakerID string `json:"memberWakerId,omitempty" validate:"max=32"`
	// 默认会话
	DefaultConversation bool `json:"defaultConversation,omitempty"`
	// 接力来源
	HistorySourceChatID string `json:"historySourceChatId,omitempty" validate:"max=32"`
	// 创建工单
	StartWork bool `json:"startWork,omitempty"`
	// 交办项目
	ProjectID string `json:"projectId,omitempty" validate:"max=32"`
	// 临时目录
	WorkingDirectory string `json:"workingDirectory,omitempty"`
	// 默认工作区
	UseManagedWorkspace bool `json:"useManagedWorkspace,omitempty"`
}

// 主会话接纳回执
type MainConversationAcceptance struct {
	// 已接纳消息
	Message models.MainConversationMessage `json:"message,omitempty,omitzero"`
	// 执行标识
	ExecutionID string `json:"executionId,omitempty"`
	// 等待交给来源的输入
	QueuedInput *MainConversationQueuedInput `json:"queuedInput,omitempty"`
}

// 主会话已接纳输入
type MainConversationQueuedInput struct {
	// 仅在来源会话显示
	PrivateSource bool `json:"privateSource,omitempty"`
	// 主会话输入
	FromMain bool `json:"fromMain,omitempty"`
	// 公开消息标识
	ID string `json:"id"`
	// 工作对话标识
	WorkChatID string `json:"workChatId"`
	// 来源消息标识
	SourceMessageID string `json:"sourceMessageId"`
	// 公开引用
	ReplyToMessageID string `json:"replyToMessageId,omitempty"`
	// 点名成员
	MemberWakerID string `json:"memberWakerId,omitempty"`
	// 输入正文
	Content string `json:"content"`
	// 接纳时间
	CreatedAt int64 `json:"createdAt"`
	// 失败原因码
	FailureCode string `json:"failureCode,omitempty"`
}

// Path 返回指定主体的主会话及默认会话输入入口。
func (*SendMainConversationMessage) Path() string { return "/:subjectType/:subjectId/messages" }

// Output 接纳主会话或默认会话的输入，并为所选工作来源签发发言能力。
func (op *SendMainConversationMessage) Output(ctx *gin.Context) (interface{}, error) {
	result, err := op.send(ctx.Request.Context(), ctx, global.MainConversationRouteModel)
	if err != nil {
		return nil, ginx.WithStack(err)
	}
	return result, nil
}

type routeModelFactory func(conv models.MainConversation, actor string, options execution.WorkOptions, detached bool) mainconversation.ProjectRoutingModel

// send 先恢复提交，再确定去向，最后交给唯一的接纳入口。只有未选范围的新输入需要考虑路由。
func (op *SendMainConversationMessage) send(ctx context.Context, httpCtx *gin.Context, router routeModelFactory) (MainConversationAcceptance, error) {
	ctx = selectConversation(ctx, op.SubjectType, op.SubjectID, op.ConversationID)
	var result MainConversationAcceptance
	submission, err := op.prepareSubmission()
	if err != nil {
		return result, err
	}
	body := submission.body
	executionContext := ctx
	ctx, locks, err := lockMainSubmission(ctx, op.SubjectType, op.SubjectID, body.SubmissionID)
	if err != nil {
		return result, err
	}
	defer locks.close()

	// 1. 已入队、已交办或已移交的请求沿用原地址，不重新选人、加载附件或调用路由模型。
	service := global.MainConversationService
	target, err := service.OpenForSend(ctx, op.SubjectType, op.SubjectID)
	if err != nil {
		return result, err
	}
	conv := target.Conversation
	result.QueuedInput, err = replayMainConversationInput(ctx, conv.ID, submission.identity)
	if err != nil || result.QueuedInput != nil {
		return result, err
	}
	delivery := mainDelivery{conversation: conv, item: submission.inputFor(conv.ID)}
	receipt, err := priorMainInput(ctx, &delivery.item)
	if err != nil {
		return result, err
	}
	if receipt.ID != "" && receipt.DefaultConversation != body.DefaultConversation {
		return result, status_error.CreateRequestConflict
	}
	if receipt.ID == "" || receipt.SourceReadOnly {
		if err := delivery.resolveTicket(ctx, submission); err != nil {
			return result, err
		}
		if receipt.SourceReadOnly || delivery.linked.Ticket.Transferred {
			locks.releaseTeam()
			return continueTransferredWork(executionContext, httpCtx, conv, receipt, delivery.linked.Ticket, delivery.item)
		}
	}

	replay, err := delivery.restoreSource(ctx, op, submission, receipt)
	if err != nil {
		return result, err
	}
	if replay != nil {
		return *replay, nil
	}

	// 2. 从引用或本次选择确定执行者。建档可在这里独立接纳。
	chosen, err := op.selectActor(ctx, target, cmp.Or(body.MemberWakerID, delivery.work.WakerID), submission.selected)
	if err != nil {
		return result, err
	}
	delivery.options = chosen.options
	useQueue := global.MainConversationInputQueue != nil && receipt.ID == ""
	if useQueue && target.Partner.OnboardingStatus == constants.WakerOnboardingStatusPending && delivery.acceptsOnboarding(body) {
		result.QueuedInput, err = enqueueOnboardingInput(ctx, httpCtx, conv, delivery.item, chosen.options)
		if err != nil || result.QueuedInput != nil {
			return result, err
		}
	}

	// 3. 纯文本按需进入路由队列。带资源先确定范围，避免排队后才发现范围不明。
	needsRoute := router != nil && delivery.needsRoute(submission.choice)
	hasResources := mainconversation.HasWorkResources(delivery.item.Input)
	switch {
	case needsRoute && useQueue && !hasResources:
		result.QueuedInput, err = delivery.queueTextRoute(ctx, chosen.id)
		if err != nil || result.QueuedInput != nil {
			return result, err
		}
	case needsRoute:
		history, err := service.RouterContext(ctx, conv.ID, 0, delivery.reference, body.DefaultConversation)
		if err != nil {
			return result, err
		}
		// 只在团队锁内读取历史。路由和后续接纳不能再使用带有持锁标记的上下文。
		locks.releaseTeam()
		ctx = global.WithMainConversationRuleManagement(executionContext, conv, chosen.id, chosen.options)
		partner := target.Partner
		if conv.SubjectType == "team" {
			partner, err = global.WakerControllerManager.Get(ctx, chosen.id)
			if err != nil {
				return result, err
			}
		}
		model := router(conv, chosen.id, chosen.options, hasResources)
		delivery.route, err = service.ResolveInputRoute(ctx, global.ProjectControllerManager, conv, partner, model, &delivery.item, history, body.allowsContinuation())
		if err != nil {
			return result, err
		}
		delivery.fromRouter = true
		if delivery.route.HasReply() {
			result.Message, err = service.PublishRoute(ctx, conv, chosen.id, delivery.item, delivery.route)
			return result, err
		}
	}

	// 4. 绑定实际来源。只有尚未排队的输入才能进入启动流程。
	if err := delivery.bindSource(ctx, chosen.id, submission); err != nil {
		if delivery.fromRouter && util.HasStatusCode(err, status_error.MainConversationProjectRequired) {
			return publishScopeQuestion(ctx, conv, chosen.id, delivery.item)
		}
		return result, err
	}
	result.QueuedInput, err = delivery.prepareAdmission(ctx, httpCtx, &submission, useQueue)
	if err != nil || result.QueuedInput != nil {
		return result, err
	}
	// 派工计划和原生会话准备可能调用模型。接纳前会按当前名册重新核对。
	locks.releaseTeam()
	return delivery.start(executionContext, httpCtx)
}

// restoreSource 优先恢复原回执和引用。检查旧回执只依赖原请求，即使当前没有路由模型也能重放。
func (b *mainDelivery) restoreSource(ctx context.Context, op *SendMainConversationMessage, submission mainSubmission, receipt models.MainConversationMessage) (*MainConversationAcceptance, error) {
	body := submission.body
	choice := submission.choice
	b.route = mainconversation.ProjectRoute{Default: choice == chooseDefault, ProjectID: body.ProjectID, WorkingDirectory: body.WorkingDirectory}
	if receipt.ID != "" {
		if choice == chooseByContext {
			b.fromRouter, b.route.ContinuePrevious = mainconversation.MatchRoutedInput(b.item, receipt.InputDigest)
		}
		if replay, err := b.replaySource(ctx, submission, receipt); err != nil || replay != nil {
			return replay, err
		}
	}
	if err := b.attachReply(ctx, op, submission); err != nil {
		return nil, err
	}
	if b.route.ContinuePrevious {
		return nil, restoreClarification(ctx, &b.item, receipt, b.reference)
	}
	return nil, nil
}

func (b *mainDelivery) needsRoute(choice sourceChoice) bool {
	return choice == chooseByContext && !b.route.Default && b.work.WorkChatID == ""
}

func (b *mainDelivery) acceptsOnboarding(body MainConversationInput) bool {
	return !body.StartWork && !body.hasExplicitScope() &&
		(b.work.WorkChatID == "" || b.work.ScopeKey == mainconversation.DefaultWorkScope)
}

func restoreClarification(ctx context.Context, item *models.MainConversationInput, receipt, quote models.MainConversationMessage) error {
	service := global.MainConversationService
	if questionID := cmp.Or(receipt.ClarificationQuestionID, receipt.ReplyToMessageID); questionID != quote.ID {
		question, err := service.Message(ctx, receipt.ConversationID, questionID)
		if err != nil {
			return err
		}
		quote = question
	}
	history, err := service.RouterContext(ctx, receipt.ConversationID, receipt.Sequence, quote, item.DefaultConversation)
	if err != nil {
		return err
	}
	pending := history.Pending
	if pending.Request == "" || pending.QuestionID == "" {
		return status_error.ChatReplyTargetUnavailable
	}
	item.PublicReplyID, item.ClarificationQuestionID = receipt.ReplyToMessageID, receipt.ClarificationQuestionID
	item.Input.ContextInstructions = append(item.Input.ContextInstructions, mainconversation.UnresolvedAssignment(pending.Request))
	return nil
}

func publishScopeQuestion(ctx context.Context, conv models.MainConversation, actor string, item models.MainConversationInput) (MainConversationAcceptance, error) {
	route := mainconversation.ProjectRoute{Message: mainconversation.ProjectRoutingQuestion(item.Input.Content), Clarification: true}
	message, err := global.MainConversationService.PublishRoute(ctx, conv, actor, item, route)
	return MainConversationAcceptance{Message: message}, err
}

func publicQueuedInput(receipt models.MainConversationInputReceipt) MainConversationQueuedInput {
	if receipt.AssistantDispatch {
		receipt.Content = ""
	}
	// 移交后的接手来源与尚在选路的内部来源均不可通过公开回执打开。
	if receipt.EntryPoint == models.MainConversationTransferredReply || receipt.RouterWakerID != "" {
		receipt.WorkChatID, receipt.SourceMessageID = "", ""
	}
	var failureCode string
	if receipt.Status == constants.MainConversationInputFailed || receipt.Status == constants.MainConversationInputQueued {
		failureCode = receipt.ErrorCode
	}
	return MainConversationQueuedInput{
		ID: receipt.PublicMessageID, WorkChatID: receipt.WorkChatID, SourceMessageID: receipt.SourceMessageID,
		MemberWakerID:    receipt.MemberWakerID,
		ReplyToMessageID: receipt.PublicReplyID, Content: receipt.Content, CreatedAt: receipt.CreatedAt, FailureCode: failureCode,
		PrivateSource: receipt.PrivateSource || receipt.DefaultConversation && receipt.EntryPoint == execution.MainConversationSourceEntryPoint,
		FromMain:      receipt.EntryPoint == execution.MainConversationEntryPoint && !receipt.DefaultConversation,
	}
}
