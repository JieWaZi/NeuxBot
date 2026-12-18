package main_conversations

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/apis/chats"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
)

func TestPartnerRestartKeepsTimelineAndStartsFreshNativeContext(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	page := func(before int64, limit int) MainConversationResponse {
		t.Helper()
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner, BeforeSequence: before, Limit: limit}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	restart := func(snapshot MainConversationResponse) error {
		t.Helper()
		_, err := (&ChangePartnerConversationHistory{SubjectType: "waker", SubjectID: partner, Body: ChangePartnerConversationHistoryRequest{
			Action: "restart", HistoryVersion: *snapshot.HistoryVersion, DefaultSourceID: snapshot.HistoryDefaultSourceID,
		}}).Output(request)
		return err
	}
	send := func(submission, content string) {
		t.Helper()
		_, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
			Body: MainConversationInput{SubmissionID: submission, Content: content}}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		waitMainQueueFixture(t, ctx, func() bool {
			p := page(0, 1)
			return p.DefaultSource != nil && len(p.Messages) == 1 && p.Messages[0].Role == "assistant" &&
				p.Messages[0].ReplyToMessageID == mainconversation.UserMessageID(p.ID, submission) &&
				len(p.ActiveWork) == 0 && len(p.PendingInputs) == 0
		})
	}
	empty := page(0, 1)
	if err := restart(empty); err != nil || len(page(0, 1).Messages) != 0 {
		t.Fatalf("empty restart produced history: %v", err)
	}
	send("before-reset", "fixture persistent default first")
	old := page(0, 10)
	if err := restart(old); err != nil {
		t.Fatal(err)
	}
	head := page(0, 1)
	if head.ID != old.ID || head.HistoryDefaultSourceID == old.HistoryDefaultSourceID || !head.HasMore || len(head.Messages) != 1 {
		t.Fatalf("restart lost the main address, history, or new source: %+v", head)
	}
	marker := head.Messages[0]
	if marker.Role != constants.MainConversationContextResetRole || marker.Readable || marker.CreatedAt == 0 {
		t.Fatalf("unexpected timeline marker: %+v", marker)
	}
	if err := restart(old); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("stale confirmation: %v", err)
	}
	if err := restart(head); err != nil {
		t.Fatal(err)
	}
	if again := page(0, 1); *again.HistoryVersion != *head.HistoryVersion || again.HistoryDefaultSourceID != head.HistoryDefaultSourceID {
		t.Fatalf("repeated restart changed the empty segment: %+v", again)
	}
	staleID := mainconversation.UserMessageID(head.ID, "prepared-before-reset")
	_, _, err := queue.Enqueue(ctx, models.MainConversationInput{
		ConversationID: head.ID, WorkChatID: old.HistoryDefaultSourceID, PublicMessageID: staleID, ExecutionID: staleID,
		RequestHash: "stale-input", Input: workinput.Input{SubmissionID: "prepared-before-reset", Content: "prepared on the retired source"},
	}, nil)
	if !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("input prepared before restart entered the retired source: %v", err)
	}
	previous := page(head.NextBeforeSequence, 10)
	if len(previous.Messages) != 2 || previous.Messages[0].ID != old.Messages[0].ID || previous.Messages[1].ID != old.Messages[1].ID ||
		previous.Messages[1].SourceChatID != old.HistoryDefaultSourceID {
		t.Fatalf("previous messages lost their identities or source: %+v", previous)
	}
	history, err := global.MainConversationService.RouterContext(ctx, old.ID, 0, models.MainConversationMessage{}, false)
	if err != nil || len(history.Messages) != 0 || history.Pending.QuestionID != "" {
		t.Fatalf("fresh context includes previous history: %+v %v", history, err)
	}
	send("after-reset", "fixture persistent default second")
	latest := page(0, 10)
	if len(latest.Messages) != 5 || latest.Messages[2].ID != marker.ID || latest.Messages[3].SourceChatID != head.HistoryDefaultSourceID ||
		latest.Messages[4].SourceChatID != head.HistoryDefaultSourceID || latest.Messages[4].Content != "Default session changed." {
		t.Fatalf("next turn did not use a fresh session below the divider: %+v", latest)
	}
}

