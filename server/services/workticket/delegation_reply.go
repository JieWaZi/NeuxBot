package workticket

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func delegationReplyID(parent Binding, key string) string {
	return (requestidempotency.Identity{ID: strings.TrimSpace(key)}).ResourceID(constants.WorkTicketReplyOperation, parent.Ticket.ID, parent.ExecutionID)
}

// ReplyToDelegation 将文本答复按原等待报告提交给直接子单。原生用户提问及审批仍由用户处理。
func (s *Service) ReplyToDelegation(ctx context.Context, parent Binding, key, questionID, text string) (row models.WorkTicketReport, replayed bool, err error) {
	key, questionID, text = strings.TrimSpace(key), strings.TrimSpace(questionID), strings.TrimSpace(text)
	if key == "" || len(key) > 64 || questionID == "" || text == "" || len(text) > constants.WorkTicketDelegationBytes || !utf8.ValidString(text) {
		return row, false, status_error.BadRequest
	}
	defer s.lockSettlement(parent.Ticket.ID)()
	id := delegationReplyID(parent, key)
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		input, err := s.store.Input(tx, parent.ExecutionID)
		if err != nil {
			return err
		}
		if !matchesBinding(input, parent) || input.ConfirmedAt == nil {
			return status_error.WorkTicketAttemptUnavailable
		}
		row, err = s.store.Report(tx, id)
		if err != nil {
			return err
		}
		replayed = row.ID != ""
		if replayed {
			if row.Content != text || row.ReplyToReportID != questionID {
				return status_error.CreateRequestConflict
			}
			return nil
		}
		path, err := s.reportPath(tx, input, false)
		if err != nil {
			return err
		}
		question, err := s.store.Report(tx, questionID)
		if err != nil {
			return err
		}
		child, err := s.store.Ticket(tx, question.TicketID)
		if err != nil {
			return err
		}
		if !isDelegatedQuestion(question, child) {
			return status_error.WorkTicketAttemptUnavailable
		}
		if err := s.authorizeChild(tx, &path, child); err != nil {
			return err
		}
		row = models.WorkTicketReport{ID: id, TicketID: child.ID, ExecutionID: question.ExecutionID,
			Status: constants.WorkTicketStatusWaiting, Content: text, ReplyToReportID: question.ID}
		if err := s.store.CreateReport(tx, row); err != nil {
			return err
		}
		events.AfterCommit(tx, s.WakeCollaboration)
		return nil
	})
	return row, replayed && err == nil, err
}

// DelegationReplyReceipt 核对原父执行提交的同一答复。
func (s *Service) DelegationReplyReceipt(ctx context.Context, parent Binding, key string) (models.WorkTicketReport, error) {
	row, err := s.store.Report(ctx, delegationReplyID(parent, key))
	if err == nil && (row.ID == "" || row.ReplyToReportID == "") {
		err = status_error.AgentReceiptNotFound
	}
	return row, err
}

func isDelegatedQuestion(question models.WorkTicketReport, child models.WorkTicket) bool {
	return child.ID != "" && question.ID != "" && question.ID == question.MessageID && question.ReplyToReportID == "" &&
		question.ID != reportIdentity(question.ExecutionID, "\x00native-final") && question.Status == constants.WorkTicketStatusWaiting &&
		child.Status == constants.WorkTicketStatusWaiting && child.CurrentExecutionID == question.ExecutionID && child.ID == question.TicketID
}

// delegationQuestion 只从已授权、已结束且仍在等待的直属子单中挑选问题。
func (s *Service) delegationQuestion(ctx context.Context, parent models.WorkTicket, children []models.WorkTicket) (models.WorkTicketReport, error) {
	var empty models.WorkTicketReport
	waiting := make(map[string]models.WorkTicket, len(children))
	var executions []string
	for _, child := range children {
		waiting[child.CurrentExecutionID] = child
		executions = append(executions, child.CurrentExecutionID)
	}
	if len(executions) == 0 {
		return empty, nil
	}
	states := []constants.WorkTicketStatus{constants.WorkTicketStatusWaiting}
	for after := ""; ; {
		rows, err := s.store.DelegationTurnReports(ctx, executions, states, after, recoveryPageSize)
		if err != nil {
			return empty, err
		}
		for _, question := range rows {
			after = question.ID
			child := waiting[question.ExecutionID]
			if !isDelegatedQuestion(question, child) {
				continue
			}
			input, err := s.store.Input(ctx, DelegationQuestionExecutionID(parent, question.ID))
			if err != nil {
				return empty, err
			}
			if input.ExecutionID != "" {
				continue
			}
			reply, err := s.store.DelegationReplyForQuestion(ctx, question.ID)
			if err != nil {
				return empty, err
			}
			if reply.ID == "" {
				return question, nil
			}
		}
		if len(rows) < recoveryPageSize {
			return empty, nil
		}
	}
}

