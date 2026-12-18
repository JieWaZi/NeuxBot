package main_conversations

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/messageview"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestMainAndSourceQuestionHistoryAfterRendererAndCoreRestart(t *testing.T) {
	t.Run("regular input", func(t *testing.T) {
		testMainAndSourceQuestionHistory(t, "waker", false)
	})
	t.Run("onboarding", func(t *testing.T) {
		testMainAndSourceQuestionHistory(t, "waker", true)
	})
	t.Run("team source identity", func(t *testing.T) {
		testMainAndSourceQuestionHistory(t, "team", false)
	})
}

func testMainAndSourceQuestionHistory(t *testing.T, kind string, onboarding bool) {
	ctx := t.Context()
	db, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "core.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := db.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = connection.Close() })
	oldMain, oldStore, oldTransactions, oldChats := global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager, global.ChatService
	oldChatStore := global.ChatControllerManager
	t.Cleanup(func() {
		global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager, global.ChatService = oldMain, oldStore, oldTransactions, oldChats
		global.ChatControllerManager = oldChatStore
	})
	wakers, teams := controllers.NewWakerController(db.DB), controllers.NewChannelController(db.DB)
	transactions := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(db.DB))
	chatStore := controllers.NewChatController(db.DB)
	global.ChatControllerManager = chatStore
	mainStore := controllers.NewMainConversationController(db.DB)
	main := mainconversation.New(mainStore, transactions, wakers, teams)
	global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager = main, mainStore, transactions
	if err := wakers.Create(ctx, models.Waker{ID: "partner", Name: "伙伴"}); err != nil {
		t.Fatal(err)
	}
	subjectID := "partner"
	if kind == "team" {
		subjectID = "team"
		if err := teams.Create(ctx, models.Channel{ID: subjectID, Name: "Team", LeadWakerID: "partner"}, []models.ChannelMember{{ChannelID: subjectID, WakerID: "partner"}}); err != nil {
			t.Fatal(err)
		}
	}
	scope := "managed"
	actor := string(constants.ChannelMessageActorUser)
	if onboarding {
		scope = mainconversation.DefaultWorkScope
		actor = constants.WakerOnboardingActor
	}
	work, err := main.ReserveWork(ctx, kind, subjectID, "partner", scope)
	if err != nil {
		t.Fatal(err)
	}
	config := chat.Config{
		StorageDirectory: t.TempDir(),
		Projects:         controllers.NewProjectController(db.DB),
		QueryIndexes: chat.QueryIndexDependencies{
			Chats: chatStore, Transactions: transactions,
			DeletionIntents: controllers.NewChatDeletionIntentController(db.DB),
		},
	}
	startChat := func() chat.Module {
		t.Helper()
		module, err := chat.New(config)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(module.Close)
		if err := module.Start(ctx); err != nil {
			t.Fatal(err)
		}
		global.ChatService = module
		return module
	}
	module := startChat()
	workspace := t.TempDir()
	sourceChat := models.Chat{
		ID: work.WorkChatID, WakerID: "partner", HiddenFromWakerHistory: true,
		WorkspaceDirectory: workspace, AdditionalWorkingDirectories: []string{workspace},
	}
	const executionID, questionID, sourceInputID = "work-execution", "original-question", "source-input"
	data := func(value any) []byte {
		t.Helper()
		result, err := json.Marshal(value)
		if err != nil {
			t.Fatal(err)
		}
		return result
	}
	facts := []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated, Data: data(eventlog.ChatCreatedData{
			WakerID: sourceChat.WakerID, HiddenFromWakerHistory: true, WorkspaceDirectory: workspace, AdditionalWorkingDirectories: []string{workspace},
		})},
		{Type: constants.ChatEventTypeUserMessageCreated, MessageID: sourceInputID, Data: data(eventlog.MessageCreatedData{
			Role: constants.MessageRoleUser, Actor: actor, Content: "原交办",
		})},
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: executionID, Data: data(eventlog.ExecutionCreatedData{RuntimeID: "codex", UserMessageID: sourceInputID})},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
	}
	if _, err := module.CommitAcceptedTurn(ctx, chat.StartedTurn{
		NewChat: true, Chat: sourceChat, Facts: facts,
		Execution: models.Execution{ID: executionID, ChatID: sourceChat.ID, UserMessageID: sourceInputID, RuntimeID: "codex", Status: constants.ExecutionStatusRunning},
	}); err != nil {
		t.Fatal(err)
	}
	var input models.MainConversationMessage
	if onboarding {
		input, _, err = main.PublishWithReceipt(ctx, work.WorkChatID, executionID, constants.WakerOnboardingStartedKey, "正在设置伙伴", "")
	} else {
		input, err = main.AdmitUser(ctx, kind, subjectID, models.MainConversationInput{
			ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: executionID,
			Input: workinput.Input{SubmissionID: "submit"}, PublicContent: "原交办",
		}, func(context.Context) error { return nil })
	}
	if err != nil {
		t.Fatal(err)
	}
	request, err := module.AppendInteractionFact(work.WorkChatID, eventlog.AppendInput{
		Type: constants.ChatEventTypeElicitationRequested, ExecutionID: executionID,
		Data: data(eventlog.ElicitationRequestedData{
			ElicitationID: questionID, Mode: "url", Message: "原来问的问题", URL: "https://example.invalid/?temporary=token",
		}),
	})
	if err != nil {
		t.Fatal(err)
	}
	module.PublishInteractionFact(ctx, request)
	readViews := func() (MainConversationResponse, MainConversationSourceResponse) {
		t.Helper()
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
		mainResponse, err := (&GetMainConversation{SubjectType: kind, SubjectID: subjectID}).Output(c)
		if err != nil {
			t.Fatalf("main history: %v", err)
		}
		sourceResponse, err := (&GetMainConversationSource{SubjectType: kind, SubjectID: subjectID, WorkChatID: work.WorkChatID}).Output(c)
		if err != nil {
			t.Fatalf("source history: %+v, recovery: %+v, error: %v", mainResponse, global.ChatService.RecoveryHealth(), err)
		}
		return mainResponse.(MainConversationResponse), sourceResponse.(MainConversationSourceResponse)
	}
	var originalTeamQuestion MainConversationQuestion
	for i := 0; i < 2; i++ {
		mainPage, sourcePage := readViews()
		if len(mainPage.Messages) != 1 || len(mainPage.Messages[0].Questions) != 0 || len(mainPage.ActiveWork) != 1 ||
			!mainPage.ActiveWork[0].WaitingElicitation || len(sourcePage.Chat.PendingElicitations) != 1 {
			t.Fatalf("fresh page lost live question or duplicated it as history: %+v, %+v", mainPage, sourcePage.Chat)
		}
		if onboarding && (mainPage.DefaultSource == nil || mainPage.DefaultSource.ID != work.WorkChatID ||
			mainPage.Messages[0].ForkExecutionID != executionID || mainPage.ActiveWork[0].DefaultConversation) {
			t.Fatalf("建档问答未关联到主会话的默认来源: %+v", mainPage)
		}
		if kind == "team" {
			if len(mainPage.TeamQuestions) != 1 {
				t.Fatalf("team must have one live question: %+v", mainPage.TeamQuestions)
			}
			originalTeamQuestion = mainPage.TeamQuestions[0]
			if originalTeamQuestion.SourceWakerID != sourceChat.WakerID || originalTeamQuestion.WorkChatID != work.WorkChatID ||
				originalTeamQuestion.ExecutionID != executionID || originalTeamQuestion.ElicitationID != questionID ||
				originalTeamQuestion.InputMessageID != input.ID || originalTeamQuestion.RequestedAt <= 0 ||
				originalTeamQuestion.Result != "" || originalTeamQuestion.URL != "" {
				t.Fatalf("wrong live question provenance: %+v", originalTeamQuestion)
			}
		}
	}

	module.Close()
	// 模拟启动时需要重建的旧查询投影，权威日志与工作绑定保持原状。
	if err := db.DB.Model(&models.Chat{}).Where("id = ?", work.WorkChatID).UpdateColumn("created_at", int64(1)).Error; err != nil {
		t.Fatal(err)
	}
	if health := startChat().RecoveryHealth(); health.Rebuilt != 1 {
		t.Fatalf("expected Core to rebuild the original Chat projection: %+v", health)
	}
	mainPage, sourcePage := readViews()
	if len(mainPage.ActiveWork) != 0 || len(sourcePage.Chat.PendingElicitations) != 0 ||
		len(mainPage.Messages) != 1 || mainPage.Messages[0].ID != input.ID || mainPage.Messages[0].Readable != onboarding {
		t.Fatalf("Core restart lost history or produced an actionable fake: %+v, %+v", mainPage, sourcePage.Chat)
	}
	var projected messageview.MessageQuestion
	if kind == "team" {
		if len(mainPage.Messages[0].Questions) != 0 || len(mainPage.TeamQuestions) != 1 {
			t.Fatalf("team question was duplicated or lost after restart: %+v", mainPage)
		}
		question := mainPage.TeamQuestions[0]
		if question.WorkChatID != originalTeamQuestion.WorkChatID || question.ExecutionID != originalTeamQuestion.ExecutionID ||
			question.SourceWakerID != originalTeamQuestion.SourceWakerID || question.InputMessageID != originalTeamQuestion.InputMessageID ||
			question.RequestedAt != originalTeamQuestion.RequestedAt {
			t.Fatalf("team question moved or changed author after restart: before=%+v after=%+v", originalTeamQuestion, question)
		}
		projected = question.MessageQuestion
		// 另一成员的发言占据最新页时，已处理的卡仍按自己的提问时间留在这一页。
		_, _, err := global.MainConversationControllerManager.Append(ctx, models.MainConversationMessage{
			ID: "recent-message", ConversationID: input.ConversationID, Role: string(constants.MessageRoleUser),
			Content: "另一成员的交办", CreatedAt: originalTeamQuestion.RequestedAt,
		}, kind, subjectID)
		if err != nil {
			t.Fatal(err)
		}
		mainRequest, _ := gin.CreateTestContext(httptest.NewRecorder())
		mainRequest.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
		latest, err := (&GetMainConversation{SubjectType: kind, SubjectID: subjectID, Limit: 1}).Output(mainRequest)
		if err != nil {
			t.Fatal(err)
		}
		latestPage := latest.(MainConversationResponse)
		if len(latestPage.Messages) != 1 || latestPage.Messages[0].ID != "recent-message" ||
			len(latestPage.TeamQuestions) != 1 || latestPage.TeamQuestions[0].InputMessageID != input.ID ||
			latestPage.TeamQuestions[0].Result != constants.ElicitationResultInvalidated {
			t.Fatalf("question disappeared from the latest page: %+v", latestPage)
		}
	} else {
		if len(mainPage.Messages[0].Questions) != 1 {
			t.Fatalf("personal question was lost after restart: %+v", mainPage)
		}
		projected = mainPage.Messages[0].Questions[0]
	}
	if projected.ElicitationID != questionID || projected.Message != "原来问的问题" ||
		projected.Result != constants.ElicitationResultInvalidated || projected.URL != "" {
		t.Fatalf("interrupted question did not preserve its original safe display: %+v", projected)
	}
	if kind == "waker" && !onboarding {
		followup, err := main.AdmitUser(ctx, kind, subjectID, models.MainConversationInput{
			ConversationID: work.ConversationID, WorkChatID: work.WorkChatID, ExecutionID: executionID, SourceMessageID: "second-input",
			Input: workinput.Input{SubmissionID: "followup"}, PublicContent: "同轮补充",
		}, func(context.Context) error { return nil })
		if err != nil {
			t.Fatal(err)
		}
		for _, limit := range []int{2, 1} {
			c, _ := gin.CreateTestContext(httptest.NewRecorder())
			c.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
			response, err := (&GetMainConversation{SubjectType: kind, SubjectID: subjectID, Limit: limit}).Output(c)
			if err != nil {
				t.Fatal(err)
			}
			rows := response.(MainConversationResponse).Messages
			if len(rows) != limit || rows[limit-1].ID != followup.ID || len(rows[limit-1].Questions) != 0 {
				t.Errorf("limit %d: same-turn follow-up repeated the question: %+v", limit, rows)
			}
			if limit == 2 && (len(rows) != 2 || rows[0].ID != input.ID || len(rows[0].Questions) != 1 || rows[0].Questions[0].ElicitationID != questionID) {
				t.Errorf("original input lost its question: %+v", rows)
			}
		}
	}
	for _, message := range sourcePage.Resources {
		if message.Question != nil && message.Question.ElicitationID == questionID {
			if message.Question.Result != projected.Result || message.Question.URL != "" {
				t.Fatalf("source history disagrees with main question: %+v", message.Question)
			}
			return
		}
	}
	t.Fatal("source history lost the interrupted question")
}
