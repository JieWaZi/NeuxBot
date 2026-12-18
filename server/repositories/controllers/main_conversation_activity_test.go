package controllers

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestMainActivityIncludesQueuedInputUntilSettled(t *testing.T) {
	ctx := t.Context()
	db := newTestDB(t)
	store := NewMainConversationController(db)
	owner, err := store.Ensure(ctx, "waker", "owner")
	if err != nil {
		t.Fatal(err)
	}
	inputs := NewMainConversationInputController(db)
	input, err := inputs.Insert(ctx, models.MainConversationInput{
		ConversationID: owner.ID, RouterWakerID: "owner", PublicMessageID: "queued", ExecutionID: "queued",
	})
	if err != nil {
		t.Fatal(err)
	}
	facts, err := mainWorkCounts(db, []string{"owner", "unrelated"})
	if err != nil || !facts["owner"].HasPendingInput || facts["unrelated"].HasPendingInput {
		t.Fatalf("queued facts = %+v, %v", facts, err)
	}
	if _, err := inputs.Settle(ctx, input, constants.MainConversationInputFailed, "rejected"); err != nil {
		t.Fatal(err)
	}
	facts, err = mainWorkCounts(db, []string{"owner"})
	if err != nil || facts["owner"].HasPendingInput {
		t.Fatalf("settled facts = %+v, %v", facts, err)
	}
}

