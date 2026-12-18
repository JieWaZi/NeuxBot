package main_conversations

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/apis/uploads"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx"
)

// mainDelivery 只在一次发送内使用。先从回执或引用恢复来源，缺少来源时再选择并预留。
type mainDelivery struct {
	// conversation 是接收公开消息的主体。
	conversation models.MainConversation
	// reference 是用户明确引用的原消息，引用正文与续办原工单可以分开。
	reference models.MainConversationMessage
	// linked 保存入口为辨别移交而读取的引用关系，普通引用也可直接复用。
	linked models.WorkTicketMessageView
	// route 是已恢复或本次选定的工作去向，尚未预留的新来源依此创建。
	route mainconversation.ProjectRoute
	// fromRouter 标记由范围路由选择的交办。显式选项目与路由选项目有不同的授权要求。
	fromRouter bool
	// work 是已核验的原来源或本次新预留的来源。
	work models.MainConversationWork
	// defaultChat 非空表示预留时已读过默认来源，零值 Chat 表示该来源等待首次物化。
	defaultChat *models.Chat
	// source 仅在本次选择了新来源时提供创建规格。
	source *execution.CreateChatSpec
	// item 保存两种交接方式共用的输入身份、引用、正文和资源。
	item models.MainConversationInput
	// previous 是直接续办时读取配置的原执行，排队后由工作者自行恢复。
	previous *models.Execution
	// options 是执行者与本轮用户选择合并后的本地配置。
	options execution.WorkOptions
}

// bindSource 在路由结束后确定来源和工单身份。续办恢复原工单的执行者与配置。
func (b *mainDelivery) bindSource(ctx context.Context, actor string, submission mainSubmission) error {
	if b.route.ResumeTicket.ID != "" {
		if err := b.resumeTicket(ctx, actor); err != nil {
			return err
		}
	} else {
		newSource := b.work.WorkChatID == ""
		resourceTicket := submission.needsResourceTicket() && (newSource || mainconversation.RoutedWorkTicketID(b.work.ScopeKey) == b.item.PublicMessageID)
		b.item.StartWork = submission.body.StartWork || b.fromRouter && !b.route.Default || resourceTicket
		if newSource {
			if err := b.reserveSource(ctx, actor, submission); err != nil {
				if b.fromRouter && (util.HasStatusCode(err, status_error.ProjectNotFound) || util.HasStatusCode(err, status_error.ProjectSourceUnavailable)) {
					return status_error.MainConversationProjectRequired
				}
				return err
			}
		}
		if b.work.WakerID != actor {
			return status_error.ChatReplyTargetUnavailable
		}
	}
	b.item.WorkChatID = b.work.WorkChatID
	return nil
}

// resumeTicket 同步选路已带回候选工单。只有恢复未完成的原提交时才按已知来源查工单。
func (b *mainDelivery) resumeTicket(ctx context.Context, actor string) error {
	service := global.MainConversationService
	ticket := b.route.ResumeTicket
	var err error
	if b.work.WorkChatID == "" {
		if err := service.ValidateRouterActor(ctx, b.conversation, actor); err != nil {
			return err
		}
		b.work, err = service.ConversationSource(ctx, b.conversation.ID, ticket.WorkChatID)
	} else {
		ticket, err = service.RoutedTicket(ctx, b.conversation, b.work, ticket.ID)
	}
	if err != nil {
		return err
	}
	previous, err := global.MainConversationPreviousExecution(ctx, ticket)
	if err != nil {
		return err
	}
	b.route.ResumeTicket, b.previous = ticket, &previous
	b.options = execution.ContinuationOptions(previous)
	b.item.TicketReplyID, b.item.StartWork = ticket.ID, false
	return nil
}

