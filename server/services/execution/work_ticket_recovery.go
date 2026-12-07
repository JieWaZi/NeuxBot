package execution

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"unicode"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
)

func recoverWorkTicketSource(ctx context.Context, storageRoot string, journal chatservice.Journal, threads *agent.ThreadLifecycle,
	tickets *workticket.Service, main MainConversationMessages, source models.Chat, input eventlog.ExecutionCreatedData,
) (*eventlog.ExecutionFinishedData, bool, error) {
	if tickets == nil {
		return nil, false, nil
	}
	binding, found, err := tickets.RecoveryBinding(ctx, source.ID, source.ActiveExecutionID)
	if err != nil || binding.ExecutionID == "" {
		return nil, found, err
	}
	if binding.Ticket.OriginKind == constants.WorkTicketOriginChat {
		turn := workTicketTurn{tickets: tickets, main: main, journal: journal, binding: binding, storageRoot: storageRoot, recoveringSource: true}
		err := tickets.RecoverOrdinaryExecutionReports(ctx, binding.ExecutionID, journal.ReadExecutionRecords,
			func(ctx context.Context, ticket models.WorkTicket, report models.WorkTicketReport) (string, error) {
				return turn.deliverOrdinary(ctx, ticket, report.ID, report.Content)
			})
		if err != nil {
			if workTicketDeliveryTargetUnavailable(err) {
				finished := conversationReplyDeliveryFailure()
				return &finished, true, nil
			}
			return nil, true, err
		}
	}
	finished, err := prepareRecoveredTicketExecution(ctx, storageRoot, journal, threads, tickets, main, binding, input.AutomaticRunID, true)
	if util.HasStatusCode(err, status_error.ChatLogNativeOutcomePending) {
		return nil, true, nil
	}
	return finished, true, err
}

// RecoverOrdinaryWorkTicketReports 对账已经接纳的待投回件，不重放原生执行。
func RecoverOrdinaryWorkTicketReports(ctx context.Context, storageRoot string, journal chatservice.Journal, tickets *workticket.Service) error {
	return tickets.RecoverOrdinaryReports(ctx, journal.ReadExecutionRecords,
		func(ctx context.Context, ticket models.WorkTicket, report models.WorkTicketReport) (string, error) {
			target, err := tickets.OrdinaryReportTarget(ctx, report.ExecutionID)
			if err != nil {
				return "", err
			}
			release, err := chatstorage.AcquireReferences(storageRoot, target.WorkChatID)
			if err != nil {
				return "", err
			}
			defer release()
			return deliverOrdinaryWorkReport(ctx, journal, target, ticket, report.ExecutionID, report.ID, report.Content)
		})
}

// ReconcileInactiveWorkTicketTurns 修复已离开执行注册表、但尚未写完工单终态的回合。
func ReconcileInactiveWorkTicketTurns(ctx context.Context, storageRoot string, journal chatservice.Journal,
	threads *agent.ThreadLifecycle, tickets *workticket.Service, main MainConversationMessages, core Service,
) error {
	return tickets.RecoverUnfinishedInputs(ctx, func(ctx context.Context, binding workticket.Binding) error {
		if core.IsExecutionActive(binding.WorkChatID, binding.ExecutionID) {
			return nil
		}
		if pendingExecutionRecovery(journal, binding.WorkChatID, binding.ExecutionID) {
			// Chat 恢复仍拥有原执行。重试其工单收尾，避免用提前中断覆盖可交付结果。
			return status_error.CreateRequestInProgress
		}
		turn := workTicketTurn{tickets: tickets, main: main, binding: binding, journal: journal, storageRoot: storageRoot}
		execution, err := journal.ReadExecution(ctx, binding.WorkChatID, binding.ExecutionID)
		if err != nil {
			if util.HasStatusCode(err, status_error.ChatNotFound) || util.HasStatusCode(err, status_error.ExecutionNotFound) ||
				util.HasStatusCode(err, status_error.ChatLogCorrupted) || util.HasStatusCode(err, status_error.ChatLogIndexCorrupted) {
				return turn.finishWorkTicketTurn(ctx, eventlog.ExecutionFinishedData{
					Status: constants.ExecutionStatusFailed, ErrorCode: util.ErrorCode(err, status_error.ReadingExecutionInterrupted.Key()),
					ErrorMessage: "The work record is unavailable. The result could not be verified.", ErrorMessageSource: constants.ErrorMessageSourcePublic,
				})
			}
			return err
		}
		if execution.ID != binding.ExecutionID || execution.ChatID != binding.WorkChatID {
			return status_error.ChatLogCorrupted
		}
		if workTicketTerminal(execution.Status) {
			return turn.finishWorkTicketTurn(ctx, recoveredWorkTicketFailure(journal, execution))
		}
		if threads != nil {
			err := recoverTicketExecution(ctx, storageRoot, journal, threads, tickets, main, binding)
			if err != nil && !util.HasStatusCode(err, status_error.ChatLogNativeOutcomePending) {
				return err
			}
			execution, err = journal.ReadExecution(ctx, binding.WorkChatID, binding.ExecutionID)
			if err != nil || workTicketTerminal(execution.Status) {
				return err
			}
		}
		// 原执行已没有进程内所有者，仍须保存宿主中断，不能凭不完整的原生记录重发。
		finished := eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusFailed,
			ErrorCode: status_error.ReadingExecutionInterrupted.Key(), ErrorMessageSource: constants.ErrorMessageSourceLocalized}
		terminal, err := journal.CommitTerminal(ctx, chatservice.TerminalFact{Execution: execution,
			Type: constants.ChatEventTypeExecutionFailed, Status: finished.Status, ErrorCode: finished.ErrorCode, Data: marshalData(finished)})
		if err != nil {
			return err
		}
		defer journal.PublishTerminal(terminal)
		return turn.finishWorkTicketTurn(ctx, finished)
	})
}

