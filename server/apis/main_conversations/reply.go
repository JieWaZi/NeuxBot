package main_conversations

import (
	"context"
	"encoding/json"
	"strings"
	"unicode"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
)

// resolveReply 从原消息取回工作来源，把带作者角色的引用作为本轮的独立上下文交给 CLI。
func (op *SendMainConversationMessage) resolveReply(ctx context.Context, conversationID, messageID string) (models.MainConversationMessage, models.MainConversationWork, workinput.Instruction, error) {
	var work models.MainConversationWork
	var quote workinput.Instruction
	service := global.MainConversationService
	quoted, err := service.Message(ctx, conversationID, messageID)
	if util.HasStatusCode(err, status_error.ChatMessageNotFound) {
		return quoted, work, quote, status_error.ChatReplyTargetUnavailable
	}
	if err != nil {
		return quoted, work, quote, err
	}
	if quoted.AdmissionPending || quoted.RemovedAt != 0 || quoted.Role == constants.MainConversationContextResetRole ||
		(quoted.DefaultConversation && quoted.Role == string(constants.MessageRoleUser) && !op.Body.DefaultConversation) {
		return quoted, work, quote, status_error.ChatReplyTargetUnavailable
	}
	if quoted.SourceChatID != "" {
		work, err = service.Source(ctx, op.SubjectType, op.SubjectID, quoted.SourceChatID)
		if err != nil {
			if quoted.SourceReadOnly && util.HasStatusCode(err, status_error.ChatNotFound) && global.WorkTicketService != nil {
				allowed, proofErr := global.WorkTicketService.AuthorizesReportSource(ctx, quoted)
				if proofErr != nil {
					return quoted, work, quote, proofErr
				}
				if allowed {
					quote, err = publicReplyInstruction(quoted)
					return quoted, models.MainConversationWork{}, quote, err
				}
			}
			return quoted, work, quote, err
		}
	}
	quote, err = publicReplyInstruction(quoted)
	return quoted, work, quote, err
}

// damagedCurrentDefaultQuote 判断本次引用是否命中需要换代的当前默认 Chat。
func (op *SendMainConversationMessage) damagedCurrentDefaultQuote(ctx context.Context, conv models.MainConversation, work models.MainConversationWork, directed bool) (bool, error) {
	if global.ChatService == nil {
		return false, nil
	}
	_, err := global.ChatService.LoadExecutionChat(ctx, work.WorkChatID)
	if !mainconversation.IsDefaultWorkCorruption(work.WorkChatID, err) {
		return false, nil
	}
	if op.SubjectType == "waker" || directed {
		return true, nil
	}
	current, err := global.MainConversationService.DefaultSource(ctx, conv)
	return current.WorkChatID == work.WorkChatID, err
}

func publicReplyInstruction(quoted models.MainConversationMessage) (workinput.Instruction, error) {
	excerpt, truncated := quotePrefix(quoted.Content)
	if truncated && strings.TrimSpace(excerpt) == "" {
		excerpt, _ = quotePrefix(strings.TrimLeftFunc(quoted.Content, unicode.IsSpace))
	}
	data := map[string]any{"messageId": quoted.ID, "role": quoted.Role, "text": excerpt, "truncated": truncated}
	if quoted.PartnerWakerID != "" {
		data["partnerId"] = quoted.PartnerWakerID
		if quoted.Role == string(constants.MessageRoleUser) {
			data["role"] = "partner"
		}
	}
	reference, err := json.Marshal(data)
	if err != nil {
		return workinput.Instruction{}, err
	}
	return workinput.Instruction{Name: constants.ChatReplyTargetContextName, Content: string(reference)}, nil
}

// quotePrefix 取得一条公开发言的有界摘录，保留完整 Unicode 字符。
func quotePrefix(text string) (string, bool) {
	remaining := constants.ChatReplyExcerptLimit
	for offset := range text {
		if remaining == 0 {
			return text[:offset], true
		}
		remaining--
	}
	return text, false
}