// DelegationReplyLaunch 持有已确认原问题、原来源及待接纳答复。
type DelegationReplyLaunch struct {
	// Ticket 是等待答复的直接子单。
	Ticket models.WorkTicket
	// Reply 是待接纳的文本答复。
	Reply models.WorkTicketReport
}

// ReadyDelegationReplies 返回用户意图之外的私有原问题，直到该答复被原工作接纳。
func (s *Service) ReadyDelegationReplies(ctx context.Context, visit func(DelegationReplyLaunch) error) error {
	var failures error
	for after := ""; ; {
		rows, err := s.store.PendingDelegationReplies(ctx, after, recoveryPageSize)
		if err != nil {
			return errors.Join(failures, err)
		}
		for _, row := range rows {
			after = row.ID
			var child models.WorkTicket
			err := s.tx.Transaction(ctx, func(tx context.Context) error {
				child, err = s.store.Ticket(tx, row.TicketID)
				if err != nil {
					return err
				}
				if child.PendingExecutionID == row.ID {
					return nil // 先对账已预留的答复，原问题可能已有新状态。
				}
				return s.authorizeQueuedReply(tx, child, row)
			})
			if delegationAuthorizationRejected(err) {
				continue
			}
			if err != nil {
				failures = errors.Join(failures, err)
				continue
			}
			if err := visit(DelegationReplyLaunch{Ticket: child, Reply: row}); err != nil {
				return err
			}
		}
		if len(rows) < recoveryPageSize {
			return failures
		}
	}
}

// pendingReply 判断已向直属子单提交的答复是否仍对应等待中的原轮次。
// 原问题在 ReplyToDelegation 写入答复时已验证，后续只消费这条答复的身份。
func pendingReply(child models.WorkTicket, reply models.WorkTicketReport) bool {
	return child.ParentTicketID != "" && child.Status == constants.WorkTicketStatusWaiting &&
		reply.ID != "" && reply.ReplyToReportID != "" && reply.MessageID == "" && reply.Status == constants.WorkTicketStatusWaiting &&
		reply.TicketID == child.ID && reply.ExecutionID == child.CurrentExecutionID &&
		(child.PendingExecutionID == "" || child.PendingExecutionID == reply.ID)
}

// authorizeQueuedReply 在独立派发或明确拒绝时读取上一轮。接纳事务已经持有该输入，只需应用 pendingReply。
func (s *Service) authorizeQueuedReply(ctx context.Context, child models.WorkTicket, reply models.WorkTicketReport) error {
	if !pendingReply(child, reply) {
		return status_error.WorkTicketAttemptUnavailable
	}
	input, err := s.store.Input(ctx, reply.ExecutionID)
	if err != nil {
		return err
	}
	if input.TicketID != child.ID || input.FinishedAt == nil {
		return status_error.WorkTicketAttemptUnavailable
	}
	return s.authorizeDelegationChain(ctx, child)
}

// BlockRejectedDelegationReply 结算无法接纳父单答复的子单，使失败沿原委派回传。
func (s *Service) BlockRejectedDelegationReply(ctx context.Context, launch DelegationReplyLaunch, cause error) (bool, error) {
	reason := delegationLaunchBlocker(cause)
	if reason == "" {
		return false, nil
	}
	defer s.lockSettlement(launch.Ticket.ID)()
	var handled bool
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		handled = false
		child, err := s.store.Ticket(tx, launch.Ticket.ID)
		if err != nil {
			return err
		}
		if child.PendingExecutionID == launch.Reply.ID {
			return nil
		}
		err = s.authorizeQueuedReply(tx, child, launch.Reply)
		if delegationAuthorizationRejected(err) {
			handled = true
			return nil
		}
		if err != nil {
			return err
		}
		if err := s.store.BlockDelegationReply(tx, launch.Reply); err != nil {
			return err
		}
		_, err = s.blockDelegation(tx, child, reason)
		handled = err == nil
		return err
	})
	return handled && err == nil, err
}

func (s *Service) blockUnansweredDelegationQuestion(ctx context.Context, parent models.WorkTicket, questionID string) error {
	if questionID == "" {
		return nil
	}
	reply, err := s.store.DelegationReplyForQuestion(ctx, questionID)
	if err != nil || reply.ID != "" {
		return err
	}
	question, err := s.store.Report(ctx, questionID)
	if err != nil || question.ID == "" {
		return err
	}
	child, err := s.store.Ticket(ctx, question.TicketID)
	if err != nil || child.ParentTicketID != parent.ID || child.ParentGeneration != parent.Generation || !isDelegatedQuestion(question, child) {
		return err
	}
	_, err = s.blockDelegation(ctx, child, "The delegated work could not continue because its requester did not provide the required information.")
	return err
}
