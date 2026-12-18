package main_conversations

import (
	"context"
	"errors"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/apis/chats"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

const (
	queueFixtureGate      = "NEUX_MAIN_QUEUE_TEST_GATE"
	queueFixtureGatedWork = "gate the initial work"
)

func TestFirstMainMessageSetsUpPendingPartnerAndDeliversOriginalRequest(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		name := "new partner"
		if legacy {
			name = "old standalone setup"
		}
		t.Run(name, func(t *testing.T) {
			root := t.TempDir()
			t.Setenv("NEUX_FIRST_MESSAGE_ONBOARDING", "1")
			configureNativeMainConversationAt(t, root, "", false)
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			const partner, submission, content = "pending-partner", "first-request", "fixture persistent default first"
			oldID := requestidempotency.WakerOnboardingChatID(partner)
			if err := global.WakerControllerManager.Create(ctx, models.Waker{
				ID: partner, Name: "Pending partner", OnboardingChatID: oldID, OnboardingStatus: constants.WakerOnboardingStatusPending,
			}); err != nil {
				t.Fatal(err)
			}
			if legacy {
				directory := t.TempDir()
				if _, err := global.ChatService.CreateDormantChats(ctx, []chat.DormantChat{{Chat: models.Chat{
					ID: oldID, WakerID: partner, WorkspaceDirectory: directory, AdditionalWorkingDirectories: []string{directory},
				}}}); err != nil {
					t.Fatal(err)
				}
			}
			queue := newNativeMainQueueFixture(t, root)
			if err := queue.Open(ctx); err != nil {
				t.Fatal(err)
			}
			request, _ := gin.CreateTestContext(httptest.NewRecorder())
			request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
			send := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: MainConversationInput{SubmissionID: submission, Content: content}}
			out, err := send.Output(request)
			if err != nil {
				t.Fatal(err)
			}
			queued := out.(MainConversationAcceptance).QueuedInput
			if queued == nil || queued.Content != content || queued.WorkChatID == "" || (queued.WorkChatID == oldID) == legacy {
				t.Fatalf("original input was not held for the default source: %+v", queued)
			}
			read := func() MainConversationResponse {
				t.Helper()
				state, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
				if err != nil {
					t.Fatal(err)
				}
				return state.(MainConversationResponse)
			}
			var question string
			waitMainQueueFixture(t, ctx, func() bool {
				snapshot := read()
				if len(snapshot.PendingInputs) != 1 || snapshot.PendingInputs[0].FailureCode != "" {
					diagnostic, _ := os.ReadFile(filepath.Join(root, "worker-starts.onboarding-error"))
					t.Fatalf("original input did not stay in the queue: %+v %s", snapshot.PendingInputs, diagnostic)
				}
				source, err := global.ChatService.LoadExecutionChat(ctx, queued.WorkChatID)
				if err == nil && len(source.PendingElicitations) == 1 {
					question = source.PendingElicitations[0].ElicitationID
				}
				return question != ""
			})
			page := read()
			if page.DefaultSource == nil || page.DefaultSource.ID != queued.WorkChatID || len(page.Messages) != 2 ||
				page.Messages[0].ID != queued.ID || page.Messages[0].Content != content || page.Messages[1].Content != "正在设置伙伴" ||
				len(page.ActiveWork) != 1 || !page.ActiveWork[0].WaitingElicitation {
				t.Fatalf("setup question was not presented in main: %+v", page)
			}
			if receipt, err := global.ChatService.ReadSubmission(ctx, queued.WorkChatID, submission); err != nil || receipt != nil {
				t.Fatalf("ordinary request ran before profile was saved: %+v, %v", receipt, err)
			}
			retry, err := send.Output(request)
			if err != nil || retry.(MainConversationAcceptance).QueuedInput.ID != queued.ID {
				t.Fatalf("send replay did not retain the queued request: %+v, %v", retry, err)
			}
			_, err = (&ResolveMainConversationSourceElicitation{
				SubjectType: "waker", SubjectID: partner, WorkChatID: queued.WorkChatID, ElicitationID: question,
				Body: chats.ResolveElicitationRequest{Content: map[string]any{"role": []any{"logs"}, "style": []any{"short"}}},
			}).Output(request)
			if err != nil {
				t.Fatal(err)
			}
			waitMainQueueFixture(t, ctx, func() bool {
				page = read()
				return len(page.Messages) == 4
			})
			if page.Messages[0].ID != queued.ID || page.Messages[2].Content != "伙伴设置成功" ||
				page.Messages[3].Content != "First default answer." || page.Messages[3].ReplyToMessageID != queued.ID ||
				page.Messages[3].SourceChatID != queued.WorkChatID || len(page.Messages[1].Questions) != 1 {
				t.Fatalf("setup and original answer did not reach the same main history: %+v", page.Messages)
			}
		})
	}
}

