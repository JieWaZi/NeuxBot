package workticket_test

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
)

func TestDelegationReturnsOnlyToDirectParentsAndFencesConclusion(t *testing.T) {
	ctx := t.Context()
	db, service, origin := newTicketChat(t, nil)
	root := admit(t, service, ticketInput(origin, "root"))
	for _, row := range []any{
		&models.Waker{ID: "b-lead", Name: "B Lead"}, &models.Waker{ID: "c", Name: "C"},
		&models.Channel{ID: "b", Name: "Team B", LeadWakerID: "b-lead"},
		&models.MainConversation{ID: "main-b", SubjectType: "team", SubjectID: "b"},
		&models.MainConversation{ID: "main-c", SubjectType: "waker", SubjectID: "c"},
		&models.MainConversation{ID: "main-a", SubjectType: "waker", SubjectID: "owner"},
		&models.MainConversationWork{ConversationID: "main-b", WorkChatID: "work-b", WakerID: "b-lead", ScopeKey: "b"},
		&models.MainConversationWork{ConversationID: "main-c", WorkChatID: "work-c", WakerID: "c", ScopeKey: "c"},
		&models.MainConversationWork{ConversationID: "main-a", WorkChatID: "work-a", WakerID: "owner", ScopeKey: "a"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	makeChild := func(parent workticket.Binding, input workticket.DelegationInput) models.WorkTicket {
		t.Helper()
		child, err := service.Delegate(ctx, parent, input)
		if err != nil {
			t.Fatal(err)
		}
		return child
	}
	start := func(child models.WorkTicket) workticket.Binding {
		t.Helper()
		if err := db.Create(&models.Chat{ID: child.WorkChatID, WakerID: child.OwnerWakerID, HiddenFromWakerHistory: true}).Error; err != nil {
			t.Fatal(err)
		}
		return admit(t, service, workticket.Admission{Address: workticket.Address{Kind: child.OriginKind, ID: child.OriginID},
			TicketID: child.ID, WorkChatID: child.WorkChatID, MessageID: child.ID, SourceMessageID: child.ID,
			ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: "original", OwnerKind: child.OwnerKind, OwnerID: child.OwnerID,
			OwnerWakerID: child.OwnerWakerID, PermissionLevel: child.PermissionLevel})
	}
	bInput := workticket.DelegationInput{RequestID: "b", Target: workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "main-b"},
		OwnerKind: "team", OwnerID: "b", OwnerWakerID: "b-lead", WorkChatID: "work-b", Content: "Coordinate the fixture findings."}
	bInput.Model = &models.WakerDefaultModel{RuntimeID: "codex", AccountID: "system", Model: "complex-model", Reasoning: "high"}
	requestedB := workticket.DelegationInput{RequestID: bInput.RequestID, OwnerKind: bInput.OwnerKind, OwnerID: bInput.OwnerID, Content: bInput.Content, Difficulty: "complex"}
	requestedB.ResolveTarget = func(context.Context) (workticket.DelegationInput, error) { return bInput, nil }
	b := makeChild(root, requestedB)
	if b.DelegationDifficulty != "complex" || b.DelegationModel == nil || *b.DelegationModel != *bInput.Model {
		t.Fatalf("configured tier was not frozen: %+v", b)
	}
	requestedB.ResolveTarget = func(context.Context) (workticket.DelegationInput, error) {
		t.Error("replay resolved the team again after the original acceptance")
		return workticket.DelegationInput{}, status_error.ChannelLeadInvalid
	}
	if duplicate := makeChild(root, requestedB); duplicate.ID != b.ID || duplicate.OwnerWakerID != bInput.OwnerWakerID || duplicate.DelegationModel == nil || *duplicate.DelegationModel != *bInput.Model {
		t.Fatal("same delegation did not return the original acceptance")
	}
	conflict := requestedB
	conflict.Content = "Changed task"
	if _, err := service.Delegate(ctx, root, conflict); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("changed payload reused receipt: %v", err)
	}
	conflict = requestedB
	conflict.Difficulty = "extreme"
	if _, err := service.Delegate(ctx, root, conflict); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("changed difficulty reused receipt: %v", err)
	}
	bindingB := start(b)
	cInput := workticket.DelegationInput{RequestID: "c", Target: workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "main-c"},
		OwnerKind: "waker", OwnerID: "c", OwnerWakerID: "c", WorkChatID: "work-c", Content: "Return the fixture observation.", PermissionLevel: constants.PermissionLevelAuto}
	c := makeChild(bindingB, cInput)
	queuedChildren, err := service.PendingDelegations(ctx, "", 10)
	if err != nil || len(queuedChildren) != 1 || queuedChildren[0].Ticket.ID != c.ID || queuedChildren[0].Ticket.PermissionLevel != constants.PermissionLevelAuto {
		t.Fatalf("configured permission was changed while queued: %+v, %v", queuedChildren, err)
	}
	bindingC := start(c)
	cycle := cInput
	cycle.Target.ID, cycle.OwnerID, cycle.OwnerWakerID, cycle.WorkChatID, cycle.RequestID = "main-a", "owner", "owner", "work-a", "cycle"
	if _, err := service.Delegate(ctx, bindingC, cycle); !errors.Is(err, status_error.WorkTicketCannotContinue) {
		t.Fatalf("delegation loop allowed: %v", err)
	}
	result := workticket.ReportInput{RequestID: "done", Kind: "completed", Content: "Verified result."}
	var public int
	publish := func(context.Context, models.WorkTicket, string) (string, error) {
		public++
		return root.ExecutionID, nil
	}
	for _, pending := range []workticket.Binding{root, bindingB} {
		if _, err := service.Report(ctx, pending, result, publish); !errors.Is(err, status_error.WorkTicketCannotContinue) {
			t.Fatalf("unsettled direct children did not fence completion: %v", err)
		}
	}
	stale := bindingC
	stale.Generation++
	if _, err := service.Report(ctx, stale, result, publish); !errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
		t.Fatalf("stale child reported: %v", err)
	}
	if err := db.Model(&models.Channel{}).Where("id = ?", "b").Update("lead_waker_id", "owner").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := service.Report(ctx, bindingC, result, publish); !errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
		t.Fatalf("child could report through revoked parent authority: %v", err)
	}
	if err := db.Model(&models.Channel{}).Where("id = ?", "b").Update("lead_waker_id", "b-lead").Error; err != nil {
		t.Fatal(err)
	}
	question, err := service.Report(ctx, bindingC, workticket.ReportInput{RequestID: "which-fixture", Kind: "waiting", Content: "Which fixture should I use?"}, nil)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.ReplyToDelegation(ctx, root, "outside-question", question.ID, "wrong parent"); !errors.Is(err, status_error.WorkTicketAttemptUnavailable) {
		t.Fatalf("grandparent could answer a child question: %v", err)
	}
	answer, err := service.ReplyToDelegation(ctx, bindingB, "answer-c", question.ID, "Use fixture Alpha")
	if err != nil {
		t.Fatal(err)
	}
	if replay, err := service.ReplyToDelegation(ctx, bindingB, "answer-c", question.ID, answer.Content); err != nil || replay.ID != answer.ID {
		t.Fatalf("private answer retry changed the pending receipt: %+v %v", replay, err)
	}
	if _, err := service.ReplyToDelegation(ctx, bindingB, "answer-c", question.ID, "a different answer"); !errors.Is(err, status_error.CreateRequestConflict) {
		t.Fatalf("a changed answer reused the known request key: %v", err)
	}
	var launches []workticket.DelegationReplyLaunch
	collect := func(launch workticket.DelegationReplyLaunch) error {
		launches = append(launches, launch)
		return nil
	}
	if err := service.ReadyDelegationReplies(ctx, collect); err != nil || len(launches) != 0 {
		t.Fatalf("child reply was launched before its original turn finished: %+v %v", launches, err)
	}
	if err := service.FinishTurn(ctx, bindingC, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	if err := service.ReadyDelegationReplies(ctx, collect); err != nil || len(launches) != 1 || launches[0].Reply.ID != answer.ID {
		t.Fatalf("original child answer not ready: %+v %v", launches, err)
	}
	prior := bindingC
	child := launches[0].Ticket
	bindingC = admit(t, service, workticket.Admission{Address: cInput.Target, TicketID: child.ID, WorkChatID: child.WorkChatID,
		MessageID: answer.ID, SourceMessageID: "private-answer-input", ExecutionID: answer.ID, SubmissionID: answer.ID, SubmissionHash: "answer-input",
		OwnerKind: child.OwnerKind, OwnerID: child.OwnerID, OwnerWakerID: child.OwnerWakerID, PermissionLevel: child.PermissionLevel,
		ResumeAfterExecutionID: prior.ExecutionID, DelegationReplyID: answer.ID})
	if err := service.ReadyDelegationReplies(ctx, collect); err != nil || len(launches) != 1 {
		t.Fatalf("confirmed answer remained queued again: %+v %v", launches, err)
	}
	receipt, err := service.Report(ctx, bindingC, result, publish)
	if err != nil {
		t.Fatal(err)
	}
	if duplicate, err := service.Report(ctx, bindingC, result, publish); err != nil || !duplicate.Replayed || duplicate.ID != receipt.ID {
		t.Fatalf("child result was not idempotent: %+v, %v", duplicate, err)
	}
	if reports, err := service.DelegationReports(ctx, root, ""); err != nil || len(reports) != 0 {
		t.Fatalf("grandchild skipped direct return: %+v, %v", reports, err)
	}
	if reports, err := service.DelegationReports(ctx, bindingB, ""); err != nil || len(reports) != 2 ||
		(reports[0].ID != receipt.ID && reports[1].ID != receipt.ID) {
		t.Fatalf("direct parent did not receive the original question and the child result: %+v, %v", reports, err)
	}
	if _, err := service.Report(ctx, bindingB, result, publish); err != nil {
		t.Fatal(err)
	}
	if reports, err := service.DelegationReports(ctx, root, ""); err != nil || len(reports) != 1 || reports[0].TicketID != b.ID {
		t.Fatalf("root did not get only Team B's result: %+v, %v", reports, err)
	}
	if _, err := service.Report(ctx, root, result, publish); err != nil || public != 1 {
		t.Fatalf("root did not publish exactly one final report: %d, %v", public, err)
	}
}

