package workticket

import (
	"context"
	"errors"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// Admission 是宿主已经解析原引用和工作范围后提交的一次明确委托或补充。
type Admission struct {
	// Address 是准许发起及接收工单输入和结果的会话。
	Address Address
	// TicketID 指向明确引用的已有工单，新委托为空。
	TicketID string
	// MessageID 是本次输入在原会话内的身份。
	MessageID string
	// MainReplyMessageID 源自已预留的主会话输入，可由宿主续跑继承。
	MainReplyMessageID string
	// SourceMessageID 是本次输入在实际工作记录内的身份。
	SourceMessageID string
	// WorkChatID 是本轮执行真正使用的工作 Chat。
	WorkChatID string
	// ExecutionID 是宿主分配的本轮执行。
	ExecutionID string
	// SubmissionID 是用户稳定的消息提交键。
	SubmissionID string
	// SubmissionHash 固定本次输入及执行选项。
	SubmissionHash string
	// OwnerKind 表示担责主体类型。
	OwnerKind string
	// OwnerID 是主体稳定标识。
	OwnerID string
	// OwnerWakerID 是实际获准执行的伙伴。
	OwnerWakerID string
	// ProjectID 是当前选择的项目。
	ProjectID string
	// ProjectScope 固定项目目录与指令授权版本。
	ProjectScope string
	// WorkingDirectory 是当前授权的临时目录。
	WorkingDirectory string
	// AllowedDirectories 是当前实际授权的目录集合。
	AllowedDirectories []string
	// DelegationSourceGeneration 仅在子单复用发起方模型时核对父代次未发生移交。
	DelegationSourceGeneration int64
	// PermissionLevel 是当前授予的执行权限。
	PermissionLevel constants.PermissionLevel
	// ResumeAfterExecutionID 只标记宿主消费已落盘直接回件的续办及其前轮。
	ResumeAfterExecutionID string
	// DelegationReplyID 指向宿主派给本子单的原问题答复。
	DelegationReplyID string
	// DelegationQuestionID 指向唤醒本父单的直接子单等待报告。
	DelegationQuestionID string
	// OriginReplyDigest 核对转交后由原普通会话提交的用户输入。
	OriginReplyDigest string
	// OriginReply 是接纳后需要投递到原普通会话的独立消息。
	OriginReply *eventlog.MessageCreatedData
	// EventSubscription 只由已匹配的来源规则在首次派发时签发。
	EventSubscription *models.WorkTicketEventSubscription
	// EventDeliveryID 是已经耐久登记并核对规则授权的续办事件。
	EventDeliveryID string
	// EventPreviousExecutionID 固定本次续办实际面向的原执行。
	EventPreviousExecutionID string
	// ReferencedExecutionID 标记用户续办所依据的上一轮，防止按旧配置接到另一轮之后。
	ReferencedExecutionID string
}

// Binding 固定宿主能以何身份报告当前工作。
type Binding struct {
	// Ticket 保存原回址及接纳时冻结的工作范围。
	Ticket models.WorkTicket
	// WorkTicketInput 直接携带预留回执。执行、代次、回址和待消费的答复都由它确定。
	models.WorkTicketInput `json:"-"`
	// Replayed 表示提交已经有同一输入回执。
	Replayed bool
}

// LockAdmission 将预留、权威日志写入和确认与同一工单的停止串行化。
func (s *Service) LockAdmission(in Admission) func() {
	id := in.TicketID
	if id == "" {
		id = in.MessageID
	}
	return s.lockSettlement(id)
}

// PrepareAdmission 在权威聊天写入之前，原子预留原授权、工单、输入与其尝试。
func (s *Service) PrepareAdmission(ctx context.Context, request Admission) (binding Binding, err error) {
	if !request.Address.valid() || request.WorkChatID == "" || request.ExecutionID == "" || request.SubmissionID == "" || request.SubmissionHash == "" ||
		request.MessageID == "" || request.OwnerID == "" || request.OwnerWakerID == "" {
		return binding, status_error.BadRequest
	}
	// 恢复回址只改变当前事务尝试，重试仍从调用方提供的输入开始。
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		in := request
		input, err := s.store.Submission(tx, in.Address.Kind, in.Address.ID, in.SubmissionID)
		if err != nil {
			return err
		}
		if input.ExecutionID != "" {
			binding, err = s.replayAdmission(tx, in, input)
			return err
		}
		var ticket models.WorkTicket
		var attempt models.WorkTicketAttempt
		if in.TicketID == "" {
			ticket, attempt, err = s.prepareTicket(tx, in)
		} else {
			ticket, attempt, err = s.prepareContinuation(tx, &in)
		}
		if err != nil {
			return err
		}
		input = models.WorkTicketInput{
			ExecutionID: in.ExecutionID, TicketID: ticket.ID, Generation: attempt.Generation,
			OriginKind: in.Address.Kind, OriginID: in.Address.ID, SubmissionID: in.SubmissionID, SubmissionHash: in.SubmissionHash,
			MessageID: in.MessageID, MainReplyMessageID: in.MainReplyMessageID, WorkChatID: in.WorkChatID, SourceMessageID: in.SourceMessageID,
			ConsumesDelegationReturns: in.consumesDelegationReturns(),
			DelegationReplyID:         in.DelegationReplyID,
			DelegationQuestionID:      in.DelegationQuestionID,
			OriginReplyDigest:         in.OriginReplyDigest,
			OriginReply:               in.OriginReply,
			EventSubscription:         in.EventSubscription,
			EventDeliveryID:           in.EventDeliveryID,
		}
		if err := s.store.CreateInput(tx, input); err != nil {
			return err
		}
		binding = inputBinding(ticket, input, false)
		return nil
	})
	return binding, err
}

