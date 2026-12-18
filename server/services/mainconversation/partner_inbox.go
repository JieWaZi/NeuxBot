package mainconversation

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// SendPartnerMessage 同一事务内保存发件、收件和持久队列位置。发件标识同时约束跨收件人的重试。
func (s *Service) SendPartnerMessage(ctx context.Context, queue *InputQueue, from DispatchOrigin, recipientID string, input models.MainConversationInput) (sent models.MainConversationMessage, replay bool, err error) {
	sender, request := from.Conversation, from.Message
	if from.actor == "" || sender.SubjectType != "waker" || sender.SubjectID == recipientID || request.PartnerWakerID != "" ||
		input.IsAssistantDispatch() || !input.IsPartnerInbox() || input.PublicMessageID != input.ExecutionID || input.StartWork || !input.IsPublicInput() {
		return sent, false, status_error.AgentOperationForbidden
	}
	// 发件原话由工具入口解析，收件地址来自对方的默认来源。队列在同一事务接纳这条来信。
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		var err error
		sent, replay, err = s.store.Append(tx, models.MainConversationMessage{
			ID: input.Input.SubmissionID, ConversationID: sender.ID, Role: constants.MainConversationPartnerSentRole,
			Content: input.PublicContent, SourceChatID: request.SourceChatID, SourceExecutionID: request.SourceExecutionID, SourceWakerID: sender.SubjectID,
			ReplyToMessageID: request.ID, PartnerWakerID: recipientID, PartnerMessageID: input.PublicMessageID, PartnerConversationID: input.ConversationID, InputDigest: input.RequestHash,
		}, sender.SubjectType, sender.SubjectID)
		if err != nil || replay {
			return err
		}
		// 收件消息与队列位置一起发布。队列只需补充工作看板事件，不再反查主体或重复通知。
		_, _, err = queue.enqueue(tx, input, nil, func(tx context.Context, queued models.MainConversationInput) error {
			_, _, err := s.store.Append(tx, models.MainConversationMessage{
				ID: queued.PublicMessageID, ConversationID: queued.ConversationID, Role: string(constants.MessageRoleUser),
				Content: queued.PublicContent, SourceChatID: queued.WorkChatID, SourceExecutionID: queued.ExecutionID, SourceMessageID: queued.SourceMessageID,
				AdmissionSubmissionID: sent.ID, InputDigest: queued.RequestHash,
				PartnerWakerID: sender.SubjectID, PartnerMessageID: sent.ID, PartnerConversationID: sender.ID,
			}, "waker", recipientID)
			return err
		})
		return err
	})
	return
}

// partnerReplyAddress 来自原始来信，用户后续续聊不继承该地址。
type partnerReplyAddress struct {
	// conversationID 是用户最初发起请求的主会话。
	conversationID string
	// wakerID 用于通知发起伙伴刷新。
	wakerID string
	// sentID 是回信要引用的发件记录。
	sentID string
}

// resolvePartnerReply 在写入前核定本轮回址。进展和最终答复共用阅读归属。
func (s *Service) resolvePartnerReply(tx context.Context, target, answer models.MainConversationMessage) (partnerReplyAddress, error) {
	if answer.SourceReadOnly || answer.SourceExecutionID == "" {
		return partnerReplyAddress{}, nil
	}
	origin := target
	if target.IsDispatchAssignment() {
		var err error
		origin, _, err = s.store.FindMessage(tx, answer.ConversationID, target.ReplyToMessageID)
		if err != nil {
			return partnerReplyAddress{}, err
		}
	}
	if origin.PartnerConversationID == "" || origin.PartnerMessageID == "" || origin.Role != string(constants.MessageRoleUser) || origin.RemovedAt != 0 {
		return partnerReplyAddress{}, nil
	}
	if target.SourceExecutionID != answer.SourceExecutionID {
		var allowed bool
		var err error
		if target.IsDispatchAssignment() {
			allowed, err = s.store.HasDispatchReturnWake(tx, target, answer)
		} else {
			allowed, err = s.store.HasDispatchFailureReply(tx, answer)
		}
		if err != nil || !allowed {
			return partnerReplyAddress{}, err
		}
	}
	return partnerReplyAddress{conversationID: origin.PartnerConversationID, wakerID: origin.PartnerWakerID, sentID: origin.PartnerMessageID}, nil
}

// returnPartnerReply 只向原发件会话投递最终答复，受托方的进展保留在本地。
func (s *Service) returnPartnerReply(tx context.Context, address partnerReplyAddress, answer models.MainConversationMessage) error {
	if answer.ProgressOnly || address.conversationID == "" {
		return nil
	}
	reply := models.MainConversationMessage{
		ID: publicMessageID("partner-reply", address.sentID, answer.ID), ConversationID: address.conversationID,
		Role: string(constants.MessageRoleAssistant), Content: answer.Content, SourceWakerID: answer.SourceWakerID, SourceReadOnly: true,
		ReplyToMessageID: address.sentID, PartnerWakerID: answer.SourceWakerID, PartnerMessageID: answer.ID,
	}
	return s.store.AppendPartnerReply(tx, address.wakerID, reply)
}
