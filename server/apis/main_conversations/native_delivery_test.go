package main_conversations

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/apis/chats"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/cli"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/skills/builtin"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/aiaccount"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestMainConversationTicketPublishesSeparateMessagesBeforeSettlement(t *testing.T) {
	configureNativeMainConversation(t)
	release := filepath.Join(t.TempDir(), "settle")
	t.Setenv("NEUX_MAIN_POST_RELEASE", release)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	const partner = "native-main-partner"
	raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
		Body: MainConversationInput{SubmissionID: "separate-posts", Content: "fixture ticket posts", StartWork: true}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	accepted := raw.(MainConversationAcceptance)
	read := func() MainConversationResponse {
		t.Helper()
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	active := func() bool {
		return global.ExecutionService.IsExecutionActive(accepted.Message.SourceChatID, accepted.ExecutionID)
	}
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	page := read()
	for len(page.Messages) < 3 && active() {
		select {
		case <-ctx.Done():
			t.Fatal("the Worker never published both messages")
		case <-ticker.C:
			page = read()
		}
	}
	if len(page.Messages) != 3 || !active() {
		t.Fatalf("both posts must be readable while the Worker is active: %+v", page.Messages)
	}
	ack, result := page.Messages[1], page.Messages[2]
	if ack.Content != "Checking the fixture sources." || result.Content != "\nVerified fixture evidence.\n" || ack.ID == result.ID ||
		ack.ReplyToMessageID != accepted.Message.ID || result.ReplyToMessageID != accepted.Message.ID {
		t.Fatalf("unexpected posts: %+v, %+v", ack, result)
	}
	if ack.QuoteReply || !result.QuoteReply {
		t.Fatalf("only the later reply should render the requested quote: %+v, %+v", ack, result)
	}
	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: accepted.Message.ConversationID}
	for _, id := range []string{ack.ID, result.ID} {
		ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, id)
		if err != nil || !found || ticket.ID != accepted.Message.ID ||
			ticket.Status != constants.WorkTicketStatusActive || ticket.Summary != "" {
			t.Fatalf("a standalone post must link to the current ticket without changing state: %+v, %t, %v", ticket, found, err)
		}
	}
	if err := os.WriteFile(release, nil, 0600); err != nil {
		t.Fatal(err)
	}
	for active() {
		select {
		case <-ctx.Done():
			t.Fatal("the Worker never settled")
		case <-ticker.C:
		}
	}
	page = read()
	ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, result.ID)
	if err != nil || !found || ticket.Status != constants.WorkTicketStatusCompleted ||
		ticket.Summary != strings.TrimSpace(result.Content) || len(page.Messages) != 3 || page.Messages[2].ID != result.ID {
		t.Fatalf("completion must reuse the published conclusion: ticket=%+v, %t, %v, messages=%+v", ticket, found, err, page.Messages)
	}
	execution, err := global.ChatService.ReadExecution(ctx, accepted.Message.SourceChatID, accepted.ExecutionID)
	if err != nil || execution.Status != constants.ExecutionStatusCompleted {
		t.Fatalf("execution did not complete: %+v, %v", execution, err)
	}
}

func TestMainConversationPublishesPlanAndFindingsBeforeWorkerFinishes(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	t.Setenv("NEUX_MAIN_FINDINGS_FIXTURE_ROOT", root)
	defer func() {
		for i := 1; i <= fixtureFindingCount; i++ {
			_ = os.WriteFile(filepath.Join(root, fmt.Sprintf("release-finding-%d", i)), nil, 0600)
		}
		_ = os.WriteFile(filepath.Join(root, "release-findings-finish"), nil, 0600)
	}()
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
		Body: MainConversationInput{SubmissionID: "findings-progress", Content: "fixture 逐项核验发布准备", StartWork: true}}
	raw, err := send.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	queued := raw.(MainConversationAcceptance).QueuedInput
	if queued == nil || queued.WorkChatID != "" {
		t.Fatalf("expected a routing receipt before starting the work: %+v", raw)
	}
	page := func() MainConversationResponse {
		t.Helper()
		out, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return out.(MainConversationResponse)
	}
	var snapshot MainConversationResponse
	waitMainQueueFixture(t, ctx, func() bool {
		snapshot = page()
		return len(snapshot.Messages) >= 2
	})
	if len(snapshot.Messages) != 2 || snapshot.Messages[0].ID != queued.ID ||
		snapshot.Messages[1].Content != "我会逐项核对发布条件，并及时发回结果。" ||
		snapshot.Messages[1].SourceChatID == "" || snapshot.Messages[1].ReplyToMessageID != queued.ID {
		t.Fatalf("the plan must appear without waiting for the first finding: %+v", snapshot.Messages)
	}
	source := snapshot.Messages[1].SourceChatID
	ackID := snapshot.Messages[1].ID
	if matching, err := global.MainConversationControllerManager.FindPublishedBody(ctx, snapshot.ID, source, queued.ID, snapshot.Messages[1].Content); err != nil || matching.ID != "" {
		t.Fatalf("settlement must not reuse a preparation notice as its result: %+v, %v", matching, err)
	}
	if again, err := send.Output(request); err != nil || again.(MainConversationAcceptance).QueuedInput.ID != queued.ID {
		t.Fatalf("retry lost original assignment receipt: %+v, %v", again, err)
	}

	// The default Chat can answer while the selected work conversation is still executing.
	ask := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
		Body: MainConversationInput{SubmissionID: "while-checking", Content: "fixture 日本語の挨拶"}}
	asked, err := ask.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	defaultInput := asked.(MainConversationAcceptance).QueuedInput
	waitMainQueueFixture(t, ctx, func() bool {
		snapshot = page()
		return len(snapshot.Messages) >= 4
	})
	if len(snapshot.Messages) != 4 || snapshot.Messages[3].Content != "こんにちは。" || snapshot.Messages[2].ID != defaultInput.ID ||
		!global.ExecutionService.IsExecutionActive(source, queued.ID) || snapshot.DefaultSource == nil ||
		snapshot.DefaultSource.ID == source || snapshot.Messages[3].SourceChatID != snapshot.DefaultSource.ID ||
		snapshot.Messages[3].SourceExecutionID != defaultInput.ID || snapshot.Messages[3].ReplyToMessageID != defaultInput.ID {
		t.Fatalf("main conversation did not stay independent: %+v", snapshot.Messages)
	}
	for i := 1; i <= fixtureFindingCount; i++ {
		if err := os.WriteFile(filepath.Join(root, fmt.Sprintf("release-finding-%d", i)), nil, 0600); err != nil {
			t.Fatal(err)
		}
		waitMainQueueFixture(t, ctx, func() bool {
			snapshot = page()
			return len(snapshot.Messages) >= 4+i
		})
		result := snapshot.Messages[3+i]
		if len(snapshot.Messages) != 4+i || result.Content != fixtureFinding(i) ||
			result.SourceChatID != source || result.SourceExecutionID != queued.ID ||
			!global.ExecutionService.IsExecutionActive(source, queued.ID) {
			t.Fatalf("finding %d was batched, detached or not published mid-turn: %+v", i, snapshot.Messages)
		}
	}
	if err := os.WriteFile(filepath.Join(root, "release-findings-finish"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		run, err := global.ChatService.ReadExecution(ctx, source, queued.ID)
		return err == nil && run.Status == constants.ExecutionStatusCompleted
	})
	if final := page(); len(final.Messages) != 4+fixtureFindingCount || final.Messages[1].ID != ackID {
		t.Fatalf("settlement duplicated the plan or a finding: %+v", final.Messages)
	}

	send.Body = MainConversationInput{SubmissionID: "plan-only", Content: "fixture 只发准备说明", StartWork: true}
	accepted, err := send.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	id := accepted.(MainConversationAcceptance).QueuedInput.ID
	waitMainQueueFixture(t, ctx, func() bool {
		for _, row := range page().Messages {
			if row.ID == id && row.SourceChatID != "" {
				run, err := global.ChatService.ReadExecution(ctx, row.SourceChatID, id)
				if err == nil && run.Status == constants.ExecutionStatusCompleted {
					t.Fatal("a preparation notice alone was mistaken for a delivered result")
				}
				return err == nil && run.Status == constants.ExecutionStatusFailed
			}
		}
		return false
	})
}

const fixtureFindingCount = 3

func fixtureFinding(index int) string {
	return fmt.Sprintf("发布检查 %d 已核对", index)
}

func runFindingsPostFixture(t *testing.T, root, input string) bool {
	if root == "" || !strings.Contains(input, "Do not post another acknowledgment") {
		return false
	}
	wait := func(file string) {
		for {
			if _, err := os.Stat(filepath.Join(root, file)); err == nil {
				return
			}
			time.Sleep(10 * time.Millisecond)
		}
	}
	io := cli.IO{Out: os.Stderr, Err: os.Stderr}
	for i := 1; i <= fixtureFindingCount; i++ {
		key := fmt.Sprintf("finding-%d", i)
		wait("release-" + key)
		args := []string{"conversations", "messages", "post", "--request-id", key, "--content", fixtureFinding(i)}
		if cli.Execute(t.Context(), args, io) != 0 || cli.Execute(t.Context(), args, io) != 0 {
			return false
		}
	}
	wait("release-findings-finish")
	return cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "findings-finish", "--kind", "completed", "--content", fixtureFinding(fixtureFindingCount)}, io) == 0
}

const fixtureDirectPlan = "1. Inspect the assigned directory.\n2. Report the findings."

func TestMainConversationDirectAssignmentPublishesConfiguredPlan(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	gate := filepath.Join(root, "finish-planned-work")
	t.Setenv(queueFixtureGate, gate)
	defer func() { _ = os.WriteFile(gate, nil, 0600) }()

	const partner = "native-main-partner"
	waker, err := global.WakerControllerManager.Get(ctx, partner)
	if err != nil {
		t.Fatal(err)
	}
	waker.PlanBeforeLongWork = true
	if err := global.WakerControllerManager.UpdateExecutionPreferences(ctx, waker); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: MainConversationInput{
		SubmissionID: "direct-plan", Content: "fixture direct plan: " + queueFixtureGatedWork,
		WorkingDirectory: t.TempDir(), StartWork: true,
	}}
	raw, err := send.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	accepted := raw.(MainConversationAcceptance)
	if accepted.ExecutionID == "" || accepted.Message.SourceChatID == "" {
		t.Fatalf("expected direct assignment acceptance: %+v", accepted)
	}
	raw, err = (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	messages := raw.(MainConversationResponse).Messages
	if len(messages) != 2 || messages[0].ID != accepted.Message.ID ||
		messages[1].Content != fixtureDirectPlan || messages[1].ReplyToMessageID != accepted.Message.ID ||
		messages[1].SourceExecutionID != accepted.ExecutionID {
		t.Fatalf("expected the saved plan before the direct assignment finishes: %+v", messages)
	}
}

func TestMainConversationRenewsDefaultWithNativeContextEvidence(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	waker, err := global.WakerControllerManager.Get(ctx, partner)
	if err != nil {
		t.Fatal(err)
	}
	waker.AutoRenewDefaultConversation = true
	if err := global.WakerControllerManager.UpdateExecutionPreferences(ctx, waker); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	page := func() MainConversationResponse {
		t.Helper()
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	send := func(submission, content string) {
		t.Helper()
		_, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
			Body: MainConversationInput{SubmissionID: submission, Content: content}}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
	}
	send("renew-default-first", "fixture default renewal first")
	var previous string
	waitMainQueueFixture(t, ctx, func() bool {
		current := page()
		if len(current.Messages) != 2 || current.DefaultSource == nil {
			return false
		}
		previous = current.DefaultSource.ID
		chat, err := global.ChatService.LoadExecutionChat(ctx, previous)
		return err == nil && chat.LastEndedExecutionID != "" && chat.ActiveExecutionID == ""
	})

	send("renew-default-next", "fixture default renewal next")
	waitMainQueueFixture(t, ctx, func() bool { return len(page().Messages) >= 4 })
	current := page()
	if current.DefaultSource == nil || current.DefaultSource.ID == previous ||
		current.Messages[1].SourceChatID != previous || current.Messages[3].SourceChatID != current.DefaultSource.ID ||
		current.Messages[3].Content != "Handoff received by the new default source." {
		t.Fatalf("expected the next default answer to use the saved handoff with the old source still visible: %+v", current)
	}
}

