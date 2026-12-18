package mainconversation

import (
	"context"
	"errors"
	"sync"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func TestScopedPublishingAndReplay(t *testing.T) {
	service, wakers, _, _, _ := newTestService(t)
	ctx := context.Background()
	for _, id := range []string{"p", "q"} {
		if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	first, err := service.Ensure(ctx, "waker", "p")
	if err != nil {
		t.Fatal(err)
	}
	again, err := service.Ensure(ctx, "waker", "p")
	if err != nil || again.ID != first.ID {
		t.Fatalf("main: %#v %v", again, err)
	}
	a, err := service.ReserveWork(ctx, "waker", "p", "p", "project A")
	if err != nil {
		t.Fatal(err)
	}
	same, err := service.ReserveWork(ctx, "waker", "p", "p", "project A")
	if err != nil || same.WorkChatID != a.WorkChatID {
		t.Fatalf("same scope: %#v %v", same, err)
	}
	b, err := service.ReserveWork(ctx, "waker", "p", "p", "project B")
	if err != nil || b.WorkChatID == a.WorkChatID {
		t.Fatalf("new scope: %#v %v", b, err)
	}
	if _, err = service.Source(ctx, "waker", "q", a.WorkChatID); err == nil {
		t.Fatal("other partner opened source")
	}
	u, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: a.ConversationID, WorkChatID: a.WorkChatID,
		Input: workinput.Input{SubmissionID: "request"}, PublicContent: "hello",
		RequestedDirectory: "/chosen",
	}, func(context.Context) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	refetched, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: a.ConversationID, WorkChatID: a.WorkChatID,
		Input: workinput.Input{SubmissionID: "request"}, PublicContent: "hello",
		RequestedDirectory: "/chosen",
	}, func(context.Context) error { return nil })
	if err != nil || refetched.ID != u.ID || refetched.RequestedDirectory != "/chosen" {
		t.Fatalf("original directory receipt: %#v %v", refetched, err)
	}
	if _, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: a.ConversationID, WorkChatID: a.WorkChatID,
		Input: workinput.Input{SubmissionID: "request"}, PublicContent: "hello",
		RequestedDirectory: "/other",
	}, func(context.Context) error { return nil }); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("changed user directory selection: %v", err)
	}
	if _, err = service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: b.ConversationID, WorkChatID: b.WorkChatID,
		Input: workinput.Input{SubmissionID: "request"}, PublicContent: "hello",
		RequestedDirectory: "/chosen",
	}, func(context.Context) error { return nil }); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("conflicting user replay: %v", err)
	}
	if _, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: a.ConversationID, WorkChatID: a.WorkChatID,
		Input: workinput.Input{SubmissionID: "request"}, PublicContent: "hello", PublicReplyID: "missing",
		RequestedDirectory: "/chosen",
	}, func(context.Context) error { return nil }); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("conflicting replay checked mutable target: %v", err)
	}
	if _, _, err := service.PublishWithReceipt(ctx, b.WorkChatID, "exec", "cross-project", "other", u.ID); !errors.Is(err, status_error.ChatReplyTargetUnavailable) {
		t.Fatalf("cross-project reference: %v", err)
	}
	p, _, err := service.PublishWithReceipt(ctx, a.WorkChatID, "exec", "call", "first", u.ID)
	if err != nil {
		t.Fatal(err)
	}
	replay, _, err := service.PublishWithReceipt(ctx, a.WorkChatID, "exec", "call", "first", u.ID)
	if err != nil || p.ID != replay.ID {
		t.Fatalf("replayed: %#v %v", replay, err)
	}
	if _, _, err = service.PublishWithReceipt(ctx, a.WorkChatID, "exec", "call", "different", u.ID); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("conflicting tool replay: %v", err)
	}
	p2, _, err := service.PublishWithReceipt(ctx, a.WorkChatID, "exec", "call2", "second", u.ID)
	if err != nil {
		t.Fatal(err)
	}
	recent, more, err := service.Messages(ctx, first.ID, 0, 2)
	if err != nil || !more || len(recent) != 2 || recent[0].ID != p.ID || recent[1].ID != p2.ID {
		t.Fatalf("page: %#v %t %v", recent, more, err)
	}
	older, more, err := service.Messages(ctx, first.ID, recent[0].Sequence, 2)
	if err != nil || more || len(older) != 1 || older[0].ID != u.ID {
		t.Fatalf("older: %#v %t %v", older, more, err)
	}
	if err = wakers.Delete(ctx, "p"); err != nil {
		t.Fatal(err)
	}
	if _, _, err = service.PublishWithReceipt(ctx, a.WorkChatID, "exec", "late", "late", u.ID); err == nil {
		t.Fatal("deleted subject accepted late publication")
	}
}

