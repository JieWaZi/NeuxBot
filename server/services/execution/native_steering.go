package execution

import (
	"context"
	"errors"
	"strings"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
)

// NativeChatSteerer 处理普通或团队成员聊天中对确切活动执行的追加。
type NativeChatSteerer interface {
	// SteerChat 优先追加到指定回合，仅在明确缺少原生能力时停止该回合并续发。
	SteerChat(context.Context, WorkIntent) (AcceptedExecution, error)
}

// nativeSteeringTarget 固定占位所有者、配置和日志发送门。
type nativeSteeringTarget struct {
	// chat 标识现有来源及伙伴。
	chat models.Chat
	// execution 保存该回合已准备的实际运行配置。
	execution models.Execution
	// journal 是本 Chat 的权威接纳与事件入口。
	journal chatservice.NativeJournal
	// turn 拥有原生回合身份和取消边界。
	turn *agent.Turn
	// chatInputSource 是可直接引导的普通或团队成员输入来源。
	chatInputSource string
	// beforePublicReply 仅为可引导的公开默认 Chat 提供答复前检查。
	beforePublicReply func() bool
}

func (m *service) registerNativeSteering(state messageChat, execution models.Execution, journal chatservice.NativeJournal, turn *agent.Turn, request pendingMessage) {
	chat := state.chat
	target := &nativeSteeringTarget{chat: chat, execution: execution, journal: journal, turn: turn}
	if trustedWorkbenchEntryPoint(request, state) != "" ||
		(state.threadWorkspaceID != "" && request.automaticRunID == "" && request.imReplyLinkID == "" && request.message.Workflow == nil) {
		target.chatInputSource = nativeUsageSource(request, state)
	}
	if request.mainConversationSteering {
		for _, capability := range request.toolCapabilities {
			if capability.canSteerBeforeReply != nil {
				target.beforePublicReply = capability.canSteerBeforeReply
				break
			}
		}
	}
	if target.chatInputSource == "" && target.beforePublicReply == nil {
		return
	}
	registry := m.executions
	registry.mutex.Lock()
	defer registry.mutex.Unlock()
	active := registry.active[chat.ID]
	if active.executionID == execution.ID {
		active.steering = target
		registry.active[chat.ID] = active
	}
}

func (m *service) nativeSteering(chatID, expectedExecutionID string) *nativeSteeringTarget {
	m.executions.mutex.Lock()
	defer m.executions.mutex.Unlock()
	active := m.executions.active[chatID]
	if active.steering == nil || (expectedExecutionID != "" && active.executionID != expectedExecutionID) || active.context.Err() != nil {
		return nil
	}
	return active.steering
}

func (target *nativeSteeringTarget) matchesSession(options WorkOptions) bool {
	run := target.execution
	return options.SessionPolicy != constants.RuntimeSessionPolicyNew &&
		options.RuntimeID == run.RuntimeID && options.AccountID == run.AccountID &&
		options.PermissionLevel == run.PermissionLevel &&
		(options.Model == "" || options.Model == run.Model)
}

// 主会话自动追加要求完整配置一致。普通聊天的显式引导沿用正在执行的回合参数。
func (target *nativeSteeringTarget) compatible(options WorkOptions) bool {
	run := target.execution
	return target.matchesSession(options) && options.Reasoning == run.Reasoning &&
		(options.ContextWindow == "" || options.ContextWindow == run.ContextWindow) &&
		(options.Fast == nil || (run.Fast != nil && *options.Fast == *run.Fast))
}

