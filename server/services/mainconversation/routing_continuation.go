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

// ResumeRoutedWork 复核原交办和原执行伙伴。正在接纳的首次派工只有来源身份，不能立即执行续办。
func (s *Service) ResumeRoutedWork(ctx context.Context, conv models.MainConversation, ticketID string, defaultConversation bool) (source models.MainConversationWork, ticket models.WorkTicket, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		var err error
		source, ticket, err = s.resumeRoutedWork(tx, conv, ticketID, defaultConversation)
		return err
	})
	return
}

func (s *Service) resumeRoutedWork(ctx context.Context, conv models.MainConversation, ticketID string, defaultConversation bool) (models.MainConversationWork, models.WorkTicket, error) {
	var source models.MainConversationWork
	if s.tickets == nil {
		return source, models.WorkTicket{}, status_error.WorkTicketCannotContinue
	}
	ticket, err := s.tickets.Ticket(ctx, ticketID)
	if err != nil {
		return source, ticket, err
	}
	if ticket.ID != "" && (ticket.OriginKind != constants.WorkTicketOriginMain || ticket.OriginID != conv.ID ||
		ticket.OwnerKind != conv.SubjectType || ticket.OwnerID != conv.SubjectID || ticket.ParentTicketID != "" ||
		ticket.Transferred || ticket.Status == constants.WorkTicketStatusStopped) {
		return source, ticket, status_error.WorkTicketCannotContinue
	}
	var reservedScope string
	if ticket.CurrentExecutionID == "" || ticket.Generation == 0 {
		row, err := s.store.WorkRoutingReservation(ctx, conv.ID, ticketID, defaultConversation)
		if err != nil {
			return source, ticket, err
		}
		if row.RoutedSource == nil || row.RoutedSource.Shared {
			return source, ticket, status_error.WorkTicketCannotContinue
		}
		if row.RoutedSource.DispatchOriginID != "" {
			assignment, found, err := s.store.FindMessage(ctx, conv.ID, ticketID)
			if err != nil {
				return source, ticket, err
			}
			if !found || !assignment.IsDispatchAssignment() || assignment.RemovedAt != 0 || assignment.AdmissionPending ||
				assignment.SourceChatID != row.WorkChatID || assignment.SourceExecutionID != row.ExecutionID ||
				assignment.AdmissionSubmissionID != row.Input.SubmissionID || assignment.ReplyToMessageID != row.RoutedSource.DispatchOriginID {
				return source, ticket, status_error.WorkTicketCannotContinue
			}
		}
		ticket = reservedWorkTicket(conv, row)
		reservedScope = RoutedWorkScopeKey(ticketID, row.RoutedSource.ScopeKey)
	} else {
		request, found, err := s.store.FindMessage(ctx, conv.ID, ticketID)
		if err != nil {
			return source, ticket, err
		}
		if !found || (request.Role != string(constants.MessageRoleUser) && !request.IsDispatchAssignment()) || request.RemovedAt != 0 ||
			request.SourceChatID != ticket.WorkChatID || (request.DefaultConversation && !defaultConversation) {
			return source, ticket, status_error.WorkTicketCannotContinue
		}
	}
	source, original, err := s.authorizedWork(ctx, ticket.WorkChatID)
	if util.HasStatusCode(err, status_error.ChatNotFound) || util.HasStatusCode(err, status_error.AgentOperationForbidden) {
		err = status_error.WorkTicketCannotContinue
	}
	if err != nil {
		return source, ticket, err
	}
	if original.ID != conv.ID || RoutedWorkTicketID(source.ScopeKey) != ticket.ID {
		return source, ticket, status_error.WorkTicketCannotContinue
	}
	if reservedScope != "" && ticket.OwnerWakerID == "" {
		ticket.OwnerWakerID = source.WakerID
	}
	if source.WakerID != ticket.OwnerWakerID {
		return source, ticket, status_error.WorkTicketCannotContinue
	}
	if reservedScope != "" {
		if source.ScopeKey != reservedScope {
			return source, ticket, status_error.WorkTicketCannotContinue
		}
		return source, ticket, nil
	}
	allowed, err := s.tickets.Authorizes(ctx, ticket, false)
	if err == nil && !allowed {
		err = status_error.WorkTicketCannotContinue
	}
	return source, ticket, err
}
