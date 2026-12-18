package global

import (
	"context"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/projectsource"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
)

// MainConversationInputQueue 接纳主会话待路由和待来源接手的输入。
var MainConversationInputQueue *mainconversation.InputQueue

// NewMainConversationInputQueue 将输入队列接到当前 Core 的会话与执行模块。
func NewMainConversationInputQueue(store *controllers.MainConversationInputController, layout *chatstorage.Layout) *mainconversation.InputQueue {
	executions := ExecutionService
	chats := ChatService
	options := mainconversation.InputQueueOptions{
		Layout:                 layout,
		ReadSubmission:         chats.ReadSubmission,
		ReadSteeredInput:       readSteeredMainInput,
		Dispatch:               dispatchMainConversationInput,
		PrepareOnboarding:      finishOnboardingBeforeMainInput,
		PublishOnboardingInput: MainConversationService.PublishOnboardingInput,
		ReadRoutedPublication:  MainConversationService.ReadRoutedPublication,
		Route:                  routeMainConversationInput,
		ConfirmBootAbsence: func(ctx context.Context, item models.MainConversationInput) (bool, error) {
			// Under the exclusive Core lock, a healthy source missing both keys proves that
			// the native gate never allowed the old host to send the original prompt.
			_, err := chats.ReadExecution(ctx, item.WorkChatID, item.ExecutionID)
			if util.HasStatusCode(err, status_error.ExecutionNotFound) {
				if AgentThreads == nil {
					return true, nil
				}
				input, state, err := AgentThreads.ReadSteeredInput(ctx, item.WorkChatID, execution.MainConversationSteeringID(item.WorkChatID, item.ExecutionID))
				return input.ExecutionID == "" || state == agent.SteeringRejected, err
			}
			return false, err
		},
		FreezeWorkflow: func(ctx context.Context, selection *workinput.WorkflowReference) (*workinput.WorkflowReference, error) {
			if WorkflowService == nil {
				return nil, status_error.WorkflowCapabilityUnsupported
			}
			return WorkflowService.FreezeWorkflowSelection(ctx, selection)
		},
	}
	if core, ok := executions.(execution.Core); ok {
		options.WaitForIdle = core.WaitForChatIdle
	}
	return mainconversation.NewInputQueue(store, options)
}

func routeMainConversationInput(ctx context.Context, item models.MainConversationInput, recovering bool, mark func(context.Context) error, promote func(context.Context, models.MainConversationInput) error) error {
	conv, err := MainConversationControllerManager.Get(ctx, item.ConversationID)
	if err != nil {
		return err
	}
	options := queuedMainConversationOptions(item.Options)
	renewDefault := func(ctx context.Context, work models.MainConversationWork) (string, error) {
		return partnerRenewalNote(ctx, conv, work, options)
	}
	if item.Options.PreviousDefaultChatID != "" {
		// 默认会话页已经明确目的地，只核对接力，跳过 Router 的意图判断。
		return MainConversationService.BindRoutedInput(ctx, conv, item, models.MainConversationRoutedSource{Shared: true, ScopeKey: "managed"}, nil,
			ChatService.LoadExecutionChat, renewDefault, promote)
	}
	// ProcessRoutedInput 已在读取候选前确定路由人。原生提交门只记录队列进度。
	model := func(ctx context.Context, system, input string) (string, error) {
		return GenerateMainConversationRoute(ctx, conv, item.RouterWakerID, options, system, input, recovering, mark)
	}
	ctx = WithMainConversationRuleManagement(ctx, conv, item.RouterWakerID, options)
	return MainConversationService.ProcessRoutedInput(ctx, ProjectControllerManager, conv, item, model, freezeRoutedMainConversationSource,
		ChatService.LoadExecutionChat, renewDefault, promote)
}

