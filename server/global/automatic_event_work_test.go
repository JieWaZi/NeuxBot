package global

import (
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/eventsource"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/schedule"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestTrackedTeamEventFreezesLeadAndDoesNotReclaimExistingTopic(t *testing.T) {
	ctx := t.Context()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "events.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sql.Close() })
	previousMain, previousStore, previousChannels, previousTickets := MainConversationService, MainConversationControllerManager, ChannelControllerManager, WorkTicketService
	t.Cleanup(func() {
		MainConversationService, MainConversationControllerManager, ChannelControllerManager, WorkTicketService = previousMain, previousStore, previousChannels, previousTickets
	})
	txn := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(database.DB))
	wakers := controllers.NewWakerController(database.DB)
	ChannelControllerManager = controllers.NewChannelController(database.DB)
	MainConversationControllerManager = controllers.NewMainConversationController(database.DB)
	MainConversationService = mainconversation.New(MainConversationControllerManager, txn, wakers, ChannelControllerManager)
	tickets := controllers.NewWorkTicketController(database.DB)
	WorkTicketService = workticket.New(tickets, txn, nil, nil)
	const owner, lead, member = "review-team", "current-lead", "former-lead"
	for _, actor := range []string{lead, member} {
		if err := wakers.Create(ctx, models.Waker{ID: actor, Name: actor}); err != nil {
			t.Fatal(err)
		}
	}
	if err := ChannelControllerManager.Create(ctx, models.Channel{ID: owner, Name: "PR reviews", LeadWakerID: lead},
		[]models.ChannelMember{{ChannelID: owner, WakerID: lead}, {ChannelID: owner, WakerID: member}}); err != nil {
		t.Fatal(err)
	}
	opened := eventsource.Event{ID: "opened:42", Kind: eventsource.PullOpened,
		Topic: "github:demo/repo:pull:42", Title: "Initial review", URL: "https://github.com/demo/repo/pull/42"}
	run := models.AutomaticRun{
		ID: "open-run", TaskID: "pr-rule", WakerID: lead, Source: constants.AutomaticRunSourceEvent, SourceEvent: &opened, OccurrenceKey: opened.ID,
		ExecutionID: "initial-execution", Admission: constants.AutomaticRunAdmissionPending,
		ReportByAgent: true, ReportState: constants.AutomaticReportStatePending,
		Configuration: models.AutomaticTaskConfiguration{
			ChannelID: owner, ReportDestination: constants.AutomaticReportDestinationMainConversation,
			Event: &eventsource.Config{TrackDiscussion: true, Kinds: []string{eventsource.PullOpened, eventsource.ChecksPassed}},
			MemberConfigs: []models.AutomaticTaskMemberConfiguration{
				{WakerID: member, RuntimeID: "opencode", Model: "old-model", PermissionLevel: constants.PermissionLevelAuto},
				{WakerID: lead, RuntimeID: "codex", Model: "frozen-model", PermissionLevel: constants.PermissionLevelFullAccess},
			},
		},
	}
	standard := execution.WorkIntent{AutomaticRunID: run.ID, ExecutionID: run.ExecutionID,
		Chat:    execution.ChatTarget{Create: &execution.CreateChatSpec{WakerID: lead, TeamID: owner}},
		Options: execution.WorkOptions{RuntimeID: "codex", Model: "frozen-model", PermissionLevel: constants.PermissionLevelFullAccess}}
	intent, err := bindAutomaticEventWork(ctx, run, standard)
	if err != nil {
		t.Fatal(err)
	}
	if intent.Ticket.OwnerKind != "team" || intent.Ticket.OwnerID != owner || intent.Ticket.EventSubscription == nil ||
		!intent.Ticket.EventSubscription.ChecksAllowed || intent.Chat.ChatID != schedule.EventRunChatID(run) ||
		intent.Options.RuntimeID != "codex" || intent.Options.Model != "frozen-model" ||
		intent.Options.PermissionLevel != constants.PermissionLevelFullAccess || intent.Chat.MainConversationSource.WakerID != lead {
		t.Fatalf("tracked team did not bind actual lead and frozen options: %+v", intent)
	}
	tasks := controllers.NewAutomaticTaskController(database.DB)
	if err := tasks.CreateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	service := schedule.New(schedule.Config{Tasks: tasks, PublishReport: publishAutomaticTaskReport})
	if denied, err := service.AgentReportBinding(ctx, models.Chat{ID: intent.Chat.ChatID, WakerID: member}, run.ExecutionID, run.ID); err != nil || denied.Call != nil {
		t.Fatalf("former lead acquired the actual source's report capability: %+v, %v", denied, err)
	}
	source := models.Chat{ID: intent.Chat.ChatID, WakerID: lead}
	if denied, err := service.AgentReportBinding(ctx, source, "different-execution", run.ID); err != nil || denied.Call != nil {
		t.Fatalf("different execution acquired the tracked report capability: %+v, %v", denied, err)
	}
	grant, err := service.AgentReportBinding(ctx, source, run.ExecutionID, run.ID)
	if err != nil || grant.Call == nil {
		t.Fatalf("actual source lost report authority before run projection: %+v, %v", grant, err)
	}
	if _, err := grant.Call(ctx, capability.Request{RequestID: "first-report", Params: map[string]any{"outcome": constants.AutomaticReportOutcomeReport, "content": "Initial result"}}); err != nil {
		t.Fatal(err)
	}
	publishedRun, err := tasks.GetRun(ctx, run.ID)
	if err != nil || publishedRun.ReportHref != "/chat/main/team/"+owner+"?message="+mainconversation.AutomaticReportMessageID(run.ID) {
		t.Fatalf("team report did not link to its original scope: %q, %v", publishedRun.ReportHref, err)
	}
	report, err := MainConversationService.Message(ctx, intent.Ticket.Address.ID, mainconversation.AutomaticReportMessageID(run.ID))
	if err != nil || report.SourceWakerID != lead || report.SourceChatID != intent.Chat.ChatID || report.SourceExecutionID != run.ExecutionID {
		t.Fatalf("team report lost the original work source: %+v, %v", report, err)
	}
	subscription := *intent.Ticket.EventSubscription
	subscription.TicketID = intent.Ticket.PublicMessageID
	if err := tickets.CreateEventSubscription(ctx, subscription); err != nil {
		t.Fatal(err)
	}
	checks := opened
	checks.ID, checks.Kind = "checks:42", eventsource.ChecksPassed
	run.ID, run.SourceEvent, run.OccurrenceKey = "fallback-run", &checks, checks.ID
	standard.AutomaticRunID = run.ID
	fallback, err := bindAutomaticEventWork(ctx, run, standard)
	if err != nil || fallback.Ticket.EventSubscription != nil || fallback.Chat.Create != standard.Chat.Create {
		t.Fatalf("fallback for existing PR created another tracked work source: %+v, %v", fallback, err)
	}
	if err := tasks.CreateRun(ctx, run); err != nil {
		t.Fatal(err)
	}
	fallbackID := (requestidempotency.Identity{ID: run.ID}).ResourceID("chat", run.WakerID)
	fallbackSource := models.Chat{ID: fallbackID, WakerID: lead, TeamID: owner}
	if grant, err := service.AgentReportBinding(ctx, fallbackSource, run.ExecutionID, run.ID); err != nil || grant.Call == nil {
		t.Fatalf("event fallback lost its standard Chat report authority: %+v, %v", grant, err)
	}
	run.ChatID, run.Admission = fallbackID, constants.AutomaticRunAdmissionAccepted
	if err := tasks.UpdateRunAdmission(ctx, run); err != nil {
		t.Fatal(err)
	}
	if grant, err := service.AgentReportBinding(ctx, models.Chat{ID: schedule.EventRunChatID(run), WakerID: lead}, run.ExecutionID, run.ID); err != nil || grant.Call != nil {
		t.Fatalf("unused candidate gained the accepted fallback's report authority: %+v, %v", grant, err)
	}
}