func TestDefaultConversationDirectSendRenewsAndKeepsAttachment(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	waker, err := global.WakerControllerManager.Get(ctx, partner)
	if err != nil {
		t.Fatal(err)
	}
	waker.AutoRenewDefaultConversation = true
	if err := global.WakerControllerManager.UpdateExecutionPreferences(ctx, waker); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "renewal-fixture.txt")
	if err := os.WriteFile(path, []byte("fixture attachment"), 0600); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := func(body MainConversationInput) MainConversationQueuedInput {
		t.Helper()
		body.DefaultConversation = true
		raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: body}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		if receipt := raw.(MainConversationAcceptance).QueuedInput; receipt != nil {
			return *receipt
		}
		t.Fatalf("expected durable default input receipt: %+v", raw)
		return MainConversationQueuedInput{}
	}
	first := send(MainConversationInput{SubmissionID: "direct-renewal-initial", Content: "fixture default renewal first"})
	waitMainQueueFixture(t, ctx, func() bool {
		chat, err := global.ChatService.LoadExecutionChat(ctx, first.WorkChatID)
		return err == nil && chat.LastEndedExecutionID != "" && chat.ActiveExecutionID == ""
	})
	next := MainConversationInput{SubmissionID: "direct-renewal-followup", Message: &chats.MessageRequest{
		Text: "fixture direct default renewal next", RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto,
		Attachments: []chats.MessageAttachment{{SourcePath: path}},
	}}
	accepted := send(next)
	if replay := send(next); replay.ID != accepted.ID {
		t.Fatalf("a retry changed the accepted input: %+v then %+v", accepted, replay)
	}
	conv, err := global.MainConversationService.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	var sourceID string
	waitMainQueueFixture(t, ctx, func() bool {
		receipt, err := queue.Receipt(ctx, conv.ID, next.SubmissionID)
		if err != nil || receipt.Status != constants.MainConversationInputAccepted {
			return false
		}
		sourceID = receipt.WorkChatID
		row, err := global.ChatService.ReadSubmission(ctx, sourceID, next.SubmissionID)
		return err == nil && row != nil && row.Status == constants.ExecutionStatusCompleted
	})
	old, err := global.MainConversationService.Source(ctx, "waker", partner, first.WorkChatID)
	if err != nil || !old.IsRetiredDefaultSource() || sourceID == first.WorkChatID {
		t.Fatalf("expected the original source to remain readable after renewal: %+v, %v", old, err)
	}
	raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner, DefaultConversation: true}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	page := raw.(MainConversationResponse)
	if page.DefaultSource == nil || page.DefaultSource.ID != sourceID || len(page.Messages) != 4 ||
		page.Messages[0].SourceChatID != first.WorkChatID || page.Messages[2].ID != accepted.ID ||
		page.Messages[3].Content != "Handoff received by the new default source." {
		t.Fatalf("default conversation misplaced the new input, reply or previous history: %+v", page)
	}
	history, err := global.ChatService.ReadMessageHistory(ctx, sourceID, 0, 10)
	if err != nil {
		t.Fatal(err)
	}
	for _, message := range history.Resources {
		if len(message.Attachments) == 1 && message.Attachments[0].Name == "renewal-fixture.txt" {
			return
		}
	}
	t.Fatalf("new source is missing the original attachment: %+v", history.Resources)
}

func TestMainConversationDispatchDeliversNativeResult(t *testing.T) {
	configureNativeMainConversation(t)
	// 一次用例依次启动多个独立原生工作会话，给整条链路留出测试预算。
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	sendInput := func(body MainConversationInput) MainConversationAcceptance {
		t.Helper()
		op := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: body}
		raw, err := op.Output(request)
		if err != nil {
			t.Fatal(err)
		}
		accepted := raw.(MainConversationAcceptance)
		if accepted.ExecutionID == "" || accepted.Message.SourceChatID == "" {
			t.Fatalf("expected accepted Worker turn, got %+v", accepted)
		}
		return accepted
	}
	send := func(submission, content, quote string) MainConversationAcceptance {
		t.Helper()
		return sendInput(MainConversationInput{SubmissionID: submission, Content: content, ReplyToMessageID: quote, StartWork: quote == ""})
	}
	finished := func(accepted MainConversationAcceptance) MainConversationResponse {
		t.Helper()
		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		for global.ExecutionService.IsExecutionActive(accepted.Message.SourceChatID, accepted.ExecutionID) {
			select {
			case <-ctx.Done():
				t.Fatal("Worker did not settle")
			case <-ticker.C:
			}
		}
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	checkFinal := func(accepted MainConversationAcceptance, page MainConversationResponse) MainConversationTimelineMessage {
		t.Helper()
		var matches []MainConversationTimelineMessage
		for _, message := range page.Messages {
			if message.Role == "assistant" && message.SourceExecutionID == accepted.ExecutionID {
				matches = append(matches, message)
			}
		}
		if len(matches) != 1 || !matches[0].Readable || matches[0].Content != "Two harmless fixture results." ||
			matches[0].SourceChatID != accepted.Message.SourceChatID {
			t.Fatalf("native final was not delivered exactly once: %+v", matches)
		}
		return matches[0]
	}
	first := send("native-final", "Collect two harmless fixture results.", "")
	publication := checkFinal(first, finished(first))
	if publication.ReplyToMessageID != first.Message.ID {
		t.Fatalf("wrong public reply origin: %+v", publication)
	}
	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: first.Message.ConversationID}
	ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, publication.ID)
	if err != nil || !found || ticket.ID != first.Message.ID || ticket.Status != constants.WorkTicketStatusWaiting {
		t.Fatalf("fallback did not preserve the open, quotable ticket: %+v, found=%t, %v", ticket, found, err)
	}
	replayed := send("native-final", "Collect two harmless fixture results.", "")
	if replayed.ExecutionID != first.ExecutionID || checkFinal(replayed, finished(replayed)).ID != publication.ID {
		t.Fatalf("retry created a new execution or public receipt: %+v", replayed)
	}
	continued := send("native-continued", "Continue with the same harmless fixtures.", publication.ID)
	if continued.ExecutionID == first.ExecutionID || continued.Message.SourceChatID != first.Message.SourceChatID {
		t.Fatalf("quote did not resume the original Worker scope: %+v", continued)
	}
	checkFinal(continued, finished(continued))
	direct := sendInput(MainConversationInput{SubmissionID: "direct-directory", Content: "Inspect the harmless fixture.", WorkingDirectory: t.TempDir()})
	directReply := checkFinal(direct, finished(direct))
	if _, found, err := global.WorkTicketService.ForMessage(ctx, address, directReply.ID); err != nil || found {
		t.Fatalf("an unticketed main reply acquired an unrelated work ticket: found=%t, %v", found, err)
	}
	for _, sample := range []struct {
		// input 让测试进程使用指定的显式报告。
		input string
		// want 是公开发言的顺序和正文。
		want []string
	}{
		{"fixture explicit completed", []string{"Explicit completed report.", "Two harmless fixture results."}},
		{"fixture duplicate completed", []string{"Two harmless fixture results."}},
		{"fixture explicit blocked", []string{"Explicit blocked report."}},
		{"fixture duplicate progress", []string{"Two harmless fixture results."}},
		{"fixture separate progress", []string{"Initial evidence collected.", "Two harmless fixture results."}},
		{"fixture post-only ticket", []string{"A directly delivered fixture result."}},
		{"fixture post-only ticket with native final", []string{"A directly delivered fixture result."}},
	} {
		accepted := send(sample.input, sample.input, "")
		page := finished(accepted)
		var actual []string
		for _, message := range page.Messages {
			if message.Role == "assistant" && message.SourceExecutionID == accepted.ExecutionID {
				actual = append(actual, message.Content)
				if sample.input == "fixture duplicate progress" && message.ProgressOnly {
					t.Fatalf("native final did not confirm its matching progress as a result: %+v", message)
				}
			}
		}
		if strings.Join(actual, "\n") != strings.Join(sample.want, "\n") {
			t.Fatalf("public reports for %q = %q, want %q", sample.input, actual, sample.want)
		}
		if sample.input == "fixture post-only ticket" {
			run, err := global.ChatService.ReadExecution(ctx, accepted.Message.SourceChatID, accepted.ExecutionID)
			if err != nil || run.Status != constants.ExecutionStatusCompleted {
				t.Fatalf("a delivered public result must allow the native turn to end: %+v, %v", run, err)
			}
		}
		if sample.input == "fixture explicit completed" {
			final := page.Messages[len(page.Messages)-1]
			ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, final.ID)
			if err != nil || !found || ticket.ID != accepted.Message.ID || ticket.Status != constants.WorkTicketStatusCompleted ||
				ticket.Summary != "Explicit completed report." || final.ReplyToMessageID != accepted.Message.ID || !final.Readable {
				t.Fatalf("final reply changed or lost the completed ticket: message=%+v ticket=%+v found=%t, %v", final, ticket, found, err)
			}
		}
	}
	for _, sample := range []struct {
		// input controls the terminal emitted by the test process.
		input string
		// want is the stable localized public failure identifier.
		want string
	}{
		{"fixture without final", status_error.ConversationReplyDeliveryFailed.Key()},
		{"fixture provider failure", status_error.RuntimeExecutionFailed.Key()},
	} {
		accepted := send(sample.input, sample.input, "")
		page := finished(accepted)
		var publicFailure string
		for _, message := range page.Messages {
			if message.SourceExecutionID != accepted.ExecutionID {
				continue
			}
			if message.Role == "assistant" {
				t.Fatalf("unproven content escaped Worker transcript: %+v", message)
			}
			if message.ID == accepted.Message.ID {
				publicFailure = message.FailureCode
			}
		}
		if publicFailure != sample.want {
			t.Fatalf("public failure for %q = %q, want %q", sample.input, publicFailure, sample.want)
		}
	}
}

func configureNativeMainConversation(t *testing.T) {
	configureNativeMainConversationAt(t, t.TempDir(), "", true)
}

