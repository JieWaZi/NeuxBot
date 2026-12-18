package controllers

import (
	"context"
	"fmt"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

func TestMainInputDispatchCapacityAcrossQueueAndWorkTickets(t *testing.T) {
	ctx := t.Context()
	db := newTestDB(t)
	store := NewMainConversationInputController(db)
	const conversationID = "capacity-conversation"
	var published atomic.Int32
	publish := func(context.Context, models.MainConversationInput) error {
		published.Add(1)
		return nil
	}
	newInput := func(id, targetTicket string) models.MainConversationInput {
		work := models.MainConversationWork{WorkChatID: id, ConversationID: conversationID, WakerID: "partner", ScopeKey: id}
		if targetTicket != "" {
			work.WorkChatID, work.ScopeKey = targetTicket, targetTicket
		}
		if err := db.Create(&work).Error; err != nil {
			t.Fatal(err)
		}
		return models.MainConversationInput{
			ConversationID: conversationID, WorkChatID: work.WorkChatID, PublicMessageID: id, ExecutionID: id,
			StartWork: targetTicket == "", TicketReplyID: targetTicket, RequestHash: id,
			Input: workinput.Input{SubmissionID: id}, RoutedSource: &models.MainConversationRoutedSource{DispatchOriginID: "origin"},
		}
	}
	// 已发出结案回件的 Worker 在实际回合结束前仍占一个并发位置。
	active := models.WorkTicket{ID: "reported", OriginKind: constants.WorkTicketOriginMain, OriginID: conversationID,
		WorkChatID: "reported", CurrentExecutionID: "running", Status: constants.WorkTicketStatusCompleted}
	if err := db.Create(&active).Error; err != nil {
		t.Fatal(err)
	}
	now := time.Now().UnixMilli()
	if err := db.Create(&models.WorkTicketInput{ExecutionID: active.CurrentExecutionID, TicketID: active.ID,
		OriginID: conversationID, OriginKind: constants.WorkTicketOriginMain, ConfirmedAt: &now}).Error; err != nil {
		t.Fatal(err)
	}
	var first models.MainConversationInput
	for i := range constants.MainConversationDispatchLimit - 1 {
		row, _, err := store.InsertWithPublication(ctx, newInput(fmt.Sprintf("queued-%d", i), ""), publish)
		if err != nil {
			t.Fatal(err)
		}
		if i == 0 {
			first = row
		}
	}
	tooMany := newInput("new-at-capacity", "")
	if _, _, err := store.InsertWithPublication(ctx, tooMany, publish); !util.HasStatusCode(err, status_error.MainConversationDispatchLimitReached) {
		t.Fatalf("new work above capacity got %v", err)
	}
	if _, found, err := store.Get(ctx, conversationID, tooMany.PublicMessageID); err != nil || found {
		t.Fatalf("denied dispatch left a durable receipt: %v, %v", found, err)
	}
	if replay, replayed, err := store.InsertWithPublication(ctx, first, publish); err != nil || !replayed || replay.Sequence != first.Sequence || published.Load() != constants.MainConversationDispatchLimit-1 {
		t.Fatalf("at-capacity replay produced another publication: %+v, %v, count %d", replay, err, published.Load())
	}
	continuation := newInput("continue-at-capacity", active.ID)
	continued, _, err := store.InsertWithPublication(ctx, continuation, publish)
	if err != nil {
		t.Fatalf("a continuation should share the occupied ticket: %v", err)
	}
	if ok, err := store.Settle(ctx, continued, constants.MainConversationInputFailed, "fixture-end"); err != nil || !ok {
		t.Fatalf("settle pending continuation: %v, %v", ok, err)
	}
	if err := db.Model(&models.WorkTicketInput{}).Where("execution_id = ?", active.CurrentExecutionID).Update("finished_at", now).Error; err != nil {
		t.Fatal(err)
	}
	start := make(chan struct{})
	results := make(chan error, 2)
	for _, row := range []models.MainConversationInput{tooMany, newInput("competing-dispatch", "")} {
		go func() {
			<-start
			_, _, err := NewMainConversationInputController(db).InsertWithPublication(ctx, row, publish)
			results <- err
		}()
	}
	close(start)
	accepted, rejected := 0, 0
	for range 2 {
		switch err := <-results; {
		case err == nil:
			accepted++
		case util.HasStatusCode(err, status_error.MainConversationDispatchLimitReached):
			rejected++
		default:
			t.Fatalf("unexpected competing dispatch failure: %v", err)
		}
	}
	if accepted != 1 || rejected != 1 || published.Load() != constants.MainConversationDispatchLimit+1 {
		t.Fatalf("capacity was not transactional: accepted %d, rejected %d, publications %d", accepted, rejected, published.Load())
	}
}

func TestMainInputCapacityIgnoresOrdinaryQuotesAndDeduplicatesReports(t *testing.T) {
	ctx := t.Context()
	db := newTestDB(t)
	store := NewMainConversationInputController(db)
	const conversationID = "quote-capacity"
	add := func(id, source, quote string, start, dispatched bool) error {
		t.Helper()
		row := models.MainConversationInput{
			ConversationID: conversationID, WorkChatID: source, PublicMessageID: id, ExecutionID: id,
			StartWork: start, TicketReplyID: quote, RequestHash: id, Input: workinput.Input{SubmissionID: id},
		}
		if dispatched {
			row.RoutedSource = &models.MainConversationRoutedSource{DispatchOriginID: "origin"}
		}
		_, err := store.Insert(ctx, row)
		return err
	}
	for _, chat := range []string{"default", "reported", "task", "new"} {
		if err := db.Create(&models.MainConversationWork{
			ConversationID: conversationID, WorkChatID: chat, WakerID: "worker", ScopeKey: chat,
		}).Error; err != nil {
			t.Fatal(err)
		}
	}
	ticket := models.WorkTicket{ID: "ticket", OriginKind: constants.WorkTicketOriginMain, OriginID: conversationID,
		WorkChatID: "reported", Status: constants.WorkTicketStatusCompleted}
	if err := db.Create(&ticket).Error; err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"first-report", "second-report"} {
		if err := db.Create(&models.WorkTicketReport{ID: id, TicketID: ticket.ID, MessageID: id}).Error; err != nil {
			t.Fatal(err)
		}
		if err := add("quote-"+id, "reported", id, false, false); err != nil {
			t.Fatal(err)
		}
	}
	if err := add("quoted-chat", "default", "ordinary-answer", false, false); err != nil {
		t.Fatal(err)
	}
	for i := range constants.MainConversationDispatchLimit - 2 {
		if err := add(fmt.Sprintf("root-%d", i), "task", "", true, true); err != nil {
			t.Fatal(err)
		}
	}
	if err := add("eighth", "new", "", true, true); err != nil {
		t.Fatalf("one root with two report quotes and an ordinary reply should leave the eighth slot free: %v", err)
	}
	if err := add("ninth", "new", "", true, true); !util.HasStatusCode(err, status_error.MainConversationDispatchLimitReached) {
		t.Fatalf("expected a ninth root to be rejected, got %v", err)
	}
	if err := add("continue-at-capacity", "reported", ticket.ID, false, true); err != nil {
		t.Fatalf("a continuation of the quoted ticket already occupies a slot: %v", err)
	}
}

