package workticket

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

const (
	// MaximumDelegationDepth 是接纳、移交与活动查询共同允许的委派深度。
	MaximumDelegationDepth = constants.WorkTicketDelegationDepth
	maximumDirectChildren  = 32
	delegationStoppedText  = "The delegated work was stopped before delivering a result."
)

// DelegationInput 只描述发起方指定的主体、任务和选型，不允许发起方指定工作来源。
type DelegationInput struct {
	// RequestID 是父执行本次能力调用的稳定键。
	RequestID string
	// OwnerKind 表示目标主体为伙伴或团队。
	OwnerKind string
	// OwnerID 定位目标主体。
	OwnerID string
	// Content 是需要完成的目标。
	Content string
	// Context 是明确转交的纯文本背景。
	Context string
	// QuestionOnly 标记可在确定失败时释放依赖的问答子单。
	QuestionOnly bool
	// Difficulty 是发起者为本次委派选择的难度档位。
	Difficulty string
	// RuntimeID 为用户明确要求的运行环境标识或唯一显示名。
	RuntimeID string
	// Model 是用户为本项任务明确指定的模型名称或标识。
	Model string
	// ResolveTarget 仅在新请求通过父单和容量检查后，由宿主预留受托来源。
	ResolveTarget DelegationTargetResolver
}

// DelegationTargetResolver 在派单事务内按子单身份、目标主体和模型选择预留工作。
type DelegationTargetResolver func(ctx context.Context, ticketID, kind, subjectID string, choice capability.WorkModelSelection) (DelegationTarget, error)

// DelegationTarget 只携带宿主解析出的受托来源和本次执行选择。
type DelegationTarget struct {
	// Work 是受托主体名下的独立工作来源，包含会话地址和实际执行人。
	Work models.MainConversationWork
	// Model 是宿主在接纳时解析的受托伙伴模型配置。
	Model *models.WakerDefaultModel
	// PermissionLevel 是宿主为直接受托伙伴解析的默认权限。
	PermissionLevel constants.PermissionLevel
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

// Delegate 先按父执行和请求键恢复原回执。新请求在同一事务内核对父链、检查容量、预留目标并登记子单。
func (s *Service) Delegate(ctx context.Context, parent Binding, in DelegationInput) (child models.WorkTicket, replayed bool, err error) {
	in.Content, in.Context = strings.TrimSpace(in.Content), strings.TrimSpace(in.Context)
	identity, err := in.identity(parent)
	if err != nil {
		return child, false, err
	}
	id := DelegationID(parent, identity.ID)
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
		replayed = child.ID != ""
		if replayed {
			return in.checkReplay(parent, child, identity.Hash)
		}

		path, err := s.reportPath(tx, input, false)
		if err != nil {
			return err
		}
		current := path.parent
		full, err := s.store.DelegationBatchFull(tx, current.ID, current.Generation, maximumDirectChildren)
		if err != nil {
			return err
		}
		if full {
			return status_error.WorkTicketCannotContinue
		}
		target, err := in.ResolveTarget(tx, id, in.OwnerKind, in.OwnerID, capability.WorkModelSelection{RuntimeID: in.RuntimeID, Model: in.Model, Difficulty: in.Difficulty})
		if err != nil {
			return err
		}
		if target.Work.ConversationID == "" || target.Work.WorkChatID == "" || target.Work.WakerID == "" {
			return status_error.WorkTicketAttemptUnavailable
		}
		child = in.child(current, target, id, identity.Hash)
		// 目标刚在本事务预留。工单只负责新增的委派关系，出队时才按持久来源授权。
		if err := s.authorizeDelegationEdge(tx, &path, child); err != nil {
			return err
		}
		if err := s.store.CreateTicket(tx, &child); err != nil {
			return err
		}
		// 每张新子单都要唤醒派发，父单已在等待其他子单时也一样。
		events.AfterCommit(tx, s.WakeCollaboration)
		if current.AwaitingDelegationReturns {
			return nil
		}
		next := current
		next.AwaitingDelegationReturns, next.UpdatedAt = true, ticketTime(current)
		return s.store.ChangeTicket(tx, current, next)
	})
	return child, replayed && err == nil, err
}

