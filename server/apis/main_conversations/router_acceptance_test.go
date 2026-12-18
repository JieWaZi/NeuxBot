package main_conversations

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/apis/chats"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/requestidempotency"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/execution"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

const nativeRouterFixtureRoot = "NEUX_MAIN_ROUTER_TEST_ROOT"

func TestMainConversationAcceptsWhileNativeRouterIsBlockedAndContinuesSameSession(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	t.Setenv(nativeRouterFixtureRoot, root)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	release := filepath.Join(root, "release-router")
	var requests sync.WaitGroup
	defer func() {
		_ = os.WriteFile(release, nil, 0600)
		requests.Wait()
	}()

	const partner = "native-main-partner"
	firstRequest, cancelFirst := context.WithCancel(ctx)
	defer cancelFirst()
	first := sendNativeRouterFixture(&requests, firstRequest, partner, "router-first", "router fixture first", true)
	waitMainQueueFixture(t, ctx, func() bool {
		_, err := os.Stat(filepath.Join(root, "router-entered"))
		return err == nil
	})
	firstReceipt := requireNativeRouterReceipt(t, first)
	cancelFirst()
	secondReceipt := requireNativeRouterReceipt(t, sendNativeRouterFixture(&requests, ctx, partner, "router-second", "router fixture second", true))
	retry := requireNativeRouterReceipt(t, sendNativeRouterFixture(&requests, ctx, partner, "router-first", "router fixture first", true))
	if firstReceipt.ID == secondReceipt.ID || retry.ID != firstReceipt.ID {
		t.Fatalf("unexpected pending input identities: first=%+v second=%+v replay=%+v", firstReceipt, secondReceipt, retry)
	}
	snapshot := func() MainConversationResponse {
		httpCtx, _ := gin.CreateTestContext(httptest.NewRecorder())
		httpCtx.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(httpCtx)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	pending := snapshot().PendingInputs
	if len(pending) != 2 || pending[0].ID != firstReceipt.ID || pending[1].ID != secondReceipt.ID {
		t.Fatalf("blocked Router did not leave two durable pending inputs: %+v", pending)
	}
	if err := os.WriteFile(release, nil, 0600); err != nil {
		t.Fatal(err)
	}

	var page MainConversationResponse
	waitMainQueueFixture(t, ctx, func() bool {
		page = snapshot()
		return len(page.Messages) >= 4 && len(page.PendingInputs) == 0
	})
	if len(page.Messages) != 4 || page.Messages[0].ID != firstReceipt.ID || page.Messages[2].ID != secondReceipt.ID ||
		page.Messages[1].Content != "First answer." || page.Messages[1].ReplyToMessageID != firstReceipt.ID ||
		page.Messages[3].Content != "Same native session." || page.Messages[3].ReplyToMessageID != secondReceipt.ID ||
		page.Messages[1].SourceChatID != "" || page.Messages[3].SourceChatID != "" {
		t.Fatalf("expected two ordered direct answers on one native session, got %+v", page.Messages)
	}
}

func TestMainConversationRouterContinuesCompletedWorkWithoutQuote(t *testing.T) {
	for _, mode := range []string{"queued", "direct"} {
		t.Run(mode, func(t *testing.T) {
			root := t.TempDir()
			configureNativeMainConversationAt(t, root, "", true)
			ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
			defer cancel()
			var queue *mainconversation.InputQueue
			if mode == "queued" {
				queue = newNativeMainQueueFixture(t, root)
				if err := queue.Open(ctx); err != nil {
					t.Fatal(err)
				}
			}
			request, _ := gin.CreateTestContext(httptest.NewRecorder())
			request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
			const partner = "native-main-partner"
			raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
			if err != nil {
				t.Fatal(err)
			}
			conv := raw.(MainConversationResponse).MainConversation
			address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: conv.ID}
			sendInput := func(body MainConversationInput) string {
				t.Helper()
				if queue != nil {
					return enqueueLegacyRoutingFixture(t, ctx, conv, body).ID
				}
				raw, err := (&SendMainConversationMessage{
					SubjectType: "waker", SubjectID: partner, Body: body,
				}).Output(request)
				if err != nil {
					t.Fatal(err)
				}
				accepted := raw.(MainConversationAcceptance)
				if accepted.QueuedInput != nil {
					return accepted.QueuedInput.ID
				}
				return accepted.Message.ID
			}
			send := func(submission, content string) string {
				t.Helper()
				return sendInput(MainConversationInput{SubmissionID: submission, Content: content})
			}
			settled := func(submission, id string) (models.MainConversationMessage, models.WorkTicket) {
				t.Helper()
				var row models.MainConversationMessage
				var ticket models.WorkTicket
				waitMainQueueFixture(t, ctx, func() bool {
					if queue != nil {
						receipt, err := queue.Receipt(ctx, conv.ID, submission)
						if err != nil || receipt.Status == constants.MainConversationInputFailed {
							t.Fatalf("routed input %q failed: %+v, %v", submission, receipt, err)
						}
					}
					var err error
					row, err = global.MainConversationService.Message(ctx, conv.ID, id)
					if errors.Is(err, status_error.ChatMessageNotFound) {
						return false
					}
					if err != nil {
						t.Fatal(err)
					}
					if row.AdmissionPending || row.SourceExecutionID == "" {
						return false
					}
					var found bool
					ticket, found, err = global.WorkTicketService.ForMessage(ctx, address, id)
					if err != nil {
						t.Fatal(err)
					}
					return found && ticket.Status == constants.WorkTicketStatusCompleted &&
						ticket.CurrentExecutionID == row.SourceExecutionID &&
						!global.ExecutionService.IsExecutionActive(row.SourceChatID, row.SourceExecutionID)
				})
				if row.ReplyToMessageID != "" {
					t.Fatalf("work routing added a quote to a direct send: %+v", row)
				}
				return row, ticket
			}

			first, original := settled("collect-news", send("collect-news", "fixture 采集财经新闻"))
			firstRun, err := global.ChatService.ReadExecution(ctx, first.SourceChatID, first.SourceExecutionID)
			if err != nil || firstRun.Model != "fixture-model" {
				t.Fatalf("unexpected initial Worker model: %+v, %v", firstRun, err)
			}
			defaultModel := &models.WakerDefaultModel{RuntimeID: constants.RuntimeIDCodex, Model: "fixture-alternate"}
			if err := global.WakerControllerManager.UpdateDefaultModel(ctx, partner, defaultModel, time.Now().UnixMilli()); err != nil {
				t.Fatal(err)
			}
			followUp, resumed := settled("continue-news", send("continue-news", "fixture 继续采集财经新闻"))
			if original.ID != first.ID || resumed.ID != original.ID || resumed.Generation != original.Generation+1 ||
				followUp.SourceChatID != first.SourceChatID || followUp.SourceExecutionID == first.SourceExecutionID {
				t.Fatalf("follow-up did not reuse the Chat and ticket with a new execution: first=%+v original=%+v followUp=%+v resumed=%+v",
					first, original, followUp, resumed)
			}
			nextRun, err := global.ChatService.ReadExecution(ctx, followUp.SourceChatID, followUp.SourceExecutionID)
			if err != nil || nextRun.RuntimeID != firstRun.RuntimeID || nextRun.Model != firstRun.Model || nextRun.PermissionLevel != firstRun.PermissionLevel {
				t.Fatalf("follow-up changed the Worker configuration: %+v, %v", nextRun, err)
			}
			if replay := send("continue-news", "fixture 继续采集财经新闻"); replay != followUp.ID {
				t.Fatalf("follow-up replay returned %q, want %q", replay, followUp.ID)
			}

			unrelated, other := settled("travel-list", send("travel-list", "fixture explicit completed 整理旅行清单"))
			if unrelated.SourceChatID == first.SourceChatID || other.ID == original.ID {
				t.Fatalf("separate work reused an unrelated Chat or ticket: %+v, %+v", unrelated, other)
			}
			otherRun, err := global.ChatService.ReadExecution(ctx, unrelated.SourceChatID, unrelated.SourceExecutionID)
			if err != nil || otherRun.Model != defaultModel.Model {
				t.Fatalf("separate work did not use the updated default model: %+v, %v", otherRun, err)
			}
			pending := send("identify-work", "fixture 再安排他处理下")
			var questionID string
			waitMainQueueFixture(t, ctx, func() bool {
				rows, _, err := global.MainConversationService.Messages(ctx, conv.ID, 0, 10)
				if err != nil {
					t.Fatal(err)
				}
				for _, row := range rows {
					if row.ReplyToMessageID == pending && row.Content == "你指的是哪项工作？" {
						questionID = row.ID
					}
				}
				return questionID != ""
			})
			if _, _, err := global.MainConversationService.PublishWithReceipt(ctx, unrelated.SourceChatID, unrelated.SourceExecutionID,
				"late-travel-update", "旅行清单的补充结果", unrelated.ID); err != nil {
				t.Fatal(err)
			}
			clarified, chosen := settled("identify-finance", send("identify-finance", "fixture 财经新闻"))
			if clarified.ClarificationQuestionID != questionID || clarified.SourceChatID != first.SourceChatID ||
				chosen.ID != original.ID || chosen.Generation != resumed.Generation+1 {
				t.Fatalf("the clarification did not continue the identified work: input=%+v ticket=%+v", clarified, chosen)
			}
			if replay := send("identify-finance", "fixture 财经新闻"); replay != clarified.ID {
				t.Fatalf("clarification replay returned %q, want %q", replay, clarified.ID)
			}
			freshBody := MainConversationInput{
				SubmissionID: "fresh-finance", Message: &chats.MessageRequest{
					Text: "fixture explicit completed 新开会话采集财经新闻", RuntimeID: constants.RuntimeIDCodex,
					Model: defaultModel.Model, PermissionLevel: constants.PermissionLevelAuto, StartNewSession: true,
				},
			}
			fresh, freshTicket := settled(freshBody.SubmissionID, sendInput(freshBody))
			if fresh.SourceChatID == first.SourceChatID || freshTicket.ID == original.ID {
				t.Fatalf("explicit new session reused the previous Chat or ticket: %+v, %+v", fresh, freshTicket)
			}
		})
	}
}

