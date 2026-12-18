package mainconversation

import (
	"cmp"
	"context"
	"slices"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

const routerWorkLimit = 12

type routableWork struct {
	// ticket 是仅由 Core 持有的候选工单标识与范围。
	ticket models.WorkTicket
	// request 是同一会话仍可读取的原交办。
	request string
	// preparing 表示来源已经登记，原生输入尚未接纳。
	preparing bool
}

func (s *Service) recentRoutableWork(ctx context.Context, conv models.MainConversation, actor string, defaultConversation bool) ([]routableWork, error) {
	if s.tickets == nil {
		return nil, nil
	}
	var work []routableWork
	err := s.tx.Transaction(ctx, func(tx context.Context) error {
		owners := []string{actor}
		if conv.SubjectType == "team" {
			members, err := s.teams.ListMembers(tx, conv.SubjectID)
			if err != nil {
				return err
			}
			for _, member := range members {
				if member.WakerID != actor {
					owners = append(owners, member.WakerID)
				}
			}
		}
		tickets, err := s.tickets.RecentRouterTickets(tx, conv.ID, owners, defaultConversation, routerWorkLimit)
		if err != nil {
			return err
		}
		ids := make([]string, 0, len(tickets))
		for _, ticket := range tickets {
			ids = append(ids, ticket.ID)
		}
		requests, err := s.store.WorkRoutingRequests(tx, conv.ID, ids)
		if err != nil {
			return err
		}
		byID := make(map[string]models.MainConversationMessage, len(requests))
		for _, request := range requests {
			byID[request.ID] = request
		}
		work = make([]routableWork, 0, len(tickets))
		for _, ticket := range tickets {
			if request := byID[ticket.ID]; request.ID != "" && request.SourceChatID == ticket.WorkChatID {
				work = append(work, routableWork{ticket: ticket, request: request.Content})
			}
		}
		reservations, err := s.store.WorkRoutingReservations(tx, conv.ID, owners, defaultConversation, routerWorkLimit)
		if err != nil {
			return err
		}
		for _, row := range reservations {
			if row.RoutedSource != nil && !row.RoutedSource.Shared && byID[row.PublicMessageID].ID == "" {
				work = append(work, routableWork{ticket: reservedWorkTicket(conv, row), request: row.PublicContent, preparing: true})
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	slices.SortFunc(work, func(a, b routableWork) int {
		aActive := a.ticket.Status == constants.WorkTicketStatusActive
		bActive := b.ticket.Status == constants.WorkTicketStatusActive
		if aActive != bActive {
			if aActive {
				return -1
			}
			return 1
		}
		if order := cmp.Compare(b.ticket.UpdatedAt, a.ticket.UpdatedAt); order != 0 {
			return order
		}
		return cmp.Compare(b.ticket.ID, a.ticket.ID)
	})
	return work[:min(len(work), routerWorkLimit)], nil
}

func reservedWorkTicket(conv models.MainConversation, row models.MainConversationInput) models.WorkTicket {
	return models.WorkTicket{
		ID: row.PublicMessageID, WorkChatID: row.WorkChatID, OriginID: conv.ID, OriginKind: constants.WorkTicketOriginMain,
		OwnerKind: conv.SubjectType, OwnerID: conv.SubjectID, OwnerWakerID: row.RouterWakerID,
		ProjectID: row.RoutedSource.ProjectID, Status: constants.WorkTicketStatusActive, UpdatedAt: row.CreatedAt,
	}
}

// RoutedTicket 出队或恢复未完成的提交时，来源和工单标识都已经绑定。只读取续办所需的当前工单。
// 同一来源按输入顺序接纳，轮到续办时首次交办应当已经接纳，不能把失败的前单重新当作新任务。
func (s *Service) RoutedTicket(ctx context.Context, conv models.MainConversation, source models.MainConversationWork, ticketID string) (models.WorkTicket, error) {
	if s.tickets == nil || ticketID == "" || RoutedWorkTicketID(source.ScopeKey) != ticketID {
		return models.WorkTicket{}, status_error.WorkTicketCannotContinue
	}
	ticket, err := s.tickets.Ticket(ctx, ticketID)
	if err != nil {
		return models.WorkTicket{}, err
	}
	if !canResumeRoutedTicket(conv, ticket) || ticket.Generation == 0 || ticket.CurrentExecutionID == "" ||
		ticket.WorkChatID != source.WorkChatID || ticket.OwnerWakerID != source.WakerID {
		return models.WorkTicket{}, status_error.WorkTicketCannotContinue
	}
	return ticket, nil
}

func canResumeRoutedTicket(conv models.MainConversation, ticket models.WorkTicket) bool {
	return ticket.OriginKind == constants.WorkTicketOriginMain && ticket.OriginID == conv.ID &&
		ticket.OwnerKind == conv.SubjectType && ticket.OwnerID == conv.SubjectID &&
		ticket.ParentTicketID == "" && !ticket.Transferred && ticket.Status != constants.WorkTicketStatusStopped
}

// ResumeRoutedWork 只接收工具传来的工单号或公开引用。与宿主选出的候选不同，工具参数必须从原会话解析。
// 返回的专属来源同时给出根工单和接单人。队列消费时不再重复这次公开引用查询。
func (s *Service) ResumeRoutedWork(ctx context.Context, conv models.MainConversation, queue *InputQueue, ticketID, replyID string) (source models.MainConversationWork, err error) {
	if s.tickets == nil || (ticketID == "") == (replyID == "") {
		return source, status_error.WorkTicketCannotContinue
	}
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		var err error
		if replyID != "" {
			source, err = s.workForDispatchReply(tx, conv, queue, replyID)
		} else {
			source, err = s.workForDispatchTicket(tx, conv, ticketID)
		}
		return err
	})
	if util.HasStatusCode(err, status_error.ChatNotFound) || util.HasStatusCode(err, status_error.AgentOperationForbidden) {
		err = status_error.WorkTicketCannotContinue
	}
	return source, err
}

// workForDispatchReply 对公开引用只解析一次消息关联。交办已发布但首轮尚未接纳时，队列回执证明它可以接收追加。
func (s *Service) workForDispatchReply(ctx context.Context, conv models.MainConversation, queue *InputQueue, replyID string) (models.MainConversationWork, error) {
	ref, err := s.store.Message(ctx, conv.ID, replyID)
	if err != nil {
		return models.MainConversationWork{}, err
	}
	if ref.AdmissionPending || ref.RemovedAt != 0 || ref.DefaultConversation || ref.SourceChatID == "" {
		return models.MainConversationWork{}, status_error.WorkTicketCannotContinue
	}
	views, err := s.tickets.TicketsForMessages(ctx, constants.WorkTicketOriginMain, conv.ID, []string{ref.ID})
	if err != nil {
		return models.MainConversationWork{}, err
	}
	if len(views) != 0 {
		return s.dispatchedWork(ctx, conv, views[0].Ticket, ref.SourceChatID)
	}
	if !ref.IsDispatchAssignment() {
		return models.MainConversationWork{}, status_error.WorkTicketCannotContinue
	}
	if err := queue.CheckAssignment(ctx, ref); err != nil {
		return models.MainConversationWork{}, err
	}
	return s.waitingWork(ctx, conv, ref.SourceChatID)
}

// workForDispatchTicket 按外部传入的工单号定位公开交办。尚未接纳的任务只有一条来源预留。
func (s *Service) workForDispatchTicket(ctx context.Context, conv models.MainConversation, ticketID string) (models.MainConversationWork, error) {
	ticket, err := s.tickets.Ticket(ctx, ticketID)
	if err != nil {
		return models.MainConversationWork{}, err
	}
	if ticket.CurrentExecutionID == "" || ticket.Generation == 0 {
		if ticket.ID != "" && !canResumeRoutedTicket(conv, ticket) {
			return models.MainConversationWork{}, status_error.WorkTicketCannotContinue
		}
		row, err := s.store.WorkRoutingReservation(ctx, conv.ID, ticketID, false)
		if err != nil {
			return models.MainConversationWork{}, err
		}
		if row.RoutedSource == nil || row.RoutedSource.Shared {
			return models.MainConversationWork{}, status_error.WorkTicketCannotContinue
		}
		return s.waitingWork(ctx, conv, row.WorkChatID)
	}
	request, found, err := s.store.FindMessage(ctx, conv.ID, ticketID)
	if err != nil {
		return models.MainConversationWork{}, err
	}
	if !found || (request.Role != string(constants.MessageRoleUser) && !request.IsDispatchAssignment()) ||
		request.RemovedAt != 0 || request.AdmissionPending || request.DefaultConversation {
		return models.MainConversationWork{}, status_error.WorkTicketCannotContinue
	}
	return s.dispatchedWork(ctx, conv, ticket, request.SourceChatID)
}

func (s *Service) dispatchedWork(ctx context.Context, conv models.MainConversation, ticket models.WorkTicket, chatID string) (models.MainConversationWork, error) {
	if !canResumeRoutedTicket(conv, ticket) || ticket.WorkChatID != chatID {
		return models.MainConversationWork{}, status_error.WorkTicketCannotContinue
	}
	source, err := s.ConversationSource(ctx, conv.ID, chatID)
	if err != nil {
		return source, err
	}
	if RoutedWorkTicketID(source.ScopeKey) != ticket.ID || source.WakerID != ticket.OwnerWakerID {
		return source, status_error.WorkTicketCannotContinue
	}
	allowed, err := s.tickets.Authorizes(ctx, ticket, false)
	if err == nil && !allowed {
		err = status_error.WorkTicketCannotContinue
	}
	return source, err
}

// waitingWork 在工单形成前只认专属来源，不允许把追加任务投到默认会话。
func (s *Service) waitingWork(ctx context.Context, conv models.MainConversation, chatID string) (models.MainConversationWork, error) {
	source, err := s.ConversationSource(ctx, conv.ID, chatID)
	if err != nil {
		return source, err
	}
	if RoutedWorkTicketID(source.ScopeKey) == "" {
		return source, status_error.WorkTicketCannotContinue
	}
	_, err = s.authorizeWorkOwner(ctx, conv, source.WakerID)
	return source, err
}
