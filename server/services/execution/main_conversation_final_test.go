package execution

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

type finalReplyPublisher struct {
	// MainConversationMessages 提供该用例不调用的发言能力。
	MainConversationMessages
	// chatID 是获授权的来源对话。
	chatID string
	// executionID 是该发言授权对应的执行。
	executionID string
	// writes 记录发往主会话的正文。
	writes []string
	// hasReply 表示本轮已有公开结果。
	hasReply bool
	// reject 模拟公开发言被拒绝。
	reject bool
	// automaticReceipt 模拟预先提交的精确定时回执。
	automaticReceipt bool
	// notify 登记公开提交后唤醒订阅者的事件。
	notify func()
	// openDispatchInput 是混合回合仍待答复的公开输入。
	openDispatchInput string
	// finalReceipt 记录兜底正文是否已经提交。
	finalReceipt bool
}

func fixtureMainTurn(chatID, executionID, messageID string) models.MainConversationTurn {
	work := models.MainConversationWork{WorkChatID: chatID, ConversationID: "main", WakerID: "partner"}
	return work.Turn(models.MainConversation{ID: "main", SubjectType: "waker", SubjectID: "partner"}, executionID, messageID)
}

func (p *finalReplyPublisher) HasAutomaticTaskReceipt(_ context.Context, turn models.MainConversationTurn) (bool, error) {
	chatID, executionID := turn.Work.WorkChatID, turn.ExecutionID
	return p.automaticReceipt && chatID == p.chatID && executionID == p.executionID, nil
}

func (p *finalReplyPublisher) PendingMainReply(_ context.Context, turn models.MainConversationTurn, key string) (string, error) {
	chatID, executionID, originalID := turn.Work.WorkChatID, turn.ExecutionID, turn.PublicMessageID
	if chatID != p.chatID || executionID != p.executionID || key != defaultMainAnswerReceipt {
		return "", errors.New("wrong final reply scope")
	}
	if p.finalReceipt || p.hasReply {
		return "", nil
	}
	if p.openDispatchInput != "" {
		return p.openDispatchInput, nil
	}
	return originalID, nil
}

func (p *finalReplyPublisher) Published(_ context.Context, turn models.MainConversationTurn, key string) (models.MainConversationMessage, bool, error) {
	chatID, executionID := turn.Work.WorkChatID, turn.ExecutionID
	if chatID != p.chatID || executionID != p.executionID {
		return models.MainConversationMessage{}, false, errors.New("wrong receipt scope")
	}
	return models.MainConversationMessage{ID: "post"}, p.finalReceipt && key == defaultMainAnswerReceipt, nil
}

func (p *finalReplyPublisher) PublishWithReceipt(ctx context.Context, chatID, executionID, key, content, replyID string) (models.MainConversationMessage, bool, error) {
	if p.reject {
		return models.MainConversationMessage{}, false, status_error.AgentOperationForbidden
	}
	expectedReply := "input"
	if p.openDispatchInput != "" {
		expectedReply = p.openDispatchInput
	}
	if replyID != expectedReply || chatID != p.chatID || executionID != p.executionID {
		return models.MainConversationMessage{}, false, errors.New("wrong destination")
	}
	if key == defaultMainAnswerReceipt {
		p.finalReceipt = true
	}
	p.writes = append(p.writes, content)
	p.hasReply = true
	if p.notify != nil {
		events.AfterCommit(ctx, p.notify)
	}
	return models.MainConversationMessage{ID: "post"}, false, nil
}

func (p *finalReplyPublisher) PublishAnswer(ctx context.Context, turn models.MainConversationTurn, key, content string) (models.MainConversationMessage, bool, error) {
	return p.PublishWithReceipt(ctx, turn.Work.WorkChatID, turn.ExecutionID, key, content, turn.PublicMessageID)
}

func (p *finalReplyPublisher) PublishToolMessage(ctx context.Context, turn models.MainConversationTurn, req capability.Request, _ bool) (models.MainConversationMessage, bool, error) {
	chatID, executionID, replyID := turn.Work.WorkChatID, turn.ExecutionID, turn.PublicMessageID
	hasReply := p.hasReply
	row, replayed, err := p.PublishWithReceipt(ctx, chatID, executionID, req.RequestID, req.Params["content"].(string), replyID)
	if req.Params["progressOnly"] == true {
		p.hasReply = hasReply
	}
	return row, replayed, err
}