func configureNativeMainConversationAt(t *testing.T, root, crashAfter string, initialize bool, alternateRuntimeIDs ...string) *conversation.Store {
	t.Helper()
	ctx := t.Context()
	previousReader, previousDB := global.ConversationReader, global.DB
	previousConfig, previousAccounts, previousThreads := global.Config, global.AIAccountService, global.AgentThreads
	previousChats, previousExecution, previousTickets := global.ChatService, global.ExecutionService, global.WorkTicketService
	previousWakers, previousProjects, previousRuntime := global.WakerControllerManager, global.ProjectControllerManager, global.RuntimeEnvironmentControllerManager
	previousTeams, previousChatController := global.ChannelControllerManager, global.ChatControllerManager
	previousMain, previousStore, previousTransactions := global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager
	t.Cleanup(func() {
		global.ConversationReader, global.DB = previousReader, previousDB
		global.Config, global.AIAccountService, global.AgentThreads = previousConfig, previousAccounts, previousThreads
		global.ChatService, global.ExecutionService, global.WorkTicketService = previousChats, previousExecution, previousTickets
		global.WakerControllerManager, global.ProjectControllerManager, global.RuntimeEnvironmentControllerManager = previousWakers, previousProjects, previousRuntime
		global.ChannelControllerManager, global.ChatControllerManager = previousTeams, previousChatController
		global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager = previousMain, previousStore, previousTransactions
	})
	t.Setenv("NEUX_MAIN_DELIVERY_NATIVE_CHILD", "1")
	t.Setenv("NEUX_MAIN_RECOVERY_STARTS", filepath.Join(root, "worker-starts"))
	global.Config = &global.Configuration{DataDirectory: root, ManagedFilesDirectory: filepath.Join(root, "managed")}
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(root, "main-delivery.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	db, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	global.TransactionControllerManager = controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB))
	global.WakerControllerManager = controllers.NewWakerController(database.DB)
	global.ProjectControllerManager = controllers.NewProjectController(database.DB)
	global.RuntimeEnvironmentControllerManager = controllers.NewRuntimeEnvironmentController(database.DB)
	global.ChannelControllerManager = controllers.NewChannelController(database.DB)
	global.ChatControllerManager = controllers.NewChatController(database.DB)
	global.MainConversationControllerManager = controllers.NewMainConversationController(database.DB)
	tickets := controllers.NewWorkTicketController(database.DB)
	global.MainConversationService = mainconversation.New(global.MainConversationControllerManager, global.TransactionControllerManager,
		global.WakerControllerManager, global.ChannelControllerManager, tickets)
	global.WorkTicketService = workticket.New(tickets, global.TransactionControllerManager, nil, global.MainConversationService.PublishDeletedOriginReport)
	global.WorkTicketService.SetDispatchFailureEnqueuer(global.EnqueueMainDispatchFailure)
	if initialize {
		if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: "native-main-partner", Name: "Fixture partner"}); err != nil {
			t.Fatal(err)
		}
	}
	var resolveDelegations workticket.DelegationTargetResolver
	if os.Getenv("NEUX_DELEGATION_FIXTURE") == "1" {
		for _, id := range []string{"fixture-b-lead", "fixture-c"} {
			if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
				t.Fatal(err)
			}
		}
		if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: "fixture-team-b", Name: "Phase 09 fixture team", LeadWakerID: "fixture-b-lead"},
			[]models.ChannelMember{
				{ChannelID: "fixture-team-b", WakerID: "fixture-b-lead", RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
				{ChannelID: "fixture-team-b", WakerID: "fixture-c", RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
			}); err != nil {
			t.Fatal(err)
		}
		resolveDelegations = global.ResolveWorkTicketDelegationTarget
	}
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	definition := agent.RuntimeSummary{ID: constants.RuntimeIDCodex, BaseRuntimeID: constants.RuntimeIDCodex, InstructionFileName: "AGENTS.md",
		ConfigHome: t.TempDir(), PrefixArgs: []string{"-test.run=^TestMainConversationDeliveryNativeChild$", "--"}}
	definitions := []agent.RuntimeSummary{definition}
	for _, id := range alternateRuntimeIDs {
		alternate := definition
		alternate.ID = id
		definitions = append(definitions, alternate)
	}
	for _, item := range definitions {
		if err := global.RuntimeEnvironmentControllerManager.Ensure(ctx, models.RuntimeEnvironment{
			ID: item.ID, RuntimeID: item.ID, BaseRuntimeID: item.BaseRuntimeID, Enabled: true, IsDefault: item.ID == definition.ID,
			DefaultModel: "fixture-model", DefaultPermissionLevel: constants.PermissionLevelAuto,
			Detection: agent.DetectionResult{Runtime: item, State: agent.DetectionStateReady, ResolvedBinary: executable},
		}); err != nil {
			t.Fatal(err)
		}
	}
	store, err := conversation.NewStore(global.Config.ManagedFilesDirectory)
	if err != nil {
		t.Fatal(err)
	}
	global.ConversationReader, global.DB = store, database.DB
	t.Cleanup(store.Close)
	global.AIAccountService = aiaccount.New(controllers.NewAIAccountController(database.DB))
	providers := agent.NewProviderRuntime(agent.ProviderRuntimeOptions{AcquireAccount: global.AIAccountService.AcquireAccount})
	t.Cleanup(func() { _ = providers.Close(context.Background()) })
	var authority agent.ConversationStore = store
	if crashAfter != "" {
		authority = &mainDeliveryCrashStore{Store: store, crashAfter: crashAfter}
	}
	threads := agent.NewThreadLifecycle(providers, authority)
	global.AgentThreads = threads
	mainInputs := controllers.NewMainConversationInputController(database.DB)
	var failedRecoverySteering atomic.Bool
	reconcileMainSteering := func(ctx context.Context, chatID, executionID string) error {
		if os.Getenv("NEUX_MAIN_FIXTURE_RECOVERY_STEERING_FAILURE") == "1" && failedRecoverySteering.CompareAndSwap(false, true) {
			return status_error.DatabaseError
		}
		return global.ReconcileSteeredMainInput(ctx, mainInputs, threads, chatID, executionID)
	}
	hub := events.New()
	t.Cleanup(hub.Close)
	previousHub := global.EventHub
	global.EventHub = hub
	t.Cleanup(func() { global.EventHub = previousHub })
	sourceRecovery := execution.SourceRecovery{
		StorageRoot: global.Config.ManagedFilesDirectory, Threads: threads, Tickets: global.WorkTicketService,
		MainSources: global.MainConversationControllerManager, MainInputs: mainInputs, MainMessages: global.MainConversationService,
		DefaultMainScope: mainconversation.DefaultWorkScope, ReconcileSteering: reconcileMainSteering,
	}
	if release := os.Getenv("NEUX_MAIN_FIXTURE_RELEASE_RECOVERY_REPORT"); release != "" {
		sourceRecovery.MainMessages = &blockedRecoveryReport{MainConversationMessages: global.MainConversationService, release: release}
	}
	module, err := chat.New(chat.Config{Conversations: store, StorageDirectory: global.Config.ManagedFilesDirectory, Projects: global.ProjectControllerManager,
		PreserveOrdinaryOriginReports: global.WorkTicketService.PrepareOrdinaryOriginDeletion,
		RecoverSourceExecution:        sourceRecovery.Recover,
		QueryIndexes: chat.QueryIndexDependencies{Chats: controllers.NewChatController(database.DB), Transactions: global.TransactionControllerManager,
			Reading:         controllers.NewChatReadingController(database.DB),
			DeletionIntents: controllers.NewChatDeletionIntentController(database.DB)}})
	if err != nil {
		t.Fatal(err)
	}
	if err := module.Start(ctx); err != nil {
		t.Fatal(err)
	}
	global.ChatService = module
	t.Cleanup(module.Close)
	t.Cleanup(func() { _ = threads.Close(context.Background()) })
	registry := capability.New(builtin.Guide)
	t.Cleanup(registry.Close)
	host := httptest.NewServer(registry)
	t.Cleanup(host.Close)
	binary := filepath.Join(t.TempDir(), "botcli")
	if err := os.WriteFile(binary, []byte("fixture CLI"), 0700); err != nil {
		t.Fatal(err)
	}
	skillRoot := t.TempDir()
	t.Setenv("NEUX_MAIN_FIXTURE_SKILL_ROOT", skillRoot)
	core, err := execution.New(execution.Config{
		Events:                    hub,
		ResolveDelegationTarget:   resolveDelegations,
		ReconcileSteeredMainInput: reconcileMainSteering,
		Threads:                   threads, Journal: nativeDeliveryJournal(module, crashAfter), DormantChats: module, Agent: registry, AgentBinary: binary, AgentEndpoint: host.URL + constants.AgentCLIPath,
		RuntimeSummaries: definitions, RuntimeEnvironments: global.RuntimeEnvironmentControllerManager,
		WorkTickets: global.WorkTicketService, Accounts: global.AIAccountService, ResolveAccount: global.AIAccountService.ResolveAccount,
		StorageDirectory: global.Config.ManagedFilesDirectory, Wakers: global.WakerControllerManager, Projects: global.ProjectControllerManager,
		Profiles: controllers.NewProfileDocumentController(database.DB), SkillDataDirectory: skillRoot,
		OnboardingTransactions: global.TransactionControllerManager,
		OnboardingCommands:     controllers.NewAgentCommandController(database.DB),
		OnboardingPublications: global.MainConversationService,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := core.Open(ctx); err != nil {
		t.Fatal(err)
	}
	global.ExecutionService = core
	global.WorkTicketService.SetRevokedExecutionCanceler(core.CancelExecution)
	t.Cleanup(core.Close)
	if resolveDelegations != nil {
		t.Cleanup(global.StartWorkTicketCollaboration(ctx, core))
	}
	return store
}

func TestMainConversationWorkerResultSurvivesRestart(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, sample := range []struct {
		// cut 是 Core 退出前完成的权威提交。
		cut string
		// input 选取测试 CLI 行为。
		input string
		// replies 是重启后按顺序可读的公开正文。
		replies []string
	}{
		{"canonical", "Collect two harmless fixture results.", []string{"Two harmless fixture results."}},
		{"consumption", "Collect two harmless fixture results.", []string{"Two harmless fixture results."}},
		{"watchdog-before-canonical", "Collect two harmless fixture results.", []string{"Two harmless fixture results."}},
		{"watchdog-before-consumption", "Collect two harmless fixture results.", []string{"Two harmless fixture results."}},
		{"watchdog-before-ticket-consumption", "fixture recovery ticket", []string{"Two harmless fixture results."}},
		{"main-publication", "Collect two harmless fixture results.", []string{"Two harmless fixture results."}},
		{"explicit-before-final-publication", "fixture explicit completed", []string{"Explicit completed report.", "Two harmless fixture results."}},
		{"explicit-after-final-publication", "fixture explicit completed", []string{"Explicit completed report.", "Two harmless fixture results."}},
		{"explicit-without-native-body", "fixture explicit completed; fixture without final", []string{"Explicit completed report."}},
		{"post-without-native-body", "fixture post-only ticket", []string{"A directly delivered fixture result."}},
		{"without-public-body", "fixture without final", nil},
	} {
		t.Run(sample.cut, func(t *testing.T) {
			root := t.TempDir()
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			child := exec.CommandContext(ctx, executable, "-test.run=^TestMainConversationRecoveryCoreChild$")
			cut := sample.cut
			switch cut {
			case "consumption", "main-publication":
			case "watchdog-before-consumption", "watchdog-before-ticket-consumption":
				cut = "consumption"
			case "explicit-after-final-publication":
				cut = "main-publication"
			default:
				cut = "canonical"
			}
			child.Env = append(os.Environ(), "NEUX_MAIN_RECOVERY_ROOT="+root, "NEUX_MAIN_RECOVERY_CUT="+cut, "NEUX_MAIN_RECOVERY_INPUT="+sample.input)
			if strings.HasPrefix(sample.cut, "watchdog-before-") {
				child.Env = append(child.Env, "NEUX_MAIN_FIXTURE_WATCHDOG_BEFORE_RESULT=1")
			}
			if out, err := child.CombinedOutput(); err == nil || child.ProcessState.ExitCode() != 91 {
				t.Fatalf("Core did not reach %s crash: %s (%v)", cut, out, err)
			}
			configureNativeMainConversationAt(t, root, "", false)
			request, _ := gin.CreateTestContext(httptest.NewRecorder())
			request.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
			raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: "native-main-partner"}).Output(request)
			if err != nil {
				t.Fatal(err)
			}
			page := raw.(MainConversationResponse)
			wantStatus := constants.ExecutionStatusCompleted
			if len(sample.replies) == 0 {
				wantStatus = constants.ExecutionStatusFailed
				if len(page.Messages) != 1 || page.Messages[0].FailureCode != status_error.ConversationReplyDeliveryFailed.Key() {
					t.Fatalf("restart misclassified a Worker without a trusted result: %+v", page.Messages)
				}
			} else {
				if len(page.Messages) != 1+len(sample.replies) || page.Messages[0].Role != "user" || page.Messages[0].FailureCode != "" {
					t.Fatalf("restart lost the already completed Worker reply: %+v", page.Messages)
				}
				for index, want := range sample.replies {
					reply := page.Messages[index+1]
					if reply.Role != "assistant" || reply.Content != want || reply.ReplyToMessageID != page.Messages[0].ID {
						t.Fatalf("unexpected reply after recovery: %+v, want %q", reply, want)
					}
				}
			}
			input := page.Messages[0]
			state, err := global.ChatService.ReadExecution(ctx, input.SourceChatID, input.SourceExecutionID)
			if err != nil || state.Status != wantStatus {
				t.Fatalf("restart did not settle the original execution: %+v, %v", state, err)
			}
			data, err := os.ReadFile(filepath.Join(root, "worker-starts"))
			if err != nil || string(data) != "worker\n" {
				t.Fatalf("recovery dispatched the Worker again: %q, %v", data, err)
			}
		})
	}
}

func TestWorkTicketRecoveryPublicationDoesNotBlockCoreStartup(t *testing.T) {
	root := t.TempDir()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 22*time.Second)
	defer cancel()
	child := exec.CommandContext(ctx, executable, "-test.run=^TestMainConversationRecoveryCoreChild$")
	child.Env = append(os.Environ(), "NEUX_MAIN_RECOVERY_ROOT="+root, "NEUX_MAIN_RECOVERY_CUT=canonical", "NEUX_MAIN_RECOVERY_INPUT=fixture recovery ticket")
	if out, err := child.CombinedOutput(); err == nil || child.ProcessState.ExitCode() != 91 {
		t.Fatalf("Core did not reach the original native result: %s (%v)", out, err)
	}

	release := filepath.Join(root, "release-recovery-report")
	t.Setenv("NEUX_MAIN_FIXTURE_RELEASE_RECOVERY_REPORT", release)
	configureNativeMainConversationAt(t, root, "", false)
	const partner = "native-main-partner"
	conv, err := global.MainConversationService.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	originalID := mainconversation.UserMessageID(conv.ID, "restart-worker")
	origin, err := global.MainConversationService.Message(ctx, conv.ID, originalID)
	if err != nil {
		t.Fatal(err)
	}
	original, err := global.ChatService.ReadExecution(ctx, origin.SourceChatID, origin.SourceExecutionID)
	if err != nil || original.Status != constants.ExecutionStatusRunning {
		t.Fatalf("Core replaced the recoverable original execution: %+v, %v", original, err)
	}
	if _, err := global.ExecutionService.Start(ctx, execution.WorkIntent{
		ClientRequestID: "independent-chat-while-report-retries",
		Chat:            execution.ChatTarget{Create: &execution.CreateChatSpec{WakerID: partner}},
		Input:           execution.WorkInput{Actor: "user", Content: "An unrelated ordinary question."},
		Options: execution.WorkOptions{EntryPoint: execution.WorkbenchEntryPoint, RuntimeID: constants.RuntimeIDCodex,
			PermissionLevel: constants.PermissionLevelAuto},
	}); err != nil {
		t.Fatalf("could not start an unrelated conversation: %v", err)
	}
	if err := os.WriteFile(release, []byte("ready"), 0600); err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		executed, err := global.ChatService.ReadExecution(ctx, origin.SourceChatID, origin.SourceExecutionID)
		return err == nil && executed.Status == constants.ExecutionStatusCompleted
	})
	messages, _, err := global.MainConversationService.Messages(ctx, conv.ID, 0, 10)
	if err != nil || len(messages) != 2 || messages[1].ReplyToMessageID != origin.ID ||
		messages[1].Content != "Two harmless fixture results." {
		t.Fatalf("the original report was not published exactly once: %+v, %v", messages, err)
	}
}

// blockedRecoveryReport 让一个已持久工单的公开回件暂时失败。
type blockedRecoveryReport struct {
	// MainConversationMessages 让其他公开操作使用真实服务。
	execution.MainConversationMessages
	// release 是测试恢复公开写入时建立的本地标记。
	release string
}

func (p *blockedRecoveryReport) PublishReportWithReceipt(ctx context.Context, ticket models.WorkTicket, receiptID, content, replyID string, progressOnly bool) (models.MainConversationMessage, bool, error) {
	if _, err := os.Stat(p.release); err != nil {
		return models.MainConversationMessage{}, false, status_error.DatabaseError
	}
	return p.MainConversationMessages.PublishReportWithReceipt(ctx, ticket, receiptID, content, replyID, progressOnly)
}