func TestMainDispatchCapacityUsesOpenWorkIndexes(t *testing.T) {
	db := newTestDB(t)
	reserved, running := activeMainDispatches(db, "main")
	for _, test := range []struct {
		// query 是实际占位查询。
		query *gorm.DB
		// column 是查询中定位根工单的列。
		column string
		// index 是应使用的活跃记录索引。
		index string
	}{
		{reserved, "id", "idx_work_ticket_open_origin"},
		{running, "ticket_id", "idx_work_ticket_input_open_origin"},
	} {
		var ids []string
		stmt := test.query.Session(&gorm.Session{DryRun: true}).Distinct(test.column).
			Limit(constants.MainConversationDispatchLimit).Pluck(test.column, &ids).Statement
		var plan []struct {
			// Detail 是 SQLite 输出的索引访问说明。
			Detail string
		}
		if err := db.Raw("EXPLAIN QUERY PLAN "+stmt.SQL.String(), stmt.Vars...).Scan(&plan).Error; err != nil {
			t.Fatal(err)
		}
		found := false
		for _, row := range plan {
			t.Log(row.Detail)
			found = found || (strings.Contains(row.Detail, "SEARCH") && strings.Contains(row.Detail, test.index) &&
				strings.Contains(row.Detail, "origin_kind=? AND origin_id=?"))
		}
		if !found {
			t.Fatalf("query did not seek the open %s set", test.column)
		}
	}
}