func (p *finalReplyPublisher) PublishReportWithReceipt(ctx context.Context, ticket models.WorkTicket, key, content, replyID string, _ bool) (models.MainConversationMessage, bool, error) {
	return p.PublishWithReceipt(ctx, ticket.WorkChatID, ticket.CurrentExecutionID, key, content, replyID)
}

func TestMainConversationFinalUsesOnlyUnpublishedAnswer(t *testing.T) {
	for _, attempt := range []string{"none", "posted", "progress", "denied", "invalid"} {
		t.Run(attempt, func(t *testing.T) {
			publisher := &finalReplyPublisher{chatID: "source", executionID: "work"}
			grant := MainConversationTools(fixtureMainTurn("source", "work", "input"), publisher)[0]
			for _, op := range grant.Bindings {
				if op.Operation != constants.ConversationMessagePostOperation || attempt == "none" {
					continue
				}
				request := capability.Request{RequestID: "send", Params: map[string]any{"content": "published", "progressOnly": attempt == "progress"}}
				op.Attempt(request)
				if attempt != "invalid" {
					publisher.reject = attempt == "denied"
					_, _ = op.Call(t.Context(), request)
					publisher.reject = false
				}
			}
			if want := attempt == "none" || attempt == "progress"; grant.canSteerBeforeReply() != want {
				t.Fatalf("steering after %s = %v, want %v", attempt, grant.canSteerBeforeReply(), want)
			}
			err := grant.publishFinal(t.Context(), func(context.Context) (string, error) {
				if attempt == "posted" {
					t.Fatal("read an answer after a committed result")
				}
				return "final", nil
			})
			if err != nil {
				t.Fatalf("unexpected settlement error: %v", err)
			}
			want := "final"
			if attempt == "posted" {
				want = "published"
			} else if attempt == "progress" {
				want = "published,final"
			}
			if strings.Join(publisher.writes, ",") != want {
				t.Fatalf("unexpected deliveries: %v", publisher.writes)
			}
		})
	}
}

func TestMainConversationFinalDeliversOtherInputAfterDispatch(t *testing.T) {
	publisher := &finalReplyPublisher{chatID: "source", executionID: "work", openDispatchInput: "steered"}
	grant := MainConversationTools(fixtureMainTurn("source", "work", "dispatched"), publisher)[0]
	if err := grant.publishFinal(t.Context(), func(context.Context) (string, error) { return "answer", nil }); err != nil {
		t.Fatal(err)
	}
	if err := grant.publishFinal(t.Context(), func(context.Context) (string, error) {
		t.Fatal("read the final answer again after committing its receipt")
		return "", nil
	}); err != nil {
		t.Fatal(err)
	}
	if len(publisher.writes) != 1 || publisher.writes[0] != "answer" {
		t.Fatalf("unexpected deliveries: %v", publisher.writes)
	}
}

func TestMainConversationFinalAcceptsACommittedRuleReceiptWithoutText(t *testing.T) {
	publisher := &finalReplyPublisher{chatID: "source", executionID: "work", automaticReceipt: true}
	grant := MainConversationTools(fixtureMainTurn("source", "work", "input"), publisher)[0]
	if err := grant.publishFinal(t.Context(), func(context.Context) (string, error) { return "", nil }); err != nil {
		t.Fatal(err)
	}
	if len(publisher.writes) != 0 {
		t.Fatalf("receipt-only turn posted duplicate text: %v", publisher.writes)
	}
}

