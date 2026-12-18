package workticket

import (
	"context"
	"errors"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ReportInput 是 Worker 对当前工单提交的一次有效报告。
type ReportInput struct {
	// RequestID 用本轮工具调用的稳定身份去重。
	RequestID string
	// Kind 表示报告要求的业务状态。
	Kind string
	// Content 是应返回原会话的报告正文。
	Content string
}

// ReportReceipt 允许 Worker 重放原调用并得到同一会话消息。
type ReportReceipt struct {
	// ID 是报告本身的稳定身份。
	ID string
	// MessageID 是报告在原会话中采用的消息身份。
	MessageID string
	// Replayed 表示原报告已经交付。
	Replayed bool
}

func reportIdentity(executionID, key string) string {
	return (requestidempotency.Identity{ID: key}).ResourceID(constants.WorkTicketReportOperation, executionID)
}

// ReportReceipt 只返回已经持久交付的精确工具调用收据。
func (s *Service) ReportReceipt(ctx context.Context, binding Binding, requestID string) (receipt ReportReceipt, found bool, err error) {
	report, err := s.store.Report(ctx, reportIdentity(binding.ExecutionID, strings.TrimSpace(requestID)))
	if err != nil || report.MessageID == "" || report.TicketID != binding.Ticket.ID || report.ExecutionID != binding.ExecutionID {
		return receipt, false, err
	}
	input, err := s.store.Input(ctx, binding.ExecutionID)
	if err != nil || !matchesBinding(input, binding) {
		return receipt, false, err
	}
	return ReportReceipt{ID: report.ID, MessageID: report.MessageID, Replayed: true}, true, nil
}

// HasPendingOrdinaryReport 判断同一普通会话对原执行是否还有未结算的报告预留。
func (s *Service) HasPendingOrdinaryReport(ctx context.Context, address Address, executionID string) (bool, error) {
	if address.Kind != constants.WorkTicketOriginChat || address.ID == "" || executionID == "" {
		return false, nil
	}
	var pending bool
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		pending = false
		input, err := s.store.Input(tx, executionID)
		if err != nil || input.ConfirmedAt == nil || input.OriginKind != address.Kind || input.OriginID != address.ID || input.WorkChatID != address.ID {
			return err
		}
		pending, err = s.store.HasPendingReport(tx, input.TicketID, executionID)
		return err
	})
	return pending, err
}

// Report 使用原执行和原会话结算一次工单报告。主会话的消息写入加入事务，普通聊天的宿主日志复用稳定报告标识。
func (s *Service) Report(ctx context.Context, binding Binding, in ReportInput, deliver func(context.Context, models.WorkTicket, string) (string, error)) (receipt ReportReceipt, err error) {
	var publish func(context.Context, models.WorkTicket, models.WorkTicketReport) (string, error)
	if deliver != nil {
		publish = func(ctx context.Context, ticket models.WorkTicket, report models.WorkTicketReport) (string, error) {
			return deliver(ctx, ticket, report.ID)
		}
	}
	return s.report(ctx, binding, in, nil, publish)
}

// ReportNativeFinal 补交给用户的可验证原生正文。子单通过报告能力向父单回件。
func (s *Service) ReportNativeFinal(ctx context.Context, binding Binding, answer func(context.Context) (string, error),
	deliver func(context.Context, models.WorkTicket, string, string) (string, error),
) error {
	if answer == nil || deliver == nil || (binding.Ticket.OriginKind != constants.WorkTicketOriginMain && !binding.Ticket.Transferred) {
		return status_error.BadRequest
	}
	// 能力调用的请求标识不允许 NUL，宿主回件可以安全地共用同一报告索引。
	input := ReportInput{RequestID: "\x00native-final", Kind: string(constants.WorkTicketStatusWaiting)}
	_, err := s.report(ctx, binding, input, answer, func(ctx context.Context, ticket models.WorkTicket, report models.WorkTicketReport) (string, error) {
		return deliver(ctx, ticket, report.ID, report.Content)
	})
	return err
}