// SteerChat 按同一提交身份查找续发回执或原生输入，重试不重复停止或发送。
func (m *service) SteerChat(ctx context.Context, intent WorkIntent) (AcceptedExecution, error) {
	chatID := intent.Chat.ChatID
	expected := intent.Input.SteerExecutionID
	body := intent.Input
	if chatID == "" || expected == "" || body.SubmissionID == "" || body.Actor != "user" || validateMessage(body.Content) != nil {
		return AcceptedExecution{}, status_error.BadRequest
	}
	if intent.Chat.Create != nil || intent.Chat.MainConversationSource != nil || intent.Ticket.Start || intent.Options.HistoryMode == constants.HistoryModeSummary ||
		body.ReplyToMessageID != "" || body.AttachmentOnly || body.CodeReferenceOnly ||
		body.Workflow != nil || len(body.Attachments)+len(body.CodeReferences)+len(body.SkillIDs)+len(body.ConnectorIDs)+len(body.PluginIDs) != 0 {
		return AcceptedExecution{}, status_error.RuntimePolicyUnsupported
	}
	if m.validateIntent != nil {
		if err := m.validateIntent(ctx, intent); err != nil {
			return AcceptedExecution{}, err
		}
	}
	identity, err := requestidempotency.NewSubmission(body.SubmissionID, []any{chatID, strings.TrimSpace(body.Content), expected, intent.Options})
	if err != nil {
		return AcceptedExecution{}, err
	}
	existing, err := m.journal.ReadSubmission(ctx, chatID, identity.ID)
	if err != nil {
		return AcceptedExecution{}, err
	}
	if existing != nil {
		// 续发产生普通执行回执。由同一接纳入口核对原输入摘要和目标，避免重放时再次停止。
		return m.Start(ctx, intent)
	}
	hostID := identity.ResourceID("chat-native-steer", chatID)
	previous, state, err := m.threads.ReadSteeredInput(ctx, chatID, hostID)
	if err != nil {
		return AcceptedExecution{}, err
	}
	if previous.ExecutionID != "" {
		if previous.ExecutionID != expected || previous.SubmissionHash != identity.Hash {
			return AcceptedExecution{}, status_error.CreateRequestConflict
		}
		switch state {
		case agent.SteeringAccepted:
			return m.steeredChatReceipt(ctx, chatID, expected, true)
		case agent.SteeringRejected:
			return AcceptedExecution{}, status_error.RuntimePolicyUnsupported
		}
		if m.IsExecutionActive(chatID, expected) {
			return AcceptedExecution{}, status_error.CreateRequestInProgress
		}
		return AcceptedExecution{}, status_error.ConversationInputUnconfirmed
	}
	target := m.nativeSteering(chatID, expected)
	if target == nil || target.chatInputSource == "" || !target.matchesSession(intent.Options) {
		return AcceptedExecution{}, status_error.RuntimePolicyUnsupported
	}
	input := agent.TurnRequest{HostInvocationID: hostID, SubmissionHash: identity.Hash, ExecutionID: expected,
		Text: body.Content, UsageWakerID: target.chat.WakerID, UsageSource: target.chatInputSource}
	var entered bool
	var gateError error
	ports := agent.TurnPorts{
		Admit: func(ctx context.Context, _ agent.TurnAdmission) (agent.ConversationBatch, error) {
			return target.journal.PrepareTurnAdmission(ctx, chatservice.StartedTurn{Chat: target.chat, Execution: target.execution,
				Facts: []eventlog.AppendInput{{Type: constants.ChatEventTypeUserMessageCreated, MessageID: hostID, ExecutionID: expected,
					Data: marshalData(eventlog.MessageCreatedData{SubmissionID: identity.ID, Role: constants.MessageRoleUser,
						Actor: body.Actor, Content: body.Content})}}}, "turn:"+hostID)
		},
		CommitAdmission: func(ctx context.Context, commit func(context.Context) error) error {
			gateError = m.commitChatSteering(ctx, target, func(ctx context.Context) error {
				entered = true
				return commit(ctx)
			})
			return gateError
		},
		Committed: func(receipt agent.CommitReceipt) { target.journal.ObserveCommitted(chatID, receipt) },
	}
	result, steerErr := target.turn.Steer(ctx, input, ports)
	switch {
	case result.Accepted() && steerErr == nil:
		// 接纳已发生，回执不依赖已取消的 HTTP 请求。
		return AcceptedExecution{Chat: target.chat, Execution: target.execution}, nil
	case result.Rejected() && entered:
		if _, state, err := m.threads.ReadSteeredInput(context.WithoutCancel(ctx), chatID, hostID); err == nil && state == agent.SteeringRejected {
			return AcceptedExecution{}, status_error.RuntimePolicyUnsupported
		}
		if gateError != nil {
			return AcceptedExecution{}, gateError
		}
		return AcceptedExecution{}, status_error.CreateRequestInProgress
	case entered:
		// 跨过发送门的输入可能迟到。调用方按同一身份等待原生耗用证据。
		return AcceptedExecution{}, status_error.CreateRequestInProgress
	case gateError != nil:
		return AcceptedExecution{}, gateError
	case ctx.Err() != nil:
		return AcceptedExecution{}, ctx.Err()
	case errors.Is(steerErr, status_error.RuntimeSteeringUnsupported):
		return m.continueUnsupportedSteering(ctx, target, intent)
	default:
		return AcceptedExecution{}, status_error.RuntimePolicyUnsupported
	}
}

