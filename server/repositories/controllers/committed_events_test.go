package controllers

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestCommittedCLIChatActivityOnlyRefreshesNativeHistory(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	chat := models.Chat{ID: "native", ChatMode: constants.ChatModeCLI}
	if err := database.Create(&chat).Error; err != nil {
		t.Fatal(err)
	}
	changes := hub.Subscribe("entities", events.Resource{Kind: "global"})
	defer changes.Close()
	check := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		if len(changes.Events) != 1 {
			t.Fatalf("got %d entity updates for one native chat", len(changes.Events))
		}
		change := <-changes.Events
		if change.Type != constants.EntityActivityChangedEventType || change.Resource != (events.Resource{Kind: "chat", ID: chat.ID}) {
			t.Fatalf("wrong native history update: %+v", change)
		}
	}
	controller := NewChatController(database)
	check(controller.AdvanceProjection(t.Context(), chat.ID, 0, map[string]any{"active_execution_id": "execution", "latest_sequence": 1}))
	check(controller.AdvanceProjection(t.Context(), chat.ID, 1, map[string]any{"active_execution_id": "", "latest_sequence": 2}))
	check(controller.AdvanceProjection(t.Context(), chat.ID, 2, map[string]any{"retention_protected": true, "latest_sequence": 3}))
	check(controller.Delete(t.Context(), chat.ID))
}

func TestCommittedOrdinaryChatActivityOnlyRefreshesItsWaker(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	if err := database.Create(&models.Chat{ID: "chat", WakerID: "waker"}).Error; err != nil {
		t.Fatal(err)
	}
	changes := hub.Subscribe("", events.Resource{Kind: "global"})
	defer changes.Close()
	wakerChanges := hub.Subscribe("entities", events.Resource{Kind: "waker", ID: "waker"})
	defer wakerChanges.Close()
	channelChanges := hub.Subscribe("entities", events.Resource{Kind: "channel", ID: "channel"})
	defer channelChanges.Close()
	states := []struct {
		// fields 是一次真实接纳、等待或结束投影。
		fields map[string]any
		// running 是投影生效后的运行计数。
		running int
		// waiting 是投影生效后的等待计数。
		waiting int
		// activity 是列表向用户显示的聚合活动状态。
		activity constants.WakerActivityState
	}{
		{map[string]any{"active_execution_id": "execution", "latest_sequence": 1}, 1, 0, constants.WakerActivityStateRunning},
		{map[string]any{"waiting_approval": true, "latest_sequence": 2}, 0, 1, constants.WakerActivityStateWaiting},
		{map[string]any{"active_execution_id": "", "waiting_approval": false, "latest_sequence": 3}, 0, 0, constants.WakerActivityStateIdle},
	}
	controller := NewChatController(database)
	for index, state := range states {
		if err := controller.AdvanceProjection(context.Background(), "chat", int64(index), state.fields); err != nil {
			t.Fatal(err)
		}
		seenWaker := false
		for len(changes.Events) > 0 {
			change := <-changes.Events
			switch change.Topic {
			case "entities":
				if change.Type != "entities.activity.changed" || change.Resource != (events.Resource{Kind: "waker", ID: "waker"}) {
					t.Fatalf("ordinary chat refreshed unrelated entity resources: %+v", change)
				}
				seenWaker = true
			case "automatic-tasks":
				t.Fatalf("ordinary chat refreshed automatic tasks: %+v", change)
			}
		}
		if !seenWaker || len(wakerChanges.Events) != 1 || len(channelChanges.Events) != 0 {
			t.Fatalf("activity event did not route exclusively to its waker: waker=%d channel=%d", len(wakerChanges.Events), len(channelChanges.Events))
		}
		<-wakerChanges.Events
		summaries, err := controller.ListActivitySummariesByWaker(context.Background(), []string{"waker"})
		summary := summaries["waker"]
		if err != nil || summary.RunningCount != state.running || summary.WaitingCount != state.waiting || summary.WakerActivityState() != state.activity {
			t.Fatalf("activity event did not expose the real committed counts: summary=%+v state=%s error=%v", summary, state.activity, err)
		}
	}
}