func canPublishNativeFinal(status constants.WorkTicketStatus) bool {
	return status == constants.WorkTicketStatusActive || status == constants.WorkTicketStatusCompleted
}

const delegationWakeFailureKey = "\x00delegation-wake-failed"

// ReportFailedDelegationWake 交回已接纳的父续跑失败，不发布子单正文或技术输入。
func (s *Service) ReportFailedDelegationWake(ctx context.Context, binding Binding, content string,
	deliver func(context.Context, models.WorkTicket, models.WorkTicketReport) (string, error)) error {
	_, err := s.report(ctx, binding, ReportInput{RequestID: delegationWakeFailureKey,
		Kind: string(constants.WorkTicketStatusBlocked), Content: content}, nil, deliver)
	if errors.Is(err, status_error.WorkTicketAttemptUnavailable) || errors.Is(err, status_error.AgentOperationForbidden) {
		return nil
	}
	return err
}

// reportPublisher 在主会话事务内写入公开消息，在普通 Chat 事务外写入权威日志。
type reportPublisher func(context.Context, models.WorkTicket, models.WorkTicketReport) (string, error)

// reportSettlement 只属于一次事务尝试。未发生投递时不携带上次尝试的消息标识或收据。
type reportSettlement struct {
	// ticket 是核验后的收件目标。
	ticket models.WorkTicket
	// report 保存本次准备投递的内容，写入时沿用原请求身份。
	report models.WorkTicketReport
	// receipt 对应已交付的报告，重放只返回该收据。
	receipt ReportReceipt
	// readAnswer 表示未找到已发布结果，须在事务外读取原生正文后重新核验。
	readAnswer bool
	// ordinary 表示已持久登记普通 Chat 待投报告，提交后才能写日志。
	ordinary bool
}

// report 按同一工单串行结算。数据库事务只做授权、去重和可一起提交的投递，文件操作留在事务外。
func (s *Service) report(ctx context.Context, binding Binding, in ReportInput, answer func(context.Context) (string, error), deliver reportPublisher) (ReportReceipt, error) {
	in.RequestID = strings.TrimSpace(in.RequestID)
	in.Content = strings.TrimSpace(in.Content)
	status := constants.WorkTicketStatus(in.Kind)
	switch status {
	case constants.WorkTicketStatus(constants.WorkTicketReportKindProgress):
		status = constants.WorkTicketStatusActive
	case constants.WorkTicketStatusWaiting, constants.WorkTicketStatusBlocked, constants.WorkTicketStatusCompleted:
	default:
		return ReportReceipt{}, status_error.BadRequest
	}
	if binding.Ticket.ID == "" || binding.ExecutionID == "" || in.RequestID == "" || (in.Content == "" && answer == nil) {
		return ReportReceipt{}, status_error.BadRequest
	}
	defer s.lockSettlement(binding.Ticket.ID)()
	draft := models.WorkTicketReport{ID: reportIdentity(binding.ExecutionID, in.RequestID), TicketID: binding.Ticket.ID,
		ExecutionID: binding.ExecutionID, Status: status, Content: in.Content}
	var result reportSettlement
	native := answer != nil
	commit := func(tx context.Context) error {
		result = reportSettlement{report: draft}
		return s.settleReport(tx, binding, in.RequestID, native, answer != nil, deliver, &result)
	}
	if err := s.tx.Transaction(ctx, commit); err != nil {
		return ReportReceipt{}, err
	}
	if result.readAnswer {
		// 只有确实缺少公开结果时才读原生日志。读取期间可能有新的发言或撤权，提交时重新取当前事实。
		text, err := answer(ctx)
		if err != nil {
			return ReportReceipt{}, err
		}
		draft.Content = text
		answer = nil
		if err := s.tx.Transaction(ctx, commit); err != nil {
			return ReportReceipt{}, err
		}
	}
	if !result.ordinary {
		return result.receipt, nil
	}
	report := result.report
	// 普通 Chat 的回件来自权威日志，事务重试不能重复执行日志副作用。
	messageID, err := deliver(ctx, result.ticket, report)
	if err != nil {
		if replay, found, readErr := s.ReportReceipt(context.WithoutCancel(ctx), binding, in.RequestID); readErr == nil && found {
			return replay, nil
		}
		return ReportReceipt{}, err
	}
	report.MessageID = messageID
	return s.confirmOrdinaryReport(context.WithoutCancel(ctx), binding, report)
}

