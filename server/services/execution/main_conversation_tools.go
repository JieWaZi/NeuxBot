package execution

import (
	"context"
	"strings"
	"sync/atomic"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	agentapi "github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

// MainConversationMessages 根据宿主预留的工作 Chat 访问公开消息、回执及所属团队名册。
type MainConversationMessages interface {
	WorkMessages(ctx context.Context, workChatID string, before int64, limit int) ([]models.MainConversationMessage, bool, error)
	WorkMessage(ctx context.Context, workChatID, messageID string, offset int) (string, error)
	WorkTeamMembers(ctx context.Context, chat models.Chat, teamID string) ([]map[string]any, error)
	PublishWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error)
	PublishQuotedWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error)
	PublishProgressWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string, quote bool) (models.MainConversationMessage, bool, error)
	PublishReportWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string, progressOnly bool) (models.MainConversationMessage, bool, error)
	Published(ctx context.Context, chatID, executionID, callKey string) (models.MainConversationMessage, bool, error)
	HasWorkReply(ctx context.Context, chatID, executionID string) (bool, error)
	HasAutomaticTaskReceipt(ctx context.Context, chatID, executionID string) (bool, error)
	DelegationTargets(ctx context.Context, conv models.MainConversation, actor string) (workinput.Instruction, error)
}

const defaultMainAnswerReceipt = "\x00final-answer"

// teamMembersBinding 将名册查询限定在本轮已选定的团队和工作 Chat。
func teamMembersBinding(chat models.Chat, teamID string, conversation MainConversationMessages) capability.Binding {
	return capability.Binding{
		Operation: constants.TeamMembersListOperation,
		Call: func(ctx context.Context, _ capability.Request) (capability.Result, error) {
			items, err := conversation.WorkTeamMembers(ctx, chat, teamID)
			if err != nil {
				return capability.Result{}, err
			}
			return capability.Result{Data: map[string]any{"items": items}}, nil
		},
	}
}

// mainConversationInstruction 仅在本轮拥有公开发言能力时提供对应的模型指引。
func mainConversationInstruction(bindings []capability.Binding) (agentapi.Instruction, bool) {
	var hasPost, hasDispatch, hasQuestionCreate, hasQuestionWait bool
	for _, binding := range bindings {
		switch binding.Operation {
		case constants.ConversationMessagePostOperation:
			hasPost = true
		case constants.ConversationWorkDispatchOperation:
			hasDispatch = true
		case "interaction.questions.create":
			hasQuestionCreate = true
		case "interaction.questions.wait":
			hasQuestionWait = true
		}
	}
	if !hasPost {
		return agentapi.Instruction{}, false
	}
	content := "Answer main conversation inputs in the bound conversation and follow any input destination. Whatever started the turn, post results, findings or blockers meant for the main conversation within its authorized scope. "
	if hasDispatch {
		content = "For a public main conversation input, follow the " + constants.ConversationPublicReplyContextName + " instruction. Use the post tool for all user-facing messages, including ordinary answers. " +
			"Follow the stated reply destination for a private input and keep its original text private. Only dispatch from a public main conversation input. " +
			"Call conversations.work.dispatch (conversations_work_dispatch over MCP) when the user asks for a worker, explicitly asks for another local partner, or when substantial independent work can run while the user keeps chatting. For another partner, have the worker delegate the job to that partner. The accepted handoff has its own timeline entry. Handle short or tightly coupled work here. Keep concurrent edits to the same files in one work conversation unless their write scopes are separate. " +
			"Make one call per independent task. Keep dependent steps and results that share the same analysis together in one worker, even when the user asks for separate messages. One worker can post each result from its task as it becomes ready. Give the worker a self-contained brief with the goal, relevant context and limits, and a clear completion condition. Use a stable requestId per task and reuse it with the same parameters on retries. Take inputMessageId from the host's " + constants.ConversationDispatchInputContextName + " context for the user message that requests the task. " +
			"For new work, set project to the exact configured project name the user selected, or workingDirectory to the absolute path they designate as this task's workspace in the current message. Interpret meaning in the user's language, including answers to your scope questions. Examples, exclusions, output destinations, and paths from prior messages or tools do not authorize a workspace. Use the assigned worker workspace for self-contained work and leave both fields empty. Ask a targeted question if a required scope is ambiguous. If dispatch reports that the host already asked for a project or folder, do not repeat the question or the failed command. Handle independent requests and let the user reply in the main conversation. " +
			"For a follow-up that keeps the same workspace, pass the existing ticketId or the replyToMessageId of its public assignment or result. Find public messages with conversations.messages.list or conversations.messages.get. Treat acceptance as a handoff. Workers publish their own results, so continue your part or end the turn. " +
			"After posting the answer or handing off all requested work, end the turn. Keep any native wrap-up in the work transcript. "
	}
	content += "Use conversations.messages.post (conversations_messages_post over MCP) to publish to the bound conversation. " +
		capability.ConversationMessageDeliveryGuidance + " Read earlier posts via conversations.messages.list."
	if hasQuestionCreate && hasQuestionWait {
		content += " If the assigned task needs an input you cannot establish from authorized evidence, ask with interaction.questions.create (interaction_questions_create over MCP) within this work. Use the live schema and a stable requestId. Do not post the question as a chat reply or end the turn. Call interaction.questions.wait (interaction_questions_wait over MCP) with the returned questionId. On completed=false, wait again with the same ID. Continue the dependent work when the actual user answer is accepted."
	}
	return agentapi.Instruction{Name: "Public conversation messages", Content: content}, true
}

