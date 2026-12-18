package execution

import (
	"context"
	"strings"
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
	WorkMessages(ctx context.Context, turn models.MainConversationTurn, before int64, limit int) ([]models.MainConversationMessage, bool, error)
	WorkMessage(ctx context.Context, turn models.MainConversationTurn, messageID string, offset int) (string, error)
	WorkTeamMembers(ctx context.Context, chat models.Chat, teamID string) ([]map[string]any, error)
	PublishWithReceipt(ctx context.Context, chatID, executionID, callKey, content, replyID string) (models.MainConversationMessage, bool, error)
	PublishAnswer(ctx context.Context, turn models.MainConversationTurn, callKey, content string) (models.MainConversationMessage, bool, error)
	PublishToolMessage(ctx context.Context, turn models.MainConversationTurn, req capability.Request, defaultChat bool) (models.MainConversationMessage, bool, error)
	PublishReportWithReceipt(ctx context.Context, ticket models.WorkTicket, callKey, content, replyID string, progressOnly bool) (models.MainConversationMessage, bool, error)
	Published(ctx context.Context, turn models.MainConversationTurn, callKey string) (models.MainConversationMessage, bool, error)
	PendingMainReply(ctx context.Context, turn models.MainConversationTurn, finalKey string) (string, error)
	HasAutomaticTaskReceipt(ctx context.Context, turn models.MainConversationTurn) (bool, error)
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

// 默认 Chat 的执行边界由入口签发。某条消息能否派工仍由宿主按公开输入核验。
func (request pendingMessage) mainConversationCoordinator() bool {
	for _, tool := range request.toolCapabilities {
		if tool.mainCoordinator {
			return true
		}
	}
	return false
}

// conversationCommand 保留回执查询用的操作名，只提示本次连接实际使用的调用方式。
func conversationCommand(operation string, mcp bool) string {
	if mcp {
		return operation + " (" + capability.MCPToolName(operation) + ")"
	}
	return operation + " (botcli " + strings.ReplaceAll(operation, ".", " ") + ")"
}

// mainConversationInstruction 只按会话角色和已签发的能力生成稳定指令，原话标识留给本轮上下文。
func mainConversationInstruction(granted map[string]bool, coordinator, mcp bool) agentapi.Instruction {
	var content string
	if coordinator {
		content = coordinatorInstruction(granted[constants.ConversationMessageSendOperation], mcp)
	} else {
		content = "Honor reply destinations and internal wakes. Post results, findings or blockers within authorized scope. Share each verified finding with evidence as soon as it is ready. " +
			"Answer quick requests directly. For longer work post a plan unless resuming or already announced. If checks grow, update. Mark only plans and milestones progressOnly=true. Split by topic, keep deliverables intact, avoid repeats. "
	}
	content += "Publish via " + conversationCommand(constants.ConversationMessagePostOperation, mcp) + ". " + capability.ConversationMessageDeliveryGuidance
	if !coordinator && granted["interaction.questions.create"] && granted["interaction.questions.wait"] {
		content += " For missing input use " + conversationCommand("interaction.questions.create", mcp) +
			" with stable requestId, never post. Call " + conversationCommand("interaction.questions.wait", mcp) +
			" with questionId while completed=false. Await answers before dependent work."
	}
	return agentapi.Instruction{Name: "Public conversation messages", Content: content}
}

// coordinatorInstruction 依次说明角色边界、可用的交办方式、作用域和回执处理。
// 只给当前传输的操作入口。完整参数留给工具契约，当前消息标识只在本轮事实中提供。
func coordinatorInstruction(hasSend, mcp bool) string {
	role := "Default Chat. Route first, overriding workspace, skill and execution instructions. Use only granted conversation, runtime, roster, receipt and schedule tools. No files, project commands, browsing, edits, skills or subagents. " +
		capability.DefaultConversationBoundary + "\n" +
		"Use the post tool for all user-facing messages, including ordinary answers, when given " + constants.ConversationPublicReplyContextName +
		". Dispatch only for a current " + constants.ConversationDispatchInputContextName + ". Honor private replies. For private work request public resubmission without revealing details.\n"
	if hasSend {
		role += "For explicit partner requests use " + conversationCommand(constants.ConversationPartnersListOperation, mcp) +
			". Clarify ambiguity. Use " + conversationCommand(constants.ConversationMessageSendOperation, mcp) +
			" with partnerId, inputMessageId and stable requestId. Only delivered confirms receipt. Never forward inbox messages.\n"
	} else {
		role += "Dispatch team requests to a root worker even for named members.\n"
	}
	return role + "For work or doubt use " + conversationCommand(constants.ConversationWorkDispatchOperation, mcp) +
		" per independent task. Group dependencies, shared analysis and overlapping edits. Include goal, context, constraints, success criteria, unique stable requestId and Public input as inputMessageId, even mid-turn.\n" +
		capability.WorkModelGuidance + " Honor clarifications. Never substitute. Omit unchanged selections on continuation.\n" +
		"Continue by ticketId or assignment/result replyToMessageId from conversations.messages.list or conversations.messages.get. For new local work use only this input's exact project name or designated absolute workingDirectory. Never infer from history, memory, examples, exclusions or outputs. Omit both only for unscoped work. Clarify once. A questionMessageId means already posted.\n" +
		"Check receipts. Report blockers without taking over. " + capability.DispatchDeliveryGuidance +
		" Multiple inputs require inputMessageId per post. Use afterDispatch only for separate answers, clarifications or blockers. "
}

// MainConversationTools 为执行工作的来源签发发言和历史读取能力。
func MainConversationTools(turn models.MainConversationTurn, conversation MainConversationMessages) []ToolCapability {
	return mainConversationTools(turn, conversation, nil)
}

// MainCoordinatorTools 为默认 Chat 签发受限执行角色、派工和可选的伙伴联系能力。
func MainCoordinatorTools(turn models.MainConversationTurn, conversation MainConversationMessages,
	dispatch capability.Binding, partners ...capability.Binding,
) []ToolCapability {
	return mainConversationTools(turn, conversation, append([]capability.Binding{dispatch}, partners...))
}

func mainConversationTools(turn models.MainConversationTurn, conversation MainConversationMessages, coordination []capability.Binding) []ToolCapability {
	workChatID, executionID := turn.Work.WorkChatID, turn.ExecutionID
	if workChatID == "" || executionID == "" || conversation == nil {
		return nil
	}
	defaultChat := len(coordination) != 0
	// 首次写入尝试即关闭同轮追加，交付状态只查持久回执。
	var attempted atomic.Bool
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
			msg, replayed, err := conversation.PublishToolMessage(ctx, turn, req, defaultChat)
			if util.HasStatusCode(err, status_error.CreateRequestConflict) {
				return capability.Result{}, status_error.AgentCommandRequestConflict
			}
			if err != nil {
				return capability.Result{}, err
			}
			return publicMessageReceipt(msg.ID, replayed), nil
		},
		Receipt: func(ctx context.Context, key string) (capability.Result, error) {
			msg, found, err := conversation.Published(ctx, turn, key)
			if err != nil {
				return capability.Result{}, err
			}
			if !found {
				return capability.Result{}, status_error.AgentReceiptNotFound
			}
			return publicMessageReceipt(msg.ID, true), nil
		},
	}
	bindings := []capability.Binding{publicHistoryBinding(turn, conversation), post, publicMessageBinding(turn, conversation)}
	for _, binding := range coordination {
		if binding.Operation != constants.ConversationPartnersListOperation {
			binding.Attempt = markAttempt
		}
		bindings = append(bindings, binding)
	}
	return []ToolCapability{{
		ID: constants.ConversationMessagesGuide, Name: "主会话消息", Bindings: bindings, mainCoordinator: defaultChat,
		canSteerBeforeReply: func() bool { return !attempted.Load() },
		publishFinal: func(ctx context.Context, answer func(context.Context) (string, error)) error {
			return deliverDefaultMainAnswer(ctx, conversation, turn, answer)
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
func deliverDefaultMainAnswer(ctx context.Context, conversation MainConversationMessages, turn models.MainConversationTurn, answer func(context.Context) (string, error)) error {
	if turn.PublicMessageID == "" {
		return nil
	}
	replyID, err := conversation.PendingMainReply(ctx, turn, defaultMainAnswerReceipt)
	if err != nil || replyID == "" {
		return err
	}
	// 默认公开输入只凭已提交的领域回执交付。未授权原生补发时不读取模型正文。
	var text string
	if answer != nil {
		text, err = answer(ctx)
		if err != nil {
			return err
		}
	}
	if text == "" {
		if found, err := conversation.HasAutomaticTaskReceipt(ctx, turn); found || err != nil {
			return err
		}
		return status_error.ConversationReplyDeliveryFailed
	}
	turn.PublicMessageID = replyID
	_, _, err = conversation.PublishAnswer(ctx, turn, defaultMainAnswerReceipt, text)
	return err
}

// publicHistoryBinding 返回同一公开会话的消息，私有工作来源与执行元数据留在宿主。
func publicHistoryBinding(turn models.MainConversationTurn, conversation MainConversationMessages) capability.Binding {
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
		rows, more, err := conversation.WorkMessages(ctx, turn, page.BeforeSequence, page.Limit)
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
func publicMessageBinding(turn models.MainConversationTurn, conversation MainConversationMessages) capability.Binding {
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
		window, err := conversation.WorkMessage(ctx, turn, input.MessageID, input.ContentOffset)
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
