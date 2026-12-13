package controllers

import (
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"testing"
)

func TestTraceDelegationsMatchConfirmedParentAndAttempt(t *testing.T) {
	db := newTestDB(t)
	confirmed := int64(100)
	for _, id := range []string{"valid", "next", "other", "reserved", "retry"} {
		ticket := models.WorkTicket{ID: id, ParentTicketID: "root", ParentExecutionID: "parent", ParentGeneration: 2, WorkChatID: id, OwnerWakerID: "member", OriginKind: constants.WorkTicketOriginMain, OriginID: "target"}
		if id == "other" {
			ticket.ParentExecutionID = "different"
		}
		if id == "next" {
			ticket.ParentGeneration = 3
		}
		if id == "retry" {
			ticket.ID = "valid"
			ticket.WorkChatID = "valid"
		} else if err := db.Create(&ticket).Error; err != nil {
			t.Fatal(err)
		}
		in := models.WorkTicketInput{ExecutionID: id, TicketID: ticket.ID, WorkChatID: ticket.WorkChatID, OriginKind: ticket.OriginKind, OriginID: ticket.OriginID, MessageID: id, SubmissionID: id, ConfirmedAt: &confirmed}
		if id == "reserved" {
			in.ConfirmedAt = nil
		}
		if err := db.Create(&in).Error; err != nil {
			t.Fatal(err)
		}
	}
	inputs, err := NewWorkTicketController(db).TraceDelegations(t.Context(), models.WorkTicketInput{TicketID: "root", Generation: 2, ExecutionID: "parent", ConfirmedAt: &confirmed})
	if err != nil || len(inputs) != 2 || inputs[0].ExecutionID != "retry" || inputs[1].ExecutionID != "valid" || inputs[0].OwnerWakerID != "member" {
		t.Fatalf("delegations: %+v, %v", inputs, err)
	}
}

func TestTraceDelegationsFollowConfirmedReturnWithinSamePublicQuestion(t *testing.T) {
	db := newTestDB(t)
	confirmed := int64(100)
	parent := models.WorkTicketInput{TicketID: "root", Generation: 1, ExecutionID: "resumption", ConfirmedAt: &confirmed, OriginKind: constants.WorkTicketOriginMain, OriginID: "public", MainReplyMessageID: "question", WorkChatID: "lead", ConsumesDelegationReturns: true}
	for _, id := range []string{"question", "unrelated"} {
		initial := parent
		initial.ConsumesDelegationReturns = false
		initial.ExecutionID = id
		initial.MessageID = id
		initial.SubmissionID = id
		initial.MainReplyMessageID = id
		if err := db.Create(&initial).Error; err != nil {
			t.Fatal(err)
		}
		ticket := models.WorkTicket{ID: id, ParentTicketID: "root", ParentGeneration: 1, ParentExecutionID: id, OwnerWakerID: "member", OriginKind: constants.WorkTicketOriginMain, OriginID: "target", WorkChatID: "work"}
		input := models.WorkTicketInput{TicketID: id, ExecutionID: "child-" + id, WorkChatID: "work", ConfirmedAt: &confirmed, OriginKind: ticket.OriginKind, OriginID: "target", MessageID: id, SubmissionID: id}
		if err := db.Create(&ticket).Error; err != nil {
			t.Fatal(err)
		}
		if err := db.Create(&input).Error; err != nil {
			t.Fatal(err)
		}
	}
	got, err := NewWorkTicketController(db).TraceDelegations(t.Context(), parent)
	if err != nil || len(got) != 1 || got[0].ExecutionID != "child-question" {
		t.Fatalf("return delegation: %+v, %v", got, err)
	}
}
