package mainconversation

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// AdmitTransferredUser 把续办发回原地址。接手方的工作权限由工单接纳负责，公开引用由消息写入统一处理。
func (s *Service) AdmitTransferredUser(ctx context.Context, origin models.MainConversation, ticket models.WorkTicket, item models.MainConversationInput, commit func(context.Context) error) (models.MainConversationMessage, error) {
	if !ticket.Transferred || ticket.OriginKind != constants.WorkTicketOriginMain || ticket.OriginID != origin.ID ||
		item.ConversationID != origin.ID || item.WorkChatID != ticket.WorkChatID || item.PublicReplyID == "" {
		return models.MainConversationMessage{}, status_error.WorkTicketCannotContinue
	}
	msg := userMessage(item)
	msg.SourceReadOnly, msg.InputDigest = true, item.RequestHash
	return s.admitUser(ctx, origin.SubjectType, origin.SubjectID, msg, commit)
}