func TestMainConversationSharedNativeTurnRecoversInputsWithoutUnconfirmedAnswer(t *testing.T) {
	t.Run("startup", func(t *testing.T) { assertRecoveredMainSteeringOrder(t, false) })
	t.Run("temporary-publication-error", func(t *testing.T) { assertRecoveredMainSteeringOrder(t, true) })
}

func assertRecoveredMainSteeringOrder(t *testing.T, failPublication bool) {
	t.Helper()
	root := t.TempDir()
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 18*time.Second)
	defer cancel()
	child := exec.CommandContext(ctx, executable, "-test.run=^TestMainConversationRecoveryCoreChild$")
	child.Env = append(os.Environ(), "NEUX_MAIN_RECOVERY_ROOT="+root, "NEUX_MAIN_RECOVERY_CUT=steering-canonical", "NEUX_MAIN_RECOVERY_INPUT=fixture steer greeting")
	if out, err := child.CombinedOutput(); err == nil || child.ProcessState.ExitCode() != 91 {
		t.Fatalf("Core did not reach the shared terminal before its public links: %s (%v)", out, err)
	}
	if failPublication {
		t.Setenv("NEUX_MAIN_FIXTURE_RECOVERY_STEERING_FAILURE", "1")
	}
	configureNativeMainConversationAt(t, root, "", false)
	conv, err := global.MainConversationService.Ensure(ctx, "waker", "native-main-partner")
	if err != nil {
		t.Fatal(err)
	}
	if failPublication {
		// 核对 Core 已启动，原执行可独立补齐输入，无需重开输入队列或重发。
		waitMainQueueFixture(t, ctx, func() bool {
			messages, _, err := global.MainConversationService.Messages(ctx, conv.ID, 0, 10)
			return err == nil && len(messages) >= 2
		})
	}
	messages, _, err := global.MainConversationService.Messages(ctx, conv.ID, 0, 10)
	if err != nil || len(messages) != 2 || messages[0].Content != "fixture steer greeting" || messages[1].Content != "fixture steer identity" ||
		messages[1].SourceExecutionID != messages[0].SourceExecutionID {
		t.Fatalf("recovery misordered or lost the shared public turn: %+v, %v", messages, err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		outcome, err := global.ChatService.ReadExecutionOutcome(ctx, messages[0].SourceChatID, messages[0].SourceExecutionID)
		return err == nil && outcome.Execution.ErrorCode == status_error.ConversationReplyDeliveryFailed.Key()
	})
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		receipt, err := queue.Receipt(ctx, conv.ID, "restart-steered-input")
		return err == nil && receipt.Status == constants.MainConversationInputAccepted
	})
	data, err := os.ReadFile(filepath.Join(root, "worker-starts"))
	if err != nil || string(data) != "worker\n" {
		t.Fatalf("recovery dispatched the Worker again: %q, %v", data, err)
	}
}

func TestOrdinaryChatContinuesAfterTemporaryTerminalWriteFailure(t *testing.T) {
	for _, fault := range []string{"terminal-retry-before-write", "terminal-retry-after-write"} {
		t.Run(fault, func(t *testing.T) {
			configureNativeMainConversationAt(t, t.TempDir(), fault, true)
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			const partner = "native-main-partner"
			options := execution.WorkOptions{EntryPoint: execution.WorkbenchEntryPoint, RuntimeID: constants.RuntimeIDCodex,
				PermissionLevel: constants.PermissionLevelAuto}
			first, err := global.ExecutionService.Start(ctx, execution.WorkIntent{
				ClientRequestID: "terminal-retry-first", Chat: execution.ChatTarget{Create: &execution.CreateChatSpec{WakerID: partner}},
				Input: execution.WorkInput{Content: "First ordinary fixture question.", Actor: "user"}, Options: options,
			})
			if err != nil {
				t.Fatal(err)
			}
			if err := global.ExecutionService.(execution.Core).WaitForChatIdle(ctx, first.Chat.ID); err != nil {
				t.Fatal(err)
			}
			facts, err := global.ChatService.ReadExecutionRecords(first.Chat.ID, first.Execution.ID)
			if err != nil {
				t.Fatal(err)
			}
			terminalCount := 0
			for _, fact := range facts {
				switch fact.Type {
				case constants.ChatEventTypeExecutionCompleted, constants.ChatEventTypeExecutionFailed, constants.ChatEventTypeExecutionCanceled:
					if fact.Type != constants.ChatEventTypeExecutionCompleted {
						t.Fatalf("execution lost its successful result: %+v", fact)
					}
					terminalCount++
				}
			}
			if terminalCount != 1 {
				t.Fatalf("expected one durable terminal, got %d", terminalCount)
			}
			_, err = global.ExecutionService.Start(ctx, execution.WorkIntent{
				Chat: execution.ChatTarget{ChatID: first.Chat.ID}, Input: execution.WorkInput{
					SubmissionID: "terminal-retry-second", Content: "Second ordinary fixture question.", Actor: "user",
				}, Options: options,
			})
			if err != nil {
				t.Fatalf("failed to continue the same chat: %v", err)
			}
		})
	}
}

func TestOrdinaryWorkTicketReportSurvivesRestart(t *testing.T) {
	executable, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, cut := range []string{"ordinary-intent", "ordinary-destination"} {
		t.Run(cut, func(t *testing.T) {
			root := t.TempDir()
			ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
			defer cancel()
			child := exec.CommandContext(ctx, executable, "-test.run=^TestMainConversationRecoveryCoreChild$")
			child.Env = append(os.Environ(), "NEUX_MAIN_RECOVERY_ROOT="+root, "NEUX_MAIN_RECOVERY_CUT="+cut)
			if out, err := child.CombinedOutput(); err == nil || child.ProcessState.ExitCode() != 91 {
				t.Fatalf("Core did not reach %s crash: %s (%v)", cut, out, err)
			}
			configureNativeMainConversationAt(t, root, "", false)
			chats, err := global.ChatService.ListChats(ctx, chat.ListChatsInput{WakerID: "native-main-partner", Limit: 10})
			if err != nil || len(chats.Resources) != 1 {
				t.Fatalf("wrong origin chat after restart: %+v, %v", chats, err)
			}
			chatID := chats.Resources[0].ID
			origin, err := global.ChatService.ReadInitialExecution(ctx, chatID)
			if err != nil || origin.InitialExecution == nil {
				t.Fatalf("missing original durable admission: %+v, %v", origin, err)
			}
			executionID := origin.InitialExecution.ID
			records, err := global.ChatService.ReadExecutionRecords(chatID, executionID)
			if err != nil {
				t.Fatal(err)
			}
			reports, err := workticket.OrdinaryWorkReportReceipts(records, executionID)
			if err != nil || len(reports) != 1 || reports[0].Content != "Explicit completed report." {
				t.Fatalf("restart did not yield exactly one original report: %+v, %v", reports, err)
			}
			address := workticket.Address{Kind: constants.WorkTicketOriginChat, ID: chatID}
			ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, executionID)
			if err != nil || !found || ticket.Status != constants.WorkTicketStatusCompleted || ticket.ID != origin.InitialExecution.UserMessageID {
				t.Fatalf("ordinary report did not settle its original receipt: %+v, found=%v, %v", ticket, found, err)
			}
			data, err := os.ReadFile(filepath.Join(root, "worker-starts"))
			if err != nil || string(data) != "worker\n" {
				t.Fatalf("recovery dispatched the Worker again: %q, %v", data, err)
			}
		})
	}
}

func TestWorkTicketNativeDelegationReturnsThroughTeam(t *testing.T) {
	testWorkTicketNativeDelegationReturnsThroughTeam(t, 5)
}

func TestWorkTicketNativeDelegationAnswersPrivateQuestion(t *testing.T) {
	t.Setenv("NEUX_DELEGATED_PRIVATE_QUESTION", "1")
	testWorkTicketNativeDelegationReturnsThroughTeam(t, 7)
}

func TestWorkTicketNativeDelegationFailureReachesOriginalConversation(t *testing.T) {
	for _, scenario := range []string{"waker", "team", "team-terminal-write-failure"} {
		t.Run(scenario, func(t *testing.T) {
			t.Setenv("NEUX_DELEGATION_FIXTURE", "1")
			kind, journalFault := scenario, ""
			if scenario == "team-terminal-write-failure" {
				kind, journalFault = "team", scenario
			}
			t.Setenv("NEUX_DELEGATED_TERMINAL_FAILURE", kind)
			configureNativeMainConversationAt(t, t.TempDir(), journalFault, true)
			ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
			defer cancel()
			subject := "native-main-partner"
			if kind == "team" {
				subject = "fixture-team-b"
			}
			request, _ := gin.CreateTestContext(httptest.NewRecorder())
			request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
			raw, err := (&SendMainConversationMessage{SubjectType: kind, SubjectID: subject, Body: MainConversationInput{
				SubmissionID: "delegation-terminal-failure", Content: "fixture delegate failing member", StartWork: true,
			}}).Output(request)
			if err != nil {
				t.Fatal(err)
			}
			accepted := raw.(MainConversationAcceptance)
			address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: accepted.Message.ConversationID}
			tick := time.NewTicker(20 * time.Millisecond)
			defer tick.Stop()
			for {
				messages, _, err := global.MainConversationService.Messages(ctx, address.ID, 0, 10)
				if err != nil {
					t.Fatal(err)
				}
				ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, accepted.Message.ID)
				if err != nil || !found {
					t.Fatalf("public ticket missing: %+v %v", ticket, err)
				}
				if ticket.Status == constants.WorkTicketStatusBlocked && !ticket.AwaitingDelegationReturns && len(messages) == 2 {
					replied := false
					for _, message := range messages {
						if message.Role != "assistant" {
							continue
						}
						want := "The member failed to deliver a result."
						if kind == "team" {
							want = "I couldn't continue after the delegated work came back."
						}
						if message.ReplyToMessageID != accepted.Message.ID || !strings.Contains(message.Content, want) {
							t.Fatalf("failure did not reach its original request: %+v", message)
						}
						replied = true
					}
					if !replied {
						t.Fatal("failed work did not produce an assistant reply")
					}
					if journalFault != "" {
						id := workticket.DelegationID(workticket.Binding{Ticket: ticket, WorkTicketInput: models.WorkTicketInput{ExecutionID: accepted.ExecutionID}}, "to-failing-member")
						child, err := global.WorkTicketService.Delegation(ctx, id)
						if err != nil || child.Status != constants.WorkTicketStatusBlocked {
							t.Fatalf("child did not settle after its terminal write failed: %+v %v", child, err)
						}
						recovered, err := global.ChatService.ReadExecution(ctx, child.WorkChatID, child.CurrentExecutionID)
						if err != nil || recovered.Status != constants.ExecutionStatusFailed || recovered.ErrorCode != status_error.ReadingExecutionInterrupted.Key() {
							t.Fatalf("child execution did not recover its terminal: %+v %v", recovered, err)
						}
					}
					break
				}
				select {
				case <-ctx.Done():
					t.Fatalf("delegation did not settle and reply: status=%s awaiting=%t messages=%d", ticket.Status, ticket.AwaitingDelegationReturns, len(messages))
				case <-tick.C:
				}
			}
		})
	}
}

func testWorkTicketNativeDelegationReturnsThroughTeam(t *testing.T, launches int) {
	t.Helper()
	t.Setenv("NEUX_DELEGATION_FIXTURE", "1")
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	accepted, err := global.ExecutionService.Start(ctx, execution.WorkIntent{
		ClientRequestID: "fixture-delegation-root", Chat: execution.ChatTarget{Create: &execution.CreateChatSpec{WakerID: "native-main-partner"}},
		Input: execution.WorkInput{Actor: "user", Content: "fixture delegate team"},
		Options: execution.WorkOptions{EntryPoint: execution.WorkbenchEntryPoint, RuntimeID: constants.RuntimeIDCodex,
			PermissionLevel: constants.PermissionLevelAuto}, Ticket: execution.WorkTicketInput{Start: true},
	})
	if err != nil {
		t.Fatal(err)
	}
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	var records []eventlog.Record
	for {
		summary, err := global.ChatService.GetChatSummary(ctx, accepted.Chat.ID)
		if err == nil && summary.Chat.LastEndedExecutionID != "" && summary.Chat.LastEndedExecutionID != accepted.Execution.ID && summary.Chat.ActiveExecutionID == "" {
			records, err = global.ChatService.ReadExecutionRecords(accepted.Chat.ID, summary.Chat.LastEndedExecutionID)
			if err == nil {
				reports, err := workticket.OrdinaryWorkReportReceipts(records, summary.Chat.LastEndedExecutionID)
				if err != nil || len(reports) != 1 || reports[0].Content != "A received B's verified result." {
					t.Fatalf("wrong public conclusion after delegated work: %+v %v", reports, err)
				}
				break
			}
		}
		select {
		case <-ctx.Done():
			rootTicket := models.WorkTicket{ID: accepted.Execution.UserMessageID}
			bID := workticket.DelegationID(workticket.Binding{Ticket: rootTicket, WorkTicketInput: models.WorkTicketInput{ExecutionID: accepted.Execution.ID}}, "to-b")
			cID := workticket.DelegationID(workticket.Binding{Ticket: models.WorkTicket{ID: bID}, WorkTicketInput: models.WorkTicketInput{ExecutionID: bID}}, "to-c")
			for _, id := range []string{bID, cID} {
				ticket, lookupErr := global.WorkTicketService.Delegation(t.Context(), id)
				t.Logf("child %s status=%s current=%s pending=%s waiting=%t active=%t: %v", id, ticket.Status, ticket.CurrentExecutionID, ticket.PendingExecutionID,
					ticket.AwaitingDelegationReturns, global.ExecutionService.IsExecutionActive(ticket.WorkChatID, ticket.CurrentExecutionID), lookupErr)
			}
			if err := global.WorkTicketService.ReadyDelegationReplies(t.Context(), func(launch workticket.DelegationReplyLaunch) error {
				t.Logf("pending private reply %s for %s", launch.Reply.ID, launch.Ticket.ID)
				return nil
			}); err != nil {
				t.Logf("read pending private replies: %v", err)
			}
			t.Fatalf("root work never consumed settled direct results: %+v %v", summary, err)
		case <-tick.C:
		}
	}
	for _, target := range [][2]string{{"team", "fixture-team-b"}, {"waker", "fixture-c"}} {
		conv, err := global.MainConversationService.Ensure(ctx, target[0], target[1])
		if err != nil {
			t.Fatal(err)
		}
		messages, _, err := global.MainConversationService.Messages(ctx, conv.ID, 0, 10)
		if err != nil || len(messages) != 0 {
			t.Fatalf("private delegation leaked into target public conversation: %+v %v", messages, err)
		}
	}
	data, err := os.ReadFile(filepath.Join(root, "worker-starts"))
	if err != nil || strings.Count(string(data), "worker\n") != launches {
		t.Fatalf("unexpected launches for A→B→C→B→A: %q %v", data, err)
	}
}

