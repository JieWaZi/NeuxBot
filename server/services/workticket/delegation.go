package workticket

import (
	"context"
	"errors"
	"slices"
	"sort"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

const (
	maximumDelegationDepth = 12
	maximumDirectChildren  = 32
	maximumDelegationText  = 16 << 10
	delegationStoppedText  = "The delegated work was stopped before delivering a result."
)

// DelegationInput 是宿主解析目标后冻结的本次私有委派。
type DelegationInput struct {
	// RequestID 是父执行本次能力调用的稳定键。
	RequestID string
	// Target 是目标主体拥有的主会话地址，仅用来核对私有来源。
	Target Address
	// OwnerKind 表示目标主体为伙伴或团队。
	OwnerKind string
	// OwnerID 定位目标主体。
	OwnerID string
	// OwnerWakerID 是实际执行的目标伙伴。
	OwnerWakerID string
	// WorkChatID 是目标自己独立的工作来源，宿主已经预留。
	WorkChatID string
	// Content 是需要完成的目标。
	Content string
	// Context 是明确转交的纯文本背景。
	Context string
	// QuestionOnly 标记可在确定失败时释放依赖的问答子单。
	QuestionOnly bool
	// Difficulty 是发起者为本次委派选择的难度档位。
	Difficulty string
	// Model 是宿主在接纳时解析的受托伙伴模型配置。
	Model *models.WakerDefaultModel
	// PermissionLevel 是宿主为直接受托伙伴解析的默认权限。
	PermissionLevel constants.PermissionLevel
	// ResolveTarget 在派单事务内解析并预留受托来源。
	ResolveTarget func(context.Context) (DelegationInput, error)
}

// DelegationID 从当前承诺的父执行与能力请求键派生子单和来源预留身份。
func DelegationID(parent Binding, requestID string) string {
	return (requestidempotency.Identity{ID: strings.TrimSpace(requestID)}).ResourceID(constants.WorkTicketDelegateOperation, parent.Ticket.ID, parent.ExecutionID)
}

// DelegationReceipt 只查该父绑定曾经提交的同一委派。
func (s *Service) DelegationReceipt(ctx context.Context, parent Binding, requestID string) (models.WorkTicket, error) {
	input, err := s.store.Input(ctx, parent.ExecutionID)
	if err != nil {
		return models.WorkTicket{}, err
	}
	if !matchesBinding(input, parent) || input.ConfirmedAt == nil {
		return models.WorkTicket{}, status_error.AgentReceiptNotFound
	}
	row, err := s.store.Ticket(ctx, DelegationID(parent, requestID))
	if err == nil && (row.ID == "" || row.ParentTicketID != parent.Ticket.ID) {
		err = status_error.AgentReceiptNotFound
	}
	return row, err
}

// Delegate 原子记录子单、直接父代次和原始启动意图。
func (s *Service) Delegate(ctx context.Context, parent Binding, in DelegationInput) (child models.WorkTicket, err error) {
	in.RequestID, in.Content, in.Context = strings.TrimSpace(in.RequestID), strings.TrimSpace(in.Content), strings.TrimSpace(in.Context)
	if parent.Ticket.ID == "" || parent.ExecutionID == "" || in.RequestID == "" || len(in.RequestID) > 64 ||
		in.Content == "" || len(in.Content)+len(in.Context) > maximumDelegationText ||
		!utf8.ValidString(in.Content) || !utf8.ValidString(in.Context) || in.OwnerID == "" ||
		(in.OwnerKind != "waker" && in.OwnerKind != "team") {
		return child, status_error.BadRequest
	}
	parameters := []any{in.OwnerKind, in.OwnerID, in.Target, in.OwnerWakerID, in.WorkChatID, in.Content, in.Context, in.QuestionOnly}
	switch in.Difficulty {
	case "":
	case "simple", "complex", "extreme":
		parameters = append(parameters, in.Difficulty)
	default:
		return child, status_error.BadRequest
	}
	identity, err := requestidempotency.New(in.RequestID, parameters)
	if err != nil {
		return child, err
	}
	id := DelegationID(parent, in.RequestID)
	defer s.lockSettlement(parent.Ticket.ID)()
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		input, err := s.store.Input(tx, parent.ExecutionID)
		if err != nil {
			return err
		}
		if !matchesBinding(input, parent) || input.ConfirmedAt == nil {
			return status_error.WorkTicketAttemptUnavailable
		}
		child, err = s.store.Ticket(tx, id)
		if err != nil {
			return err
		}
		if child.ID != "" {
			if child.ParentTicketID != parent.Ticket.ID || child.ParentExecutionID != parent.ExecutionID {
				return status_error.CreateRequestConflict
			}
			if child.DelegationRequestDigest != "" {
				if child.DelegationRequestDigest == identity.Hash {
					return nil
				}
				return status_error.CreateRequestConflict
			}
			// 旧子单仍可按原始目标主体和正文重放。旧记录的精确来源只适用于调用者已经给出来源的情况。
			if child.OwnerKind != in.OwnerKind || child.OwnerID != in.OwnerID || child.DelegationContent != in.Content ||
				child.DelegationContext != in.Context || child.QuestionOnly != in.QuestionOnly || child.DelegationDifficulty != in.Difficulty ||
				(in.ResolveTarget == nil && (ticketAddress(child) != in.Target || child.OwnerWakerID != in.OwnerWakerID || child.WorkChatID != in.WorkChatID)) {
				return status_error.CreateRequestConflict
			}
			return nil
		}
		current, err := s.reportTicket(tx, parent, input)
		if err != nil {
			return err
		}
		target := in
		if in.ResolveTarget != nil {
			target, err = in.ResolveTarget(tx)
			if err != nil {
				return err
			}
		}
		if !target.Target.valid() || target.Target.Kind != constants.WorkTicketOriginMain || target.WorkChatID == "" || target.OwnerID == "" ||
			target.OwnerWakerID == "" || target.OwnerKind != in.OwnerKind || target.OwnerID != in.OwnerID {
			return status_error.BadRequest
		}
		children, err := s.store.Delegations(tx, current.ID, current.Generation, "", maximumDirectChildren)
		if err != nil {
			return err
		}
		if len(children) >= maximumDirectChildren {
			return status_error.WorkTicketCannotContinue
		}
		permission := target.PermissionLevel
		configuredPermission := constants.SelectablePermissionLevel(permission)
		if !configuredPermission {
			permission = constants.DefaultChatPermissionLevel
		}
		child = models.WorkTicket{ID: id, ParentTicketID: current.ID, ParentGeneration: current.Generation,
			ParentExecutionID: input.ExecutionID, DelegatorWakerID: current.OwnerWakerID,
			OriginKind: target.Target.Kind, OriginID: target.Target.ID, WorkChatID: target.WorkChatID, OwnerKind: target.OwnerKind, OwnerID: target.OwnerID,
			OwnerWakerID: target.OwnerWakerID, Status: constants.WorkTicketStatusActive, PermissionLevel: permission,
			DelegationContent: in.Content, DelegationContext: in.Context, DelegationRequestDigest: identity.Hash, QuestionOnly: in.QuestionOnly,
			DelegationDifficulty: in.Difficulty, DelegationModel: target.Model, DelegationPermissionExplicit: configuredPermission}
		if err := s.authorizeDelegationChain(tx, child); err != nil {
			return err
		}
		if err := s.store.CreateTicket(tx, &child); err != nil {
			return err
		}
		if current.AwaitingDelegationReturns {
			return nil
		}
		next := current
		next.AwaitingDelegationReturns, next.UpdatedAt = true, ticketTime(current)
		return s.store.ChangeTicket(tx, current, next)
	})
	return child, err
}

