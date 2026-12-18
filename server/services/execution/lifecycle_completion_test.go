package execution

import (
	"context"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	eventlog "github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	eventstream "github.com/JieWaZi/NeuxBot/server/internal/chat/eventstream"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
)

// terminalJournal 记录执行终态的 durable 与公开两阶段交接。
type terminalJournal struct {
	// Journal 保留本测试不使用的执行查询边界。
	chatservice.Journal
	// commitErr 模拟终态持久化失败。
	commitErr error
	// attempted 通知测试一次写入已经到达持久化边界。
	attempted chan struct{}
	// terminal 是最近一次先持久的执行终态。
	terminal chatservice.TerminalFact
	// published 在注册表交出执行占用后接收公开通知。
	published chan struct{}
}

func (j *terminalJournal) ForkChat(context.Context, chatservice.ForkInput, chatservice.NativeFork) (string, error) {
	panic("unexpected ForkChat call")
}

func (j *terminalJournal) LoadExecutionContext(context.Context, string) (chatservice.ExecutionContext, error) {
	panic("unexpected LoadExecutionContext call")
}

func (j *terminalJournal) CommitAcceptedTurn(context.Context, chatservice.StartedTurn) (chatservice.AcceptedTurn, error) {
	panic("unexpected CommitAcceptedTurn call")
}

func (j *terminalJournal) ReadRecords(string) ([]eventlog.Record, error) {
	panic("unexpected ReadRecords call")
}

func (j *terminalJournal) AppendExecutionFacts(context.Context, string, []eventlog.AppendInput) ([]eventlog.Record, error) {
	panic("unexpected AppendExecutionFacts call")
}

func (*terminalJournal) AppendInteractionFact(string, eventlog.AppendInput) (eventlog.Record, error) {
	panic("unexpected AppendInteractionFact call")
}

func (*terminalJournal) PublishInteractionFact(context.Context, eventlog.Record) {
	panic("unexpected PublishInteractionFact call")
}

func (j *terminalJournal) CommitTerminal(_ context.Context, fact chatservice.TerminalFact) (chatservice.TerminalCommit, error) {
	j.terminal = fact
	if j.attempted != nil {
		select {
		case j.attempted <- struct{}{}:
		default:
		}
	}
	return chatservice.TerminalCommit{}, j.commitErr
}

func (j *terminalJournal) PublishTerminal(chatservice.TerminalCommit) {
	j.published <- struct{}{}
}

func (j *terminalJournal) PublishLive(string, eventstream.PublicEvent) {
	panic("unexpected PublishLive call")
}

func TestFinishExecutionReleasesReservationAndPublishesDurableTerminal(t *testing.T) {
	chatID := "0123456789abcdef0123456789abcdef"
	executionID := "11111111111111111111111111111111"
	registry := newExecutionRegistry()
	registry.start(context.Background())
	t.Cleanup(registry.close)
	journal := &terminalJournal{published: make(chan struct{}, 1)}
	executionCore := &service{journal: journal, executions: registry}
	if _, err := registry.reserve(t.Context(), chatID, executionID, ""); err != nil {
		t.Fatalf("first reserve() error = %v", err)
	}

	executionCore.finishExecution(
		models.Chat{ID: chatID},
		models.Execution{ID: executionID, ChatID: chatID},
		nil, agent.TurnResult{},
		eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted},
	)
	select {
	case <-journal.published:
	default:
		t.Fatal("durable terminal was not published")
	}
	if journal.terminal.Status != constants.ExecutionStatusCompleted {
		t.Fatalf("terminal status = %q", journal.terminal.Status)
	}
	if _, err := registry.reserve(t.Context(),
		chatID,
		"22222222222222222222222222222222",
		"",
	); err != nil {
		t.Fatalf("reserve after visible terminal event error = %v", err)
	}
	registry.release(chatID, "22222222222222222222222222222222")
	registry.release(chatID, executionID)
}

func (j *terminalJournal) LoadExecutionChat(context.Context, string) (models.Chat, error) {
	panic("unexpected LoadExecutionChat call")
}

func (j *terminalJournal) ReadExecutionRecords(string, string) ([]eventlog.Record, error) {
	panic("unexpected ReadExecutionRecords call")
}