func TestQuotedPublicationUsesVisibleTimelineAtFirstCommit(t *testing.T) {
	ctx := t.Context()
	service, wakers, _, _, hub := newTestService(t)
	if err := wakers.Create(ctx, models.Waker{ID: "p", Name: "P"}); err != nil {
		t.Fatal(err)
	}
	work, err := service.ReserveWork(ctx, "waker", "p", "p", "project")
	if err != nil {
		t.Fatal(err)
	}
	admit := func(key, replyID string) models.MainConversationMessage {
		t.Helper()
		row, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
			ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: key,
			Input: workinput.Input{SubmissionID: key}, PublicContent: key, PublicReplyID: replyID,
		}, func(context.Context) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		return row
	}
	assignment := admit("assignment", "")
	removed := admit("removed", "")
	if err := service.RemoveMessage(ctx, "waker", "p", removed.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: "pending",
		Input: workinput.Input{SubmissionID: "pending"}, PublicContent: "pending",
	}, func(context.Context) error {
		return status_error.ChatLogError
	}); !errors.Is(err, status_error.ChatLogError) {
		t.Fatal(err)
	}
	post := func(key, content string) (models.MainConversationMessage, bool) {
		t.Helper()
		row, replay, err := service.PublishToolMessage(ctx, work.Turn(models.MainConversation{ID: work.ConversationID, SubjectType: "waker", SubjectID: "p"}, "assignment", assignment.ID), capability.Request{RequestID: key, Params: map[string]any{"content": content, "quoteReply": true}}, false)
		if err != nil || row.ReplyToMessageID != assignment.ID {
			t.Fatalf("publication lost its assigned input: %+v, %t, %v", row, replay, err)
		}
		return row, replay
	}
	first, replay := post("first", "Adjacent answer")
	if replay || first.QuoteReply {
		t.Fatalf("removed and pending messages do not make a quote useful: %+v", first)
	}
	second, replay := post("second", "Later finding")
	if replay || !second.QuoteReply {
		t.Fatalf("an intervening visible reply should make the requested quote visible: %+v", second)
	}
	userReply := admit("follow-up", second.ID)
	if userReply.ReplyToMessageID != second.ID {
		t.Fatalf("the adjacent user reply lost its explicit target: %+v", userReply)
	}
	for _, row := range []models.MainConversationMessage{first, second, userReply} {
		if err := service.RemoveMessage(ctx, "waker", "p", row.ID); err != nil {
			t.Fatal(err)
		}
	}
	sub := hub.Subscribe("main-conversations", events.Resource{Kind: "waker", ID: "p"})
	defer sub.Close()
	if row, replay := post("second", "Later finding"); !replay || row.ID != second.ID || !row.QuoteReply {
		t.Fatalf("replay recomputed a previously visible quote: %+v", row)
	}
	assertNoReplayEvent := func() {
		t.Helper()
		select {
		case event := <-sub.Events:
			t.Fatalf("retry emitted a second public event: %+v", event)
		default:
		}
	}
	assertNoReplayEvent()
	admit("intervening", "")
	select {
	case <-sub.Events:
	default:
		t.Fatal("new input did not emit a public event")
	}
	if row, replay := post("first", "Adjacent answer"); !replay || row.ID != first.ID || row.QuoteReply {
		t.Fatalf("replay recomputed a previously suppressed quote: %+v", row)
	}
	if _, _, err := service.PublishWithReceipt(ctx, work.WorkChatID, "assignment", "first", first.Content, assignment.ID); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("changing the original quote request should conflict: %v", err)
	}
	assertNoReplayEvent()
}

func TestDeletedOriginReportReplayChecksOriginalWorkIdentity(t *testing.T) {
	ctx := t.Context()
	service, wakers, _, _, _ := newTestService(t)
	if err := wakers.Create(ctx, models.Waker{ID: "partner", Name: "Partner"}); err != nil {
		t.Fatal(err)
	}
	origin := models.MainConversationOriginalWork{ChatID: "original", TicketID: "ticket", Title: "Original chat"}
	ticket := models.WorkTicket{ID: origin.TicketID, OriginKind: constants.WorkTicketOriginChat, OriginID: origin.ChatID, OwnerWakerID: "partner"}
	report := models.WorkTicketReport{ID: "stable-report", TicketID: ticket.ID, Content: "Result"}
	first, err := service.PublishDeletedOriginReport(ctx, "partner", ticket, report, origin)
	if err != nil {
		t.Fatal(err)
	}
	replayed, err := service.PublishDeletedOriginReport(ctx, "partner", ticket, report, origin)
	if err != nil || replayed.ID != first.ID || replayed.Sequence != first.Sequence {
		t.Fatalf("same original work changed the report: %+v %v", replayed, err)
	}
	origin.ChatID = "different-chat"
	ticket.OriginID = origin.ChatID
	if _, err := service.PublishDeletedOriginReport(ctx, "partner", ticket, report, origin); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("same report key accepted a different origin: %v", err)
	}
}