func inputBinding(ticket models.WorkTicket, input models.WorkTicketInput, replayed bool) Binding {
	return Binding{Ticket: ticket, WorkTicketInput: input, Replayed: replayed}
}

func (in Admission) consumesDelegationReturns() bool {
	return in.ResumeAfterExecutionID != "" && in.DelegationReplyID == "" && in.DelegationQuestionID == ""
}

func (s *Service) replayAdmission(ctx context.Context, in Admission, input models.WorkTicketInput) (Binding, error) {
	ticket, err := s.store.Ticket(ctx, input.TicketID)
	if err != nil {
		return Binding{}, err
	}
	if ticket.ID == "" || !in.MatchesScope(ticket) || input.SubmissionHash != in.SubmissionHash ||
		input.ConsumesDelegationReturns != in.consumesDelegationReturns() || input.DelegationReplyID != in.DelegationReplyID ||
		input.DelegationQuestionID != in.DelegationQuestionID || input.OriginReplyDigest != in.OriginReplyDigest ||
		input.EventDeliveryID != in.EventDeliveryID ||
		(in.TicketID != "" && in.TicketID != ticket.ID) ||
		(in.TicketID == "" && input.MessageID != ticket.ID) {
		return Binding{}, status_error.CreateRequestConflict
	}
	// 权威日志尚无回执时，宿主只能用预留的身份重试写入。
	if input.ConfirmedAt == nil && (input.ExecutionID != in.ExecutionID || input.MessageID != in.MessageID || input.SourceMessageID != in.SourceMessageID) {
		return Binding{}, status_error.CreateRequestConflict
	}
	if input.ConfirmedAt == nil && (ticket.ParentTicketID != "" || ticket.IsTeamOwnedMainRoot()) {
		// 未完成的同键重投仍会写入工作来源，必须再次核对执行人和整条委派。
		if err := s.authorizeDelegationChain(ctx, ticket); err != nil {
			return Binding{}, err
		}
	}
	return inputBinding(ticket, input, true), nil
}

