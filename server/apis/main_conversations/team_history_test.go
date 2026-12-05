package main_conversations

import (
	"context"
	"errors"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
)

func TestTeamHistoryChangesAllMemberContextsInOnlyTheSelectedConversation(t *testing.T) {
	configureNativeMainConversationAt(t, t.TempDir(), "", true)
	ctx := t.Context()
	const team = "fixture-team"
	const lead = "native-main-partner"
	const member = "other-partner"
	if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: member, Name: member}); err != nil {
		t.Fatal(err)
	}
	if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: team, Name: team, LeadWakerID: lead},
		[]models.ChannelMember{{ChannelID: team, WakerID: lead}, {ChannelID: team, WakerID: member}}); err != nil {
		t.Fatal(err)
	}
	store := global.MainConversationControllerManager
	room, err := store.Ensure(ctx, "team", team)
	if err != nil {
		t.Fatal(err)
	}
	independent, err := store.EnsureTeamConversation(ctx, team, util.New())
	if err != nil {
		t.Fatal(err)
	}
	for _, conv := range []models.MainConversation{room, independent} {
		_, _, err := store.Append(ctx, models.MainConversationMessage{
			ID: util.New(), ConversationID: conv.ID, Role: string(constants.MessageRoleUser), Content: "fixture input",
		}, "team", team)
		if err != nil {
			t.Fatal(err)
		}
		for _, waker := range []string{lead, member} {
			if _, err := store.ReserveWork(ctx, conv.ID, waker, models.MainConversationDefaultScope); err != nil {
				t.Fatal(err)
			}
		}
	}
	work, err := store.ReserveWork(ctx, independent.ID, lead, "independent-work")
	if err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	change := func(action string, version int64) error {
		t.Helper()
		_, err := (&ChangeTeamConversationHistory{TeamID: team, ConversationID: independent.ID,
			Body: ChangeTeamConversationHistoryRequest{Action: action, HistoryVersion: version}}).Output(request)
		return err
	}
	version, err := store.PartnerHistoryVersion(ctx, independent.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := change("restart", version); err != nil {
		t.Fatal(err)
	}
	works, err := store.TeamDefaultWorks(ctx, independent.ID, true)
	if err != nil || len(works) != 4 {
		t.Fatalf("restart did not replace both contexts: %+v, %v", works, err)
	}
	if err := change("clear", version); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("stale clear request was accepted: %v", err)
	}
	version, err = store.PartnerHistoryVersion(ctx, independent.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := change("clear", version); err != nil {
		t.Fatal(err)
	}
	remaining, _, err := store.Messages(ctx, independent.ID, 0, 20)
	if err != nil || len(remaining) != 0 {
		t.Fatalf("cleared history is still visible: %+v, %v", remaining, err)
	}
	remaining, _, err = store.Messages(ctx, room.ID, 0, 20)
	if err != nil || len(remaining) != 1 {
		t.Fatalf("fixed team conversation was affected: %+v, %v", remaining, err)
	}
	if _, found, err := store.FindWork(ctx, work.WorkChatID); err != nil || !found {
		t.Fatalf("independent work was lost: found=%t err=%v", found, err)
	}
}

func TestTeamHistoryCompactsExistingDefaultSource(t *testing.T) {
	store := configureNativeMainConversationAt(t, t.TempDir(), "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	const team, lead = "compaction-team", "native-main-partner"
	if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: team, Name: team, LeadWakerID: lead},
		[]models.ChannelMember{{ChannelID: team, WakerID: lead, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto}}); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	response, err := (&SendMainConversationMessage{SubjectType: "team", SubjectID: team, Body: MainConversationInput{
		SubmissionID: "team-compaction", Content: "Complete the fixture question", MemberWakerID: lead,
	}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	accepted := response.(MainConversationAcceptance)
	chatID := accepted.Message.SourceChatID
	tick := time.NewTicker(20 * time.Millisecond)
	defer tick.Stop()
	for {
		chat, err := global.ChatService.LoadExecutionChat(ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		if chat.ActiveExecutionID == "" && chat.LastEndedExecutionID == accepted.ExecutionID &&
			!global.ExecutionService.IsExecutionActive(chatID, accepted.ExecutionID) {
			break
		}
		select {
		case <-tick.C:
		case <-ctx.Done():
			t.Fatal(ctx.Err())
		}
	}
	if err := global.AgentThreads.CloseThread(ctx, chatID); err != nil {
		t.Fatal(err)
	}
	request.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
	response, err = (&GetMainConversation{SubjectType: "team", SubjectID: team}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	page := response.(MainConversationResponse)
	if !page.CanCompactHistory || page.HistoryVersion == nil || len(page.Messages) == 0 {
		t.Fatalf("team context was not offered for compaction: %+v", page)
	}
	before, err := store.ReadBinding(ctx, chatID)
	if err != nil || before == nil {
		t.Fatalf("missing source binding: %+v, %v", before, err)
	}
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	_, err = (&ChangeTeamConversationHistory{TeamID: team, Body: ChangeTeamConversationHistoryRequest{
		Action: "compact", HistoryVersion: *page.HistoryVersion,
	}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	after, err := store.ReadBinding(ctx, chatID)
	if err != nil || after == nil || after.Session != before.Session || after.Handoff != nil {
		t.Fatalf("native compaction changed the source: %+v, %v", after, err)
	}
	if version, err := global.MainConversationControllerManager.PartnerHistoryVersion(ctx, accepted.Message.ConversationID); err != nil || version != *page.HistoryVersion {
		t.Fatalf("native compaction wrote to the public timeline: %d, %v", version, err)
	}
}