type gatedFirstRoutedWork struct {
	// Core 提供原执行和来源等待实现。
	execution.Core
	// entered 通知已选定首个工作 Chat，但尚未接纳原生输入。
	entered chan<- string
	// release 允许首个工作开始原生准备。
	release <-chan struct{}
	// quotedAttempt 记录引用续办首次尝试接纳的结果。
	quotedAttempt chan<- error
}

func (core gatedFirstRoutedWork) Start(ctx context.Context, intent execution.WorkIntent) (execution.AcceptedExecution, error) {
	if intent.Input.Content == "fixture 采集财经新闻" {
		select {
		case core.entered <- intent.Chat.ChatID:
		case <-ctx.Done():
			return execution.AcceptedExecution{}, ctx.Err()
		}
		select {
		case <-core.release:
		case <-ctx.Done():
			return execution.AcceptedExecution{}, ctx.Err()
		}
	}
	result, err := core.Core.Start(ctx, intent)
	if intent.Input.SubmissionID == "quoted-while-waiting" {
		select {
		case core.quotedAttempt <- err:
		default:
		}
	}
	return result, err
}

func TestMainConversationQueuesFollowupBeforeStartAndDuringDelegateWait(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 35*time.Second)
	defer cancel()
	const team, partner, nextLeader = "finance-team", "native-main-partner", "new-finance-lead"
	if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: nextLeader, Name: "Next lead"}); err != nil {
		t.Fatal(err)
	}
	if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: team, Name: "Finance", LeadWakerID: partner}, []models.ChannelMember{
		{ChannelID: team, WakerID: partner, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
		{ChannelID: team, WakerID: nextLeader, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto},
	}); err != nil {
		t.Fatal(err)
	}
	entered, release := make(chan string, 1), make(chan struct{})
	quotedAttempt := make(chan error, 1)
	global.ExecutionService = gatedFirstRoutedWork{Core: global.ExecutionService.(execution.Core), entered: entered, release: release, quotedAttempt: quotedAttempt}
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	conv, err := global.MainConversationService.Ensure(ctx, "team", team)
	if err != nil {
		t.Fatal(err)
	}
	send := func(key, content, reply string) *MainConversationQueuedInput {
		t.Helper()
		if reply == "" && key != "original" {
			return enqueueLegacyRoutingFixture(t, ctx, conv, MainConversationInput{SubmissionID: key, Content: content})
		}
		request, _ := gin.CreateTestContext(httptest.NewRecorder())
		request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
		raw, err := (&SendMainConversationMessage{SubjectType: "team", SubjectID: team, Body: MainConversationInput{
			SubmissionID: key, Content: content, ReplyToMessageID: reply, StartWork: key == "original",
		}}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		receipt := raw.(MainConversationAcceptance).QueuedInput
		if receipt == nil || receipt.ReplyToMessageID != reply {
			t.Fatalf("expected a stable receipt with quote %q: %+v", reply, receipt)
		}
		return receipt
	}
	readReceipt := func(key string) models.MainConversationInputReceipt {
		t.Helper()
		row, err := queue.Receipt(ctx, conv.ID, key)
		if err != nil || row.Status == constants.MainConversationInputFailed {
			t.Fatalf("unexpected receipt for %q: %+v, %v", key, row, err)
		}
		return row
	}
	first := send("original", "fixture 采集财经新闻", "")
	var workChatID string
	select {
	case workChatID = <-entered:
	case <-ctx.Done():
		t.Fatal("original routing did not reach its Worker")
	}
	if err := global.ChannelControllerManager.UpdateLead(ctx, team, nextLeader, time.Now().UnixMilli()); err != nil {
		t.Fatal(err)
	}
	second := send("before-start", "fixture 启动前补充财经新闻", "")
	waitMainQueueFixture(t, ctx, func() bool { return readReceipt("before-start").WorkChatID == workChatID })
	if row := readReceipt("before-start"); row.Status != constants.MainConversationInputQueued {
		t.Fatalf("follow-up bypassed initial admission: %+v", row)
	}
	close(release)

	address := workticket.Address{Kind: constants.WorkTicketOriginMain, ID: conv.ID}
	waitRound := func(receipt *MainConversationQueuedInput) models.WorkTicket {
		t.Helper()
		var ticket models.WorkTicket
		waitMainQueueFixture(t, ctx, func() bool {
			var found bool
			var err error
			ticket, found, err = global.WorkTicketService.ForMessage(ctx, address, receipt.ID)
			if err != nil {
				t.Fatal(err)
			}
			return found && ticket.CurrentExecutionID == receipt.ID && ticket.Status == constants.WorkTicketStatusCompleted &&
				!global.ExecutionService.IsExecutionActive(workChatID, receipt.ID)
		})
		if ticket.ID != first.ID || ticket.WorkChatID != workChatID || ticket.OwnerWakerID != partner {
			t.Fatalf("work no longer belongs to the original source or worker: %+v", ticket)
		}
		return ticket
	}
	current := waitRound(second)
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(root, "main-delivery.db")})
	if err != nil {
		t.Fatal(err)
	}
	sql, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	defer sql.Close()
	tickets := controllers.NewWorkTicketController(database.DB)
	waiting := current
	waiting.AwaitingDelegationReturns, waiting.UpdatedAt = true, current.UpdatedAt+1
	if err := tickets.ChangeTicket(ctx, current, waiting); err != nil {
		t.Fatal(err)
	}
	third := send("while-waiting", "fixture 等待回件时补充财经新闻", "")
	waitMainQueueFixture(t, ctx, func() bool { return readReceipt("while-waiting").WorkChatID == workChatID })
	if row := readReceipt("while-waiting"); row.Status != constants.MainConversationInputQueued {
		t.Fatalf("follow-up did not wait for the original delegation: %+v", row)
	}
	resolved := waiting
	resolved.AwaitingDelegationReturns, resolved.UpdatedAt = false, waiting.UpdatedAt+1
	if err := tickets.ChangeTicket(ctx, waiting, resolved); err != nil {
		t.Fatal(err)
	}
	thirdRound := waitRound(third)
	if thirdRound.Generation != current.Generation+1 {
		t.Fatalf("expected one new attempt after the waiting round: %+v", thirdRound)
	}
	waiting = thirdRound
	waiting.AwaitingDelegationReturns, waiting.UpdatedAt = true, thirdRound.UpdatedAt+1
	if err := tickets.ChangeTicket(ctx, thirdRound, waiting); err != nil {
		t.Fatal(err)
	}
	quoted := send("quoted-while-waiting", "fixture 等待回件时补充财经新闻", first.ID)
	select {
	case err := <-quotedAttempt:
		if !errors.Is(err, status_error.CreateRequestInProgress) {
			t.Fatalf("quoted follow-up did not wait for the original delegation: %v", err)
		}
	case <-ctx.Done():
		t.Fatal("queued quoted follow-up was not attempted")
	}
	resolved = waiting
	resolved.AwaitingDelegationReturns, resolved.UpdatedAt = false, waiting.UpdatedAt+1
	if err := tickets.ChangeTicket(ctx, waiting, resolved); err != nil {
		t.Fatal(err)
	}
	if round := waitRound(quoted); round.Generation != thirdRound.Generation+1 {
		t.Fatalf("expected the quoted follow-up to be admitted on the original ticket: %+v", round)
	}
}