// reserveSource 将用户选择或范围路由结果落实到一个工作 Chat。已绑定的来源不经过这一步。
func (b *mainDelivery) reserveSource(ctx context.Context, actor string, submission mainSubmission) error {
	route := b.route
	scope := MainConversationInput{ProjectID: route.ProjectID, WorkingDirectory: route.WorkingDirectory}
	if _, err := scope.scopeForAssignment(); err != nil {
		return err
	}
	source, key, err := global.FreezeMainConversationWorkScope(ctx, actor, scope.ProjectID, scope.WorkingDirectory)
	if err != nil {
		return err
	}
	if b.fromRouter && source.ProjectScope != nil {
		if err := source.ProjectScope.ValidateAvailable(); err != nil {
			return err
		}
	}
	service := global.MainConversationService
	directed := b.item.MemberWakerID != ""
	if route.Default && global.ChatService != nil {
		var chat models.Chat
		b.work, chat, err = service.ReserveUsableDefaultWork(ctx, b.conversation, actor, directed, global.ChatService.LoadExecutionChat)
		b.defaultChat = &chat
	} else {
		key = submission.assignmentScopeKey(b.item.PublicMessageID, key, route.Default, b.item.StartWork)
		b.work, err = service.ReserveConversationWork(ctx, b.conversation, actor, key, directed)
	}
	b.source = source
	return err
}

// 同步路由为新任务选定了来源和资源。首次提交在当前请求中领取附件。
func (b *mainDelivery) newRoutedSource() bool {
	return b.fromRouter && b.source != nil
}

// prepareAdmission 确定绑定来源后的交接方式。已预留的来源按序排队，首次独立工作由调用方直接启动。
// 返回空回执表示本轮已备好启动参数，尚未提交。队列接纳成功后不能再启动。
func (b *mainDelivery) prepareAdmission(ctx context.Context, httpCtx *gin.Context, submission *mainSubmission, useQueue bool) (*MainConversationQueuedInput, error) {
	queueSource := useQueue && !b.newRoutedSource()
	if queueSource && b.item.TicketReplyID != "" && b.reference.IsDispatchAssignment() {
		return b.enqueueAssignmentReply(ctx, httpCtx)
	}
	chat, err := b.prepareSource(ctx, submission.selected, queueSource)
	if err != nil {
		return nil, err
	}
	if queueSource && (chat.ID != "" || b.work.IsDefaultSource()) {
		return b.enqueueSource(ctx, httpCtx, chat, submission.body.allowsContinuation())
	}
	return nil, nil
}

func (b *mainDelivery) enqueueSource(ctx context.Context, httpCtx *gin.Context, chat models.Chat, allowContinuation bool) (*MainConversationQueuedInput, error) {
	if chat.ID == "" {
		b.item.RoutedSource = &models.MainConversationRoutedSource{Shared: true, ScopeKey: "managed"}
	} else if b.conversation.SubjectType == "waker" && b.work.IsDefaultSource() && b.options.AutoRenewDefaultConversation && allowContinuation && b.item.PublicReplyID == "" {
		// 自动接力在路由队列判断是否换代，模型选择仍来自用户提交时的默认来源。
		b.item.WorkChatID, b.item.RouterWakerID = "", b.work.WakerID
		b.item.Options.PreviousDefaultChatID = b.work.WorkChatID
	}
	return enqueueMainConversationInput(ctx, httpCtx, b.options, b.item, chat)
}

// 直接引用已派出的交办时允许先排队。原工单有执行后才能确定实际模型和权限。
func (b *mainDelivery) enqueueAssignmentReply(ctx context.Context, httpCtx *gin.Context) (*MainConversationQueuedInput, error) {
	// 每次追加都有自己的消息 ID。专属来源始终绑定最初的工单，队列结算后不再保存续办参数。
	ticketID := mainconversation.RoutedWorkTicketID(b.work.ScopeKey)
	if ticketID == "" {
		return nil, status_error.WorkTicketCannotContinue
	}
	if ticket := b.linked.Ticket; ticket.ID != "" {
		if ticket.ID != ticketID || ticket.Status == constants.WorkTicketStatusStopped {
			return nil, status_error.WorkTicketCannotContinue
		}
	} else if err := global.MainConversationInputQueue.CheckAssignment(ctx, b.reference); err != nil {
		return nil, err
	}
	b.item.TicketReplyID = ticketID
	return acceptMainConversationInput(ctx, httpCtx, b.item)
}

