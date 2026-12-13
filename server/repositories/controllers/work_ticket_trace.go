package controllers

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// TraceDelegation 只携带委派归属，读取轨迹前仍需核对当前成员和来源权限。
type TraceDelegation struct {
	// ExecutionID 是成员接纳的独立执行。
	ExecutionID string
	// WorkChatID 是该次执行实际使用的工作记录。
	WorkChatID string
	// OriginID 是接单成员工作记录所属的会话。
	OriginID string
	// OwnerWakerID 是已核对工作记录的接单伙伴。
	OwnerWakerID string
}

// TraceDelegations 以父执行身份查子单，再批量匹配输入，避免用工单的最新结果代替各次尝试。
func (c *workTicketController) TraceDelegations(ctx context.Context, parent models.WorkTicketInput) ([]TraceDelegation, error) {
	if parent.ConfirmedAt == nil || parent.TicketID == "" || parent.ExecutionID == "" {
		return nil, nil
	}
	db := controllerDB(ctx, c.db)
	origins := []string{parent.ExecutionID}
	// 回件续跑有自己的执行标识，只回溯同一来源、同代且绑定相同公开输入的已接纳执行。
	if parent.ConsumesDelegationReturns && parent.MainReplyMessageID != "" && parent.OriginKind == constants.WorkTicketOriginMain {
		var previous []string
		if err := db.Model(&models.WorkTicketInput{}).
			Where("ticket_id = ? AND generation = ? AND origin_kind = ? AND origin_id = ? AND work_chat_id = ?", parent.TicketID, parent.Generation, parent.OriginKind, parent.OriginID, parent.WorkChatID).
			Where("main_reply_message_id = ? AND confirmed_at <= ? AND execution_id <> ?", parent.MainReplyMessageID, *parent.ConfirmedAt, parent.ExecutionID).
			Pluck("execution_id", &previous).Error; err != nil {
			return nil, databaseError("read_trace_return_inputs", parent.ExecutionID, err)
		}
		origins = append(origins, previous...)
	}
	var tickets []models.WorkTicket
	if err := db.Select("id", "origin_id", "work_chat_id", "owner_waker_id").
		Where("parent_ticket_id = ? AND parent_generation = ? AND parent_execution_id IN ? AND origin_kind = ?", parent.TicketID, parent.Generation, origins, constants.WorkTicketOriginMain).
		Find(&tickets).Error; err != nil {
		return nil, databaseError("read_trace_delegations", parent.ExecutionID, err)
	}
	if len(tickets) == 0 {
		return nil, nil
	}
	ids := make([]string, 0, len(tickets))
	byID := make(map[string]models.WorkTicket, len(tickets))
	for _, ticket := range tickets {
		ids = append(ids, ticket.ID)
		byID[ticket.ID] = ticket
	}
	var inputs []models.WorkTicketInput
	if err := db.Select("ticket_id", "execution_id", "work_chat_id", "origin_id").
		Where("ticket_id IN ? AND origin_kind = ? AND confirmed_at IS NOT NULL", ids, constants.WorkTicketOriginMain).
		Order("confirmed_at, execution_id").Find(&inputs).Error; err != nil {
		return nil, databaseError("read_trace_delegate_inputs", parent.ExecutionID, err)
	}
	var out []TraceDelegation
	for _, in := range inputs {
		ticket := byID[in.TicketID]
		if in.WorkChatID == "" || ticket.WorkChatID != in.WorkChatID || ticket.OriginID != in.OriginID || ticket.OwnerWakerID == "" {
			continue
		}
		out = append(out, TraceDelegation{ExecutionID: in.ExecutionID, WorkChatID: in.WorkChatID, OriginID: in.OriginID, OwnerWakerID: ticket.OwnerWakerID})
	}
	return out, nil
}