// Delegation 验证私有目标和所有祖先仍允许原委派执行。
func (s *Service) Delegation(ctx context.Context, id string) (row models.WorkTicket, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		row, err = s.store.Ticket(tx, id)
		if err != nil {
			return err
		}
		if row.ParentTicketID == "" || row.Status == constants.WorkTicketStatusStopped {
			return status_error.WorkTicketAttemptUnavailable
		}
		return s.authorizeDelegationChain(tx, row)
	})
	return row, err
}

// DelegationLaunch 保存待派发子单及发出委派时已确认的父输入。
type DelegationLaunch struct {
	// Ticket 是尚未接纳的耐久子单。
	Ticket models.WorkTicket
	// ParentInput 定位父执行的权威日志，缺少原身份或父单已移交时为空。
	ParentInput models.WorkTicketInput
}

// PendingDelegations 按原身份分页返回仍获授权但尚未确认接纳的子单。
func (s *Service) PendingDelegations(ctx context.Context, after string, limit int) ([]DelegationLaunch, error) {
	if limit < 1 || limit > 100 {
		return nil, status_error.BadRequest
	}
	var eligible []DelegationLaunch
	var parentExecutions []string
	var failures error
	for len(eligible) < limit {
		rows, err := s.store.PendingDelegations(ctx, after, limit-len(eligible))
		if err != nil {
			return nil, errors.Join(failures, err)
		}
		if len(rows) == 0 {
			break
		}
		for _, row := range rows {
			after = row.ID
			checked, err := s.Delegation(ctx, row.ID)
			if delegationAuthorizationRejected(err) {
				launch := DelegationLaunch{Ticket: row}
				if row.PendingExecutionID != "" {
					eligible = append(eligible, launch)
					continue
				}
				_, err := s.BlockRejectedDelegation(ctx, launch, err)
				failures = errors.Join(failures, err)
				continue
			}
			if err != nil {
				failures = errors.Join(failures, err)
				continue
			}
			if checked.Generation != 0 {
				continue
			}
			if checked.ParentExecutionID != "" {
				parentExecutions = append(parentExecutions, checked.ParentExecutionID)
			}
			checked.PermissionLevel = queuedDelegationPermission(checked)
			eligible = append(eligible, DelegationLaunch{Ticket: checked})
		}
	}
	inputs, err := s.store.ConfirmedInputs(ctx, parentExecutions)
	if err != nil {
		return nil, errors.Join(failures, err)
	}
	byExecution := make(map[string]models.WorkTicketInput, len(inputs))
	for _, input := range inputs {
		byExecution[input.ExecutionID] = input
	}
	for i := range eligible {
		child := eligible[i].Ticket
		if input, ok := byExecution[child.ParentExecutionID]; ok && input.TicketID == child.ParentTicketID && input.Generation == child.ParentGeneration {
			eligible[i].ParentInput = input
		}
	}
	return eligible, failures
}

