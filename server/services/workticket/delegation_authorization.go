package workticket

import (
	"context"
	"errors"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// delegationPath 是当前事务已核验的直属父单与祖先。创建、私下答复和同批收件可以复用，
// 事务重试、接纳或下一次发言必须重新读取。这里只保留防止循环所需的身份。
type delegationPath struct {
	// parent 记录已核对的直属父单。
	parent models.WorkTicket
	// ancestors 从上一级到根单记录沿途身份，用于检查深度和回路。
	ancestors []delegationOwner
	// roster 只在团队主会话根单有下游时读取一次。
	roster *models.ChannelRoster
}

// delegationOwner 包含判断同一执行人、工作来源或主体所需的字段。
type delegationOwner struct {
	// id 是工单标识。
	id string
	// chatID 是独立执行来源。
	chatID string
	// wakerID 是实际接单伙伴。
	wakerID string
	// kind 是伙伴或团队。
	kind string
	// ownerID 是接单主体。
	ownerID string
}

func ownerOf(ticket models.WorkTicket) delegationOwner {
	return delegationOwner{id: ticket.ID, chatID: ticket.WorkChatID, wakerID: ticket.OwnerWakerID, kind: ticket.OwnerKind, ownerID: ticket.OwnerID}
}

func (owner delegationOwner) matches(ticket models.WorkTicket) bool {
	return owner.id == ticket.ID || owner.chatID == ticket.WorkChatID || owner.wakerID == ticket.OwnerWakerID ||
		(owner.kind == ticket.OwnerKind && owner.ownerID == ticket.OwnerID)
}

// authorizeDelegationChain 用于没有已授权父单的入口，包括实际接纳、恢复和转交。
func (s *Service) authorizeDelegationChain(ctx context.Context, child models.WorkTicket) error {
	_, err := s.delegationPath(ctx, child)
	return err
}

// authorizeTicketSource 检查本单当前的执行人、工作目录和来源归属。待接手时允许来源还未物化。
func (s *Service) authorizeTicketSource(ctx context.Context, ticket models.WorkTicket) error {
	allowed, err := s.store.Authorizes(ctx, ticket, ticket.Generation == 0 || awaitingTransferOwner(ticket))
	if err != nil {
		return err
	}
	if !allowed {
		return status_error.WorkTicketAttemptUnavailable
	}
	return nil
}

// delegationPath 从本单向根单走一次，每层检查代次、状态和来源，根单负责核对全部受托人。
func (s *Service) delegationPath(ctx context.Context, child models.WorkTicket) (delegationPath, error) {
	if err := s.authorizeTicketSource(ctx, child); err != nil {
		return delegationPath{}, err
	}
	return s.ancestorPath(ctx, child)
}

// delegationParent 读取当前父单。移交尚未接纳时，子单仍可向原工单回件，接手人需另行接受授权检查。
func (s *Service) delegationParent(ctx context.Context, id string) (models.WorkTicket, error) {
	parent, err := s.store.Ticket(ctx, id)
	if err != nil || awaitingTransferOwner(parent) {
		return parent, err
	}
	if parent.ID == "" {
		return parent, status_error.WorkTicketAttemptUnavailable
	}
	allowed, err := s.store.Authorizes(ctx, parent, false)
	if err == nil && !allowed {
		return parent, status_error.WorkTicketAttemptUnavailable
	}
	return parent, err
}

// ancestorPath 从已核验来源的本单沿父单上溯，供单次接纳和同一快照内的批量派发复用。
func (s *Service) ancestorPath(ctx context.Context, child models.WorkTicket) (delegationPath, error) {
	path := delegationPath{parent: child}
	// 到达根单才知道是否适用团队限制。沿途只保留受托人，根单本人由来源授权核验。
	var delegates []string
	current := child
	for depth := 0; current.ParentTicketID != ""; depth++ {
		delegates = append(delegates, current.TeamDelegateID())
		if depth >= MaximumDelegationDepth {
			return delegationPath{}, status_error.WorkTicketCannotContinue
		}
		parent, err := s.delegationParent(ctx, current.ParentTicketID)
		if err != nil {
			return delegationPath{}, err
		}
		if !canReceiveDelegation(parent, current) {
			return delegationPath{}, status_error.WorkTicketAttemptUnavailable
		}
		// 团队接手整张主会话工单后，后续委派也受该团队的名册约束。
		if parent.IsTeamOwnedMainRoot() {
			roster, err := s.store.DelegationRoster(ctx, parent.OwnerID)
			if err != nil {
				return delegationPath{}, err
			}
			path.roster = &roster
			if !roster.AuthorizesDelegates(delegates) {
				return delegationPath{}, status_error.AgentOperationForbidden
			}
		}
		if sameDelegationOwner(parent, child) {
			return delegationPath{}, status_error.WorkTicketCannotContinue
		}
		path.ancestors = append(path.ancestors, ownerOf(parent))
		current = parent
	}
	return path, nil
}

func canReceiveDelegation(parent, child models.WorkTicket) bool {
	return parent.ID != "" && parent.ID == child.ParentTicketID && parent.Generation == child.ParentGeneration && needsDelegationAuthority(parent)
}

// authorizeChild 只核对新增的一段委派。兄弟单共用父链，每个子单仍需独立核对来源和团队资格。
func (s *Service) authorizeChild(ctx context.Context, path *delegationPath, child models.WorkTicket) error {
	if !canReceiveDelegation(path.parent, child) {
		return status_error.WorkTicketAttemptUnavailable
	}
	if err := s.authorizeTicketSource(ctx, child); err != nil {
		return err
	}
	return s.authorizeDelegationEdge(ctx, path, child)
}

// authorizeDelegationEdge 检查本级的深度、团队名册和回路。新建与恢复共用这些约束。
func (s *Service) authorizeDelegationEdge(ctx context.Context, path *delegationPath, child models.WorkTicket) error {
	if len(path.ancestors) >= MaximumDelegationDepth {
		return status_error.WorkTicketCannotContinue
	}
	if path.parent.IsTeamOwnedMainRoot() && path.roster == nil {
		roster, err := s.store.DelegationRoster(ctx, path.parent.OwnerID)
		if err != nil {
			return err
		}
		path.roster = &roster
	}
	if path.roster != nil && !path.roster.Team.AuthorizesWorkActor(child.TeamDelegateID(), path.roster.Members) {
		return status_error.AgentOperationForbidden
	}
	if sameDelegationOwner(path.parent, child) {
		return status_error.WorkTicketCannotContinue
	}
	for _, ancestor := range path.ancestors {
		if ancestor.matches(child) {
			return status_error.WorkTicketCannotContinue
		}
	}
	return nil
}

func sameDelegationOwner(a, b models.WorkTicket) bool {
	return ownerOf(a).matches(b)
}

func (s *Service) validateTransferDescendants(ctx context.Context, from, to models.WorkTicket) error {
	level := []models.WorkTicket{from}
	for depth := 0; len(level) != 0; depth++ {
		if depth > MaximumDelegationDepth {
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

func delegationAuthorizationRejected(err error) bool {
	return errors.Is(err, status_error.WorkTicketAttemptUnavailable) || errors.Is(err, status_error.WorkTicketCannotContinue) ||
		errors.Is(err, status_error.AgentOperationForbidden)
}

// teamRootActorRemoved 只在来源核验失败后区分成员离队和暂时不可用。缺少来源本身不证明团队已撤权。
func (s *Service) teamRootActorRemoved(ctx context.Context, ticket models.WorkTicket) (bool, error) {
	if !ticket.IsTeamOwnedMainRoot() {
		return false, nil
	}
	roster, err := s.store.DelegationRoster(ctx, ticket.OwnerID)
	if err != nil || roster.Team.ID == "" {
		return false, err
	}
	return !roster.Team.AuthorizesWorkActor(ticket.OwnerWakerID, roster.Members), nil
}

// needsDelegationAuthority 只核对仍能继续工作的子单。已经交付的结论和用户停止决定保持原样。
func needsDelegationAuthority(child models.WorkTicket) bool {
	return child.Status != constants.WorkTicketStatusCompleted && child.Status != constants.WorkTicketStatusStopped && !settledDelegationFailure(child)
}

// recheckDelegationBatch 在协作工作者被唤醒时立即收回失效分支。父单仍在执行不妨碍撤权。
func (s *Service) recheckDelegationBatch(ctx context.Context, path delegationPath) ([]models.WorkTicket, error) {
	children, err := s.delegationBatch(ctx, path.parent, maximumDirectChildren+1)
	if err != nil || len(children) > maximumDirectChildren {
		return nil, err
	}
	for i, child := range children {
		if !needsDelegationAuthority(child) {
			continue
		}
		err := s.authorizeChild(ctx, &path, child)
		if delegationAuthorizationRejected(err) {
			children[i], err = s.blockRevokedDelegation(ctx, child, delegationLaunchBlocker(err), 1)
		}
		if err != nil {
			return nil, err
		}
	}
	return children, nil
}

// blockRevokedDelegation 先结束本批仍依赖该成员的下游，再给直属父单写入受阻回件。
// 已消费或已结束的分支保留原结论。未确认的接纳必须先由协作工作者核对来源日志。
func (s *Service) blockRevokedDelegation(ctx context.Context, ticket models.WorkTicket, reason string, depth int) (models.WorkTicket, error) {
	if depth > MaximumDelegationDepth {
		return ticket, status_error.WorkTicketCannotContinue
	}
	if ticket.PendingExecutionID != "" {
		return ticket, status_error.CreateRequestInProgress
	}
	if ticket.AwaitingDelegationReturns {
		children, err := s.delegationBatch(ctx, ticket, maximumDirectChildren+1)
		if err != nil {
			return ticket, err
		}
		if len(children) > maximumDirectChildren {
			return ticket, status_error.WorkTicketCannotContinue
		}
		for _, child := range children {
			if !needsDelegationAuthority(child) {
				continue
			}
			if _, err := s.blockRevokedDelegation(ctx, child, reason, depth+1); err != nil {
				return ticket, err
			}
		}
	}
	blocked, err := s.blockDelegation(ctx, ticket, reason)
	if cancel := s.cancelRevokedExecution; err == nil && cancel != nil && ticket.CurrentExecutionID != "" {
		// 执行登记表按两个标识精确匹配。旧轮已结束时不会触及同一伙伴的其他工作。
		events.AfterCommit(ctx, func() { cancel(ticket.WorkChatID, ticket.CurrentExecutionID) })
	}
	return blocked, err
}