// authorizeRootInput 接收执行层已经打开的 Chat 和项目范围。团队主会话在同一次接纳中已核对执行人。
func (s *Service) authorizeRootInput(ctx context.Context, ticket models.WorkTicket) error {
	if ticket.OriginKind == constants.WorkTicketOriginChat && ticket.OriginID != ticket.WorkChatID {
		return status_error.WorkTicketCannotContinue
	}
	switch ticket.OwnerKind {
	case "waker":
		if ticket.OwnerID == ticket.OwnerWakerID {
			return nil
		}
	case "team":
		if ticket.OriginKind == constants.WorkTicketOriginMain {
			if _, ok := teamwork.MainAdmissionLead(ctx, ticket.OwnerID, ticket.WorkChatID, ticket.OwnerWakerID); ok {
				return nil
			}
		}
		allowed, err := s.store.TeamAuthorizesTicket(ctx, ticket)
		if err != nil || allowed {
			return err
		}
	}
	return status_error.WorkTicketCannotContinue
}

// authorizeStoredTicket 用于恢复、委派和移交。此时需要从持久记录取得原来源和上级授权。
func (s *Service) authorizeStoredTicket(ctx context.Context, ticket models.WorkTicket) error {
	allowed, err := s.store.Authorizes(ctx, ticket, ticket.Generation == 0)
	if err != nil {
		return err
	}
	if !allowed {
		if ticket.ParentTicketID != "" {
			return status_error.WorkTicketAttemptUnavailable
		}
		return status_error.WorkTicketCannotContinue
	}
	if ticket.ParentTicketID != "" {
		_, err = s.ancestorPath(ctx, ticket)
	}
	return err
}

// authorizeContinuation 按唤醒来源选择一条授权路径。父单收件时 delegationResume 已检查本单和父链。
func (s *Service) authorizeContinuation(ctx context.Context, ticket models.WorkTicket, previous models.WorkTicketInput, in Admission) error {
	if in.ResumeAfterExecutionID == "" {
		if ticket.ParentTicketID != "" || ticket.Transferred || in.EventDeliveryID != "" {
			return s.authorizeStoredTicket(ctx, ticket)
		}
		return s.authorizeRootInput(ctx, ticket)
	}
	if ticket.CurrentExecutionID != in.ResumeAfterExecutionID || previous.Generation != ticket.Generation || previous.TicketID != ticket.ID {
		return status_error.WorkTicketAttemptUnavailable
	}
	if id := in.DelegationReplyID; id != "" {
		if in.ExecutionID != id || in.MessageID != id || in.SubmissionID != id {
			return status_error.WorkTicketAttemptUnavailable
		}
		reply, err := s.store.Report(ctx, id)
		if err != nil {
			return err
		}
		if !pendingReply(ticket, reply) {
			return status_error.WorkTicketAttemptUnavailable
		}
		return s.authorizeStoredTicket(ctx, ticket)
	}
	resume, err := s.delegationResume(ctx, ticket, previous)
	if err != nil {
		return err
	}
	if len(resume.Reports) == 0 || resume.QuestionID != in.DelegationQuestionID {
		return status_error.WorkTicketAttemptUnavailable
	}
	if resume.QuestionID != "" {
		id := DelegationQuestionExecutionID(ticket, resume.QuestionID)
		if in.ExecutionID != id || in.MessageID != id || in.SubmissionID != id {
			return status_error.WorkTicketAttemptUnavailable
		}
	}
	return nil
}

func (s *Service) prepareTicket(ctx context.Context, in Admission) (models.WorkTicket, models.WorkTicketAttempt, error) {
	ticket := models.WorkTicket{
		ID: in.MessageID, OriginKind: in.Address.Kind, OriginID: in.Address.ID,
		WorkChatID: in.WorkChatID, OwnerKind: in.OwnerKind, OwnerID: in.OwnerID,
		OwnerWakerID: in.OwnerWakerID, ProjectID: in.ProjectID, ProjectScope: in.ProjectScope, WorkingDirectory: in.WorkingDirectory,
		AllowedDirectories: slices.Clone(in.AllowedDirectories), PermissionLevel: in.PermissionLevel,
		Status: constants.WorkTicketStatusActive, PendingExecutionID: in.ExecutionID,
	}
	if err := s.authorizeRootInput(ctx, ticket); err != nil {
		return ticket, models.WorkTicketAttempt{}, err
	}
	if err := s.store.CreateTicket(ctx, &ticket); err != nil {
		return ticket, models.WorkTicketAttempt{}, err
	}
	attempt, err := s.createAttempt(ctx, ticket)
	return ticket, attempt, err
}