func TestDefaultConversationReusesNativeChatAndPublishesOnlyPrivateInputReply(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}

	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	snapshot := func(defaultConversation bool) MainConversationResponse {
		t.Helper()
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner, DefaultConversation: defaultConversation}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return raw.(MainConversationResponse)
	}
	body := MainConversationInput{SubmissionID: "default-routed-first", Content: "fixture persistent default first"}
	raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: body}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	input := raw.(MainConversationAcceptance).QueuedInput
	if input == nil || !input.FromMain || input.WorkChatID == "" {
		t.Fatalf("expected a direct default Chat admission: %+v", input)
	}
	var main MainConversationResponse
	waitMainQueueFixture(t, ctx, func() bool {
		main = snapshot(false)
		return main.DefaultSource != nil && len(main.Messages) == 2
	})
	chatID := main.DefaultSource.ID
	if main.Messages[0].ID != input.ID || main.Messages[0].SourceChatID != chatID ||
		main.Messages[1].SourceChatID != chatID || main.Messages[1].Content != "First default answer." {
		t.Fatalf("the original turn was not admitted on the persistent Chat: %+v", main.Messages)
	}
	if _, found, err := global.WorkTicketService.ForMessage(ctx, workticket.Address{Kind: constants.WorkTicketOriginMain, ID: main.ID}, input.ID); err != nil || found {
		t.Fatalf("ordinary conversation unexpectedly got a ticket: %t, %v", found, err)
	}

	sendSource := func() MainConversationQueuedInput {
		t.Helper()
		raw, err := (&SendMainConversationSourceMessage{
			SubjectType: "waker", SubjectID: partner, WorkChatID: chatID,
			Body: chats.SendMessageRequest{SubmissionID: "default-private-second", MessageRequest: chats.MessageRequest{
				Text: "fixture persistent default second", RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto,
			}},
		}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		receipt := raw.(MainConversationSourceAcceptance).QueuedInput
		if receipt == nil || !receipt.PrivateSource || receipt.WorkChatID != chatID || receipt.ReplyToMessageID != "" {
			t.Fatalf("source did not queue an unquoted private turn: %+v", receipt)
		}
		return *receipt
	}
	second := sendSource()
	if reused := sendSource(); reused.ID != second.ID {
		t.Fatalf("source retry created a second input: %+v", reused)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		main = snapshot(false)
		return len(main.Messages) >= 3
	})
	if len(main.Messages) != 3 || main.Messages[2].Content != "Same default session." || main.Messages[2].SourceChatID != chatID {
		t.Fatalf("default source should reuse its session and send only the partner reply: %+v", main.Messages)
	}
	if rows := snapshot(true).Messages; len(rows) != 2 || rows[0].ID != second.ID || rows[0].ReplyToMessageID != "" || rows[1].ID != main.Messages[2].ID {
		t.Fatalf("default view lost its private input or corresponding answer: %+v", rows)
	}
	_, err = (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: MainConversationInput{
		SubmissionID: "public-quote", Content: "Quote the private input.", ReplyToMessageID: second.ID,
	}}).Output(request)
	if !errors.Is(err, status_error.ChatReplyTargetUnavailable) {
		t.Fatalf("main conversation accepted a direct reference to private input: %v", err)
	}
}

