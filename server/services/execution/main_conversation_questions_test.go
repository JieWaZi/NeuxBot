package execution

import (
	"bytes"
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
	"github.com/JieWaZi/NeuxBot/server/internal/agent/capability"
	"github.com/JieWaZi/NeuxBot/server/internal/agent/cli"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	chatservice "github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/JieWaZi/NeuxBot/server/services/workticket"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestMainConversationNativeStartInvalidatesOnlyOriginalComposerWork(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 5*time.Second)
	defer cancel()
	hub := events.New()
	t.Cleanup(hub.Close)
	fixture := newMessageTestService(t, t.TempDir(), messageTestOptions{events: hub})
	owner := events.Resource{Kind: "waker", ID: "waker-1"}
	changes := hub.Subscribe(constants.MainConversationEventTopic, owner)
	defer changes.Close()
	chats := fixture.chats.(chatservice.Module)

	start := func(entry string) AcceptedExecution {
		t.Helper()
		id, publicID := util.New(), util.New()
		if entry == MainConversationEntryPoint {
			publicID = id
		}
		work, err := fixture.execution.Start(ctx, WorkIntent{
			Chat:        ChatTarget{ChatID: util.New(), MainConversationSource: &CreateChatSpec{WakerID: owner.ID, WorkingDirectory: t.TempDir()}},
			Input:       WorkInput{Actor: "user", Content: "hold-for-stream", SubmissionID: id},
			Options:     WorkOptions{EntryPoint: entry, RuntimeID: "codex", PermissionLevel: constants.PermissionLevelDefault},
			ExecutionID: id, Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
			Ticket: WorkTicketInput{Address: workticket.Address{Kind: constants.WorkTicketOriginMain, ID: "main"}, OwnerKind: owner.Kind, OwnerID: owner.ID, PublicMessageID: publicID},
		})
		if err != nil || work.Execution.Status != constants.ExecutionStatusPending {
			t.Fatalf("precommit = %+v, %v", work, err)
		}
		return work
	}
	work := start(MainConversationEntryPoint)
	select {
	case event := <-changes.Events:
		if event.Type != constants.MainConversationEventTopic+".changed" || event.Resource != owner {
			t.Fatalf("incorrect main invalidation: %+v", event)
		}
		state, err := chats.ReadExecution(ctx, work.Chat.ID, work.Execution.ID)
		if err != nil || state.Status != constants.ExecutionStatusRunning {
			t.Fatalf("main invalidation preceded durable start: %+v, %v", state, err)
		}
	case <-ctx.Done():
		t.Fatal("native start did not invalidate the main conversation")
	}
	if err := fixture.execution.CancelExecutionAndWait(ctx, work.Chat.ID, work.Execution.ID); err != nil {
		t.Fatal(err)
	}
	source := start(MainConversationSourceEntryPoint)
	waitNativeProductLive(t, ctx, chats, source, "fixture partial")
	select {
	case event := <-changes.Events:
		t.Fatalf("source-composer start unexpectedly invalidated the main task summary: %+v", event)
	default:
	}
}

