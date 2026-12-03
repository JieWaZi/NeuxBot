package execution

import (
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/eventsource"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestTrackedEventRunsInOriginalNativeWorkAndReportsOnce(t *testing.T) {
	for _, ownerKind := range []string{"waker", "team"} {
		t.Run(ownerKind, func(t *testing.T) { verifyTrackedNativeEventWork(t, ownerKind) })
	}
}

func verifyTrackedNativeEventWork(t *testing.T, ownerKind string) {
	t.Helper()
	ctx := t.Context()
	manager := newTicketExecutionFixture(t)
	core := manager.execution.(*service)
	const actor = "waker-1"
	owner := actor
	channels := controllers.NewChannelController(manager.db)
	reportConfig := models.AutomaticTaskConfiguration{}
	if ownerKind == "team" {
		owner = "event-team"
		reportConfig.ChannelID = owner
		if err := channels.Create(ctx, models.Channel{ID: owner, Name: "Event team", LeadWakerID: actor},
			[]models.ChannelMember{{ChannelID: owner, WakerID: actor}}); err != nil {
			t.Fatal(err)
		}
	}
	publisher := mainconversation.New(controllers.NewMainConversationController(manager.db),
		controllers.NewTransactionController(dbhelper.NewGormTransactionManager(manager.db)), manager.wakers, channels)
	source, err := publisher.ReserveExactWork(ctx, ownerKind, owner, actor, "tracked-event", "00000000000000000000000000000141")
	if err != nil {
		t.Fatal(err)
	}
	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: source.ConversationID}
	opened := eventsource.Event{ID: "opened:42", Topic: "github:demo/repo:pull:42", Kind: eventsource.PullOpened,
		Title: "Initial review", URL: "https://github.com/demo/repo/pull/42"}
	runID := "00000000000000000000000000000142"
	first, err := core.Start(ctx, WorkIntent{
		AutomaticRunID: runID, ExecutionID: "00000000000000000000000000000143", Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		Chat:    ChatTarget{ChatID: source.WorkChatID, MainConversationSource: &CreateChatSpec{WakerID: actor}},
		Input:   WorkInput{Actor: constants.AutomaticTaskActor, SubmissionID: runID, Content: "Review PR 42."},
		Options: WorkOptions{EntryPoint: MainConversationSourceEntryPoint, RuntimeID: "codex", PermissionLevel: constants.PermissionLevelAuto},
		Ticket: WorkTicketInput{Start: true, Address: address, OwnerKind: ownerKind, OwnerID: owner, PublicMessageID: mainconversation.AutomaticReportMessageID(runID),
			MainConversation: publisher, EventSubscription: &models.WorkTicketEventSubscription{
				RuleID: "rule", Topic: opened.Topic, InitialEventID: opened.ID, Primary: true, ChecksAllowed: true}},
	})
	if err != nil {
		t.Fatal(err)
	}
	waitForChatTerminal(t, manager, source.WorkChatID)
	beforeReport, _, err := publisher.Messages(ctx, address.ID, 0, 10)
	if err != nil || len(beforeReport) != 0 {
		t.Fatalf("first work bypassed the routine publisher: %+v %v", beforeReport, err)
	}
	published, err := publisher.PublishTrackedEventReport(ctx, models.AutomaticRun{
		ID: runID, WakerID: actor, ChatID: source.WorkChatID, ExecutionID: first.Execution.ID, Configuration: reportConfig,
	}, "Initial PR report.")
	if err != nil || published.SourceChatID != source.WorkChatID || published.SourceExecutionID != first.Execution.ID {
		t.Fatalf("routine result lost source work: %+v %v", published, err)
	}
	ticket, found, err := core.workTickets.ForMessage(ctx, address, published.ID)
	if err != nil || !found || ticket.ID != mainconversation.AutomaticReportMessageID(runID) || ticket.OwnerKind != ownerKind ||
		ticket.OwnerID != owner || ticket.OwnerWakerID != actor {
		t.Fatalf("the initial report does not reference the work ticket: %+v %v", ticket, err)
	}
	if replay, owner, err := core.workTickets.ReceiveTopicEvent(ctx, "rule", opened, true); err != nil || !owner || len(replay) != 0 {
		t.Fatalf("the original source event was not idempotent: %+v %v %v", replay, owner, err)
	}
	review := opened
	review.ID, review.Kind, review.Title = "reviewed:111", eventsource.PullReviewed, "Review returned"
	deliveries, hasOwner, err := core.workTickets.ReceiveTopicEvent(ctx, "rule", review, true)
	if err != nil || !hasOwner || len(deliveries) != 1 {
		t.Fatalf("review receipt: %+v %v %v", deliveries, hasOwner, err)
	}
	previous, err := core.journal.ReadExecution(ctx, source.WorkChatID, first.Execution.ID)
	if err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := ResumeEventWork(ctx, core, ticket, previous, deliveries[0], publisher); err != nil {
			t.Fatal(err)
		}
		waitForChatTerminal(t, manager, source.WorkChatID)
	}
	history, _, err := publisher.Messages(ctx, address.ID, 0, 10)
	if err != nil || len(history) != 2 || history[1].SourceChatID != source.WorkChatID || history[1].SourceExecutionID != deliveries[0].ID ||
		history[1].ReplyToMessageID != published.ID || !strings.Contains(history[1].Content, opened.URL) {
		t.Fatalf("review created duplicate output or lost the original source: %+v %v", history, err)
	}
	replay, _, err := core.workTickets.ReceiveTopicEvent(ctx, "rule", review, true)
	if err != nil || len(replay) != 1 || replay[0].ExecutionID != deliveries[0].ID || replay[0].ReadAt == nil {
		t.Fatalf("lifecycle receipts do not show native consumption: %+v %v", replay, err)
	}
}