// FreezeMainConversationWorkScope 使用一次授权快照确定工作 Chat 的执行规格与复用范围。
func FreezeMainConversationWorkScope(ctx context.Context, actor, projectID, workingDirectory string) (*execution.CreateChatSpec, string, error) {
	source := &execution.CreateChatSpec{WakerID: actor, ProjectID: projectID}
	if projectID != "" {
		project, err := execution.CaptureMainProjectScope(ctx, ProjectControllerManager, TransactionControllerManager, projectID)
		if err != nil {
			return nil, "", err
		}
		source.ProjectScope = project
		return source, "project:" + projectID + "@" + project.ScopeKey(), nil
	}
	if workingDirectory != "" {
		directory, err := projectsource.Resolve(workingDirectory)
		if err != nil {
			return nil, "", status_error.ProjectSourceUnavailable
		}
		source.WorkingDirectory = directory.Path
		return source, "directory:" + directory.Path, nil
	}
	return source, "managed", nil
}

func freezeRoutedMainConversationSource(ctx context.Context, actor, projectID, workingDirectory string) (models.MainConversationRoutedSource, error) {
	source, scope, err := FreezeMainConversationWorkScope(ctx, actor, projectID, workingDirectory)
	if err == nil && source.ProjectScope != nil {
		err = source.ProjectScope.ValidateAvailable()
	}
	if err != nil {
		return models.MainConversationRoutedSource{}, err
	}
	return models.MainConversationRoutedSource{ProjectID: source.ProjectID, WorkingDirectory: source.WorkingDirectory, ScopeKey: scope}, nil
}

// queuedMainTurn 将一条已绑定来源的输入与它所属的主会话放在一起，仅在本次派发中使用。
type queuedMainTurn struct {
	// conversation 决定公开时间线和工单归属。
	conversation models.MainConversation
	// work 是已核对归属的执行来源。
	work models.MainConversationWork
	// item 保存接纳时的原始输入，组装本轮指令时不改写它。
	item models.MainConversationInput
}

func dispatchMainConversationInput(ctx context.Context, item models.MainConversationInput, mark func(context.Context) error) (models.Execution, error) {
	// 移交后只能在原址引用，接手方的来源属于另一个会话。
	if item.EntryPoint == models.MainConversationTransferredReply {
		conv, err := MainConversationControllerManager.Get(ctx, item.ConversationID)
		if err != nil {
			return models.Execution{}, err
		}
		return dispatchTransferredMainConversationInput(ctx, conv, item, mark)
	}
	work, conv, err := MainConversationService.InputSource(ctx, &item)
	if err != nil {
		return models.Execution{}, err
	}
	if item.EntryPoint == models.MainConversationDispatchFailure {
		return dispatchMainFailureReply(ctx, conv, work, item, mark)
	}

	turn := queuedMainTurn{conversation: conv, work: work, item: item}
	if err := turn.validateInput(); err != nil {
		return models.Execution{}, err
	}
	target, err := turn.executionTarget(ctx)
	if err != nil {
		return models.Execution{}, err
	}
	options, ticket, err := turn.executionOptions(ctx)
	if err != nil {
		return models.Execution{}, err
	}
	acknowledgment, err := turn.dispatchAcknowledgment(ctx, options)
	if err != nil {
		return models.Execution{}, err
	}
	input, tools := turn.modelInput(options, acknowledgment)
	options.ToolCapabilities = tools
	intent := execution.WorkIntent{
		ExecutionID: item.ExecutionID, UserMessageID: item.SourceMessageID, Chat: target,
		Input: input, Options: options, Admission: constants.ExecutionAdmissionCommitAtQueuedNativeGate,
		BeforeQueuedNativeCommit: mark, MainConversationSteering: turn.canSteer(),
		Ticket:            ticket,
		AdmissionBoundary: turn.admission(acknowledgment),
	}
	if steered, err := turn.trySteer(ctx, intent); err != nil || steered {
		return models.Execution{}, err
	}
	result, err := ExecutionService.Start(ctx, intent)
	return result.Execution, err
}

