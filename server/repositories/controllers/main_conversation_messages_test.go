package controllers

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestDefaultMessagesKeepRouterExchangeAndExcludeReports(t *testing.T) {
	db := newTestDB(t)
	rows := []models.MainConversationMessage{
		{ID: "input", Sequence: 1, Role: "user", ConversationID: "main"},
		{ID: "clarification", Sequence: 2, Role: "assistant", ConversationID: "main", ReplyToMessageID: "input"},
		{ID: "report", Sequence: 3, Role: "assistant", ConversationID: "main"},
		{ID: "workflow", Sequence: 4, Role: "assistant", ConversationID: "main", ReplyToMessageID: "input", WorkflowRun: &models.MainConversationWorkflowRun{RunID: "run"}},
		{ID: "unrelated", Sequence: 5, Role: "assistant", ConversationID: "another", ReplyToMessageID: "input"},
		{ID: "default", Sequence: 6, Role: "user", ConversationID: "main", DefaultConversation: true, SourceChatID: "default-work"},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	store := NewMainConversationController(db)
	visible, more, err := store.DefaultMessages(t.Context(), "main", 0, 10)
	if err != nil || more {
		t.Fatalf("default conversation page: more=%t err=%v", more, err)
	}
	ids := make([]string, 0, len(visible))
	for _, row := range visible {
		ids = append(ids, row.ID)
	}
	if !slices.Equal(ids, []string{"input", "clarification", "default"}) {
		t.Fatalf("default conversation included unrelated publications: %v", ids)
	}
	latest, err := store.LatestRouterExchange(t.Context(), "main", 0, false)
	if err != nil || latest.ID != "clarification" {
		t.Fatalf("reports interrupted the Router clarification: %+v %v", latest, err)
	}
}

func TestMainConversationMessageWindowUsesCursorIndexes(t *testing.T) {
	db := newTestDB(t)
	const total = 2400
	rows := make([]models.MainConversationMessage, 0, total)
	for i := 1; i <= total; i++ {
		rows = append(rows, models.MainConversationMessage{
			ID: fmt.Sprintf("message-%d", i), Sequence: int64(i), Role: "assistant", ConversationID: "main",
		})
	}
	if err := db.CreateInBatches(rows, 50).Error; err != nil {
		t.Fatal(err)
	}
	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := db.Session(&gorm.Session{Logger: log})
	store := NewMainConversationController(observed)
	tx := NewTransactionController(dbhelper.NewGormTransactionManager(observed))
	var around, after MainConversationMessageWindow
	if err := tx.Transaction(t.Context(), func(ctx context.Context) error {
		var err error
		around, err = store.MessagesAround(ctx, "main", "message-1200", 50, false)
		if err != nil {
			return err
		}
		after, err = store.MessagesAfter(ctx, "main", 1224, 50, false)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	if len(around.Messages) != 50 || around.Messages[25].ID != "message-1200" || !around.HasMore || !around.HasNewer ||
		len(after.Messages) != 50 || after.Messages[0].Sequence != 1225 || !after.HasMore || !after.HasNewer {
		t.Fatal("expected two adjacent bounded windows")
	}
	if len(log.Statements) != 5 {
		t.Fatalf("position and two pages used %d queries, expected 5", len(log.Statements))
	}
	for i, statement := range log.Statements {
		var plan []struct {
			// Detail 是 SQLite 的查询步骤。
			Detail string
		}
		if err := db.Raw("EXPLAIN QUERY PLAN " + statement).Scan(&plan).Error; err != nil {
			t.Fatal(err)
		}
		index := "ux_main_timeline"
		if i == 0 {
			index = "sqlite_autoindex_main_conversation_messages_1"
		}
		if len(plan) != 1 || !strings.HasPrefix(plan[0].Detail, "SEARCH main_conversation_messages ") || !strings.Contains(plan[0].Detail, index) {
			t.Fatalf("query %d expected lookup by %s, got %+v", i, index, plan)
		}
	}
}

func TestWorkPublicationsUseIndexedPageLookups(t *testing.T) {
	db := newTestDB(t)
	const turnCount = 500
	executions := make([]string, 0, turnCount)
	rows := make([]models.MainConversationMessage, 0, 2*turnCount)
	for i := range turnCount {
		execution := fmt.Sprintf("run-%d", i)
		executions = append(executions, execution)
		input := models.MainConversationMessage{ID: execution, Sequence: int64(2*i + 1), Role: "user", ConversationID: "main", SourceChatID: "work"}
		answer := models.MainConversationMessage{ID: "post-" + execution, Sequence: input.Sequence + 1, Role: "assistant", ConversationID: "main", SourceChatID: "work", ReplyToMessageID: execution, Content: "公开正文"}
		if i%2 == 0 {
			input.SourceExecutionID, answer.SourceExecutionID = execution, execution
		}
		rows = append(rows, input, answer)
	}
	if err := db.CreateInBatches(rows, 50).Error; err != nil {
		t.Fatal(err)
	}
	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := db.Session(&gorm.Session{Logger: log})
	store := NewMainConversationController(observed)
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(observed))
	work := models.MainConversationWork{WorkChatID: "work", ConversationID: "main"}
	for _, count := range []int{1, 100} {
		log.Statements = nil
		page := executions[len(executions)-count:]
		var publications []models.MainConversationMessage
		err := transactions.Transaction(t.Context(), func(tx context.Context) error {
			var err error
			publications, err = store.WorkPublications(tx, work, page)
			return err
		})
		if err != nil || len(publications) != count {
			t.Fatalf("%d executions returned %d publications: %v", count, len(publications), err)
		}
		for i, publication := range publications {
			if publication.SourceExecutionID != page[i] || publication.ID != "post-"+page[i] {
				t.Fatalf("wrong publication for execution %s: %+v", page[i], publication)
			}
		}
		if len(log.Statements) != 2 {
			t.Fatalf("%d executions used %d lookups, expected 2", count, len(log.Statements))
		}
		for i, expected := range [][]string{
			{"source_execution_id=?"},
			{"reply_to_message_id=?", "id=?"},
		} {
			var plan []struct {
				// Detail 是 SQLite 返回的查询计划步骤。
				Detail string
			}
			if err := db.Raw("EXPLAIN QUERY PLAN " + log.Statements[i]).Scan(&plan).Error; err != nil {
				t.Fatal(err)
			}
			searches := make(map[string]bool)
			for _, step := range plan {
				if strings.HasPrefix(step.Detail, "SCAN main_conversation_messages") {
					t.Fatalf("%d executions scanned the publication table: %+v", count, plan)
				}
				if strings.HasPrefix(step.Detail, "SEARCH ") {
					for _, predicate := range expected {
						if strings.HasSuffix(step.Detail, "("+predicate+")") {
							searches[predicate] = true
						}
					}
				}
			}
			if len(searches) != len(expected) {
				t.Errorf("%d executions: expected searches by %q, got %+v", count, expected, plan)
			}
		}
	}
}

func TestMainConversationFailureCandidatesUseIndexedPageLookups(t *testing.T) {
	db := newTestDB(t)
	const answerCount, unansweredCount = 950, 50
	var messages []models.MainConversationMessage
	var readable []models.ChatReadableMessage
	for i := range answerCount + unansweredCount {
		user, execution := fmt.Sprintf("user-%d", i), fmt.Sprintf("execution-%d", i)
		input := models.MainConversationMessage{ConversationID: "main", ID: user, Role: "user", Sequence: 2*int64(i) + 1, SourceChatID: "work", SourceExecutionID: execution}
		messages = append(messages, input)
		if i < answerCount {
			messages = append(messages, models.MainConversationMessage{ConversationID: "main", ID: "answer-" + user, Role: "assistant", Sequence: input.Sequence + 1, SourceChatID: "work", SourceExecutionID: execution, ReplyToMessageID: user})
		}
		readable = append(readable, models.ChatReadableMessage{ChatID: "work", MessageID: execution, ExecutionID: execution, OrderSequence: input.Sequence, Kind: "failure"})
	}
	if err := db.CreateInBatches(messages, 50).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.CreateInBatches(readable, 50).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&models.MainConversationWork{WorkChatID: "work", ConversationID: "main", WakerID: "original-member", ScopeKey: "managed"}).Error; err != nil {
		t.Fatal(err)
	}
	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := db.Session(&gorm.Session{Logger: log})
	store := NewMainConversationController(observed)
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(observed))
	var page []models.MainConversationMessage
	for _, message := range messages[2*(answerCount-50):] {
		if message.Role == "user" {
			page = append(page, message)
		}
	}
	for _, n := range []int{1, 100} {
		log.Statements = nil
		var failures map[string]MainConversationFailureCandidate
		err := transactions.Transaction(t.Context(), func(tx context.Context) error {
			var err error
			failures, err = store.UnansweredFailures(tx, "main", page[len(page)-n:])
			return err
		})
		if err != nil || len(failures) != min(n, unansweredCount) || failures["user-999"].WakerID != "original-member" {
			t.Fatalf("%d inputs, %d failures, last candidate %+v: %v", n, len(failures), failures["user-999"], err)
		}
		if len(log.Statements) != 3 {
			t.Fatalf("%d inputs used %d lookups, expected 3", n, len(log.Statements))
		}
		for i, key := range []string{"reply_to_message_id=?", "chat_id=? AND message_id=?", "work_chat_id=?"} {
			var plan []struct {
				// Detail 是 SQLite 返回的扫描或索引访问说明。
				Detail string
			}
			if err := db.Raw("EXPLAIN QUERY PLAN " + log.Statements[i]).Scan(&plan).Error; err != nil {
				t.Fatal(err)
			}
			for _, step := range plan {
				if strings.HasPrefix(step.Detail, "SEARCH ") && strings.Contains(step.Detail, key) {
					key = ""
					break
				}
			}
			if key != "" {
				t.Errorf("%d inputs did not use lookup by %s: %+v", n, key, plan)
			}
		}
	}

	assignment := page[len(page)-1]
	assignment.ID = "legacy-dispatch"
	assignment.Sequence++
	assignment.Role = "assistant"
	assignment.ProgressOnly = true
	assignment.AdmissionSubmissionID = "legacy-dispatch-submission"
	if err := db.Create(&assignment).Error; err != nil {
		t.Fatal(err)
	}
	failures, err := store.UnansweredFailures(t.Context(), "main", []models.MainConversationMessage{assignment})
	if err != nil || len(failures) != 0 {
		t.Fatalf("historical dispatch should be handled by its work record: %+v, %v", failures, err)
	}
}

