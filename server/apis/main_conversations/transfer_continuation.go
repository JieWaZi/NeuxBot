package main_conversations

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/apis/uploads"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
)

// resolveTicket 在原地址按引用查一次工单。移交走接手来源，其他结果留给本次直接提交使用。
func (b *mainDelivery) resolveTicket(ctx context.Context, s mainSubmission) error {
	if s.body.ReplyToMessageID == "" || global.WorkTicketService == nil || s.body.MemberWakerID != "" || s.choice == chooseDefault {
		return nil
	}
	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: b.conversation.ID}
	ticket, _, err := global.WorkTicketService.ForMessage(ctx, address, s.body.ReplyToMessageID)
	if err != nil {
		return err
	}
	b.linked = models.WorkTicketMessageView{MessageID: s.body.ReplyToMessageID, Ticket: ticket}
	return nil
}

// continueTransferredWork 从原公开会话接续已移交的工作，实际执行来源只在服务端使用。
func continueTransferredWork(ctx context.Context, httpCtx *gin.Context, origin models.MainConversation, receipt models.MainConversationMessage, ticket models.WorkTicket, item models.MainConversationInput) (MainConversationAcceptance, error) {
	if receipt.ID != "" {
		if receipt.InputDigest != item.RequestHash || receipt.Content != item.PublicContent || receipt.ReplyToMessageID != item.PublicReplyID {
			return MainConversationAcceptance{}, status_error.CreateRequestConflict
		}
		accepted, err := global.ChatService.ReadSubmission(ctx, receipt.SourceChatID, item.Input.SubmissionID)
		if err != nil {
			return MainConversationAcceptance{}, err
		}
		if accepted != nil {
			message, err := global.MainConversationService.ConfirmUserReceipt(ctx, receipt, *accepted)
			if err == nil {
				err = global.WorkTicketService.ConfirmExecution(ctx, accepted.ID, accepted.Status)
			}
			return MainConversationAcceptance{Message: message, ExecutionID: accepted.ID}, err
		}
		if receipt.SourceChatID != ticket.WorkChatID {
			return MainConversationAcceptance{}, status_error.WorkTicketCannotContinue
		}
	}
	quoted, err := global.MainConversationService.Message(ctx, origin.ID, item.PublicReplyID)
	if util.HasStatusCode(err, status_error.ChatMessageNotFound) {
		return MainConversationAcceptance{}, status_error.ChatReplyTargetUnavailable
	}
	if err != nil {
		return MainConversationAcceptance{}, err
	}
	if quoted.AdmissionPending || quoted.RemovedAt != 0 ||
		(quoted.DefaultConversation && quoted.Role == string(constants.MessageRoleUser) && !item.DefaultConversation) {
		return MainConversationAcceptance{}, status_error.ChatReplyTargetUnavailable
	}
	quote, err := publicReplyInstruction(quoted)
	if err != nil {
		return MainConversationAcceptance{}, err
	}
	item.Input.ContextInstructions = []workinput.Instruction{quote}
	intent, err := global.PrepareTransferredWorkContinuation(ctx, workticket.Address{Kind: constants.WorkTicketOriginMain, ID: origin.ID}, ticket, quoted.ID, item.PublicMessageID, item.Input)
	if err != nil {
		return MainConversationAcceptance{}, err
	}
	item.EntryPoint = models.MainConversationTransferredReply
	item.WorkChatID, item.TicketReplyID, item.Input = ticket.WorkChatID, quoted.ID, intent.Input
	// 移交回执按完整请求摘要对账，普通公开消息另有正文摘要。
	item.InputDigest = ""
	if global.MainConversationInputQueue != nil && receipt.ID == "" {
		source, err := global.ChatService.LoadExecutionChat(ctx, ticket.WorkChatID)
		if err != nil {
			return MainConversationAcceptance{}, err
		}
		queued, err := enqueueMainConversationInput(ctx, httpCtx, intent.Options, item, source)
		return MainConversationAcceptance{QueuedInput: queued}, err
	}
	intent.ExecutionID, intent.UserMessageID = item.ExecutionID, item.SourceMessageID
	intent.ClaimAttachments = uploads.ClaimContinuation(httpCtx, intent.Input)
	intent.AdmissionBoundary = global.TransferredMainConversationAdmission(origin, ticket, item)
	accepted, err := global.ExecutionService.Start(ctx, intent)
	if err != nil {
		return MainConversationAcceptance{}, err
	}
	message, err := global.MainConversationService.Message(ctx, origin.ID, item.PublicMessageID)
	return MainConversationAcceptance{Message: message, ExecutionID: accepted.Execution.ID}, err
}