func TestMainReportReusesOnlyPublicationFromTheSameExecution(t *testing.T) {
	ctx := t.Context()
	service, wakers, _, _, _ := newTestService(t)
	if err := wakers.Create(ctx, models.Waker{ID: "partner", Name: "Partner"}); err != nil {
		t.Fatal(err)
	}
	work, err := service.ReserveWork(ctx, "waker", "partner", "partner", "source")
	if err != nil {
		t.Fatal(err)
	}
	posted, _, err := service.PublishWithReceipt(ctx, work.WorkChatID, "first-execution", "post", "Verified result.", "")
	if err != nil {
		t.Fatal(err)
	}
	ticket := models.WorkTicket{OriginKind: constants.WorkTicketOriginMain, OriginID: work.ConversationID, OwnerKind: "waker",
		OwnerID: "partner", OwnerWakerID: "partner", WorkChatID: work.WorkChatID, CurrentExecutionID: "first-execution"}
	first, _, err := service.PublishReportWithReceipt(ctx, ticket, "report", posted.Content, "", false)
	if err != nil || first.ID != posted.ID {
		t.Fatalf("did not retain the published message: was=%+v report=%+v err=%v", posted, first, err)
	}
	ticket.CurrentExecutionID = "second-execution"
	second, _, err := service.PublishReportWithReceipt(ctx, ticket, "report", posted.Content, "", false)
	if err != nil || second.ID == posted.ID || second.SourceExecutionID != "second-execution" {
		t.Fatalf("report reused another execution's message: %+v, %v", second, err)
	}
}