// mainAnswerPreview 只将原生 Runtime 明确标为最终答复的正文发布到主会话实时流。
func (work *nativeExecutionWork) mainAnswerPreview(hub *events.Hub) func(context.Context, agentapi.AgentEvent) {
	ticket := work.input.ticket
	if hub == nil || ticket.PublicMessageID == "" || (ticket.OwnerKind != "waker" && ticket.OwnerKind != "team") {
		return nil
	}
	for _, grant := range work.input.toolCapabilities {
		if !grant.StreamMainAnswer || grant.canPreviewFinal == nil {
			continue
		}
		var authorize func(context.Context, models.Chat) error
		if ticket.OwnerKind == "team" {
			authority, ok := ticket.MainConversation.(interface {
				AuthorizeWorkActor(context.Context, models.Chat) error
			})
			if !ok {
				return nil
			}
			authorize = authority.AuthorizeWorkActor
		}
		resource := events.Resource{Kind: ticket.OwnerKind, ID: ticket.OwnerID}
		id := models.MainConversationMessageID("assistant", ticket.Address.ID, work.chat.ID, work.execution.ID, defaultMainAnswerReceipt)
		return mainAnswerObserver(id, grant.canPreviewFinal, func(ctx context.Context, id, content string) {
			if authorize != nil {
				locked, release, err := teamwork.Acquire(ctx, ticket.OwnerID)
				if err != nil {
					return
				}
				defer release()
				if authorize(locked, work.chat) != nil {
					return
				}
			}
			if grant.canPreviewFinal() {
				_ = events.EmitTransient(hub, constants.MainConversationEventTopic, "main-conversations.answer", resource, map[string]string{
					"conversationId": ticket.Address.ID, "workChatId": work.chat.ID, "executionId": work.execution.ID,
					"inputMessageId": ticket.PublicMessageID, "id": id, "content": content,
				})
			}
		})
	}
	return nil
}