func TestMainInputRepositoryLimitsClaimToFIFOHead(t *testing.T) {
	ctx := t.Context()
	db := newTestDB(t)
	store := NewMainConversationInputController(db)
	work := models.MainConversationWork{WorkChatID: "source", ConversationID: "main", WakerID: "worker", ScopeKey: "scope"}
	if err := db.Create(&work).Error; err != nil {
		t.Fatal(err)
	}
	first := insertTestMainInput(t, store, "first", work)
	later := insertTestMainInput(t, store, "later", work)
	if claimed, err := store.Claim(ctx, later.Sequence); err != nil || claimed {
		t.Fatalf("second input took the first seat: %v, %v", claimed, err)
	}
	if claimed, err := store.Claim(ctx, first.Sequence); err != nil || !claimed {
		t.Fatalf("first claim = %v, %v", claimed, err)
	}
	if claimed, err := store.Claim(ctx, first.Sequence); err != nil || claimed {
		t.Fatalf("duplicate claim = %v, %v", claimed, err)
	}
}

func TestMainInputRepositoryDoesNotOvertakeRoutingToItsDefaultSource(t *testing.T) {
	ctx := t.Context()
	db := newTestDB(t)
	store := NewMainConversationInputController(db)
	owner := models.MainConversation{ID: "main", SubjectType: "team", SubjectID: "team"}
	if err := db.Create(&owner).Error; err != nil {
		t.Fatal(err)
	}
	defaultSource := models.MainConversationWork{WorkChatID: "default", ConversationID: owner.ID, WakerID: "partner", ScopeKey: models.MainConversationDefaultScope}
	otherPartner := models.MainConversationWork{WorkChatID: "other", ConversationID: owner.ID, WakerID: "other", ScopeKey: models.MainConversationDefaultScope}
	project := models.MainConversationWork{WorkChatID: "project", ConversationID: owner.ID, WakerID: "partner", ScopeKey: "project"}
	if err := db.Create([]models.MainConversationWork{defaultSource, otherPartner, project}).Error; err != nil {
		t.Fatal(err)
	}
	routing, err := store.Insert(ctx, models.MainConversationInput{
		ConversationID: owner.ID, RouterWakerID: defaultSource.WakerID,
		PublicMessageID: "routing", ExecutionID: "routing", RequestHash: "routing", Input: workinput.Input{SubmissionID: "routing"},
	})
	if err != nil {
		t.Fatal(err)
	}
	late := insertTestMainInput(t, store, "late", defaultSource)
	independent := insertTestMainInput(t, store, "independent", project)
	other := insertTestMainInput(t, store, "other", otherPartner)
	for _, row := range []models.MainConversationInput{independent, other} {
		if claimed, err := store.Claim(ctx, row.Sequence); err != nil || !claimed {
			t.Fatalf("unrelated source %s was made to wait: %v, %v", row.WorkChatID, claimed, err)
		}
	}
	if claimed, err := store.Claim(ctx, late.Sequence); err != nil || claimed {
		t.Fatalf("a default source overtook an older input still routing: %v, %v", claimed, err)
	}
	if settled, err := store.Settle(ctx, routing, constants.MainConversationInputAccepted, ""); err != nil || !settled {
		t.Fatalf("settle original routing: %v, %v", settled, err)
	}
	if claimed, err := store.Claim(ctx, late.Sequence); err != nil || !claimed {
		t.Fatalf("default source not released after routing settled: %v, %v", claimed, err)
	}
}