func recoverTicketExecution(ctx context.Context, storageRoot string, journal chatservice.Journal, threads *agent.ThreadLifecycle, tickets *workticket.Service,
	main MainConversationMessages, binding workticket.Binding,
) error {
	execution, err := journal.ReadExecution(ctx, binding.WorkChatID, binding.ExecutionID)
	if err != nil {
		return err
	}
	if execution.ID != binding.ExecutionID || execution.ChatID != binding.WorkChatID {
		return status_error.ChatLogCorrupted
	}
	if workTicketTerminal(execution.Status) {
		turn := workTicketTurn{tickets: tickets, main: main, binding: binding, journal: journal, storageRoot: storageRoot}
		return turn.finishWorkTicketTurn(ctx, recoveredWorkTicketFailure(journal, execution))
	}
	ctx, publish := events.HoldCommitEvents(ctx)
	defer publish()
	finished, err := prepareRecoveredTicketExecution(ctx, storageRoot, journal, threads, tickets, main, binding, execution.AutomaticRunID, false)
	if err != nil || finished == nil {
		return err
	}
	eventType := constants.ChatEventTypeExecutionCompleted
	if finished.Status == constants.ExecutionStatusFailed {
		eventType = constants.ChatEventTypeExecutionFailed
	}
	terminal, err := journal.CommitTerminal(ctx, chatservice.TerminalFact{Execution: execution,
		Type: eventType, Status: finished.Status, ErrorCode: finished.ErrorCode, Data: marshalData(finished)})
	if err != nil {
		return err
	}
	turn := workTicketTurn{tickets: tickets, main: main, binding: binding, journal: journal, storageRoot: storageRoot}
	err = turn.finishWorkTicketTurn(ctx, *finished)
	journal.PublishTerminal(terminal)
	return err
}