func TestDefaultConversationBootstrapsWithoutCallingRouterOrAddingQuote(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 20*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	const partner = "native-main-partner"
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := func(body MainConversationInput) MainConversationQueuedInput {
		t.Helper()
		op := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: body}
		result, err := op.send(ctx, request, func(models.MainConversation, string, execution.WorkOptions, bool) mainconversation.ProjectRoutingModel {
			t.Fatal("the dedicated default conversation must bypass the Router")
			return nil
		})
		if err != nil {
			t.Fatal(err)
		}
		if result.QueuedInput == nil || result.QueuedInput.WorkChatID == "" || result.QueuedInput.FromMain {
			t.Fatalf("default input did not bypass routing to its exact Chat: %+v", result)
		}
		return *result.QueuedInput
	}
	first := send(MainConversationInput{SubmissionID: "default-original", Content: "fixture persistent default first", DefaultConversation: true})
	if first.ReplyToMessageID != "" {
		t.Fatalf("default conversation did not open a persistent source: %+v", first)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		row, err := global.ChatService.ReadSubmission(ctx, first.WorkChatID, "default-original")
		return err == nil && row != nil && row.Status == constants.ExecutionStatusCompleted
	})
	followUp := MainConversationInput{SubmissionID: "default-followup", Content: "fixture persistent default second", DefaultConversation: true}
	second := send(followUp)
	if second.WorkChatID != first.WorkChatID || second.ReplyToMessageID != "" {
		t.Fatalf("default follow-up changed source or added a quote: %+v", second)
	}
	replay := send(followUp)
	if replay.ID != second.ID || replay.WorkChatID != second.WorkChatID {
		t.Fatalf("default follow-up retry created a second execution: %+v", replay)
	}
	waitMainQueueFixture(t, ctx, func() bool {
		row, err := global.ChatService.ReadSubmission(ctx, second.WorkChatID, followUp.SubmissionID)
		return err == nil && row != nil && row.Status == constants.ExecutionStatusCompleted
	})
	exact := MainConversationInput{SubmissionID: "default-reply", Content: "This evidence.", ReplyToMessageID: first.ID, DefaultConversation: true}
	quoted := send(exact)
	if quoted.ReplyToMessageID != first.ID || quoted.WorkChatID != first.WorkChatID {
		t.Fatalf("default conversation lost an explicit quote: %+v", quoted)
	}
}