// settleReport 先认原执行绑定，再按报告来源决定目标。已交付的工具重试在检查活动状态之前返回。
func (s *Service) settleReport(tx context.Context, binding Binding, key string, native, canReadAnswer bool, deliver reportPublisher, result *reportSettlement) error {
	input, err := s.store.Input(tx, binding.ExecutionID)
	if err != nil {
		return err
	}
	if !matchesBinding(input, binding) {
		return status_error.WorkTicketAttemptUnavailable
	}
	wakeFailure := key == delegationWakeFailureKey
	if wakeFailure && !input.ConsumesDelegationReturns && input.DelegationQuestionID == "" {
		return nil
	}
	if native {
		ready, err := s.prepareNativeReport(tx, input, canReadAnswer, result)
		if err != nil || !ready {
			return err
		}
	}

	saved, err := s.store.Report(tx, result.report.ID)
	if err != nil {
		return err
	}
	if saved.ID != "" {
		if wakeFailure {
			result.report.Content = saved.Content
		}
		if err := result.replay(saved); err != nil || result.receipt.ID != "" {
			return err
		}
	} else if input.OriginKind == constants.WorkTicketOriginChat && !wakeFailure {
		pending, err := s.store.HasPendingReport(tx, input.TicketID, binding.ExecutionID)
		if err != nil {
			return err
		}
		if pending {
			return status_error.CreateRequestInProgress
		}
	}

	if !native {
		if saved.ID != "" && input.OriginKind == constants.WorkTicketOriginChat && result.report.Status == constants.WorkTicketStatusCompleted {
			result.ticket, err = s.ordinaryConclusionTarget(tx, input)
		} else {
			var path delegationPath
			path, err = s.reportPath(tx, input, false)
			result.ticket = path.parent
		}
		if err != nil {
			return err
		}
		ticket := result.ticket
		if wakeFailure && (ticket.ParentTicketID != "" || ticket.Status != constants.WorkTicketStatusActive || ticket.AwaitingDelegationReturns) {
			return nil
		}
		if result.report.Status == constants.WorkTicketStatusCompleted {
			_, unsettled, failedRequired, err := s.dependencyState(tx, ticket)
			if err != nil {
				return err
			}
			if unsettled || failedRequired {
				return status_error.WorkTicketCannotContinue
			}
		}
	}
	return s.publishReport(tx, binding, result, saved.ID != "", deliver)
}

// replay 只认可原执行、原状态和相同正文。已登记尚未投递的报告继续使用同一身份。
func (result *reportSettlement) replay(saved models.WorkTicketReport) error {
	report := result.report
	if saved.TicketID != report.TicketID || saved.ExecutionID != report.ExecutionID || saved.Status != report.Status || saved.Content != report.Content {
		return status_error.CreateRequestConflict
	}
	if saved.MessageID != "" {
		result.receipt = ReportReceipt{ID: saved.ID, MessageID: saved.MessageID, Replayed: true}
	}
	return nil
}

