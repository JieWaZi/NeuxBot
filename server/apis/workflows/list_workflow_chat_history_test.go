package workflows

import (
	"fmt"
	"net/http/httptest"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	workflowstate "github.com/JieWaZi/NeuxBot/server/internal/workflow/state"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

func TestWorkflowChatHistoryBatchesScopedNavigation(t *testing.T) {
	fixture, workflows := workflowTestService(t)
	chats := controllers.NewChatController(fixture.db)
	previousWorkflows, previousCreations, previousChats, previousService := global.WorkflowControllerManager, global.WorkflowCreationControllerManager, global.ChatControllerManager, global.ChatService
	global.WorkflowControllerManager, global.WorkflowCreationControllerManager, global.ChatControllerManager, global.ChatService = workflows, fixture.CreationSessions, chats, nil
	t.Cleanup(func() {
		global.WorkflowControllerManager, global.WorkflowCreationControllerManager, global.ChatControllerManager, global.ChatService = previousWorkflows, previousCreations, previousChats, previousService
	})
	ctx := t.Context()
	for _, id := range []string{"flow", "other-flow"} {
		if err := workflows.CreateDefinition(ctx, models.WorkflowDefinition{ID: id}); err != nil {
			t.Fatal(err)
		}
	}
	for n := 1; n <= 30; n++ {
		id := fmt.Sprintf("%02d", n)
		chat := models.Chat{ID: "chat-" + id, WakerID: "author", Title: "Conversation " + id, CreatedAt: int64(n), UpdatedAt: int64(n), LastRuntimeID: "codex", LastModel: "fixture"}
		if n == 30 || n == 29 {
			chat.ActiveExecutionID = "active"
			chat.WaitingElicitation = n == 30
			chat.UpdatedAt = 31
		}
		if err := chats.Create(ctx, chat); err != nil {
			t.Fatal(err)
		}
		if err := fixture.CreationSessions.CreateCreationSession(ctx, models.WorkflowCreationSession{ID: "session-" + id, DefinitionID: "flow", ChatID: chat.ID, WakerID: chat.WakerID, CreatedAt: int64(n)}); err != nil {
			t.Fatal(err)
		}
	}
	if err := chats.Create(ctx, models.Chat{ID: "unrelated-chat", WakerID: "other", Title: "Unrelated"}); err != nil {
		t.Fatal(err)
	}
	for _, session := range []models.WorkflowCreationSession{
		{ID: "other-workflow", DefinitionID: "other-flow", ChatID: "unrelated-chat", WakerID: "other"},
		{ID: "wrong-owner", DefinitionID: "flow", ChatID: "unrelated-chat", WakerID: "author"},
		{ID: "missing-chat", DefinitionID: "flow", ChatID: "missing", WakerID: "author"},
		{ID: "unconfirmed", DefinitionID: "flow", WakerID: "author"},
	} {
		if err := fixture.CreationSessions.CreateCreationSession(ctx, session); err != nil {
			t.Fatal(err)
		}
	}
	reads := 0
	count := func(*gorm.DB) { reads++ }
	if err := fixture.db.Callback().Query().After("gorm:query").Register("count_workflow_chat_history", count); err != nil {
		t.Fatal(err)
	}
	if err := fixture.db.Callback().Row().After("gorm:row").Register("count_workflow_chat_history", count); err != nil {
		t.Fatal(err)
	}
	req, _ := gin.CreateTestContext(httptest.NewRecorder())
	req.Request = httptest.NewRequest("GET", "/workflows/flow/chat-history", nil).WithContext(ctx)
	list := func(id string) (WorkflowChatHistoryResponse, error) {
		result, err := (&ListWorkflowChatHistory{ID: id}).Output(req)
		if err != nil {
			return WorkflowChatHistoryResponse{}, err
		}
		return result.(WorkflowChatHistoryResponse), nil
	}
	history, err := list("flow")
	if err != nil || len(history.Items) != 30 || reads != 3 {
		t.Fatalf("history returned %d rows in %d reads: %v", len(history.Items), reads, err)
	}
	first, second := history.Items[0], history.Items[1]
	if first.SessionID != "session-30" || first.ChatID != "chat-30" || !first.Waiting || !first.Running || first.RuntimeID != "codex" || first.ModelID != "fixture" || second.ChatID != "chat-29" || second.Waiting || !second.Running {
		t.Fatalf("history lost projected state or stable order: %+v %+v", first, second)
	}
	if err := chats.AdvanceProjection(ctx, "chat-01", 0, map[string]any{"title": "Renamed", "updated_at": int64(40)}); err != nil {
		t.Fatal(err)
	}
	if err := fixture.CreationSessions.DeleteCreationSessionsByChatID(ctx, "chat-30"); err != nil {
		t.Fatal(err)
	}
	history, err = list("flow")
	if err != nil || len(history.Items) != 29 || history.Items[0].Title != "Renamed" || history.Items[0].ChatID != "chat-01" {
		t.Fatalf("rename/delete did not affect the scoped history: %+v / %v", history, err)
	}
	if _, err := list("missing"); workflowstate.ErrorKey(err) != status_error.WorkflowNotFound.Key() {
		t.Fatalf("missing workflow exposed history: %v", err)
	}
}