func TestDelegationFailureSchedulesDirectParent(t *testing.T) {
	for _, mode := range []string{"execution failed", "reply startup rejected", "question without answer"} {
		questionOnly := mode != "execution failed"
		ctx := t.Context()
		db, service, origin := newTicketChat(t, nil)
		root := admit(t, service, ticketInput(origin, "parent"))
		for _, row := range []any{
			&models.Waker{ID: "other", Name: "Other"},
			&models.MainConversation{ID: "private-target", SubjectType: "waker", SubjectID: "other"},
			&models.MainConversationWork{ConversationID: "private-target", WorkChatID: "private-work", WakerID: "other", ScopeKey: "delegation"},
			&models.Chat{ID: "private-work", WakerID: "other", HiddenFromWakerHistory: true},
		} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "private-target"}
		child, err := service.Delegate(ctx, root, workticket.DelegationInput{RequestID: "direct", Target: address,
			OwnerKind: "waker", OwnerID: "other", OwnerWakerID: "other", WorkChatID: "private-work", Content: "Inspect fixture", QuestionOnly: questionOnly})
		if err != nil {
			t.Fatal(err)
		}
		started := admit(t, service, workticket.Admission{Address: address, TicketID: child.ID, WorkChatID: child.WorkChatID, MessageID: child.ID,
			SourceMessageID: child.ID, ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: "child", OwnerKind: "waker", OwnerID: "other",
			OwnerWakerID: "other", PermissionLevel: child.PermissionLevel})
		wait := workticket.ReportInput{RequestID: "ask", Kind: "waiting", Content: "Which fixture should I use?"}
		if _, err := service.Report(ctx, started, wait, nil); err != nil {
			t.Fatal(err)
		}
		returns, err := service.DelegationReports(ctx, root, "")
		if err != nil || len(returns) != 1 || returns[0].Status != constants.WorkTicketStatusWaiting || returns[0].Content != wait.Content {
			t.Fatalf("waiting question did not reach the direct parent: %+v %v", returns, err)
		}
		if mode == "reply startup rejected" {
			if _, err := service.ReplyToDelegation(ctx, root, "answer", returns[0].ID, "Use fixture Alpha."); err != nil {
				t.Fatal(err)
			}
		}
		if err := service.FinishTurn(ctx, root, constants.ExecutionStatusCompleted); err != nil {
			t.Fatal(err)
		}
		if ready, err := service.ReadyDelegationParents(ctx, "", 10); err != nil || len(ready) != 0 {
			t.Fatalf("pending question released the dependency: %+v %v", ready, err)
		}
		status := constants.ExecutionStatusFailed
		if questionOnly {
			status = constants.ExecutionStatusCompleted
		}
		if err := service.FinishTurn(ctx, started, status); err != nil {
			t.Fatal(err)
		}
		if mode == "reply startup rejected" {
			var launch workticket.DelegationReplyLaunch
			if err := service.ReadyDelegationReplies(ctx, func(candidate workticket.DelegationReplyLaunch) error {
				launch = candidate
				return nil
			}); err != nil || launch.Ticket.ID != child.ID {
				t.Fatalf("private reply not ready: %+v %v", launch, err)
			}
			if settled, err := service.BlockRejectedDelegationReply(ctx, launch, status_error.DatabaseBusy); err != nil || settled {
				t.Fatalf("transient failure unexpectedly ended the reply: %t %v", settled, err)
			}
			for range 2 {
				if settled, err := service.BlockRejectedDelegationReply(ctx, launch, status_error.RuntimeProtocolIncompatible); err != nil || !settled {
					t.Fatalf("private reply failure did not settle idempotently: %t %v", settled, err)
				}
			}
			if err := service.ReadyDelegationReplies(ctx, func(workticket.DelegationReplyLaunch) error {
				t.Fatal("failed reply was dispatched again")
				return nil
			}); err != nil {
				t.Fatal(err)
			}
		}
		if mode == "question without answer" {
			ready, err := service.ReadyDelegationParents(ctx, "", 10)
			if err != nil || len(ready) != 1 || ready[0].QuestionID != returns[0].ID {
				t.Fatalf("question did not wake the parent: %+v %v", ready, err)
			}
			id := workticket.DelegationQuestionExecutionID(ready[0].Ticket, ready[0].QuestionID)
			intent := ticketInput(origin, id)
			intent.ExecutionID = id
			intent.TicketID, intent.ResumeAfterExecutionID, intent.DelegationQuestionID = root.Ticket.ID, root.ExecutionID, ready[0].QuestionID
			resumed, err := service.PrepareAdmission(ctx, intent)
			if err != nil {
				t.Fatal(err)
			}
			reserved, err := service.ReadyDelegationParents(ctx, "", 10)
			if err != nil || len(reserved) != 1 || reserved[0].Ticket.PendingExecutionID != id || len(reserved[0].Reports) != 0 {
				t.Fatalf("reserved question wake did not remain available for reconciliation: %+v %v", reserved, err)
			}
			if err := service.ConfirmAdmission(ctx, resumed); err != nil {
				t.Fatal(err)
			}
			if err := service.FinishTurn(ctx, resumed, constants.ExecutionStatusCompleted); err != nil {
				t.Fatal(err)
			}
		}
		ready, err := service.ReadyDelegationParents(ctx, "", 10)
		if err != nil || len(ready) != 1 || len(ready[0].Reports) != 1 ||
			ready[0].Reports[0].Status != constants.WorkTicketStatusBlocked || ready[0].Reports[0].Content == "" {
			t.Fatalf("parent did not receive the terminal failure for %s: %+v %v", mode, ready, err)
		}
		if mode == "question without answer" && !strings.Contains(ready[0].Reports[0].Content, "did not provide the required information") {
			t.Fatalf("unanswered question returned the wrong reason: %+v", ready[0].Reports[0])
		}
	}
}