func TestMainConversationRoutesRepliesAndDispatchesThroughCapability(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := func(body MainConversationInput) (string, MainConversationTimelineMessage) {
		t.Helper()
		res, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: body}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		accepted := res.(MainConversationAcceptance)
		id := accepted.Message.ID
		if accepted.QueuedInput != nil {
			id = accepted.QueuedInput.ID
		}
		var reply MainConversationTimelineMessage
		anchors := map[string]bool{id: true}
		waitMainQueueFixture(t, ctx, func() bool {
			raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
			if err != nil {
				t.Fatal(err)
			}
			for _, message := range raw.(MainConversationResponse).Messages {
				if message.Role == models.MainConversationAssignmentRole && message.ReplyToMessageID == id {
					anchors[message.ID] = true
				}
				if message.Role == "assistant" && !message.ProgressOnly &&
					(anchors[message.ReplyToMessageID] || anchors[message.SourceExecutionID]) {
					reply = message
					return true
				}
			}
			return false
		})
		return id, reply
	}
	_, first := send(MainConversationInput{SubmissionID: "front-first", Content: "fixture 日本語の挨拶"})
	_, second := send(MainConversationInput{SubmissionID: "front-second", Content: "fixture 別件は作らないで"})
	if first.Content != "こんにちは。" || second.Content != "引き続き同じ会話です。" ||
		first.SourceChatID == "" || second.SourceChatID != first.SourceChatID {
		t.Fatalf("ordinary answers must share the partner's default Chat: %+v %+v", first, second)
	}
	work, err := global.MainConversationService.Source(ctx, "waker", partner, first.SourceChatID)
	if err != nil || work.ScopeKey != mainconversation.DefaultWorkScope {
		t.Fatalf("ordinary answers were not routed to a fixed default Chat: %+v %v", work, err)
	}
	_, negated := send(MainConversationInput{SubmissionID: "front-negated", Content: "fixture 别另开一个任务"})
	if negated.Content != "不新开任务。" || negated.SourceChatID != first.SourceChatID {
		t.Fatalf("negation resembling an old dispatch keyword opened work: %+v", negated)
	}
	for _, sample := range []MainConversationInput{
		{SubmissionID: "english", Content: "Collect fixture evidence."},
		{SubmissionID: "chinese", Content: "请收集样例证据。"},
		{SubmissionID: "japanese", Content: "サンプルの資料を集めてください。"},
	} {
		id, report := send(sample)
		if report.SourceChatID == "" {
			t.Fatalf("%s did not have a work source: %+v", sample.SubmissionID, report)
		}
		if sameID, replay := send(sample); sameID != id || replay.ID != report.ID {
			t.Fatalf("%s was not resumed from the same submission: %+v", sample.SubmissionID, replay)
		}
		work, err := global.MainConversationService.Source(ctx, "waker", partner, report.SourceChatID)
		if err != nil || report.ReplyToMessageID == id ||
			mainconversation.RoutedWorkTicketID(work.ScopeKey) != report.ReplyToMessageID {
			t.Fatalf("work source not isolated to submission %s: %+v, %v", id, work, err)
		}
		_, continuation := send(MainConversationInput{
			SubmissionID: sample.SubmissionID + "-follow", Content: "More fixture evidence.", ReplyToMessageID: report.ID,
		})
		if continuation.SourceChatID != report.SourceChatID {
			t.Fatalf("quoted work was not continued in the same source: %+v", continuation)
		}
	}
}