func (t *queuedMainTurn) validateInput() error {
	item := &t.item
	switch item.EntryPoint {
	case execution.MainConversationEntryPoint, execution.MainConversationSourceEntryPoint:
	default:
		return status_error.BadRequest
	}
	if item.PrivateSource && (item.EntryPoint != execution.MainConversationSourceEntryPoint || item.StartWork) {
		return status_error.BadRequest
	}
	// 双方消息与来信队列同时写入。出队只检查能否交给当前来源，不再按正文反查收件行。
	if item.IsPartnerInbox() && (t.conversation.SubjectType != "waker" || t.work.ScopeKey != mainconversation.DefaultWorkScope ||
		item.EntryPoint != execution.MainConversationEntryPoint) {
		return status_error.AgentOperationForbidden
	}
	return nil
}

func (t *queuedMainTurn) executionTarget(ctx context.Context) (execution.ChatTarget, error) {
	item := &t.item
	target := execution.MainConversationTarget(t.work, nil)
	plan := item.RoutedSource
	if plan == nil || (item.IsAssistantDispatch() && item.TicketReplyID != "") {
		return target, nil
	}
	// 共享 Chat 的创建规格已由默认来源确定。是否需要首次创建由执行入口在接纳锁内决定。
	if plan.Shared {
		if plan.ScopeKey != "managed" || t.work.ScopeKey != mainconversation.DefaultWorkScope {
			return target, status_error.ProjectSourceUnavailable
		}
		target.MainConversationSource = &execution.CreateChatSpec{WakerID: t.work.WakerID}
		return target, nil
	}
	// 独立工作可能在来源创建后中断，只有首次创建才需要从项目解析目录。
	_, err := ChatService.LoadExecutionChat(ctx, item.WorkChatID)
	if !util.HasStatusCode(err, status_error.ChatNotFound) {
		return target, err
	}
	spec, scope, err := FreezeMainConversationWorkScope(ctx, t.work.WakerID, plan.ProjectID, plan.WorkingDirectory)
	if err != nil {
		return target, err
	}
	if scope != plan.ScopeKey || t.work.ScopeKey != mainconversation.SourceScopeKey(item.PublicMessageID, scope, plan.Shared) {
		return target, status_error.ProjectSourceUnavailable
	}
	target.MainConversationSource = spec
	return target, nil
}

// 路由续办和直接回复尚未开始的交办都要等原工单有执行后，才能取得真实配置。
func (t *queuedMainTurn) needsTicketOptions() bool {
	item := &t.item
	if item.TicketReplyID == "" {
		return false
	}
	if item.RouterWakerID != "" || item.IsAssistantDispatch() {
		return true
	}
	return !item.Options.ConfigurationResolved && item.TicketReplyID == mainconversation.RoutedWorkTicketID(t.work.ScopeKey)
}

func (t *queuedMainTurn) executionOptions(ctx context.Context) (execution.WorkOptions, execution.WorkTicketInput, error) {
	item := &t.item
	ticket := execution.MainConversationTicket(t.conversation, *item, MainConversationService)
	if !t.needsTicketOptions() {
		options := queuedMainConversationOptions(item.Options)
		options.EntryPoint = item.EntryPoint
		if item.RoutedSource != nil && item.RoutedSource.Shared && item.Options.DefaultSourceModel != "" {
			options.Model, options.Reasoning = item.Options.DefaultSourceModel, item.Options.DefaultSourceReasoning
		}
		return options, ticket, nil
	}
	if item.StartWork || (item.RoutedSource != nil && !item.IsAssistantDispatch()) {
		return execution.WorkOptions{}, ticket, status_error.WorkTicketAttemptUnavailable
	}
	ref, err := MainConversationService.RoutedTicket(ctx, t.conversation, t.work, item.TicketReplyID)
	if err != nil {
		return execution.WorkOptions{}, ticket, err
	}
	previous, err := MainConversationPreviousExecution(ctx, ref)
	if err != nil {
		return execution.WorkOptions{}, ticket, err
	}
	ticket.Reference = models.WorkTicketMessageView{MessageID: item.TicketReplyID, Ticket: ref}
	ticket.Previous = &previous
	options := execution.ContinuationOptions(previous)
	if item.IsAssistantDispatch() && (item.Options.RuntimeID != "" || item.Options.Model != "") {
		selected := item.Options
		model := &models.WakerDefaultModel{RuntimeID: selected.RuntimeID, AccountID: selected.AccountID, Model: selected.Model, Reasoning: selected.Reasoning}
		if selected.RuntimeID == "" {
			model, err = handoffModel(ctx, capability.WorkModelSelection{Model: selected.Model}, models.Waker{}, options)
			if err != nil {
				return execution.WorkOptions{}, ticket, err
			}
		}
		applyHandoffModel(&options, model)
	}
	options.EntryPoint = item.EntryPoint
	return options, ticket, nil
}