func TestPendingWakerResumesOnboardingAfterDefaultSourceCorruption(t *testing.T) {
	root := t.TempDir()
	t.Setenv("NEUX_FIRST_MESSAGE_ONBOARDING", "1")
	store := configureNativeMainConversationAt(t, root, "", false)
	ctx, cancel := context.WithTimeout(t.Context(), 45*time.Second)
	defer cancel()
	const partner, content = "pending-partner", "fixture persistent default first"
	oldID := requestidempotency.WakerOnboardingChatID(partner)
	if err := global.WakerControllerManager.Create(ctx, models.Waker{
		ID: partner, Name: "Pending partner", OnboardingChatID: oldID, OnboardingStatus: constants.WakerOnboardingStatusPending,
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := global.MainConversationService.ReserveExactWork(ctx, "waker", partner, partner, mainconversation.DefaultWorkScope, oldID); err != nil {
		t.Fatal(err)
	}
	conv, err := global.MainConversationService.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := func(submission string, defaultView bool) *MainConversationQueuedInput {
		t.Helper()
		out, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
			Body: MainConversationInput{SubmissionID: submission, Content: content, DefaultConversation: defaultView},
		}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		queued := out.(MainConversationAcceptance).QueuedInput
		if queued == nil || queued.WorkChatID == "" {
			t.Fatalf("missing onboarding input receipt: %+v", out)
		}
		return queued
	}
	interview := func(chatID string) models.WakerOnboardingInterview {
		t.Helper()
		var question models.WakerOnboardingInterview
		waitMainQueueFixture(t, ctx, func() bool {
			waker, err := global.WakerControllerManager.Get(ctx, partner)
			if err != nil || waker.OnboardingStatus != constants.WakerOnboardingStatusPending || waker.OnboardingChatID != chatID {
				t.Fatalf("question detached from its pending partner: %+v, %v", waker, err)
			}
			chat, err := global.ChatService.LoadExecutionChat(ctx, chatID)
			if err != nil || chat.ActiveExecutionID == "" || len(chat.PendingElicitations) != 1 || waker.OnboardingInterview == nil {
				return false
			}
			question = *waker.OnboardingInterview
			if question.ChatID != chatID || question.ExecutionID != chat.ActiveExecutionID || question.ID != chat.PendingElicitations[0].ElicitationID {
				t.Fatalf("interview pointed to another source: %+v", question)
			}
			return true
		})
		return question
	}
	old := send("before-corruption", false)
	if old.WorkChatID != oldID {
		t.Fatalf("initial input should use its original source: %+v", old)
	}
	oldQuestion := interview(oldID)
	if err := global.ExecutionService.(execution.Core).CancelExecutionAndWait(ctx, oldID, oldQuestion.ExecutionID); err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		receipt, err := queue.Receipt(ctx, conv.ID, "before-corruption")
		if err != nil {
			t.Fatal(err)
		}
		return receipt.Status == constants.MainConversationInputFailed
	})
	path, err := store.LogPath(oldID)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte("broken onboarding journal\n"), 0600); err != nil {
		t.Fatal(err)
	}
	main := send("main-after-corruption", false)
	defaultInput := send("default-after-corruption", true)
	source, err := global.MainConversationService.DefaultSource(ctx, conv)
	if err != nil || source.WorkChatID == oldID || source.WorkChatID != main.WorkChatID || source.WorkChatID != defaultInput.WorkChatID {
		t.Fatalf("both entries must retain one healthy Default source: %+v, %+v, %+v, %v", source, main, defaultInput, err)
	}
	newQuestion := interview(source.WorkChatID)
	if newQuestion.ExecutionID == oldQuestion.ExecutionID {
		t.Fatalf("replacement reused the damaged execution: %+v", newQuestion)
	}
	if _, err := (&ResolveMainConversationSourceElicitation{
		SubjectType: "waker", SubjectID: partner, WorkChatID: source.WorkChatID, ElicitationID: newQuestion.ID,
		Body: chats.ResolveElicitationRequest{Content: map[string]any{"role": []any{"logs"}, "style": []any{"short"}}},
	}).Output(request); err != nil {
		t.Fatal(err)
	}
	for _, submission := range []string{"main-after-corruption", "default-after-corruption"} {
		waitMainQueueFixture(t, ctx, func() bool {
			receipt, err := queue.Receipt(ctx, conv.ID, submission)
			if err != nil || receipt.Status == constants.MainConversationInputFailed {
				t.Fatalf("replacement failed to deliver %s: %+v, %v", submission, receipt, err)
			}
			run, err := global.ChatService.ReadSubmission(ctx, source.WorkChatID, submission)
			return err == nil && run != nil && run.Status == constants.ExecutionStatusCompleted
		})
	}
	ready, err := global.WakerControllerManager.Get(ctx, partner)
	if err != nil || ready.OnboardingStatus != constants.WakerOnboardingStatusReady || ready.OnboardingChatID != source.WorkChatID || ready.OnboardingInterview != nil {
		t.Fatalf("the new interview did not finish the original partner: %+v, %v", ready, err)
	}
	oldInput, err := global.MainConversationService.Message(ctx, conv.ID, old.ID)
	if err != nil || oldInput.SourceChatID != oldID {
		t.Fatalf("replacement repointed the original input: %+v, %v", oldInput, err)
	}
}