// prepareNativeReport 优先采用本轮已经公开的结果。子单、等待中和已明确受阻的工单不发布原生终答。
func (s *Service) prepareNativeReport(tx context.Context, input models.WorkTicketInput, canReadAnswer bool, result *reportSettlement) (bool, error) {
	ticket, err := s.currentReportTicket(tx, input, true)
	if errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if ticket.ParentTicketID != "" || !canPublishNativeFinal(ticket.Status) || ticket.Transferred && ticket.Status == constants.WorkTicketStatusCompleted ||
		ticket.AwaitingDelegationReturns && !input.ConsumesDelegationReturns {
		return false, nil
	}

	report := &result.report
	if ticket.OriginKind == constants.WorkTicketOriginMain && ticket.Status == constants.WorkTicketStatusActive && !ticket.Transferred && ticket.DeletedOrigin == nil {
		posted, err := s.store.PublishedMainResult(tx, ticket.OriginID, ticket.WorkChatID, input.ExecutionID)
		if err != nil {
			return false, err
		}
		if posted.ID != "" {
			report.Content, report.MessageID = posted.Content, posted.ID
		}
	}
	if canReadAnswer && report.MessageID == "" {
		result.readAnswer = true
		return false, nil
	}
	if err := s.authorizeTicketSource(tx, ticket); err != nil {
		if errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
			return false, nil
		}
		return false, err
	}
	result.ticket = ticket
	hasChildren, unsettled, failedRequired, err := s.dependencyState(tx, ticket)
	if err != nil || unsettled || (failedRequired && !input.ConsumesDelegationReturns) ||
		(ticket.Status == constants.WorkTicketStatusCompleted && hasChildren) {
		return false, err
	}
	if failedRequired {
		report.Status = constants.WorkTicketStatusBlocked
	}
	plain := strings.TrimSpace(report.Content)
	if ticket.Status == constants.WorkTicketStatusCompleted {
		if plain == "" {
			return false, nil
		}
		report.Status = ticket.Status
	}
	published, err := s.store.HasPublishedReport(tx, ticket, input.ExecutionID, plain)
	if err != nil || published {
		return false, err
	}
	if plain == "" {
		if report.MessageID != "" {
			return false, nil
		}
		if ticket.OriginKind == constants.WorkTicketOriginMain && (ticket.Transferred || ticket.DeletedOrigin != nil) {
			published, err := s.store.PublishedMainResult(tx, ticket.OriginID, ticket.WorkChatID, input.ExecutionID)
			if err != nil || published.ID != "" {
				return false, err
			}
		}
		return false, status_error.ConversationReplyDeliveryFailed
	}
	return true, nil
}

// publishReport 为报告确定唯一去向。子单只交直属父单，删除后的地址按删除事实转交，普通 Chat 留给事务外写入。
func (s *Service) publishReport(tx context.Context, binding Binding, result *reportSettlement, registered bool, deliver reportPublisher) error {
	ticket, report := result.ticket, result.report
	if deliver == nil && ticket.ParentTicketID == "" && ticket.DeletedOrigin == nil {
		return status_error.BadRequest
	}
	if !registered {
		// 已有公开消息的回件也必须经过 ConfirmReport 才能与工单状态一同可见。
		pending := report
		pending.MessageID = ""
		if err := s.store.CreateReport(tx, pending); err != nil {
			return err
		}
	}
	var err error
	switch {
	case ticket.ParentTicketID != "":
		report.MessageID = report.ID
	case ticket.DeletedOrigin != nil:
		if registered {
			return status_error.WorkTicketAttemptUnavailable
		}
		report, err = s.fallbackPublication(tx, ticket, report, *ticket.DeletedOrigin)
	case ticket.OriginKind != constants.WorkTicketOriginMain:
		result.ordinary = true
		if !registered && report.Status == constants.WorkTicketStatusCompleted {
			return s.applyReportState(tx, ticket, binding.Generation, report.Status, report.Content)
		}
		return nil
	case report.MessageID == "":
		report.MessageID, err = deliver(tx, ticket, report)
	}
	if err != nil {
		return err
	}
	result.receipt, err = s.applyReport(tx, ticket, binding, report)
	return err
}