// queuedDelegationPermission 让旧版尚未预留执行的委派使用当前默认权限。
func queuedDelegationPermission(ticket models.WorkTicket) constants.PermissionLevel {
	if !ticket.DelegationPermissionExplicit && ticket.Generation == 0 && ticket.PendingExecutionID == "" && ticket.PermissionLevel == constants.PermissionLevelAuto {
		return constants.DefaultChatPermissionLevel
	}
	return ticket.PermissionLevel
}

// BlockRejectedDelegation 保存确定无法接纳的子单，并将宿主原因交还可继续的父单。
func (s *Service) BlockRejectedDelegation(ctx context.Context, launch DelegationLaunch, cause error) (bool, error) {
	reason := delegationLaunchBlocker(cause)
	if reason == "" {
		return false, nil
	}
	defer s.lockSettlement(launch.Ticket.ID)()
	var handled bool
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		handled = false
		ticket, err := s.store.Ticket(tx, launch.Ticket.ID)
		if err != nil {
			return err
		}
		if ticket.PendingExecutionID != "" && ticket.Generation == 0 {
			return nil
		}
		if ticket.ParentTicketID == "" || ticket.Generation != 0 ||
			ticket.Status != constants.WorkTicketStatusActive || ticket.ParentGeneration != launch.Ticket.ParentGeneration {
			handled = true
			return nil
		}
		if err := s.authorizeDelegationChain(tx, ticket); err != nil && !delegationAuthorizationRejected(err) {
			return err
		}
		_, err = s.blockDelegation(tx, ticket, reason)
		handled = err == nil
		return err
	})
	return handled && err == nil, err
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
		ready, err := s.delegationResume(tx, ticket)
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
		input, err := s.store.Input(tx, ticket.CurrentExecutionID)
		if err != nil {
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

func delegationAuthorizationRejected(err error) bool {
	return errors.Is(err, status_error.WorkTicketAttemptUnavailable) || errors.Is(err, status_error.WorkTicketCannotContinue) ||
		errors.Is(err, status_error.AgentOperationForbidden)
}

func delegationLaunchBlocker(err error) string {
	if err == nil || errors.Is(err, context.Canceled) || util.HasStatusCode(err, status_error.DatabaseOperationCancelled) ||
		util.HasStatusCode(err, status_error.DatabaseBusy) || util.HasStatusCode(err, status_error.DatabaseError) || util.HasStatusCode(err, status_error.Conflict) ||
		util.HasStatusCode(err, status_error.CreateRequestInProgress) || util.HasStatusCode(err, status_error.ChatHasActiveExecution) ||
		util.HasStatusCode(err, status_error.ChatLogNativeOutcomePending) {
		return ""
	}
	if util.HasStatusCode(err, status_error.RuntimeModelSelectionFailed) {
		return "The receiving agent could not select an available model. The delegated prompt was not sent."
	}
	if util.HasStatusCode(err, status_error.RuntimePolicyUnsupported) {
		return "The runtime does not support the required execution policy. The delegated prompt was not sent."
	}
	if delegationAuthorizationRejected(err) {
		return "The receiving partner no longer has permission to perform this delegated work."
	}
	if transferLaunchBlocker(err) != "" {
		return "The receiving partner's runtime or account is unavailable. The delegated prompt was not sent."
	}
	return "The receiving agent could not start the delegated work. No result is available."
}

// blockDelegation 只保存宿主确认的阻碍；子单旧正文不会作为撤权后的消息公开。
func (s *Service) blockDelegation(ctx context.Context, ticket models.WorkTicket, reason string) (models.WorkTicket, error) {
	if ticket.Generation != 0 {
		if err := s.endAttempt(ctx, ticket.ID, ticket.Generation); err != nil {
			return ticket, err
		}
	}
	var report models.WorkTicketReport
	if ticket.CurrentExecutionID != "" && ticket.Summary == reason {
		var err error
		report, err = s.store.DelegationBlocker(ctx, ticket)
		if err != nil {
			return ticket, err
		}
	}
	if report.ID == "" {
		if err := s.writeDelegationOutcome(ctx, ticket, constants.WorkTicketStatusBlocked, reason); err != nil {
			return ticket, err
		}
	}
	next := ticket
	next.Status, next.Summary, next.UpdatedAt, next.DelegationFailed = constants.WorkTicketStatusBlocked, reason, ticketTime(ticket), true
	next.PendingExecutionID, next.AwaitingDelegationReturns = "", false
	if err := s.store.ChangeTicket(ctx, ticket, next); err != nil {
		return ticket, err
	}
	s.notify(ctx, ticketAddress(ticket))
	return next, nil
}

func delegationReportKey(status constants.WorkTicketStatus) string {
	if status == constants.WorkTicketStatusStopped {
		return "\x00delegation-stopped"
	}
	return "\x00delegation-terminal"
}

func (s *Service) writeDelegationOutcome(ctx context.Context, ticket models.WorkTicket, status constants.WorkTicketStatus, reason string) error {
	executionID := delegationResultExecutionID(ticket)
	id := reportIdentity(executionID, delegationReportKey(status))
	report := models.WorkTicketReport{ID: id, MessageID: id, TicketID: ticket.ID, ExecutionID: executionID,
		Status: status, Content: reason}
	current, err := s.store.Report(ctx, id)
	if err != nil || current.ID != "" {
		return err
	}
	return s.store.CreateReport(ctx, report)
}

func delegationResultExecutionID(ticket models.WorkTicket) string {
	if ticket.CurrentExecutionID == "" {
		if ticket.Generation != 0 {
			return (requestidempotency.Identity{ID: ticket.ID}).ResourceID("work-ticket-unlaunched-delegation", strconv.FormatInt(ticket.Generation, 10))
		}
		return ticket.ID // 已预留的首次派发身份也可标识未接纳的失败。
	}
	return ticket.CurrentExecutionID
}

// DelegationReports 仅让仍获授权的直接父单读取原尝试的子单返回，可按回件身份精确读取。
func (s *Service) DelegationReports(ctx context.Context, parent Binding, reportID string) (rows []models.WorkTicketReport, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		input, err := s.store.Input(tx, parent.ExecutionID)
		if err != nil {
			return err
		}
		current, err := s.reportTicket(tx, parent, input)
		if err != nil {
			return err
		}
		if reportID != "" {
			report, err := s.store.Report(tx, reportID)
			if err != nil {
				return err
			}
			child, err := s.store.Ticket(tx, report.TicketID)
			if err != nil {
				return err
			}
			if report.ID == "" || report.ID != report.MessageID || report.ReplyToReportID != "" ||
				child.ParentTicketID != current.ID || child.ParentGeneration != current.Generation {
				return status_error.WorkTicketAttemptUnavailable
			}
			rows = []models.WorkTicketReport{report}
			return nil
		}
		children, err := s.delegationBatch(tx, current, maximumDirectChildren)
		if err != nil || len(children) == 0 {
			return err
		}
		ids := make([]string, 0, len(children))
		for _, child := range children {
			ids = append(ids, child.ID)
		}
		rows, err = s.store.DelegationReports(tx, ids, 100)
		return err
	})
	return rows, err
}