func TestMainActivityTracksQueuedAndReturningDelegation(t *testing.T) {
	ctx := t.Context()
	hub := events.New()
	t.Cleanup(hub.Close)
	db := WithEventPublisher(newTestDB(t), hub)
	conversations := NewMainConversationController(db)
	tickets := NewWorkTicketController(db)
	sender, err := conversations.Ensure(ctx, "waker", "sender")
	if err != nil {
		t.Fatal(err)
	}
	recipient, err := conversations.Ensure(ctx, "waker", "recipient")
	if err != nil {
		t.Fatal(err)
	}
	senderWork, err := conversations.ReserveWork(ctx, sender.ID, "sender", "original")
	if err != nil {
		t.Fatal(err)
	}
	recipientWork, err := conversations.ReserveWork(ctx, recipient.ID, "recipient", "delegated")
	if err != nil {
		t.Fatal(err)
	}
	parent := models.WorkTicket{ID: "parent", OriginKind: constants.WorkTicketOriginMain, OriginID: sender.ID,
		WorkChatID: senderWork.WorkChatID, OwnerWakerID: "sender", Status: constants.WorkTicketStatusActive, CurrentExecutionID: "initial"}
	if err := tickets.CreateTicket(ctx, &parent); err != nil {
		t.Fatal(err)
	}
	assignment := models.MainConversationMessage{
		ID: "assignment", ConversationID: sender.ID, Sequence: 1, Role: "assistant",
		SourceChatID: senderWork.WorkChatID, AdmissionSubmissionID: "dispatch", ProgressOnly: true,
	}
	if err := db.Create(&assignment).Error; err != nil {
		t.Fatal(err)
	}
	confirmed := int64(1)
	if err := db.Create(&models.WorkTicketInput{
		ExecutionID: parent.CurrentExecutionID, TicketID: parent.ID, OriginKind: parent.OriginKind, OriginID: parent.OriginID,
		WorkChatID: senderWork.WorkChatID, MessageID: assignment.ID, ConfirmedAt: &confirmed,
	}).Error; err != nil {
		t.Fatal(err)
	}
	board := hub.Subscribe("work-board", eventsResource("global", ""))
	t.Cleanup(board.Close)
	child := models.WorkTicket{ID: "child", ParentTicketID: parent.ID, OriginKind: constants.WorkTicketOriginMain, OriginID: recipient.ID,
		WorkChatID: recipientWork.WorkChatID, OwnerWakerID: "recipient", Status: constants.WorkTicketStatusActive}
	transaction := NewTransactionController(dbhelper.NewGormTransactionManager(db))
	if err := transaction.Transaction(ctx, func(tx context.Context) error {
		if err := tickets.CreateTicket(tx, &child); err != nil {
			return err
		}
		select {
		case <-board.Events:
			t.Fatal("received work board change before commit")
		default:
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case event := <-board.Events:
		if event.Type != "work-board.changed" {
			t.Fatalf("unexpected work board change: %+v", event)
		}
	default:
		t.Fatal("queued delegation did not invalidate the work board")
	}
	check := func(senderPending, recipientPending bool, recipientRunning int64) {
		t.Helper()
		facts, err := mainWorkCounts(db, []string{"sender", "recipient", "unrelated"})
		if err != nil || facts["sender"].HasPendingInput != senderPending ||
			facts["recipient"].HasPendingInput != recipientPending || int64(len(facts["recipient"].RunningChats)) != recipientRunning ||
			facts["unrelated"].HasPendingInput {
			t.Fatalf("unexpected delegation activity: %+v, %v", facts, err)
		}
	}
	check(false, true, 0)

	waiting := parent
	waiting.Status, waiting.AwaitingDelegationReturns = constants.WorkTicketStatusWaiting, true
	if err := tickets.ChangeTicket(ctx, parent, waiting); err != nil {
		t.Fatal(err)
	}
	check(true, true, 0)
	ids, err := conversations.WaitingMainReplyInputs(ctx, sender.ID, false)
	if err != nil || len(ids) != 1 || ids[0] != assignment.ID {
		t.Fatalf("waiting root lost its main input: %v %v", ids, err)
	}
	ids, err = conversations.WaitingMainReplyInputs(ctx, sender.ID, true)
	if err != nil || len(ids) != 0 {
		t.Fatalf("waiting root leaked into the default conversation: %v %v", ids, err)
	}

	running := child
	running.CurrentExecutionID, running.Generation = "run", 1
	if err := tickets.ChangeTicket(ctx, child, running); err != nil {
		t.Fatal(err)
	}
	chat := models.Chat{ID: recipientWork.WorkChatID, WakerID: "recipient", HiddenFromWakerHistory: true, ActiveExecutionID: "run"}
	if err := db.Create(&chat).Error; err != nil {
		t.Fatal(err)
	}
	check(true, false, 1)

	blocked := running
	blocked.Status = constants.WorkTicketStatusBlocked
	if err := tickets.ChangeTicket(ctx, running, blocked); err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&chat).UpdateColumn("active_execution_id", "").Error; err != nil {
		t.Fatal(err)
	}
	check(true, false, 0)

	reported := waiting
	reported.AwaitingDelegationReturns = false
	if err := tickets.ChangeTicket(ctx, waiting, reported); err != nil {
		t.Fatal(err)
	}
	check(false, false, 0)
	ids, err = conversations.WaitingMainReplyInputs(ctx, sender.ID, false)
	if err != nil || len(ids) != 0 {
		t.Fatalf("settled root remained waiting: %v %v", ids, err)
	}
}

func TestMainActivityKeepsMainOriginAfterPublicInputRemoval(t *testing.T) {
	ctx := t.Context()
	db := newTestDB(t)
	store := NewMainConversationController(db)
	main, err := store.Ensure(ctx, "waker", "owner")
	if err != nil {
		t.Fatal(err)
	}
	source, err := store.ReserveWork(ctx, main.ID, "owner", "managed")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&models.Chat{ID: source.WorkChatID, WakerID: "owner", HiddenFromWakerHistory: true, ActiveExecutionID: "main-request"}).Error; err != nil {
		t.Fatal(err)
	}
	for _, message := range []models.MainConversationMessage{
		{ConversationID: main.ID, Sequence: 1, ID: "main-request", SourceExecutionID: "main-request", SourceChatID: source.WorkChatID, Role: "user"},
		{ConversationID: main.ID, Sequence: 2, ID: "reply", SourceExecutionID: "main-request", SourceChatID: source.WorkChatID, Role: "assistant"},
	} {
		if err := db.Create(&message).Error; err != nil {
			t.Fatal(err)
		}
	}
	active, err := store.ActiveWork(ctx, main.ID)
	if err != nil || len(active) != 1 || !active[0].FromMain || active[0].InputMessageID != "main-request" || !active[0].HasPublicReply {
		t.Fatalf("visible original input and reply = %+v, %v", active, err)
	}
	for _, messageID := range []string{"main-request", "reply"} {
		if err := store.RemoveMessage(ctx, main, messageID); err != nil {
			t.Fatal(err)
		}
	}
	active, err = store.ActiveWork(ctx, main.ID)
	if err != nil || len(active) != 1 || !active[0].FromMain || active[0].InputMessageID != "" || active[0].HasPublicReply {
		t.Fatalf("removed publication changed origin or remained visible: %+v, %v", active, err)
	}
}

