package workticket

import (
	"context"
	"errors"
	"sort"
	"strconv"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// DelegationResume 固定父单可启动的下一次尝试及收件。
type DelegationResume struct {
	// Ticket 是直接接收这些结果的父单。
	Ticket models.WorkTicket
	// Reports 仅包含本批直接子单已经收到的结果。
	Reports []models.WorkTicketReport
	// QuestionID 发起本次续办的直接子单等待报告，空值表示该批已结案。
	QuestionID string
}

// ReadyDelegationParents 逐页读取父单的待对账预留、待答问题或已结案回件。
func (s *Service) ReadyDelegationParents(ctx context.Context, after string, limit int) ([]DelegationResume, error) {
	if limit < 1 || limit > 100 {
		return nil, status_error.BadRequest
	}
	var ready []DelegationResume
	var failures error
	for len(ready) < limit {
		rows, err := s.store.WaitingDelegationParentIDs(ctx, after, limit-len(ready))
		if err != nil || len(rows) == 0 {
			return ready, errors.Join(failures, err)
		}
		for _, id := range rows {
			after = id
			var resume DelegationResume
			err := s.tx.Transaction(ctx, func(tx context.Context) error {
				resume = DelegationResume{}
				current, err := s.store.Ticket(tx, id)
				if err != nil {
					return err
				}
				if !current.AwaitingDelegationReturns {
					return nil
				}
				if current.PendingExecutionID != "" {
					resume.Ticket = current // 即使子单已经变化，仍需对账原预留。
					return nil
				}
				input, err := s.store.Input(tx, current.CurrentExecutionID)
				if err != nil || input.TicketID != current.ID || input.Generation != current.Generation {
					return err
				}
				current, err = s.reconcileBlockedDelegatingParent(tx, current, input)
				if err != nil {
					return err
				}
				resume, err = s.delegationResume(tx, current, input)
				return err
			})
			if err != nil {
				failures = errors.Join(failures, err)
				continue
			}
			if resume.Ticket.ID != "" {
				ready = append(ready, resume)
			}
		}
	}
	return ready, failures
}

// reconcileBlockedDelegatingParent 恢复旧版已结束轮次遗留的父单等待标记。
func (s *Service) reconcileBlockedDelegatingParent(ctx context.Context, ticket models.WorkTicket, input models.WorkTicketInput) (models.WorkTicket, error) {
	if ticket.Status != constants.WorkTicketStatusBlocked || input.FinishedAt == nil {
		return ticket, nil
	}
	attempt, err := s.store.Attempt(ctx, ticket.ID, ticket.Generation)
	if err != nil || attempt.TicketID == "" {
		return ticket, err
	}
	next := ticket
	if attempt.Status == constants.WorkTicketAttemptStatusEnded {
		next.AwaitingDelegationReturns, next.DelegationFailed = false, true
	} else {
		next.Status = constants.WorkTicketStatusWaiting
	}
	next.UpdatedAt = ticketTime(ticket)
	if err := s.store.ChangeTicket(ctx, ticket, next); err != nil {
		return ticket, err
	}
	s.notify(ctx, ticketAddress(ticket))
	return next, nil
}

// DelegationQuestionExecutionID 为每个接手代次安排同一直接问题的唯一答复轮。
func DelegationQuestionExecutionID(parent models.WorkTicket, reportID string) string {
	scope := []string{parent.ID}
	if parent.Transferred {
		scope = append(scope, strconv.FormatInt(parent.Generation, 10))
	}
	return (requestidempotency.Identity{ID: reportID}).ResourceID("work-ticket-delegation-question", scope...)
}

// delegationResume 接收调用方读取的上一轮。父链和本批子单授权完成后，收件与筛选问题共用同一批事实。
func (s *Service) delegationResume(ctx context.Context, parent models.WorkTicket, input models.WorkTicketInput) (DelegationResume, error) {
	var empty DelegationResume
	if !parent.AwaitingDelegationReturns {
		return empty, nil
	}
	path, err := s.delegationPath(ctx, parent)
	if err != nil {
		if !delegationAuthorizationRejected(err) {
			return empty, err
		}
		// 失效子单由直属父单收回。根单没有上级，执行人离队时由宿主结束本批委派。
		removed, checkErr := s.teamRootActorRemoved(ctx, parent)
		if checkErr != nil || !removed {
			return empty, checkErr
		}
		_, err = s.blockRevokedDelegation(ctx, parent, delegationLaunchBlocker(err), 0)
		return empty, err
	}
	children, err := s.recheckDelegationBatch(ctx, path)
	// 只有父轮次结束且正在等待时，才能消费问题或回件并续跑。
	if err != nil || len(children) == 0 || parent.Status != constants.WorkTicketStatusWaiting || input.FinishedAt == nil {
		return empty, err
	}
	// 已交付的子单不需要再查执行。其他子单一次读取终态，供旧回执补齐和待答问题筛选共用。
	var executions []string
	for _, child := range children {
		if child.CurrentExecutionID != "" && needsDelegationAuthority(child) {
			executions = append(executions, child.CurrentExecutionID)
		}
	}
	rows, err := s.store.ConfirmedInputs(ctx, executions)
	if err != nil {
		return empty, err
	}
	ended := make(map[string]string, len(rows))
	for _, row := range rows {
		if row.FinishedAt != nil {
			ended[row.ExecutionID] = row.TicketID
		}
	}
	finished := make(map[string]models.WorkTicket, len(children))
	var waiting []models.WorkTicket
	for _, child := range children {
		if child.Status != constants.WorkTicketStatusCompleted && !settledDelegationFailure(child) {
			child, err = s.reconcileDelegationOutcome(ctx, child, ended[child.CurrentExecutionID] == child.ID)
			if err != nil {
				return empty, err
			}
		}
		if child.Status == constants.WorkTicketStatusCompleted || settledDelegationFailure(child) {
			finished[delegationResultExecutionID(child)] = child
		} else if child.Status == constants.WorkTicketStatusWaiting && ended[child.CurrentExecutionID] == child.ID {
			waiting = append(waiting, child)
		}
	}
	if len(finished) == len(children) {
		reports, err := s.delegationResults(ctx, finished)
		if err != nil || len(reports) != len(children) {
			return empty, err
		}
		return DelegationResume{Ticket: parent, Reports: reports}, nil
	}
	question, err := s.delegationQuestion(ctx, parent, waiting)
	if err != nil || question.ID == "" {
		return empty, err
	}
	return DelegationResume{Ticket: parent, QuestionID: question.ID, Reports: []models.WorkTicketReport{question}}, nil
}

// reconcileDelegationOutcome 补齐此前已经结算、但尚未生成父单回件的历史状态。
func (s *Service) reconcileDelegationOutcome(ctx context.Context, child models.WorkTicket, ended bool) (models.WorkTicket, error) {
	if child.Status == constants.WorkTicketStatusStopped {
		if err := s.writeDelegationOutcome(ctx, child, child.Status, delegationStoppedText); err != nil {
			return child, err
		}
		next := child
		next.DelegationFailed, next.UpdatedAt = true, ticketTime(child)
		if err := s.store.ChangeTicket(ctx, child, next); err != nil {
			return child, err
		}
		s.notify(ctx, ticketAddress(child))
		return next, nil
	}
	if !ended || child.AwaitingDelegationReturns ||
		(child.Status != constants.WorkTicketStatusBlocked && child.Status != constants.WorkTicketStatusWaiting && child.Status != constants.WorkTicketStatusActive) {
		return child, nil
	}
	if child.Status == constants.WorkTicketStatusBlocked {
		reason := child.Summary
		if reason == "" {
			reason = "The delegated work was blocked before returning a result."
		}
		return s.blockDelegation(ctx, child, reason)
	}
	// 旧版宿主可能已保存可核验的原生回件。新子单使用显式报告结案。
	final, err := s.store.Report(ctx, reportIdentity(child.CurrentExecutionID, "\x00native-final"))
	if err != nil {
		return child, err
	}
	if final.ID == "" || final.MessageID != final.ID || final.TicketID != child.ID || final.Status != constants.WorkTicketStatusWaiting {
		if child.Status == constants.WorkTicketStatusWaiting {
			waiting, err := s.store.DelegationTurnReports(ctx, []string{child.CurrentExecutionID}, []constants.WorkTicketStatus{constants.WorkTicketStatusWaiting}, "", 1)
			if err != nil || len(waiting) != 0 {
				return child, err
			}
		}
		return s.blockDelegation(ctx, child, "The delegated turn ended without a result or a question for its requester.")
	}
	next := child
	next.Status, next.Summary, next.UpdatedAt, next.AwaitingDelegationReturns = constants.WorkTicketStatusCompleted, final.Content, ticketTime(child), false
	if err := s.endAttempt(ctx, child.ID, child.Generation); err != nil {
		return child, err
	}
	if err := s.writeDelegationOutcome(ctx, child, next.Status, final.Content); err != nil {
		return child, err
	}
	if err := s.store.ChangeTicket(ctx, child, next); err != nil {
		return child, err
	}
	s.notify(ctx, ticketAddress(child))
	return next, nil
}

func (s *Service) delegationResults(ctx context.Context, children map[string]models.WorkTicket) ([]models.WorkTicketReport, error) {
	executions := make([]string, 0, len(children))
	var results []models.WorkTicketReport
	for executionID, child := range children {
		if child.Status == constants.WorkTicketStatusCompleted {
			executions = append(executions, executionID)
			continue
		}
		report, err := s.terminalDelegationFailureReport(ctx, child)
		if err != nil {
			return nil, err
		}
		if report.ID == "" || report.MessageID != report.ID || report.TicketID != child.ID || report.ExecutionID != executionID ||
			report.Status != child.Status {
			return nil, nil
		}
		results = append(results, report)
	}
	if len(executions) != 0 {
		settled, err := s.store.DelegationTurnReports(ctx, executions, []constants.WorkTicketStatus{constants.WorkTicketStatusCompleted}, "", len(executions)+1)
		if err != nil {
			return nil, err
		}
		seen := make(map[string]bool, len(settled))
		for _, report := range settled {
			child, ok := children[report.ExecutionID]
			if !ok || seen[report.ExecutionID] || child.ID != report.TicketID || child.Status != constants.WorkTicketStatusCompleted {
				return nil, nil
			}
			seen[report.ExecutionID] = true
			results = append(results, report)
		}
		for _, executionID := range executions {
			if seen[executionID] {
				continue
			}
			// 已结案但没有确认回执的历史子单不能提供可核验结果。
			child, err := s.blockDelegation(ctx, children[executionID], "The delegated work's result could not be verified.")
			if err != nil {
				return nil, err
			}
			report, err := s.terminalDelegationFailureReport(ctx, child)
			if err != nil {
				return nil, err
			}
			results = append(results, report)
		}
	}
	sort.Slice(results, func(i, j int) bool { return results[i].ID < results[j].ID })
	return results, nil
}

func (s *Service) terminalDelegationFailureReport(ctx context.Context, child models.WorkTicket) (models.WorkTicketReport, error) {
	id := reportIdentity(delegationResultExecutionID(child), delegationReportKey(child.Status))
	report, err := s.store.Report(ctx, id)
	if err == nil && report.ID == "" && child.Status == constants.WorkTicketStatusBlocked {
		report, err = s.store.DelegationBlocker(ctx, child)
	}
	if err != nil || report.ID != "" {
		return report, err
	}
	reason := "The delegated work was blocked before returning a verifiable result."
	if child.Status == constants.WorkTicketStatusStopped {
		reason = delegationStoppedText
	}
	if err := s.writeDelegationOutcome(ctx, child, child.Status, reason); err != nil {
		return report, err
	}
	return s.store.Report(ctx, id)
}

const delegationWakeRejectedKey = "\x00delegation-wake-start-failed"

// BlockRejectedDelegationWake 仅结算明确未接纳的父续跑，沿上一轮的真实地址发回阻碍。
func (s *Service) BlockRejectedDelegationWake(ctx context.Context, observed DelegationResume, cause error, content string,
	publish func(context.Context, Binding, models.WorkTicketReport) (string, error)) (bool, error) {
	reason := delegationLaunchBlocker(cause)
	if reason == "" || content == "" || publish == nil {
		return false, nil
	}
	id := observed.Ticket.ID
	defer s.lockSettlement(id)()
	var binding Binding
	var report models.WorkTicketReport
	var staged, handled bool
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		staged, handled = false, false
		ticket, err := s.store.Ticket(tx, id)
		if err != nil {
			return err
		}
		if ticket.ID == "" || ticket.CurrentExecutionID != observed.Ticket.CurrentExecutionID || ticket.Generation != observed.Ticket.Generation ||
			ticket.Status != constants.WorkTicketStatusWaiting || !ticket.AwaitingDelegationReturns {
			handled = true
			return nil
		}
		if ticket.PendingExecutionID != "" {
			return nil
		}
		input, err := s.store.Input(tx, ticket.CurrentExecutionID)
		if err != nil || input.TicketID != ticket.ID || input.Generation != ticket.Generation {
			return err
		}
		ready, err := s.delegationResume(tx, ticket, input)
		if err != nil || ready.Ticket.ID == "" || ready.QuestionID != observed.QuestionID {
			return err
		}
		if err := s.blockUnansweredDelegationQuestion(tx, ticket, ready.QuestionID); err != nil {
			return err
		}
		if ticket.ParentTicketID != "" {
			_, err := s.blockDelegation(tx, ticket, reason)
			handled = err == nil
			return err
		}
		binding = inputBinding(ticket, input, false)
		report = models.WorkTicketReport{ID: reportIdentity(input.ExecutionID, delegationWakeRejectedKey), ExecutionID: input.ExecutionID,
			TicketID: ticket.ID, Content: content, Status: constants.WorkTicketStatusBlocked}
		if err := s.store.CreateReport(tx, report); err != nil {
			return err
		}
		if ticket.OriginKind == constants.WorkTicketOriginMain {
			report.MessageID, err = publish(tx, binding, report)
			if err != nil {
				return err
			}
			if err := s.store.ConfirmReport(tx, report); err != nil {
				return err
			}
		} else {
			staged = true // 普通 Chat 的外部日志由同一回件 ID 对账。
		}
		if err := s.endAttempt(tx, ticket.ID, ticket.Generation); err != nil {
			return err
		}
		next := ticket
		next.Status, next.Summary, next.UpdatedAt, next.AwaitingDelegationReturns = constants.WorkTicketStatusBlocked, content, ticketTime(ticket), false
		if err := s.store.ChangeTicket(tx, ticket, next); err != nil {
			return err
		}
		s.notify(tx, ticketAddress(ticket))
		handled = true
		return nil
	})
	if err != nil || !staged {
		return handled, err
	}
	report.MessageID, err = publish(ctx, binding, report)
	if err != nil {
		return false, err
	}
	_, err = s.confirmOrdinaryReport(context.WithoutCancel(ctx), binding, report)
	return err == nil, err
}