func TestMainConversationRecoveryCoreChild(t *testing.T) {
	root := os.Getenv("NEUX_MAIN_RECOVERY_ROOT")
	if root == "" {
		return
	}
	configureNativeMainConversationAt(t, root, os.Getenv("NEUX_MAIN_RECOVERY_CUT"), true)
	ctx, cancel := context.WithTimeout(t.Context(), 12*time.Second)
	defer cancel()
	if strings.HasPrefix(os.Getenv("NEUX_MAIN_RECOVERY_CUT"), "ordinary-") {
		_, err := global.ExecutionService.Start(ctx, execution.WorkIntent{
			ClientRequestID: "restart-ordinary", Chat: execution.ChatTarget{Create: &execution.CreateChatSpec{WakerID: "native-main-partner"}},
			Input: execution.WorkInput{Content: "fixture explicit completed", Actor: "user"},
			Options: execution.WorkOptions{EntryPoint: execution.WorkbenchEntryPoint, RuntimeID: constants.RuntimeIDCodex,
				PermissionLevel: constants.PermissionLevelAuto}, Ticket: execution.WorkTicketInput{Start: true},
		})
		if err != nil {
			t.Fatal(err)
		}
		<-ctx.Done()
		t.Fatal("the ordinary report fault boundary was never reached")
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	input := os.Getenv("NEUX_MAIN_RECOVERY_INPUT")
	sharedTurn := os.Getenv("NEUX_MAIN_RECOVERY_CUT") == "steering-canonical"
	if sharedTurn {
		queue := newNativeMainQueueFixture(t, root)
		if err := queue.Open(ctx); err != nil {
			t.Fatal(err)
		}
	}
	op := SendMainConversationMessage{SubjectType: "waker", SubjectID: "native-main-partner",
		Body: MainConversationInput{SubmissionID: "restart-worker", Content: input, StartWork: strings.Contains(input, "explicit") || strings.Contains(input, "ticket")}}
	if _, err := op.Output(request); err != nil {
		t.Fatal(err)
	}
	if sharedTurn {
		conv, err := global.MainConversationService.Ensure(ctx, op.SubjectType, op.SubjectID)
		if err != nil {
			t.Fatal(err)
		}
		firstID := mainconversation.UserMessageID(conv.ID, op.Body.SubmissionID)
		waitMainQueueFixture(t, ctx, func() bool {
			row, err := global.MainConversationService.Message(ctx, conv.ID, firstID)
			return err == nil && !row.AdmissionPending && global.ExecutionService.IsExecutionActive(row.SourceChatID, row.SourceExecutionID)
		})
		op.Body = MainConversationInput{SubmissionID: "restart-steered-input", Content: "fixture steer identity"}
		if _, err := op.Output(request); err != nil {
			t.Fatal(err)
		}
	}
	<-ctx.Done()
	t.Fatal("the fault boundary was never reached")
}

type deliveryCrashJournal struct {
	// NativeJournal 提供接纳、交付和真正的权威聊天日志。
	chat.NativeJournal
	// crashAfter 指定普通回件的故障位置。
	crashAfter string
	// terminalFailed 让一次性故障仅影响原执行的第一次终态请求。
	terminalFailed atomic.Bool
}

func nativeDeliveryJournal(module chat.Module, crashAfter string) chat.Journal {
	if strings.HasPrefix(crashAfter, "ordinary-") || crashAfter == "main-publication" || crashAfter == "team-terminal-write-failure" ||
		strings.HasPrefix(crashAfter, "terminal-retry-") {
		return &deliveryCrashJournal{NativeJournal: module.(chat.NativeJournal), crashAfter: crashAfter}
	}
	return module
}

func (j *deliveryCrashJournal) AppendExecutionFacts(ctx context.Context, chatID string, inputs []eventlog.AppendInput) ([]eventlog.Record, error) {
	if len(inputs) == 1 && inputs[0].Type == constants.ChatEventTypeExecutionDelivery && j.crashAfter == "ordinary-intent" {
		os.Exit(91)
	}
	records, err := j.NativeJournal.AppendExecutionFacts(ctx, chatID, inputs)
	if err == nil && len(inputs) == 1 && inputs[0].Type == constants.ChatEventTypeExecutionDelivery && j.crashAfter == "ordinary-destination" {
		os.Exit(91)
	}
	return records, err
}

func (j *deliveryCrashJournal) CommitTerminal(ctx context.Context, fact chat.TerminalFact) (chat.TerminalCommit, error) {
	if j.crashAfter == "main-publication" && fact.Status == constants.ExecutionStatusCompleted {
		os.Exit(91)
	}
	if j.crashAfter == "team-terminal-write-failure" && fact.Status == constants.ExecutionStatusFailed {
		return chat.TerminalCommit{}, status_error.ChatLogRecordInvalid
	}
	if j.crashAfter == "terminal-retry-before-write" && j.terminalFailed.CompareAndSwap(false, true) {
		return chat.TerminalCommit{}, status_error.ChatLogError
	}
	commit, err := j.NativeJournal.CommitTerminal(ctx, fact)
	if err == nil && j.crashAfter == "terminal-retry-after-write" && j.terminalFailed.CompareAndSwap(false, true) {
		return chat.TerminalCommit{}, status_error.ChatLogError
	}
	return commit, err
}

type mainDeliveryCrashStore struct {
	// Store 提供故障时已真正提交的原生和会话日志。
	*conversation.Store
	// crashAfter 指定进程退出前写入的最后一个边界。
	crashAfter string
	// failedSteering 模拟一次在原生接纳后未能落盘的追加决定。
	failedSteering atomic.Bool
}

func (s *mainDeliveryCrashStore) CommitNativeResult(ctx context.Context, result agent.NativeResult) error {
	if os.Getenv("NEUX_MAIN_FIXTURE_WATCHDOG_BEFORE_RESULT") == "1" && result.FinalMessage != nil && len(result.Turn.ConsumedInputIDs) == 1 {
		inputs, err := s.Store.ReadNativeInputs(ctx, result.Key.Session, result.Turn.ConsumedInputIDs)
		if err != nil || len(inputs) != 1 || inputs[0].Ref.ChatID == "" {
			fmt.Fprintf(os.Stderr, "could not find the original watchdog input: %v", err)
			os.Exit(92)
		}
		chatID, executionID := inputs[0].Ref.ChatID, inputs[0].Input.ExecutionID
		version, err := s.Store.ReadVersion(ctx, chatID)
		if err != nil {
			fmt.Fprintf(os.Stderr, "could not read the original Chat version: %v", err)
			os.Exit(92)
		}
		fact, _ := json.Marshal(eventlog.WatchdogStopRequestedData{
			ExecutionID: executionID, ReasonCode: status_error.RuntimeWatchdogStall.Key(), LastProgressAt: 1000, RequestedAt: 2000,
		})
		_, err = s.Store.Commit(ctx, agent.ConversationBatch{
			ChatID: chatID, ExpectedVersion: version, Key: "fixture-watchdog-before-native-result",
			Changes: []agent.ConversationChange{{Fact: &agent.ChatFact{
				Type:        constants.ChatEventTypeExecutionWatchdogStopRequested,
				ExecutionID: executionID, MessageID: executionID, Data: fact,
			}}},
		})
		if err != nil {
			fmt.Fprintf(os.Stderr, "could not durably record the watchdog request: %v", err)
			os.Exit(92)
		}
	}
	err := s.Store.CommitNativeResult(ctx, result)
	if err == nil && s.crashAfter == "steering-canonical" && len(result.Turn.ConsumedInputIDs) == 2 {
		os.Exit(91)
	}
	if err == nil && s.crashAfter == "canonical" && len(result.Turn.ConsumedInputIDs) == 1 {
		inputs, lookupErr := s.Store.ReadNativeInputs(ctx, result.Key.Session, result.Turn.ConsumedInputIDs)
		if lookupErr == nil && len(inputs) == 1 && inputs[0].Ref.ChatID != "" {
			os.Exit(91)
		}
	}
	return err
}

func (s *mainDeliveryCrashStore) Commit(ctx context.Context, batch agent.ConversationBatch) (agent.CommitReceipt, error) {
	if s.crashAfter == "steering-canonical" || s.crashAfter == "steering-receipt-write-failure" {
		for _, change := range batch.Changes {
			if change.Steering != nil && change.Steering.Accepted && s.failedSteering.CompareAndSwap(false, true) {
				return agent.CommitReceipt{}, status_error.ChatLogError
			}
		}
	}
	receipt, err := s.Store.Commit(ctx, batch)
	if err == nil && s.crashAfter == "consumption" {
		for _, change := range batch.Changes {
			if change.Consumption != nil {
				os.Exit(91)
			}
		}
	}
	return receipt, err
}

func runTicketPostFixture(t *testing.T) bool {
	post := func(key, body string) int {
		return cli.Execute(t.Context(), []string{"conversations", "messages", "post", "--request-id", key, "--input", "-"},
			cli.IO{In: strings.NewReader(body), Out: os.Stderr, Err: os.Stderr})
	}
	const ack = `{"content":"Checking the fixture sources.","quoteReply":true}`
	const result = `{"content":"\nVerified fixture evidence.\n","quoteReply":true}`
	if post("fixture-ack", ack) != 0 ||
		post("fixture-result", result) != 0 || post("fixture-result", result) != 0 ||
		post("fixture-result", `{"content":"Verified fixture evidence."}`) == 0 {
		return false
	}
	for {
		if _, err := os.Stat(os.Getenv("NEUX_MAIN_POST_RELEASE")); err == nil {
			break
		}
		time.Sleep(10 * time.Millisecond)
	}
	if cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "finish", "--kind", "completed", "--content", "Verified fixture evidence."},
		cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
		return false
	}
	return post("fixture-ack", ack) == 0 &&
		post("fixture-ack", `{"content":"Checking the fixture sources."}`) != 0 &&
		post("fixture-result", result) == 0 &&
		post("fixture-result", `{"content":"Verified fixture evidence."}`) != 0 &&
		post("fixture-late", `{"content":"This must stay private."}`) != 0
}

func nativeRouterFixtureInput(raw json.RawMessage) map[string]json.RawMessage {
	var params struct {
		// Input contains the Router's current native turn text.
		Input []struct {
			// Text carries the serialized Router payload.
			Text string `json:"text"`
		} `json:"input"`
	}
	if json.Unmarshal(raw, &params) != nil || len(params.Input) == 0 {
		return nil
	}
	var payload map[string]json.RawMessage
	_ = json.Unmarshal([]byte(params.Input[0].Text), &payload)
	return payload
}

func waitCombinedFixture(t *testing.T, gate string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	waitMainQueueFixture(t, ctx, func() bool {
		_, err := os.Stat(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), gate))
		return err == nil
	})
}

func postDefaultFixtureAnswer(t *testing.T, content string) {
	t.Helper()
	paths := []string{os.Getenv(constants.AgentCLIContextEnvironment)}
	if os.Getenv("NEUX_MAIN_FINDINGS_FIXTURE_ROOT") == "" {
		// 续接测试会留下已退役的默认来源，只有当前来源持有发言授权。
		var err error
		paths, err = filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
		if err != nil || len(paths) == 0 {
			t.Fatal("missing fixture connection")
		}
	}
	var output strings.Builder
	for _, path := range paths {
		t.Setenv(constants.AgentCLIContextEnvironment, path)
		if cli.Execute(t.Context(), []string{"conversations", "messages", "post", "--request-id", "direct-answer", "--content", content}, cli.IO{Out: &output, Err: &output}) == 0 {
			return
		}
	}
	t.Fatalf("default publication failed: %s", output.String())
}