func (s *Service) prepareContinuation(ctx context.Context, in *Admission) (models.WorkTicket, models.WorkTicketAttempt, error) {
	ticket, err := s.store.Ticket(ctx, in.TicketID)
	if err != nil {
		return ticket, models.WorkTicketAttempt{}, err
	}
	if ticket.ID == "" || ticketAddress(ticket) != in.Address {
		return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketNotFound
	}
	if pendingTransferAdmission(ticket, in.ExecutionID) {
		return s.prepareTransferredAdmission(ctx, ticket, *in)
	}
	if ticket.ParentTicketID != "" && ticket.Generation == 0 {
		if in.DelegationSourceGeneration != 0 && in.DelegationSourceGeneration != ticket.ParentGeneration {
			return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketAttemptUnavailable
		}
		managedOnly := len(in.AllowedDirectories) == 0 || len(in.AllowedDirectories) == 1 && in.AllowedDirectories[0] == in.WorkingDirectory
		if ticket.Status != constants.WorkTicketStatusActive || ticket.PendingExecutionID != "" || ticket.ID != in.MessageID ||
			ticket.ID != in.ExecutionID || ticket.ID != in.SubmissionID || ticket.WorkChatID != in.WorkChatID ||
			ticket.OwnerKind != in.OwnerKind || ticket.OwnerID != in.OwnerID || ticket.OwnerWakerID != in.OwnerWakerID ||
			in.ProjectID != "" || in.ProjectScope != "" || !managedOnly || in.PermissionLevel != queuedDelegationPermission(ticket) ||
			(ticket.WorkingDirectory != "" && ticket.WorkingDirectory != in.WorkingDirectory) {
			return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketCannotContinue
		}
		next := ticket
		next.PendingExecutionID, next.WorkingDirectory, next.UpdatedAt = in.ExecutionID, in.WorkingDirectory, ticketTime(ticket)
		next.AllowedDirectories = slices.Clone(in.AllowedDirectories)
		next.PermissionLevel = in.PermissionLevel
		if err := s.authorizeDelegationChain(ctx, next); err != nil {
			return ticket, models.WorkTicketAttempt{}, err
		}
		attempt, err := s.createAttempt(ctx, ticket)
		if err != nil {
			return ticket, attempt, err
		}
		return next, attempt, s.store.ReserveDelegationExecution(ctx, ticket, next)
	}
	if ticket.Status == constants.WorkTicketStatusStopped || ticket.PendingExecutionID != "" || ticket.Generation == 0 || !in.MatchesScope(ticket) {
		return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketCannotContinue
	}
	// 接纳事务已经持有当前工单，续办无需在外层再查来源、消息和上一轮。
	if in.ReferencedExecutionID != "" && in.ReferencedExecutionID != ticket.CurrentExecutionID {
		return ticket, models.WorkTicketAttempt{}, status_error.CreateRequestInProgress
	}
	if ticket.AwaitingDelegationReturns && (in.EventDeliveryID != "" ||
		in.Address.Kind == constants.WorkTicketOriginMain && !ticket.Transferred && in.ResumeAfterExecutionID == "") {
		return ticket, models.WorkTicketAttempt{}, status_error.CreateRequestInProgress
	}
	if in.EventDeliveryID != "" {
		delivery, err := s.store.EventDelivery(ctx, in.EventDeliveryID)
		if err != nil {
			return ticket, models.WorkTicketAttempt{}, err
		}
		if delivery.ID == "" || delivery.TicketID != ticket.ID || delivery.ExecutionID != "" || delivery.ErrorCode != "" ||
			ticket.CurrentExecutionID != in.EventPreviousExecutionID || ticket.Status == constants.WorkTicketStatusCompleted ||
			(delivery.RecoveryAfterExecutionID != "" && ticket.CurrentExecutionID != delivery.RecoveryAfterExecutionID) ||
			in.SubmissionID != EventDispatchIdentity(delivery) || in.ExecutionID != EventDispatchIdentity(delivery) {
			return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketAttemptUnavailable
		}
		if delivery.WaitID != "" {
			wait, err := s.store.EventWait(ctx, delivery.WaitID)
			if err != nil {
				return ticket, models.WorkTicketAttempt{}, err
			}
			if wait.TicketID != ticket.ID || wait.WakeDeliveryID != delivery.ID ||
				(delivery.Retry == 0 && (wait.Generation != ticket.Generation || wait.ExecutionID != ticket.CurrentExecutionID)) {
				return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketAttemptUnavailable
			}
		}
	}
	previous, err := s.store.Input(ctx, ticket.CurrentExecutionID)
	if err != nil {
		return ticket, models.WorkTicketAttempt{}, err
	}
	if previous.FinishedAt == nil {
		if in.ResumeAfterExecutionID != "" {
			return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketAttemptUnavailable
		}
		return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketCannotContinue
	}
	if err := s.authorizeContinuation(ctx, ticket, previous, *in); err != nil {
		return ticket, models.WorkTicketAttempt{}, err
	}
	// 宿主唤醒与事件续跑沿用上一轮已有的回址，不再反查公开消息或重复读取工单输入。
	if in.Address.Kind == constants.WorkTicketOriginMain && (in.ResumeAfterExecutionID != "" || in.EventPreviousExecutionID != "") {
		if previous.ConfirmedAt == nil || previous.TicketID != ticket.ID || previous.WorkChatID != in.WorkChatID {
			return ticket, models.WorkTicketAttempt{}, status_error.WorkTicketAttemptUnavailable
		}
		in.MainReplyMessageID = previous.MainReplyMessageID
	}
	attempt, err := s.store.Attempt(ctx, ticket.ID, previous.Generation)
	if err != nil {
		return ticket, attempt, err
	}
	switch attempt.Status {
	case constants.WorkTicketAttemptStatusEnded:
		attempt, err = s.createAttempt(ctx, ticket)
	case constants.WorkTicketAttemptStatusRunning:
	default:
		return ticket, attempt, status_error.WorkTicketAttemptUnavailable
	}
	if err != nil {
		return ticket, attempt, err
	}
	next := ticket
	next.PendingExecutionID = in.ExecutionID
	return next, attempt, s.store.ChangeTicket(ctx, ticket, next)
}