func TestMainActivityInvalidatesActiveSourceTitleChanges(t *testing.T) {
	ctx := t.Context()
	hub := events.New()
	t.Cleanup(hub.Close)
	db := WithEventPublisher(newTestDB(t), hub)
	store := NewMainConversationController(db)
	chats := NewChatController(db)
	main, err := store.Ensure(ctx, "waker", "owner")
	if err != nil {
		t.Fatal(err)
	}
	owner := eventsResource("waker", "owner")
	changes := hub.Subscribe(constants.MainConversationEventTopic, owner)
	t.Cleanup(changes.Close)
	for _, active := range []bool{true, false} {
		name := "idle"
		var executionID string
		if active {
			name, executionID = "active", "running"
		}
		work, err := store.ReserveWork(ctx, main.ID, owner.ID, name)
		if err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&models.Chat{ID: work.WorkChatID, WakerID: owner.ID, HiddenFromWakerHistory: true, ActiveExecutionID: executionID, Title: "Original"}).Error; err != nil {
			t.Fatal(err)
		}
		if err := chats.AdvanceProjection(ctx, work.WorkChatID, 0, map[string]any{"title": "Updated", "latest_sequence": 1}); err != nil {
			t.Fatal(err)
		}
		select {
		case event := <-changes.Events:
			if !active || event.Resource != owner || event.Type != constants.MainConversationEventTopic+".changed" {
				t.Fatalf("unexpected main activity invalidation for %s title: %+v", name, event)
			}
			rows, err := store.ActiveWork(ctx, main.ID)
			if err != nil || len(rows) != 1 || rows[0].WorkChatID != work.WorkChatID || rows[0].Title != "Updated" {
				t.Fatalf("activity after invalidation = %+v, %v", rows, err)
			}
		default:
			if active {
				t.Fatal("active source title change did not invalidate the main conversation")
			}
		}
	}
}