// identity 只对发起方提交的意图取摘要，重试不重新解析受托人的默认配置。
func (in DelegationInput) identity(parent Binding) (requestidempotency.Identity, error) {
	if in.ResolveTarget == nil || parent.Ticket.ID == "" || parent.ExecutionID == "" || in.Content == "" || len(in.Content)+len(in.Context) > constants.WorkTicketDelegationBytes ||
		!utf8.ValidString(in.Content) || !utf8.ValidString(in.Context) || in.OwnerID == "" || (in.OwnerKind != "waker" && in.OwnerKind != "team") {
		return requestidempotency.Identity{}, status_error.BadRequest
	}
	// 保持已发布 CLI/MCP 回执的摘要布局，预留前的三个来源字段一直为空。
	parameters := []any{in.OwnerKind, in.OwnerID, Address{}, "", "", in.Content, in.Context, in.QuestionOnly}
	switch in.Difficulty {
	case "":
	case "simple", "complex", "extreme":
		parameters = append(parameters, in.Difficulty)
	default:
		return requestidempotency.Identity{}, status_error.BadRequest
	}
	if in.Model != "" {
		parameters = append(parameters, "model", in.Model)
	}
	if in.RuntimeID != "" {
		parameters = append(parameters, "runtimeId", in.RuntimeID)
	}
	return requestidempotency.New(in.RequestID, parameters)
}

func (in DelegationInput) checkReplay(parent Binding, child models.WorkTicket, digest string) error {
	if child.ParentTicketID != parent.Ticket.ID || child.ParentExecutionID != parent.ExecutionID {
		return status_error.CreateRequestConflict
	}
	if child.DelegationRequestDigest != "" {
		if child.DelegationRequestDigest == digest {
			return nil
		}
		return status_error.CreateRequestConflict
	}
	// 未保存摘要的旧子单按原始意图重放，工作来源由宿主决定。
	if in.RuntimeID != "" || in.Model != "" || child.OwnerKind != in.OwnerKind || child.OwnerID != in.OwnerID || child.DelegationContent != in.Content ||
		child.DelegationContext != in.Context || child.QuestionOnly != in.QuestionOnly || child.DelegationDifficulty != in.Difficulty {
		return status_error.CreateRequestConflict
	}
	return nil
}

// child 保留原始委派正文和受托方本次选定的模型、权限，关联已确认的父执行。
func (in DelegationInput) child(current models.WorkTicket, target DelegationTarget, id, digest string) models.WorkTicket {
	permission := target.PermissionLevel
	configuredPermission := constants.SelectablePermissionLevel(permission)
	if !configuredPermission {
		permission = constants.DefaultChatPermissionLevel
	}
	return models.WorkTicket{ID: id, ParentTicketID: current.ID, ParentGeneration: current.Generation,
		ParentExecutionID: current.CurrentExecutionID, DelegatorWakerID: current.OwnerWakerID,
		OriginKind: constants.WorkTicketOriginMain, OriginID: target.Work.ConversationID, WorkChatID: target.Work.WorkChatID, OwnerKind: in.OwnerKind, OwnerID: in.OwnerID,
		OwnerWakerID: target.Work.WakerID, Status: constants.WorkTicketStatusActive, PermissionLevel: permission,
		DelegationContent: in.Content, DelegationContext: in.Context, DelegationRequestDigest: digest, QuestionOnly: in.QuestionOnly,
		DelegationDifficulty: in.Difficulty, DelegationModel: target.Model, DelegationPermissionExplicit: configuredPermission}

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
		size := limit - len(eligible)
		page, err := s.pendingDelegationPage(ctx, after, size)
		if err != nil {
			return nil, errors.Join(failures, err)
		}
		// 读事务结束后再锁定和结算失效的单。接纳中断的子单必须先按原执行对账。
		for _, entry := range page {
			row := entry.ticket
			after = row.ID
			if entry.err != nil {
				if !delegationAuthorizationRejected(entry.err) {
					failures = errors.Join(failures, entry.err)
					continue
				}
				if row.PendingExecutionID == "" {
					_, err := s.settlePendingDelegation(ctx, row, "")
					failures = errors.Join(failures, err)
					continue
				}
			}
			if row.ParentExecutionID != "" {
				parentExecutions = append(parentExecutions, row.ParentExecutionID)
			}
			row.PermissionLevel = queuedDelegationPermission(row)
			eligible = append(eligible, DelegationLaunch{Ticket: row})
		}
		if len(page) < size {
			break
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

// pendingDelegation 保存本次待派页中的原行和该行独立的授权结果。
type pendingDelegation struct {
	// ticket 来自仅选择未接纳且仍活动子单的查询。
	ticket models.WorkTicket
	// err 只影响本单。撤权不能丢弃仍然有效的兄弟单。
	err error
}

// pendingDelegationPage 在同一读事务内读取子单和父链。重试从空页开始，接纳不会沿用这次授权。
func (s *Service) pendingDelegationPage(ctx context.Context, after string, limit int) (page []pendingDelegation, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		rows, err := s.store.PendingDelegations(tx, after, limit)
		if err != nil {
			return err
		}
		page = make([]pendingDelegation, len(rows))
		parents := make(map[string]*delegationPath)
		for i, row := range rows {
			path := parents[row.ParentTicketID]
			if path == nil {
				checked, err := s.pendingParentPath(tx, row.ParentTicketID)
				if err != nil {
					page[i] = pendingDelegation{ticket: row, err: err}
					continue
				}
				path = &checked
				parents[row.ParentTicketID] = path
			}
			page[i] = pendingDelegation{ticket: row, err: s.authorizeChild(tx, path, row)}
		}
		return nil
	})
	return page, err
}