func TestMainConversationSteersActiveDefaultTurn(t *testing.T) {
	for _, scenario := range []string{"waker", "team", "directed team", "rejected steer", "late steering authority", "dispatch from steered input"} {
		t.Run(scenario, func(t *testing.T) {
			root := t.TempDir()
			fault := ""
			if scenario == "late steering authority" {
				fault = "steering-receipt-write-failure"
			}
			configureNativeMainConversationAt(t, root, fault, true)
			var workspace string
			if scenario == "dispatch from steered input" {
				workspace = t.TempDir()
			}
			if fault == "" {
				t.Setenv("NEUX_MAIN_COMBINED_FIXTURE", root)
			}
			ctx, cancel := context.WithTimeout(t.Context(), 18*time.Second)
			defer cancel()
			subject := "native-main-partner"
			kind := "waker"
			var memberID string
			if scenario == "team" || scenario == "directed team" {
				kind = "team"
				owner := subject
				subject = "steering-team"
				members := []models.ChannelMember{
					{ChannelID: subject, WakerID: owner, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.DefaultChatPermissionLevel},
				}
				if scenario == "directed team" {
					memberID = "directed-partner"
					if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: memberID, Name: "Directed partner"}); err != nil {
						t.Fatal(err)
					}
					members = append(members, models.ChannelMember{ChannelID: subject, WakerID: memberID, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.DefaultChatPermissionLevel})
				}
				if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: subject, Name: "Steering", LeadWakerID: owner}, members); err != nil {
					t.Fatal(err)
				}
			}
			queue := newNativeMainQueueFixture(t, root)
			if err := queue.Open(ctx); err != nil {
				t.Fatal(err)
			}
			request, _ := gin.CreateTestContext(httptest.NewRecorder())
			request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
			conv, err := global.MainConversationService.Ensure(ctx, kind, subject)
			if err != nil {
				t.Fatal(err)
			}
			send := func(key, content string) string {
				t.Helper()
				result, err := (&SendMainConversationMessage{SubjectType: kind, SubjectID: subject, Body: MainConversationInput{SubmissionID: key, Content: content, MemberWakerID: memberID}}).Output(request)
				if err != nil {
					t.Fatal(err)
				}
				queued := result.(MainConversationAcceptance).QueuedInput
				if queued == nil || queued.MemberWakerID != memberID {
					t.Fatalf("missing durable input receipt or its member: %+v", result)
				}
				return queued.ID
			}
			first := send("greeting", "fixture steer greeting")
			var sourceID string
			waitMainQueueFixture(t, ctx, func() bool {
				row, err := global.MainConversationService.Message(ctx, conv.ID, first)
				if err != nil || row.AdmissionPending {
					return false
				}
				sourceID = row.SourceChatID
				return global.ExecutionService.IsExecutionActive(sourceID, first)
			})
			content := "fixture steer identity"
			if scenario == "rejected steer" {
				content += " rejected"
			}
			if workspace != "" {
				content += " dispatch `" + workspace + "`"
			}
			second := send("identity", content)
			if replay := send("identity", content); replay != second {
				t.Fatalf("retry changed the steered input identity: %q", replay)
			}
			if workspace != "" {
				resolvedWorkspace, err := filepath.EvalSymlinks(workspace)
				if err != nil {
					t.Fatal(err)
				}
				waitMainQueueFixture(t, ctx, func() bool {
					row, err := global.MainConversationService.Message(ctx, conv.ID, second)
					return err == nil && row.SourceExecutionID == first && !row.AdmissionPending
				})
				if err := os.WriteFile(filepath.Join(root, "steered-dispatch-origin"), []byte(second+"\n"+workspace), 0600); err != nil {
					t.Fatal(err)
				}
				waitMainQueueFixture(t, ctx, func() bool {
					if failure, err := os.ReadFile(filepath.Join(root, "dispatch-error")); err == nil {
						t.Fatalf("dispatch for steered input failed: %s", failure)
					}
					rows, _, err := global.MainConversationService.Messages(ctx, conv.ID, 0, 10)
					if err != nil {
						t.Fatal(err)
					}
					for _, row := range rows {
						if row.IsDispatchAssignment() && row.ReplyToMessageID != second {
							t.Fatalf("work was assigned to the wrong public input: %+v", row)
						}
						if row.Content == "Steered task verified." && row.SourceChatID != sourceID {
							source, err := global.ChatService.LoadExecutionChat(ctx, row.SourceChatID)
							if err != nil || len(source.AdditionalWorkingDirectories) != 1 || source.AdditionalWorkingDirectories[0] != resolvedWorkspace {
								t.Fatalf("worker did not inherit the directory selected in the steered input: %v, %v", source.AdditionalWorkingDirectories, err)
							}
							run, err := global.ChatService.ReadExecution(ctx, row.SourceChatID, row.SourceExecutionID)
							return err == nil && run.Status == constants.ExecutionStatusCompleted
						}
					}
					return false
				})
				waitMainQueueFixture(t, ctx, func() bool {
					return !global.ExecutionService.IsExecutionActive(sourceID, first)
				})
				settled, err := global.ChatService.ReadExecutionOutcome(ctx, sourceID, first)
				if err != nil || settled.Execution.Status != constants.ExecutionStatusCompleted {
					t.Fatalf("steered dispatch settled as %s (%s): %v", settled.Execution.Status, settled.FailureCode, err)
				}
				return
			}
			var publication []models.MainConversationMessage
			if scenario == "rejected steer" {
				waitMainQueueFixture(t, ctx, func() bool {
					status, err := queue.Receipt(ctx, conv.ID, "identity")
					if err != nil || status.Status == constants.MainConversationInputFailed {
						t.Fatalf("rejected steering did not fall back: %s, %v", status.ErrorCode, err)
					}
					row, err := global.MainConversationService.Message(ctx, conv.ID, second)
					return err == nil && row.SourceExecutionID == second && !row.AdmissionPending && status.Status == constants.MainConversationInputAccepted
				})
				return
			}
			if fault == "" {
				waitMainQueueFixture(t, ctx, func() bool {
					row, err := global.MainConversationService.Message(ctx, conv.ID, second)
					return err == nil && !row.AdmissionPending && row.SourceExecutionID == first
				})
				if err := os.WriteFile(filepath.Join(root, "steered-answer"), nil, 0600); err != nil {
					t.Fatal(err)
				}
			}
			waitMainQueueFixture(t, ctx, func() bool {
				status, err := queue.Receipt(ctx, conv.ID, "identity")
				if err != nil || status.Status == constants.MainConversationInputFailed {
					t.Fatalf("steering input did not settle: %s, %v", status.ErrorCode, err)
				}
				publication, _, err = global.MainConversationService.Messages(ctx, conv.ID, 0, 10)
				if err != nil {
					t.Fatal(err)
				}
				if status.Status != constants.MainConversationInputAccepted {
					return false
				}
				if fault != "" {
					run, err := global.ChatService.ReadExecutionOutcome(ctx, sourceID, first)
					return len(publication) == 2 && err == nil && run.Execution.ErrorCode == status_error.ConversationReplyDeliveryFailed.Key()
				}
				return len(publication) == 3
			})
			if publication[0].ID != first || publication[1].ID != second || publication[1].SourceExecutionID != first ||
				publication[0].MemberWakerID != memberID || publication[1].MemberWakerID != memberID ||
				fault == "" && (publication[2].Content != "Hello, I am your fixture partner." || publication[2].SourceExecutionID != first) {
				t.Fatalf("steering did not persist both inputs and the answer in one turn: %+v", publication)
			}
			if receipt, err := global.ChatService.ReadSubmission(ctx, sourceID, "identity"); err != nil || receipt != nil {
				t.Fatalf("steering created an extra execution: %+v, %v", receipt, err)
			}
			source, err := (&GetMainConversationSource{SubjectType: kind, SubjectID: subject, WorkChatID: sourceID}).Output(request)
			if err != nil {
				t.Fatal(err)
			}
			triggers := source.(MainConversationSourceResponse).InputTriggers
			if len(triggers) != 2 || triggers[0].PublicMessageID != first || triggers[1].PublicMessageID != second {
				t.Fatalf("source history lost the public inputs of the shared turn: %+v", triggers)
			}
		})
	}
}