// MatchesScope 在准备和提交两个时点用同一规则比较原接单人、工作目录与权限。
// 这里只比较给定快照。提交事务负责取回当前工单并检查是否仍可续办。
func (in *Admission) MatchesScope(ticket models.WorkTicket) bool {
	return ticket.WorkChatID == in.WorkChatID && ticket.OwnerKind == in.OwnerKind && ticket.OwnerID == in.OwnerID &&
		ticket.OwnerWakerID == in.OwnerWakerID && ticket.ProjectID == in.ProjectID && ticket.ProjectScope == in.ProjectScope &&
		ticket.WorkingDirectory == in.WorkingDirectory && ticket.PermissionLevel == in.PermissionLevel &&
		slices.Equal(ticket.AllowedDirectories, in.AllowedDirectories)
}

func (s *Service) createAttempt(ctx context.Context, ticket models.WorkTicket) (models.WorkTicketAttempt, error) {
	attempt := models.WorkTicketAttempt{TicketID: ticket.ID, Generation: ticket.Generation + 1, Status: constants.WorkTicketAttemptStatusPending}
	return attempt, s.store.CreateAttempt(ctx, attempt)
}

// ConfirmAdmission 直接消费预留回执。更新条件保护代次和待执行身份，只有并发确认或重投才需读取已确认回执。
func (s *Service) ConfirmAdmission(ctx context.Context, binding Binding) error {
	if binding.ConfirmedAt != nil {
		return nil
	}
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		return s.confirmAdmission(tx, binding.Ticket, binding.WorkTicketInput, false)
	})
	if !errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
		return err
	}
	receipt, readErr := s.store.Input(ctx, binding.ExecutionID)
	if readErr != nil {
		return readErr
	}
	if receipt.ConfirmedAt != nil && matchesBinding(receipt, binding) {
		return nil
	}
	return err
}