func TestMainConversationDeliversNativeFinalAfterSuccessfulAdmission(t *testing.T) {
	binary := filepath.Join(t.TempDir(), "botcli")
	if err := os.WriteFile(binary, []byte("fixture CLI"), 0700); err != nil {
		t.Fatal(err)
	}
	registry := capability.New(nil)
	t.Cleanup(registry.Close)
	manager := newMessageTestService(t, t.TempDir(), messageTestOptions{agent: registry, agentBinary: binary})
	chatID, executionID := util.New(), util.New()
	activeAtNotification := make(chan bool, 1)
	publisher := &finalReplyPublisher{
		chatID: chatID, executionID: executionID,
		notify: func() { activeAtNotification <- manager.execution.IsExecutionActive(chatID, executionID) },
	}
	_, err := manager.execution.Start(t.Context(), WorkIntent{
		Chat:        ChatTarget{ChatID: chatID, MainConversationSource: &CreateChatSpec{WakerID: "waker-1", WorkingDirectory: t.TempDir()}},
		Input:       WorkInput{Actor: "user", Content: "inspect-temp-files", SubmissionID: "input"},
		Options:     WorkOptions{RuntimeID: "codex", EntryPoint: MainConversationEntryPoint, PermissionLevel: constants.PermissionLevelAuto, ToolCapabilities: MainConversationTools(fixtureMainTurn(chatID, executionID, "input"), publisher)},
		ExecutionID: executionID, Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
	})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, chatID)
	select {
	case active := <-activeAtNotification:
		if active {
			t.Fatal("final answer notification preceded release of the execution")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("final answer notification was never delivered")
	}
	if len(publisher.writes) != 1 || publisher.writes[0] != "fixture reply" {
		t.Fatalf("delivered native final %q", publisher.writes)
	}
	page, err := manager.chats.ReadMessageTimeline(t.Context(), chatID, 0, 0, 10)
	if err != nil || len(page.Resources) != 2 {
		t.Fatalf("read source transcript: messages=%d err=%v", len(page.Resources), err)
	}
	for _, part := range page.Resources[1].DisplayParts {
		if part.Type == constants.MessageDisplayPartTool {
			return
		}
	}
	t.Fatal("source transcript lost the command inspection")
}

func TestMainConversationReportsUndeliveredNativeFinal(t *testing.T) {
	binary := filepath.Join(t.TempDir(), "botcli")
	if err := os.WriteFile(binary, []byte("fixture CLI"), 0700); err != nil {
		t.Fatal(err)
	}
	registry := capability.New(nil)
	t.Cleanup(registry.Close)
	manager := newMessageTestService(t, t.TempDir(), messageTestOptions{agent: registry, agentBinary: binary})
	chatID, executionID := util.New(), util.New()
	publisher := &finalReplyPublisher{chatID: chatID, executionID: executionID, reject: true}
	_, err := manager.execution.Start(t.Context(), WorkIntent{
		Chat:        ChatTarget{ChatID: chatID, MainConversationSource: &CreateChatSpec{WakerID: "waker-1", WorkingDirectory: t.TempDir()}},
		Input:       WorkInput{Actor: "user", Content: "inspect-temp-files", SubmissionID: "input"},
		Options:     WorkOptions{RuntimeID: "codex", EntryPoint: MainConversationEntryPoint, PermissionLevel: constants.PermissionLevelAuto, ToolCapabilities: MainConversationTools(fixtureMainTurn(chatID, executionID, "input"), publisher)},
		ExecutionID: executionID, Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
	})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, chatID)
	outcome, err := manager.chats.ReadExecutionOutcome(t.Context(), chatID, executionID)
	if err != nil {
		t.Fatal(err)
	}
	if outcome.Execution.Status != constants.ExecutionStatusFailed || outcome.Execution.ErrorCode != status_error.ConversationReplyDeliveryFailed.Key() ||
		outcome.FailureCode != constants.RuntimeFailureCodeEventDelivery || outcome.FailureMessage != "" ||
		outcome.ErrorMessageSource != constants.ErrorMessageSourceLocalized {
		t.Fatalf("undelivered answer was not recorded for the user: %+v", outcome)
	}
	if outcome.InvocationID == "" || outcome.TerminationReason != constants.RuntimeTerminationReasonNormal {
		t.Fatalf("original native outcome was lost: %+v", outcome)
	}
	page, err := manager.chats.ReadMessageTimeline(t.Context(), chatID, 0, 0, 10)
	if err != nil || len(page.Resources) != 2 || !strings.Contains(page.Resources[1].Content, "fixture reply") {
		t.Fatalf("undelivered answer missing from its source: %+v, %v", page.Resources, err)
	}
}