func TestMainConversationQuestionSurvivesWaitTimeoutAndColdRead(t *testing.T) {
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	hub := events.New()
	t.Cleanup(hub.Close)
	registry := capability.New(nil)
	t.Cleanup(registry.Close)
	endpoint := httptest.NewServer(registry)
	t.Cleanup(endpoint.Close)
	binary := filepath.Join(t.TempDir(), "botcli")
	if err := os.WriteFile(binary, []byte("fixture CLI"), 0o700); err != nil {
		t.Fatal(err)
	}
	fixture := newMessageTestService(t, t.TempDir(), messageTestOptions{agent: registry, agentBinary: binary, events: hub})
	core := fixture.execution.(*service)
	core.agentEndpoint = endpoint.URL + constants.AgentCLIPath

	main := controllers.NewMainConversationController(fixture.db)
	transactions := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(fixture.db))
	channel := controllers.NewChannelController(fixture.db)
	conversation := mainconversation.New(main, transactions, fixture.wakers, channel)
	const actor = "waker-1"
	foreign := models.Waker{ID: util.New(), Name: "其他伙伴"}
	if err := fixture.wakers.Create(ctx, foreign); err != nil {
		t.Fatal(err)
	}
	foreignMain, err := conversation.Ensure(ctx, "waker", foreign.ID)
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Dir(filepath.Dir(core.systemSkillDirectory))
	connectionPattern := filepath.Join(root, constants.AgentCLIContextDirectory, "*", "*", "connection.json")
	var connections []string
	start := func(scope, input string) (AcceptedExecution, models.MainConversationMessage, string) {
		t.Helper()
		work, err := conversation.ReserveWork(ctx, "waker", actor, actor, scope)
		if err != nil {
			t.Fatal(err)
		}
		executionID := util.New()
		message, err := conversation.AdmitUser(ctx, "waker", actor, models.MainConversationInput{
			ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: executionID,
			Input: WorkInput{SubmissionID: scope}, PublicContent: input,
		}, func(context.Context) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		accepted, err := core.Start(ctx, WorkIntent{
			Chat:        ChatTarget{ChatID: work.WorkChatID, MainConversationSource: &CreateChatSpec{WakerID: actor, WorkingDirectory: t.TempDir()}},
			Input:       WorkInput{Actor: "user", Content: input, SubmissionID: message.ID},
			Options:     WorkOptions{RuntimeID: "codex", EntryPoint: MainConversationEntryPoint, PermissionLevel: constants.PermissionLevelAuto, ToolCapabilities: MainConversationTools(work.Turn(models.MainConversation{ID: work.ConversationID, SubjectType: "waker", SubjectID: actor}, executionID, message.ID), conversation)},
			ExecutionID: executionID, Admission: constants.ExecutionAdmissionCommitBeforeDispatch,
		})
		if err != nil || accepted.Execution.ID != executionID {
			t.Fatalf("admit original execution: %+v %v", accepted, err)
		}
		waitNativeProductLive(t, ctx, fixture.chats.(chatservice.Module), accepted, "fixture partial")
		paths, err := filepath.Glob(connectionPattern)
		if err != nil || len(paths) != len(connections)+1 {
			t.Fatalf("want one new managed connection, got %v: %v", paths, err)
		}
		for _, path := range paths {
			if !slices.Contains(connections, path) {
				connections = paths
				return accepted, message, path
			}
		}
		t.Fatal("the accepted execution did not receive its own connection")
		return AcceptedExecution{}, models.MainConversationMessage{}, ""
	}
	call := func(connection, input string, args ...string) capability.Response {
		t.Helper()
		t.Setenv(constants.AgentCLIContextEnvironment, connection)
		var out, stderr bytes.Buffer
		if code := cli.Execute(ctx, args, cli.IO{In: strings.NewReader(input), Out: &out, Err: &stderr}); code != 0 {
			t.Fatalf("botcli %s exited %d: %s", strings.Join(args, " "), code, &stderr)
		}
		var response capability.Response
		if err := json.Unmarshal(out.Bytes(), &response); err != nil || !response.OK {
			t.Fatalf("botcli %s returned %s: %v", strings.Join(args, " "), &out, err)
		}
		return response
	}
	createQuestion := func(connection string) string {
		t.Helper()
		created := call(connection, `{"message":"查哪个城市的天气？","requestedSchema":{"type":"object","properties":{"city":{"type":"string","minLength":1}},"required":["city"],"additionalProperties":false}}`,
			"interaction", "questions", "create", "--request-id", "weather-city", "--input", "-")
		if created.CommandID == "" || created.Data.(map[string]any)["questionId"] != created.CommandID {
			t.Fatalf("missing question identity: %+v", created)
		}
		return created.CommandID
	}
	wait := func(connection, questionID string) map[string]any {
		t.Helper()
		return call(connection, "", "interaction", "questions", "wait", "--question-id", questionID, "--timeout", "25ms").Data.(map[string]any)
	}
	first, firstMessage, firstConnection := start("weather-today", "hold-for-stream 查一下今天的天气")
	firstQuestion := createQuestion(firstConnection)
	second, secondMessage, secondConnection := start("weather-tomorrow", "hold-for-stream 查一下明天的天气")
	secondQuestion := createQuestion(secondConnection)
	if firstQuestion == secondQuestion {
		t.Fatal("reusing a request ID in another execution reused the first question")
	}
	pending := wait(firstConnection, firstQuestion)
	resource := pending["resource"].(map[string]any)
	if pending["completed"] != false || resource["questionId"] != firstQuestion || resource["status"] != "pending" {
		t.Fatalf("wait timeout changed the open question: %+v", pending)
	}
	if guidance, _ := pending["nextAction"].(string); !strings.Contains(guidance, "interaction.questions.wait") || !strings.Contains(guidance, firstQuestion) {
		t.Errorf("wait timeout omitted the instruction to continue waiting: %+v", pending)
	}

	// 冷读从同一个 SQLite 权威投影恢复，不依赖最初的工作 Chat 订阅。
	board := controllers.NewWorkBoardController(fixture.db)
	items, total, _, err := board.Attention(ctx, controllers.WorkBoardQuery{Limit: 2})
	if err != nil || total != 2 || len(items) != 2 {
		t.Fatalf("cold board read lost the original decision: %+v, total=%d, err=%v", items, total, err)
	}
	for _, item := range items {
		fromFirst := item.ChatID == first.Chat.ID && item.ExecutionID == first.Execution.ID && item.RequestID == firstQuestion
		fromSecond := item.ChatID == second.Chat.ID && item.ExecutionID == second.Execution.ID && item.RequestID == secondQuestion
		if item.OwnerKind != constants.WorkOwnerKindMainConversation || item.OwnerID != firstMessage.ConversationID || (!fromFirst && !fromSecond) {
			t.Fatalf("cold board read changed the question's source: %+v", item)
		}
	}
	active, err := main.ActiveWork(ctx, firstMessage.ConversationID)
	if err != nil || len(active) != 2 || !active[0].WaitingElicitation || !active[1].WaitingElicitation {
		t.Fatalf("cold main conversation read lost the wait: %+v %v", active, err)
	}
	if other, err := main.ActiveWork(ctx, foreignMain.ID); err != nil || len(other) != 0 {
		t.Fatalf("the pending decision reached another main conversation: %+v %v", other, err)
	}

	if err := core.ResolveElicitation(ctx, first.Chat.ID, secondQuestion, map[string]any{"city": "错误城市"}, false); err == nil {
		t.Fatal("the first work could answer the second work's question")
	}
	answerAndPublish := func(accepted AcceptedExecution, connection, questionID, city string) string {
		t.Helper()
		if err := conversation.AuthorizeWorkActor(ctx, accepted.Chat); err != nil {
			t.Fatal(err)
		}
		if err := core.ResolveElicitation(ctx, accepted.Chat.ID, questionID, map[string]any{"city": city}, false); err != nil {
			t.Fatal(err)
		}
		answered := wait(connection, questionID)
		resource := answered["resource"].(map[string]any)
		answer, _ := resource["content"].(map[string]any)
		if answered["completed"] != true || resource["questionId"] != questionID || resource["status"] != "accepted" || answer["city"] != city {
			t.Fatalf("original execution did not get the user's answer: %+v", answered)
		}
		if _, exists := answered["nextAction"]; exists {
			t.Fatalf("an answered question still asked the execution to wait: %+v", answered)
		}
		return call(connection, "", "conversations", "messages", "post", "--request-id", "publish-city", "--content", "查询城市："+answer["city"].(string)).CommandID
	}
	secondPost := answerAndPublish(second, secondConnection, secondQuestion, "上海")
	if stillPending := wait(firstConnection, firstQuestion); stillPending["completed"] != false {
		t.Fatalf("answering the second question closed the first: %+v", stillPending)
	}
	firstPost := answerAndPublish(first, firstConnection, firstQuestion, "成都")
	if items, total, _, err := board.Attention(ctx, controllers.WorkBoardQuery{Limit: 1}); err != nil || total != 0 || len(items) != 0 {
		t.Fatalf("answered decision remained pending: %+v, total=%d, err=%v", items, total, err)
	}
	public, _, err := conversation.Messages(ctx, firstMessage.ConversationID, 0, 10)
	if err != nil || len(public) != 4 || public[2].ID != secondPost || public[2].Content != "查询城市：上海" || public[2].SourceExecutionID != second.Execution.ID || public[2].ReplyToMessageID != secondMessage.ID ||
		public[3].ID != firstPost || public[3].Content != "查询城市：成都" || public[3].SourceExecutionID != first.Execution.ID || public[3].ReplyToMessageID != firstMessage.ID {
		t.Fatalf("the original executions could not use their accepted answers: %+v %v", public, err)
	}
	for _, accepted := range []AcceptedExecution{second, first} {
		if err := core.CancelExecutionAndWait(ctx, accepted.Chat.ID, accepted.Execution.ID); err != nil {
			t.Fatal(err)
		}
	}
}