// ConfirmExecution 仅供持有日志回执、没有预留对象的恢复入口。已确认且未结束时无需再次加载工单。
func (s *Service) ConfirmExecution(ctx context.Context, executionID string, status ...constants.ExecutionStatus) error {
	finishing := len(status) > 0 && terminalExecution(status[0])
	var binding Binding
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		binding = Binding{}
		input, err := s.store.Input(tx, executionID)
		if err != nil || input.ExecutionID == "" || input.FinishedAt != nil || input.ConfirmedAt != nil && !finishing {
			return err
		}
		ticket, err := s.store.Ticket(tx, input.TicketID)
		if err != nil {
			return err
		}
		if input.ConfirmedAt == nil {
			if err := s.confirmAdmission(tx, ticket, input, true); err != nil {
				return err
			}
		}
		if finishing {
			binding = inputBinding(ticket, input, true)
		}
		return nil
	})
	if err != nil || binding.ExecutionID == "" {
		return err
	}
	return s.FinishTurn(ctx, binding, status[0])
}

func matchesBinding(input models.WorkTicketInput, binding Binding) bool {
	return input.ExecutionID != "" && input.ExecutionID == binding.ExecutionID && input.TicketID == binding.Ticket.ID &&
		input.Generation == binding.Generation
}

// confirmAdmission 区分正在申请执行的提交和日志中已接纳的历史事实。只有恢复时可以将撤权的原执行直接结算为受阻。
func (s *Service) confirmAdmission(ctx context.Context, ticket models.WorkTicket, input models.WorkTicketInput, recovering bool) error {
	if ticket.ID == "" || ticket.ID != input.TicketID || ticket.PendingExecutionID != input.ExecutionID || ticket.Status == constants.WorkTicketStatusStopped {
		return status_error.WorkTicketAttemptUnavailable
	}
	// 用户直发的根单沿用入口授权。消费回件的父单与子单一样由调度器独立唤醒，激活时要确认委派资格。
	if recovering || ticket.ParentTicketID != "" || ticket.AwaitingDelegationReturns || awaitingTransferOwner(ticket) {
		if err := s.authorizeStoredTicket(ctx, ticket); err != nil {
			if recovering && delegationAuthorizationRejected(err) {
				return s.recordRevokedAdmission(ctx, ticket, input, err)
			}
			return err
		}
	}
	if input.Generation > ticket.Generation || pendingTransferAdmission(ticket, input.ExecutionID) {
		attempt := models.WorkTicketAttempt{TicketID: ticket.ID, Generation: input.Generation, Status: constants.WorkTicketAttemptStatusPending}
		if err := s.store.ChangeAttempt(ctx, attempt, constants.WorkTicketAttemptStatusRunning); err != nil {
			return err
		}
	}
	next, err := s.recordAcceptedInput(ctx, ticket, input)
	if err != nil {
		return err
	}
	next.Status, next.DelegationFailed = constants.WorkTicketStatusActive, false
	if input.ConsumesDelegationReturns {
		next.AwaitingDelegationReturns = false
	}
	if input.DelegationReplyID != "" {
		// 预留已绑定待答复的记录，按工单和未消费状态一次认领。
		reply := models.WorkTicketReport{ID: input.DelegationReplyID, TicketID: ticket.ID, MessageID: input.MessageID}
		if err := s.store.ConfirmReport(ctx, reply); err != nil {
			return err
		}
	}
	if input.Generation > ticket.Generation {
		next.Summary = ""
		if ticket.Transferred && next.AwaitingDelegationReturns {
			if err := s.store.TransferDelegations(ctx, ticket.ID, ticket.Generation, input.Generation); err != nil {
				return err
			}
		}
	}
	if err := s.store.ChangeTicket(ctx, ticket, next); err != nil {
		return err
	}
	if input.EventSubscription != nil {
		subscription := *input.EventSubscription
		subscription.TicketID = ticket.ID
		if err := s.confirmEventSubscription(ctx, subscription); err != nil {
			return err
		}
	}
	if input.EventDeliveryID != "" {
		if err := s.store.SettleEventDelivery(ctx, input.EventDeliveryID, input.ExecutionID, ""); err != nil {
			return err
		}
	}
	s.notify(ctx, ticketAddress(ticket))
	return nil
}