func TestFinishExecutionReleasesBeforePublishingAfterPermanentTerminalWriteFailure(t *testing.T) {
	const chatID = "0123456789abcdef0123456789abcdef"
	const executionID = "11111111111111111111111111111111"
	registry := newExecutionRegistry()
	registry.start(t.Context())
	t.Cleanup(func() {
		registry.release(chatID, executionID)
		registry.close()
	})
	journal := &terminalJournal{commitErr: status_error.ChatLogRecordInvalid, published: make(chan struct{}, 1)}
	core := &service{journal: journal, executions: registry}
	if _, err := registry.reserve(t.Context(), chatID, executionID, ""); err != nil {
		t.Fatal(err)
	}
	notified := false
	tools := []ToolCapability{{publishFinal: func(ctx context.Context, _ func(context.Context) (string, error)) error {
		events.AfterCommit(ctx, func() {
			notified = true
			if core.IsExecutionActive(chatID, executionID) {
				t.Error("the public reply event arrived before the execution slot was released")
			}
		})
		return nil
	}}}
	core.finishExecution(models.Chat{ID: chatID}, models.Execution{ID: executionID, ChatID: chatID}, tools, agent.TurnResult{}, eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted})
	if !notified || len(journal.published) != 0 {
		t.Fatal("only the committed answer event should be released")
	}
}

func TestFinishExecutionKeepsRetryOwnerUntilCoreCloses(t *testing.T) {
	const chatID = "0123456789abcdef0123456789abcdef"
	const executionID = "11111111111111111111111111111111"
	registry := newExecutionRegistry()
	registry.start(t.Context())
	t.Cleanup(registry.close)
	journal := &terminalJournal{commitErr: status_error.ChatLogError, attempted: make(chan struct{}, 1), published: make(chan struct{}, 1)}
	core := &service{journal: journal, executions: registry}
	runContext, err := registry.reserve(t.Context(), chatID, executionID, "")
	if err != nil {
		t.Fatal(err)
	}
	registry.launch(chatID, executionID, runContext, func(context.Context) {
		core.finishExecution(models.Chat{ID: chatID}, models.Execution{ID: executionID, ChatID: chatID}, nil,
			agent.TurnResult{}, eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted})
	})
	<-journal.attempted
	if !core.IsExecutionActive(chatID, executionID) {
		t.Fatal("a retryable terminal write released the original owner")
	}
	registry.close()
	if core.IsExecutionActive(chatID, executionID) || len(journal.published) != 0 {
		t.Fatal("Core shutdown left an owner or announced an unwritten terminal")
	}
}

func TestFinishExecutionGatesSharedAnswerOnSteeringPublication(t *testing.T) {
	for _, permanent := range []bool{false, true} {
		name := "temporary"
		if permanent {
			name = "permanent"
		}
		t.Run(name, func(t *testing.T) {
			const chatID = "0123456789abcdef0123456789abcdef"
			const executionID = "11111111111111111111111111111111"
			registry := newExecutionRegistry()
			registry.start(t.Context())
			t.Cleanup(registry.close)
			if _, err := registry.reserve(t.Context(), chatID, executionID, ""); err != nil {
				t.Fatal(err)
			}
			defer registry.release(chatID, executionID)
			var steeringPublished, answerPublished bool
			var attempts int
			journal := &terminalJournal{published: make(chan struct{}, 1)}
			core := &service{journal: journal, executions: registry, reconcileSteeredMainInput: func(context.Context, string, string) error {
				attempts++
				if permanent {
					return status_error.ChatReplyTargetUnavailable
				}
				if attempts == 1 {
					return status_error.DatabaseError
				}
				steeringPublished = true
				return nil
			}}
			tools := []ToolCapability{{
				canSteerBeforeReply: func() bool { return true },
				publishFinal: func(context.Context, func(context.Context) (string, error)) error {
					if !steeringPublished {
						t.Error("published an answer without committing the steering input")
					}
					answerPublished = true
					return nil
				},
			}}
			result := agent.TurnResult{Outcome: &agent.AgentNativeOutcome{Turn: acpmeta.NativeTurn{ConsumedInputIDs: []string{"first", "additional"}}}}
			core.finishExecution(models.Chat{ID: chatID}, models.Execution{ID: executionID, ChatID: chatID}, tools, result,
				eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted})
			if permanent {
				if answerPublished || journal.terminal.ErrorCode != status_error.ConversationReplyDeliveryFailed.Key() {
					t.Fatalf("permanent delivery failure was not settled: %+v", journal.terminal)
				}
			} else if !answerPublished || attempts != 2 || journal.terminal.Status != constants.ExecutionStatusCompleted {
				t.Fatalf("transient delivery did not recover: published=%t attempts=%d terminal=%+v", answerPublished, attempts, journal.terminal)
			}
		})
	}
}