func (t *queuedMainTurn) requiresPlan() bool {
	return t.item.StartWork && !t.item.PrivateSource && t.item.Options.PlanBeforeLongWork
}

func (t *queuedMainTurn) dispatchAcknowledgment(ctx context.Context, options execution.WorkOptions) (string, error) {
	if t.requiresPlan() {
		return PreparePartnerDispatchPlan(ctx, t.work.Turn(t.conversation, t.item.ExecutionID, t.item.PublicMessageID), options, t.item.PublicContent)
	}
	if t.item.StartWork && t.item.RoutedSource != nil {
		return t.item.RoutedSource.Acknowledgment, nil
	}
	return "", nil
}

// modelInput 在原输入的副本上追加本轮指令。可见范围决定回址，来源类型决定工具。
func (t *queuedMainTurn) modelInput(options execution.WorkOptions, acknowledgment string) (workinput.Input, []execution.ToolCapability) {
	item := &t.item
	input := item.Input
	input.ContextInstructions = slices.Clone(input.ContextInstructions)
	if acknowledgment != "" {
		input.ContextInstructions = append(input.ContextInstructions, mainconversation.DispatchAcknowledgmentInstruction())
	}
	publicID := item.PublicMessageID
	if item.PrivateSource {
		publicID = ""
		input.ContextInstructions = append(input.ContextInstructions, mainconversation.PrivateSourceInstruction())
	}
	if t.work.ScopeKey != mainconversation.DefaultWorkScope || item.StartWork {
		tools := execution.MainConversationTools(t.work.Turn(t.conversation, item.ExecutionID, publicID), MainConversationService)
		return input, tools
	}

	// 伙伴来信已有专用回信指引。它和用户输入都可以把本条公开消息交给独立工作。
	if item.IsPublicInput() {
		if !item.IsPartnerInbox() {
			input.ContextInstructions = append(input.ContextInstructions,
				workinput.Instruction{Name: constants.ConversationPublicReplyContextName, Content: capability.PublicConversationReplyGuidance})
		}
		input.ContextInstructions = append(input.ContextInstructions,
			workinput.Instruction{Name: constants.ConversationDispatchInputContextName, Content: publicID})
	}
	return input, MainConversationDefaultTools(t.conversation, t.work, *item, publicID, options)
}

// admission 在原生提交前复核执行身份。已公开的来信和派工不能再生成一条用户消息。
func (t *queuedMainTurn) admission(acknowledgment string) execution.AdmissionBoundary {
	conv, item := t.conversation, &t.item
	turn := t.work.Turn(conv, item.ExecutionID, item.PublicMessageID)
	// 派工事务已核对当时的负责人，实际接手时仍须是团队成员。
	return MainConversationService.WorkAdmission(conv, t.work, false,
		func(ctx context.Context, commit func(context.Context) error) error {
			if item.PrivateSource || item.IsPartnerInbox() {
				return commit(ctx)
			}
			if item.IsAssistantDispatch() {
				if err := commit(ctx); err != nil {
					return err
				}
			} else if _, err := admitMainInput(ctx, conv, *item, item.ExecutionID, item.SourceMessageID, commit); err != nil {
				return err
			}
			if t.requiresPlan() {
				return MainConversationService.PublishDispatchPlan(ctx, turn, acknowledgment)
			}
			if !item.IsAssistantDispatch() {
				MainConversationService.AcknowledgeDispatch(ctx, turn, acknowledgment)
			}
			return nil
		})
}