func (s *Service) authorizeDelegationChain(ctx context.Context, child models.WorkTicket) error {
	allowed, err := s.store.Authorizes(ctx, child, child.Generation == 0 || awaitingTransferOwner(child))
	if err != nil {
		return err
	}
	if !allowed {
		return status_error.WorkTicketAttemptUnavailable
	}
	current := child
	for depth := 0; current.ParentTicketID != ""; depth++ {
		if depth >= maximumDelegationDepth {
			return status_error.WorkTicketCannotContinue
		}
		parent, err := s.store.Ticket(ctx, current.ParentTicketID)
		if err != nil {
			return err
		}
		if parent.ID == "" || parent.Generation != current.ParentGeneration || parent.Status == constants.WorkTicketStatusStopped ||
			parent.Status == constants.WorkTicketStatusCompleted || settledDelegationFailure(parent) {
			return status_error.WorkTicketAttemptUnavailable
		}
		// 共享团队主会话的根单不授予跨团队派发权限；回复与重放同样验证当前成员资格。
		if parent.ParentTicketID == "" && parent.OwnerKind == "team" && parent.OriginKind == constants.WorkTicketOriginMain {
			if child.OwnerKind != "waker" {
				return status_error.AgentOperationForbidden
			}
			member, err := s.store.AuthorizesTeamDelegate(ctx, parent.OwnerID, child.OwnerWakerID)
			if err != nil {
				return err
			}
			if !member {
				return status_error.AgentOperationForbidden
			}
		}
		if sameDelegationOwner(parent, child) {
			return status_error.WorkTicketCannotContinue
		}
		// 在接手人接纳前，子单只将回件保存到原工单。接手执行仍需独立核对接单授权。
		if !awaitingTransferOwner(parent) {
			allowed, err := s.store.Authorizes(ctx, parent, false)
			if err != nil {
				return err
			}
			if !allowed {
				return status_error.WorkTicketAttemptUnavailable
			}
		}
		current = parent
	}
	return nil
}

