package main_conversations

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/projectsource"
	"github.com/JieWaZi/NeuxBot/server/internal/teamwork"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestDefaultMainPublishesProgressAndAsksForMissingProject(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEUX_MAIN_COMBINED_FIXTURE", root)
	t.Cleanup(func() {
		for _, gate := range []string{"dispatch-missing", "finish-missing"} {
			_ = os.WriteFile(filepath.Join(root, gate), nil, 0600)
		}
	})
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := func(id, content string) MainConversationQueuedInput {
		t.Helper()
		raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
			Body: MainConversationInput{SubmissionID: id, Content: content}}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		receipt := raw.(MainConversationAcceptance).QueuedInput
		if receipt == nil {
			t.Fatal("missing queue receipt")
		}
		return *receipt
	}
	read := func() MainConversationResponse {
		t.Helper()
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	wait := func(check func(MainConversationResponse) bool) {
		t.Helper()
		waitMainQueueFixture(t, ctx, func() bool {
			if failure, err := os.ReadFile(filepath.Join(root, "dispatch-error")); err == nil {
				t.Fatalf("unexpected dispatch failure response: %s", failure)
			}
			return check(read())
		})
	}
	advance := func(gate string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, gate), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}

	origin := send("feedback", "fixture feedback missing Gateway 排查")
	wait(func(page MainConversationResponse) bool {
		if len(page.Messages) < 2 {
			return false
		}
		progress := page.Messages[1]
		if !progress.ProgressOnly || progress.ReplyToMessageID != origin.ID ||
			!strings.Contains(progress.Content, "已经开始处理") ||
			!global.ExecutionService.IsExecutionActive(origin.WorkChatID, origin.ID) {
			t.Fatalf("expected public progress during the active turn: %+v", progress)
		}
		return true
	})
	advance("dispatch-missing")
	var questionID string
	wait(func(page MainConversationResponse) bool {
		if len(page.Messages) < 3 {
			return false
		}
		question := page.Messages[2]
		if question.ReplyToMessageID != origin.ID || !strings.Contains(question.Content, "项目文件夹的完整路径") ||
			strings.Contains(question.Content, status_error.MainConversationProjectRequired.Key()) {
			t.Fatalf("expected an actionable public question: %+v", question)
		}
		questionID = question.ID
		return true
	})
	advance("finish-missing")
	wait(func(page MainConversationResponse) bool {
		return len(page.Messages) == 4 && page.Messages[3].Content == "The other check is complete."
	})

	directory := t.TempDir()
	resolvedDirectory, err := filepath.EvalSymlinks(directory)
	if err != nil {
		t.Fatal(err)
	}
	reply := send("feedback-scope", directory)
	wait(func(page MainConversationResponse) bool {
		for _, row := range page.Messages {
			if row.ID == reply.ID && row.SourceChatID != "" {
				if row.ClarificationQuestionID != questionID {
					t.Fatalf("directory reply lost its original clarification: %+v", row)
				}
				ticket, found, err := global.WorkTicketService.ForMessage(ctx, workticket.Address{Kind: constants.WorkTicketOriginMain, ID: page.ID}, row.ID)
				if err != nil {
					t.Fatal(err)
				}
				if found && !slices.Contains(ticket.AllowedDirectories, resolvedDirectory) {
					t.Fatalf("continued work lost the authorized directory: %q", ticket.AllowedDirectories)
				}
				return found
			}
		}
		return false
	})
}