func TestMainConversationDeliveryNativeChild(t *testing.T) {
	if os.Getenv("NEUX_MAIN_DELIVERY_NATIVE_CHILD") == "" {
		return
	}
	read := bufio.NewScanner(os.Stdin)
	write := json.NewEncoder(os.Stdout)
	var threadID string
	var steerTurnID string
	var router bool
	var routerEphemeral bool
	ordinal := 0
	for read.Scan() {
		var call struct {
			// ID is the identifier echoed in the protocol response.
			ID any `json:"id"`
			// Method is the native app-server operation.
			Method string `json:"method"`
			// Params carries the operation-specific request.
			Params json.RawMessage `json:"params"`
		}
		if err := json.Unmarshal(read.Bytes(), &call); err != nil {
			os.Exit(2)
		}
		respond := func(value any) {
			_ = write.Encode(map[string]any{"id": call.ID, "result": value})
		}
		emit := func(method string, params any) {
			_ = write.Encode(map[string]any{"method": method, "params": params})
		}
		switch call.Method {
		case "initialize":
			respond(map[string]any{"userAgent": "codex/0.163.0"})
		case "model/list":
			respond(map[string]any{"data": []any{
				map[string]any{"id": "fixture-model", "model": "fixture-model", "displayName": "Fixture", "isDefault": true},
				map[string]any{"id": "fixture-alternate", "model": "fixture-alternate", "displayName": "Fixture alternate"},
			}})
		case "thread/start", "thread/resume":
			var params struct {
				// Ephemeral 标识独立的路由请求。
				Ephemeral bool `json:"ephemeral"`
				// ThreadID 指向续接的原生会话。
				ThreadID string `json:"threadId"`
				// Config 保存宿主为本次会话指定的 MCP 启动配置。
				Config map[string]json.RawMessage `json:"config"`
			}
			if err := json.Unmarshal(call.Params, &params); err != nil {
				os.Exit(2)
			}
			router = params.Ephemeral || strings.Contains(string(call.Params), "Choose where the named partner should handle")
			if !router && os.Getenv("NEUX_MAIN_FINDINGS_FIXTURE_ROOT") != "" {
				// 默认会话和 Worker 同时具备发言权限，必须按各自的原生连接投递。
				var bridge struct {
					// Args 包含本会话的连接文件路径。
					Args []string `json:"args"`
				}
				if err := json.Unmarshal(params.Config["mcp_servers."+constants.AgentCLIMCPServerName], &bridge); err != nil ||
					len(bridge.Args) != 4 || bridge.Args[2] != "--context" || bridge.Args[3] == "" {
					t.Fatal("missing native fixture connection")
				}
				t.Setenv(constants.AgentCLIContextEnvironment, bridge.Args[3])
			}
			routerEphemeral = params.Ephemeral
			threadID = params.ThreadID
			if threadID == "" {
				threadID = fmt.Sprintf("main-fixture-thread-%d", os.Getpid())
			}
			respond(map[string]any{"thread": map[string]any{"id": threadID, "ephemeral": params.Ephemeral}, "model": "fixture-model"})
		case "thread/compact/start":
			respond(map[string]any{})
			ordinal++
			turnID := fmt.Sprintf("main-fixture-compact-%d-%d", os.Getpid(), ordinal)
			emit("turn/started", map[string]any{"threadId": threadID, "turn": map[string]any{"id": turnID, "status": "inProgress"}})
			emit("turn/completed", map[string]any{"threadId": threadID, "turn": map[string]any{"id": turnID, "status": "completed"}})
		case "turn/start":
			if path := os.Getenv("NEUX_MAIN_RECOVERY_STARTS"); path != "" && !router {
				file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
				if err != nil {
					os.Exit(2)
				}
				_, _ = file.WriteString("worker\n")
				_ = file.Close()
			}
			ordinal++
			turnID := fmt.Sprintf("main-fixture-turn-%d-%d", os.Getpid(), ordinal)
			turn := func(status string) map[string]any {
				return map[string]any{"threadId": threadID, "turn": map[string]any{"id": turnID, "status": status}}
			}
			body := string(call.Params)
			item := func(fields map[string]any) {
				emit("item/completed", map[string]any{"threadId": threadID, "turnId": turnID, "item": fields})
			}
			respond(turn("inProgress"))
			emit("turn/started", turn("inProgress"))
			reply := func(text string) {
				if strings.Contains(body, constants.ConversationPublicReplyContextName) {
					postDefaultFixtureAnswer(t, text)
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": text})
			}
			if root := os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"); root != "" && !routerEphemeral {
				label := "worker"
				if router {
					label = "router"
				} else if strings.Contains(body, "fixture combined") {
					label = "default"
				}
				file, err := os.OpenFile(filepath.Join(root, "combined-turns"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0600)
				if err != nil {
					os.Exit(2)
				}
				_, _ = file.WriteString(label + "\n")
				_ = file.Close()
			}
			var routerInput map[string]json.RawMessage
			var routerContent string
			if !router {
				releaseMainQueueFixtureWorker(t, body)
			} else {
				routerInput = nativeRouterFixtureInput(call.Params)
				_ = json.Unmarshal(routerInput["content"], &routerContent)
			}
			switch {
			case !router && strings.Contains(body, constants.ConversationDispatchInputContextName) &&
				(strings.Contains(body, "Collect fixture evidence.") || strings.Contains(body, "请收集样例证据。") || strings.Contains(body, "サンプルの資料を集めてください。")):
				paths, err := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || len(paths) != 1 {
					os.Exit(3)
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				if cli.Execute(t.Context(), []string{"conversations", "work", "dispatch", "--request-id", "evidence", "--content", "Inspect the fixture evidence."},
					cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					os.Exit(3)
				}
			case !router && strings.Contains(body, fixturePartnerInvitation) && strings.Contains(body, constants.ConversationPublicReplyContextName):
				paths, err := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || len(paths) != 1 {
					os.Exit(3)
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				if cli.Execute(t.Context(), []string{"conversations", "work", "dispatch", "--request-id", "invited-worker", "--content", fixturePartnerHandoff}, cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					os.Exit(3)
				}
			case !router && strings.Contains(body, fixturePartnerBrief) && !strings.Contains(body, "reports_returned"):
				if strings.Contains(body, constants.ConversationPublicReplyContextName) || strings.Contains(body, "Invited public reply") {
					os.Exit(3)
				}
				if cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "guest-completion", "--kind", "completed", "--content", fixturePartnerGreeting}, cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					os.Exit(3)
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": fixturePartnerGreeting})
			case !router && os.Getenv("NEUX_PERSONAL_DELEGATION_FIXTURE") == "1" && strings.Contains(body, "reports_returned"):
				_, content := delegatedFixtureReport(t.Context(), call.Params, "completed")
				if content != fixturePartnerGreeting || cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "coordinator-completion", "--kind", "completed", "--content", fixtureCoordinatorReply}, cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					os.Exit(3)
				}
			case !router && strings.Contains(body, fixturePartnerHandoff):
				if cli.Execute(t.Context(), []string{"work", "tickets", "delegate", "--request-id", "delegate-partner", "--subject-type", "waker", "--subject-id", "fixture-c", "--content", fixturePartnerBrief}, cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					os.Exit(3)
				}
			case routerEphemeral && (strings.Contains(body, "fixture direct plan") || strings.Contains(body, "fixture Worker ")):
				item(map[string]any{"id": turnID + "-plan", "type": "agentMessage", "phase": "final_answer", "text": fixtureDirectPlan})
			case routerEphemeral && strings.Contains(body, "fixture default renewal first"):
				item(map[string]any{"id": turnID + "-handoff", "type": "agentMessage", "phase": "final_answer", "text": "Handoff: Remember the open fixture question."})
			case routerContent == "fixture default renewal first" || routerContent == "fixture default renewal next":
				item(map[string]any{"id": turnID + "-route", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"default"}`})
			case !router && (strings.Contains(body, "fixture default renewal next") || strings.Contains(body, "fixture direct default renewal next")):
				if !strings.Contains(body, "Handoff: Remember the open fixture question.") {
					emit("turn/completed", turn("failed"))
					continue
				}
				reply("Handoff received by the new default source.")
			case !router && strings.Contains(body, "fixture default renewal first"):
				tokens := map[string]any{"inputTokens": 84, "outputTokens": 6, "totalTokens": 90}
				emit("thread/tokenUsage/updated", map[string]any{"threadId": threadID, "turnId": turnID,
					"tokenUsage": map[string]any{"last": tokens, "total": tokens, "modelContextWindow": 100}})
				reply("The fixture question remains open.")
			case !router && strings.Contains(body, "fixture combined answer"):
				emit("item/agentMessage/delta", map[string]any{"threadId": threadID, "turnId": turnID, "itemId": turnID + "-private", "delta": "unclassified process text"})
				item(map[string]any{"id": turnID + "-private", "type": "agentMessage", "phase": "commentary", "text": "unclassified process text"})
				emit("item/agentMessage/delta", map[string]any{"threadId": threadID, "turnId": turnID, "itemId": turnID + "-answer", "delta": "Hello from "})
				if strings.Contains(body, "wait for preview authorization") {
					waitCombinedFixture(t, "allow-preview")
				} else {
					postDefaultFixtureAnswer(t, "Hello from one turn.")
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "Hello from one turn."})
				waitCombinedFixture(t, "finish-answer")
			case !router && strings.Contains(body, "fixture feedback missing") && !strings.Contains(body, " - original assignment"):
				item(map[string]any{"id": turnID + "-private", "type": "agentMessage", "phase": "commentary", "text": "private progress trace"})
				root := os.Getenv("NEUX_MAIN_COMBINED_FIXTURE")
				paths, err := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || len(paths) != 1 {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte("missing the default Chat capability connection"), 0600)
					os.Exit(3)
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				var questionID string
				for range 2 {
					var failure strings.Builder
					code := cli.Execute(t.Context(), []string{"conversations", "work", "dispatch", "--project", "Gateway",
						"--request-id", "missing-gateway", "--content", "Inspect Gateway."}, cli.IO{Out: &failure, Err: &failure})
					var response capability.Response
					if code == 0 || json.Unmarshal([]byte(failure.String()), &response) != nil || response.Error == nil ||
						response.Error.Code != status_error.MainConversationProjectRequired.Key() {
						_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte(failure.String()), 0600)
						os.Exit(3)
					}
					id, _ := response.Error.Details["questionMessageId"].(string)
					if id == "" || (questionID != "" && questionID != id) || strings.Contains(response.Error.Message, response.Error.Code) {
						_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte(failure.String()), 0600)
						os.Exit(3)
					}
					questionID = id
				}
				waitCombinedFixture(t, "finish-missing")
				reply("The other check is complete.")
			case router && string(routerInput["previousRequest"]) == `"fixture feedback missing Gateway 排查"`:
				if string(routerInput["directoryCandidate"]) != "true" {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-route", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"dispatch","scope":"directory","continuePrevious":true}`})
			case !router && strings.Contains(body, fixtureSplitRequest):
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": fixtureUnverifiedDispatch})
			case !router && strings.Contains(body, "fixture combined publication"):
				root := os.Getenv("NEUX_MAIN_COMBINED_FIXTURE")
				if !strings.Contains(body, constants.ConversationPublicReplyContextName) || !strings.Contains(body, capability.PublicConversationReplyGuidance) {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte("missing the public reply instructions"), 0600)
					os.Exit(3)
				}
				post := func(id, content string, extra ...string) {
					var output strings.Builder
					args := append([]string{"conversations", "messages", "post", "--request-id", id, "--content", content}, extra...)
					if cli.Execute(t.Context(), args, cli.IO{Out: &output, Err: &output}) != 0 {
						_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte(output.String()), 0600)
						os.Exit(3)
					}
				}
				post("progress", "I will verify the release checks.", "--progress-only")
				waitCombinedFixture(t, "publish-first")
				post("build", "Build artifacts verified.")
				waitCombinedFixture(t, "publish-second")
				post("rollback", "Rollback procedure verified.")
				waitCombinedFixture(t, "finish-publication")
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "Rollback procedure verified."})
			case !router && strings.Contains(body, "Handle this independent work failure in the main conversation."):
				if !strings.Contains(body, "fixture failed worker analysis") || !strings.Contains(body, status_error.RuntimeExecutionFailed.Key()) {
					_ = os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_DISPATCH_FAILURE_FIXTURE"), "missing-failure-facts"), []byte(body), 0600)
					os.Exit(3)
				}
				item(map[string]any{"id": turnID + "-reply", "type": "agentMessage", "phase": "final_answer",
					"text": "The sandbox analysis was interrupted before I could return findings."})
			case !router && strings.Contains(body, "fixture dispatch a failing analysis"):
				paths, err := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || len(paths) != 1 {
					t.Fatal("expected one default Chat capability connection")
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				if cli.Execute(t.Context(), []string{"conversations", "work", "dispatch", "--request-id", "dispatch-failure-test",
					"--content", "fixture failed worker analysis"}, cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					t.Fatal("the default Chat could not dispatch the worker")
				}
			case !router && strings.Contains(body, "fixture failed worker analysis"):
				emit("turn/completed", turn("failed"))
				continue
			case !router && strings.Contains(body, "fixture combined dispatch"):
				paths, err := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || len(paths) != 1 {
					_ = os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), "dispatch-error"), []byte("expected one resident default connection"), 0600)
					os.Exit(3)
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				if !strings.Contains(body, capability.PublicConversationReplyGuidance) {
					t.Fatal("missing current input dispatch contract")
				}
				accepted := map[string]string{}
				for _, project := range []string{"Alpha", "Beta", "Alpha"} {
					var output strings.Builder
					code := cli.Execute(t.Context(), []string{"conversations", "work", "dispatch", "--request-id", "combined-" + project, "--project", project, "--content", "fixture Worker " + project},
						cli.IO{Out: &output, Err: &output})
					var response capability.Response
					original, replayed := accepted[project]
					if code != 0 || json.Unmarshal([]byte(output.String()), &response) != nil || !response.OK ||
						response.CommandID == "" || response.Replayed != replayed || (replayed && response.CommandID != original) {
						_ = os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), "dispatch-error"), []byte(output.String()), 0600)
						os.Exit(3)
					}
					accepted[project] = response.CommandID
				}
				waitCombinedFixture(t, "finish-dispatch")
				for _, project := range []string{"Alpha", "Beta"} {
					var out strings.Builder
					code := cli.Execute(t.Context(), []string{"receipts", "get", "--operation", constants.ConversationWorkDispatchOperation, "--request-id", "combined-" + project}, cli.IO{Out: &out, Err: &out})
					var receipt capability.Response
					if code != 0 || json.Unmarshal([]byte(out.String()), &receipt) != nil || !receipt.OK || !receipt.Replayed {
						_ = os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), "dispatch-error"), []byte(out.String()), 0600)
						os.Exit(3)
					}
					data, ok := receipt.Data.(map[string]any)
					if !ok || receipt.CommandID != accepted[project] || data["ticketId"] != receipt.CommandID || data["status"] != "accepted" {
						_ = os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), "dispatch-error"), []byte(out.String()), 0600)
						os.Exit(3)
					}
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "Both tasks were accepted."})
			case !router && strings.Contains(body, "fixture combined pending dispatch"):
				root := os.Getenv("NEUX_MAIN_COMBINED_FIXTURE")
				paths, err := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || len(paths) != 1 {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte("expected the default Chat capability connection"), 0600)
					os.Exit(3)
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				var failure strings.Builder
				args := []string{"conversations", "work", "dispatch", "--request-id", "pending-worker", "--content", "fixture steered task"}
				if cli.Execute(t.Context(), args, cli.IO{Out: &failure, Err: &failure}) != 0 {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte(failure.String()), 0600)
					os.Exit(3)
				}
			case !router && strings.Contains(body, "fixture combined resume"):
				root := os.Getenv("NEUX_MAIN_COMBINED_FIXTURE")
				id, err := os.ReadFile(filepath.Join(root, "resume-reply"))
				if err != nil {
					os.Exit(3)
				}
				var failure strings.Builder
				args := []string{"conversations", "work", "dispatch", "--request-id", "combined-resume", "--reply-to-message-id", string(id), "--content", "fixture Alpha follow-up"}
				io := cli.IO{Out: &failure, Err: &failure}
				if cli.Execute(t.Context(), args, io) != 0 || cli.Execute(t.Context(), args, io) != 0 {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte(failure.String()), 0600)
					os.Exit(3)
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "Alpha will continue."})
			case !router && strings.Contains(body, "fixture Alpha follow-up"):
				var failure strings.Builder
				if cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "combined-follow-up-result", "--kind", "completed", "--content", "Alpha verified the follow-up."},
					cli.IO{Out: &failure, Err: &failure}) != 0 {
					_ = os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), "dispatch-error"), []byte(failure.String()), 0600)
					os.Exit(3)
				}
			case !router && strings.Contains(body, "fixture direct worker follow-up"):
				if cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "direct-follow-up-result",
					"--kind", "completed", "--content", "Worker answered the direct follow-up."}, cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					os.Exit(3)
				}
			case !router && strings.Contains(body, "fixture steered task"):
				if cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "steered-result", "--kind", "completed", "--content", "Steered task verified."}, cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
					os.Exit(3)
				}
			case !router && strings.Contains(body, "fixture Worker "):
				project := "Alpha"
				other := "Beta"
				if strings.Contains(body, "fixture Worker Beta") {
					project, other = "Beta", "Alpha"
				}
				if err := os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), "started-"+project), nil, 0600); err != nil {
					os.Exit(3)
				}
				waitCombinedFixture(t, "started-"+other)
				var failure strings.Builder
				if cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "combined-result", "--kind", "completed", "--content", project + " independently verified."},
					cli.IO{Out: &failure, Err: &failure}) != 0 {
					_ = os.WriteFile(filepath.Join(os.Getenv("NEUX_MAIN_COMBINED_FIXTURE"), "dispatch-error"), []byte(failure.String()), 0600)
					os.Exit(3)
				}
			case routerContent == "fixture steer greeting" || strings.HasPrefix(routerContent, "fixture steer identity"):
				item(map[string]any{"id": turnID + "-route", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"default"}`})
			case !router && strings.Contains(body, "fixture steer greeting"):
				steerTurnID = turnID
				emit("item/reasoning/summaryTextDelta", map[string]any{"threadId": threadID, "turnId": turnID,
					"itemId": turnID + "-thinking", "delta": "Preparing the response."})
				continue
			case !router && os.Getenv("NEUX_FIRST_MESSAGE_ONBOARDING") == "1" && strings.Contains(body, constants.WakerOnboardingFirstRequestContextName):
				if !strings.Contains(body, agent.WakerOnboardingTask) || !strings.Contains(body, "fixture persistent default first") {
					_ = os.WriteFile(os.Getenv("NEUX_MAIN_RECOVERY_STARTS")+".onboarding-error", []byte("missing first request facts"), 0600)
					emit("turn/completed", turn("failed"))
					continue
				}
				if err := runOnboardingInterviewFixture(t); err != "" {
					_ = os.WriteFile(os.Getenv("NEUX_MAIN_RECOVERY_STARTS")+".onboarding-error", []byte(err), 0600)
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "Profile saved."})
			case routerContent == "fixture 继续采集财经新闻":
				if !strings.HasPrefix(string(routerInput["recentWork"]), `[{"choice":1,"request":"fixture 采集财经新闻","status":"completed"`) {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"resume","choice":1}`})
			case routerContent == "fixture 再安排他处理下":
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"clarify","message":"你指的是哪项工作？"}`})
			case routerContent == "fixture 查一下今天的天气":
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"clarify","message":"你想查哪个城市的天气？"}`})
			case routerContent == "提醒我明天上午九点看新闻":
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"rules"}`})
			case !router && strings.Contains(body, "提醒我明天上午九点看新闻"):
				reply("主会话目前还不能设置定时提醒。")
			case routerContent == "9点前都行":
				if string(routerInput["previousRequest"]) != `"明天提醒我 看下新闻"` ||
					string(routerInput["pendingQuestion"]) != `"明天几点提醒你看新闻？"` {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"rules","continuePrevious":true}`})
			case routerContent == "成都":
				if string(routerInput["previousRequest"]) != `"fixture 查一下今天的天气"` ||
					string(routerInput["pendingQuestion"]) != `"你想查哪个城市的天气？"` {
					emit("turn/completed", turn("failed"))
					continue
				}
				answer := `{"action":"dispatch","scop":"managed","continuePrevious":true}`
				if len(routerInput["routeValidationError"]) != 0 {
					if !routerEphemeral {
						emit("turn/completed", turn("failed"))
						continue
					}
					answer = `{"action":"dispatch","scope":"managed","continuePrevious":true,"acknowledgment":"我先查询成都的天气。"}`
				}
				reply(answer)
			case !router && strings.Contains(body, "成都"):
				if !strings.Contains(body, "fixture 查一下今天的天气") {
					emit("turn/completed", turn("failed"))
					continue
				}
				reply("已查询成都的天气。")
			case routerContent == "fixture 财经新闻":
				if string(routerInput["previousRequest"]) != `"fixture 再安排他处理下"` ||
					!strings.Contains(string(routerInput["recentWork"]), `{"choice":2,"request":"fixture 采集财经新闻"`) {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"resume","choice":2,"continuePrevious":true}`})
			case routerContent == "fixture 启动前补充财经新闻" || routerContent == "fixture 等待回件时补充财经新闻":
				want := "preparing"
				if routerContent == "fixture 等待回件时补充财经新闻" {
					want = "waiting_for_delegates"
				}
				if !strings.HasPrefix(string(routerInput["recentWork"]), `[{"choice":1,"request":"fixture 采集财经新闻","status":"`+want+`"`) {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"resume","choice":1}`})
			case routerContent == "fixture explicit completed 新开会话采集财经新闻":
				if _, exists := routerInput["recentWork"]; exists {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"dispatch","scope":"managed"}`})
			case routerContent == "fixture 只发准备说明":
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"dispatch","scope":"managed","acknowledgment":"我先准备资料。"}`})
			case routerContent == "fixture 逐项核验发布准备":
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"dispatch","scope":"managed","acknowledgment":"我会逐项核对发布条件，并及时发回结果。"}`})
			case routerContent == "fixture persistent default first":
				item(map[string]any{"id": turnID + "-route", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"default"}`})
			case !router && strings.Contains(body, "fixture persistent default first"):
				reply("First default answer.")
			case !router && strings.Contains(body, "fixture persistent default second"):
				answer := "Default session changed."
				if ordinal == 2 {
					answer = "Same default session."
				}
				reply(answer)
			case routerContent == "fixture 别另开一个任务":
				if strings.Contains(body, `\"workRequested\":true`) {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-route", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"default"}`})
			case routerContent == "fixture 日本語の挨拶":
				item(map[string]any{"id": turnID + "-route", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"default"}`})
			case routerContent == "fixture 別件は作らないで":
				item(map[string]any{"id": turnID + "-route", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"default"}`})
			case !router && strings.Contains(body, "fixture 别另开一个任务"):
				reply("不新开任务。")
			case !router && strings.Contains(body, "fixture 日本語の挨拶"):
				reply("こんにちは。")
			case !router && strings.Contains(body, "fixture 別件は作らないで"):
				message := "引き続き同じ会話です。"
				if ordinal != 2 {
					message = "既定の会話が変わりました。"
				}
				reply(message)
			case routerContent == "router fixture second":
				message := "New native session."
				if ordinal == 2 {
					message = "Same native session."
				}
				answer, _ := json.Marshal(map[string]string{"action": "clarify", "message": message})
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": string(answer)})
			case routerContent == "router fixture first" || routerContent == "router fixture first project":
				holdNativeRouterFixture(t)
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"clarify","message":"First answer."}`})
			case routerContent == "router fixture second project":
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"clarify","message":"Which project should I use?"}`})
			case router:
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": `{"action":"dispatch","scope":"managed"}`})
			case strings.Contains(body, "fixture scoped handoff"):
				result := fmt.Sprintf("Old history: %t. Prior switch input: %t.",
					strings.Contains(body, "Hello, please say hi."),
					strings.Contains(body, "fixture scoped handoff scope-mismatch"))
				reply(result)
			case strings.Contains(body, "fixture provider failure"):
				emit("turn/completed", turn("failed"))
				continue
			case strings.Contains(body, "fixture source conversation reply"):
				const reply = "Talk soon from the fixture."
				probe := os.Getenv("NEUX_MAIN_SOURCE_REPLY_RESULT")
				if !strings.Contains(body, "send the user-facing reply or outcome there") ||
					!strings.Contains(body, "conversations.messages.post") {
					_ = os.WriteFile(probe, []byte("source instructions missing"), 0600)
					emit("turn/completed", turn("failed"))
					continue
				}
				// 测试进程使用原生 MCP 桥接器收到的同一份常驻连接。
				paths, err := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || len(paths) != 1 {
					_ = os.WriteFile(probe, []byte("expected one resident connection for the source"), 0600)
					emit("turn/completed", turn("failed"))
					continue
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				var output strings.Builder
				if cli.Execute(t.Context(), []string{"conversations", "messages", "post", "--request-id", "fixture-source-reply", "--content", reply},
					cli.IO{Out: &output, Err: &output}) != 0 {
					_ = os.WriteFile(probe, []byte(output.String()), 0600)
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": reply})
			case strings.Contains(body, "fixture 只发准备说明"):
				// A successful native end with no result is not successful public delivery.
			case strings.Contains(body, "fixture 逐项核验发布准备"):
				if !runFindingsPostFixture(t, os.Getenv("NEUX_MAIN_FINDINGS_FIXTURE_ROOT"), body) {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": fixtureFinding(fixtureFindingCount)})
			case strings.Contains(body, "fixture ticket posts"):
				if !runTicketPostFixture(t) {
					emit("turn/completed", turn("failed"))
					continue
				}
				item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "Verified fixture evidence."})
			case strings.Contains(body, "fixture post-only ticket"):
				if code := cli.Execute(t.Context(), []string{"conversations", "messages", "post", "--request-id", "fixture-only", "--content", "A directly delivered fixture result."},
					cli.IO{Out: os.Stderr, Err: os.Stderr}); code != 0 {
					os.Exit(3)
				}
				if strings.Contains(body, "with native final") {
					item(map[string]any{"id": turnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "The fixture result was delivered directly."})
				}
			default:
				if os.Getenv("NEUX_DELEGATION_FIXTURE") == "1" {
					var args []string
					businessQuestion := os.Getenv("NEUX_DELEGATED_PRIVATE_QUESTION") == "1"
					terminalFailure := os.Getenv("NEUX_DELEGATED_TERMINAL_FAILURE")
					switch {
					case strings.Contains(body, "reports_returned") && terminalFailure != "":
						if terminalFailure == "team" {
							emit("turn/completed", turn("failed"))
							continue
						}
						args = []string{"work", "tickets", "report", "--kind", "blocked", "--content", "The member failed to deliver a result.", "--request-id", "failed-member-result"}
					case strings.Contains(body, "fixture member terminal failure"):
						emit("turn/completed", turn("failed"))
						continue
					case strings.Contains(body, "fixture delegate failing member"):
						args = []string{"work", "tickets", "delegate", "--subject-type", "waker", "--subject-id", "fixture-c", "--content", "fixture member terminal failure", "--request-id", "to-failing-member"}
					case businessQuestion && strings.Contains(body, "delegate_asked"):
						id, content := delegatedFixtureReport(t.Context(), call.Params, "waiting")
						if content != "Which fixture should I use?" ||
							cli.Execute(t.Context(), []string{"work", "tickets", "reply", "--report-id", id, "--content", "Use fixture Alpha", "--request-id", "reply-b"},
								cli.IO{Out: os.Stderr, Err: os.Stderr}) != 0 {
							os.Exit(3)
						}
						emit("turn/completed", turn("completed"))
						continue
					case businessQuestion && strings.Contains(body, "requester_answered"):
						if !strings.Contains(body, "Use fixture Alpha") {
							os.Exit(3)
						}
						args = []string{"work", "tickets", "report", "--kind", "completed", "--content", "C's verified evidence.", "--request-id", "final-c"}
					case strings.Contains(body, "reports_returned"):
						_, content := delegatedFixtureReport(t.Context(), call.Params, "completed")
						switch content {
						case "B received C's verified result.":
							args = []string{"work", "tickets", "report", "--kind", "completed", "--content", "A received B's verified result.", "--request-id", "final-a"}
						case "C's verified evidence.":
							args = []string{"work", "tickets", "report", "--kind", "completed", "--content", "B received C's verified result.", "--request-id", "final-b"}
						default:
							os.Exit(3)
						}
					case strings.Contains(body, "fixture delegate team"):
						args = []string{"work", "tickets", "delegate", "--subject-type", "team", "--subject-id", "fixture-team-b", "--content", "fixture delegate C", "--request-id", "to-b"}
					case strings.Contains(body, "fixture delegate C"):
						args = []string{"work", "tickets", "delegate", "--subject-type", "waker", "--subject-id", "fixture-c", "--content", "fixture C evidence", "--request-id", "to-c"}
					case strings.Contains(body, "fixture C evidence"):
						if os.Getenv(delegatedNativeQuestionFixture) == "1" {
							requireDelegatedNativeQuestionAnswer(t, read, write, threadID, turnID)
						}
						if businessQuestion {
							args = []string{"work", "tickets", "report", "--kind", "waiting", "--content", "Which fixture should I use?", "--request-id", "ask-c"}
						} else {
							var stderr strings.Builder
							rejected := cli.Execute(t.Context(), []string{"work", "tickets", "report", "--kind", "complete", "--content", "C's verified evidence.", "--request-id", "final-c"},
								cli.IO{Out: os.Stderr, Err: &stderr})
							if rejected == 0 || !strings.Contains(stderr.String(), status_error.AgentInputInvalid.Key()) {
								os.Exit(3)
							}
							args = []string{"work", "tickets", "report", "--kind", "completed", "--content", "C's verified evidence.", "--request-id", "final-c"}
						}
					}
					if args != nil {
						if code := cli.Execute(t.Context(), args, cli.IO{Out: os.Stderr, Err: os.Stderr}); code != 0 {
							os.Exit(3)
						}
						emit("turn/completed", turn("completed"))
						continue
					}
				}
				var kind, report string
				switch {
				case strings.Contains(body, "fixture 财经新闻"):
					if !strings.Contains(body, "fixture 再安排他处理下") {
						emit("turn/completed", turn("failed"))
						continue
					}
					kind, report = "completed", "Verified financial news."
				case strings.Contains(body, "fixture 采集财经新闻") || strings.Contains(body, "fixture 继续采集财经新闻"),
					strings.Contains(body, "fixture 启动前补充财经新闻"), strings.Contains(body, "fixture 等待回件时补充财经新闻"):
					kind, report = "completed", "Verified financial news."
				case strings.Contains(body, "fixture explicit completed"):
					kind, report = "completed", "Explicit completed report."
				case strings.Contains(body, "fixture duplicate completed"):
					kind, report = "completed", "Two harmless fixture results."
				case strings.Contains(body, "fixture explicit blocked"):
					kind, report = "blocked", "Explicit blocked report."
				case strings.Contains(body, "fixture duplicate progress"):
					kind, report = "progress", "Two harmless fixture results."
				case strings.Contains(body, "fixture separate progress"):
					kind, report = "progress", "Initial evidence collected."
				}
				if kind != "" {
					if code := cli.Execute(t.Context(), []string{"work", "tickets", "report", "--request-id", "fixture-report", "--kind", kind, "--content", report},
						cli.IO{Out: os.Stderr, Err: os.Stderr}); code != 0 {
						os.Exit(3)
					}
				}
				item(map[string]any{"id": turnID + "-comment", "type": "agentMessage", "phase": "commentary", "text": "private commentary"})
				item(map[string]any{"id": turnID + "-inspect", "type": "commandExecution", "status": "completed",
					"command": "pwd", "cwd": ".", "exitCode": 0, "aggregatedOutput": "private tool output"})
				if !strings.Contains(body, "fixture without final") {
					reply("Two harmless fixture results.")
				}
			}
			emit("turn/completed", turn("completed"))
		case "turn/steer":
			if steerTurnID == "" || !strings.Contains(string(call.Params), `"expectedTurnId":"`+steerTurnID+`"`) ||
				!strings.Contains(string(call.Params), "fixture steer identity") || !strings.Contains(string(call.Params), capability.PublicConversationReplyGuidance) {
				os.Exit(3)
			}
			if strings.Contains(string(call.Params), "fixture steer identity rejected") {
				_ = write.Encode(map[string]any{"id": call.ID, "error": map[string]any{"code": -32602, "message": "Input not admitted"}})
				emit("turn/completed", map[string]any{"threadId": threadID, "turn": map[string]any{"id": steerTurnID, "status": "failed"}})
				steerTurnID = ""
				continue
			}
			respond(map[string]any{"turnId": steerTurnID})
			if strings.Contains(string(call.Params), "fixture steer identity dispatch") {
				root := os.Getenv("NEUX_MAIN_COMBINED_FIXTURE")
				waitCombinedFixture(t, "steered-dispatch-origin")
				selection, err := os.ReadFile(filepath.Join(root, "steered-dispatch-origin"))
				inputID, workspace, ok := strings.Cut(string(selection), "\n")
				paths, pathErr := filepath.Glob(filepath.Join(os.Getenv("NEUX_MAIN_FIXTURE_SKILL_ROOT"), constants.AgentCLIContextDirectory, "*", "*", "connection.json"))
				if err != nil || pathErr != nil || len(paths) != 1 || !ok || !strings.Contains(string(call.Params), constants.ConversationDispatchInputContextName) || !strings.Contains(string(call.Params), inputID) {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte("missing current public input or live connection"), 0600)
					os.Exit(3)
				}
				t.Setenv(constants.AgentCLIContextEnvironment, paths[0])
				var ambiguous strings.Builder
				missingInput := []string{"conversations", "work", "dispatch", "--request-id", "missing-steered-origin", "--content", "ambiguous fixture task"}
				if cli.Execute(t.Context(), missingInput, cli.IO{Out: &ambiguous, Err: &ambiguous}) == 0 ||
					!strings.Contains(ambiguous.String(), "AgentInputInvalid") {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte("ambiguous dispatch was not rejected: "+ambiguous.String()), 0600)
					os.Exit(3)
				}
				postDefaultFixtureAnswer(t, "Hello!")
				args := []string{"conversations", "work", "dispatch", "--request-id", "steered-dispatch", "--input-message-id", inputID, "--working-directory", workspace, "--content", "fixture steered task"}
				var failure strings.Builder
				if cli.Execute(t.Context(), args, cli.IO{Out: &failure, Err: &failure}) != 0 {
					_ = os.WriteFile(filepath.Join(root, "dispatch-error"), []byte(failure.String()), 0600)
					os.Exit(3)
				}
				emit("turn/completed", map[string]any{"threadId": threadID, "turn": map[string]any{"id": steerTurnID, "status": "completed"}})
				steerTurnID = ""
				continue
			}
			if os.Getenv("NEUX_MAIN_COMBINED_FIXTURE") != "" {
				waitCombinedFixture(t, "steered-answer")
				postDefaultFixtureAnswer(t, "Hello, I am your fixture partner.")
			}
			emit("item/completed", map[string]any{"threadId": threadID, "turnId": steerTurnID,
				"item": map[string]any{"id": steerTurnID + "-answer", "type": "agentMessage", "phase": "final_answer", "text": "Hello, I am your fixture partner."}})
			emit("turn/completed", map[string]any{"threadId": threadID, "turn": map[string]any{"id": steerTurnID, "status": "completed"}})
			steerTurnID = ""
		default:
			if call.ID != nil {
				respond(map[string]any{})
			}
		}
	}
	if read.Err() != nil {
		os.Exit(2)
	}
	os.Exit(0)
}