func TestDelegationParallelRequiredChildFailurePreventsParentCompletion(t *testing.T) {
	ctx := t.Context()
	db, service, origin := newTicketChat(t, nil)
	parent := admit(t, service, ticketInput(origin, "parent"))
	start := func(owner string) workticket.Binding {
		t.Helper()
		conversationID, chatID := "private-"+owner, "work-"+owner
		for _, row := range []any{
			&models.Waker{ID: owner, Name: owner},
			&models.MainConversation{ID: conversationID, SubjectType: "waker", SubjectID: owner},
			&models.MainConversationWork{ConversationID: conversationID, WorkChatID: chatID, WakerID: owner, ScopeKey: "delegation"},
			&models.Chat{ID: chatID, WakerID: owner, HiddenFromWakerHistory: true},
		} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: conversationID}
		child, err := service.Delegate(ctx, parent, workticket.DelegationInput{RequestID: owner, Target: address,
			OwnerKind: "waker", OwnerID: owner, OwnerWakerID: owner, WorkChatID: chatID, Content: "Verify the fixture."})
		if err != nil {
			t.Fatal(err)
		}
		return admit(t, service, workticket.Admission{Address: address, TicketID: child.ID, WorkChatID: chatID,
			MessageID: child.ID, SourceMessageID: child.ID, ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: "child",
			OwnerKind: "waker", OwnerID: owner, OwnerWakerID: owner, PermissionLevel: child.PermissionLevel})
	}
	successful, failed := start("successful"), start("failed")
	result := workticket.ReportInput{RequestID: "final", Kind: "completed", Content: "Verified result."}
	success, err := service.Report(ctx, successful, result, nil)
	if err != nil {
		t.Fatal(err)
	}
	if err := service.FinishTurn(ctx, successful, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	if err := service.FinishTurn(ctx, failed, constants.ExecutionStatusFailed); err != nil {
		t.Fatal(err)
	}
	reports, err := service.DelegationReports(ctx, parent, "")
	if err != nil || len(reports) != 2 {
		t.Fatalf("parent did not retain both direct outcomes: %+v %v", reports, err)
	}
	byChild := make(map[string]models.WorkTicketReport, len(reports))
	for _, report := range reports {
		byChild[report.TicketID] = report
	}
	if byChild[successful.Ticket.ID].ID != success.ID || byChild[successful.Ticket.ID].Status != constants.WorkTicketStatusCompleted ||
		byChild[failed.Ticket.ID].Status != constants.WorkTicketStatusBlocked || byChild[failed.Ticket.ID].ExecutionID != failed.ExecutionID {
		t.Fatalf("parent received wrong child outcomes: %+v", reports)
	}
	publish := func(context.Context, models.WorkTicket, string) (string, error) {
		t.Fatal("parent published a conclusion despite the failed sibling")
		return "", nil
	}
	if _, err := service.Report(ctx, parent, result, publish); !errors.Is(err, status_error.WorkTicketCannotContinue) {
		t.Fatalf("failed required sibling did not fence the parent conclusion: %v", err)
	}
	if err := service.FinishTurn(ctx, parent, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	if ready, err := service.ReadyDelegationParents(ctx, "", 10); err != nil || len(ready) != 1 || len(ready[0].Reports) != 2 {
		t.Fatalf("mixed outcomes did not wake the parent with both results: %+v %v", ready, err)
	}
	wake := ticketInput(origin, "return-mixed-results")
	wake.TicketID, wake.ResumeAfterExecutionID = parent.Ticket.ID, parent.ExecutionID
	parent = admit(t, service, wake)
	if _, err := service.Report(ctx, parent, result, publish); !errors.Is(err, status_error.WorkTicketCannotContinue) {
		t.Fatalf("required failure stopped fencing completion on the parent wake: %v", err)
	}
}

func TestDelegationRetryDoesNotReceivePreviouslyConsumedFailure(t *testing.T) {
	ctx := t.Context()
	db, service, origin := newTicketChat(t, nil)
	parent := admit(t, service, ticketInput(origin, "original"))
	target := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "member-main"}
	for _, row := range []any{
		&models.Waker{ID: "member", Name: "Member"},
		&models.MainConversation{ID: target.ID, SubjectType: "waker", SubjectID: "member"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	delegate := func(parent workticket.Binding, key string) workticket.Binding {
		t.Helper()
		workChat := key + "-work"
		for _, row := range []any{
			&models.MainConversationWork{ConversationID: target.ID, WorkChatID: workChat, WakerID: "member", ScopeKey: key},
			&models.Chat{ID: workChat, WakerID: "member", HiddenFromWakerHistory: true},
		} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		child, err := service.Delegate(ctx, parent, workticket.DelegationInput{RequestID: key, Target: target,
			OwnerKind: "waker", OwnerID: "member", OwnerWakerID: "member", WorkChatID: workChat, Content: "Verify the fixture."})
		if err != nil {
			t.Fatal(err)
		}
		return admit(t, service, workticket.Admission{Address: target, TicketID: child.ID, WorkChatID: workChat,
			MessageID: child.ID, SourceMessageID: child.ID, ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: key,
			OwnerKind: child.OwnerKind, OwnerID: child.OwnerID, OwnerWakerID: child.OwnerWakerID, PermissionLevel: child.PermissionLevel})
	}
	wake := func(parent workticket.Binding, key string, child workticket.Binding, want constants.WorkTicketStatus) (workticket.Binding, models.WorkTicketReport) {
		t.Helper()
		if err := service.FinishTurn(ctx, parent, constants.ExecutionStatusCompleted); err != nil {
			t.Fatal(err)
		}
		ready, err := service.ReadyDelegationParents(ctx, "", 10)
		if err != nil || len(ready) != 1 || len(ready[0].Reports) != 1 ||
			ready[0].Reports[0].TicketID != child.Ticket.ID || ready[0].Reports[0].Status != want {
			t.Fatalf("wrong child outcomes after %s: %+v, %v", key, ready, err)
		}
		in := ticketInput(origin, key)
		in.TicketID, in.ResumeAfterExecutionID = parent.Ticket.ID, parent.ExecutionID
		return admit(t, service, in), ready[0].Reports[0]
	}

	failed := delegate(parent, "old")
	if err := service.FinishTurn(ctx, failed, constants.ExecutionStatusFailed); err != nil {
		t.Fatal(err)
	}
	resumed, oldReport := wake(parent, "returned-old", failed, constants.WorkTicketStatusBlocked)
	if _, err := service.Report(ctx, resumed, workticket.ReportInput{RequestID: "blocked", Kind: "blocked", Content: "Missing result."}, noDelivery); err != nil {
		t.Fatal(err)
	}
	if err := service.FinishTurn(ctx, resumed, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}

	retry := ticketInput(origin, "retry")
	retry.TicketID = parent.Ticket.ID
	followUp := admit(t, service, retry)
	if followUp.Generation != parent.Generation {
		t.Fatalf("retry must reproduce the same attempt, got generation %d", followUp.Generation)
	}
	succeeded := delegate(followUp, "new")
	result := workticket.ReportInput{RequestID: "done", Kind: "completed", Content: "Verified result."}
	if _, err := service.Report(ctx, succeeded, result, nil); err != nil {
		t.Fatal(err)
	}
	followUp, latestReport := wake(followUp, "returned-new", succeeded, constants.WorkTicketStatusCompleted)
	if reports, err := service.DelegationReports(ctx, followUp, ""); err != nil || len(reports) != 1 || reports[0].ID != latestReport.ID {
		t.Fatalf("unfiltered return lookup included consumed work: %+v, %v", reports, err)
	}
	if reports, err := service.DelegationReports(ctx, followUp, oldReport.ID); err != nil || len(reports) != 1 || reports[0].ID != oldReport.ID {
		t.Fatalf("explicit historical report became unavailable: %+v, %v", reports, err)
	}
	if _, err := service.Report(ctx, followUp, result, noDelivery); err != nil {
		t.Fatalf("consumed failure prevented the retry from completing: %v", err)
	}
}

func TestDelegationLaunchRejectionReachesMainConversation(t *testing.T) {
	t.Run("unavailable model", func(t *testing.T) {
		checkDelegationLaunchRejection(t, status_error.RuntimeModelSelectionFailed, "could not select an available model")
	})
	t.Run("unsupported execution policy", func(t *testing.T) {
		checkDelegationLaunchRejection(t, status_error.RuntimePolicyUnsupported, "does not support the required execution policy")
	})
	t.Run("other startup failure", func(t *testing.T) {
		checkDelegationLaunchRejection(t, status_error.RuntimeProtocolIncompatible, "could not start the delegated work")
	})
}

func checkDelegationLaunchRejection(t *testing.T, cause error, reason string) {
	t.Helper()
	ctx := t.Context()
	db, service, _ := newTicketChat(t, nil)
	origin := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "main-owner"}
	target := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "main-recipient"}
	if err := db.Model(&models.Chat{}).Where("id = ?", "chat").UpdateColumn("hidden_from_waker_history", true).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range []any{
		&models.Waker{ID: "recipient", Name: "Recipient"},
		&models.MainConversation{ID: origin.ID, SubjectType: "waker", SubjectID: "owner"},
		&models.MainConversation{ID: target.ID, SubjectType: "waker", SubjectID: "recipient"},
		&models.MainConversationWork{ConversationID: origin.ID, WorkChatID: "chat", WakerID: "owner", ScopeKey: "parent"},
		&models.MainConversationWork{ConversationID: target.ID, WorkChatID: "reserved-child", WakerID: "recipient", ScopeKey: "delegation"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	root := admit(t, service, ticketInput(origin, "parent"))
	child, err := service.Delegate(ctx, root, workticket.DelegationInput{RequestID: "rejected", Target: target,
		OwnerKind: "waker", OwnerID: "recipient", OwnerWakerID: "recipient", WorkChatID: "reserved-child", Content: "Inspect the fixture."})
	if err != nil {
		t.Fatal(err)
	}
	launches, err := service.PendingDelegations(ctx, "", 10)
	if err != nil || len(launches) != 1 {
		t.Fatalf("pending delegation: %+v %v", launches, err)
	}
	if errors.Is(cause, status_error.RuntimeProtocolIncompatible) {
		_, err := service.PrepareAdmission(ctx, workticket.Admission{Address: target, TicketID: child.ID, WorkChatID: child.WorkChatID,
			MessageID: child.ID, SourceMessageID: child.ID, ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: "reserved",
			OwnerKind: child.OwnerKind, OwnerID: child.OwnerID, OwnerWakerID: child.OwnerWakerID, PermissionLevel: child.PermissionLevel})
		if err != nil {
			t.Fatal(err)
		}
		if settled, err := service.BlockRejectedDelegation(ctx, launches[0], cause); err != nil || settled {
			t.Fatalf("ambiguous admission was treated as a rejection: %v %v", settled, err)
		}
		reserved, err := service.Delegation(ctx, child.ID)
		if err != nil || reserved.PendingExecutionID != child.ID {
			t.Fatalf("expected original reservation: %+v %v", reserved, err)
		}
		if err := service.ReconcileDelegationAdmission(ctx, reserved, func(_ context.Context, chatID, submissionID string) (*models.Execution, error) {
			if chatID != child.WorkChatID || submissionID != child.ID {
				t.Fatalf("checked the wrong reservation: %s %s", chatID, submissionID)
			}
			return nil, nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if settled, err := service.BlockRejectedDelegation(ctx, launches[0], cause); err != nil || !settled {
			t.Fatalf("definite launch rejection was not settled: settled=%v err=%v", settled, err)
		}
	}
	if queued, err := service.PendingDelegations(ctx, "", 10); err != nil || len(queued) != 0 {
		t.Fatalf("definite launch rejection was queued again: %+v %v", queued, err)
	}
	if err := service.FinishTurn(ctx, root, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	ready, err := service.ReadyDelegationParents(ctx, "", 10)
	if err != nil || len(ready) != 1 || len(ready[0].Reports) != 1 || ready[0].Reports[0].TicketID != child.ID ||
		!strings.Contains(ready[0].Reports[0].Content, reason) {
		t.Fatalf("unstarted failure did not reach the parent: %+v %v", ready, err)
	}
	intent := ticketInput(origin, "failure-reply")
	intent.TicketID, intent.ResumeAfterExecutionID = root.Ticket.ID, root.ExecutionID
	resumed := admit(t, service, intent)
	var published int
	if err := service.ReportNativeFinal(ctx, resumed, func(context.Context) (string, error) {
		return "The assistant could not start the delegated work. The requested result is still unavailable.", nil
	}, func(_ context.Context, ticket models.WorkTicket, _, content string) (string, error) {
		if ticket.OriginID != origin.ID || ticket.ID != root.Ticket.ID || !strings.Contains(content, "result is still unavailable") {
			t.Fatalf("failure reply used the wrong target or content: %+v %q", ticket, content)
		}
		published++
		return "public-failure-reply", nil
	}); err != nil {
		t.Fatal(err)
	}
	ticket, found, err := service.ForMessage(ctx, origin, root.Ticket.ID)
	if err != nil || !found || published != 1 || ticket.Status != constants.WorkTicketStatusBlocked || ticket.AwaitingDelegationReturns {
		t.Fatalf("parent did not report the failure and retain a blocked task: %+v %d %v", ticket, published, err)
	}
}

func TestDelegationWakeNativeFailurePublishesOnce(t *testing.T) {
	ctx := t.Context()
	db, service, origin := newTicketChat(t, nil)
	parent := admit(t, service, ticketInput(origin, "parent"))
	target := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "recipient-main"}
	for _, row := range []any{
		&models.Waker{ID: "recipient", Name: "Recipient"},
		&models.MainConversation{ID: target.ID, SubjectType: "waker", SubjectID: "recipient"},
		&models.MainConversationWork{ConversationID: target.ID, WorkChatID: "child-work", WakerID: "recipient", ScopeKey: "delegation"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	child, err := service.Delegate(ctx, parent, workticket.DelegationInput{RequestID: "child", Target: target,
		OwnerKind: "waker", OwnerID: "recipient", OwnerWakerID: "recipient", WorkChatID: "child-work", Content: "Inspect the fixture."})
	if err != nil {
		t.Fatal(err)
	}
	if settled, err := service.BlockRejectedDelegation(ctx, workticket.DelegationLaunch{Ticket: child}, status_error.RuntimeUnavailable); err != nil || !settled {
		t.Fatalf("unavailable runtime did not settle: %v %v", settled, err)
	}
	if err := service.FinishTurn(ctx, parent, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	ready, err := service.ReadyDelegationParents(ctx, "", 10)
	if err != nil || len(ready) != 1 {
		t.Fatalf("ready to resume: %+v %v", ready, err)
	}
	var notices int
	for range 2 {
		settled, err := service.BlockRejectedDelegationWake(ctx, ready[0], status_error.RuntimeUnavailable,
			"Unable to start the follow-up.", func(_ context.Context, binding workticket.Binding, report models.WorkTicketReport) (string, error) {
				if binding.ExecutionID != parent.ExecutionID || report.TicketID != parent.Ticket.ID {
					t.Fatalf("pre-admission failure invented a source: %+v %+v", binding, report)
				}
				notices++
				return parent.ExecutionID, nil
			})
		if err != nil || !settled {
			t.Fatalf("rejected wake was not settled: %v %v", settled, err)
		}
	}
	if notices != 1 {
		t.Fatalf("pre-admission failure delivered %d times", notices)
	}
	// 另一张独立父单仍可正常接纳续跑，接纳后失败沿自己的新执行交付。
	parent = admit(t, service, ticketInput(origin, "independent-parent"))
	child, err = service.Delegate(ctx, parent, workticket.DelegationInput{RequestID: "child", Target: target,
		OwnerKind: "waker", OwnerID: "recipient", OwnerWakerID: "recipient", WorkChatID: "child-work", Content: "Inspect the fixture."})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := service.BlockRejectedDelegation(ctx, workticket.DelegationLaunch{Ticket: child}, status_error.RuntimeUnavailable); err != nil {
		t.Fatal(err)
	}
	if err := service.FinishTurn(ctx, parent, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	intent := ticketInput(origin, "resume")
	intent.TicketID, intent.ResumeAfterExecutionID = parent.Ticket.ID, parent.ExecutionID
	resumed := admit(t, service, intent)
	const content = "I couldn't complete this work after delegation."
	var published int
	for range 2 {
		if err := service.ReportFailedDelegationWake(ctx, resumed, content, func(_ context.Context, ticket models.WorkTicket, report models.WorkTicketReport) (string, error) {
			if ticket.ID != parent.Ticket.ID || report.ID == "" || report.Content != content {
				t.Fatalf("wrong failure report: %+v %+v", ticket, report)
			}
			published++
			return resumed.ExecutionID, nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	if published != 1 {
		t.Fatalf("failure delivered %d times", published)
	}
}

func TestDelegationResumeFindsFinalBeyondReportHistoryLimit(t *testing.T) {
	ctx := t.Context()
	db, service, origin := newTicketChat(t, nil)
	root := admit(t, service, ticketInput(origin, "parent"))
	for _, row := range []any{
		&models.Waker{ID: "other", Name: "Other"},
		&models.MainConversation{ID: "private-target", SubjectType: "waker", SubjectID: "other"},
		&models.MainConversationWork{ConversationID: "private-target", WorkChatID: "private-work", WakerID: "other", ScopeKey: "delegation"},
		&models.Chat{ID: "private-work", WakerID: "other", HiddenFromWakerHistory: true},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "private-target"}
	child, err := service.Delegate(ctx, root, workticket.DelegationInput{RequestID: "direct", Target: address,
		OwnerKind: "waker", OwnerID: "other", OwnerWakerID: "other", WorkChatID: "private-work", Content: "Inspect fixture"})
	if err != nil {
		t.Fatal(err)
	}
	started := admit(t, service, workticket.Admission{Address: address, TicketID: child.ID, WorkChatID: child.WorkChatID, MessageID: child.ID,
		SourceMessageID: child.ID, ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: "child", OwnerKind: "waker", OwnerID: "other",
		OwnerWakerID: "other", PermissionLevel: child.PermissionLevel})
	final, err := service.Report(ctx, started, workticket.ReportInput{RequestID: "final", Kind: "completed", Content: "Verified result."}, nil)
	if err != nil {
		t.Fatal(err)
	}
	// All historical IDs sort ahead of the final, the harmful ordering for a limited general listing.
	rows := make([]models.WorkTicketReport, 115)
	for i := range rows {
		id := fmt.Sprintf("%032x", i)
		rows[i] = models.WorkTicketReport{ID: id, MessageID: id, TicketID: child.ID, ExecutionID: started.ExecutionID,
			Status: constants.WorkTicketStatusBlocked, Content: "Prior blocker"}
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.FinishTurn(ctx, root, constants.ExecutionStatusFailed); err != nil {
		t.Fatal(err)
	}
	ready, err := service.ReadyDelegationParents(ctx, "", 10)
	if err != nil || len(ready) != 1 || ready[0].QuestionID != "" || len(ready[0].Reports) != 1 || ready[0].Reports[0].ID != final.ID {
		t.Fatalf("authoritative final hidden by report history: %+v %v", ready, err)
	}
	resumed := admit(t, service, workticket.Admission{Address: origin, TicketID: root.Ticket.ID, WorkChatID: root.WorkChatID, MessageID: "resume-id",
		SourceMessageID: "resume-source", ExecutionID: "resume-id", SubmissionID: "resume-id", SubmissionHash: "resume", OwnerKind: root.Ticket.OwnerKind,
		OwnerID: root.Ticket.OwnerID, OwnerWakerID: root.Ticket.OwnerWakerID, PermissionLevel: root.Ticket.PermissionLevel,
		ProjectID: root.Ticket.ProjectID, ProjectScope: root.Ticket.ProjectScope, AllowedDirectories: root.Ticket.AllowedDirectories,
		ResumeAfterExecutionID: root.ExecutionID})
	if rows, err := service.DelegationReports(ctx, resumed, final.ID); err != nil || len(rows) != 1 || rows[0].ID != final.ID {
		t.Fatalf("resumed direct parent cannot retrieve exact full final: %+v %v", rows, err)
	}
}

func TestTeamMainDelegationRequiresCurrentMembership(t *testing.T) {
	ctx := t.Context()
	db, service, _ := newTicketChat(t, nil)
	const main = constants.WorkTicketOriginMain
	for _, row := range []any{
		&models.Waker{ID: "member", Name: "Member"},
		&models.Channel{ID: "team", Name: "Team", LeadWakerID: "owner"},
		&models.MainConversation{ID: "team-main", SubjectType: "team", SubjectID: "team"},
		&models.MainConversation{ID: "member-main", SubjectType: "waker", SubjectID: "member"},
		&models.MainConversationWork{ConversationID: "team-main", WorkChatID: "root-work", WakerID: "owner", ScopeKey: "root"},
		&models.MainConversationWork{ConversationID: "member-main", WorkChatID: "member-work", WakerID: "member", ScopeKey: "member"},
		&models.Chat{ID: "root-work", WakerID: "owner", HiddenFromWakerHistory: true},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	root := admit(t, service, workticket.Admission{Address: workticket.Address{Kind: main, ID: "team-main"}, WorkChatID: "root-work", MessageID: "team-root", SourceMessageID: "source", ExecutionID: "run", SubmissionID: "sub", SubmissionHash: "digest", OwnerKind: "team", OwnerID: "team", OwnerWakerID: "owner", PermissionLevel: constants.PermissionLevelAuto})
	in := workticket.DelegationInput{RequestID: "request", Target: workticket.Address{Kind: main, ID: "member-main"}, OwnerKind: "waker", OwnerID: "member", OwnerWakerID: "member", WorkChatID: "member-work", Content: "Check the fixture"}
	if _, err := service.Delegate(ctx, root, in); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("out of team assignment: %v", err)
	}
	member := models.ChannelMember{ChannelID: "team", WakerID: "member"}
	if err := db.Create(&member).Error; err != nil {
		t.Fatal(err)
	}
	child, err := service.Delegate(ctx, root, in)
	if err != nil {
		t.Fatal(err)
	}
	if child.PermissionLevel != constants.PermissionLevelFullAccess {
		t.Fatalf("new delegation uses unexpected permission: %v", child.PermissionLevel)
	}
	if err := db.Delete(&member).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := service.Delegation(ctx, child.ID); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("removed member can still launch: %v", err)
	}
}

func TestDelegationSettlesChildTerminals(t *testing.T) {
	for _, outcome := range []string{"cancel-native", "stop-ticket", "stop-before-start", "transfer-before-start", "report-blocked", "no-result", "progress-only", "plain-result", "progress-matches-final", "reported-result", "missing-result-receipt"} {
		t.Run(outcome, func(t *testing.T) {
			ctx := t.Context()
			db, ticketService, origin := newTicketChat(t, nil)
			parent := admit(t, ticketService, ticketInput(origin, "parent"))
			target := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "recipient-main"}
			for _, row := range []any{
				&models.Waker{ID: "recipient", Name: "Recipient"},
				&models.MainConversation{ID: target.ID, SubjectType: "waker", SubjectID: "recipient"},
				&models.MainConversationWork{ConversationID: target.ID, WorkChatID: "child-work", WakerID: "recipient", ScopeKey: "delegation"},
				&models.Chat{ID: "child-work", WakerID: "recipient", HiddenFromWakerHistory: true},
			} {
				if err := db.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			child, err := ticketService.Delegate(ctx, parent, workticket.DelegationInput{RequestID: "ask", Target: target, OwnerKind: "waker", OwnerID: "recipient", OwnerWakerID: "recipient", WorkChatID: "child-work", Content: "Inspect fixture."})
			if err != nil {
				t.Fatal(err)
			}
			var binding workticket.Binding
			if outcome != "stop-before-start" && outcome != "transfer-before-start" {
				binding = admit(t, ticketService, workticket.Admission{Address: target, TicketID: child.ID, WorkChatID: child.WorkChatID, MessageID: child.ID, SourceMessageID: child.ID, ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: "child", OwnerKind: "waker", OwnerID: "recipient", OwnerWakerID: "recipient", PermissionLevel: child.PermissionLevel})
			}
			if err := ticketService.FinishTurn(ctx, parent, constants.ExecutionStatusCompleted); err != nil {
				t.Fatal(err)
			}
			status := constants.ExecutionStatusCompleted
			switch outcome {
			case "cancel-native":
				status = constants.ExecutionStatusCanceled
			case "stop-ticket", "stop-before-start":
				if _, err := ticketService.Stop(ctx, target, child.ID); err != nil {
					t.Fatal(err)
				}
				status = constants.ExecutionStatusCanceled
			case "transfer-before-start":
				for _, row := range []any{
					&models.Waker{ID: "replacement", Name: "Replacement"},
					&models.MainConversation{ID: "replacement-main", SubjectType: "waker", SubjectID: "replacement"},
					&models.MainConversationWork{ConversationID: "replacement-main", WorkChatID: "replacement-work", WakerID: "replacement", ScopeKey: "transfer"},
				} {
					if err := db.Create(row).Error; err != nil {
						t.Fatal(err)
					}
				}
				transfer, err := ticketService.Transfer(ctx, workticket.TransferInput{Address: target, TicketID: child.ID,
					ExpectedGeneration: 0, RequestID: "reassign", OwnerKind: "waker", OwnerID: "replacement",
					OwnerWakerID: "replacement", WorkChatID: "replacement-work", Content: "Continue the inspection."})
				if err != nil || transfer.Generation != 1 {
					t.Fatalf("unstarted delegation could not be reassigned: %+v %v", transfer, err)
				}
				launches, err := ticketService.PendingTransfers(ctx, "", 10)
				if err != nil || len(launches) != 1 {
					t.Fatalf("transfer launch: %+v %v", launches, err)
				}
				if settled, err := ticketService.BlockTransfer(ctx, launches[0], status_error.RuntimeAuthRequired); err != nil || !settled {
					t.Fatalf("failed transfer did not settle: %v %v", settled, err)
				}
			case "report-blocked":
				if _, err := ticketService.Report(ctx, binding, workticket.ReportInput{RequestID: "blocked", Kind: "blocked", Content: "The required material is inaccessible."}, nil); err != nil {
					t.Fatal(err)
				}
			case "progress-only":
				if _, err := ticketService.Report(ctx, binding, workticket.ReportInput{RequestID: "progress", Kind: "progress", Content: "Started inspecting."}, nil); err != nil {
					t.Fatal(err)
				}
			case "plain-result", "progress-matches-final":
				const answer = "Simple factual answer."
				if outcome == "progress-matches-final" {
					if _, err := ticketService.Report(ctx, binding, workticket.ReportInput{RequestID: "progress", Kind: "progress", Content: answer}, nil); err != nil {
						t.Fatal(err)
					}
				}
				if err := ticketService.ReportNativeFinal(ctx, binding, func(context.Context) (string, error) {
					t.Fatal("a child turn tried to use its final prose as a report")
					return answer, nil
				}, func(context.Context, models.WorkTicket, string, string) (string, error) {
					t.Fatal("child unexpectedly posted in public conversation")
					return "", nil
				}); err != nil {
					t.Fatal(err)
				}
			case "reported-result", "missing-result-receipt":
				report, err := ticketService.Report(ctx, binding, workticket.ReportInput{
					RequestID: "done", Kind: "completed", Content: "Verified result.",
				}, nil)
				if err != nil || report.ID == "" || report.MessageID != report.ID {
					t.Fatalf("child result has no receipt: %+v %v", report, err)
				}
				if outcome == "missing-result-receipt" {
					if err := db.Delete(&models.WorkTicketReport{}, "id = ?", report.ID).Error; err != nil {
						t.Fatal(err)
					}
				}
			}
			if binding.ExecutionID != "" {
				if err := ticketService.FinishTurn(ctx, binding, status); err != nil {
					t.Fatal(err)
				}
			}
			ready, err := ticketService.ReadyDelegationParents(ctx, "", 10)
			if err != nil {
				t.Fatal(err)
			}
			if len(ready) != 1 {
				t.Fatalf("parent has %d eligible resume(s), expected one", len(ready))
			}
			if outcome == "no-result" || outcome == "progress-only" || outcome == "plain-result" || outcome == "progress-matches-final" {
				if len(ready[0].Reports) != 1 || ready[0].Reports[0].Status != constants.WorkTicketStatusBlocked ||
					!strings.Contains(ready[0].Reports[0].Content, "without a result") {
					t.Fatalf("missing result did not become a terminal failure: %+v", ready[0].Reports)
				}
			}
			if outcome == "reported-result" && (len(ready[0].Reports) != 1 || ready[0].Reports[0].Status != constants.WorkTicketStatusCompleted ||
				ready[0].Reports[0].Content != "Verified result.") {
				t.Fatalf("committed result did not reach the parent: %+v", ready[0].Reports)
			}
			if outcome == "missing-result-receipt" && (len(ready[0].Reports) != 1 || ready[0].Reports[0].Status != constants.WorkTicketStatusBlocked ||
				!strings.Contains(ready[0].Reports[0].Content, "could not be verified")) {
				t.Fatalf("missing receipt did not become a terminal failure: %+v", ready[0].Reports)
			}
		})
	}
}

func TestDelegationDoesNotPoisonQueueOnMembershipRevocation(t *testing.T) {
	ctx := t.Context()
	db, svc, _ := newTicketChat(t, nil)
	const main = constants.WorkTicketOriginMain
	member := &models.ChannelMember{ChannelID: "team", WakerID: "member"}
	for _, row := range []any{
		&models.Waker{ID: "member", Name: "Member"},
		&models.Channel{ID: "team", Name: "Team", LeadWakerID: "owner"},
		member,
		&models.MainConversation{ID: "team-main", SubjectType: "team", SubjectID: "team"},
		&models.MainConversation{ID: "member-main", SubjectType: "waker", SubjectID: "member"},
		&models.MainConversationWork{ConversationID: "team-main", WorkChatID: "root-work", WakerID: "owner", ScopeKey: "root"},
		&models.MainConversationWork{ConversationID: "member-main", WorkChatID: "member-work", WakerID: "member", ScopeKey: "member"},
		&models.Chat{ID: "root-work", WakerID: "owner", HiddenFromWakerHistory: true},
		&models.Chat{ID: "member-work", WakerID: "member", HiddenFromWakerHistory: true},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	root := admit(t, svc, workticket.Admission{Address: workticket.Address{Kind: main, ID: "team-main"}, WorkChatID: "root-work", MessageID: "team-root", SourceMessageID: "source", ExecutionID: "run", SubmissionID: "sub", SubmissionHash: "digest", OwnerKind: "team", OwnerID: "team", OwnerWakerID: "owner", PermissionLevel: constants.PermissionLevelAuto})
	address := workticket.Address{Kind: main, ID: "member-main"}
	child, err := svc.Delegate(ctx, root, workticket.DelegationInput{RequestID: "request", Target: address, OwnerKind: "waker", OwnerID: "member", OwnerWakerID: "member", WorkChatID: "member-work", Content: "Check the fixture"})
	if err != nil {
		t.Fatal(err)
	}
	binding := admit(t, svc, workticket.Admission{Address: address, TicketID: child.ID, WorkChatID: child.WorkChatID, MessageID: child.ID, SourceMessageID: child.ID, ExecutionID: child.ID, SubmissionID: child.ID, SubmissionHash: "child", OwnerKind: "waker", OwnerID: "member", OwnerWakerID: "member", PermissionLevel: child.PermissionLevel})
	if _, err := svc.Report(ctx, binding, workticket.ReportInput{RequestID: "question", Kind: "waiting", Content: "Which evidence should I check?"}, nil); err != nil {
		t.Fatal(err)
	}
	if err := svc.FinishTurn(ctx, root, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	if err := svc.FinishTurn(ctx, binding, constants.ExecutionStatusCompleted); err != nil {
		t.Fatal(err)
	}
	if ready, err := svc.ReadyDelegationParents(ctx, "", 10); err != nil || len(ready) != 1 {
		t.Fatalf("control: question should schedule root, got %d %v", len(ready), err)
	}
	if err := db.Delete(member).Error; err != nil {
		t.Fatal(err)
	}
	ready, err := svc.ReadyDelegationParents(ctx, "", 10)
	if err != nil || len(ready) != 1 || ready[0].QuestionID != "" || len(ready[0].Reports) != 1 ||
		ready[0].Reports[0].Status != constants.WorkTicketStatusBlocked || !strings.Contains(ready[0].Reports[0].Content, "no longer has permission") {
		t.Fatalf("revoked child did not return the host blocker: %+v %v", ready, err)
	}
}
