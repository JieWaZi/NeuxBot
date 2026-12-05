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

// DelegationTargetResolver 只接收主体和同一能力提交派生的子单标识。
type DelegationTargetResolver func(ctx context.Context, ticketID, kind, subjectID, difficulty string) (workticket.DelegationInput, error)

// StartDelegatedWork 以子单身份在目标自己的受管工作来源派发，重投复用原接纳。
func StartDelegatedWork(ctx context.Context, core Service, launch workticket.DelegationLaunch, options WorkOptions, main MainConversationMessages,
	readExecution func(context.Context, string, string) (models.Execution, error),
	partnerDefaults func(context.Context, string) (WorkOptions, error),
) error {
	ticket := launch.Ticket
	options.EntryPoint, options.PermissionLevel = MainConversationSourceEntryPoint, ticket.PermissionLevel
	var originalOptions WorkOptions
	var sourceGeneration int64
	if ticket.DelegationDifficulty == "" && !options.ConfigurationResolved && options.Model == "" && launch.ParentInput.ExecutionID != "" {
		var err error
		options, err = FreezeContinuationOptions(ctx, core, models.Chat{}, false, options)
		if err != nil {
			return err
		}
		if options.Model == "" {
			originalOptions = options
			parent, err := readExecution(ctx, launch.ParentInput.WorkChatID, launch.ParentInput.ExecutionID)
			if err != nil && !errors.Is(err, status_error.ExecutionNotFound) && !errors.Is(err, status_error.ChatNotFound) {
				return err
			}
			// 子单继续使用自己的账号、工作范围及权限。缺少模型时只复用相同配置下的父模型。
			if err == nil && parent.Model != "" && options.RuntimeID == parent.RuntimeID && options.AccountID == parent.AccountID {
				options.Model = parent.Model
				sourceGeneration = launch.ParentInput.Generation
				if options.Reasoning == "" {
					options.Reasoning = parent.Reasoning
				}
			}
		}
	}
	var instructions []workinput.Instruction
	if ticket.DelegationContext != "" {
		instructions = append(instructions, workinput.Instruction{Name: "Delegated task context", Content: ticket.DelegationContext})
	}
	intent := WorkIntent{
		Chat:    ChatTarget{ChatID: ticket.WorkChatID, MainConversationSource: &CreateChatSpec{WakerID: ticket.OwnerWakerID}},
		Input:   WorkInput{Actor: constants.WorkTicketHostActor, SubmissionID: ticket.ID, Content: ticket.DelegationContent, ContextInstructions: instructions},
		Options: options, ExecutionID: ticket.ID, UserMessageID: collaborationSourceInputID(ticket.ID, ticket.WorkChatID), Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		Ticket: WorkTicketInput{DelegationID: ticket.ID, DelegationSourceGeneration: sourceGeneration, Address: workticket.Address{Kind: ticket.OriginKind, ID: ticket.OriginID},
			OwnerKind: ticket.OwnerKind, OwnerID: ticket.OwnerID, PublicMessageID: ticket.ID, MainConversation: main},
	}
	_, err := core.Start(ctx, intent)
	if ticket.DelegationDifficulty != "" || !util.HasStatusCode(err, status_error.RuntimeModelSelectionFailed) || ctx.Err() != nil {
		return err
	}
	// Start prepares the native settings before accepting this intent. A refusal there
	// cannot have submitted input. Keep the same work identity for one alternate selection.
	if sourceGeneration != 0 {
		intent.Options = originalOptions
		intent.Ticket.DelegationSourceGeneration = 0
	} else {
		if partnerDefaults == nil {
			return err
		}
		fallback, fallbackErr := partnerDefaults(ctx, ticket.OwnerWakerID)
		if fallbackErr != nil {
			return fallbackErr
		}
		fallback.EntryPoint, fallback.PermissionLevel = options.EntryPoint, options.PermissionLevel
		fallback, fallbackErr = FreezeContinuationOptions(ctx, core, models.Chat{}, false, fallback)
		if fallbackErr != nil {
			return fallbackErr
		}
		initial, fallbackErr := FreezeContinuationOptions(ctx, core, models.Chat{}, false, options)
		if fallbackErr != nil {
			return fallbackErr
		}
		if fallback.RuntimeID != initial.RuntimeID || fallback.AccountID != initial.AccountID || fallback.Model == "" || fallback.Model == initial.Model {
			return err
		}
		intent.Options = fallback
	}
	_, err = core.Start(ctx, intent)
	return err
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

func delegationWakeContext(input WorkTicketInput) agent.Instruction {
	kind := "reports_returned"
	action := "Read the full text of each relevant report in Direct delegated work reports using work.tickets.results with its reportId, then continue the original request. Deliver the user-facing result in your own voice through your ticket. Attribute another partner's words to that partner when quoting them. If delegated work failed, explain the known cause, which results remain unavailable, and what can still be done with verified results. Use blocked if you cannot obtain verified results that satisfy the request."
	switch {
	case input.DelegationReplyID != "":
		kind = "requester_answered"
		action = "Continue the original delegated work using the verified requester answer."
	case input.DelegationQuestionID != "":
		kind = "delegate_asked"
		action = "Read the question using work.tickets.results with its reportId from Direct delegated work reports. Answer it with work.tickets.reply using the same reportId. The original work still awaits the delegated result."
	}
	data, _ := json.Marshal(map[string]string{
		"kind":   kind,
		"action": action,
		"reply":  "For a requester-facing reply, honor the language they explicitly asked for. Otherwise match the language of the latest actual requester input supplied in context, or use the original request or conversation history. Describe the work and known cause in user-facing terms. Omit internal error codes, ticket IDs and report IDs unless requested.",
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
	options := WorkOptions{EntryPoint: WorkbenchEntryPoint, RuntimeID: previous.RuntimeID, AccountID: previous.AccountID,
		Model: previous.Model, Reasoning: previous.Reasoning, Fast: previous.Fast, ContextWindow: previous.ContextWindow,
		ConfigurationResolved: true, PermissionLevel: previous.PermissionLevel, WorkspaceReadOnly: previous.WorkspaceReadOnly}
	if ticket.OriginKind == constants.WorkTicketOriginMain {
		options.EntryPoint = MainConversationSourceEntryPoint
	} else {
		main = nil
	}
	if ticket.Transferred {
		options.EntryPoint = MainConversationSourceEntryPoint
		noInheritedCapabilities := []string{}
		options.AllowedAgentDomains = &noInheritedCapabilities
	}
	_, err := core.Start(ctx, WorkIntent{
		Chat: ChatTarget{ChatID: ticket.WorkChatID}, Options: options,
		Input: WorkInput{Actor: constants.WorkTicketHostActor, SubmissionID: id, Content: instruction,
			ContextInstructions: []workinput.Instruction{contextInstruction}},
		ExecutionID: id, UserMessageID: collaborationSourceInputID(id, ticket.WorkChatID), Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		Ticket: WorkTicketInput{ResumeTicket: ticket, ResumeDelegation: true, DelegationReplyID: replyID, DelegationQuestionID: questionID, DelegationPreviousInputID: previous.UserMessageID, Address: workticket.Address{Kind: ticket.OriginKind, ID: ticket.OriginID},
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
	receipt := func(child models.WorkTicket) capability.Result {
		return capability.Result{CommandID: child.ID, Data: map[string]any{"ticketId": child.ID}}
	}
	return []capability.Binding{{
		Operation: constants.WorkTicketDelegateOperation,
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			kind, _ := req.Params["subjectType"].(string)
			id, _ := req.Params["subjectId"].(string)
			difficulty, _ := req.Params["difficulty"].(string)
			target := workticket.DelegationInput{RequestID: req.RequestID, OwnerKind: kind, OwnerID: id, Difficulty: difficulty, ResolveTarget: func(tx context.Context) (workticket.DelegationInput, error) {
				return turn.resolveTarget(tx, workticket.DelegationID(turn.binding, req.RequestID), kind, id, difficulty)
			}}
			target.Content, _ = req.Params["content"].(string)
			target.Context, _ = req.Params["context"].(string)
			target.QuestionOnly, _ = req.Params["questionOnly"].(bool)
			child, err := turn.tickets.Delegate(ctx, turn.binding, target)
			if err != nil {
				return capability.Result{}, err
			}
			if turn.wake != nil {
				turn.wake()
			}
			return receipt(child), nil
		},
		Receipt: func(ctx context.Context, id string) (capability.Result, error) {
			child, err := turn.tickets.DelegationReceipt(ctx, turn.binding, id)
			if err != nil {
				return capability.Result{}, err
			}
			result := receipt(child)
			result.Replayed = true
			return result, nil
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
			reply, err := turn.tickets.ReplyToDelegation(ctx, turn.binding, req.RequestID, id, content)
			if err != nil {
				return capability.Result{}, err
			}
			if turn.wake != nil {
				turn.wake()
			}
			return capability.Result{CommandID: reply.ID, Data: map[string]any{"replyId": reply.ID}}, nil
		},
		Receipt: func(ctx context.Context, key string) (capability.Result, error) {
			reply, err := turn.tickets.DelegationReplyReceipt(ctx, turn.binding, key)
			if err != nil {
				return capability.Result{}, err
			}
			return capability.Result{CommandID: reply.ID, Replayed: true, Data: map[string]any{"replyId": reply.ID}}, nil
		},
	}}
}
