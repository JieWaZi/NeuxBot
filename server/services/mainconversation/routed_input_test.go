package mainconversation

import (
	"context"
	"fmt"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func TestRouterContextRecoversClarificationAmongWorkerReports(t *testing.T) {
	service, wakers, _, _, _, queue := newTestServiceWithInputs(t)
	ctx := t.Context()
	const partner = "router-context-partner"
	const assignment = "查一下今天的天气"
	if err := wakers.Create(ctx, models.Waker{ID: partner, Name: "Router Context Partner"}); err != nil {
		t.Fatal(err)
	}
	conv, err := service.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	work, err := service.ReserveWork(ctx, "waker", partner, partner, "another-assignment")
	if err != nil {
		t.Fatal(err)
	}
	clarify := func(submission, reply, content, question, pendingID string) models.MainConversationMessage {
		t.Helper()
		user, err := service.PublishRoute(ctx, conv, partner, models.MainConversationInput{
			Input: workinput.Input{SubmissionID: submission}, PublicReplyID: reply, PublicContent: content, ClarificationQuestionID: pendingID,
		}, ProjectRoute{Message: question, Clarification: true})
		if err != nil {
			t.Fatal(err)
		}
		msg, err := service.Message(ctx, conv.ID, routerReplyID(user.ID, true))
		if err != nil {
			t.Fatal(err)
		}
		return msg
	}
	publishReports := func(batch string) {
		t.Helper()
		for i := range ProjectRoutingHistoryLimit {
			_, _, err := service.PublishWithReceipt(ctx, work.WorkChatID, "background-execution", fmt.Sprintf("%s-%d", batch, i), "另一项工作进展", "")
			if err != nil {
				t.Fatal(err)
			}
		}
	}
	assertContext := func(before int64, quote models.MainConversationMessage, wantRequest string, wantQuestion models.MainConversationMessage) []models.MainConversationMessage {
		t.Helper()
		history, err := service.RouterContext(ctx, conv.ID, before, quote, false)
		pending := history.Pending
		want := PendingRouterClarification{Request: wantRequest, Question: wantQuestion.Content, QuestionID: wantQuestion.ID}
		if err != nil || pending != want {
			t.Fatalf("pending clarification = %+v (%v), want %+v", pending, err, want)
		}
		return history.Messages
	}

	first := clarify("weather", "", assignment, "你想查哪个城市的天气？", "")
	var none models.MainConversationMessage
	publishReports("before-further-clarification")
	if history := assertContext(0, none, assignment, first); len(history) != ProjectRoutingHistoryLimit || history[0].Sequence <= first.Sequence {
		t.Fatalf("clarification lookup changed the public history window: %+v", history)
	}
	assertContext(first.Sequence, none, "", none)
	latest := clarify("region", first.ID, "四川", "四川的哪个城市？", "")
	publishReports("before-admission")
	assertContext(0, none, assignment, latest)
	assertContext(latest.Sequence-1, none, assignment, first)
	for i := range legacyRouterClarificationLimit {
		latest = clarify(fmt.Sprintf("confirmation-%d", i), "", "缩小查询条件", "还需要补充哪个条件？", latest.ID)
	}
	publishReports("after-repeated-clarification")
	assertContext(0, none, assignment, latest)

	promoted, err := queue.Insert(ctx, models.MainConversationInput{
		ConversationID: conv.ID, RouterWakerID: partner, PublicMessageID: "waiting-city", ExecutionID: "waiting-execution",
		Input: workinput.Input{SubmissionID: "waiting-city"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if claimed, err := queue.Claim(ctx, promoted.Sequence); err != nil || !claimed {
		t.Fatalf("claim waiting clarification reply = %t (%v)", claimed, err)
	}
	assertContext(0, none, assignment, latest)
	promoted.WorkChatID, promoted.ClarificationQuestionID = work.WorkChatID, latest.ID
	if ok, err := queue.PromoteRoute(ctx, promoted); err != nil || !ok {
		t.Fatalf("promote waiting clarification reply = %t (%v)", ok, err)
	}
	assertContext(0, none, "", none)
	assertContext(0, latest, assignment, latest)
	assertContext(latest.Sequence+1, none, assignment, latest)
	if settled, err := queue.Settle(ctx, promoted, constants.MainConversationInputFailed, "rejected"); err != nil || !settled {
		t.Fatalf("settle failed clarification reply = %t (%v)", settled, err)
	}
	assertContext(0, none, assignment, latest)

	answer, err := service.AdmitUser(ctx, "waker", partner, models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: "weather-execution",
		Input: workinput.Input{SubmissionID: "city"}, PublicContent: "成都", PublicReplyID: latest.ID,
	}, func(context.Context) error {
		return nil
	})
	if err != nil || answer.ReplyToMessageID != latest.ID || answer.AdmissionPending {
		t.Fatalf("answer was not admitted with the current clarification: %+v, %v", answer, err)
	}
	publishReports("after-admission")
	assertContext(0, none, "", none)
	if err := service.RemoveMessage(ctx, "waker", partner, answer.ID); err != nil {
		t.Fatal(err)
	}
	assertContext(0, none, "", none)
	assertContext(0, first, assignment, first)
	if err := service.RemoveMessage(ctx, "waker", partner, latest.ID); err != nil {
		t.Fatal(err)
	}
	assertContext(answer.Sequence, none, "", none)
	assertContext(0, latest, "", none)
}