// prepareSource 为续聊选择模型。默认来源已在预留时读取，引用和独立派工沿用绑定的工作来源。
// 新来源尚无 Chat，队列仅可为已预留的共享来源完成首次物化。
func (b *mainDelivery) prepareSource(ctx context.Context, selected *execution.WorkOptions, forQueue bool) (models.Chat, error) {
	useModelDefault := b.route.ResumeTicket.ID == "" && b.conversation.SubjectType == "waker" && (selected == nil || selected.Model == "")
	if !forQueue && !useModelDefault {
		return models.Chat{}, nil
	}
	var chat models.Chat
	if b.defaultChat != nil {
		chat = *b.defaultChat
	} else {
		var err error
		chat, err = authorizedSourceSummary(ctx, b.work)
		if util.HasStatusCode(err, status_error.ChatNotFound) && (!forQueue || b.source != nil) {
			return models.Chat{}, nil
		}
		if err != nil {
			return models.Chat{}, err
		}
	}
	if !useModelDefault || chat.ID == "" {
		return chat, nil
	}
	model, err := sourceModelDefault(ctx, chat, b.options)
	if err != nil {
		return chat, err
	}
	if model != "" {
		b.options.Model = model
		if selected == nil {
			b.options.Reasoning = ""
		}
	}
	return chat, nil
}

// start 直接提交已确定的来源，公开交办与来源执行使用同一份输入。
func (b *mainDelivery) start(ctx context.Context, httpCtx *gin.Context) (MainConversationAcceptance, error) {
	conv, work, item := b.conversation, b.work, b.item
	acknowledgment := b.route.Acknowledgment
	service := global.MainConversationService
	options := b.options
	options.EntryPoint = item.EntryPoint
	turn := work.Turn(conv, item.ExecutionID, item.PublicMessageID)
	options.ToolCapabilities = execution.MainConversationTools(turn, service)
	release, err := uploads.ClaimWork(httpCtx, &item.Input)
	if err != nil {
		return MainConversationAcceptance{}, err
	}
	acceptedInput := false
	defer func() { release(acceptedInput) }()
	requiresPlan := options.PlanBeforeLongWork && item.StartWork
	if requiresPlan {
		acknowledgment, err = global.PreparePartnerDispatchPlan(ctx, turn, options, item.PublicContent)
		if err != nil {
			return MainConversationAcceptance{}, err
		}
	}
	if acknowledgment != "" {
		item.Input.ContextInstructions = append(item.Input.ContextInstructions, mainconversation.DispatchAcknowledgmentInstruction())
	}
	ticket := execution.MainConversationTicket(conv, item, service)
	if b.route.ResumeTicket.ID != "" {
		ticket.Reference = models.WorkTicketMessageView{MessageID: item.TicketReplyID, Ticket: b.route.ResumeTicket}
		ticket.Previous = b.previous
	} else if item.TicketReplyID != "" {
		ticket.Reference = b.linked
	}
	intent := execution.WorkIntent{
		Chat:    execution.MainConversationTarget(work, b.source),
		Options: options, Input: item.Input, ExecutionID: item.ExecutionID, UserMessageID: item.SourceMessageID,
		Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		Ticket:    ticket,
	}
	var message models.MainConversationMessage
	routedProject := b.newRoutedSource() && b.route.ProjectID != ""
	checkLeader := b.source != nil && item.MemberWakerID == ""
	intent.AdmissionBoundary = service.WorkAdmission(conv, work, checkLeader, func(ctx context.Context, commit func(context.Context) error) error {
		// 选用关系只在自动派工交给执行时核准一次。手选和原工单沿用已确定的来源。
		if routedProject {
			if err := mainconversation.ValidateRoutedProjectSelection(ctx, global.ProjectControllerManager, conv, work.WakerID, b.route.ProjectID); err != nil {
				return err
			}
		}
		var err error
		message, err = service.AdmitUser(ctx, conv.SubjectType, conv.SubjectID, item, commit)
		if err != nil {
			return err
		}
		if requiresPlan {
			return service.PublishDispatchPlan(ctx, turn, acknowledgment)
		}
		service.AcknowledgeDispatch(ctx, turn, acknowledgment)
		return nil
	})
	accepted, err := global.ExecutionService.Start(ctx, intent)
	if err != nil {
		if routedProject && util.HasStatusCode(err, status_error.MainConversationProjectRequired) {
			return publishScopeQuestion(ctx, conv, work.WakerID, item)
		}
		return MainConversationAcceptance{}, err
	}
	acceptedInput = true
	if accepted.Replayed {
		// 重投沿用原执行，接纳回调没有再次写入公开消息。
		message, err = service.Message(ctx, conv.ID, item.PublicMessageID)
	}
	return MainConversationAcceptance{Message: message, ExecutionID: accepted.Execution.ID}, err
}