func TestMainActivityKeepsOriginalSubjectAcrossSourceTurns(t *testing.T) {
	ctx := t.Context()
	hub := events.New()
	defer hub.Close()
	db := WithEventPublisher(newTestDB(t), hub)
	for _, row := range []any{
		&models.Waker{ID: "member", Name: "伙伴"},
		&models.Channel{ID: "team-id", Name: "团队", LeadWakerID: "member"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	store := NewMainConversationController(db)
	team, err := store.Ensure(ctx, "team", "team-id")
	if err != nil {
		t.Fatal(err)
	}
	source, err := store.ReserveWork(ctx, team.ID, "member", "managed")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&models.Chat{ID: source.WorkChatID, WakerID: "member", Title: "工作对话标题", HiddenFromWakerHistory: true}).Error; err != nil {
		t.Fatal(err)
	}
	changes := hub.Subscribe(constants.MainConversationEventTopic, eventsResource("team", "team-id"))
	defer changes.Close()
	entities := hub.Subscribe("entities", eventsResource("channel", "team-id"))
	defer entities.Close()
	board := hub.Subscribe("work-board", eventsResource("global", ""))
	defer board.Close()
	for i, state := range []struct {
		// execution 是持久接纳的工作标识。
		execution string
		// approval 是本步是否等待审批。
		approval bool
		// elicitation 是本步是否等待补充输入。
		elicitation bool
	}{{"run", false, false}, {"run", true, false}, {"run", true, true}, {"run", false, true}, {"run", false, false}, {"", false, false}} {
		approvals, elicitations := "[]", "[]"
		if state.approval {
			approvals = `[{"approvalId":"approve"}]`
		}
		if state.elicitation {
			elicitations = `[{"elicitationId":"question"}]`
		}
		runtimeID := constants.RuntimeIDCodex
		if i >= 3 {
			runtimeID = constants.RuntimeIDClaude
		}
		if err := NewChatController(db).AdvanceProjection(ctx, source.WorkChatID, int64(i), map[string]any{"latest_sequence": int64(i + 1), "active_execution_id": state.execution, "last_runtime_id": runtimeID, "waiting_approval": state.approval, "pending_approvals": approvals, "waiting_elicitation": state.elicitation, "pending_elicitations": elicitations}); err != nil {
			t.Fatal(err)
		}
		rows, err := store.ActiveWork(ctx, team.ID)
		if err != nil {
			t.Fatal(err)
		}
		active := state.execution != ""
		if (len(rows) == 1) != active || active && (rows[0].SourceWakerID != "member" || rows[0].WorkChatID != source.WorkChatID || rows[0].ExecutionID != state.execution || rows[0].WaitingApproval != state.approval || rows[0].WaitingElicitation != state.elicitation) {
			t.Fatalf("source activity: %+v", rows)
		}
		if active && (rows[0].Title != "工作对话标题" || rows[0].RuntimeID != runtimeID) {
			t.Fatalf("source title or current runtime is missing: %+v", rows[0])
		}
		facts, err := NewWorkBoardController(db).ExecutorAttentionFacts(ctx, "local", []string{"team-id", "member"}, nil)
		summary := facts.MainWorkCounts["team-id"]
		var approval, elicitation bool
		for _, request := range facts.Requests {
			if request.OwnerKind != constants.WorkOwnerKindMainConversation || request.OwnerID != team.ID || request.ExecutorID != "team-id" || request.ChatID != source.WorkChatID || request.ExecutionID != state.execution {
				t.Fatalf("active request lost its original source: %+v", request)
			}
			approval = approval || request.Kind == constants.WorkBoardRequestKindApproval
			elicitation = elicitation || request.Kind == constants.WorkBoardRequestKindInput
		}
		if err != nil || len(facts.Chats) != 0 || summary.SubjectType != "team" || (len(summary.RunningChats) == 1) != (active && !state.approval && !state.elicitation) ||
			approval != state.approval || elicitation != state.elicitation || len(facts.MainWorkCounts["member"].RunningChats) != 0 {
			t.Fatalf("sidebar ownership: %+v %v", facts, err)
		}

		select {
		case <-changes.Events:
		default:
			t.Fatal("missing main conversation activity change")
		}
		select {
		case <-entities.Events:
		default:
			t.Fatal("missing team activity change")
		}
		select {
		case <-board.Events:
		default:
			t.Fatal("missing global board change")
		}
	}
}

func TestMainActiveWorkPublicationsUseOneIndexedBatch(t *testing.T) {
	db := newTestDB(t)
	const activeCount = 100
	ids := make([]string, 0, activeCount)
	chats := make([]models.Chat, 0, activeCount)
	sources := make([]models.MainConversationWork, 0, activeCount)
	var messages []models.MainConversationMessage
	for i := range activeCount {
		id := fmt.Sprintf("work-%03d", i)
		ids = append(ids, id)
		chats = append(chats, models.Chat{ID: id, WakerID: "partner", HiddenFromWakerHistory: true})
		sources = append(sources, models.MainConversationWork{
			WorkChatID: id, ConversationID: "main", WakerID: "partner", ScopeKey: id,
		})
		messages = append(messages, models.MainConversationMessage{
			ID: "input-" + id, ConversationID: "main", Role: string(constants.MessageRoleUser),
			Sequence: int64(2*i + 1), SourceChatID: id, SourceExecutionID: "execution-" + id,
			DefaultConversation: i%3 == 1,
		})
		if i%2 == 1 {
			messages = append(messages, models.MainConversationMessage{
				ID: "reply-" + id, ConversationID: "main", Role: string(constants.MessageRoleAssistant),
				Sequence: int64(2*i + 2), SourceChatID: id, SourceExecutionID: "execution-" + id,
			})
		}
	}
	for i := range 1000 {
		messages = append(messages, models.MainConversationMessage{
			ID: fmt.Sprintf("historical-%d", i), ConversationID: "main", Role: string(constants.MessageRoleAssistant),
			Sequence: int64(2*activeCount + i + 1), SourceChatID: ids[0], SourceExecutionID: fmt.Sprintf("past-%d", i),
		})
	}
	messages = append(messages,
		models.MainConversationMessage{ID: "different-source", ConversationID: "main", Sequence: 1201, Role: string(constants.MessageRoleAssistant), SourceChatID: ids[1], SourceExecutionID: "execution-" + ids[0]},
		models.MainConversationMessage{ID: "different-conversation", ConversationID: "other", Sequence: 1, Role: string(constants.MessageRoleAssistant), SourceChatID: ids[0], SourceExecutionID: "execution-" + ids[0]},
	)
	for _, rows := range []any{chats, sources, messages} {
		if err := db.CreateInBatches(rows, 50).Error; err != nil {
			t.Fatal(err)
		}
	}

	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := db.Session(&gorm.Session{Logger: log})
	store := NewMainConversationController(observed)
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(observed))
	for _, count := range []int{1, activeCount} {
		if err := db.Model(&models.Chat{}).Where("id IN ?", ids[:count]).
			UpdateColumn("active_execution_id", gorm.Expr("? || id", "execution-")).Error; err != nil {
			t.Fatal(err)
		}
		log.Statements = nil
		var active []models.MainConversationActivity
		err := transactions.Transaction(t.Context(), func(tx context.Context) error {
			var err error
			active, err = store.ActiveWork(tx, "main")
			return err
		})
		if err != nil || len(active) != count || len(log.Statements) != 3 {
			t.Fatalf("%d sources returned %d activities using %d queries: %v", count, len(active), len(log.Statements), err)
		}
		for i, work := range active {
			if work.WorkChatID != ids[i] || work.InputMessageID != "input-"+ids[i] || work.HasPublicReply != (i%2 == 1) || work.DefaultConversation != (i%3 == 1) {
				t.Fatalf("wrong publication state for work %s: %+v", ids[i], work)
			}
		}
		var plan []struct {
			// Detail 是 SQLite 返回的查询计划步骤。
			Detail string
		}
		if err := db.Raw("EXPLAIN QUERY PLAN " + log.Statements[2]).Scan(&plan).Error; err != nil {
			t.Fatal(err)
		}
		indexed := false
		for _, step := range plan {
			if strings.HasPrefix(step.Detail, "SCAN main_conversation_messages") {
				t.Fatalf("%d sources scanned the publication table: %+v", count, plan)
			}
			indexed = indexed || strings.HasSuffix(step.Detail, "idx_main_conversation_messages_source_execution_id (source_execution_id=?)")
		}
		if !indexed {
			t.Fatalf("%d sources did not select by execution identity: %+v", count, plan)
		}
	}
}