// continueUnsupportedSteering 仅在原生输入尚未提交时调用。停止前在接纳锁内复核
// 原执行和交互状态，释放锁后等待该执行交出占位，续发仍由 Start 做准入和去重。
func (m *service) continueUnsupportedSteering(ctx context.Context, target *nativeSteeringTarget, intent WorkIntent) (AcceptedExecution, error) {
	var released <-chan struct{}
	var lifecycle context.Context
	err := m.commitChatSteering(ctx, target, func(ctx context.Context) error {
		registry := m.executions
		registry.mutex.Lock()
		defer registry.mutex.Unlock()
		if err := ctx.Err(); err != nil {
			return err
		}
		active := registry.active[target.chat.ID]
		if active.steering != target || active.context.Err() != nil {
			return status_error.RuntimePolicyUnsupported
		}
		released, lifecycle = active.released, registry.lifecycleContext
		active.cancel()
		return nil
	})
	if err != nil {
		return AcceptedExecution{}, err
	}
	// 停止已生效。交接由 Core 生命周期控制，前端断开后仍可按原提交核对回执。
	select {
	case <-released:
		return m.Start(lifecycle, intent)
	case <-lifecycle.Done():
		return AcceptedExecution{}, lifecycle.Err()
	}
}

// commitChatSteering 沿用 SteerChat 已准入的来源。发送前只检查本轮是否还可接收输入。
func (m *service) commitChatSteering(ctx context.Context, target *nativeSteeringTarget, commit func(context.Context) error) error {
	if m.acquireTeamChatInput != nil {
		locked, release, err := m.acquireTeamChatInput(ctx, target.chat, true)
		if err != nil {
			return err
		}
		defer release()
		ctx = locked
	}
	release, err := chatstorage.AcquireAdmission(m.storage.Root(), target.chat.WakerID, target.chat.ID)
	if err != nil {
		return err
	}
	defer release()
	if m.nativeSteering(target.chat.ID, target.execution.ID) != target {
		return status_error.RuntimePolicyUnsupported
	}
	chat, err := m.journal.LoadExecutionChat(ctx, target.chat.ID)
	if err != nil {
		return err
	}
	if len(chat.PendingApprovals)+len(chat.PendingElicitations) != 0 {
		return status_error.RuntimePolicyUnsupported
	}
	return commit(ctx)
}

func (m *service) steeredChatReceipt(ctx context.Context, chatID, executionID string, replayed bool) (AcceptedExecution, error) {
	chat, err := m.journal.LoadExecutionChat(ctx, chatID)
	if err != nil {
		return AcceptedExecution{}, err
	}
	run, err := m.journal.ReadExecution(ctx, chatID, executionID)
	if err != nil {
		return AcceptedExecution{}, err
	}
	return AcceptedExecution{Chat: chat, Execution: run, Replayed: replayed}, nil
}