func TestDefaultMainSingleTurnStreamsAndDispatchesIndependentWorkers(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 30*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	t.Setenv("NEUX_MAIN_COMBINED_FIXTURE", root)
	publicationGates := []string{"publish-first", "publish-second", "finish-publication"}
	defer func() {
		for _, name := range append(publicationGates, "finish-answer", "finish-dispatch") {
			_ = os.WriteFile(filepath.Join(root, name), nil, 0600)
		}
	}()
	const partner = "native-main-partner"
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(root, "main-delivery.db")})
	if err != nil {
		t.Fatal(err)
	}
	db, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, name := range []string{"Alpha", "Beta"} {
		project := models.Project{ID: name, Name: name}
		source, err := projectsource.Resolve(t.TempDir())
		if err != nil {
			t.Fatal(err)
		}
		if err := controllers.NewProjectSourceController(database.DB).Ensure(ctx, source); err != nil {
			t.Fatal(err)
		}
		if err := global.ProjectControllerManager.Create(ctx, project); err != nil {
			t.Fatal(err)
		}
		if err := global.ProjectControllerManager.SetSelected(ctx, partner, project.ID, true); err != nil {
			t.Fatal(err)
		}
		if err := global.ProjectControllerManager.ReplaceDirectories(ctx, project.ID, []models.ProjectDirectory{{Source: source, IsDefault: true}}); err != nil {
			t.Fatal(err)
		}
	}
	sub := global.EventHub.Subscribe(constants.MainConversationEventTopic, events.Resource{Kind: "waker", ID: partner})
	defer sub.Close()
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := func(id, text string) *MainConversationQueuedInput {
		t.Helper()
		raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
			Body: MainConversationInput{SubmissionID: id, Content: text}}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		receipt := raw.(MainConversationAcceptance).QueuedInput
		if receipt == nil || receipt.WorkChatID == "" {
			t.Fatalf("expected a direct default Chat receipt, got %+v", raw)
		}
		return receipt
	}
	read := func() MainConversationResponse {
		t.Helper()
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	writeGate := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	answer := send("combined-answer", "fixture combined answer")
	for found := false; !found; {
		select {
		case event := <-sub.Events:
			if event.Type != "main-conversations.answer" {
				continue
			}
			var payload map[string]string
			if !event.Transient || json.Unmarshal(event.Payload, &payload) != nil ||
				payload["content"] != "Hello from one turn." || payload["inputMessageId"] != answer.ID || payload["conversationId"] != read().ID {
				t.Fatalf("unexpected public preview: %+v %s", event, event.Payload)
			}
			found = true
		case <-ctx.Done():
			t.Fatal("no preview was delivered before the native turn completed")
		}
	}
	if page := read(); len(page.Messages) != 1 {
		t.Fatalf("preview must remain transient until settlement: %+v", page.Messages)
	}
	writeGate("finish-answer")
	waitMainQueueFixture(t, ctx, func() bool { return len(read().Messages) == 2 })
	selectModel := SetMainConversationSourceModel{SubjectType: "waker", SubjectID: partner,
		WorkChatID: answer.WorkChatID, Body: MainConversationSourceModelInput{Model: "fixture-alternate"}}
	if _, err := selectModel.Output(request); err != nil {
		t.Fatal(err)
	}
	waker, err := global.WakerControllerManager.Get(ctx, partner)
	if err != nil {
		t.Fatal(err)
	}
	waker.PlanBeforeLongWork = true
	if err := global.WakerControllerManager.UpdateExecutionPreferences(ctx, waker); err != nil {
		t.Fatal(err)
	}
	dispatch := send("combined-dispatch", "fixture combined dispatch for Alpha and Beta")
	if dispatch.WorkChatID != answer.WorkChatID {
		t.Fatalf("dispatch did not reuse the default source: %+v vs %+v", answer, dispatch)
	}
	var page MainConversationResponse
	waitMainQueueFixture(t, ctx, func() bool {
		if failure, err := os.ReadFile(filepath.Join(root, "dispatch-error")); err == nil {
			t.Fatalf("fixture capability call failed: %s", failure)
		}
		page = read()
		for _, pending := range page.PendingInputs {
			if pending.FailureCode != "" {
				t.Fatalf("worker did not accept its durable assignment: %+v", pending)
			}
		}
		return len(page.Messages) >= 9
	})
	assignments := map[string]models.MainConversationMessage{}
	results := map[string]models.MainConversationMessage{}
	for _, row := range page.Messages {
		if row.IsDispatchAssignment() {
			assignments[row.Content] = row.MainConversationMessage
		} else if strings.HasSuffix(row.Content, " independently verified.") {
			results[row.Content] = row.MainConversationMessage
		}
	}
	if len(assignments) != 2 || len(results) != 2 || assignments["fixture Worker Alpha"].SourceChatID == assignments["fixture Worker Beta"].SourceChatID {
		t.Fatalf("expected two independent work assignments and reports: %+v", page.Messages)
	}
	for _, name := range []string{"Alpha", "Beta"} {
		assignment := assignments["fixture Worker "+name]
		result := results[name+" independently verified."]
		planID := models.MainConversationDispatchAcknowledgmentID(assignment.ConversationID, assignment.SourceChatID, assignment.SourceExecutionID)
		plan, err := global.MainConversationService.Message(ctx, assignment.ConversationID, planID)
		if err != nil || plan.Content != fixtureDirectPlan || !plan.ProgressOnly ||
			plan.ReplyToMessageID != assignment.ID || plan.Sequence >= result.Sequence {
			t.Fatalf("expected %s plan before its worker result: %+v, %v", name, plan, err)
		}
		ticket, found, err := global.WorkTicketService.ForMessage(ctx, workticket.Address{Kind: constants.WorkTicketOriginMain, ID: assignment.ConversationID}, result.ID)
		if err != nil || !found || ticket.ID != assignment.ID || ticket.ProjectID != name ||
			assignment.ReplyToMessageID != dispatch.ID || result.ReplyToMessageID != assignment.ID ||
			result.SourceChatID != assignment.SourceChatID || result.SourceChatID == answer.WorkChatID {
			t.Fatalf("invalid %s result lineage: assignment=%+v result=%+v ticket=%+v err=%v", name, assignment, result, ticket, err)
		}
	}
	execution, err := global.ChatService.ReadExecution(ctx, answer.WorkChatID, dispatch.ID)
	if err != nil || execution.Model != "fixture-alternate" || !global.ExecutionService.IsExecutionActive(answer.WorkChatID, dispatch.ID) {
		t.Fatalf("dispatch must use the saved model and return both reports within the still active main turn: %+v %v", execution, err)
	}
	writeGate("finish-dispatch")
	waitMainQueueFixture(t, ctx, func() bool { return len(read().Messages) == 10 })
	starts, err := os.ReadFile(filepath.Join(root, "combined-turns"))
	if err != nil || strings.Count(string(starts), "default\n") != 2 ||
		strings.Count(string(starts), "worker\n") != 2 || strings.Contains(string(starts), "router") {
		t.Fatalf("expected one native main turn per input and two worker turns, got %q, %v", starts, err)
	}
	t.Log("ordinary input: 1 main turn; dispatch input: 1 main turn + 2 worker turns; 2 linked reports; 0 separate routing turns")

	alpha := assignments["fixture Worker Alpha"]
	if err := os.WriteFile(filepath.Join(root, "resume-reply"), []byte(results["Alpha independently verified."].ID), 0600); err != nil {
		t.Fatal(err)
	}
	followUp := send("combined-resume", "fixture combined resume")
	waitMainQueueFixture(t, ctx, func() bool {
		if failure, err := os.ReadFile(filepath.Join(root, "dispatch-error")); err == nil {
			t.Fatalf("fixture continuation call failed: %s", failure)
		}
		for _, row := range read().Messages {
			if row.Content != "Alpha verified the follow-up." {
				continue
			}
			address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: alpha.ConversationID}
			ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, row.ID)
			if err != nil || !found || ticket.ID != alpha.ID || ticket.Generation != 2 || row.SourceChatID != alpha.SourceChatID ||
				ticket.CurrentExecutionID != row.SourceExecutionID || followUp.WorkChatID != answer.WorkChatID {
				t.Fatalf("continuation did not reuse the assigned worker and ticket: %+v %t %v", ticket, found, err)
			}
			if global.ExecutionService.IsExecutionActive(row.SourceChatID, row.SourceExecutionID) ||
				global.ExecutionService.IsExecutionActive(followUp.WorkChatID, followUp.ID) {
				return false
			}
			finished, err := global.ChatService.ReadExecution(ctx, row.SourceChatID, row.SourceExecutionID)
			if err != nil || finished.Status != constants.ExecutionStatusCompleted {
				t.Fatalf("continued worker did not settle successfully: %+v %v", finished, err)
			}
			return true
		}
		return false
	})
	starts, err = os.ReadFile(filepath.Join(root, "combined-turns"))
	if err != nil || strings.Count(string(starts), "default\n") != 3 ||
		strings.Count(string(starts), "worker\n") != 3 || strings.Contains(string(starts), "router") {
		t.Fatalf("continuation must add one main and one worker turn, got %q, %v", starts, err)
	}
	t.Log("continuation: 1 main turn + 1 worker turn on the original Chat and ticket")

	publication := send("combined-publication", "fixture combined publication")
	publications := func() []string {
		var posts []string
		for _, row := range read().Messages {
			if row.SourceExecutionID == publication.ID && row.Role == "assistant" {
				posts = append(posts, row.Content)
			}
		}
		return posts
	}
	for i, want := range []string{"I will verify the release checks.", "Build artifacts verified.", "Rollback procedure verified."} {
		var posts []string
		waitMainQueueFixture(t, ctx, func() bool {
			posts = publications()
			return len(posts) > i
		})
		if len(posts) != i+1 || posts[i] != want || !global.ExecutionService.IsExecutionActive(answer.WorkChatID, publication.ID) {
			t.Fatalf("default Chat did not publish the expected independent update before settlement: %v", posts)
		}
		writeGate(publicationGates[i])
	}
	waitMainQueueFixture(t, ctx, func() bool {
		return !global.ExecutionService.IsExecutionActive(answer.WorkChatID, publication.ID)
	})
	finished, err := global.ChatService.ReadExecution(ctx, answer.WorkChatID, publication.ID)
	if err != nil || finished.Status != constants.ExecutionStatusCompleted || len(publications()) != 3 {
		t.Fatalf("default Chat did not settle with its three already delivered messages: %+v, %v", finished, err)
	}
	for {
		select {
		case event := <-sub.Events:
			if event.Type == "main-conversations.answer" && strings.Contains(string(event.Payload), publication.ID) {
				t.Fatal("a native final duplicated a result that was already posted")
			}
		default:
			return
		}
	}
}