func TestLegacyWorkSourceFollowUpStaysInOrdinaryHistory(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	gate := filepath.Join(root, "release-private-source")
	t.Setenv(queueFixtureGate, gate)
	replyProbe := filepath.Join(root, "source-reply-result")
	t.Setenv("NEUX_MAIN_SOURCE_REPLY_RESULT", replyProbe)
	t.Cleanup(func() { _ = os.WriteFile(gate, nil, 0600) })
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	// Seed an unticketed legacy source through the old direct admission boundary.
	legacy := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: MainConversationInput{SubmissionID: "initial", Content: "Hello there."}}
	initial, err := legacy.send(ctx, request, nil)
	if err != nil {
		t.Fatal(err)
	}
	op := GetMainConversation{SubjectType: "waker", SubjectID: partner}
	snapshot := func() MainConversationResponse {
		t.Helper()
		out, err := op.Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return out.(MainConversationResponse)
	}
	var source, sourceReply string
	waitMainQueueFixture(t, ctx, func() bool {
		for _, row := range snapshot().Messages {
			if row.Role == "assistant" && row.ReplyToMessageID == initial.Message.ID {
				source, sourceReply = row.SourceChatID, row.ID
			}
		}
		return source != ""
	})
	// Hold the same Chat in a turn so the source-only input remains durably queued.
	_, err = (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
		Body: MainConversationInput{SubmissionID: "gate", Content: queueFixtureGatedWork, ReplyToMessageID: sourceReply}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		row, err := global.ChatService.ReadSubmission(ctx, source, "gate")
		return err == nil && row != nil && global.ExecutionService.IsExecutionActive(source, row.ID)
	})
	follow := SendMainConversationSourceMessage{SubjectType: "waker", SubjectID: partner, WorkChatID: source,
		Body: chats.SendMessageRequest{SubmissionID: "private", MessageRequest: chats.MessageRequest{Text: "A question inside the opened Chat.", RuntimeID: "codex", PermissionLevel: constants.PermissionLevelAuto}}}
	accepted, err := follow.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	pending := accepted.(MainConversationSourceAcceptance).QueuedInput
	if pending == nil || !pending.PrivateSource || pending.FromMain {
		t.Fatalf("private input receipt = %+v", accepted)
	}
	for _, row := range snapshot().PendingInputs {
		if row.ID == pending.ID {
			t.Fatalf("private input leaked into the main queue: %+v", row)
		}
	}
	history, err := (&GetMainConversationSource{SubjectType: "waker", SubjectID: partner, WorkChatID: source}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	sourcePending := history.(MainConversationSourceResponse).PendingInputs
	if len(sourcePending) != 1 || sourcePending[0].ID != pending.ID {
		t.Fatalf("private source pending inputs = %+v", sourcePending)
	}
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		row, err := global.ChatService.ReadSubmission(ctx, source, follow.Body.SubmissionID)
		return err == nil && row != nil && row.Status == constants.ExecutionStatusCompleted
	})
	history, err = (&GetMainConversationSource{SubjectType: "waker", SubjectID: partner, WorkChatID: source}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	full := history.(MainConversationSourceResponse)
	var foundFollow bool
	for _, message := range full.Resources {
		if message.ID == pending.SourceMessageID && message.Role == constants.MessageRoleUser {
			foundFollow = true
			if message.MainConversationTriggerID != "" {
				t.Fatalf("source-only continuation became a main input: %+v", message)
			}
		}
	}
	if !foundFollow {
		t.Fatal("source-only continuation is missing from its original work history")
	}
	if rows := snapshot().Messages; len(rows) != 4 {
		t.Fatalf("source-only turn entered the main timeline: %+v", rows)
	}

	follow.Body.SubmissionID, follow.Body.Text = "source-reply", "fixture source conversation reply"
	accepted, err = follow.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	queued := accepted.(MainConversationSourceAcceptance).QueuedInput
	if queued == nil || !queued.PrivateSource {
		t.Fatalf("source reply input must still be private: %+v", accepted)
	}
	var reply *models.Execution
	waitMainQueueFixture(t, ctx, func() bool {
		row, err := global.ChatService.ReadSubmission(ctx, source, follow.Body.SubmissionID)
		if err == nil && row != nil && row.Status != constants.ExecutionStatusRunning && row.Status != constants.ExecutionStatusPending {
			reply = row
		}
		return reply != nil
	})
	if reply.Status != constants.ExecutionStatusCompleted {
		probe, _ := os.ReadFile(replyProbe)
		t.Fatalf("source reply could not use the main conversation's publishing tool: %s (%s)", probe, reply.Status)
	}
	rows := snapshot().Messages
	if len(rows) != 5 || rows[4].Content != "Talk soon from the fixture." ||
		rows[4].Role != "assistant" || rows[4].SourceChatID != source ||
		rows[4].SourceExecutionID != reply.ID || rows[4].ReplyToMessageID != "" {
		t.Fatalf("expected only the selected reply to reach main: %+v", rows)
	}
}