func sameDelegationOwner(a, b models.WorkTicket) bool {
	return a.ID == b.ID || a.WorkChatID == b.WorkChatID || a.OwnerWakerID == b.OwnerWakerID ||
		(a.OwnerKind == b.OwnerKind && a.OwnerID == b.OwnerID)
}

func (s *Service) validateTransferDescendants(ctx context.Context, from, to models.WorkTicket) error {
	level := []models.WorkTicket{from}
	for depth := 0; len(level) != 0; depth++ {
		if depth > maximumDelegationDepth {
			return status_error.WorkTicketCannotContinue
		}
		var next []models.WorkTicket
		for batch := range slices.Chunk(level, 100) {
			children, err := s.store.LiveDelegationOwners(ctx, batch)
			if err != nil {
				return err
			}
			for _, child := range children {
				if sameDelegationOwner(to, child) {
					return status_error.WorkTicketCannotContinue
				}
			}
			next = append(next, children...)
		}
		level = next
	}
	return nil
}

func (s *Service) delegationBatch(ctx context.Context, parent models.WorkTicket, limit int) ([]models.WorkTicket, error) {
	excludeConsumption := ""
	if !parent.AwaitingDelegationReturns {
		// 结案和读取结果前保留当前续跑刚消费的子单。再次委派开始下一批。
		excludeConsumption = parent.CurrentExecutionID
	}
	return s.store.Delegations(ctx, parent.ID, parent.Generation, excludeConsumption, limit)
}

func (s *Service) dependencyState(ctx context.Context, parent models.WorkTicket) (hasChildren, unsettled, failedRequired bool, err error) {
	children, err := s.delegationBatch(ctx, parent, maximumDirectChildren+1)
	if err != nil {
		return false, false, false, err
	}
	if len(children) > maximumDirectChildren {
		return true, true, false, nil
	}
	for _, child := range children {
		if child.Status == constants.WorkTicketStatusCompleted {
			continue
		}
		if settledDelegationFailure(child) {
			failedRequired = failedRequired || !child.QuestionOnly
		} else {
			unsettled = true
		}
	}
	return len(children) != 0, unsettled, failedRequired, nil
}