func prepareRecoveredTicketExecution(ctx context.Context, storageRoot string, journal chatservice.Journal, threads *agent.ThreadLifecycle,
	tickets *workticket.Service, main MainConversationMessages, binding workticket.Binding, automaticRunID string, recoveringSource bool,
) (*eventlog.ExecutionFinishedData, error) {
	ticket := binding.Ticket
	if ticket.CurrentExecutionID != binding.ExecutionID ||
		ticket.Generation != binding.Generation || ticket.Status == constants.WorkTicketStatusStopped {
		return nil, nil
	}
	completed, answer, err := threads.RecoverCompletedAnswer(ctx, binding.WorkChatID, binding.ExecutionID)
	if err != nil || !completed {
		return nil, err
	}
	event, err := tickets.EventDeliveryForExecution(ctx, binding.ExecutionID)
	if err != nil {
		return nil, err
	}
	if event != nil {
		if err := tickets.MarkEventInputRead(ctx, binding.ExecutionID); err != nil {
			return nil, err
		}
	}
	finished := eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted}
	if automaticRunID == "" && (ticket.OriginKind == constants.WorkTicketOriginMain || ticket.Transferred) {
		turn := workTicketTurn{tickets: tickets, main: main, binding: binding, journal: journal, storageRoot: storageRoot, event: event, recoveringSource: recoveringSource}
		deliver := turn.publishMainReport
		if ticket.OriginKind == constants.WorkTicketOriginChat {
			deliver = turn.deliverOrdinary
		}
		err := tickets.ReportNativeFinal(ctx, binding, func(context.Context) (string, error) {
			return answer, nil
		}, deliver)
		if err != nil {
			if !errors.Is(err, status_error.ConversationReplyDeliveryFailed) && !workTicketDeliveryTargetUnavailable(err) {
				return nil, err
			}
			finished = conversationReplyDeliveryFailure()
		}
	}
	return &finished, nil
}

func workTicketDeliveryTargetUnavailable(err error) bool {
	return util.HasStatusCode(err, status_error.ChatNotFound) ||
		util.HasStatusCode(err, status_error.ExecutionNotFound) ||
		util.HasStatusCode(err, status_error.ChatMessageNotFound) ||
		util.HasStatusCode(err, status_error.ChatReplyTargetUnavailable)
}

func (turn *workTicketTurn) finishWorkTicketTurn(ctx context.Context, finished eventlog.ExecutionFinishedData) error {
	ticket := turn.binding.Ticket
	publish := turn.deliverOrdinary
	canPublish := ticket.OriginKind == constants.WorkTicketOriginChat && (!ticket.Transferred || turn.storageRoot != "")
	if ticket.OriginKind == constants.WorkTicketOriginMain && turn.main != nil {
		publish, canPublish = turn.publishMainReport, true
	}
	if finished.Status != constants.ExecutionStatusCompleted && ticket.ParentTicketID == "" && canPublish {
		content := turn.delegationFailureMessage(ctx)
		if err := turn.tickets.ReportFailedDelegationWake(ctx, turn.binding, content,
			func(ctx context.Context, ticket models.WorkTicket, report models.WorkTicketReport) (string, error) {
				return publish(ctx, ticket, report.ID, report.Content)
			}); err != nil {
			return err
		}
	}
	return turn.tickets.FinishTurnWithFailure(ctx, turn.binding, finished, workTicketFailureReason(finished))
}

// SettleRejectedDelegationWake 把确认未启动的父续跑阻碍交回原会话。
func SettleRejectedDelegationWake(ctx context.Context, tickets *workticket.Service, resume workticket.DelegationResume,
	cause error, storageRoot string, journal chatservice.Journal, main MainConversationMessages) (bool, error) {
	turn := workTicketTurn{tickets: tickets, binding: workticket.Binding{Ticket: resume.Ticket}, storageRoot: storageRoot, journal: journal, main: main}
	content := turn.delegationFailureMessage(ctx)
	return tickets.BlockRejectedDelegationWake(ctx, resume, cause, content,
		func(ctx context.Context, binding workticket.Binding, report models.WorkTicketReport) (string, error) {
			turn.binding = binding
			if binding.Ticket.OriginKind == constants.WorkTicketOriginMain {
				return turn.publishMainReport(ctx, binding.Ticket, report.ID, report.Content)
			}
			return turn.deliverOrdinary(ctx, binding.Ticket, report.ID, report.Content)
		})
}

func (turn *workTicketTurn) delegationFailureMessage(ctx context.Context) string {
	const fallback = "I couldn't continue after the delegated work came back. I don't have a complete result to share."
	if turn.journal == nil {
		return fallback
	}
	ticket := turn.binding.Ticket
	id, err := turn.tickets.OriginalSourceMessage(ctx, ticket)
	if err != nil || id == "" {
		return fallback
	}
	message, err := turn.journal.ReadWorkTicketReplyTarget(ctx, ticket.WorkChatID, id, ticket.OriginKind == constants.WorkTicketOriginMain)
	if err == nil && strings.ContainsFunc(message.Text, func(r rune) bool { return unicode.Is(unicode.Han, r) }) {
		return "委派回件后，我没能继续完成这项工作，目前没有完整结果可以交付。"
	}
	return fallback
}

