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
		work, err = service.ConversationSource(ctx, conversationID, quoted.SourceChatID)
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

// attachReply 保留明确引用的正文，只有可继续的工作才同时绑定来源。原默认来源退役时回到当前默认来源。
func (b *mainDelivery) attachReply(ctx context.Context, op *SendMainConversationMessage, submission mainSubmission) error {
	id := b.item.PublicReplyID
	if id == "" {
		return nil
	}
	message, quotedWork, quote, err := op.resolveReply(ctx, b.conversation.ID, id)
	if err != nil {
		return err
	}
	source, useCurrentDefault, err := submission.replySource(ctx, b.conversation, b.work, quotedWork)
	if err != nil {
		return err
	}
	if source.WorkChatID != "" {
		b.work, b.item.TicketReplyID = source, id
	} else if useCurrentDefault {
		b.route.Default = true
	}
	b.reference = message
	b.item.Input.ContextInstructions = append(b.item.Input.ContextInstructions, quote)
	return nil
}

// replySource 将引用正文和工作归属分开。没有可续办来源时，正文仍作为引用交给本轮。
func (s mainSubmission) replySource(ctx context.Context, conv models.MainConversation, accepted, quoted models.MainConversationWork) (source models.MainConversationWork, useCurrentDefault bool, err error) {
	body := s.body
	if quoted.WorkChatID == "" || (body.MemberWakerID != "" && body.MemberWakerID != quoted.WakerID) {
		return source, false, nil
	}
	if quoted.IsDefaultSource() && !body.DefaultConversation && mainconversation.HasWorkResources(s.input) {
		// 资源由独立工作接收，不能挂到被引用的默认 Chat 上。
		return source, false, nil
	}
	if body.DefaultConversation && s.choice == chooseDefault && !quoted.IsDefaultSource() {
		return source, false, status_error.ChatReplyTargetUnavailable
	}
	if quoted.IsDefaultSource() && !body.hasExplicitScope() {
		if quoted.IsRetiredDefaultSource() && accepted.WorkChatID != quoted.WorkChatID {
			return source, true, nil
		}
		if accepted.WorkChatID == "" {
			damaged, err := damagedCurrentDefaultQuote(ctx, conv, quoted, body.MemberWakerID != "")
			if err != nil || damaged {
				return source, damaged, err
			}
		}
	}
	if accepted.WorkChatID != "" && accepted.WorkChatID != quoted.WorkChatID {
		return source, false, status_error.CreateRequestConflict
	}
	return quoted, false, nil
}

// damagedCurrentDefaultQuote 判断本次引用是否命中需要换代的当前默认 Chat。
func damagedCurrentDefaultQuote(ctx context.Context, conv models.MainConversation, work models.MainConversationWork, directed bool) (bool, error) {
	if global.ChatService == nil {
		return false, nil
	}
	_, err := global.ChatService.LoadExecutionChat(ctx, work.WorkChatID)
	if !mainconversation.IsDefaultWorkCorruption(work.WorkChatID, err) {
		return false, nil
	}
	if conv.SubjectType == "waker" || directed {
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