func runOnboardingInterviewFixture(t *testing.T) string {
	const questions = `{"message":"Set up the fixture partner","questions":[{"id":"role","title":"What work?","options":[{"id":"logs","label":"Logs"},{"id":"docs","label":"Docs"}]},{"id":"style","title":"Which style?","options":[{"id":"short","label":"Concise"},{"id":"detailed","label":"Detailed"}]}]}`
	var output, failure strings.Builder
	if cli.Execute(t.Context(), []string{"waker", "profile", "interview", "--input", "-", "--request-id", "first-interview"},
		cli.IO{In: strings.NewReader(questions), Out: &output, Err: &failure}) != 0 {
		return "interview: " + failure.String()
	}
	var result struct {
		// Data 包含工具返回的原问答标识。
		Data struct {
			// QuestionID 定位主会话所回答的同一个问题。
			QuestionID string `json:"questionId"`
		} `json:"data"`
	}
	if json.Unmarshal([]byte(output.String()), &result) != nil || result.Data.QuestionID == "" {
		return "missing question receipt"
	}
	if cli.Execute(t.Context(), []string{"interaction", "questions", "wait", "--question-id", result.Data.QuestionID, "--timeout", "15s"},
		cli.IO{Out: os.Stderr, Err: &failure}) != 0 {
		return "wait: " + failure.String()
	}
	const profile = `{"roleName":"Log reviewer","bio":"Reviews logs","expertise":[{"title":"Log review","description":"Find failures in logs"}],"workStyle":["Concise"],"workMethods":[{"name":"Log review","steps":["Check failures"]}],"content":"# Log reviewer\nSummarize failures with supporting log entries."}`
	if cli.Execute(t.Context(), []string{"waker", "profile", "save", "--input", "-", "--request-id", "save-profile"},
		cli.IO{In: strings.NewReader(profile), Out: os.Stderr, Err: &failure}) != 0 {
		return "save: " + failure.String()
	}
	return ""
}