func TestMainConversationQueueAcceptsBothSendEntriesWhileWorkerActive(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	gate := filepath.Join(root, "release-worker")
	t.Setenv(queueFixtureGate, gate)
	t.Cleanup(func() { _ = os.WriteFile(gate, nil, 0600) })
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
		Body: MainConversationInput{SubmissionID: "first", Content: queueFixtureGatedWork, StartWork: true}}
	initial, err := send.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	first := initial.(MainConversationAcceptance)
	if first.QueuedInput == nil || first.QueuedInput.WorkChatID != "" || first.QueuedInput.SourceMessageID != "" {
		t.Fatalf("first routed message did not yield its original source-less receipt: %+v", first)
	}
	conv, err := global.MainConversationService.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	var sourceID string
	startFile := filepath.Join(root, "worker-starts")
	workerStarts := func() int {
		data, _ := os.ReadFile(startFile)
		return strings.Count(string(data), "worker\n")
	}
	waitMainQueueFixture(t, ctx, func() bool {
		message, err := global.MainConversationService.Message(ctx, conv.ID, first.QueuedInput.ID)
		if err == nil && !message.AdmissionPending {
			sourceID = message.SourceChatID
		}
		return sourceID != "" && workerStarts() == 1
	})
	send.Body = MainConversationInput{SubmissionID: "from-main", Content: "queued from the main conversation", ReplyToMessageID: first.QueuedInput.ID}
	mainResult, err := send.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	main := mainResult.(MainConversationAcceptance).QueuedInput
	sourceSend := SendMainConversationSourceMessage{SubjectType: "waker", SubjectID: partner, WorkChatID: sourceID,
		Body: chats.SendMessageRequest{SubmissionID: "from-source", MessageRequest: chats.MessageRequest{Text: "queued from source", RuntimeID: "codex", PermissionLevel: constants.DefaultChatPermissionLevel}}}
	sourceResult, err := sourceSend.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	source := sourceResult.(MainConversationSourceAcceptance).QueuedInput
	if main == nil || source == nil || main.ID == source.ID || main.WorkChatID != sourceID || source.WorkChatID != sourceID {
		t.Fatalf("expected two stable receipts for the original Chat, got %+v, %+v", main, source)
	}
	replayed, err := send.Output(request)
	if err != nil || replayed.(MainConversationAcceptance).QueuedInput.ID != main.ID {
		t.Fatalf("main retry did not return the first receipt: %+v, %v", replayed, err)
	}
	send.Body.Content += " different"
	if _, err := send.Output(request); !util.HasStatusCode(err, status_error.CreateRequestConflict) {
		t.Fatalf("conflicting retry = %v", err)
	}
	get := GetMainConversation{SubjectType: "waker", SubjectID: partner}
	snapshot := func() MainConversationResponse {
		t.Helper()
		result, err := get.Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return result.(MainConversationResponse)
	}
	pending := snapshot().PendingInputs
	if len(pending) != 1 || pending[0].ID != main.ID || workerStarts() != 1 {
		t.Fatalf("main queue should only show the public input: %+v", pending)
	}
	sourcePage, err := (&GetMainConversationSource{SubjectType: "waker", SubjectID: partner, WorkChatID: sourceID}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	privatePending := sourcePage.(MainConversationSourceResponse).PendingInputs
	if len(privatePending) != 1 || privatePending[0].ID != source.ID || !privatePending[0].PrivateSource {
		t.Fatalf("source queue should show its own pending input: %+v", privatePending)
	}
	for _, submission := range []string{"from-main", "from-source"} {
		execution, err := global.ChatService.ReadSubmission(ctx, sourceID, submission)
		if err != nil || execution != nil {
			t.Fatalf("unexpected execution while original process owns input: %+v, %v", execution, err)
		}
	}
	if err := os.WriteFile(gate, nil, 0600); err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		for _, submission := range []string{"from-main", "from-source"} {
			receipt, err := queue.Receipt(ctx, conv.ID, submission)
			if err != nil || receipt.Status == constants.MainConversationInputFailed {
				t.Fatalf("unexpected queued follow-up result for %q: %s, %v", submission, receipt.ErrorCode, err)
			}
		}
		page := snapshot()
		return len(page.PendingInputs) == 0 && workerStarts() == 3
	})
	assertInputs := func() {
		t.Helper()
		page := snapshot()
		want := []*MainConversationQueuedInput{main, source}
		found := 0
		for _, item := range page.Messages {
			if item.ID == source.ID {
				t.Fatalf("source-only input leaked into main: %+v", item)
			}
			if item.ID != main.ID {
				continue
			}
			if item.Content != main.Content || item.SourceChatID != sourceID || item.SourceMessageID != main.SourceMessageID {
				t.Fatalf("unexpected public input: %+v", item)
			}
			found++
		}
		if found != 1 {
			t.Fatalf("public history only has %d admitted inputs", found)
		}
		history, err := global.ChatService.ReadMessageTimeline(ctx, sourceID, 0, 0, 100)
		if err != nil {
			t.Fatal(err)
		}
		var originalUsers, originalAnswers []string
		for _, item := range history.Resources {
			if item.Content == queueFixtureGatedWork && item.Role == constants.MessageRoleUser {
				originalUsers = append(originalUsers, item.ID)
			}
			if item.ID == first.QueuedInput.ID && item.Role == constants.MessageRoleAssistant {
				originalAnswers = append(originalAnswers, item.ID)
			}
		}
		if len(originalUsers) != 1 || len(originalAnswers) != 1 || originalUsers[0] == originalAnswers[0] {
			t.Fatalf("initial routed Worker collided with its user input: users=%v answers=%v", originalUsers, originalAnswers)
		}
		found = 0
		for _, item := range history.Resources {
			if item.ID != main.SourceMessageID && item.ID != source.SourceMessageID {
				continue
			}
			if found >= len(want) || item.ID != want[found].SourceMessageID ||
				item.Role != constants.MessageRoleUser || item.Content != want[found].Content {
				t.Fatalf("unexpected source input: %+v", item)
			}
			found++
		}
		if found != len(want) || workerStarts() != 3 {
			t.Fatalf("source history has %d admitted inputs after %d Worker starts", found, workerStarts())
		}
	}
	assertInputs()
}

