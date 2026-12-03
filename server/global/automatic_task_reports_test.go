package global

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversationfixture"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/eventsource"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/schedule"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestAutomaticReportPublishesRecoveredNativeCompletionOnce(t *testing.T) {
	ctx := t.Context()
	dir := t.TempDir()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(dir, "recovered-report.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sql.Close() })
	tx := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB))
	wakers := controllers.NewWakerController(database.DB)
	const owner = "report-owner"
	if err := wakers.Create(ctx, models.Waker{ID: owner, Name: owner}); err != nil {
		t.Fatal(err)
	}
	run := models.AutomaticRun{
		ID: "recovered-run", WakerID: owner, TaskID: "scheduled-task", OccurrenceKey: "first", ExecutionID: "recovered-report",
		Source: constants.AutomaticRunSourceSchedule, Admission: constants.AutomaticRunAdmissionAccepted, ReportState: constants.AutomaticReportStatePending,
		Configuration: models.AutomaticTaskConfiguration{ReportDestination: constants.AutomaticReportDestinationMainConversation, ReportPolicy: constants.AutomaticReportPolicyAlways},
	}
	run.ChatID = (requestidempotency.Identity{ID: run.ID}).ResourceID("chat", owner)
	tasks := controllers.NewAutomaticTaskController(database.DB)
	if err := tasks.CreateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	streams := conversationfixture.New(t, dir)
	chats, err := chat.New(chat.Config{
		StorageDirectory: dir,
		Conversations:    streams,
		Projects:         controllers.NewProjectController(database.DB),
		QueryIndexes: chat.QueryIndexDependencies{
			Chats:           controllers.NewChatController(database.DB),
			Reading:         controllers.NewChatReadingController(database.DB),
			Transactions:    tx,
			DeletionIntents: controllers.NewChatDeletionIntentController(database.DB),
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(chats.Close)
	previousChat, previousMain := ChatService, MainConversationService
	t.Cleanup(func() { ChatService, MainConversationService = previousChat, previousMain })
	ChatService = chats
	MainConversationService = mainconversation.New(controllers.NewMainConversationController(database.DB), tx, wakers, controllers.NewChannelController(database.DB))
	workspace := t.TempDir()
	chatRow := models.Chat{ID: run.ChatID, WakerID: owner, WorkspaceDirectory: workspace, AdditionalWorkingDirectories: []string{workspace}, HiddenFromWakerHistory: true}
	execution := models.Execution{ID: run.ExecutionID, ChatID: run.ChatID, UserMessageID: "scheduled-input", AutomaticRunID: run.ID}
	created, err := json.Marshal(eventlog.ChatCreatedData{WakerID: owner, WorkspaceDirectory: workspace, AdditionalWorkingDirectories: []string{workspace}, HiddenFromWakerHistory: true})
	if err != nil {
		t.Fatal(err)
	}
	input, err := json.Marshal(eventlog.MessageCreatedData{Role: constants.MessageRoleUser, Actor: constants.AutomaticTaskActor, Content: "Check the status"})
	if err != nil {
		t.Fatal(err)
	}
	started, err := json.Marshal(eventlog.ExecutionCreatedData{UserMessageID: execution.UserMessageID, AutomaticRunID: run.ID, RuntimeID: constants.RuntimeIDCodex})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := chats.CommitAcceptedTurn(ctx, chat.StartedTurn{NewChat: true, Chat: chatRow, Execution: execution, Facts: []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated, Data: created},
		{Type: constants.ChatEventTypeUserMessageCreated, MessageID: execution.UserMessageID, Data: input},
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: execution.ID, Data: started},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: execution.ID},
	}}); err != nil {
		t.Fatal(err)
	}
	const answer = "The scheduled check found a change."
	conversationfixture.CommitNativeCompletion(t, streams, run.ChatID, execution.ID, answer)
	if err := chats.Start(ctx); err != nil {
		t.Fatal(err)
	}
	service := schedule.New(schedule.Config{Tasks: tasks, Chats: chats, ReadReport: readAutomaticTaskReport, PublishReport: publishAutomaticTaskReport})
	for range 2 {
		if err := service.Tick(ctx); err != nil {
			t.Fatal(err)
		}
	}
	settled, err := tasks.GetRun(ctx, run.ID)
	if err != nil || settled.ReportState != constants.AutomaticReportStateDelivered {
		t.Fatalf("原自动任务的回件未交付: %s, %v", settled.ReportState, err)
	}
	subject, err := MainConversationService.Ensure(ctx, "waker", owner)
	if err != nil {
		t.Fatal(err)
	}
	rows, _, err := MainConversationService.Messages(ctx, subject.ID, 0, 10)
	if err != nil || len(rows) != 1 || rows[0].ID != mainconversation.AutomaticReportMessageID(run.ID) || rows[0].Content != answer {
		t.Fatalf("恢复后的自动任务正文或幂等身份不一致: %+v, %v", rows, err)
	}
}