// 直接发送和同轮追加共用公开消息身份。路由后使用包含实际去向的摘要核对重投。
func admitMainInput(ctx context.Context, conv models.MainConversation, item models.MainConversationInput, executionID, sourceMessageID string, commit func(context.Context) error) (models.MainConversationMessage, error) {
	item.ExecutionID, item.SourceMessageID = executionID, sourceMessageID
	if item.RoutedSource == nil && (item.RouterWakerID == "" || item.TicketReplyID == "") {
		item.InputDigest = item.RequestHash
	}
	return MainConversationService.AdmitUser(ctx, conv.SubjectType, conv.SubjectID, item, commit)
}

func (t *queuedMainTurn) canSteer() bool {
	item := &t.item
	return t.work.ScopeKey == mainconversation.DefaultWorkScope && item.EntryPoint == execution.MainConversationEntryPoint &&
		item.IsPublicInput() && !item.IsPartnerInbox() && !item.StartWork && item.TicketReplyID == "" &&
		item.Options.BusyInputMode != "queue" && !mainconversation.HasWorkResources(item.Input)
}

// 原生回合明确拒绝追加时，队首改为新一轮。结果未知时返回错误给队列对账，不能再发送一次。
func (t *queuedMainTurn) trySteer(ctx context.Context, intent execution.WorkIntent) (bool, error) {
	steerer, ok := ExecutionService.(execution.MainConversationSteerer)
	if !intent.MainConversationSteering || !ok || intent.Chat.MainConversationSource != nil {
		return false, nil
	}
	item := &t.item
	if AgentThreads != nil {
		_, state, err := AgentThreads.ReadSteeredInput(ctx, item.WorkChatID, execution.MainConversationSteeringID(item.WorkChatID, item.ExecutionID))
		if err != nil || state == agent.SteeringRejected {
			return false, err
		}
	}
	conv := t.conversation
	intent.UserMessageID = steeredSourceMessageID(*item)
	intent.AdmissionBoundary = MainConversationService.WorkAdmission(conv, t.work, false,
		func(ctx context.Context, commit func(context.Context) error) error { return commit(ctx) })
	target, err := steerer.SteerMainConversation(ctx, intent, func(ctx context.Context, executionID string) error {
		_, err := publishSteeredMainInput(ctx, conv, *item, executionID)
		return err
	})
	return target != "", err
}

func dispatchMainFailureReply(ctx context.Context, conv models.MainConversation, work models.MainConversationWork, item models.MainConversationInput, mark func(context.Context) error) (models.Execution, error) {
	if !item.PrivateSource || item.Input.Actor != constants.WorkTicketHostActor || item.PublicReplyID == "" ||
		item.StartWork || item.TicketReplyID != "" || work.ScopeKey != mainconversation.DefaultWorkScope {
		return models.Execution{}, status_error.BadRequest
	}
	origin, err := MainConversationService.Message(ctx, conv.ID, item.PublicReplyID)
	if err != nil {
		return models.Execution{}, err
	}
	if origin.RemovedAt != 0 || origin.AdmissionPending || origin.DefaultConversation ||
		origin.Role != string(constants.MessageRoleUser) || origin.SourceChatID != work.WorkChatID {
		return models.Execution{}, status_error.ChatReplyTargetUnavailable
	}
	executionID := origin.SourceExecutionID
	if executionID == "" {
		executionID = origin.ID
	}
	previous, err := ChatService.ReadExecution(ctx, work.WorkChatID, executionID)
	if err != nil {
		return models.Execution{}, err
	}
	options := execution.ContinuationOptions(previous)
	options.EntryPoint = execution.MainConversationSourceEntryPoint
	options.ToolCapabilities = MainConversationDefaultTools(conv, work, item, item.PublicReplyID, options)
	result, err := ExecutionService.Start(ctx, execution.WorkIntent{
		ExecutionID: item.ExecutionID, UserMessageID: item.SourceMessageID, Chat: execution.MainConversationTarget(work, nil),
		Input: item.Input, Options: options, Admission: constants.ExecutionAdmissionCommitAtQueuedNativeGate, BeforeQueuedNativeCommit: mark,
		AdmissionBoundary: MainConversationService.WorkAdmission(conv, work, false, func(ctx context.Context, commit func(context.Context) error) error { return commit(ctx) }),
	})
	return result.Execution, err
}