func TestTransferredReportUsesCurrentDefaultInput(t *testing.T) {
	ctx := t.Context()
	service, wakers, _, _, _ := newTestService(t)
	for _, id := range []string{"requester", "receiver"} {
		if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	origin, err := service.Ensure(ctx, "waker", "requester")
	if err != nil {
		t.Fatal(err)
	}
	oldWork, err := service.ReserveWork(ctx, "waker", "requester", "requester", "original")
	if err != nil {
		t.Fatal(err)
	}
	root, err := service.AdmitUser(ctx, "waker", "requester", models.MainConversationInput{
		ConversationID: oldWork.ConversationID, WorkChatID: oldWork.WorkChatID, ExecutionID: "original-turn",
		Input: workinput.Input{SubmissionID: "original"}, PublicContent: "检查结果",
	}, func(context.Context) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	work, err := service.ReserveWork(ctx, "waker", "receiver", "receiver", "transferred")
	if err != nil {
		t.Fatal(err)
	}
	ticket := models.WorkTicket{ID: root.ID, Transferred: true, OriginKind: constants.WorkTicketOriginMain, OriginID: origin.ID,
		OwnerKind: "waker", OwnerID: "receiver", OwnerWakerID: "receiver", WorkChatID: work.WorkChatID, CurrentExecutionID: "continued"}
	input, err := service.AdmitTransferredUser(ctx, origin, ticket, models.MainConversationInput{
		ConversationID: origin.ID, WorkChatID: work.WorkChatID, ExecutionID: "continued", DefaultConversation: true,
		Input: workinput.Input{SubmissionID: "continue"}, PublicContent: "补充今日数据", PublicReplyID: root.ID,
	}, func(context.Context) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	for index := range 2 {
		message, replay, err := service.PublishReportWithReceipt(ctx, ticket, "report", "数据已补充", input.ID, false)
		if err != nil || replay != (index == 1) || message.ReplyToMessageID != input.ID || !message.DefaultConversation {
			t.Fatalf("expected one actual reply to the current input: %+v, replay=%t, error=%v", message, replay, err)
		}
	}
	public, _, err := service.Messages(ctx, origin.ID, 0, 10)
	if err != nil || len(public) != 2 || public[1].ID != "report" {
		t.Fatalf("public view should keep the report and hide the private input: %+v, %v", public, err)
	}
	private, _, err := service.Messages(ctx, origin.ID, 0, 10, true)
	if err != nil || len(private) != 2 || private[0].ID != input.ID || private[1].ID != "report" {
		t.Fatalf("default view lost its input or reply: %+v, %v", private, err)
	}
}

func TestConcurrentMainAndCommittedChanges(t *testing.T) {
	service, wakers, _, _, hub := newTestService(t)
	ctx := context.Background()
	if err := wakers.Create(ctx, models.Waker{ID: "p", Name: "P"}); err != nil {
		t.Fatal(err)
	}
	w, err := service.ReserveWork(ctx, "waker", "p", "p", "managed")
	if err != nil {
		t.Fatal(err)
	}
	eventsSub := hub.Subscribe("main-conversations", events.Resource{Kind: "waker", ID: "p"})
	defer eventsSub.Close()
	if err = service.tx.Transaction(ctx, func(tx context.Context) error {
		if _, err := service.AdmitUser(tx, "waker", "p", models.MainConversationInput{
			ConversationID: w.ConversationID, WorkChatID: w.WorkChatID,
			Input: workinput.Input{SubmissionID: "rolled"}, PublicContent: "rollback",
		}, func(context.Context) error { return nil }); err != nil {
			return err
		}
		select {
		case <-eventsSub.Events:
			t.Error("notified before commit")
		default:
		}
		return status_error.BadRequest
	}); !errors.Is(err, status_error.BadRequest) {
		t.Fatalf("rollback: %v", err)
	}
	user, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: w.ConversationID, WorkChatID: w.WorkChatID,
		Input: workinput.Input{SubmissionID: "send"}, PublicContent: "ok",
	}, func(context.Context) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	if user.ID != UserMessageID(w.ConversationID, "send") || user.Sequence != 1 {
		t.Fatalf("user identity %#v", user)
	}
	repeated, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: w.ConversationID, WorkChatID: w.WorkChatID,
		Input: workinput.Input{SubmissionID: "send"}, PublicContent: "ok",
	}, func(context.Context) error { return nil })
	if err != nil || repeated.ID != user.ID {
		t.Fatalf("replay: %#v %v", repeated, err)
	}
	select {
	case e := <-eventsSub.Events:
		if e.Type != "main-conversations.changed" {
			t.Fatalf("event %#v", e)
		}
	default:
		t.Fatal("no committed notification")
	}
	select {
	case <-eventsSub.Events:
		t.Fatal("notified twice")
	default:
	}
	var group sync.WaitGroup
	start := make(chan struct{})
	receipts := make([]models.MainConversationMessage, 2)
	replays := make([]bool, 2)
	for i := range receipts {
		group.Add(1)
		go func() {
			defer group.Done()
			<-start
			var err error
			receipts[i], replays[i], err = service.PublishWithReceipt(ctx, w.WorkChatID, "execution", "call", "ready", user.ID)
			if err != nil {
				t.Errorf("concurrent post: %v", err)
			}
		}()
	}
	close(start)
	group.Wait()
	if replays[0] == replays[1] || receipts[0].ID == "" || receipts[0].ID != receipts[1].ID {
		t.Fatalf("duplicate receipt: %v %v", receipts, replays)
	}
	receipt, found, err := service.Published(ctx, w.Turn(models.MainConversation{ID: w.ConversationID, SubjectType: "waker", SubjectID: "p"}, "execution", user.ID), "call")
	if err != nil || !found || receipt.ID != receipts[0].ID {
		t.Fatalf("recover original receipt: %#v %t %v", receipt, found, err)
	}
}

// interruptedAdmissionStore 模拟来源日志已接纳后公开确认写入中断。
type interruptedAdmissionStore struct {
	// MainConversationStore 提供同一真实 SQLite 仓储。
	controllers.MainConversationStore
}

func (s interruptedAdmissionStore) ConfirmUserAdmission(context.Context, models.MainConversationMessage, string, string) (models.MainConversationMessage, error) {
	return models.MainConversationMessage{}, status_error.DatabaseError
}

