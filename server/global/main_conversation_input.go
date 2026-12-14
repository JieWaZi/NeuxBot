package global

import (
	"context"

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
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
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
		PublishDispatchedInput: MainConversationService.PublishDispatchedInput,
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

// FreezeMainConversationInputOptions 在接纳时固定原来源的本地选择。
func FreezeMainConversationInputOptions(ctx context.Context, chatID string, options execution.WorkOptions) (models.MainConversationInputOptions, error) {
	detail, err := ChatService.LoadExecutionContext(ctx, chatID)
	if err != nil {
		return models.MainConversationInputOptions{}, err
	}
	if err := MainConversationService.AuthorizeWorkActor(ctx, detail.Chat); err != nil {
		return models.MainConversationInputOptions{}, err
	}
	options, err = execution.FreezeContinuationOptions(ctx, ExecutionService, detail.Chat, detail.LastExecutionID != "", options)
	if err != nil {
		return models.MainConversationInputOptions{}, err
	}
	return savedMainConversationOptions(options), nil
}

// FreezeMainConversationRoutingOptions 在路由输入接纳时固定伙伴的非凭据配置。
func FreezeMainConversationRoutingOptions(ctx context.Context, options execution.WorkOptions) (models.MainConversationInputOptions, error) {
	if options.PermissionLevel == constants.PermissionLevelUnspecified {
		options.PermissionLevel = constants.DefaultChatPermissionLevel
	}
	options, err := execution.FreezeContinuationOptions(ctx, ExecutionService, models.Chat{}, false, options)
	if err != nil {
		return models.MainConversationInputOptions{}, err
	}
	return savedMainConversationOptions(options), nil
}

// MainConversationContinuationOptions 沿用工单原执行的账号、模型和文件权限。
func MainConversationContinuationOptions(ctx context.Context, ticket models.WorkTicket) (execution.WorkOptions, error) {
	previous, err := ChatService.ReadExecution(ctx, ticket.WorkChatID, ticket.CurrentExecutionID)
	if err != nil {
		return execution.WorkOptions{}, err
	}
	if previous.ID != ticket.CurrentExecutionID || previous.ChatID != ticket.WorkChatID || previous.PermissionLevel != ticket.PermissionLevel {
		return execution.WorkOptions{}, status_error.WorkTicketAttemptUnavailable
	}
	return mainConversationExecutionOptions(previous), nil
}

func mainConversationExecutionOptions(previous models.Execution) execution.WorkOptions {
	return execution.WorkOptions{
		RuntimeID: previous.RuntimeID, AccountID: previous.AccountID, Model: previous.Model,
		Reasoning: previous.Reasoning, Fast: previous.Fast, ContextWindow: previous.ContextWindow,
		PermissionLevel: previous.PermissionLevel, WorkspaceReadOnly: previous.WorkspaceReadOnly,
		ConfigurationResolved: true, SessionPolicy: constants.RuntimeSessionPolicyContinue,
	}
}

func savedMainConversationOptions(options execution.WorkOptions) models.MainConversationInputOptions {
	return models.MainConversationInputOptions{
		BusyInputMode: options.BusyInputMode, PlanBeforeLongWork: options.PlanBeforeLongWork,
		AccountID: options.AccountID, RuntimeID: options.RuntimeID, Model: options.Model, Reasoning: options.Reasoning,
		Fast: options.Fast, ContextWindow: options.ContextWindow, PermissionLevel: options.PermissionLevel,
		WorkspaceReadOnly:     options.WorkspaceReadOnly,
		ConfigurationResolved: options.ConfigurationResolved, SessionPolicy: options.SessionPolicy,
		HistorySourceChatID: options.HistorySourceChatID, HistoryTurns: options.HistoryTurns, HistoryMode: options.HistoryMode,
		SummaryModel: options.SummaryModel, SummaryReasoning: options.SummaryReasoning,
	}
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
	authorize := func(ctx context.Context) error {
		if err := MainConversationService.ValidateRouterActor(ctx, conv, item.RouterWakerID); err != nil {
			return err
		}
		return mark(ctx)
	}
	model := func(ctx context.Context, system, input string) (string, error) {
		return GenerateMainConversationRoute(ctx, conv.ID, item.RouterWakerID, options, system, input, recovering, authorize)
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

func dispatchMainConversationInput(ctx context.Context, item models.MainConversationInput, mark func(context.Context) error) (models.Execution, error) {
	conv, err := MainConversationControllerManager.Get(ctx, item.ConversationID)
	if err != nil {
		return models.Execution{}, err
	}
	if item.EntryPoint == models.MainConversationTransferredReply {
		return dispatchTransferredMainConversationInput(ctx, conv, item, mark)
	}
	work, err := MainConversationService.Source(ctx, conv.SubjectType, conv.SubjectID, item.WorkChatID)
	if err != nil {
		return models.Execution{}, err
	}
	if work.ConversationID != item.ConversationID {
		return models.Execution{}, status_error.ChatNotFound
	}
	if item.EntryPoint == models.MainConversationDispatchFailure {
		return dispatchMainFailureReply(ctx, conv, work, item, mark)
	}
	switch item.EntryPoint {
	case execution.MainConversationEntryPoint, execution.MainConversationSourceEntryPoint:
	default:
		return models.Execution{}, status_error.BadRequest
	}
	target := execution.ChatTarget{ChatID: item.WorkChatID}
	dispatched := item.RoutedSource != nil && item.RoutedSource.DispatchOriginID != ""
	inbox := item.Input.Actor == constants.MainConversationPartnerActor
	if inbox {
		origin, err := MainConversationService.Message(ctx, conv.ID, item.PublicMessageID)
		if err != nil {
			return models.Execution{}, err
		}
		if conv.SubjectType != "waker" || work.ScopeKey != mainconversation.DefaultWorkScope || origin.PartnerWakerID == "" ||
			origin.Role != string(constants.MessageRoleUser) || origin.PartnerConversationID == "" || origin.AdmissionPending || origin.DefaultConversation ||
			origin.PartnerMessageID != item.Input.SubmissionID || origin.SourceExecutionID != item.ExecutionID || origin.SourceChatID != work.WorkChatID ||
			origin.InputDigest != item.RequestHash || origin.RemovedAt != 0 || origin.Content != item.Input.Content || item.StartWork || item.PrivateSource || item.DefaultConversation {
			return models.Execution{}, status_error.AgentOperationForbidden
		}
	}
	digest := item.RequestHash
	if item.RoutedSource != nil {
		digest = item.InputDigest
	}
	if item.RoutedSource != nil && !(dispatched && item.TicketReplyID != "") {
		if _, err := ChatService.LoadExecutionContext(ctx, item.WorkChatID); util.HasStatusCode(err, status_error.ChatNotFound) {
			plan := item.RoutedSource
			spec, scope, err := FreezeMainConversationWorkScope(ctx, work.WakerID, plan.ProjectID, plan.WorkingDirectory)
			if err != nil {
				return models.Execution{}, err
			}
			if scope != plan.ScopeKey || work.ScopeKey != mainconversation.SourceScopeKey(item.PublicMessageID, scope, plan.Shared) {
				return models.Execution{}, status_error.ProjectSourceUnavailable
			}
			target.MainConversationSource = spec
		} else if err != nil {
			return models.Execution{}, err
		}
	}
	options := queuedMainConversationOptions(item.Options)
	var resumed models.WorkTicket
	routedInput := item.RouterWakerID != "" || dispatched
	// 用户直接回复公开交办时先接纳队列位置，模型及权限从原工单执行读取。
	deferredContinuation := !item.Options.ConfigurationResolved && item.TicketReplyID == mainconversation.RoutedWorkTicketID(work.ScopeKey)
	if item.TicketReplyID != "" && (routedInput || deferredContinuation) {
		original, ticket, err := MainConversationService.ResumeRoutedWork(ctx, conv, item.TicketReplyID, item.DefaultConversation)
		if err != nil {
			return models.Execution{}, err
		}
		if original.WorkChatID != work.WorkChatID || item.StartWork || (item.RoutedSource != nil && !dispatched) {
			return models.Execution{}, status_error.WorkTicketAttemptUnavailable
		}
		if ticket.CurrentExecutionID == "" || ticket.AwaitingDelegationReturns {
			return models.Execution{}, status_error.CreateRequestInProgress
		}
		options, err = MainConversationContinuationOptions(ctx, ticket)
		if err != nil {
			return models.Execution{}, err
		}
		resumed = ticket
		if routedInput {
			digest = item.InputDigest
		}
	}
	options.EntryPoint = item.EntryPoint
	if item.RoutedSource != nil && item.RoutedSource.Shared && item.Options.DefaultSourceModel != "" {
		options.Model, options.Reasoning = item.Options.DefaultSourceModel, item.Options.DefaultSourceReasoning
	}
	acknowledgment := ""
	requiresPlan := item.Options.PlanBeforeLongWork && item.StartWork && !item.PrivateSource
	if item.RoutedSource != nil && item.StartWork {
		acknowledgment = item.RoutedSource.Acknowledgment
		if acknowledgment != "" {
			item.Input.ContextInstructions = append(item.Input.ContextInstructions, mainconversation.DispatchAcknowledgmentInstruction())
		}
	}
	if requiresPlan {
		plan, err := PreparePartnerDispatchPlan(ctx, work, item.ExecutionID, options, item.PublicContent)
		if err != nil {
			return models.Execution{}, err
		}
		acknowledgment = plan
		if item.RoutedSource == nil || item.RoutedSource.Acknowledgment == "" {
			item.Input.ContextInstructions = append(item.Input.ContextInstructions, mainconversation.DispatchAcknowledgmentInstruction())
		}
	}
	if item.StartWork && !item.PrivateSource && conv.SubjectType == "waker" {
		roster, rosterErr := MainConversationService.DelegationTargets(ctx, conv, work.WakerID)
		if rosterErr != nil {
			return models.Execution{}, rosterErr
		}
		if roster.Content != "" {
			item.Input.ContextInstructions = append(item.Input.ContextInstructions, roster)
		}
	}
	publicID := item.PublicMessageID
	if item.PrivateSource {
		if item.EntryPoint != execution.MainConversationSourceEntryPoint || item.StartWork {
			return models.Execution{}, status_error.BadRequest
		}
		publicID = ""
		item.Input.ContextInstructions = append(item.Input.ContextInstructions, mainconversation.PrivateSourceInstruction())
	}
	options.ToolCapabilities = execution.MainConversationTools(item.WorkChatID, item.ExecutionID, publicID, MainConversationService)
	if work.ScopeKey == mainconversation.DefaultWorkScope && !item.StartWork {
		options.ToolCapabilities = MainConversationDefaultTools(conv, work, item, publicID, options)
		if !item.PrivateSource && !item.DefaultConversation {
			if !inbox {
				item.Input.ContextInstructions = append(item.Input.ContextInstructions,
					workinput.Instruction{Name: constants.ConversationPublicReplyContextName, Content: capability.PublicConversationReplyGuidance})
			}
			item.Input.ContextInstructions = append(item.Input.ContextInstructions,
				workinput.Instruction{Name: constants.ConversationDispatchInputContextName, Content: publicID})
		}
	}
	steerable := !inbox && item.Options.BusyInputMode != "queue" && work.ScopeKey == mainconversation.DefaultWorkScope && item.EntryPoint == execution.MainConversationEntryPoint &&
		!item.StartWork && !item.DefaultConversation && !item.PrivateSource && item.TicketReplyID == "" && !mainconversation.HasWorkResources(item.Input)
	intent := execution.WorkIntent{
		ExecutionID: item.ExecutionID, UserMessageID: item.SourceMessageID, Chat: target,
		Input: item.Input, Options: options, Admission: constants.ExecutionAdmissionCommitAtQueuedNativeGate,
		BeforeQueuedNativeCommit: mark, MainConversationSteering: steerable,
		Ticket: execution.WorkTicketInput{
			Start: item.StartWork, DispatchedByDefaultChat: dispatched, Address: workticket.Address{Kind: constants.WorkTicketOriginMain, ID: item.ConversationID},
			OwnerKind: conv.SubjectType, OwnerID: conv.SubjectID, PublicMessageID: item.PublicMessageID,
			PublicReplyID: item.TicketReplyID, MainConversation: MainConversationService,
		},
		// Router 已在持久派工事务中核对当时的负责人。原伙伴仍在任即可履行该派工。
		AdmissionBoundary: MainConversationService.WorkAdmission(conv.SubjectType, conv.SubjectID, work, false,
			func(ctx context.Context, commit func(context.Context) error) error {
				if item.PrivateSource || inbox {
					return commit(ctx)
				}
				if resumed.ID != "" {
					_, current, err := MainConversationService.ResumeRoutedWork(ctx, conv, resumed.ID, item.DefaultConversation)
					if err != nil {
						return err
					}
					if current.CurrentExecutionID != resumed.CurrentExecutionID || current.AwaitingDelegationReturns {
						return status_error.CreateRequestInProgress
					}
				}
				if dispatched {
					if err := commit(ctx); err != nil {
						return err
					}
					if requiresPlan {
						return MainConversationService.PublishDispatchPlan(ctx, item.WorkChatID, item.ExecutionID, publicID, acknowledgment)
					}
					return nil
				}
				_, err := MainConversationService.AdmitUser(ctx, conv.SubjectType, conv.SubjectID, item.Input.SubmissionID,
					item.PublicContent, item.PublicReplyID, item.WorkChatID, item.ExecutionID, item.SourceMessageID,
					item.RequestedDirectory, digest, commit,
					mainconversation.UserAdmissionOptions{
						DefaultConversation: item.DefaultConversation, MemberWakerID: item.MemberWakerID, ClarificationQuestionID: item.ClarificationQuestionID,
					})
				if err == nil {
					if requiresPlan {
						return MainConversationService.PublishDispatchPlan(ctx, item.WorkChatID, item.ExecutionID, publicID, acknowledgment)
					}
					MainConversationService.AcknowledgeDispatch(ctx, item.WorkChatID, item.ExecutionID, publicID, acknowledgment)
				}
				return err
			}),
	}
	if steerer, ok := ExecutionService.(execution.MainConversationSteerer); steerable && ok && target.MainConversationSource == nil {
		if AgentThreads != nil {
			_, state, err := AgentThreads.ReadSteeredInput(ctx, item.WorkChatID, execution.MainConversationSteeringID(item.WorkChatID, item.ExecutionID))
			if err != nil {
				return models.Execution{}, err
			}
			if state == agent.SteeringRejected {
				result, err := ExecutionService.Start(ctx, intent)
				return result.Execution, err
			}
		}
		steer := intent
		steer.UserMessageID = steeredSourceMessageID(item)
		steer.AdmissionBoundary = MainConversationService.WorkAdmission(conv.SubjectType, conv.SubjectID, work, false,
			func(ctx context.Context, commit func(context.Context) error) error { return commit(ctx) })
		targetExecutionID, err := steerer.SteerMainConversation(ctx, steer, func(ctx context.Context, target string) error {
			_, err := publishSteeredMainInput(ctx, conv, item, target)
			return err
		})
		if err != nil || targetExecutionID != "" {
			return models.Execution{}, err
		}
	}
	result, err := ExecutionService.Start(ctx, intent)
	return result.Execution, err
}

func dispatchMainFailureReply(ctx context.Context, conv models.MainConversation, work models.MainConversationWork, item models.MainConversationInput, mark func(context.Context) error) (models.Execution, error) {
	if !item.PrivateSource || item.Input.Actor != constants.WorkTicketHostActor || item.PublicReplyID == "" ||
		item.StartWork || item.TicketReplyID != "" || work.ScopeKey != mainconversation.DefaultWorkScope {
		return models.Execution{}, status_error.BadRequest
	}
	originMessage := func(ctx context.Context) (models.MainConversationMessage, error) {
		origin, err := MainConversationService.Message(ctx, conv.ID, item.PublicReplyID)
		if err == nil && (origin.RemovedAt != 0 || origin.AdmissionPending || origin.DefaultConversation ||
			origin.Role != string(constants.MessageRoleUser) || origin.SourceChatID != work.WorkChatID) {
			err = status_error.ChatReplyTargetUnavailable
		}
		return origin, err
	}
	origin, err := originMessage(ctx)
	if err != nil {
		return models.Execution{}, err
	}
	executionID := origin.SourceExecutionID
	if executionID == "" {
		executionID = origin.ID
	}
	previous, err := ChatService.ReadExecution(ctx, work.WorkChatID, executionID)
	if err != nil {
		return models.Execution{}, err
	}
	options := mainConversationExecutionOptions(previous)
	options.EntryPoint = execution.MainConversationSourceEntryPoint
	options.ToolCapabilities = MainConversationDefaultTools(conv, work, item, item.PublicReplyID, options)
	result, err := ExecutionService.Start(ctx, execution.WorkIntent{
		ExecutionID: item.ExecutionID, UserMessageID: item.SourceMessageID, Chat: execution.ChatTarget{ChatID: work.WorkChatID},
		Input: item.Input, Options: options, Admission: constants.ExecutionAdmissionCommitAtQueuedNativeGate, BeforeQueuedNativeCommit: mark,
		AdmissionBoundary: MainConversationService.WorkAdmission(conv.SubjectType, conv.SubjectID, work, false,
			func(ctx context.Context, commit func(context.Context) error) error {
				if _, err := originMessage(ctx); err != nil {
					return err
				}
				return commit(ctx)
			}),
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
	digest := item.RequestHash
	if item.RoutedSource != nil {
		digest = item.InputDigest
	}
	row, err := MainConversationService.AdmitUser(ctx, conv.SubjectType, conv.SubjectID, item.Input.SubmissionID, item.PublicContent,
		item.PublicReplyID, item.WorkChatID, targetExecutionID, steeredSourceMessageID(item), item.RequestedDirectory, digest,
		func(context.Context) error { return nil },
		mainconversation.UserAdmissionOptions{
			DefaultConversation: item.DefaultConversation, MemberWakerID: item.MemberWakerID, ClarificationQuestionID: item.ClarificationQuestionID,
		})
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

func queuedMainConversationOptions(selected models.MainConversationInputOptions) execution.WorkOptions {
	return execution.WorkOptions{
		BusyInputMode: selected.BusyInputMode, PlanBeforeLongWork: selected.PlanBeforeLongWork,
		AccountID: selected.AccountID, RuntimeID: selected.RuntimeID, Model: selected.Model,
		Reasoning: selected.Reasoning, Fast: selected.Fast, ContextWindow: selected.ContextWindow,
		PermissionLevel: selected.PermissionLevel, ConfigurationResolved: selected.ConfigurationResolved,
		WorkspaceReadOnly: selected.WorkspaceReadOnly,
		SessionPolicy:     selected.SessionPolicy, HistorySourceChatID: selected.HistorySourceChatID,
		HistoryTurns: selected.HistoryTurns, HistoryMode: selected.HistoryMode,
		SummaryModel: selected.SummaryModel, SummaryReasoning: selected.SummaryReasoning,
	}
}