func TestMainConversationRichScopeClarificationDoesNotShareQueuedRouterSeat(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	t.Setenv(nativeRouterFixtureRoot, root)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	defer func() { _ = os.WriteFile(filepath.Join(root, "release-router"), nil, 0600) }()
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	const partner = "native-main-partner"
	send := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
		Body: MainConversationInput{SubmissionID: "plain", Content: "router fixture first project", StartWork: true}}
	if raw, err := send.Output(request); err != nil || raw.(MainConversationAcceptance).QueuedInput == nil {
		t.Fatalf("cannot hold a queued Router turn: %+v %v", raw, err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		_, err := os.Stat(filepath.Join(root, "router-entered"))
		return err == nil
	})
	richCtx, cancelRich := context.WithTimeout(ctx, 2*time.Second)
	defer cancelRich()
	request.Request = request.Request.WithContext(richCtx)
	send.Body = MainConversationInput{SubmissionID: "rich", Message: &chats.MessageRequest{
		Text: "router fixture second project", SkillIDs: []string{"skill-for-clarification"}, RuntimeID: "codex", PermissionLevel: constants.PermissionLevelAuto,
	}}
	if _, err := send.Output(request); !util.HasStatusCode(err, status_error.MainConversationProjectRequired) {
		t.Fatalf("rich input lost its normal synchronous scope-clarification result: %v", err)
	}
}