func steeredSourceMessageID(item models.MainConversationInput) string {
	if item.SourceMessageID != "" {
		return item.SourceMessageID
	}
	return item.PublicMessageID
}

func publishSteeredMainInput(ctx context.Context, conv models.MainConversation, item models.MainConversationInput, targetExecutionID string) (bool, error) {
	row, err := admitMainInput(ctx, conv, item, targetExecutionID, steeredSourceMessageID(item),
		func(context.Context) error { return nil })
	if err == nil && row.AdmissionPending {
		err = status_error.CreateRequestInProgress
	}
	return err == nil, err
}

// ReconcileSteeredMainInput 在同轮终答前恢复已经被原生回合接受的队首追加。
func ReconcileSteeredMainInput(ctx context.Context, inputs *controllers.MainConversationInputController, threads *agent.ThreadLifecycle, chatID, executionID string) error {
	item, found, err := inputs.Head(ctx, chatID)
	if err != nil || !found || !item.CommitStarted || item.EntryPoint != execution.MainConversationEntryPoint {
		return err
	}
	hostID := execution.MainConversationSteeringID(chatID, item.ExecutionID)
	input, state, err := threads.ReadSteeredInput(ctx, chatID, hostID)
	if err != nil || state != agent.SteeringAccepted || input.ExecutionID != executionID {
		return err
	}
	conv, err := MainConversationControllerManager.Get(ctx, item.ConversationID)
	if err != nil {
		return err
	}
	_, err = publishSteeredMainInput(ctx, conv, item, executionID)
	return err
}

func readSteeredMainInput(ctx context.Context, item models.MainConversationInput) (bool, error) {
	if AgentThreads == nil || item.EntryPoint != execution.MainConversationEntryPoint {
		return false, nil
	}
	steerID := execution.MainConversationSteeringID(item.WorkChatID, item.ExecutionID)
	input, state, err := AgentThreads.ReadSteeredInput(ctx, item.WorkChatID, steerID)
	target := input.ExecutionID
	if err != nil || target == "" {
		return false, err
	}
	row, readErr := MainConversationService.Message(ctx, item.ConversationID, item.PublicMessageID)
	if readErr == nil && !row.AdmissionPending && row.SourceChatID == item.WorkChatID && row.SourceExecutionID == target &&
		row.AdmissionSubmissionID == item.Input.SubmissionID && row.SourceMessageID == steeredSourceMessageID(item) {
		return true, nil
	}
	if readErr != nil && !util.HasStatusCode(readErr, status_error.ChatMessageNotFound) {
		return false, readErr
	}
	if state == agent.SteeringPending && ExecutionService.IsExecutionActive(item.WorkChatID, target) {
		if core, ok := ExecutionService.(execution.Core); ok {
			if err := core.WaitForChatIdle(ctx, item.WorkChatID); err != nil {
				return false, err
			}
			_, state, err = AgentThreads.ReadSteeredInput(ctx, item.WorkChatID, steerID)
		}
	}
	if err != nil {
		return false, err
	}
	if state == agent.SteeringRejected {
		return false, status_error.RuntimePolicyUnsupported
	}
	if state == agent.SteeringPending {
		return false, status_error.ConversationInputUnconfirmed
	}
	conv, err := MainConversationControllerManager.Get(ctx, item.ConversationID)
	if err != nil {
		return false, err
	}
	return publishSteeredMainInput(ctx, conv, item, target)
}