func TestRecoverUserAdmissionsRequiresAnExactDurableReceipt(t *testing.T) {
	service, wakers, _, chats, hub := newTestService(t)
	ctx := t.Context()
	if err := wakers.Create(ctx, models.Waker{ID: "p", Name: "P"}); err != nil {
		t.Fatal(err)
	}
	work, err := service.ReserveWork(ctx, "waker", "p", "p", "project")
	if err != nil {
		t.Fatal(err)
	}
	sub := hub.Subscribe("main-conversations", events.Resource{Kind: "waker", ID: "p"})
	defer sub.Close()
	originalStore := service.store
	service.store = interruptedAdmissionStore{originalStore}
	row, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: "first",
		Input: workinput.Input{SubmissionID: "accepted"}, PublicContent: "keep once",
	}, func(context.Context) error { return nil })
	if err != nil || !row.AdmissionPending {
		t.Fatalf("the durable work must remain accepted while publication is pending: %+v %v", row, err)
	}
	_, err = service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: "second",
		Input: workinput.Input{SubmissionID: "rejected"}, PublicContent: "retry later",
	}, func(context.Context) error {
		return status_error.ChatLogError
	})
	if !errors.Is(err, status_error.ChatLogError) {
		t.Fatal(err)
	}
	select {
	case <-sub.Events:
		t.Fatal("a reservation produced a public event")
	default:
	}
	service.store = originalStore
	later, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: "third",
		Input: workinput.Input{SubmissionID: "later"}, PublicContent: "published earlier",
	}, func(context.Context) error { return nil })
	if err != nil {
		t.Fatal(err)
	}
	read := func(_ context.Context, chatID, submissionID string) (*models.Execution, error) {
		if chatID != work.WorkChatID || submissionID != "accepted" {
			return nil, nil
		}
		return &models.Execution{ID: "first", ChatID: chatID, SubmissionID: submissionID}, nil
	}
	if err := chats.Create(ctx, models.Chat{ID: work.WorkChatID, WakerID: "p", HiddenFromWakerHistory: true, ActiveExecutionID: "first"}); err != nil {
		t.Fatal(err)
	}
	if err := service.RecoverUserAdmissions(ctx, work.ConversationID, read); err != nil {
		t.Fatal(err)
	}
	if repaired, err := service.Message(ctx, work.ConversationID, row.ID); err != nil || repaired.AdmissionPending {
		t.Fatalf("opening the active conversation must repair the admitted input: %+v %v", repaired, err)
	}
	for range 2 {
		if err := service.RecoverUserAdmissions(ctx, "", read); err != nil {
			t.Fatal(err)
		}
	}
	rows, more, err := service.Messages(ctx, work.ConversationID, 0, 1)
	if err != nil || !more || len(rows) != 1 || rows[0].ID != row.ID || rows[0].Sequence <= later.Sequence {
		t.Fatalf("recovery must publish the old identity at the current head: %+v %v %v", rows, more, err)
	}
	rows, more, err = service.Messages(ctx, work.ConversationID, rows[0].Sequence, 1)
	if err != nil || more || len(rows) != 1 || rows[0].ID != later.ID {
		t.Fatalf("unaccepted input affected the visible page: %+v %v %v", rows, more, err)
	}
}

func TestOriginalExecutionPublicationConfirmsPendingInputFirst(t *testing.T) {
	service, wakers, _, _, _ := newTestService(t)
	ctx := t.Context()
	if err := wakers.Create(ctx, models.Waker{ID: "p", Name: "P"}); err != nil {
		t.Fatal(err)
	}
	work, err := service.ReserveWork(ctx, "waker", "p", "p", "project")
	if err != nil {
		t.Fatal(err)
	}
	originalStore := service.store
	service.store = interruptedAdmissionStore{originalStore}
	input, err := service.AdmitUser(ctx, "waker", "p", models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: "original",
		Input: workinput.Input{SubmissionID: "submission"}, PublicContent: "first",
	}, func(context.Context) error { return nil })
	if err != nil || !input.AdmissionPending {
		t.Fatalf("expected a pending public projection: %+v %v", input, err)
	}
	service.store = originalStore
	if _, _, err := service.PublishWithReceipt(ctx, work.WorkChatID, "another", "call", "wrong turn", input.ID); !errors.Is(err, status_error.ChatReplyTargetUnavailable) {
		t.Fatalf("another execution confirmed the pending input: %v", err)
	}
	post, _, err := service.PublishWithReceipt(ctx, work.WorkChatID, "original", "call", "answer", input.ID)
	if err != nil {
		t.Fatal(err)
	}
	rows, more, err := service.Messages(ctx, work.ConversationID, 0, 10)
	if err != nil || more || len(rows) != 2 || rows[0].ID != input.ID || rows[0].AdmissionPending || rows[1].ID != post.ID {
		t.Fatalf("public input and answer must appear in order: %+v %v %v", rows, more, err)
	}
}
