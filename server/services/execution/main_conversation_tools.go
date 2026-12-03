package execution

import (
	"context"
	"sync/atomic"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

// MainConversationMessages 根据宿主预留的工作 Chat 读取公开历史、发表消息并查询耐久回执。
type MainConversationMessages interface {
	WorkMessages(ctx context.Context, workChatID string, before int64, limit int) ([]models.MainConversationMessage, bool, error)
	WorkMessage(ctx context.Context, workChatID, messageID string, offset int) (string, error)
	PublishWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error)
	PublishQuotedWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error)
	PublishProgressWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string, quote bool) (models.MainConversationMessage, bool, error)
	PublishReportWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error)
	Published(ctx context.Context, chatID, executionID, callKey string) (models.MainConversationMessage, bool, error)
	HasWorkReply(ctx context.Context, chatID, executionID string) (bool, error)
	HasAutomaticTaskReceipt(ctx context.Context, chatID, executionID string) (bool, error)
	DelegationTargets(ctx context.Context, conv models.MainConversation, actor string) (workinput.Instruction, error)
}

// mainConversationInstruction 仅在本轮拥有公开发言能力时提供对应的模型指引。
func mainConversationInstruction(bindings []capability.Binding) (agentapi.Instruction, bool) {
	var hasPost, hasQuestionCreate, hasQuestionWait bool
	for _, binding := range bindings {
		switch binding.Operation {
		case constants.ConversationMessagePostOperation:
			hasPost = true
		case "interaction.questions.create":
			hasQuestionCreate = true
		case "interaction.questions.wait":
			hasQuestionWait = true
		}
	}
	if !hasPost {
		return agentapi.Instruction{}, false
	}
	content := "Use conversations.messages.post (conversations_messages_post over MCP) for the bound main conversation. The work transcript stays private. " +
		"Answer main conversation inputs there and follow any input destination. Whatever started the turn, post results, findings or blockers meant for the main conversation within its authorized scope. " +
		"For longer work that has not been acknowledged, post one short first-step message with progressOnly=true before the first slow operation. Use progressOnly=true for any update that does not answer the user. If the Router already acknowledged it, skip this greeting. When asked for multiple independent results, post each verified finding with its own evidence as soon as it is ready, before collecting the next. For five news items, make five separate posts, each with a title, significance, and source link. Do not hold the first four for the fifth or repeat the list at the end. Do not post reasoning, tool chatter, or empty progress. Use quoteReply on the post that answers the assigned input when a quote helps. " +
		"Use a separate requestId per post. Recover uncertain receipts with the original requestId and content. Read earlier posts via conversations.messages.list."
	if hasQuestionCreate && hasQuestionWait {
		content += " If the assigned task needs an input you cannot establish from authorized evidence, ask with interaction.questions.create (interaction_questions_create over MCP) within this work. Use the live schema and a stable requestId. Do not post the question as a chat reply or end the turn. Call interaction.questions.wait (interaction_questions_wait over MCP) with the returned questionId. On completed=false, wait again with the same ID. Continue the dependent work when the actual user answer is accepted."
	}
	return agentapi.Instruction{Name: "Public conversation messages", Content: content}, true
}

// MainConversationTools 只用于主会话的工作接纳。调用者传入接纳的 Chat、执行和原始交办，领域服务校验其归属。
func MainConversationTools(workChatID, executionID, originalPublicMessageID string, conversation MainConversationMessages) []ToolCapability {
	if workChatID == "" || executionID == "" || conversation == nil {
		return nil
	}
	var attempted atomic.Bool
	markAttempt := func() { attempted.Store(true) }
	post := capability.Binding{
		Attempt:   markAttempt,
		Operation: constants.ConversationMessagePostOperation,
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			markAttempt()
			content, _ := req.Params["content"].(string)
			quoteReply, _ := req.Params["quoteReply"].(bool)
			progress, _ := req.Params["progressOnly"].(bool)
			publish := conversation.PublishWithReceipt
			if progress {
				publish = func(ctx context.Context, chatID, executionID, requestID, content, replyID string) (models.MainConversationMessage, bool, error) {
					return conversation.PublishProgressWithReceipt(ctx, chatID, executionID, requestID, content, replyID, quoteReply)
				}
			} else if quoteReply {
				publish = conversation.PublishQuotedWithReceipt
			}
			msg, replayed, err := publish(ctx, workChatID, executionID, req.RequestID, content, originalPublicMessageID)
			if util.HasStatusCode(err, status_error.CreateRequestConflict) {
				return capability.Result{}, status_error.AgentCommandRequestConflict
			}
			if err != nil {
				return capability.Result{}, err
			}
			return publicMessageReceipt(msg.ID, replayed), nil
		},
		Receipt: func(ctx context.Context, key string) (capability.Result, error) {
			msg, found, err := conversation.Published(ctx, workChatID, executionID, key)
			if err != nil {
				return capability.Result{}, err
			}
			if !found {
				return capability.Result{}, status_error.AgentReceiptNotFound
			}
			return publicMessageReceipt(msg.ID, true), nil
		},
	}
	return []ToolCapability{{
		ID: constants.ConversationMessagesGuide, Name: "主会话消息", Bindings: []capability.Binding{publicHistoryBinding(workChatID, conversation), post, publicMessageBinding(workChatID, conversation)},
		canSteerBeforeReply: func() bool { return !attempted.Load() },
		publishFinal: func(ctx context.Context, answer func(context.Context) (string, error)) error {
			return deliverDefaultMainAnswer(ctx, conversation, workChatID, executionID, originalPublicMessageID, answer)
		},
		validateWork: func(chat models.Chat, actualExecutionID string) error {
			if !chat.HiddenFromWakerHistory || chat.ID != workChatID || actualExecutionID != executionID {
				return status_error.AgentContextUnauthorized
			}
			return nil
		},
	}}
}