func TestMainActiveResumeKeepsExactDefaultInput(t *testing.T) {
	db := newTestDB(t)
	confirmed := int64(1)
	for _, row := range []any{
		&models.MainConversationWork{ConversationID: "main", WorkChatID: "real-work", WakerID: "partner", ScopeKey: "real"},
		&models.MainConversationWork{ConversationID: "main", WorkChatID: "other-work", WakerID: "partner", ScopeKey: "other"},
		&models.Chat{ID: "real-work", WakerID: "partner", HiddenFromWakerHistory: true, ActiveExecutionID: "resumed"},
		&models.Chat{ID: "other-work", WakerID: "partner", HiddenFromWakerHistory: true, ActiveExecutionID: "other-resumed"},
		&models.MainConversationMessage{ID: "earlier", ConversationID: "main", Role: string(constants.MessageRoleUser), Sequence: 1, SourceChatID: "real-work"},
		&models.MainConversationMessage{ID: "exact-user", ConversationID: "main", Role: string(constants.MessageRoleUser), Sequence: 2,
			SourceChatID: "real-work", DefaultConversation: true},
		&models.WorkTicketInput{ExecutionID: "resumed", OriginKind: constants.WorkTicketOriginMain, OriginID: "main", WorkChatID: "real-work", SubmissionID: "resume",
			MessageID: "internal-resume", MainReplyMessageID: "exact-user", ConfirmedAt: &confirmed},
		&models.WorkTicketInput{ExecutionID: "other-resumed", OriginKind: constants.WorkTicketOriginMain, OriginID: "main", WorkChatID: "other-work", SubmissionID: "other-resume",
			MessageID: "other-internal", MainReplyMessageID: "exact-user", ConfirmedAt: &confirmed},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	active, err := NewMainConversationController(db).ActiveWork(t.Context(), "main")
	if err != nil || len(active) != 2 {
		t.Fatalf("unexpected active work: %+v, %v", active, err)
	}
	for _, work := range active {
		if work.WorkChatID == "real-work" {
			if work.InputMessageID != "exact-user" || !work.DefaultConversation {
				t.Fatalf("resume lost its default input: %+v", work)
			}
		} else if work.InputMessageID != "" || work.DefaultConversation {
			t.Fatalf("another source acquired a default input: %+v", work)
		}
	}
}

func TestMainWorkRequestTargetsUsesBoundedRelatedQueries(t *testing.T) {
	db := newTestDB(t)
	const count = 100
	var teams []models.Channel
	var members []models.ChannelMember
	var conversations []models.MainConversation
	var sources []models.MainConversationWork
	for index := range count {
		teamID := fmt.Sprintf("team-%03d", index)
		conversationID := fmt.Sprintf("main-%03d", index)
		teams = append(teams, models.Channel{ID: teamID, Name: teamID, LeadWakerID: "lead"})
		members = append(members, models.ChannelMember{ChannelID: teamID, WakerID: "member"})
		conversations = append(conversations, models.MainConversation{ID: conversationID, SubjectType: "team", SubjectID: teamID})
		sources = append(sources, models.MainConversationWork{
			WorkChatID: fmt.Sprintf("source-%03d", index), ConversationID: conversationID, WakerID: "member",
		})
	}
	for _, rows := range []any{teams, members, conversations} {
		if err := db.CreateInBatches(rows, 50).Error; err != nil {
			t.Fatal(err)
		}
	}

	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := db.Session(&gorm.Session{Logger: log})
	for _, size := range []int{1, count} {
		log.Statements = nil
		targets, err := mainWorkRequestTargets(observed, sources[:size])
		if err != nil || len(targets) != size || len(log.Statements) != 3 {
			t.Fatalf("%d interests returned %d targets using %d queries: %v", size, len(targets), len(log.Statements), err)
		}
		for index, source := range sources[:size] {
			target := targets[source.WorkChatID]
			if !target.Authorized || target.Title != teams[index].Name || target.Owner.ID != source.ConversationID {
				t.Fatalf("incorrect team scope for %s: %+v", source.WorkChatID, target)
			}
		}
		for _, query := range log.Statements {
			var plan []struct {
				// Detail 是 SQLite 返回的查询计划步骤。
				Detail string
			}
			if err := db.Raw("EXPLAIN QUERY PLAN " + query).Scan(&plan).Error; err != nil {
				t.Fatal(err)
			}
			if len(plan) != 1 || !strings.HasPrefix(plan[0].Detail, "SEARCH ") {
				t.Fatalf("related query lacks an indexed search: %+v", plan)
			}
		}
	}
}

func TestTraceWorkSourcesRequiresActiveOwnerAndHiddenChat(t *testing.T) {
	db := newTestDB(t)
	for _, row := range []any{
		&models.Waker{ID: "member", Name: "Member"},
		&models.Channel{ID: "team", Name: "Team", LeadWakerID: "lead"},
		&models.ChannelMember{ChannelID: "team", WakerID: "member"},
		&models.MainConversation{ID: "personal", SubjectType: "waker", SubjectID: "member"},
		&models.MainConversation{ID: "active", SubjectType: "team", SubjectID: "team"},
		&models.MainConversation{ID: "removed", SubjectType: "team", SubjectID: "team", ScopeID: "removed", RemovedAt: 1},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	var ids []string
	add := func(id, conversation, actor, owner string, hidden bool) {
		t.Helper()
		if err := db.Create(&models.MainConversationWork{WorkChatID: id, ConversationID: conversation, WakerID: actor, ScopeKey: id}).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&models.Chat{ID: id, WakerID: owner, HiddenFromWakerHistory: hidden}).Error; err != nil {
			t.Fatal(err)
		}
		ids = append(ids, id)
	}
	add("direct", "personal", "member", "member", true)
	add("team-member", "active", "member", "member", true)
	add("former-member", "active", "former", "former", true)
	add("deleted", "removed", "member", "member", true)
	add("public", "active", "member", "member", false)
	add("wrong-owner", "active", "member", "other", true)
	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := db.Session(&gorm.Session{Logger: log})
	store := NewMainConversationController(observed)
	tx := NewTransactionController(dbhelper.NewGormTransactionManager(observed))
	for _, candidates := range [][]string{ids[:2], append(ids, ids...)} {
		log.Statements = nil
		var got map[string]models.MainConversationWork
		err := tx.Transaction(t.Context(), func(ctx context.Context) error {
			var err error
			got, err = store.TraceWorkSources(ctx, candidates)
			return err
		})
		if err != nil || len(got) != 2 || got["direct"].ConversationID != "personal" || got["team-member"].ConversationID != "active" {
			t.Fatalf("unexpected authorized work: %+v, %v", got, err)
		}
		if len(log.Statements) != 6 {
			t.Fatalf("expected one batch per table: %v", log.Statements)
		}
		for _, query := range log.Statements {
			var plan []struct {
				// Detail 是 SQLite 返回的查询计划步骤。
				Detail string
			}
			if err := db.Raw("EXPLAIN QUERY PLAN " + query).Scan(&plan).Error; err != nil {
				t.Fatal(err)
			}
			if len(plan) != 1 || !strings.HasPrefix(plan[0].Detail, "SEARCH ") {
				t.Fatalf("unbounded trace source query: %+v", plan)
			}
		}
	}
}