// pendingParentPath 只在本页首次遇到该父单时核对它和上游的接单资格。
func (s *Service) pendingParentPath(ctx context.Context, parentID string) (delegationPath, error) {
	parent, err := s.delegationParent(ctx, parentID)
	if err != nil {
		return delegationPath{}, err
	}
	return s.ancestorPath(ctx, parent)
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
	return s.settlePendingDelegation(ctx, launch.Ticket, reason)
}

// settlePendingDelegation 只结算仍未预留执行的同代子单。只有实际启动失败才传入拒绝原因。
// 读页时的撤权只提示需要复查，写入失败前以本事务看到的父链和成员资格为准。
func (s *Service) settlePendingDelegation(ctx context.Context, observed models.WorkTicket, launchFailure string) (bool, error) {
	defer s.lockSettlement(observed.ID)()
	var handled bool
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		handled = false
		ticket, err := s.store.Ticket(tx, observed.ID)
		if err != nil {
			return err
		}
		if ticket.PendingExecutionID != "" && ticket.Generation == 0 {
			return nil
		}
		if ticket.ParentTicketID == "" || ticket.Generation != 0 ||
			ticket.Status != constants.WorkTicketStatusActive || ticket.ParentGeneration != observed.ParentGeneration {
			handled = true
			return nil
		}
		reason := launchFailure
		if reason == "" {
			authErr := s.authorizeDelegationChain(tx, ticket)
			if authErr == nil {
				// 本轮读页已跳过这一项。让工作者按恢复后的权限重新取单。
				events.AfterCommit(tx, s.WakeCollaboration)
				return nil
			}
			if !delegationAuthorizationRejected(authErr) {
				return authErr
			}
			reason = delegationLaunchBlocker(authErr)
		}
		_, err = s.blockDelegation(tx, ticket, reason)
		handled = err == nil
		return err
	})
	return handled && err == nil, err
}

func delegationLaunchBlocker(err error) string {
	if err == nil || errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) ||
		util.HasStatusCode(err, status_error.DatabaseOperationCancelled) ||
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

// blockDelegation 只保存宿主确认的阻碍。根单失去发言资格时保留受阻状态，只有子单向上交回原因。
func (s *Service) blockDelegation(ctx context.Context, ticket models.WorkTicket, reason string) (models.WorkTicket, error) {
	if ticket.Generation != 0 {
		if err := s.endAttempt(ctx, ticket.ID, ticket.Generation); err != nil {
			return ticket, err
		}
	}
	next := ticket
	if ticket.ParentTicketID != "" {
		if err := s.returnDelegationBlocker(ctx, ticket, reason); err != nil {
			return ticket, err
		}
		next.DelegationFailed = true
	}
	next.Status, next.Summary, next.UpdatedAt = constants.WorkTicketStatusBlocked, reason, ticketTime(ticket)
	next.PendingExecutionID, next.AwaitingDelegationReturns = "", false
	if err := s.store.ChangeTicket(ctx, ticket, next); err != nil {
		return ticket, err
	}
	s.notify(ctx, ticketAddress(ticket))
	return next, nil
}

func (s *Service) returnDelegationBlocker(ctx context.Context, ticket models.WorkTicket, reason string) error {
	if ticket.CurrentExecutionID != "" && ticket.Summary == reason {
		report, err := s.store.DelegationBlocker(ctx, ticket)
		if err != nil || report.ID != "" {
			return err
		}
	}
	return s.writeDelegationOutcome(ctx, ticket, constants.WorkTicketStatusBlocked, reason)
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