func TestDefaultConversationContinuesAfterSourceCorruption(t *testing.T) {
	root := t.TempDir()
	store := configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 60*time.Second)
	defer cancel()
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	const partner = "native-main-partner"
	conv, err := global.MainConversationService.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	send := func(body MainConversationInput) MainConversationQueuedInput {
		t.Helper()
		raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: body}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return *raw.(MainConversationAcceptance).QueuedInput
	}
	await := func(id string) models.MainConversationInputReceipt {
		t.Helper()
		var receipt models.MainConversationInputReceipt
		var completedID string
		waitMainQueueFixture(t, ctx, func() bool {
			var err error
			receipt, err = queue.Receipt(ctx, conv.ID, id)
			if err != nil || receipt.Status == constants.MainConversationInputFailed {
				t.Fatalf("default input %q failed: %+v %v", id, receipt, err)
			}
			if receipt.WorkChatID == "" {
				return false
			}
			run, err := global.ChatService.ReadSubmission(ctx, receipt.WorkChatID, id)
			if err != nil || run == nil || run.Status != constants.ExecutionStatusCompleted {
				return false
			}
			completedID = run.ID
			return true
		})
		if err := global.ExecutionService.(execution.Core).CancelExecutionAndWait(ctx, receipt.WorkChatID, completedID); err != nil {
			t.Fatal(err)
		}
		return receipt
	}
	first := MainConversationInput{SubmissionID: "default-initial", Content: "fixture persistent default first", DefaultConversation: true}
	send(first)
	initial := await(first.SubmissionID)
	var oldAssistantID string
	waitMainQueueFixture(t, ctx, func() bool {
		raw, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		for _, message := range raw.(MainConversationResponse).Messages {
			if message.Role == string(constants.MessageRoleAssistant) && message.SourceChatID == initial.WorkChatID {
				oldAssistantID = message.ID
				return true
			}
		}
		return false
	})
	previous := initial
	for _, name := range []string{"ordinary", "missing-materialized-log", "explicit-new-directory", "routed", "quote-first"} {
		path, err := store.LogPath(previous.WorkChatID)
		if err != nil {
			t.Fatal(err)
		}
		switch name {
		case "missing-materialized-log":
			if err := os.Rename(path, path+".preserved"); err != nil {
				t.Fatal(err)
			}
		case "explicit-new-directory":
			if err := os.Rename(path, path+".preserved"); err != nil {
				t.Fatal(err)
			}
			if err := os.Mkdir(path, 0700); err != nil {
				t.Fatal(err)
			}
		default:
			if err := os.WriteFile(path, []byte("not a journal\n"), 0600); err != nil {
				t.Fatal(err)
			}
		}
		body := MainConversationInput{SubmissionID: "default-after-" + name, Content: "fixture persistent default first", DefaultConversation: name != "routed"}
		if name == "quote-first" {
			body.ReplyToMessageID = previous.PublicMessageID
		}
		if name == "explicit-new-directory" {
			body.HistorySourceChatID = previous.WorkChatID
			body.Message = &chats.MessageRequest{StartNewSession: true, Text: body.Content,
				RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.PermissionLevelAuto}
			body.Content = ""
		}
		send(body)
		next := await(body.SubmissionID)
		current, err := global.MainConversationService.DefaultSource(ctx, conv)
		if err != nil || current.WorkChatID != next.WorkChatID || next.WorkChatID == previous.WorkChatID {
			t.Fatalf("%s did not select a fresh default source: %+v, %+v, %v", name, previous, current, err)
		}
		past, err := global.MainConversationService.Source(ctx, "waker", partner, previous.WorkChatID)
		if err != nil || past.ScopeKey != past.RetiredDefaultScope() || !past.IsDefaultSource() || past.ConversationID != conv.ID {
			t.Fatalf("%s moved historical source ownership: %+v, %v", name, past, err)
		}
		message, err := global.MainConversationService.Message(ctx, conv.ID, previous.PublicMessageID)
		if err != nil || message.SourceChatID != previous.WorkChatID {
			t.Fatalf("%s repointed an already accepted message: %+v, %v", name, message, err)
		}
		previous = next
	}
	page, err := (&GetMainConversation{SubjectType: "waker", SubjectID: partner, DefaultConversation: true}).Output(request)
	if err != nil {
		t.Fatal(err)
	}
	var visible bool
	for _, row := range page.(MainConversationResponse).Messages {
		if row.ID == initial.PublicMessageID && row.SourceChatID == initial.WorkChatID && row.Content == first.Content {
			visible = row.InputContent == nil
		}
	}
	if !visible {
		t.Fatal("default history did not preserve the visible quote text")
	}
	quote := MainConversationInput{SubmissionID: "quote-retired-default", Content: first.Content, DefaultConversation: true, ReplyToMessageID: initial.PublicMessageID}
	quoted := send(quote)
	if quoted.WorkChatID != previous.WorkChatID || quoted.ReplyToMessageID != initial.PublicMessageID {
		t.Fatalf("new quote lost the old visible message or selected its execution source: %+v", quoted)
	}
	await(quote.SubmissionID)
	message, err := global.MainConversationService.Message(ctx, conv.ID, quoted.ID)
	if err != nil || message.SourceChatID != previous.WorkChatID || message.ReplyToMessageID != initial.PublicMessageID {
		t.Fatalf("confirmed quote lost message identity or source: %+v, %v", message, err)
	}
	if result := send(quote); result.ID != quoted.ID || result.WorkChatID != quoted.WorkChatID {
		t.Fatalf("quote replay selected a different execution source: %+v", result)
	}
	mainQuote := MainConversationInput{SubmissionID: "main-quote-retired-default", Content: first.Content, ReplyToMessageID: oldAssistantID}
	mainQuoted := send(mainQuote)
	if mainQuoted.WorkChatID != previous.WorkChatID || mainQuoted.ReplyToMessageID != oldAssistantID {
		t.Fatalf("Main quote lost the visible assistant reply or the current source: %+v", mainQuoted)
	}
	await(mainQuote.SubmissionID)
	accepted := send(first)
	if accepted.WorkChatID != initial.WorkChatID || accepted.ID != initial.PublicMessageID {
		t.Fatalf("old submission replay did not retain its source: %+v", accepted)
	}
}