func (s *Service) ordinaryConclusionTarget(ctx context.Context, input models.WorkTicketInput) (models.WorkTicket, error) {
	ticket, err := s.store.Ticket(ctx, input.TicketID)
	if err != nil {
		return ticket, err
	}
	if input.ConfirmedAt == nil || input.OriginKind != constants.WorkTicketOriginChat ||
		ticket.ID == "" || ticket.OriginKind != input.OriginKind || ticket.OriginID != input.OriginID || ticket.WorkChatID != input.WorkChatID {
		return ticket, status_error.WorkTicketAttemptUnavailable
	}
	allowed, err := s.store.Authorizes(ctx, ticket, false)
	if err == nil && !allowed {
		err = status_error.WorkTicketAttemptUnavailable
	}
	return ticket, err
}

func (s *Service) confirmOrdinaryReport(ctx context.Context, binding Binding, report models.WorkTicketReport) (receipt ReportReceipt, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		input, err := s.store.Input(tx, binding.ExecutionID)
		if err != nil {
			return err
		}
		if !matchesBinding(input, binding) || input.ConfirmedAt == nil {
			return status_error.WorkTicketAttemptUnavailable
		}
		target, err := s.ordinaryReportTarget(tx, input)
		if err != nil {
			return err
		}
		if report.MessageID != target.ExecutionID && (target.ExecutionID == input.ExecutionID || report.MessageID != report.ID) {
			return status_error.WorkTicketAttemptUnavailable
		}
		stored, err := s.store.Report(tx, report.ID)
		if err != nil {
			return err
		}
		if stored.ID == "" || stored.ExecutionID != report.ExecutionID || stored.TicketID != report.TicketID ||
			stored.Status != report.Status || stored.Content != report.Content {
			return status_error.CreateRequestConflict
		}
		receipt = ReportReceipt{ID: report.ID, MessageID: report.MessageID}
		if stored.MessageID != "" {
			if stored.MessageID != report.MessageID {
				return status_error.CreateRequestConflict
			}
			receipt.Replayed = true
			return nil
		}
		ticket, err := s.store.Ticket(tx, input.TicketID)
		if err != nil {
			return err
		}
		if err := s.store.ConfirmReport(tx, report); err != nil {
			return err
		}
		if ticket.ID == "" || ticket.Generation != input.Generation || ticket.CurrentExecutionID != input.ExecutionID ||
			ticket.Status == constants.WorkTicketStatusCompleted || ticket.Status == constants.WorkTicketStatusStopped {
			return nil
		}
		status, err := s.recoveredReportStatus(tx, ticket, input, report.Status)
		if err != nil {
			return err
		}
		return s.applyReportState(tx, ticket, binding.Generation, status, report.Content)
	})
	return receipt, err
}

func (s *Service) reportTicket(ctx context.Context, binding Binding, input models.WorkTicketInput) (models.WorkTicket, error) {
	return s.reportTarget(ctx, binding, input, false)
}

// PublishMainMessage 在同一事务内核对主会话的当前工单授权并提交发言。
func (s *Service) PublishMainMessage(ctx context.Context, binding Binding, publish func(context.Context) error) error {
	if binding.Ticket.ID == "" || binding.Ticket.OriginKind != constants.WorkTicketOriginMain || binding.Ticket.ParentTicketID != "" {
		return status_error.WorkTicketAttemptUnavailable
	}
	defer s.lockSettlement(binding.Ticket.ID)()
	return s.tx.Transaction(ctx, func(tx context.Context) error {
		input, err := s.store.Input(tx, binding.ExecutionID)
		if err != nil {
			return err
		}
		ticket, err := s.reportTicket(tx, binding, input)
		if err != nil {
			return err
		}
		if ticket.OriginKind != constants.WorkTicketOriginMain || ticket.ParentTicketID != "" {
			return status_error.WorkTicketAttemptUnavailable
		}
		return publish(tx)
	})
}

// reportTarget 核对调用方持有的执行绑定，再检查当前尝试及完整的来源授权。
func (s *Service) reportTarget(ctx context.Context, binding Binding, input models.WorkTicketInput, allowCompleted bool) (models.WorkTicket, error) {
	if !matchesBinding(input, binding) {
		return models.WorkTicket{}, status_error.WorkTicketAttemptUnavailable
	}
	path, err := s.reportPath(ctx, input, allowCompleted)
	return path.parent, err
}

