package main_conversations

import (
	"context"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/apis/chats"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
)

func TestIndependentTeamExecutionTrace(t *testing.T) {
	configureNativeMainConversationAt(t, t.TempDir(), "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	const team, lead = "trace-team", "native-main-partner"
	if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: team, Name: team, LeadWakerID: lead}, []models.ChannelMember{{ChannelID: team, WakerID: lead, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto}}); err != nil {
		t.Fatal(err)
	}
	id := util.New()
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	response, err := (&SendMainConversationMessage{SubjectType: "team", SubjectID: team, ConversationID: id, Body: MainConversationInput{SubmissionID: "team-trace", Content: "Complete the fixture question", MemberWakerID: lead}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	accepted := response.(MainConversationAcceptance)
	chatID := accepted.Message.SourceChatID
	waitMainQueueFixture(t, ctx, func() bool {
		chat, err := global.ChatService.LoadExecutionChat(ctx, chatID)
		if err != nil {
			t.Fatal(err)
		}
		return chat.ActiveExecutionID == "" && chat.LastEndedExecutionID == accepted.ExecutionID && !global.ExecutionService.IsExecutionActive(chatID, accepted.ExecutionID)
	})
	request.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
	response, err = (&GetMainConversation{SubjectType: "team", SubjectID: team, ConversationID: id}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	page := response.(MainConversationResponse)
	var answer MainConversationTimelineMessage
	for _, msg := range page.Messages {
		if msg.Readable && msg.SourceChatID == chatID && msg.TraceExecutionID == accepted.ExecutionID {
			answer = msg
			break
		}
	}
	if answer.ID == "" {
		t.Fatalf("no authorized public answer for %q: %+v", accepted.ExecutionID, page.Messages)
	}
	op := chats.GetChatExecutionTrace{ChatID: answer.SourceChatID, ExecutionID: answer.TraceExecutionID, ConversationID: id}
	result, err := op.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	trace := result.(messageview.ExecutionTrace)
	if trace.Status != constants.TraceStatusCompleted || trace.EndedAt < trace.StartedAt || trace.StartedAt <= 0 || len(trace.Spans) < 2 || trace.Spans[1].Kind != constants.TraceSpanKindRuntime {
		t.Fatalf("missing runtime trace: %+v", trace)
	}
	for _, span := range trace.Spans {
		if span.ThinkingText != "" {
			t.Fatal("public team trace included source-only thinking text")
		}
	}
	for _, other := range []string{"", util.New()} {
		op.ConversationID = other
		if _, err := op.Output(request); err == nil {
			t.Fatal("wrong team conversation exposed trace")
		}
	}
	op.ConversationID = id
	op.ExecutionID = util.New()
	if _, err := op.Output(request); err == nil {
		t.Fatal("unpublished execution exposed")
	}
}

func TestIndependentTeamExecutionTraceIncludesDirectDelegation(t *testing.T) {
	t.Setenv("NEUX_DELEGATION_FIXTURE", "1")
	configureNativeMainConversationAt(t, t.TempDir(), "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	id := util.New()
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	raw, err := (&SendMainConversationMessage{SubjectType: "team", SubjectID: "fixture-team-b", ConversationID: id,
		Body: MainConversationInput{SubmissionID: "trace-delegation", Content: "fixture delegate C", StartWork: true}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	accepted := raw.(MainConversationAcceptance)
	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: id}
	var parent models.WorkTicket
	waitMainQueueFixture(t, ctx, func() bool {
		ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, accepted.Message.ID)
		if err != nil {
			t.Fatal(err)
		}
		if !found || ticket.Status != constants.WorkTicketStatusCompleted {
			return false
		}
		if global.ExecutionService.IsExecutionActive(ticket.WorkChatID, ticket.CurrentExecutionID) {
			return false
		}
		parent = ticket
		return true
	})
	childID := workticket.DelegationID(workticket.Binding{Ticket: parent, WorkTicketInput: models.WorkTicketInput{ExecutionID: accepted.ExecutionID}}, "to-c")
	child, err := controllers.NewWorkTicketController(global.DB).Ticket(ctx, childID)
	if err != nil || child.Status != constants.WorkTicketStatusCompleted || child.OwnerWakerID != "fixture-c" {
		t.Fatalf("missing verified member receipt: %s %s %v", child.Status, child.OwnerWakerID, err)
	}
	request.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
	checkMembers := func(executionID string, want int) {
		t.Helper()
		trace, err := (&chats.GetChatExecutionTrace{ChatID: accepted.Message.SourceChatID, ExecutionID: executionID, ConversationID: id}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		memberCount := 0
		var last int64
		for _, span := range trace.(messageview.ExecutionTrace).Spans {
			if span.ToolInput != "" || span.ToolOutput != "" || span.ThinkingText != "" {
				t.Fatal("public delegation trace included a private source payload")
			}
			if span.StartedAt < last {
				t.Fatalf("out of order delegated trace: %+v", span)
			}
			last = span.StartedAt
			if span.Kind == constants.TraceSpanKindSubagent {
				memberCount++
				if span.ID != "member:"+child.CurrentExecutionID || span.Status != constants.TraceStatusCompleted || span.StartedAt <= 0 || span.EndedAt < span.StartedAt {
					t.Fatalf("unverified member: %+v", span)
				}
			}
		}
		if memberCount != want {
			t.Fatalf("got %d direct members for %s / %s, want %d", memberCount, executionID, childID, want)
		}
	}
	checkMembers(accepted.ExecutionID, 1)
	if parent.CurrentExecutionID == accepted.ExecutionID {
		t.Fatal("missing automatic follow-up")
	}
	checkMembers(parent.CurrentExecutionID, 1)
	// 父单可看到受托阶段不代表能够借用原公开地址读取成员的私有工作记录。
	if _, err := (&chats.GetChatExecutionTrace{ChatID: child.WorkChatID, ExecutionID: child.CurrentExecutionID, ConversationID: id}).Output(request); err == nil {
		t.Fatal("private member trace exposed")
	}
	if err := global.ChannelControllerManager.RemoveMember(ctx, "fixture-team-b", child.OwnerWakerID); err != nil {
		t.Fatal(err)
	}
	checkMembers(accepted.ExecutionID, 0)
	checkMembers(parent.CurrentExecutionID, 0)
}