func TestCommittedWorkflowCreationActivityDoesNotRefreshWaker(t *testing.T) {
	hub := events.New()
	t.Cleanup(hub.Close)
	db := WithEventPublisher(newTestDB(t), hub)
	if err := db.Create(&models.Chat{ID: "creation", WakerID: "waker", HiddenFromWakerHistory: true}).Error; err != nil {
		t.Fatal(err)
	}
	session := models.WorkflowCreationSession{ID: "session", DefinitionID: "workflow", ChatID: "creation"}
	if err := db.Create(&session).Error; err != nil {
		t.Fatal(err)
	}
	waker := hub.Subscribe("entities", events.Resource{Kind: "waker", ID: "waker"})
	defer waker.Close()
	board := hub.Subscribe("work-board", events.Resource{Kind: "chat", ID: "creation"})
	defer board.Close()
	if err := NewChatController(db).AdvanceProjection(t.Context(), "creation", 0, map[string]any{
		"active_execution_id": "execution", "latest_sequence": 1,
	}); err != nil {
		t.Fatal(err)
	}
	if len(waker.Events) != 0 || len(board.Events) != 1 {
		t.Fatalf("workflow creation refreshed wrong scopes: waker=%d board=%d", len(waker.Events), len(board.Events))
	}
}

func TestCommittedDeletedChatActivityKeepsWakerScope(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	if err := database.Create(&models.Chat{ID: "chat", WakerID: "waker", ActiveExecutionID: "execution"}).Error; err != nil {
		t.Fatal(err)
	}
	changes := hub.Subscribe("entities", events.Resource{Kind: "global"})
	defer changes.Close()
	if err := NewChatController(database).Delete(context.Background(), "chat"); err != nil {
		t.Fatal(err)
	}
	if len(changes.Events) != 1 {
		t.Fatalf("deleted chat lost its waker activity scope: %d", len(changes.Events))
	}
	if change := <-changes.Events; change.Type != "entities.activity.changed" || change.Resource != (events.Resource{Kind: "waker", ID: "waker"}) {
		t.Fatalf("deleted chat published unrelated entity scope: %+v", change)
	}
}

func TestCommittedActivityResourcesAreCapturedBeforeCommit(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(database))
	changes := hub.Subscribe("entities", events.Resource{Kind: "global"})
	defer changes.Close()
	err := transactions.Transaction(context.Background(), func(ctx context.Context) error {
		if err := NewChatController(database).Create(ctx, models.Chat{ID: "chat", WakerID: "waker"}); err != nil {
			return err
		}
		if len(changes.Events) != 0 {
			t.Fatal("activity event was published before commit")
		}
		return nil
	})
	if err != nil || len(changes.Events) != 1 {
		t.Fatalf("committed activity did not retain transaction identity: events=%d error=%v", len(changes.Events), err)
	}
	if change := <-changes.Events; change.Resource != (events.Resource{Kind: "waker", ID: "waker"}) {
		t.Fatalf("activity lookup did not use the transaction: %+v", change)
	}
}

func TestCommittedActivityRollbackPublishesNoScopes(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	changes := hub.Subscribe("", events.Resource{Kind: "global"})
	defer changes.Close()
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(database))
	err := transactions.Transaction(context.Background(), func(ctx context.Context) error {
		if err := NewChatController(database).Create(ctx, models.Chat{ID: "chat", WakerID: "waker"}); err != nil {
			return err
		}
		return status_error.BadRequest
	})
	if err == nil || len(changes.Events) != 0 {
		t.Fatalf("rolled back activity published a successful scope: events=%d error=%v", len(changes.Events), err)
	}
}

