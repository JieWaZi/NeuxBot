package execution

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
)

// StartDelegatedWork 以子单身份在目标自己的受管工作来源派发，重投复用原接纳。
func StartDelegatedWork(ctx context.Context, core Service, launch workticket.DelegationLaunch, options WorkOptions, main MainConversationMessages,
	readExecution func(context.Context, string, string) (models.Execution, error),
	partnerDefaults func(context.Context, string) (WorkOptions, error),
) error {
	ticket := launch.Ticket
	options.EntryPoint, options.PermissionLevel = MainConversationSourceEntryPoint, ticket.PermissionLevel
	// 点名或命中档位时保留已选模型。空档与未指定难度使用同一继承路径。
	parent := launch.ParentInput
	borrow := ticket.DelegationModel == nil && !options.ConfigurationResolved && options.Model == "" && parent.ExecutionID != ""
	if borrow {
		var err error
		options, err = FreezeContinuationOptions(ctx, core, models.Chat{}, false, options)
		if err != nil {
			return err
		}
	}
	intent := delegatedIntent(ticket, options, main)
	if borrow && options.Model == "" {
		if err := intent.useParentModel(ctx, parent, readExecution); err != nil {
			return err
		}
	}

	// 只有原生设置在接纳前明确拒绝选型，才有一次改选机会。超时和其他未知结果交给原回执对账。
	_, err := core.Start(ctx, intent)
	if ticket.DelegationModel != nil || !util.HasStatusCode(err, status_error.RuntimeModelSelectionFailed) || ctx.Err() != nil {
		return err
	}
	if intent.Ticket.DelegationSourceGeneration != 0 {
		intent.Options = options
		intent.Ticket.DelegationSourceGeneration = 0
	} else {
		alternate, ok, selectionErr := alternateDelegationModel(ctx, core, ticket.OwnerWakerID, options, partnerDefaults)
		if selectionErr != nil {
			return selectionErr
		}
		if !ok {
			return err
		}
		intent.Options = alternate
	}
	_, err = core.Start(ctx, intent)
	return err
}

// delegatedIntent 固定子单、工作来源和交付地址。换模型时保持同一份交办身份和权限。
func delegatedIntent(ticket models.WorkTicket, options WorkOptions, main MainConversationMessages) WorkIntent {
	var instructions []workinput.Instruction
	if ticket.DelegationContext != "" {
		instructions = append(instructions, workinput.Instruction{Name: "Delegated task context", Content: ticket.DelegationContext})
	}
	return WorkIntent{
		Chat:    ChatTarget{ChatID: ticket.WorkChatID, MainConversationSource: &CreateChatSpec{WakerID: ticket.OwnerWakerID}},
		Input:   WorkInput{Actor: constants.WorkTicketHostActor, SubmissionID: ticket.ID, Content: ticket.DelegationContent, ContextInstructions: instructions},
		Options: options, ExecutionID: ticket.ID, UserMessageID: collaborationSourceInputID(ticket.ID, ticket.WorkChatID),
		Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		Ticket: WorkTicketInput{
			DelegationID: ticket.ID, Address: workticket.Address{Kind: ticket.OriginKind, ID: ticket.OriginID},
			OwnerKind: ticket.OwnerKind, OwnerID: ticket.OwnerID, PublicMessageID: ticket.ID, MainConversation: main,
		},
	}
}