func TestMainConversationQueueContinuesAfterPrecommitRejection(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	const rejected = "rejected-before-commit"
	global.ExecutionService = rejectingQueueExecution{Core: global.ExecutionService.(execution.Core), submissionID: rejected}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := SendMainConversationMessage{SubjectType: "waker", SubjectID: "native-main-partner",
		Body: MainConversationInput{SubmissionID: "first", Content: "Wait for the initial work to settle"}}
	value, err := send.Output(request)
	if err != nil {
		t.Fatal(err)
	}
	first := value.(MainConversationAcceptance)
	work := first.Message.SourceChatID
	waitMainQueueFixture(t, ctx, func() bool { return !global.ExecutionService.IsExecutionActive(work, first.ExecutionID) })
	queue := newNativeMainQueueFixture(t, root)
	const next = "next-valid-input"
	for _, submission := range []string{rejected, next} {
		send.Body = MainConversationInput{SubmissionID: submission, Content: submission, ReplyToMessageID: first.Message.ID}
		value, err := send.Output(request)
		if err != nil {
			t.Fatal(err)
		}
		if queued := value.(MainConversationAcceptance).QueuedInput; queued == nil || queued.WorkChatID != work {
			t.Fatalf("unexpected receipt for %s: %+v", submission, queued)
		}
	}
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		receipt, err := queue.Receipt(ctx, first.Message.ConversationID, rejected)
		if err != nil {
			t.Fatal(err)
		}
		switch receipt.Status {
		case constants.MainConversationInputUncertain:
			t.Fatalf("precommit rejection was recorded as an uncertain send: %+v", receipt)
		case constants.MainConversationInputFailed:
			if receipt.ErrorCode != status_error.WorkTicketCannotContinue.Key() {
				t.Fatalf("unexpected rejection: %+v", receipt)
			}
			return true
		}
		return false
	})
	waitMainQueueFixture(t, ctx, func() bool {
		receipt, err := queue.Receipt(ctx, first.Message.ConversationID, next)
		if err != nil {
			t.Fatal(err)
		}
		return receipt.Status == constants.MainConversationInputAccepted
	})
	if receipt, err := global.ChatService.ReadSubmission(ctx, work, rejected); err != nil || receipt != nil {
		t.Fatalf("rejected input reached the native journal: %+v, %v", receipt, err)
	}
}