func TestMainConversationDirectRecordQuoteRetainsItsOlderQuestion(t *testing.T) {
	configureNativeMainConversation(t)
	ctx := t.Context()
	const partner = "native-main-partner"
	const question = "What should I name the milestone for the original migration?"
	service := global.MainConversationService
	conv, err := service.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	appendRow := func(row models.MainConversationMessage) models.MainConversationMessage {
		t.Helper()
		row.ConversationID = conv.ID
		var saved models.MainConversationMessage
		if err := global.TransactionControllerManager.Transaction(ctx, func(tx context.Context) error {
			var err error
			saved, _, err = global.MainConversationControllerManager.Append(tx, row, "waker", partner)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return saved
	}
	opener := appendRow(models.MainConversationMessage{ID: "original-question", Role: "user", Content: question})
	reply := appendRow(models.MainConversationMessage{ID: "original-answer", Role: "assistant", Content: "Call it Meridian.", ReplyToMessageID: opener.ID, SourceWakerID: partner})
	for index := 0; index < mainconversation.ProjectRoutingHistoryLimit; index++ {
		appendRow(models.MainConversationMessage{ID: fmt.Sprintf("later-%d", index), Role: "user", Content: "An unrelated conversation."})
	}
	history, err := service.RouterContext(ctx, conv.ID, 0, reply, false)
	if err != nil {
		t.Fatal(err)
	}
	item := models.MainConversationInput{
		PublicMessageID: "reminder", PublicReplyID: reply.ID, PublicContent: "Remind me why.",
		Input: execution.WorkInput{SubmissionID: "remind", Content: "Remind me why."},
	}
	profile, err := global.WakerControllerManager.Get(ctx, partner)
	if err != nil {
		t.Fatal(err)
	}
	_, err = service.ResolveInputRoute(ctx, global.ProjectControllerManager, conv, profile, func(_ context.Context, _, input string) (string, error) {
		for _, body := range []string{input, mainconversation.RouterTurnInput(input)} {
			var payload map[string]json.RawMessage
			if err := json.Unmarshal([]byte(body), &payload); err != nil {
				t.Fatal(err)
			}
			var quotedQuestion map[string]string
			if err := json.Unmarshal(payload["quoteInput"], &quotedQuestion); err != nil || quotedQuestion["content"] != question {
				t.Fatalf("explicit record quote lost its original question: %s (%v)", payload["quoteInput"], err)
			}
		}
		return "{\"action\":\"answer\",\"message\":\"Confirmed.\"}", nil
	}, &item, history, true)
	if err != nil {
		t.Fatal(err)
	}
}

func TestMainConversationPublishesUnsupportedReminderReplyWithoutWork(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	const partner = "native-main-partner"
	const reminder = "明天提醒我 看下新闻"
	const unavailable = "主会话目前还不能设置定时提醒。"
	service := global.MainConversationService
	conv, err := service.Ensure(ctx, "waker", partner)
	if err != nil {
		t.Fatal(err)
	}
	// 模拟旧版已将时间追问写入原主会话，再从正常发送入口接纳用户补充。
	if _, err := service.PublishRoute(ctx, conv, partner, models.MainConversationInput{
		Input: execution.WorkInput{SubmissionID: "legacy-reminder"}, PublicContent: reminder, InputDigest: "legacy-digest",
	},
		mainconversation.ProjectRoute{Message: "明天几点提醒你看新闻？", Clarification: true}); err != nil {
		t.Fatal(err)
	}
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	for i, content := range []string{"9点前都行", "提醒我明天上午九点看新闻"} {
		request, _ := gin.CreateTestContext(httptest.NewRecorder())
		request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
		raw, err := (&SendMainConversationMessage{SubjectType: "waker", SubjectID: partner,
			Body: MainConversationInput{SubmissionID: fmt.Sprintf("reminder-%d", i), Content: content}}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		receipt := raw.(MainConversationAcceptance).QueuedInput
		if receipt == nil {
			t.Fatal("missing reminder acceptance")
		}
		var messages []models.MainConversationMessage
		waitMainQueueFixture(t, ctx, func() bool {
			var err error
			messages, _, err = service.Messages(ctx, conv.ID, 0, 10)
			if err != nil {
				t.Fatal(err)
			}
			return len(messages) >= 4+i*2
		})
		user, reply := messages[len(messages)-2], messages[len(messages)-1]
		if user.ID != receipt.ID || user.Content != content || reply.Content != unavailable ||
			reply.ReplyToMessageID != receipt.ID || reply.SourceChatID != user.SourceChatID {
			t.Fatalf("reminder did not settle as a direct main conversation reply: %+v, %+v", user, reply)
		}
		if i == 0 && user.ClarificationQuestionID != messages[1].ID {
			t.Fatalf("the scheduling intent did not consume the original question: %+v", user)
		}
	}
}

func TestTeamMainConversationDispatchesManagedWorkAfterClarification(t *testing.T) {
	root := t.TempDir()
	configureNativeMainConversationAt(t, root, "", true)
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	const team, partner = "weather-team", "native-main-partner"
	if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: team, Name: "Weather team", LeadWakerID: partner}, []models.ChannelMember{
		{ChannelID: team, WakerID: partner, RuntimeID: constants.RuntimeIDCodex, PermissionLevel: constants.DefaultChatPermissionLevel},
	}); err != nil {
		t.Fatal(err)
	}
	queue := newNativeMainQueueFixture(t, root)
	if err := queue.Open(ctx); err != nil {
		t.Fatal(err)
	}
	service := global.MainConversationService
	conv, err := service.Ensure(ctx, "team", team)
	if err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
	send := func(submission, content string) string {
		t.Helper()
		raw, err := (&SendMainConversationMessage{SubjectType: "team", SubjectID: team,
			Body: MainConversationInput{SubmissionID: submission, Content: content, StartWork: submission == "weather-request"},
		}).Output(request)
		if err != nil {
			t.Fatal(err)
		}
		input := raw.(MainConversationAcceptance).QueuedInput
		if input == nil || input.ID == "" {
			t.Fatalf("missing durable input receipt: %+v", raw)
		}
		return input.ID
	}
	read := func(submission string) []models.MainConversationMessage {
		t.Helper()
		receipt, err := queue.Receipt(ctx, conv.ID, submission)
		if err != nil || receipt.Status == constants.MainConversationInputFailed {
			t.Fatalf("input %q failed during routing: %s (%v)", submission, receipt.ErrorCode, err)
		}
		rows, _, err := service.Messages(ctx, conv.ID, 0, 10)
		if err != nil {
			t.Fatal(err)
		}
		return rows
	}
	firstID := send("weather-request", "fixture 查一下今天的天气")
	var questionID string
	waitMainQueueFixture(t, ctx, func() bool {
		rows := read("weather-request")
		if len(rows) != 2 {
			return false
		}
		question := rows[1]
		if question.ReplyToMessageID != firstID || question.Content != "你想查哪个城市的天气？" {
			t.Fatalf("unexpected clarification: %+v", question)
		}
		questionID = question.ID
		return true
	})
	background, err := service.ReserveWork(ctx, "team", team, partner, "other-assignment")
	if err != nil {
		t.Fatal(err)
	}
	for i := range mainconversation.ProjectRoutingHistoryLimit {
		if _, _, err := service.PublishWithReceipt(ctx, background.WorkChatID, "other-execution", fmt.Sprintf("progress-%d", i), "其他工单的进展", ""); err != nil {
			t.Fatal(err)
		}
	}
	cityID := send("weather-city", "成都")
	waitMainQueueFixture(t, ctx, func() bool {
		rows := read("weather-city")
		for _, row := range rows {
			if row.Content == "已查询成都的天气。" {
				city, err := service.Message(ctx, conv.ID, cityID)
				if err != nil || city.Content != "成都" || city.ReplyToMessageID != "" || city.ClarificationQuestionID != questionID ||
					city.SourceChatID == "" || row.SourceChatID != city.SourceChatID || row.ReplyToMessageID != cityID {
					t.Fatalf("clarified input and Worker response lost their original conversation: %+v, %+v (%v)", city, row, err)
				}
				return true
			}
		}
		return false
	})
}

type nativeRouterFixtureReceipt struct {
	// acceptance 是发送入口给出的持久回执。
	acceptance MainConversationAcceptance
	// err 是发送入口返回的失败。
	err error
}

func sendNativeRouterFixture(requests *sync.WaitGroup, ctx context.Context, partner, submission, content string, startWork bool) <-chan nativeRouterFixtureReceipt {
	receipt := make(chan nativeRouterFixtureReceipt, 1)
	requests.Add(1)
	go func() {
		defer requests.Done()
		httpCtx, _ := gin.CreateTestContext(httptest.NewRecorder())
		httpCtx.Request = httptest.NewRequest("POST", "/", nil).WithContext(ctx)
		op := SendMainConversationMessage{SubjectType: "waker", SubjectID: partner, Body: MainConversationInput{SubmissionID: submission, Content: content, StartWork: startWork}}
		raw, err := op.Output(httpCtx)
		acceptance, _ := raw.(MainConversationAcceptance)
		receipt <- nativeRouterFixtureReceipt{acceptance: acceptance, err: err}
	}()
	return receipt
}

// enqueueLegacyRoutingFixture replays a receipt written before ordinary inputs went directly to the default Chat.
func enqueueLegacyRoutingFixture(t *testing.T, ctx context.Context, conv models.MainConversation, body MainConversationInput) *MainConversationQueuedInput {
	t.Helper()
	input, selected, content, digest, err := body.workInput()
	if err != nil {
		t.Fatal(err)
	}
	operation := SendMainConversationMessage{SubjectType: conv.SubjectType, SubjectID: conv.SubjectID}
	target, err := global.MainConversationService.OpenForSend(ctx, conv.SubjectType, conv.SubjectID)
	if err != nil {
		t.Fatal(err)
	}
	chosen, err := operation.selectActor(ctx, target, "", selected)
	if err != nil {
		t.Fatal(err)
	}
	actor := chosen.id
	frozen, err := global.FreezeMainConversationInputOptions(ctx, models.MainConversationInput{RouterWakerID: actor}, chosen.options, models.Chat{})
	if err != nil {
		t.Fatal(err)
	}
	identity, err := requestidempotency.NewSubmission(body.SubmissionID, []string{digest, content})
	if err != nil {
		t.Fatal(err)
	}
	id := mainconversation.UserMessageID(conv.ID, body.SubmissionID)
	input.SubmissionID = body.SubmissionID
	queued, _, err := global.MainConversationInputQueue.Enqueue(ctx, models.MainConversationInput{
		ConversationID: conv.ID, RouterWakerID: actor, PublicMessageID: id, ExecutionID: id,
		EntryPoint: execution.MainConversationEntryPoint, PublicContent: content,
		InputDigest: digest, RequestHash: identity.Hash, Input: input, Options: frozen,
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	result := publicQueuedInput(queued)
	return &result
}

func requireNativeRouterReceipt(t *testing.T, receipt <-chan nativeRouterFixtureReceipt) *MainConversationQueuedInput {
	t.Helper()
	timer := time.NewTimer(2 * time.Second)
	defer timer.Stop()
	select {
	case result := <-receipt:
		pending := result.acceptance.QueuedInput
		if result.err != nil || pending == nil || pending.ID == "" || pending.WorkChatID != "" {
			t.Fatalf("expected a durable receipt before a source exists: %+v (%v)", result.acceptance, result.err)
		}
		return pending
	case <-timer.C:
		t.Fatal("main conversation send blocked on the native Router turn")
		return nil
	}
}

func holdNativeRouterFixture(t *testing.T) {
	t.Helper()
	root := os.Getenv(nativeRouterFixtureRoot)
	if root == "" {
		return
	}
	if err := os.WriteFile(filepath.Join(root, "router-entered"), nil, 0600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	waitMainQueueFixture(t, ctx, func() bool {
		_, err := os.Stat(filepath.Join(root, "release-router"))
		return err == nil
	})
}