func TestDispatchHistoryKeepsHandoffIdentityAndFindsOtherUnansweredInput(t *testing.T) {
	db := newTestDB(t)
	ctx := t.Context()
	rows := []models.MainConversationMessage{
		{ID: "first", Sequence: 1, Role: "user", ConversationID: "main", SourceChatID: "default", SourceExecutionID: "execution"},
		{ID: "second", Sequence: 2, Role: "user", ConversationID: "main", SourceChatID: "default", SourceExecutionID: "execution"},
		{ID: "assignment", Sequence: 3, Role: "assistant", ConversationID: "main", SourceChatID: "worker", SourceExecutionID: "worker-run", ReplyToMessageID: "first", ProgressOnly: true, AdmissionSubmissionID: "request", Content: "internal brief"},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	store := NewMainConversationController(db)
	page, _, err := store.ToolMessages(ctx, "main", 0, 10, 100)
	if err != nil || len(page) != 3 {
		t.Fatalf("model history: %+v, %v", page, err)
	}
	assignment := page[2]
	if assignment.ID != "assignment" || assignment.Role != models.MainConversationAssignmentRole ||
		assignment.ReplyToMessageID != "first" || assignment.Content != "" {
		t.Fatalf("model history exposed the brief or lost the handoff: %+v", assignment)
	}
	if body, err := store.VisibleMessageContent(ctx, "main", "assignment", 0, 100); err != nil || body != "" {
		t.Fatalf("read handoff body: %q, %v", body, err)
	}
	if accepted, err := store.HasWorkerDispatch(ctx, "main", "default", "execution"); err != nil || accepted {
		t.Fatalf("assignment without a queue receipt counted as accepted: %t, %v", accepted, err)
	}
	queued := models.MainConversationInput{ConversationID: "main", PublicMessageID: "assignment", PublicReplyID: "first", WorkChatID: "worker", ExecutionID: "worker-run", Status: constants.MainConversationInputQueued}
	if err := db.Create(&queued).Error; err != nil {
		t.Fatal(err)
	}
	for _, status := range []constants.MainConversationInputStatus{
		constants.MainConversationInputFailed, constants.MainConversationInputUncertain, constants.MainConversationInputQueued,
		constants.MainConversationInputDispatching, constants.MainConversationInputAccepted,
	} {
		if err := db.Model(&queued).Update("status", status).Error; err != nil {
			t.Fatal(err)
		}
		want := status != constants.MainConversationInputFailed && status != constants.MainConversationInputUncertain
		for _, check := range []func(context.Context, string, string, string) (bool, error){store.HasWorkerDispatch, store.HasDispatchResponse} {
			if accepted, err := check(ctx, "main", "default", "execution"); err != nil || accepted != want {
				t.Fatalf("queue status %s accepted=%t, err=%v", status, accepted, err)
			}
		}
	}
	if accepted, err := store.HasWorkerDispatch(ctx, "main", "default", "execution"); err != nil || !accepted {
		t.Fatalf("the first input's dispatch is missing: accepted=%t, %v", accepted, err)
	}
	target, err := store.UndeliveredDispatchInput(ctx, "main", "default", "execution")
	if err != nil || target != "second" {
		t.Fatalf("unanswered input: %q, %v", target, err)
	}
	if err := db.Create(&models.MainConversationMessage{
		ID: "answer", Sequence: 4, Role: "assistant", ConversationID: "main", SourceChatID: "default",
		SourceExecutionID: "execution", ReplyToMessageID: "second", Content: "Answer to the second input",
	}).Error; err != nil {
		t.Fatal(err)
	}
	if target, err := store.UndeliveredDispatchInput(ctx, "main", "default", "execution"); err != nil || target != "" {
		t.Fatalf("every input was handled: target=%q, %v", target, err)
	}
}

func TestHasPublicExecutionRequiresVisibleScopedSource(t *testing.T) {
	db := newTestDB(t)
	rows := []models.MainConversationMessage{
		{ID: "public"}, {ID: "read-only", SourceReadOnly: true}, {ID: "private", DefaultConversation: true},
		{ID: "pending", AdmissionPending: true}, {ID: "removed", RemovedAt: 100},
	}
	for i := range rows {
		row := &rows[i]
		row.SourceExecutionID, row.SourceChatID, row.ConversationID, row.Role, row.Sequence = row.ID, "source", "team", "assistant", int64(i+1)
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := db.Session(&gorm.Session{Logger: log})
	store := NewMainConversationController(observed)
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(observed))
	check := func(conv, source, exec string, want bool) {
		t.Helper()
		log.Statements = nil
		var got bool
		err := transactions.Transaction(t.Context(), func(tx context.Context) error {
			var err error
			got, err = store.HasPublicExecution(tx, conv, source, exec)
			return err
		})
		if err != nil || got != want || len(log.Statements) != 1 {
			t.Fatalf("scope %s/%s/%s got %v, %v (%v)", conv, source, exec, got, err, log.Statements)
		}
	}
	for _, row := range rows {
		check("team", "source", row.ID, row.ID == "public")
	}
	check("team", "other", "public", false)
	check("other", "source", "public", false)
	var plan []struct {
		// Detail 是单条查询的 SQLite 访问路径。
		Detail string
	}
	if err := db.Raw("EXPLAIN QUERY PLAN " + log.Statements[0]).Scan(&plan).Error; err != nil {
		t.Fatal(err)
	}
	if len(plan) != 1 || !strings.Contains(plan[0].Detail, "SEARCH main_conversation_messages USING INDEX idx_main_conversation_messages_source_execution_id") {
		t.Fatalf("unbounded public trace lookup: %+v", plan)
	}
}