// reportPath 接收已匹配调用身份的输入。已完成的尝试只允许原生终答等明确指定的操作。
func (s *Service) reportPath(ctx context.Context, input models.WorkTicketInput, allowCompleted bool) (delegationPath, error) {
	ticket, err := s.currentReportTicket(ctx, input, allowCompleted)
	if err != nil {
		return delegationPath{}, err
	}
	return s.delegationPath(ctx, ticket)
}

// currentReportTicket 只核对执行和尝试的时效，不替代实际投递前的来源授权。
func (s *Service) currentReportTicket(ctx context.Context, input models.WorkTicketInput, allowCompleted bool) (models.WorkTicket, error) {
	if input.ConfirmedAt == nil || input.FinishedAt != nil {
		return models.WorkTicket{}, status_error.WorkTicketAttemptUnavailable
	}
	ticket, err := s.store.Ticket(ctx, input.TicketID)
	if err != nil {
		return models.WorkTicket{}, err
	}
	if ticket.CurrentExecutionID != input.ExecutionID || ticket.Generation != input.Generation ||
		ticket.Status == constants.WorkTicketStatusStopped || (ticket.Status == constants.WorkTicketStatusCompleted && !allowCompleted) {
		return models.WorkTicket{}, status_error.WorkTicketAttemptUnavailable
	}
	return ticket, nil
}

// WhileExecutionCurrent 核对原工单尝试仍有效，并防止移交或重开与精确停止请求交错。
func (s *Service) WhileExecutionCurrent(ctx context.Context, binding Binding, stop func() error) error {
	defer s.lockSettlement(binding.Ticket.ID)()
	input, err := s.store.Input(ctx, binding.ExecutionID)
	if err != nil {
		return err
	}
	if _, err := s.reportTarget(ctx, binding, input, true); err != nil {
		return err
	}
	return stop()
}

func (s *Service) applyReport(ctx context.Context, ticket models.WorkTicket, binding Binding, report models.WorkTicketReport) (ReportReceipt, error) {
	var receipt ReportReceipt
	if report.MessageID == "" {
		return receipt, status_error.BadRequest
	}
	if err := s.store.ConfirmReport(ctx, report); err != nil {
		return receipt, err
	}
	// 已结案工单的原生正文只是追加消息，保留已确认的结案摘要和尝试状态。
	if ticket.Status != constants.WorkTicketStatusCompleted {
		if err := s.applyReportState(ctx, ticket, binding.Generation, report.Status, report.Content); err != nil {
			return receipt, err
		}
	}
	return ReportReceipt{ID: report.ID, MessageID: report.MessageID}, nil
}

func (s *Service) applyReportState(ctx context.Context, ticket models.WorkTicket, generation int64, status constants.WorkTicketStatus, content string) error {
	if status == constants.WorkTicketStatusCompleted {
		if err := s.endAttempt(ctx, ticket.ID, generation); err != nil {
			return err
		}
	}
	next := ticket
	next.Status, next.Summary, next.UpdatedAt = status, content, ticketTime(ticket)
	if status == constants.WorkTicketStatusCompleted {
		next.AwaitingDelegationReturns = false
	}
	if err := s.store.ChangeTicket(ctx, ticket, next); err != nil {
		return err
	}
	s.notify(ctx, ticketAddress(ticket))
	return nil
}

func terminalExecution(status constants.ExecutionStatus) bool {
	return status == constants.ExecutionStatusCompleted || status == constants.ExecutionStatusFailed || status == constants.ExecutionStatusCanceled
}

// FinishTurn 保存原生回合的结束，仅在该轮仍具有推进资格时更新开放工单。
func (s *Service) FinishTurn(ctx context.Context, binding Binding, status constants.ExecutionStatus) error {
	return s.FinishTurnWithFailure(ctx, binding, eventlog.ExecutionFinishedData{Status: status}, "")
}