// recordAcceptedInput 只记录来源已接纳的身份与代次。调用方在同一事务决定工单进入执行还是直接受阻。
func (s *Service) recordAcceptedInput(ctx context.Context, ticket models.WorkTicket, input models.WorkTicketInput) (models.WorkTicket, error) {
	if ticket.WorkChatID != input.WorkChatID || input.Generation < ticket.Generation || input.Generation > ticket.Generation+1 {
		return ticket, status_error.WorkTicketAttemptUnavailable
	}
	now := ticketTime(ticket)
	input.ConfirmedAt = &now
	if err := s.store.ChangeInput(ctx, input); err != nil {
		return ticket, err
	}
	ticket.PendingExecutionID, ticket.CurrentExecutionID = "", input.ExecutionID
	ticket.Generation, ticket.UpdatedAt = input.Generation, now
	return ticket, nil
}

// recordRevokedAdmission 只补齐已发生的接纳，不激活尝试、不确认业务答复或触发下一轮。
func (s *Service) recordRevokedAdmission(ctx context.Context, ticket models.WorkTicket, input models.WorkTicketInput, cause error) error {
	if ticket.ParentTicketID == "" {
		removed, err := s.teamRootActorRemoved(ctx, ticket)
		if err != nil {
			return err
		}
		if !removed {
			return cause
		}
	}
	recorded, err := s.recordAcceptedInput(ctx, ticket, input)
	if err != nil {
		return err
	}
	if err := s.store.ChangeTicket(ctx, ticket, recorded); err != nil {
		return err
	}
	_, err = s.blockRevokedDelegation(ctx, recorded, delegationLaunchBlocker(cause), 0)
	return err
}

// AbortAdmission 仅供宿主确认原日志未接纳时撤销未公开的预留。
func (s *Service) AbortAdmission(ctx context.Context, binding Binding) error {
	return s.tx.Transaction(ctx, func(tx context.Context) error {
		input, err := s.store.Input(tx, binding.ExecutionID)
		if err != nil || input.ExecutionID == "" {
			return err
		}
		if !matchesBinding(input, binding) || input.ConfirmedAt != nil {
			return status_error.WorkTicketAttemptUnavailable
		}
		ticket, err := s.store.Ticket(tx, input.TicketID)
		if err != nil {
			return err
		}
		if ticket.ID == "" || ticket.PendingExecutionID != input.ExecutionID {
			return status_error.WorkTicketAttemptUnavailable
		}
		return s.store.AbortAdmission(tx, ticket, input)
	})
}

// ReconcileDelegationAdmission 先核对已预留的委派执行，再决定确认接纳还是释放预留。
func (s *Service) ReconcileDelegationAdmission(ctx context.Context, observed models.WorkTicket,
	read func(context.Context, string, string) (*models.Execution, error),
) error {
	defer s.lockSettlement(observed.ID)()
	ticket, err := s.store.Ticket(ctx, observed.ID)
	if err != nil || ticket.PendingExecutionID == "" || ticket.PendingExecutionID != observed.PendingExecutionID {
		return err
	}
	input, err := s.store.Input(ctx, ticket.PendingExecutionID)
	if err != nil {
		return err
	}
	if input.TicketID != ticket.ID || input.WorkChatID != ticket.WorkChatID || input.ConfirmedAt != nil {
		return status_error.WorkTicketAttemptUnavailable
	}
	receipt, err := read(ctx, input.WorkChatID, input.SubmissionID)
	if err != nil && !util.HasStatusCode(err, status_error.ChatNotFound) {
		return err
	}
	binding := inputBinding(ticket, input, false)
	if receipt == nil {
		return s.AbortAdmission(ctx, binding)
	}
	if receipt.ID != input.ExecutionID || receipt.ChatID != input.WorkChatID || receipt.SubmissionHash != input.SubmissionHash {
		return status_error.ChatLogCorrupted
	}
	// 这里只对账接纳，原生终态由未结束回合的恢复步骤在释放结算锁后处理。
	return s.tx.Transaction(ctx, func(tx context.Context) error {
		return s.confirmAdmission(tx, ticket, input, true)
	})
}