func TestTeamMainPreviewRequiresCurrentMembership(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	t.Setenv("NEUX_MAIN_COMBINED_FIXTURE", root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	gate := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(root, name), nil, 0600); err != nil {
			t.Fatal(err)
		}
	}
	const team, oldLead, newLead = "preview-team", "native-main-partner", "replacement-lead"
	if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: newLead, Name: "New lead"}); err != nil {
		t.Fatal(err)
	}
	member := func(id string) models.ChannelMember {
		return models.ChannelMember{ChannelID: team, WakerID: id, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto}
	}
	channel := models.Channel{ID: team, Name: "Preview team", LeadWakerID: oldLead}
	if err := global.ChannelControllerManager.Create(ctx, channel, []models.ChannelMember{member(oldLead), member(newLead)}); err != nil {
		t.Fatal(err)
	}
	sub := global.EventHub.Subscribe(constants.MainConversationEventTopic, events.Resource{Kind: "team", ID: team})
	defer sub.Close()
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	raw, err := (&SendMainConversationMessage{SubjectType: "team", SubjectID: team,
		Body: MainConversationInput{SubmissionID: "revoke-preview", Content: "fixture combined answer wait for preview authorization"}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	queued := raw.(MainConversationAcceptance).QueuedInput
	if queued == nil {
		t.Fatalf("expected a queued default turn: %+v", raw)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		data, err := os.ReadFile(filepath.Join(root, "combined-turns"))
		return err == nil && string(data) == "default\n" && global.ExecutionService.IsExecutionActive(queued.WorkChatID, queued.ID)
	})
	locked, release, err := teamwork.Acquire(ctx, team)
	if err != nil {
		t.Fatal(err)
	}
	channel.LeadWakerID = newLead
	err = global.TransactionControllerManager.Transaction(locked, func(tx context.Context) error {
		return global.ChannelControllerManager.Update(tx, channel, []models.ChannelMember{member(newLead)})
	})
	release()
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := global.MainConversationService.PublishWithReceipt(ctx, queued.WorkChatID, queued.ID, "revoked", "not authorized", queued.ID); !util.HasStatusCode(err, status_error.AgentOperationForbidden) {
		t.Fatalf("expected durable publication to be revoked, got %v", err)
	}
	gate("allow-preview")
	gate("finish-answer")
	waitMainQueueFixture(t, ctx, func() bool {
		_, err := global.ChatService.ReadExecutionOutcome(ctx, queued.WorkChatID, queued.ID)
		return err == nil && !global.ExecutionService.IsExecutionActive(queued.WorkChatID, queued.ID)
	})
	for {
		select {
		case event := <-sub.Events:
			if event.Type == "main-conversations.answer" {
				t.Fatalf("revoked Worker emitted a transient answer: %s", event.Payload)
			}
		default:
			return
		}
	}
}