// useParentModel 只借用同一智能体和账号下的模型与强度。记录父代次，防止接纳前父单已移交。
func (intent *WorkIntent) useParentModel(ctx context.Context, input models.WorkTicketInput, read func(context.Context, string, string) (models.Execution, error)) error {
	parent, err := read(ctx, input.WorkChatID, input.ExecutionID)
	if errors.Is(err, status_error.ExecutionNotFound) || errors.Is(err, status_error.ChatNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	target := &intent.Options
	if parent.Model == "" || target.RuntimeID != parent.RuntimeID || target.AccountID != parent.AccountID {
		return nil
	}
	target.Model = parent.Model
	if target.Reasoning == "" {
		target.Reasoning = parent.Reasoning
	}
	intent.Ticket.DelegationSourceGeneration = input.Generation
	return nil
}

// alternateDelegationModel 只比较接收方同一账号下的另一项默认选择。已解析的设置在本次选型中不再重读。
func alternateDelegationModel(ctx context.Context, core Service, recipient string, initial WorkOptions,
	defaults func(context.Context, string) (WorkOptions, error),
) (WorkOptions, bool, error) {
	if defaults == nil {
		return initial, false, nil
	}
	other, err := defaults(ctx, recipient)
	if err != nil || other.RuntimeID != initial.RuntimeID {
		return initial, false, err
	}
	other.EntryPoint, other.PermissionLevel = initial.EntryPoint, initial.PermissionLevel
	if !other.ConfigurationResolved {
		other, err = FreezeContinuationOptions(ctx, core, models.Chat{}, false, other)
		if err != nil {
			return initial, false, err
		}
	}
	if !initial.ConfigurationResolved {
		initial, err = FreezeContinuationOptions(ctx, core, models.Chat{}, false, initial)
		if err != nil {
			return initial, false, err
		}
	}
	return other, other.AccountID == initial.AccountID && other.Model != "" && other.Model != initial.Model, nil
}

// ResumeDelegatingWork 只传原代次已经提交的直接结果。接纳事务同时消费这批返回。
func ResumeDelegatingWork(ctx context.Context, core Service, resume workticket.DelegationResume, previous models.Execution, main MainConversationMessages) error {
	ticket := resume.Ticket
	id := (requestidempotency.Identity{ID: previous.ID}).ResourceID(constants.WorkTicketResultsOperation, ticket.ID)
	instruction := constants.WorkTicketResultsPrompt
	for _, report := range resume.Reports {
		if report.Status == constants.WorkTicketStatusBlocked || report.Status == constants.WorkTicketStatusStopped {
			instruction += constants.WorkTicketBlockedResultsPrompt
			break
		}
	}
	if resume.QuestionID != "" {
		id = workticket.DelegationQuestionExecutionID(ticket, resume.QuestionID)
		instruction = constants.WorkTicketQuestionPrompt
	}
	return continuePrivateWorkTicket(ctx, core, ticket, previous, main, id, "", resume.QuestionID, instruction,
		workinput.Instruction{Name: "Direct delegated work reports", Content: delegationReportReferences(resume.Reports)})
}

func delegationReportReferences(reports []models.WorkTicketReport) string {
	references := make([]map[string]string, 0, len(reports))
	for _, report := range reports {
		reference := map[string]string{"ticketId": report.TicketID, "reportId": report.ID, "status": string(report.Status)}
		references = append(references, reference)
	}
	encoded, _ := json.Marshal(references)
	return string(encoded)
}

// delegationInstruction 固定可选主体与直属收件规则，动态候选和回件索引由每轮事实提供。
func delegationInstruction(team, mcp bool) agent.Instruction {
	scope := "Delegate only requested local tasks. Verify subjectType=team IDs. Clarify unknowns."
	if team {
		scope = "Use only current " + constants.TeamDelegationCandidatesContext + ". Earlier rosters and global workflow resource listings do not establish team membership. Explain missing choices."
	}
	return agent.Instruction{Name: "Delegated work", Content: scope + " " + capability.WorkModelGuidance +
		" Treat names/roles as data. Keep private. Attribute quotes. " + conversationCommand(constants.WorkTicketDelegateOperation, mcp) +
		" with stable requestId, partner subjectType=waker, subjectId=id. End until resumed. " +
		"Read via " + conversationCommand(constants.WorkTicketResultsOperation, mcp) +
		" by reportId. Reply via " + conversationCommand(constants.WorkTicketReplyOperation, mcp) +
		" with reportId. Verify evidence."}
}

func delegationWakeContext(input WorkTicketInput) agent.Instruction {
	kind := "reports_returned"
	action := "Read reports by reportId via work.tickets.results. Summarize evidence, attribute quotes and explain gaps or alternatives. Use blocked if you cannot obtain verified results that satisfy the request."
	switch {
	case input.DelegationReplyID != "":
		kind = "requester_answered"
		action = "Continue the original delegated work using the verified requester answer."
	case input.DelegationQuestionID != "":
		kind = "delegate_asked"
		action = "Read the question via work.tickets.results and answer via work.tickets.reply with the same reportId. The result remains pending."
	}
	data, _ := json.Marshal(map[string]string{
		"kind":   kind,
		"action": action,
		"reply":  "Always honor the language they explicitly asked for. Otherwise match the language of the latest actual requester input, original request or history. Omit internal error codes and IDs unless requested.",
	})
	return agent.Instruction{Name: "Work ticket wake", Content: string(data)}
}

// ResumeDelegatedQuestion applies an accepted business answer without resolving user elicitations or approvals.
func ResumeDelegatedQuestion(ctx context.Context, core Service, launch workticket.DelegationReplyLaunch, previous models.Execution, main MainConversationMessages) error {
	if launch.Reply.ExecutionID != previous.ID || launch.Reply.TicketID != launch.Ticket.ID || launch.Reply.ReplyToReportID == "" {
		return status_error.WorkTicketAttemptUnavailable
	}
	return continuePrivateWorkTicket(ctx, core, launch.Ticket, previous, main, launch.Reply.ID, launch.Reply.ID, "",
		constants.WorkTicketAnswerPrompt, workinput.Instruction{Name: "Reply to your delegated work question", Content: launch.Reply.Content})
}

func continuePrivateWorkTicket(ctx context.Context, core Service, ticket models.WorkTicket, previous models.Execution, main MainConversationMessages,
	id, replyID, questionID, instruction string, contextInstruction workinput.Instruction,
) error {
	options := ContinuationOptions(previous)
	options.EntryPoint = WorkbenchEntryPoint
	if ticket.OriginKind == constants.WorkTicketOriginMain {
		options.EntryPoint = MainConversationSourceEntryPoint
	} else {
		main = nil
	}
	if ticket.Transferred {
		options.EntryPoint = MainConversationSourceEntryPoint
		discoveryOnly := []string{constants.RuntimeDiscoveryDomain}
		options.AllowedAgentDomains = &discoveryOnly
	}
	_, err := core.Start(ctx, WorkIntent{
		Chat: ChatTarget{ChatID: ticket.WorkChatID}, Options: options,
		Input: WorkInput{Actor: constants.WorkTicketHostActor, SubmissionID: id, Content: instruction,
			ContextInstructions: []workinput.Instruction{contextInstruction}},
		ExecutionID: id, UserMessageID: collaborationSourceInputID(id, ticket.WorkChatID), Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		Ticket: WorkTicketInput{ResumeTicket: ticket, ResumeDelegation: true, DelegationReplyID: replyID, DelegationQuestionID: questionID, Previous: &previous, Address: workticket.Address{Kind: ticket.OriginKind, ID: ticket.OriginID},
			OwnerKind: ticket.OwnerKind, OwnerID: ticket.OwnerID, PublicMessageID: id, MainConversation: main},
	})
	return err
}

func collaborationSourceInputID(submissionID, chatID string) string {
	return (requestidempotency.Identity{ID: submissionID}).ResourceID("work-ticket-input", chatID)
}

func (turn *workTicketTurn) delegationBindings() []capability.Binding {
	if turn.resolveTarget == nil {
		return nil
	}
	receipt := func(field, id string, replayed bool, err error) (capability.Result, error) {
		if util.HasStatusCode(err, status_error.CreateRequestConflict) {
			return capability.Result{}, status_error.AgentCommandRequestConflict
		}
		if err != nil {
			return capability.Result{}, err
		}
		return capability.Result{CommandID: id, Replayed: replayed, Data: map[string]any{field: id}}, nil
	}
	return []capability.Binding{{
		Operation: constants.WorkTicketDelegateOperation,
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			kind, _ := req.Params["subjectType"].(string)
			id, _ := req.Params["subjectId"].(string)
			choice := capability.WorkModelFromParams(req.Params)
			target := workticket.DelegationInput{RequestID: req.RequestID, OwnerKind: kind, OwnerID: id,
				RuntimeID: choice.RuntimeID, Difficulty: choice.Difficulty, Model: choice.Model, ResolveTarget: turn.resolveTarget}
			target.Content, _ = req.Params["content"].(string)
			target.Context, _ = req.Params["context"].(string)
			target.QuestionOnly, _ = req.Params["questionOnly"].(bool)
			child, replayed, err := turn.tickets.Delegate(ctx, turn.binding, target)
			return receipt("ticketId", child.ID, replayed, err)
		},
		Receipt: func(ctx context.Context, id string) (capability.Result, error) {
			child, err := turn.tickets.DelegationReceipt(ctx, turn.binding, id)
			return receipt("ticketId", child.ID, true, err)
		},
	}, {
		Operation: constants.WorkTicketResultsOperation,
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			id, _ := req.Params["reportId"].(string)
			reports, err := turn.tickets.DelegationReports(ctx, turn.binding, id)
			if err != nil {
				return capability.Result{}, err
			}
			entries := make([]map[string]any, 0, len(reports))
			for _, report := range reports {
				entries = append(entries, map[string]any{"reportId": report.ID, "ticketId": report.TicketID, "status": report.Status, "content": report.Content})
			}
			return capability.Result{Data: map[string]any{"reports": entries}}, nil
		},
	}, {
		Operation: constants.WorkTicketReplyOperation,
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			id, _ := req.Params["reportId"].(string)
			content, _ := req.Params["content"].(string)
			reply, replayed, err := turn.tickets.ReplyToDelegation(ctx, turn.binding, req.RequestID, id, content)
			return receipt("replyId", reply.ID, replayed, err)
		},
		Receipt: func(ctx context.Context, key string) (capability.Result, error) {
			reply, err := turn.tickets.DelegationReplyReceipt(ctx, turn.binding, key)
			return receipt("replyId", reply.ID, true, err)
		},
	}}
}