func TestMainInputRepositoryPublishesAndDeletesByOriginalScope(t *testing.T) {
	ctx := t.Context()
	hub := events.New()
	t.Cleanup(hub.Close)
	db := WithEventPublisher(newTestDB(t), hub)
	owner := models.MainConversation{ID: "main", SubjectType: "waker", SubjectID: "worker"}
	if err := db.Create(&owner).Error; err != nil {
		t.Fatal(err)
	}
	work := models.MainConversationWork{WorkChatID: "source", ConversationID: owner.ID, WakerID: "worker", ScopeKey: "scope"}
	other := models.MainConversationWork{WorkChatID: "other", ConversationID: owner.ID, WakerID: "worker", ScopeKey: "other"}
	if err := db.Create([]models.MainConversationWork{work, other}).Error; err != nil {
		t.Fatal(err)
	}
	store := NewMainConversationInputController(db)
	sub := hub.Subscribe(constants.MainConversationEventTopic, events.Resource{Kind: owner.SubjectType, ID: owner.SubjectID})
	t.Cleanup(sub.Close)
	expectChange := func() {
		t.Helper()
		select {
		case changed := <-sub.Events:
			if changed.Type != constants.MainConversationEventTopic+".changed" {
				t.Fatalf("wrong event %+v", changed)
			}
		case <-time.After(time.Second):
			t.Fatal("missing committed queue invalidation")
		}
	}
	failed := insertTestMainInput(t, store, "old-failure", work)
	expectChange()
	if ok, err := store.Settle(ctx, failed, constants.MainConversationInputFailed, "old-reject"); err != nil || !ok {
		t.Fatalf("settle = %v, %v", ok, err)
	}
	expectChange()
	queued := insertTestMainInput(t, store, "pending", work)
	expectChange()
	sibling := insertTestMainInput(t, store, "other-pending", other)
	expectChange()
	private, err := store.Insert(ctx, models.MainConversationInput{ConversationID: owner.ID, WorkChatID: work.WorkChatID,
		PublicMessageID: "private-failure", ExecutionID: "private-failure", RequestHash: strings.Repeat("b", 64),
		Input: workinput.Input{SubmissionID: "private-failure"}, DefaultConversation: true})
	if err != nil {
		t.Fatal(err)
	}
	expectChange()
	if ok, err := store.Settle(ctx, private, constants.MainConversationInputFailed, "private-reject"); err != nil || !ok {
		t.Fatalf("settle private = %v, %v", ok, err)
	}
	expectChange()
	active, err := store.List(ctx, owner.ID, "", 0, 1, false, false)
	if err != nil || len(active) != 1 || active[0].Sequence != queued.Sequence {
		t.Fatalf("old closed failure hid the active queue: %+v, %v", active, err)
	}
	history, err := store.List(ctx, owner.ID, "", 0, 1, true, false)
	if err != nil || len(history) != 1 || history[0].Sequence != failed.Sequence {
		t.Fatalf("failed receipt history = %+v, %v", history, err)
	}
	privateHistory, err := store.List(ctx, owner.ID, "", 0, 1, true, true)
	if err != nil || len(privateHistory) != 1 || privateHistory[0].Sequence != private.Sequence {
		t.Fatalf("private failure history = %+v, %v", privateHistory, err)
	}
	if err := releaseMainWorkChat(db, work.WorkChatID); err != nil {
		t.Fatal(err)
	}
	if _, found, err := store.Get(ctx, owner.ID, queued.PublicMessageID); err != nil || found {
		t.Fatalf("source deletion retained a receipt: %v, %v", found, err)
	}
	if _, found, err := store.Get(ctx, owner.ID, sibling.PublicMessageID); err != nil || !found {
		t.Fatalf("source deletion touched an unrelated receipt: %v, %v", found, err)
	}
	if err := deleteMainConversation(db, owner.SubjectType, owner.SubjectID); err != nil {
		t.Fatal(err)
	}
	if _, found, err := store.Get(ctx, owner.ID, sibling.PublicMessageID); err != nil || found {
		t.Fatalf("conversation deletion retained a receipt: %v, %v", found, err)
	}
}

func insertTestMainInput(t *testing.T, store *MainConversationInputController, key string, work models.MainConversationWork) models.MainConversationInput {
	t.Helper()
	row := models.MainConversationInput{ConversationID: work.ConversationID, WorkChatID: work.WorkChatID,
		PublicMessageID: key, ExecutionID: key, RequestHash: strings.Repeat("a", 64), Input: workinput.Input{SubmissionID: key}}
	got, err := store.Insert(t.Context(), row)
	if err != nil {
		t.Fatal(err)
	}
	return got
}