// FinishTurnWithFailure 同时保存执行端已分类的对外失败原因，不读取原生敏感错误。
func (s *Service) FinishTurnWithFailure(ctx context.Context, binding Binding, finished eventlog.ExecutionFinishedData, failure string) error {
	status := finished.Status
	if !terminalExecution(status) {
		return status_error.BadRequest
	}
	defer s.lockSettlement(binding.Ticket.ID)()
	return s.tx.Transaction(ctx, func(tx context.Context) error {
		input, err := s.store.Input(tx, binding.ExecutionID)
		if err != nil || input.ExecutionID == "" {
			return err
		}
		if !matchesBinding(input, binding) || input.ConfirmedAt == nil {
			return status_error.WorkTicketAttemptUnavailable
		}
		if input.FinishedAt != nil {
			return nil
		}
		ticket, err := s.store.Ticket(tx, binding.Ticket.ID)
		if err != nil {
			return err
		}
		now := ticketTime(ticket)
		input.FinishedAt = &now
		if err := s.store.ChangeInput(tx, input); err != nil {
			return err
		}
		if ticket.CurrentExecutionID != binding.ExecutionID || ticket.Generation != binding.Generation ||
			ticket.Status == constants.WorkTicketStatusCompleted || ticket.Status == constants.WorkTicketStatusStopped || settledDelegationFailure(ticket) {
			return nil
		}
		if ticket.AwaitingDelegationReturns && (ticket.Status != constants.WorkTicketStatusWaiting || status != constants.ExecutionStatusCompleted) {
			if err := s.blockUnansweredDelegationQuestion(tx, ticket, input.DelegationQuestionID); err != nil {
				return err
			}
		}
		if status == constants.ExecutionStatusCompleted && ticket.ParentTicketID != "" && !ticket.AwaitingDelegationReturns {
			_, err := s.reconcileDelegationOutcome(tx, ticket, true)
			return err
		}
		next := ticket
		if status != constants.ExecutionStatusCanceled && ticket.AwaitingDelegationReturns {
			// 保持直接依赖的代次，让已结束的父轮次能在回件后继续，包含本轮曾报告受阻的情况。
			next.Status = constants.WorkTicketStatusWaiting
		} else if status != constants.ExecutionStatusCompleted {
			if err := s.endAttempt(tx, ticket.ID, binding.Generation); err != nil {
				return err
			}
			next.Status = constants.WorkTicketStatusBlocked
			if ticket.AwaitingDelegationReturns {
				next.AwaitingDelegationReturns, next.DelegationFailed = false, true
			}
			if ticket.ParentTicketID != "" {
				outcome := constants.WorkTicketStatusBlocked
				if status == constants.ExecutionStatusCanceled {
					outcome = constants.WorkTicketStatusStopped
					failure = "The delegated work was canceled before delivering a result."
				} else if failure == "" {
					failure = "The delegated execution failed before delivering a result."
				}
				if err := s.writeDelegationOutcome(tx, ticket, outcome, failure); err != nil {
					return err
				}
				next.Status, next.Summary, next.DelegationFailed, next.AwaitingDelegationReturns = outcome, failure, true, false
			}
		} else if ticket.Status == constants.WorkTicketStatusActive {
			next.Status = constants.WorkTicketStatusWaiting
		}
		if s.enqueueDispatchFailure != nil && status == constants.ExecutionStatusFailed && next.Status == constants.WorkTicketStatusBlocked &&
			ticket.OriginKind == constants.WorkTicketOriginMain && ticket.ParentTicketID == "" && !ticket.Transferred && ticket.DeletedOrigin == nil {
			if err := s.enqueueDispatchFailure(tx, input, finished); err != nil {
				return err
			}
		}
		if next.Status == ticket.Status && next.DelegationFailed == ticket.DelegationFailed {
			return nil
		}
		next.UpdatedAt = now
		if err := s.store.ChangeTicket(tx, ticket, next); err != nil {
			return err
		}
		s.notify(tx, ticketAddress(ticket))
		return nil
	})
}