func settledDelegationFailure(child models.WorkTicket) bool {
	return child.DelegationFailed && (child.Status == constants.WorkTicketStatusBlocked || child.Status == constants.WorkTicketStatusStopped)
}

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
		rows, err := s.store.WaitingDelegationParents(ctx, after, limit-len(ready))
		if err != nil || len(rows) == 0 {
			return ready, errors.Join(failures, err)
		}
		for _, parent := range rows {
			after = parent.ID
			var resume DelegationResume
			err := s.tx.Transaction(ctx, func(tx context.Context) error {
				resume = DelegationResume{}
				current, err := s.store.Ticket(tx, parent.ID)
				if err != nil {
					return err
				}
				if current.PendingExecutionID != "" && current.AwaitingDelegationReturns {
					resume.Ticket = current // 即使子单已经变化，仍需对账原预留。
					return nil
				}
				current, err = s.reconcileBlockedDelegatingParent(tx, current)
				if err != nil {
					return err
				}
				resume, err = s.delegationResume(tx, current)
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
func (s *Service) reconcileBlockedDelegatingParent(ctx context.Context, ticket models.WorkTicket) (models.WorkTicket, error) {
	if ticket.Status != constants.WorkTicketStatusBlocked || !ticket.AwaitingDelegationReturns || ticket.PendingExecutionID != "" {
		return ticket, nil
	}
	input, err := s.store.Input(ctx, ticket.CurrentExecutionID)
	if err != nil || input.TicketID != ticket.ID || input.Generation != ticket.Generation || input.FinishedAt == nil {
		return ticket, err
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

func (s *Service) delegationResume(ctx context.Context, parent models.WorkTicket) (DelegationResume, error) {
	var empty DelegationResume
	if !parent.AwaitingDelegationReturns || parent.Status != constants.WorkTicketStatusWaiting {
		return empty, nil
	}
	var pending models.WorkTicketInput
	if parent.PendingExecutionID != "" {
		var err error
		pending, err = s.store.Input(ctx, parent.PendingExecutionID)
		if err != nil || (!pending.ConsumesDelegationReturns && pending.DelegationQuestionID == "") {
			return empty, err
		}
	}
	input, err := s.store.Input(ctx, parent.CurrentExecutionID)
	if err != nil || input.FinishedAt == nil || input.TicketID != parent.ID || input.Generation != parent.Generation {
		return empty, err
	}
	if err := s.authorizeDelegationChain(ctx, parent); err != nil {
		if delegationAuthorizationRejected(err) {
			return empty, nil
		}
		return empty, err
	}
	children, err := s.delegationBatch(ctx, parent, maximumDirectChildren+1)
	if err != nil || len(children) == 0 || len(children) > maximumDirectChildren {
		return empty, err
	}
	finished := make(map[string]models.WorkTicket, len(children))
	for _, child := range children {
		if child.Status != constants.WorkTicketStatusCompleted && !settledDelegationFailure(child) {
			switch err = s.authorizeDelegationChain(ctx, child); {
			case child.Status == constants.WorkTicketStatusStopped && delegationAuthorizationRejected(err):
				child, err = s.reconcileDelegationOutcome(ctx, child)
			case delegationAuthorizationRejected(err):
				child, err = s.blockDelegation(ctx, child, delegationLaunchBlocker(err))
			case err == nil:
				child, err = s.reconcileDelegationOutcome(ctx, child)
			}
			if err != nil {
				return empty, err
			}
		}
		if child.Status == constants.WorkTicketStatusCompleted || settledDelegationFailure(child) {
			finished[delegationResultExecutionID(child)] = child
		}
	}
	if len(finished) == len(children) && pending.DelegationQuestionID == "" {
		reports, err := s.delegationResults(ctx, finished)
		if err != nil || len(reports) != len(children) {
			return empty, err
		}
		return DelegationResume{Ticket: parent, Reports: reports}, nil
	}
	if pending.ConsumesDelegationReturns {
		return empty, nil
	}
	question, err := s.delegationQuestion(ctx, parent, children, pending.DelegationQuestionID)
	if err != nil || question.ID == "" {
		return empty, err
	}
	return DelegationResume{Ticket: parent, QuestionID: question.ID, Reports: []models.WorkTicketReport{question}}, nil
}

// reconcileDelegationOutcome 补齐此前已经结算、但尚未生成父单回件的历史状态。
func (s *Service) reconcileDelegationOutcome(ctx context.Context, child models.WorkTicket) (models.WorkTicket, error) {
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
	if child.CurrentExecutionID == "" || child.AwaitingDelegationReturns ||
		(child.Status != constants.WorkTicketStatusBlocked && child.Status != constants.WorkTicketStatusWaiting && child.Status != constants.WorkTicketStatusActive) {
		return child, nil
	}
	input, err := s.store.Input(ctx, child.CurrentExecutionID)
	if err != nil || input.FinishedAt == nil {
		return child, err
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