func TestAutomaticReportsPublishToMainAndReuseOnlyTheirOwnTopic(t *testing.T) {
	dir := t.TempDir()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(dir, "reports.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sql, _ := database.DB.DB()
	t.Cleanup(func() { _ = sql.Close() })
	tx := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB))
	wakers := controllers.NewWakerController(database.DB)
	for _, owner := range []string{"report-owner", "second-owner"} {
		if err := wakers.Create(t.Context(), models.Waker{ID: owner, Name: owner}); err != nil {
			t.Fatal(err)
		}
	}
	streams, err := conversation.NewStore(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(streams.Close)
	chats, err := chat.New(chat.Config{StorageDirectory: dir, Conversations: streams, Projects: controllers.NewProjectController(database.DB),
		QueryIndexes: chat.QueryIndexDependencies{Chats: controllers.NewChatController(database.DB), Transactions: tx, DeletionIntents: controllers.NewChatDeletionIntentController(database.DB)}})
	if err != nil {
		t.Fatal(err)
	}
	if err := chats.Start(context.Background()); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(chats.Close)
	previousConfig, previousChat, previousMain := Config, ChatService, MainConversationService
	t.Cleanup(func() { Config, ChatService, MainConversationService = previousConfig, previousChat, previousMain })
	Config = &Configuration{ManagedFilesDirectory: dir}
	ChatService = chats
	MainConversationService = mainconversation.New(controllers.NewMainConversationController(database.DB), tx, wakers, controllers.NewChannelController(database.DB))
	layout, err := chatstorage.NewLayout(dir)
	if err != nil {
		t.Fatal(err)
	}
	workspace, err := layout.AgentWorkspace("report-owner")
	if err != nil {
		t.Fatal(err)
	}
	origin := "work-origin"
	if _, err := chats.CreateDormantChats(t.Context(), []chat.DormantChat{{Chat: models.Chat{
		ID: origin, WakerID: "report-owner", Title: "Original turn", WorkspaceDirectory: workspace,
		AdditionalWorkingDirectories: []string{workspace},
	}}}); err != nil {
		t.Fatal(err)
	}
	run := models.AutomaticRun{
		ID: "run-1", WakerID: "report-owner", TaskID: "weekly-report", ChatID: "run-chat", Source: constants.AutomaticRunSourceEventTest,
		SourceEvent:   &eventsource.Event{URL: "https://github.com/example/demo/pull/42"},
		Configuration: models.AutomaticTaskConfiguration{ReportDestination: constants.AutomaticReportDestinationMainConversation, Name: "Ops report"},
	}
	publish := func(text string) string {
		t.Helper()
		href, err := publishAutomaticTaskReport(t.Context(), run, text)
		if err != nil {
			t.Fatal(err)
		}
		return href
	}
	mainHref := publish("Pull request summary")
	if replay := publish("Pull request summary"); mainHref != replay || !strings.Contains(mainHref, mainconversation.AutomaticReportMessageID(run.ID)) {
		t.Fatalf("main report receipt changed on replay: %s / %s", mainHref, replay)
	}
	subject, err := MainConversationService.Ensure(t.Context(), "waker", run.WakerID)
	if err != nil {
		t.Fatal(err)
	}
	page, _, err := MainConversationService.Messages(t.Context(), subject.ID, 0, 10)
	if err != nil || len(page) != 1 || !strings.Contains(page[0].Content, "Test run") ||
		!strings.Contains(page[0].Content, run.SourceEvent.URL) || strings.Contains(page[0].Content, "/automatic-tasks/weekly-report") {
		t.Fatalf("main conversation report = %+v, %v", page, err)
	}
	run.ID, run.Source = "run-2", constants.AutomaticRunSourceSchedule
	run.SourceEvent = nil
	run.Configuration.ReportDestination = constants.AutomaticReportDestinationTopic
	topicHref := publish("Second run")
	if replay := publish("Second run"); replay != topicHref {
		t.Fatalf("topic replay changed destination: %s / %s", topicHref, replay)
	}
	run.ID = "run-3"
	if next := publish("Third run"); next != topicHref {
		t.Fatalf("same rule no longer reuses its dedicated topic: %s", next)
	}
	run.ID, run.TaskID = "run-4", "daily-report"
	if other := publish("Independent report"); other == topicHref {
		t.Fatal("different rules shared one topic")
	}
	topic, _, _ := strings.Cut(strings.TrimPrefix(topicHref, "/chats/"), "?")
	history, err := chats.ReadMessageHistory(t.Context(), topic, 0, 10)
	if err != nil || len(history.Resources) != 2 || history.Resources[0].Role != constants.MessageRoleAssistant ||
		history.Resources[0].Content != "Second run" || history.Resources[1].Content != "Third run" {
		t.Fatalf("topic messages are not durable and ordered: %+v, %v", history, err)
	}
	summary, err := chats.ReadMessageHistory(t.Context(), origin, 0, 10)
	if err != nil || len(summary.Resources) != 0 {
		t.Fatalf("scheduled report was posted back to the originating ordinary chat: %+v %v", summary, err)
	}

	t.Run("team report uses the frozen destination and only the lead can send", func(t *testing.T) {
		ctx := t.Context()
		channels := controllers.NewChannelController(database.DB)
		tasks := controllers.NewAutomaticTaskController(database.DB)
		team := models.Channel{ID: "report-team", Name: "Report team", LeadWakerID: "report-owner"}
		if err := channels.Create(ctx, team, []models.ChannelMember{
			{ChannelID: team.ID, WakerID: team.LeadWakerID}, {ChannelID: team.ID, WakerID: "second-owner", Position: 1},
		}); err != nil {
			t.Fatal(err)
		}
		run := models.AutomaticRun{ID: "team-agent-report", TaskID: "team-weekly", OccurrenceKey: "first", WakerID: team.LeadWakerID,
			ExecutionID: "run-lead-execution", ReportByAgent: true, ReportState: constants.AutomaticReportStatePending,
			Admission:     constants.AutomaticRunAdmissionPending,
			Configuration: models.AutomaticTaskConfiguration{ChannelID: team.ID, ReportDestination: constants.AutomaticReportDestinationMainConversation}}
		if err := tasks.CreateRun(ctx, run); err != nil {
			t.Fatal(err)
		}
		service := schedule.New(schedule.Config{Tasks: tasks, PublishReport: publishAutomaticTaskReport})
		chatID := (requestidempotency.Identity{ID: run.ID}).ResourceID("chat", run.WakerID)
		source := models.Chat{ID: chatID, WakerID: run.WakerID, TeamID: team.ID}
		for _, invalid := range []models.Chat{
			{ID: chatID, WakerID: "second-owner", TeamID: team.ID},
			{ID: chatID, WakerID: run.WakerID, TeamID: "another-team"},
			{ID: "another-chat", WakerID: run.WakerID, TeamID: team.ID},
		} {
			grant, err := service.AgentReportBinding(ctx, invalid, run.ExecutionID, run.ID)
			if err != nil || grant.Call != nil {
				t.Fatalf("different work source gained report authority: %+v %v", invalid, err)
			}
		}
		if denied, err := service.AgentReportBinding(ctx, source, "another-execution", run.ID); err != nil || denied.Call != nil {
			t.Fatalf("different execution gained report authority: %+v %v", denied, err)
		}
		grant, err := service.AgentReportBinding(ctx, source, run.ExecutionID, run.ID)
		if err != nil || grant.Call == nil {
			t.Fatalf("lead did not receive its publishing tool: %+v %v", grant, err)
		}
		request := capability.Request{RequestID: "explicit-report", Params: map[string]any{"outcome": constants.AutomaticReportOutcomeReport, "content": "Verified team report"}}
		for i := range 2 {
			receipt, err := grant.Call(ctx, request)
			if err != nil || receipt.CommandID != mainconversation.AutomaticReportMessageID(run.ID) || receipt.Replayed != (i == 1) {
				t.Fatalf("actual team publication = %+v, %v", receipt, err)
			}
		}
		teamMain, err := MainConversationService.Ensure(ctx, "team", team.ID)
		if err != nil {
			t.Fatal(err)
		}
		rows, _, err := MainConversationService.Messages(ctx, teamMain.ID, 0, 10)
		if err != nil || len(rows) != 1 || rows[0].Content != "Verified team report" {
			t.Fatalf("agent report did not reach its frozen team: %+v %v", rows, err)
		}
	})
}