func delegatedFixtureReport(ctx context.Context, raw json.RawMessage, status string) (string, string) {
	var params struct {
		// Input includes the native turn context containing the report reference.
		Input []map[string]string `json:"input"`
	}
	if json.Unmarshal(raw, &params) != nil {
		return "", ""
	}
	for _, input := range params.Input {
		text := input["text"]
		_, after, ok := strings.Cut(text, "<neuxbot-turn-context>")
		if !ok {
			continue
		}
		contextJSON, _, ok := strings.Cut(after, "</neuxbot-turn-context>")
		var facts map[string]json.RawMessage
		var references []map[string]string
		if !ok || json.Unmarshal([]byte(contextJSON), &facts) != nil ||
			json.Unmarshal(facts["Direct delegated work reports"], &references) != nil || len(references) != 1 {
			continue
		}
		reference := references[0]
		id := reference["reportId"]
		fieldCount := 3
		if publication := reference["publicMessageId"]; publication != "" {
			if publication != id {
				return "", ""
			}
			fieldCount++
		}
		if id == "" || reference["status"] != status || len(reference) != fieldCount {
			return "", ""
		}
		var out strings.Builder
		if cli.Execute(ctx, []string{"work", "tickets", "results", "--report-id", id}, cli.IO{Out: &out, Err: os.Stderr}) != 0 {
			return "", ""
		}
		var result struct {
			// Data carries reports fetched from the current parent ticket.
			Data map[string][]map[string]string `json:"data"`
		}
		if json.Unmarshal([]byte(out.String()), &result) == nil && len(result.Data["reports"]) == 1 {
			report := result.Data["reports"][0]
			if report["reportId"] == id && report["status"] == status && !strings.Contains(text, report["content"]) {
				return id, report["content"]
			}
		}
		return "", ""
	}
	return "", ""
}