func TestCommittedMainTeamRequestsRefreshWhenEffectiveActorsChange(t *testing.T) {
	hub := events.New()
	t.Cleanup(hub.Close)
	database := WithEventPublisher(newTestDB(t), hub)
	ctx := t.Context()
	for _, row := range []any{
		&models.Channel{ID: "team", Name: "Team", LeadWakerID: "lead"},
		&models.ChannelMember{ChannelID: "team", WakerID: "lead"},
		&models.ChannelMember{ChannelID: "team", WakerID: "member"},
	} {
		if err := database.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	conversation, err := NewMainConversationController(database).Ensure(ctx, "team", "team")
	if err != nil {
		t.Fatal(err)
	}
	board := hub.Subscribe("work-board", events.Resource{Kind: "global"})
	t.Cleanup(board.Close)
	channel := NewChannelController(database)
	if err := channel.RemoveMember(ctx, "team", "lead"); err != nil {
		t.Fatal(err)
	}
	if len(board.Events) != 0 {
		t.Fatal("the current lead remained authorized after losing a member row")
	}

	checkRefresh := func(err error) {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		select {
		case change := <-board.Events:
			if change.Type != "work-board.changed" || change.Resource != eventsResource("main_conversation", conversation.ID) {
				t.Fatalf("unexpected team request refresh: %+v", change)
			}
		default:
			t.Fatal("the former actor lost request eligibility without a board refresh")
		}
	}
	checkRefresh(channel.UpdateLead(ctx, "team", "member", 2))
	checkRefresh(channel.UpdateLead(ctx, "team", "new-lead", 3))
	checkRefresh(channel.RemoveMember(ctx, "team", "member"))
}

func TestCommittedChatAttentionRefreshesWhenPendingIdentityChangesAtSameCount(t *testing.T) {
	hub := events.New()
	t.Cleanup(hub.Close)
	db := WithEventPublisher(newTestDB(t), hub)
	if err := db.Create(&models.Chat{
		ID: "chat", WakerID: "waker", ActiveExecutionID: "execution", LatestSequence: 2,
		WaitingApproval: true, PendingApprovals: []models.PendingApproval{{ApprovalID: "earlier"}},
	}).Error; err != nil {
		t.Fatal(err)
	}
	subscription := hub.Subscribe("work-board", eventsResource("chat", "chat"))
	defer subscription.Close()
	if err := NewChatController(db).AdvanceProjection(t.Context(), "chat", 2, map[string]any{
		"pending_approvals": `[{"approvalId":"replacement"}]`, "latest_sequence": int64(4),
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case frame := <-subscription.Events:
		if frame.Type != "work-board.changed" {
			t.Fatalf("unexpected event %+v", frame)
		}
	default:
		t.Fatal("a different pending request must invalidate the board even when the count stays the same")
	}
}

func TestAutomaticAdmissionPublishesRequestsThatBecameVisibleAtBinding(t *testing.T) {
	hub := events.New()
	t.Cleanup(hub.Close)
	db := WithEventPublisher(newTestDB(t), hub)
	run := models.AutomaticRun{
		ID: "run", TaskID: "task", OccurrenceKey: "unique", Admission: constants.AutomaticRunAdmissionPending,
	}
	if err := db.Create(&run).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&models.Chat{
		ID: "chat", WakerID: "waker", ActiveExecutionID: "execution", HiddenFromWakerHistory: true,
		WaitingApproval: true, PendingApprovals: []models.PendingApproval{{ApprovalID: "approval"}},
	}).Error; err != nil {
		t.Fatal(err)
	}
	subscription := hub.Subscribe("work-board", eventsResource("chat", "chat"))
	defer subscription.Close()
	runs := NewAutomaticTaskController(db)
	run.ChatID, run.ExecutionID, run.Admission = "chat", "execution", constants.AutomaticRunAdmissionAccepted
	for _, want := range []int{1, 0} {
		if err := runs.UpdateRunAdmission(t.Context(), run); err != nil {
			t.Fatal(err)
		}
		count := 0
		for len(subscription.Events) > 0 {
			frame := <-subscription.Events
			if frame.Type == "work-board.live" {
				count++
			}
		}
		if count != want {
			t.Fatalf("binding published %d live requests, want %d", count, want)
		}
	}
}

func TestLiveAutomaticAdmissionPublishesAnAlreadyFinishedResult(t *testing.T) {
	for _, status := range []constants.ExecutionStatus{constants.ExecutionStatusCompleted, constants.ExecutionStatusFailed} {
		t.Run(string(status), func(t *testing.T) {
			hub := events.New()
			t.Cleanup(hub.Close)
			db := WithEventPublisher(newTestDB(t), hub)
			run := models.AutomaticRun{ID: "run", TaskID: "task", OccurrenceKey: "unique", Admission: constants.AutomaticRunAdmissionPending}
			kind, operation := "answer", "completed"
			if status == constants.ExecutionStatusFailed {
				kind, operation = "failure", "failed"
			}
			for _, row := range []any{
				&run,
				&models.Chat{ID: "chat", WakerID: "waker", HiddenFromWakerHistory: true, LastEndedExecutionID: "execution", LastEndedExecutionStatus: status},
				&models.ChatReadableMessage{ChatID: "chat", MessageID: "execution", ExecutionID: "execution", OrderSequence: 4, Kind: kind},
			} {
				if err := db.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			subscription := hub.Subscribe("work-board", eventsResource("chat", "chat"))
			defer subscription.Close()
			runs := NewAutomaticTaskController(db)
			run.ChatID, run.ExecutionID, run.Admission = "chat", "execution", constants.AutomaticRunAdmissionAccepted
			for _, want := range []int{1, 0} {
				if err := runs.AcceptRunAdmission(t.Context(), run); err != nil {
					t.Fatal(err)
				}
				count := 0
				for len(subscription.Events) > 0 {
					frame := <-subscription.Events
					if frame.Type != "work-board.live" {
						continue
					}
					var value models.WorkBoardLiveEvent
					if err := json.Unmarshal(frame.Payload, &value); err != nil {
						t.Fatal(err)
					}
					if value.Operation != operation || value.ChatID != run.ChatID || value.MessageID != run.ExecutionID || value.ExecutionID != run.ExecutionID {
						t.Fatalf("wrong terminal reminder: %+v", value)
					}
					count++
				}
				if count != want {
					t.Fatalf("terminal reminders after binding = %d, want %d", count, want)
				}
			}
			if err := db.Model(&models.AutomaticRun{}).Where("id=?", run.ID).
				Updates(map[string]any{"admission": constants.AutomaticRunAdmissionPending, "chat_id": ""}).Error; err != nil {
				t.Fatal(err)
			}
			if err := runs.UpdateRunAdmission(t.Context(), run); err != nil {
				t.Fatal(err)
			}
			for len(subscription.Events) > 0 {
				if frame := <-subscription.Events; frame.Type == "work-board.live" {
					t.Fatal("receipt reconciliation replayed a finished result")
				}
			}
		})
	}
}

func TestCommittedActivityLookupsStayIndexedAndSkipStreamingContent(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	for _, fixture := range []any{
		&models.Chat{ID: "chat", WakerID: "waker"},
		&models.Chat{ID: "automatic-chat", WakerID: "historic-waker", HiddenFromWakerHistory: true},
		&models.AutomaticTask{ID: "automatic-task", WakerID: "current-waker", AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{ChannelID: "channel"}},
		&models.AutomaticRun{ID: "run", TaskID: "automatic-task", ChatID: "automatic-chat", OccurrenceKey: "run"},
	} {
		if err := database.Create(fixture).Error; err != nil {
			t.Fatal(err)
		}
	}
	log := &repositoryQueryLog{Interface: logger.Discard}
	observed := database.Session(&gorm.Session{Logger: log})
	for _, example := range []struct {
		// resource 是需要捕获依赖范围的原工作身份。
		resource events.Resource
		// queries 是当前路径的固定查询预算。
		queries int
	}{
		{eventsResource("chat", "chat"), 3},
		{eventsResource("chat", "automatic-chat"), 4},
		{eventsResource("channel", "channel"), 1},
	} {
		log.Statements = nil
		if err := observed.Transaction(func(tx *gorm.DB) error {
			_, _, err := workBoardActivityResources(context.Background(), tx, example.resource)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		if len(log.Statements) != example.queries {
			t.Fatalf("%+v used %d scope queries, want %d indexed lookups", example.resource, len(log.Statements), example.queries)
		}
		for _, statement := range log.Statements {
			type planRow struct {
				// Detail 是 SQLite 对当前查询步骤的索引与扫描说明。
				Detail string
			}
			var plan []planRow
			if err := database.Raw("EXPLAIN QUERY PLAN " + statement).Scan(&plan).Error; err != nil {
				t.Fatal(err)
			}
			for _, step := range plan {
				if strings.HasPrefix(step.Detail, "SCAN ") {
					t.Fatalf("activity scope lookup scanned a table: %s (%s)", step.Detail, statement)
				}
			}
		}
	}
	changes := hub.Subscribe("", events.Resource{Kind: "global"})
	defer changes.Close()
	log.Statements = nil
	if err := observed.Transaction(func(tx *gorm.DB) error {
		return NewChatController(tx).AdvanceProjection(context.Background(), "chat", 0, map[string]any{"latest_sequence": 1})
	}); err != nil {
		t.Fatal(err)
	}
	if len(changes.Events) != 0 || len(log.Statements) != 1 {
		t.Fatalf("streaming cursor triggered activity reads/events: statements=%d events=%d", len(log.Statements), len(changes.Events))
	}
}

func TestCommittedMemberChatActivityRefreshesItsChannelAndAutomaticTask(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	for _, fixture := range []any{
		&models.Chat{ID: "member-chat", WakerID: "member", HiddenFromWakerHistory: true},
		&models.ChannelThread{ID: "thread", ChannelID: "channel", LeadChatID: "member-chat"},
		&models.ChannelThreadMember{ThreadID: "thread", WakerID: "member", ChatID: "member-chat"},
		&models.AutomaticRun{ID: "run", TaskID: "automatic-task", ThreadID: "thread", Admission: constants.AutomaticRunAdmissionAccepted},
	} {
		if err := database.Create(fixture).Error; err != nil {
			t.Fatal(err)
		}
	}
	changes := hub.Subscribe("", events.Resource{Kind: "global"})
	defer changes.Close()
	if err := NewChatController(database).AdvanceProjection(context.Background(), "member-chat", 0, map[string]any{"active_execution_id": "execution", "latest_sequence": 1}); err != nil {
		t.Fatal(err)
	}
	seenChannel, seenTask := false, false
	for len(changes.Events) > 0 {
		change := <-changes.Events
		switch change.Topic {
		case "entities":
			if change.Type != "entities.activity.changed" || change.Resource != (events.Resource{Kind: "channel", ID: "channel"}) {
				t.Fatalf("hidden member chat refreshed unrelated entity resources: %+v", change)
			}
			seenChannel = true
		case "automatic-tasks":
			if change.Resource != (events.Resource{Kind: "automatic_task", ID: "automatic-task"}) {
				t.Fatalf("member chat refreshed unrelated automatic tasks: %+v", change)
			}
			seenTask = true
		}
	}
	if !seenChannel || !seenTask {
		t.Fatalf("missing activity scopes: channel=%v task=%v", seenChannel, seenTask)
	}
}

func TestCommittedWorkActivityKeepsAutomaticRunSummariesAndGlobalConfirmations(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	for _, fixture := range []any{
		&models.Chat{ID: "automatic-chat", WakerID: "waker", HiddenFromWakerHistory: true},
		&models.ChannelThread{ID: "automatic-thread", ChannelID: "channel"},
		&models.ChannelTask{ID: "team-task", ThreadID: "automatic-thread"},
		&models.AutomaticRun{ID: "partner-run", TaskID: "partner-task", ChatID: "automatic-chat", OccurrenceKey: "partner"},
		&models.AutomaticRun{ID: "team-run", TaskID: "team-task", ThreadID: "automatic-thread", OccurrenceKey: "team"},
		&models.AutomaticRun{ID: "workflow-run", TaskID: "workflow-task", WorkflowRunID: "workflow", OccurrenceKey: "workflow"},
	} {
		if err := database.Create(fixture).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, example := range []struct {
		// resource 是实际提交后的工作身份。
		resource events.Resource
		// task 是必须刷新的原自动任务；空值表示全局阅读确认。
		task string
		// channel 表示本次工作同时改变团队活动摘要。
		channel bool
	}{
		{eventsResource("chat", "automatic-chat"), "partner-task", false},
		{eventsResource("thread", "automatic-thread"), "team-task", true},
		{eventsResource("task", "team-task"), "team-task", true},
		{eventsResource("workflow_run", "workflow"), "workflow-task", false},
		{eventsResource("global", ""), "", false},
	} {
		t.Run(example.resource.Kind, func(t *testing.T) {
			changes := hub.Subscribe("automatic-tasks", events.Resource{Kind: "global"})
			defer changes.Close()
			entities := hub.Subscribe("entities", events.Resource{Kind: "global"})
			defer entities.Close()
			publishCommittedChange(context.Background(), database, "work-board", example.resource)
			if len(changes.Events) != 1 {
				t.Fatalf("automatic work lost its summary refresh: %d", len(changes.Events))
			}
			want := eventsResource("automatic_task", example.task)
			if example.task == "" {
				want = eventsResource("global", "")
			}
			if change := <-changes.Events; change.Resource != want {
				t.Fatalf("automatic work refreshed the wrong task: got=%+v want=%+v", change.Resource, want)
			}
			if example.channel {
				if len(entities.Events) != 1 || (<-entities.Events).Resource != (events.Resource{Kind: "channel", ID: "channel"}) {
					t.Fatal("team work lost its channel activity refresh")
				}
			} else if len(entities.Events) != 0 {
				t.Fatal("hidden automatic work or global reading confirmation refreshed entity directories")
			}
		})
	}
}

func TestCommittedAutomaticRunWaitingRefreshesCurrentTaskWaker(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	for _, fixture := range []any{
		&models.Chat{ID: "automatic-chat", WakerID: "historic-waker", HiddenFromWakerHistory: true, ActiveExecutionID: "execution"},
		&models.AutomaticTask{ID: "automatic-task", WakerID: "current-waker"},
		&models.AutomaticRun{ID: "run", TaskID: "automatic-task", WakerID: "historic-waker", ChatID: "automatic-chat", OccurrenceKey: "run"},
	} {
		if err := database.Create(fixture).Error; err != nil {
			t.Fatal(err)
		}
	}
	waker := hub.Subscribe("automatic-tasks", eventsResource("waker", "current-waker"))
	defer waker.Close()
	historic := hub.Subscribe("automatic-tasks", eventsResource("waker", "historic-waker"))
	defer historic.Close()
	task := hub.Subscribe("automatic-tasks", eventsResource("automatic_task", "automatic-task"))
	defer task.Close()
	controller := NewChatController(database)
	for index, fields := range []map[string]any{
		{"waiting_approval": true, "latest_sequence": 1},
		{"waiting_approval": false, "waiting_elicitation": true, "latest_sequence": 2},
		{"waiting_elicitation": false, "latest_sequence": 3},
	} {
		if err := controller.AdvanceProjection(context.Background(), "automatic-chat", int64(index), fields); err != nil {
			t.Fatal(err)
		}
		if len(task.Events) != 1 || len(waker.Events) != 1 || len(historic.Events) != 0 {
			t.Fatalf("waiting change lost current task ownership: task=%d current-waker=%d historic-waker=%d", len(task.Events), len(waker.Events), len(historic.Events))
		}
		<-task.Events
		<-waker.Events
	}
}

func TestCommittedDeletingChannelRefreshesConfiguredTasksWithoutRuns(t *testing.T) {
	for _, rollback := range []bool{false, true} {
		t.Run(map[bool]string{false: "commit", true: "rollback"}[rollback], func(t *testing.T) {
			hub := events.New()
			defer hub.Close()
			database := WithEventPublisher(newTestDB(t), hub)
			for _, task := range []models.AutomaticTask{
				{ID: "first-task", WakerID: "owner", AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{ChannelID: "deleted-channel"}},
				{ID: "second-task", WakerID: "owner", AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{ChannelID: "deleted-channel"}},
				{ID: "unrelated-task", WakerID: "unrelated-owner", AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{ChannelID: "other-channel"}},
			} {
				if err := database.Create(&task).Error; err != nil {
					t.Fatal(err)
				}
			}
			changes := hub.Subscribe("automatic-tasks", eventsResource("global", ""))
			defer changes.Close()
			transactions := NewTransactionController(dbhelper.NewGormTransactionManager(database))
			err := transactions.Transaction(context.Background(), func(ctx context.Context) error {
				if err := NewChannelThreadController(database).DeleteByChannel(ctx, "deleted-channel"); err != nil {
					return err
				}
				if len(changes.Events) != 0 {
					t.Fatal("dependency invalidation escaped before commit")
				}
				if rollback {
					return status_error.BadRequest
				}
				return nil
			})
			if rollback {
				if err == nil || len(changes.Events) != 0 {
					t.Fatalf("rolled back channel deletion published scopes: events=%d error=%v", len(changes.Events), err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			want := map[events.Resource]bool{
				eventsResource("automatic_task", "first-task"):  true,
				eventsResource("automatic_task", "second-task"): true,
				eventsResource("waker", "owner"):                true,
			}
			for len(changes.Events) > 0 {
				change := <-changes.Events
				if !want[change.Resource] {
					t.Fatalf("channel deletion refreshed unrelated or duplicate automatic-task scope: %+v", change.Resource)
				}
				delete(want, change.Resource)
			}
			if len(want) != 0 {
				t.Fatalf("configured tasks lost deleted channel dependency: missing=%+v", want)
			}
		})
	}
}

func TestCommittedTaskOwnershipLookupFailureKeepsCommitAndRecoveryBoundary(t *testing.T) {
	hub := events.New()
	defer hub.Close()
	database := WithEventPublisher(newTestDB(t), hub)
	for _, id := range []string{"committed-chat", "rollback-chat"} {
		if err := database.Create(&models.AutomaticRun{ID: id, TaskID: "task", ChatID: id, OccurrenceKey: id}).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := database.Migrator().DropTable(&models.AutomaticTask{}); err != nil {
		t.Fatal(err)
	}
	changes := hub.Subscribe("", eventsResource("global", ""))
	defer changes.Close()
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(database))
	if err := transactions.Transaction(context.Background(), func(ctx context.Context) error {
		if err := NewChatController(database).Create(ctx, models.Chat{ID: "committed-chat", WakerID: "waker"}); err != nil {
			return err
		}
		if len(changes.Events) != 0 {
			t.Fatal("failed scope lookup published recovery before commit")
		}
		return nil
	}); err != nil {
		t.Fatalf("scope lookup failure changed the successful write: %v", err)
	}
	if _, err := NewChatController(database).Get(context.Background(), "committed-chat"); err != nil {
		t.Fatal(err)
	}
	recovery := map[string]bool{"entities": false, "automatic-tasks": false}
	for len(changes.Events) > 0 {
		change := <-changes.Events
		if _, expected := recovery[change.Topic]; expected {
			if change.Resource != (eventsResource("global", "")) {
				t.Fatalf("failed ownership lookup did not require a full snapshot: %+v", change)
			}
			recovery[change.Topic] = true
		}
	}
	if !recovery["entities"] || !recovery["automatic-tasks"] {
		t.Fatalf("committed write lost scope recovery: %+v", recovery)
	}
	err := transactions.Transaction(context.Background(), func(ctx context.Context) error {
		if err := NewChatController(database).Create(ctx, models.Chat{ID: "rollback-chat", WakerID: "waker"}); err != nil {
			return err
		}
		return status_error.BadRequest
	})
	if err == nil || len(changes.Events) != 0 {
		t.Fatalf("rolled back ownership lookup published success: events=%d error=%v", len(changes.Events), err)
	}
}

func TestMainConversationRefreshesWhenPendingQuestionIsReplacedAtSameCount(t *testing.T) {
	hub := events.New()
	t.Cleanup(hub.Close)
	db := WithEventPublisher(newTestDB(t), hub)
	store := NewMainConversationController(db)
	owner, err := store.Ensure(t.Context(), "waker", "partner")
	if err != nil {
		t.Fatal(err)
	}
	source, err := store.ReserveWork(t.Context(), owner.ID, "partner", "managed")
	if err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&models.Chat{
		ID: source.WorkChatID, WakerID: "partner", HiddenFromWakerHistory: true, ActiveExecutionID: "execution",
		WaitingElicitation: true, PendingElicitations: []models.PendingElicitation{{ElicitationID: "earlier"}},
	}).Error; err != nil {
		t.Fatal(err)
	}
	subscription := hub.Subscribe(constants.MainConversationEventTopic, eventsResource("waker", "partner"))
	defer subscription.Close()
	if err := NewChatController(db).AdvanceProjection(t.Context(), source.WorkChatID, 0, map[string]any{
		"pending_elicitations": `[{"elicitationId":"replacement"}]`, "latest_sequence": int64(2),
	}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-subscription.Events:
	default:
		t.Fatal("new question must wake the public timeline even when one question is still pending")
	}
}
