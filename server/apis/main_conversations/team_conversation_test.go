package main_conversations

import (
	"context"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversationfixture"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workspace"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestDeleteTeamConversationPreservesLinkedWorkUntilSettled(t *testing.T) {
	for _, scenario := range []string{"nested delegation", "transferred turn still running after its report", "active native authority with idle projection", "missing execution requires exact settlement", "new delegation before deletion commits"} {
		t.Run(scenario, func(t *testing.T) {
			ctx := t.Context()
			db, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "team.db"), Migrate: true})
			if err != nil {
				t.Fatal(err)
			}
			pool, err := db.DB.DB()
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = pool.Close() })
			store := controllers.NewMainConversationController(db.DB)
			transactions := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(db.DB))
			const teamID = "team"
			const conversationID = "a1111111111111111111111111111111"
			const localChat = "b1111111111111111111111111111111"
			const receivedChat = "c1111111111111111111111111111111"
			room, err := store.EnsureTeamConversation(ctx, teamID, conversationID)
			if err != nil {
				t.Fatal(err)
			}
			receiver, err := store.Ensure(ctx, "waker", "receiver")
			if err != nil {
				t.Fatal(err)
			}
			root := models.WorkTicket{ID: "root", OriginKind: constants.WorkTicketOriginMain, OriginID: room.ID,
				WorkChatID: localChat, Status: constants.WorkTicketStatusWaiting, Generation: 1}
			linked := models.WorkTicket{ID: "linked", OriginKind: constants.WorkTicketOriginMain, OriginID: receiver.ID,
				WorkChatID: receivedChat, Status: constants.WorkTicketStatusActive, ParentTicketID: root.ID,
				ParentGeneration: 1, CurrentExecutionID: "linked-execution", Generation: 1}
			rows := []any{
				&models.MainConversationWork{ConversationID: room.ID, WorkChatID: localChat, WakerID: "lead", ScopeKey: "room-work"},
				&models.MainConversationWork{ConversationID: receiver.ID, WorkChatID: receivedChat, WakerID: "receiver", ScopeKey: "received-work"},
			}
			switch scenario {
			case "nested delegation":
				middle := models.WorkTicket{ID: "middle", OriginKind: constants.WorkTicketOriginMain, OriginID: receiver.ID,
					Status: constants.WorkTicketStatusCompleted, ParentTicketID: root.ID, ParentGeneration: 1, Generation: 1}
				linked.ParentTicketID = middle.ID
				rows = append(rows, &root, &middle, &linked)
			case "transferred turn still running after its report", "active native authority with idle projection", "missing execution requires exact settlement":
				linked = root
				linked.WorkChatID, linked.CurrentExecutionID = receivedChat, "linked-execution"
				linked.Transferred, linked.Status = true, constants.WorkTicketStatusCompleted
				rows = append(rows, &linked)
			default:
				rows = append(rows, &root)
			}
			for _, row := range rows {
				if err := db.DB.Create(row).Error; err != nil {
					t.Fatal(err)
				}
			}
			var stopped []string
			addDuringDelete := scenario == "new delegation before deletion commits"
			data := t.TempDir()
			chats, err := chat.New(chat.Config{
				StorageDirectory: data, Projects: controllers.NewProjectController(db.DB),
				QueryIndexes: chat.QueryIndexDependencies{Chats: controllers.NewChatController(db.DB), Transactions: transactions, DeletionIntents: controllers.NewChatDeletionIntentController(db.DB)},
				StopExecution: func(_ context.Context, chatID string) error {
					stopped = append(stopped, chatID)
					if chatID == localChat && addDuringDelete {
						addDuringDelete = false
						return db.DB.Create(&linked).Error
					}
					return nil
				},
			})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(chats.Close)
			layout, err := chatstorage.NewLayout(data)
			if err != nil {
				t.Fatal(err)
			}
			var inputs []chat.DormantChat
			for chatID, wakerID := range map[string]string{localChat: "lead", receivedChat: "receiver"} {
				path, err := layout.AgentWorkspace(wakerID)
				if err != nil {
					t.Fatal(err)
				}
				if err := workspace.EnsureAgentWorkspace(path, wakerID); err != nil {
					t.Fatal(err)
				}
				inputs = append(inputs, chat.DormantChat{Chat: models.Chat{ID: chatID, WakerID: wakerID, WorkspaceDirectory: path,
					AdditionalWorkingDirectories: []string{path}, HiddenFromWakerHistory: true}})
			}
			if _, err := chats.CreateDormantChats(ctx, inputs); err != nil {
				t.Fatal(err)
			}
			var finishTransfer func()
			if linked.Transferred && scenario != "missing execution requires exact settlement" {
				// 模拟权威接纳已提交、SQLite 活动投影仍未赶上的间隔。
				store := conversationfixture.New(t, data)
				start, _ := eventlog.MarshalData(eventlog.ExecutionCreatedData{RuntimeID: "codex"})
				if _, err := conversationfixture.CommitFacts(ctx, store, receivedChat, []eventlog.AppendInput{
					{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: linked.CurrentExecutionID, Data: start},
					{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: linked.CurrentExecutionID},
				}); err != nil {
					t.Fatal(err)
				}
				finishTransfer = func() {
					done, _ := eventlog.MarshalData(eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusCompleted})
					if _, err := conversationfixture.CommitFacts(ctx, store, receivedChat, []eventlog.AppendInput{{
						Type: constants.ChatEventTypeExecutionCompleted, ExecutionID: linked.CurrentExecutionID, Data: done,
					}}); err != nil {
						t.Fatal(err)
					}
				}
			}
			if scenario == "transferred turn still running after its report" {
				if err := db.DB.Model(&models.Chat{}).Where("id = ?", receivedChat).UpdateColumn("active_execution_id", linked.CurrentExecutionID).Error; err != nil {
					t.Fatal(err)
				}
			}
			oldChat, oldConvs, oldWorkflow := global.ChatService, global.MainConversationControllerManager, global.WorkflowCreationControllerManager
			t.Cleanup(func() {
				global.ChatService, global.MainConversationControllerManager, global.WorkflowCreationControllerManager = oldChat, oldConvs, oldWorkflow
			})
			global.ChatService, global.MainConversationControllerManager = chats, store
			global.WorkflowCreationControllerManager = controllers.NewWorkflowCreationController(db.DB)
			request, _ := gin.CreateTestContext(httptest.NewRecorder())
			request.Request = httptest.NewRequest("DELETE", "/", nil).WithContext(ctx)
			deletion := &DeleteTeamConversation{TeamID: teamID, ConversationID: room.ID}
			if _, err := deletion.Output(request); !util.HasStatusCode(err, status_error.TeamConversationLinkedWorkActive) {
				t.Fatalf("unfinished linked work did not protect the original conversation: %v", err)
			}
			if _, err := store.Get(ctx, room.ID); err != nil {
				t.Fatalf("rejected deletion removed the conversation: %v", err)
			}
			if _, err := chats.CountUserMessages(ctx, localChat); err != nil {
				t.Fatalf("rejected deletion removed the local journal: %v", err)
			}
			if err := db.DB.Model(&models.WorkTicket{}).Where("id = ?", linked.ID).UpdateColumn("status", constants.WorkTicketStatusStopped).Error; err != nil {
				t.Fatal(err)
			}
			if finishTransfer != nil {
				finishTransfer()
			} else if scenario == "missing execution requires exact settlement" {
				started, finished := int64(10), int64(20)
				if err := controllers.NewWorkTicketController(db.DB).CreateInput(ctx, models.WorkTicketInput{
					TicketID: linked.ID, ExecutionID: linked.CurrentExecutionID, Generation: linked.Generation,
					WorkChatID: receivedChat, ConfirmedAt: &started, FinishedAt: &finished,
				}); err != nil {
					t.Fatal(err)
				}
			} else if err := db.DB.Model(&models.WorkTicket{}).Where("id = ?", linked.ID).UpdateColumn("current_execution_id", "").Error; err != nil {
				t.Fatal(err)
			}
			if _, err := deletion.Output(request); err != nil {
				t.Fatalf("settled work did not release the original conversation for deletion: %v", err)
			}
			if _, err := store.Get(ctx, room.ID); !util.HasStatusCode(err, status_error.ChatNotFound) {
				t.Fatalf("original conversation remained after deletion: %v", err)
			}
			if _, err := chats.CountUserMessages(ctx, receivedChat); err != nil || slices.Contains(stopped, receivedChat) {
				t.Fatalf("deletion affected the separate recipient journal: stopped=%v err=%v", stopped, err)
			}
		})
	}
}
