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
	// SteerChat 在不启动或取消执行的情况下尝试接纳新输入。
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

func (target *nativeSteeringTarget) compatible(options WorkOptions) bool {
	run := target.execution
	return options.SessionPolicy != constants.RuntimeSessionPolicyNew &&
		options.RuntimeID == run.RuntimeID && options.AccountID == run.AccountID &&
		options.PermissionLevel == run.PermissionLevel && options.Reasoning == run.Reasoning &&
		(options.Model == "" || options.Model == run.Model) &&
		(options.ContextWindow == "" || options.ContextWindow == run.ContextWindow) &&
		(options.Fast == nil || (run.Fast != nil && *options.Fast == *run.Fast))
}

// SteerChat 重放只认同一输入的原生耗用记录，即使界面请求在回执前断开。
func (m *service) SteerChat(ctx context.Context, intent WorkIntent) (AcceptedExecution, error) {
	chatID := intent.Chat.ChatID
	expected := intent.Input.SteerExecutionID
	body := intent.Input
	if chatID == "" || expected == "" || body.Actor != "user" || validateMessage(body.Content) != nil {
		return AcceptedExecution{}, status_error.BadRequest
	}
	if intent.Ticket.Start || body.ReplyToMessageID != "" || body.AttachmentOnly || body.CodeReferenceOnly ||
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
	if existing, err := m.journal.ReadSubmission(ctx, chatID, identity.ID); err != nil || existing != nil {
		if err != nil {
			return AcceptedExecution{}, err
		}
		return AcceptedExecution{}, status_error.CreateRequestConflict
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
	if target == nil || target.chatInputSource == "" || !target.compatible(intent.Options) {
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
			gateError = m.commitChatSteering(ctx, target, intent, func(ctx context.Context) error {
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
		return AcceptedExecution{}, steerErr
	default:
		return AcceptedExecution{}, status_error.RuntimePolicyUnsupported
	}
}

func (m *service) commitChatSteering(ctx context.Context, target *nativeSteeringTarget, intent WorkIntent, commit func(context.Context) error) error {
	if m.acquireTeamChatInput != nil {
		locked, release, err := m.acquireTeamChatInput(ctx, target.chat.ID, true)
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
	if m.validateIntent != nil {
		if err := m.validateIntent(ctx, intent); err != nil {
			return err
		}
	}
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
