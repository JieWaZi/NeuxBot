package mainconversation

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// SendPartnerMessage 同一事务内保存发件、收件和持久队列位置。发件标识同时约束跨收件人的重试。
func (s *Service) SendPartnerMessage(ctx context.Context, queue *InputQueue, origin models.MainConversationMessage, input models.MainConversationInput) (sent models.MainConversationMessage, replay bool, err error) {
	err = s.tx.Transaction(ctx, func(tx context.Context) error {
		sender, request, err := s.DefaultDispatchOrigin(tx, origin.SourceChatID, origin.SourceExecutionID, origin.ID)
		if err != nil {
			return err
		}
		work, recipient, err := s.authorizedWork(tx, input.WorkChatID)
		if err != nil {
			return err
		}
		if sender.SubjectType != "waker" || recipient.SubjectType != "waker" || sender.ID == recipient.ID ||
			work.ScopeKey != DefaultWorkScope || recipient.ID != input.ConversationID || request.PartnerWakerID != "" || request.RemovedAt != 0 ||
			input.Input.Actor != constants.MainConversationPartnerActor || input.PublicMessageID != input.ExecutionID || input.StartWork || input.PrivateSource || input.DefaultConversation {
			return status_error.AgentOperationForbidden
		}
		sent, replay, err = s.store.Append(tx, models.MainConversationMessage{
			ID: input.Input.SubmissionID, ConversationID: sender.ID, Role: constants.MainConversationPartnerSentRole,
			Content: input.PublicContent, SourceChatID: request.SourceChatID, SourceExecutionID: request.SourceExecutionID, SourceWakerID: sender.SubjectID,
			ReplyToMessageID: request.ID, PartnerWakerID: recipient.SubjectID, PartnerMessageID: input.PublicMessageID, PartnerConversationID: recipient.ID, InputDigest: input.RequestHash,
		}, sender.SubjectType, sender.SubjectID)
		if err != nil || replay {
			return err
		}
		_, _, err = s.store.Append(tx, models.MainConversationMessage{
			ID: input.PublicMessageID, ConversationID: recipient.ID, Role: string(constants.MessageRoleUser),
			Content: input.PublicContent, SourceChatID: work.WorkChatID, SourceExecutionID: input.ExecutionID, SourceMessageID: input.SourceMessageID,
			AdmissionSubmissionID: sent.ID, InputDigest: input.RequestHash,
			PartnerWakerID: sender.SubjectID, PartnerMessageID: sent.ID, PartnerConversationID: sender.ID,
		}, recipient.SubjectType, recipient.SubjectID)
		if err != nil {
			return err
		}
		_, err = queue.Enqueue(tx, input, nil)
		return err
	})
	return
}

// returnPartnerReply 只转回收件回合或由它派出的独立工作所发布的结果。后续用户续聊没有原来信的回信权限。
func (s *Service) returnPartnerReply(tx context.Context, origin, answer models.MainConversationMessage) error {
	if answer.ProgressOnly || answer.SourceReadOnly || answer.SourceExecutionID == "" {
		return nil
	}
	if origin.SourceExecutionID != answer.SourceExecutionID {
		if origin.PartnerConversationID == "" {
			return nil
		}
		allowed, err := s.store.HasDispatchFailureReply(tx, answer)
		if err != nil || !allowed {
			return err
		}
	}
	if origin.IsDispatchAssignment() {
		var err error
		var found bool
		origin, found, err = s.store.FindMessage(tx, answer.ConversationID, origin.ReplyToMessageID)
		if err != nil || !found {
			return err
		}
	}
	if origin.PartnerConversationID == "" || origin.PartnerMessageID == "" || origin.Role != string(constants.MessageRoleUser) || origin.RemovedAt != 0 {
		return nil
	}
	sent, found, err := s.store.FindMessage(tx, origin.PartnerConversationID, origin.PartnerMessageID)
	if err != nil || !found || sent.RemovedAt != 0 {
		return err
	}
	if sent.Role != constants.MainConversationPartnerSentRole || sent.PartnerMessageID != origin.ID || sent.PartnerConversationID != origin.ConversationID ||
		sent.SourceWakerID != origin.PartnerWakerID || sent.PartnerWakerID != answer.SourceWakerID || sent.InputDigest != origin.InputDigest {
		return status_error.AgentOperationForbidden
	}
	sender, err := s.store.Get(tx, sent.ConversationID)
	if util.HasStatusCode(err, status_error.ChatNotFound) {
		return nil
	}
	if err != nil {
		return err
	}
	if sender.SubjectType != "waker" || sender.SubjectID != sent.SourceWakerID {
		return status_error.AgentOperationForbidden
	}
	_, _, err = s.store.Append(tx, models.MainConversationMessage{
		ID: publicMessageID("partner-reply", sent.ID, answer.ID), ConversationID: sender.ID,
		Role: string(constants.MessageRoleAssistant), Content: answer.Content, SourceWakerID: answer.SourceWakerID, SourceReadOnly: true,
		ReplyToMessageID: sent.ID, PartnerWakerID: answer.SourceWakerID, PartnerMessageID: answer.ID,
	}, sender.SubjectType, sender.SubjectID)
	return err
}