func recoveredWorkTicketFailure(journal chatservice.Journal, execution models.Execution) eventlog.ExecutionFinishedData {
	finished := eventlog.ExecutionFinishedData{Status: execution.Status, ErrorCode: execution.ErrorCode,
		ErrorMessage: execution.ErrorMessage, ErrorMessageSource: execution.ErrorMessageSource}
	if finished.Status != constants.ExecutionStatusFailed {
		return finished
	}
	if records, err := journal.ReadExecutionRecords(execution.ChatID, execution.ID); err == nil {
		for index := len(records) - 1; index >= 0; index-- {
			record := records[index]
			if record.Type == constants.ChatEventTypeExecutionFailed {
				var terminal eventlog.ExecutionFinishedData
				if json.Unmarshal(record.Data, &terminal) == nil {
					finished = terminal
				}
				break
			}
		}
	}
	return finished
}

func workTicketFailureReason(finished eventlog.ExecutionFinishedData) string {
	if finished.Status != constants.ExecutionStatusFailed {
		return ""
	}
	// 专用分类比技术错误详情更便于交办方判断，也避免原生错误携带私有信息。
	switch {
	case finished.ErrorCode == status_error.ReadingExecutionInterrupted.Key():
		return "The delegated execution was interrupted. The result could not be verified."
	case finished.ErrorCode == status_error.ConversationReplyDeliveryFailed.Key():
		return "The delegated execution finished, but its result could not be delivered."
	case finished.FailureCode == constants.RuntimeFailureCodeModelUnavailable || finished.ErrorCode == status_error.RuntimeModelSelectionFailed.Key():
		return "The selected model was unavailable to the receiving agent."
	case finished.FailureCode == constants.RuntimeFailureCodeAuthRequired || finished.ErrorCode == status_error.RuntimeAuthRequired.Key():
		return "The receiving agent needs a valid account sign-in."
	case finished.FailureCode == constants.RuntimeFailureCodeQuotaExhausted || finished.ErrorCode == status_error.RuntimeQuotaExhausted.Key():
		return "The receiving agent's model quota was exhausted."
	case finished.FailureCode == constants.RuntimeFailureCodeRateLimited || finished.ErrorCode == status_error.RuntimeRateLimited.Key():
		return "The receiving agent reached its request rate limit."
	case finished.FailureCode == constants.RuntimeFailureCodeRuntimeUnavailable || finished.ErrorCode == status_error.RuntimeUnavailable.Key():
		return "The receiving agent's runtime was unavailable."
	case finished.FailureCode == constants.RuntimeFailureCodePlanUpgradeRequired:
		return "The selected model is outside the receiving account's current plan."
	case finished.FailureCode == constants.RuntimeFailureCodeContextTooLarge || finished.ErrorCode == status_error.RuntimeContextTooLarge.Key():
		return "The work exceeded the selected model's context limit."
	case finished.ErrorCode == status_error.RuntimeSessionPreparationTimeout.Key():
		return "The receiving agent timed out while preparing its conversation. The work was not submitted to the agent."
	case finished.FailureCode == constants.RuntimeFailureCodeRequestTimeout || finished.FailureCode == constants.RuntimeFailureCodeInactivityTimeout || finished.ErrorCode == status_error.OperationTimeout.Key() || finished.ErrorCode == status_error.RuntimeResponseTimeout.Key():
		return "The receiving agent timed out before returning a result."
	case finished.FailureCode == constants.RuntimeFailureCodeNetworkError || finished.ErrorCode == status_error.RuntimeNetworkError.Key():
		return "The connection to the receiving agent's model service was interrupted."
	case finished.FailureCode == constants.RuntimeFailureCodeUpstreamUnavailable || finished.ErrorCode == status_error.RuntimeUpstreamUnavailable.Key():
		return "The receiving agent's model service was temporarily unavailable."
	case finished.ErrorMessageSource == constants.ErrorMessageSourcePublic:
		return strings.TrimSpace(finished.ErrorMessage)
	default:
		return ""
	}
}

func workTicketTerminal(status constants.ExecutionStatus) bool {
	return status == constants.ExecutionStatusCompleted || status == constants.ExecutionStatusFailed || status == constants.ExecutionStatusCanceled
}