func TestTeamDirectedMemberCanDispatchOwnWorker(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	t.Setenv("NEUX_MAIN_COMBINED_FIXTURE", root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const team, member, lead = "dispatch-team", "native-main-partner", "dispatch-lead"
	if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: lead, Name: "Lead"}); err != nil {
		t.Fatal(err)
	}
	if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: team, Name: "Dispatch team", LeadWakerID: lead}, []models.ChannelMember{
		{ChannelID: team, WakerID: lead, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
		{ChannelID: team, WakerID: member, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
	}); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	raw, err := (&SendMainConversationMessage{SubjectType: "team", SubjectID: team, Body: MainConversationInput{
		SubmissionID: "member-dispatch", Content: "fixture combined pending dispatch", MemberWakerID: member,
	}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	queued := raw.(MainConversationAcceptance).QueuedInput
	if queued == nil {
		t.Fatalf("expected an accepted directed default turn: %+v", raw)
	}
	var assignment models.MainConversationMessage
	waitMainQueueFixture(t, ctx, func() bool {
		if failure, err := os.ReadFile(filepath.Join(root, "dispatch-error")); err == nil {
			t.Fatalf("directed member could not dispatch: %s", failure)
		}
		current, err := (&GetMainConversation{SubjectType: "team", SubjectID: team}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		for _, row := range current.(MainConversationResponse).Messages {
			if row.IsDispatchAssignment() {
				assignment = row.MainConversationMessage
			}
			if row.Content == "Steered task verified." {
				if assignment.SourceChatID != row.SourceChatID || assignment.SourceChatID == queued.WorkChatID ||
					assignment.SourceWakerID != member || row.SourceWakerID != member || assignment.ReplyToMessageID != queued.ID {
					t.Fatalf("unexpected directed work lineage: assignment=%+v report=%+v", assignment, row)
				}
				outcome, err := global.ChatService.ReadExecutionOutcome(ctx, row.SourceChatID, row.SourceExecutionID)
				return err == nil && outcome.Execution.Status == constants.ExecutionStatusCompleted
			}
		}
		return false
	})
}

func TestDefaultMainCanQueueContinuationBeforeWorkerAdmission(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 25*time.Second)
	defer cancel()
	t.Setenv("NEUX_MAIN_COMBINED_FIXTURE", root)
	workerRelease := make(chan struct{})
	global.ExecutionService = pendingWorkerExecution{Core: global.ExecutionService.(execution.Core), release: workerRelease}
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	const partner = "native-main-partner"
	send := func(id, content string) *MainConversationQueuedInput {
		t.Helper()
		raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: MainConversationInput{
			SubmissionID: id, Content: content,
		}}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		queued := raw.(MainConversationAcceptance).QueuedInput
		if queued == nil {
			t.Fatalf("expected a queued default turn: %+v", raw)
		}
		return queued
	}
	waitForMessage := func(content string) (message models.MainConversationMessage) {
		t.Helper()
		waitMainQueueFixture(t, ctx, func() bool {
			if failure, err := os.ReadFile(filepath.Join(root, "dispatch-error")); err == nil {
				t.Fatalf("fixture capability call failed: %s", failure)
			}
			raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
			if err != nil {
				t.Fatal(err)
			}
			for _, row := range raw.(MainConversationResponse).Messages {
				if row.Content == content {
					message = row.MainConversationMessage
					return true
				}
			}
			return false
		})
		return
	}
	send("before-admission-start", "fixture combined pending dispatch")
	assignment := waitForMessage("fixture steered task")
	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: assignment.ConversationID}
	if ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, assignment.ID); err != nil || found {
		t.Fatalf("worker should still be waiting for first admission: %+v %v %v", ticket, found, err)
	}
	raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: MainConversationInput{
		SubmissionID: "direct-before-admission", Content: "fixture direct worker follow-up", ReplyToMessageID: assignment.ID,
	}}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	direct := raw.(MainConversationAcceptance).QueuedInput
	if direct == nil || direct.WorkChatID != assignment.SourceChatID {
		t.Fatalf("direct reply did not join the original Worker queue: %+v", raw)
	}
	if err := os.WriteFile(filepath.Join(root, "resume-reply"), []byte(assignment.ID), 0600); err != nil {
		t.Fatal(err)
	}
	parent := send("before-admission-resume", "fixture combined resume")
	followUp := waitForMessage("fixture Alpha follow-up")
	if followUp.SourceChatID != assignment.SourceChatID || !followUp.IsDispatchAssignment() {
		t.Fatalf("follow-up was not queued on the original Worker: %+v", followUp)
	}
	close(workerRelease)
	directReport := waitForMessage("Worker answered the direct follow-up.")
	report := waitForMessage("Alpha verified the follow-up.")
	ticket, found, err := global.WorkTicketService.ForMessage(ctx, address, report.ID)
	if err != nil || !found || ticket.ID != assignment.ID || ticket.Generation != 3 || report.SourceChatID != assignment.SourceChatID ||
		directReport.SourceChatID != assignment.SourceChatID || directReport.ReplyToMessageID != direct.ID || directReport.Sequence >= report.Sequence {
		t.Fatalf("same Worker must accept the original request and follow-up in order: %+v %v %v", ticket, found, err)
	}
	for _, run := range [][2]string{{parent.WorkChatID, parent.ID}, {report.SourceChatID, report.SourceExecutionID}} {
		waitMainQueueFixture(t, ctx, func() bool {
			outcome, err := global.ChatService.ReadExecutionOutcome(ctx, run[0], run[1])
			return err == nil && outcome.Execution.Status == constants.ExecutionStatusCompleted
		})
	}
}

type pendingWorkerExecution struct {
	// Core 保留真实原生接纳。
	execution.Core
	// release 只阻挡第一项 Worker 工作进入接纳边界。
	release <-chan struct{}
}

func (e pendingWorkerExecution) Start(ctx context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
	if intent.Ticket.DispatchedByDefaultChat && intent.Ticket.Start {
		select {
		case <-e.release:
		case <-ctx.Done():
			return execution.AcceptedExecution{}, ctx.Err()
		}
	}
	return e.Core.Start(ctx, intent)
}
