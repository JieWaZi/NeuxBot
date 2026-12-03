package execution

import (
	"context"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
)

// MainConversationSteerer 将已路由的公开追加交给当前原生回合。空执行标识允许沿原队列开启下一轮。
type MainConversationSteerer interface {
	// SteerMainConversation 只使用仍持有来源 Chat 占位的执行。
	SteerMainConversation(context.Context, WorkIntent, func(context.Context, string) error) (string, error)
}

// MainConversationSteeringID 区分原生追加尝试与同一排队输入后续可能启动的正常回合。
func MainConversationSteeringID(chatID, executionID string) string {
	return (requestidempotency.Identity{ID: executionID}).ResourceID("main-native-steer", chatID)
}

// SteerMainConversation 使用已经准备好的原生回合和已接纳配置。
func (m *service) SteerMainConversation(ctx context.Context, intent WorkIntent, publish func(context.Context, string) error) (string, error) {
	target := m.nativeSteering(intent.Chat.ChatID, "")
	if !intent.MainConversationSteering || target == nil || target.beforePublicReply == nil {
		return "", nil
	}
	return target.steerMainConversation(ctx, intent, publish)
}

func (target *nativeSteeringTarget) steerMainConversation(ctx context.Context, intent WorkIntent, publish func(context.Context, string) error) (string, error) {
	if !target.beforePublicReply() || !target.compatible(intent.Options) {
		return "", nil
	}
	if intent.BeforeQueuedNativeCommit == nil || intent.Input.SubmissionID == "" || intent.UserMessageID == "" || publish == nil {
		return "", status_error.BadRequest
	}
	input := agent.TurnRequest{HostInvocationID: MainConversationSteeringID(target.chat.ID, intent.ExecutionID), ExecutionID: target.execution.ID,
		Text: intent.Input.Content, UsageWakerID: target.chat.WakerID}
	for _, instruction := range intent.Input.ContextInstructions {
		input.Context = append(input.Context, agent.TurnFact{Name: instruction.Name, Value: instruction.Content})
	}
	entered := false
	ports := agent.TurnPorts{
		Admit: func(ctx context.Context, _ agent.TurnAdmission) (agent.ConversationBatch, error) {
			if !target.beforePublicReply() {
				return agent.ConversationBatch{}, status_error.RuntimeUnavailable
			}
			return target.journal.PrepareTurnAdmission(ctx, chatservice.StartedTurn{Chat: target.chat, Execution: target.execution,
				Facts: []eventlog.AppendInput{{Type: constants.ChatEventTypeUserMessageCreated, MessageID: intent.UserMessageID, ExecutionID: target.execution.ID,
					Data: marshalData(eventlog.MessageCreatedData{MainConversationTriggerID: intent.Ticket.PublicMessageID,
						SubmissionID: intent.Input.SubmissionID, Role: constants.MessageRoleUser, Actor: intent.Input.Actor, Content: intent.Input.Content})}}},
				"turn:"+input.HostInvocationID)
		},
		CommitAdmission: func(ctx context.Context, commit func(context.Context) error) error {
			entered = true
			return intent.AdmissionBoundary.Commit(ctx, func(ctx context.Context) error {
				if err := intent.BeforeQueuedNativeCommit(ctx); err != nil {
					return err
				}
				return commit(ctx)
			})
		},
		Committed: func(receipt agent.CommitReceipt) { target.journal.ObserveCommitted(target.chat.ID, receipt) },
		Steered:   func(ctx context.Context) error { return publish(ctx, target.execution.ID) },
	}
	result, err := target.turn.Steer(ctx, input, ports)
	if !entered {
		return "", ctx.Err()
	}
	if result.Accepted() {
		return target.execution.ID, err
	}
	if err != nil {
		return "", err
	}
	return "", status_error.RuntimeExecutionFailed
}