func mainAnswerObserver(messageID string, canPreview func() bool, publish func(context.Context, string, string)) func(context.Context, agentapi.AgentEvent) {
	const maxPreviewBytes = 32 * 1024
	var itemID string
	var body strings.Builder
	overflow := false
	var lastSent time.Time
	return func(ctx context.Context, event agentapi.AgentEvent) {
		if event.Kind != "text" || event.MessageID == "" || event.Message == nil || !canPreview() {
			return
		}
		if itemID != event.MessageID {
			body.Reset()
			itemID, overflow = event.MessageID, false
			lastSent = time.Time{}
		}
		if replacement := event.Message.ReplacementText; replacement != nil {
			body.Reset()
			event.Text, overflow = *replacement, false
		}
		if len(event.Text) <= maxPreviewBytes-body.Len() {
			body.WriteString(event.Text)
		} else {
			overflow = true
		}
		if overflow || body.Len() == 0 || event.Message.Source != acpmeta.MessageSourceNativePhase || event.Message.Phase != acpmeta.MessagePhaseFinal {
			return
		}
		if !event.Message.Complete && time.Since(lastSent) < 50*time.Millisecond {
			return
		}
		lastSent = time.Now()
		publish(ctx, messageID, body.String())
	}
}

// MainConversationTools 只用于主会话的工作接纳。调用者传入接纳的 Chat、执行和原始交办，领域服务校验其归属。
func MainConversationTools(workChatID, executionID, originalPublicMessageID string, conversation MainConversationMessages, dispatch ...capability.Binding) []ToolCapability {
	if workChatID == "" || executionID == "" || conversation == nil {
		return nil
	}
	var attempted, deliveryHandled atomic.Bool
	markAttempt := func(capability.Request) { attempted.Store(true) }
	markPostAttempt := func(req capability.Request) {
		progress, _ := req.Params["progressOnly"].(bool)
		if !progress {
			markAttempt(req)
		}
	}
	post := capability.Binding{
		Attempt:   markPostAttempt,
		Operation: constants.ConversationMessagePostOperation,
		Call: func(ctx context.Context, req capability.Request) (capability.Result, error) {
			markPostAttempt(req)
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
			if !progress && !msg.ProgressOnly {
				deliveryHandled.Store(true)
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
	bindings := []capability.Binding{publicHistoryBinding(workChatID, conversation), post, publicMessageBinding(workChatID, conversation)}
	for _, binding := range dispatch {
		binding.Attempt = markAttempt
		call := binding.Call
		binding.Call = func(ctx context.Context, req capability.Request) (capability.Result, error) {
			result, err := call(ctx, req)
			if err == nil {
				deliveryHandled.Store(true)
			}
			return result, err
		}
		bindings = append(bindings, binding)
	}
	return []ToolCapability{{
		ID: constants.ConversationMessagesGuide, Name: "主会话消息", Bindings: bindings,
		canSteerBeforeReply: func() bool { return !attempted.Load() },
		canPreviewFinal:     func() bool { return !deliveryHandled.Load() },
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
	dispatch, hasDispatch := conversation.(interface {
		HasDispatchResponse(context.Context, string, string, bool) (bool, error)
		UndeliveredDispatchInput(context.Context, string, string) (string, error)
	})
	var dispatched bool
	if hasDispatch {
		var err error
		dispatched, err = dispatch.HasDispatchResponse(ctx, chatID, executionID, true)
		if err != nil {
			return err
		}
	}
	if dispatched {
		// 回执重放使用原交付身份。混合回合的兜底正文只送到仍待答的输入。
		if _, found, err := conversation.Published(ctx, chatID, executionID, defaultMainAnswerReceipt); found || err != nil {
			return err
		}
		var err error
		replyID, err = dispatch.UndeliveredDispatchInput(ctx, chatID, executionID)
		if replyID == "" || err != nil {
			return err
		}
	} else if found, err := conversation.HasWorkReply(ctx, chatID, executionID); found || err != nil {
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
		if hasDispatch && !dispatched {
			if found, err := dispatch.HasDispatchResponse(ctx, chatID, executionID, false); found || err != nil {
				return err
			}
		}
		return status_error.ConversationReplyDeliveryFailed
	}
	_, _, err = conversation.PublishWithReceipt(ctx, chatID, executionID, defaultMainAnswerReceipt, text, replyID)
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
