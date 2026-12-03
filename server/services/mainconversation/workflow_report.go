package mainconversation

import (
	"context"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// ResolveWorkflowOrigin 返回实际工作回合在主会话中的稳定公开地址。
func (s *Service) ResolveWorkflowOrigin(ctx context.Context, chatID, executionID string) (string, string, error) {
	work, found, err := s.store.FindWork(ctx, chatID)
	if err != nil || !found {
		return "", "", err
	}
	row, err := s.store.FindWorkflowInput(ctx, work.ConversationID, chatID, executionID)
	if util.HasStatusCode(err, status_error.ChatReplyTargetUnavailable) {
		private, proofErr := s.store.HasCommittedPrivateInput(ctx, work, executionID)
		if proofErr != nil || private {
			return "", "", proofErr
		}
	}
	return work.ConversationID, row.ID, err
}

// PublishWorkflowConclusion 将已结算的工作流结论追加到接纳时冻结的主会话。
func (s *Service) PublishWorkflowConclusion(ctx context.Context, run models.WorkflowRun, content string) error {
	return s.publishWorkflowMessage(ctx, run, "", content)
}

// PublishWorkflowStep 将同一节点实例的步骤结果幂等交付到运行的原收件地址。
func (s *Service) PublishWorkflowStep(ctx context.Context, run models.WorkflowRun, stepKey, content string) error {
	if stepKey == "" {
		return status_error.BadRequest
	}
	return s.publishWorkflowMessage(ctx, run, stepKey, content)
}

func (s *Service) publishWorkflowMessage(ctx context.Context, run models.WorkflowRun, stepKey, content string) error {
	if (run.ConclusionMainID == "" && run.ConclusionRecipient == nil) || run.ID == "" || run.DefinitionID == "" || strings.TrimSpace(content) == "" {
		return status_error.BadRequest
	}
	return s.tx.Transaction(ctx, func(ctx context.Context) error {
		var conv models.MainConversation
		var err error
		if run.ConclusionRecipient != nil {
			conv, err = s.Ensure(ctx, run.ConclusionRecipient.SubjectType, run.ConclusionRecipient.SubjectID)
		} else {
			var source models.MainConversationWork
			source, conv, err = s.authorizedWork(ctx, run.SourceChatID)
			if err == nil && (conv.ID != run.ConclusionMainID || source.WakerID != run.SourceWakerID) {
				return status_error.ChatReplyTargetUnavailable
			}
		}
		if err != nil {
			return err
		}
		quote := false
		if run.ConclusionReplyID != "" {
			origin, err := s.store.Message(ctx, conv.ID, run.ConclusionReplyID)
			if err != nil {
				return err
			}
			if origin.Role != string(constants.MessageRoleUser) || origin.SourceChatID != run.SourceChatID || origin.SourceExecutionID != run.SourceExecutionID {
				return status_error.ChatReplyTargetUnavailable
			}
			quote = !origin.DefaultConversation && origin.RemovedAt == 0
		}
		messageID := publicMessageID("workflow-conclusion", run.ID, conv.ID)
		if stepKey != "" {
			messageID = publicMessageID("workflow-step", run.ID, conv.ID, stepKey)
		}
		_, _, err = s.append(ctx, models.MainConversationMessage{
			ID: messageID, ConversationID: conv.ID,
			Role: string(constants.MessageRoleAssistant), Content: content, ReplyToMessageID: run.ConclusionReplyID,
			QuoteReply:   quote,
			SourceChatID: run.SourceChatID, SourceExecutionID: run.SourceExecutionID, SourceWakerID: run.SourceWakerID,
			WorkflowRun: &models.MainConversationWorkflowRun{DefinitionID: run.DefinitionID, RunID: run.ID},
		}, conv.SubjectType, conv.SubjectID)
		return err
	})
}