func enqueueOnboardingInput(ctx context.Context, httpCtx *gin.Context, conv models.MainConversation, item models.MainConversationInput, options execution.WorkOptions) (*MainConversationQueuedInput, error) {
	setup, err := global.PrepareWakerOnboardingSource(ctx, conv)
	if err != nil || setup.WorkChatID == "" {
		return nil, err
	}
	language := constants.WakerOnboardingChineseLanguage
	if httpCtx != nil && strings.HasPrefix(strings.ToLower(ginx.GetLang(httpCtx)), "en") {
		language = constants.WakerOnboardingEnglishLanguage
	}
	item.WorkChatID = setup.WorkChatID
	item.Options.OnboardingLanguage = language
	item.RoutedSource = &models.MainConversationRoutedSource{Shared: true, ScopeKey: "managed"}
	return enqueueMainConversationInput(ctx, httpCtx, options, item, models.Chat{})
}

// queueTextRoute 只把显式开工或有待答澄清的文本送到路由队列。普通文本直接选默认来源。
func (b *mainDelivery) queueTextRoute(ctx context.Context, actor string) (*MainConversationQueuedInput, error) {
	if !b.item.StartWork {
		pending, err := global.MainConversationService.HasPendingRouterClarification(ctx, b.conversation.ID, b.reference)
		if err != nil {
			return nil, err
		}
		if !pending {
			b.route.Default = true
			return nil, nil
		}
	}
	if err := mainconversation.ValidateProjectRoutingContent(b.item.Input.Content); err != nil {
		return nil, err
	}
	b.item.RouterWakerID = actor
	return enqueueMainConversationInput(ctx, nil, b.options, b.item, models.Chat{})
}

func enqueueMainConversationInput(ctx context.Context, httpCtx *gin.Context, options execution.WorkOptions, input models.MainConversationInput, chat models.Chat) (*MainConversationQueuedInput, error) {
	frozen, err := global.FreezeMainConversationInputOptions(ctx, input, options, chat)
	if err != nil {
		return nil, err
	}
	input.Options = frozen
	return acceptMainConversationInput(ctx, httpCtx, input)
}

func acceptMainConversationInput(ctx context.Context, httpCtx *gin.Context, input models.MainConversationInput) (*MainConversationQueuedInput, error) {
	if input.SourceMessageID == "" {
		input.SourceMessageID = mainconversation.SourceMessageID(input.PublicMessageID)
	}
	receipt, _, err := global.MainConversationInputQueue.Enqueue(ctx, input, func(message *workinput.Input) (func(bool), error) {
		return uploads.ClaimWork(httpCtx, message)
	})
	if err != nil {
		return nil, err
	}
	public := publicQueuedInput(receipt)
	return &public, nil
}