type rejectingQueueExecution struct {
	// Core 运行真实的原生接纳路径。
	execution.Core
	// submissionID 只拒绝本次测试的原提交。
	submissionID string
}

func (e rejectingQueueExecution) Start(ctx context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
	if intent.Input.SubmissionID == e.submissionID {
		outer := intent.AdmissionBoundary
		intent.AdmissionBoundary = func(ctx context.Context, _ func(context.Context) error) error {
			// 模拟原消息预留成功后，实际原生批次提交前工单授权失效。
			return outer.Commit(ctx, func(context.Context) error { return status_error.WorkTicketCannotContinue })
		}
	}
	return e.Core.Start(ctx, intent)
}

func newNativeMainQueueFixture(t *testing.T, root string) *mainconversation.InputQueue {
	t.Helper()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(root, "main-delivery.db")})
	if err != nil {
		t.Fatal(err)
	}
	db, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Close() })
	layout, err := chatstorage.NewLayout(global.Config.ManagedFilesDirectory)
	if err != nil {
		t.Fatal(err)
	}
	queue := global.NewMainConversationInputQueue(controllers.NewMainConversationInputController(database.DB), layout)
	previous := global.MainConversationInputQueue
	global.MainConversationInputQueue = queue
	t.Cleanup(func() {
		queue.Close()
		global.MainConversationInputQueue = previous
	})
	return queue
}

func waitMainQueueFixture(t *testing.T, ctx context.Context, check func() bool) {
	t.Helper()
	ticker := time.NewTicker(10 * time.Millisecond)
	defer ticker.Stop()
	for !check() {
		select {
		case <-ctx.Done():
			t.Fatal("timed out waiting for native queue fixture")
		case <-ticker.C:
		}
	}
}

func releaseMainQueueFixtureWorker(t *testing.T, body string) {
	gate := os.Getenv(queueFixtureGate)
	if gate == "" || !strings.Contains(body, queueFixtureGatedWork) {
		return
	}
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	waitMainQueueFixture(t, ctx, func() bool {
		_, err := os.Stat(gate)
		return err == nil || !errors.Is(err, os.ErrNotExist)
	})
}