// deliverDefaultMainAnswer 依据同一耐久回执在运行或重启后交付已验证的终答。
func deliverDefaultMainAnswer(ctx context.Context, conversation MainConversationMessages, chatID, executionID, replyID string, answer func(context.Context) (string, error)) error {
	if replyID == "" {
		return nil
	}
	if found, err := conversation.HasWorkReply(ctx, chatID, executionID); found || err != nil {
		return err
	}
	text, err := answer(ctx)
	if err != nil {
		return err
	}
	if text == "" {
		if found, err := conversation.HasAutomaticTaskReceipt(ctx, chatID, executionID); found || err != nil {
			return err
		}
		return status_error.ConversationReplyDeliveryFailed
	}
	_, _, err = conversation.PublishWithReceipt(ctx, chatID, executionID, "\x00final-answer", text, replyID)
	return err
}

// publicHistoryBinding 返回同一公开会话的消息，私有工作来源与执行元数据留在宿主。
func publicHistoryBinding(workChatID string, conversation MainConversationMessages) capability.Binding {
	return capability.Binding{Operation: constants.ConversationMessagesListOperation, Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
		var page struct {
			// BeforeSequence 只读取该游标之前的公开发言。
			BeforeSequence int64 `json:"beforeSequence"`
			// Limit 是本次最多返回的发言数。
			Limit int `json:"limit"`
		}
		if err := capability.DecodeParams(req.Params, &page); err != nil {
			return capability.Result{}, err
		}
		if page.Limit == 0 {
			page.Limit = 20
		}
		rows, more, err := conversation.WorkMessages(ctx, workChatID, page.BeforeSequence, page.Limit)
		if err != nil {
			return capability.Result{}, err
		}
		messages := make([]capability.PublicHistoryMessage, 0, len(rows))
		for _, row := range rows {
			messages = append(messages, capability.PublicHistoryMessage{
				ID: row.ID, Role: row.Role, Content: row.Content, CreatedAt: row.CreatedAt,
				ReplyToMessageID: row.ReplyToMessageID, Sequence: row.Sequence,
			})
		}
		return capability.PublicHistoryPage(messages, more)
	}}
}

// publicMessageBinding 沿同一会话授权读取被分页截断的正文。
func publicMessageBinding(workChatID string, conversation MainConversationMessages) capability.Binding {
	return capability.Binding{Operation: constants.ConversationMessageGetOperation, Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
		var input struct {
			// MessageID 定位当前公开会话中的一条消息。
			MessageID string `json:"messageId"`
			// ContentOffset 是上次响应返回的 UTF-8 字节位置。
			ContentOffset int `json:"contentOffset"`
		}
		if err := capability.DecodeParams(req.Params, &input); err != nil {
			return capability.Result{}, err
		}
		window, err := conversation.WorkMessage(ctx, workChatID, input.MessageID, input.ContentOffset)
		if err != nil {
			return capability.Result{}, err
		}
		content, next, valid := capability.PublicMessageChunk(window, 0)
		if !valid {
			return capability.Result{}, status_error.AgentInputInvalid
		}
		data := map[string]any{"messageId": input.MessageID, "content": content}
		if next != 0 {
			data["nextContentOffset"] = input.ContentOffset + next
		}
		return capability.Result{Data: data}, nil
	}}
}

func publicMessageReceipt(id string, replayed bool) capability.Result {
	return capability.Result{CommandID: id, Replayed: replayed, Data: map[string]any{"messageId": id}}
}
