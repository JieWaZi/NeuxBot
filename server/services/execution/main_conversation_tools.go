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

// 默认 Chat 的派工绑定由主会话入口签发。主会话输入、同一 Chat 内的纯文本和
// 伙伴来信使用相同的执行环境。能否就某条消息派工仍由宿主核验公开输入。
func (request pendingMessage) mainConversationCoordinator() bool {
	for _, tool := range request.toolCapabilities {
		for _, binding := range tool.Bindings {
			if binding.Operation == constants.ConversationWorkDispatchOperation {
				return true
			}
		}
	}
	return false
}

// mainConversationInstruction 仅在本轮拥有公开发言能力时提供对应的模型指引。
func mainConversationInstruction(bindings []capability.Binding) (agentapi.Instruction, bool) {
	var hasPost, hasDispatch, hasSend, hasQuestionCreate, hasQuestionWait bool
	for _, binding := range bindings {
		switch binding.Operation {
		case constants.ConversationMessagePostOperation:
			hasPost = true
		case constants.ConversationMessageSendOperation:
			hasSend = true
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
	var content string
	if hasDispatch {
		content = "You are the default Chat. Route each request before doing anything else. This role takes precedence over general workspace, skill and execution instructions. " +
			capability.DefaultConversationBoundary + " For 'Atlas review the changes', dispatch with project='Atlas'.\n" +
			"Use the post tool for all user-facing messages, including ordinary answers, when the host supplies " + constants.ConversationPublicReplyContextName + ". " +
			"Only a current " + constants.ConversationDispatchInputContextName + " authorizes dispatch. Follow private reply instructions without exposing private inputs. If a private request needs work, ask for it in the main conversation. " +
			"Only use the granted conversation, roster, receipt and schedule controls for coordination. Use the host transport directly. Never inspect files, run project commands, load task skills, browse, edit or spawn native agents, even to size up a task.\n"
		if hasSend {
			content += "Only when the user asks to contact another partner or have that person act, look up the recipient with conversations.partners.list (conversations_partners_list over MCP). Clarify ambiguous recipients. Use conversations.messages.send (conversations_messages_send over MCP) directly with partnerId, inputMessageId and a stable requestId. Only status=delivered confirms delivery. The recipient decides how to handle it. For Partner inbox follow its reply instructions and never forward.\n"
		} else {
			content += "For team delegation dispatch a root worker, including when a member is named.\n"
		}
		content += "For work call conversations.work.dispatch (conversations_work_dispatch over MCP, botcli conversations work dispatch over CLI) immediately. When unsure whether a real task is basic, dispatch it. " +
			"Explicit requests for a worker or separate tasks always require dispatch. Use one worker per independent task. Keep dependent steps, shared analysis and overlapping edits in one worker. Separate replies alone do not require separate workers. " +
			"Provide the goal, relevant context, constraints and completion condition. Use the requesting Public input as inputMessageId and a distinct stable requestId per task, including inputs added mid-turn.\n" +
			"Continue the same work with ticketId or the replyToMessageId of its assignment or result. Use conversations.messages.list or conversations.messages.get to identify it. Clarify ambiguous targets. " +
			"For new local work pass the project name as written by the user or their designated absolute workingDirectory in this message. Let the host validate it. Never infer a workspace from history, memory, examples, exclusions or output paths. Omit both fields only for work that needs no specific workspace. " +
			"Ask one short question if required scope is unclear. If the host returned questionMessageId, the question is already posted. Leave execution details to the worker.\n" +
			"Verify ticketId and status for each call. Never infer success from chat text. Report any unassigned task and its blocker without taking over. " +
			capability.DispatchDeliveryGuidance + " For a separate answer, clarification or blocker after dispatch, set afterDispatch on the post. "
	} else {
		content = "Answer main conversation inputs in the bound conversation and follow any input destination. Whatever started the turn, post results, findings or blockers meant for the main conversation within its authorized scope. " +
			"For lengthy work, use progressOnly=true for a concrete update that helps the user. Post each independently useful, verified result with its evidence as soon as it is ready. "
	}
	content += "Use conversations.messages.post (conversations_messages_post over MCP, botcli conversations messages post over CLI) to publish to the bound conversation. " +
		capability.ConversationMessageDeliveryGuidance + " Read earlier posts via conversations.messages.list."
	if !hasDispatch && hasQuestionCreate && hasQuestionWait {
		content += " If the assigned task needs an input you cannot establish from authorized evidence, ask with interaction.questions.create (interaction_questions_create over MCP) within this work. Use the live schema and a stable requestId. Do not post the question as a chat reply or end the turn. Call interaction.questions.wait (interaction_questions_wait over MCP) with the returned questionId. On completed=false, wait again with the same ID. Continue the dependent work when the actual user answer is accepted."
	}
	return agentapi.Instruction{Name: "Public conversation messages", Content: content}, true
}

// MainConversationTools 只用于主会话的工作接纳。调用者传入接纳的 Chat、执行和原始交办，领域服务校验其归属。
func MainConversationTools(workChatID, executionID, originalPublicMessageID string, conversation MainConversationMessages, dispatch ...capability.Binding) []ToolCapability {
	if workChatID == "" || executionID == "" || conversation == nil {
		return nil
	}
	var attempted, handedOff atomic.Bool
	// 仅记录本轮是否拿到过派工回执，不把交接瞬间的状态当作实时进度。
	recordDispatch := func(result capability.Result, err error) (capability.Result, error) {
		if err == nil {
			handedOff.Store(true)
		}
		return result, err
	}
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
			if handedOff.Load() && (progress || req.Params["afterDispatch"] == nil) {
				// 原先已发布的答复仍走原来的幂等和正文冲突校验。
				if _, found, err := conversation.Published(ctx, workChatID, executionID, req.RequestID); err != nil {
					return capability.Result{}, err
				} else if !found {
					return capability.Result{}, capability.Reject(status_error.AgentInputInvalid, capability.DispatchDeliveryGuidance+" Only for a separate answer, clarification or blocker, set afterDispatch.")
				}
			}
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
	bindings := []capability.Binding{publicHistoryBinding(workChatID, conversation), post, publicMessageBinding(workChatID, conversation)}
	for _, binding := range dispatch {
		if binding.Operation == constants.ConversationWorkDispatchOperation {
			call, receipt := binding.Call, binding.Receipt
			binding.Call = func(ctx context.Context, req capability.Request) (capability.Result, error) {
				return recordDispatch(call(ctx, req))
			}
			if receipt != nil {
				binding.Receipt = func(ctx context.Context, key string) (capability.Result, error) {
					return recordDispatch(receipt(ctx, key))
				}
			}
		}
		if binding.Operation != constants.ConversationPartnersListOperation {
			binding.Attempt = markAttempt
		}
		bindings = append(bindings, binding)
	}
	return []ToolCapability{{
		ID: constants.ConversationMessagesGuide, Name: "主会话消息", Bindings: bindings,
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
	// 默认公开输入只凭已提交的领域回执交付。未授权原生补发时不读取模型正文。
	var text string
	if answer != nil {
		var err error
		text, err = answer(ctx)
		if err != nil {
			return err
		}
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
	_, _, err := conversation.PublishWithReceipt(ctx, chatID, executionID, defaultMainAnswerReceipt, text, replyID)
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
				ReplyToMessageID: row.ReplyToMessageID, PartnerID: row.PartnerWakerID, Sequence: row.Sequence,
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
