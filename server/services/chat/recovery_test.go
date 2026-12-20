package chat

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/agent"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversation"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/conversationfixture"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/acp-go/pkg/acpmeta"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
)

func TestCLIChatRecoveryListReadingAndDeletion(t *testing.T) {
	ctx := t.Context()
	root := t.TempDir()
	project := t.TempDir()
	keep := filepath.Join(project, "keep.txt")
	if err := os.WriteFile(keep, []byte("keep"), 0600); err != nil {
		t.Fatal(err)
	}
	const chatID = "11112222333344445555666677778888"
	const otherID = "22223333444455556666777788889999"
	const partnerID = "33334444555566667777888899990000"
	journal := newTestConversationJournal(t, root)
	for id, data := range map[string]eventlog.ChatCreatedData{
		chatID:    {ChatMode: constants.ChatModeCLI, Title: "Native project", ProjectID: "project", WorkspaceDirectory: project, AdditionalWorkingDirectories: []string{project}},
		otherID:   {ChatMode: constants.ChatModeCLI, Title: "Native folder", WorkspaceDirectory: project, AdditionalWorkingDirectories: []string{project}},
		partnerID: {WakerID: "partner", Title: "Native project", WorkspaceDirectory: t.TempDir()},
	} {
		if _, err := journal.Create(id, []eventlog.AppendInput{{Type: constants.ChatEventTypeCreated, Data: marshalData(data)}}); err != nil {
			t.Fatal(err)
		}
	}
	db, manager := newRecoveryTestService(t, root)
	reading := controllers.NewChatReadingController(db)
	manager.queryIndexes.reading = reading
	if err := manager.Start(ctx); err != nil {
		t.Fatal(err)
	}
	origin, err := manager.LoadExecutionOrigin(ctx, chatID)
	if err != nil || origin.ChatMode != constants.ChatModeCLI || origin.WakerID != "" || origin.WorkspaceDirectory != project {
		t.Fatalf("recovered native origin = %+v, %v", origin, err)
	}
	input := ListChatsInput{ChatMode: constants.ChatModeCLI, Limit: 1}
	first, err := manager.ListChats(ctx, input)
	if err != nil || len(first.Resources) != 1 || !first.HasMore || first.Resources[0].WakerID != "" {
		t.Fatalf("first page = %+v, %v", first, err)
	}
	input.BeforeID, input.BeforeUpdatedAt = first.NextBeforeID, first.NextBeforeUpdatedAt
	next, err := manager.ListChats(ctx, input)
	if err != nil || len(next.Resources) != 1 || next.HasMore || next.Resources[0].ID == first.Resources[0].ID {
		t.Fatalf("next page = %+v, %v", next, err)
	}
	if _, err := manager.logStore.Append(chatID, []eventlog.AppendInput{
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: "execution", Data: marshalData(eventlog.ExecutionCreatedData{RuntimeID: "codex"})},
		{Type: constants.ChatEventTypeExecutionFailed, ExecutionID: "execution", Data: marshalData(eventlog.ExecutionFinishedData{Status: constants.ExecutionStatusFailed, ErrorCode: "ChatLogError"})},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := manager.LoadExecutionChat(ctx, chatID); err != nil {
		t.Fatal(err)
	}
	search := ListChatsInput{ChatMode: constants.ChatModeCLI, Query: "PROJECT", Limit: 10}
	page, err := manager.ListChats(ctx, search)
	if err != nil || len(page.Resources) != 1 || page.Resources[0].ID != chatID || page.Resources[0].UnreadMessageCount != 1 || page.Resources[0].LastRuntimeID != "codex" {
		t.Fatalf("unread search = %+v, %v", page, err)
	}
	if err := reading.MarkRead(ctx, constants.LocalReaderID, chatID, "execution", 0, constants.ReadingIntentExplicit); err != nil {
		t.Fatal(err)
	}
	page, err = manager.ListChats(ctx, search)
	if err != nil || len(page.Resources) != 1 || page.Resources[0].UnreadMessageCount != 0 {
		t.Fatalf("read search = %+v, %v", page, err)
	}
	if err := manager.DeleteChat(ctx, chatID); err != nil {
		t.Fatal(err)
	}
	if content, err := os.ReadFile(keep); err != nil || string(content) != "keep" {
		t.Fatalf("deleted real project content: %q, %v", content, err)
	}
	page, err = manager.ListChats(ctx, search)
	if err != nil || len(page.Resources) != 0 {
		t.Fatalf("deleted native chat still visible = %+v, %v", page, err)
	}
}

func TestStartSettlesInterruptedWatchdogStopWithoutInventingConfirmation(t *testing.T) {
	t.Parallel()
	ctx := t.Context()
	journal := newTestConversationJournal(t, t.TempDir())
	const chatID = "watchdog-chat"
	const executionID = "watchdog-execution"
	reason := status_error.RuntimeWatchdogStall.Key()
	_, err := journal.Create(chatID, []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated, Data: recoveryTestData(t, eventlog.ChatCreatedData{
			WakerID: "watchdog-waker", WorkspaceDirectory: t.TempDir(), Title: "Watchdog recovery",
		})},
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: executionID, Data: recoveryTestData(t, eventlog.ExecutionCreatedData{
			RuntimeID: "codex", Model: "fixture",
		})},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
		{Type: constants.ChatEventTypeExecutionWatchdogStopRequested, ExecutionID: executionID, MessageID: executionID,
			Data: recoveryTestData(t, eventlog.WatchdogStopRequestedData{ExecutionID: executionID, ReasonCode: reason, LastProgressAt: 1000, RequestedAt: 2000})},
	})
	if err != nil {
		t.Fatal(err)
	}
	_, manager := newRecoveryTestService(t, journal.Root())
	for range 2 {
		if err := manager.Start(ctx); err != nil {
			t.Fatal(err)
		}
		rows, err := journal.ReadAll(chatID)
		if err != nil || len(rows) != 5 || rows[4].Type != constants.ChatEventTypeExecutionFailed {
			t.Fatalf("recovery did not retain one request and one terminal: %+v %v", rows, err)
		}
		var terminal eventlog.ExecutionFinishedData
		if err := json.Unmarshal(rows[4].Data, &terminal); err != nil || terminal.ErrorCode != reason ||
			terminal.ErrorParams["Confirmed"] != false || terminal.ErrorParams["Settled"] != true {
			t.Fatalf("lost original cause or invented native confirmation: %+v %v", terminal, err)
		}
		manager.Close()
	}
}

func TestStartConfirmsCanonicalWatchdogCancellationBeforeChatLink(t *testing.T) {
	ctx := t.Context()
	journal := newTestConversationJournal(t, t.TempDir())
	_, manager := newRecoveryTestService(t, journal.Root(), journal.Store)
	const chatID = "watchdog-confirmed-chat"
	const executionID = "watchdog-confirmed-execution"
	reason := status_error.RuntimeWatchdogStall.Key()
	if _, err := journal.Create(chatID, []eventlog.AppendInput{
		{Type: constants.ChatEventTypeCreated, Data: marshalData(eventlog.ChatCreatedData{WakerID: "fixture", WorkspaceDirectory: t.TempDir()})},
		{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: executionID, Data: marshalData(eventlog.ExecutionCreatedData{RuntimeID: "codex"})},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
	}); err != nil {
		t.Fatal(err)
	}
	session := agent.NativeSessionKey{Provider: "codex", Subject: "fixture", SessionID: "watchdog-session"}
	input := agent.HostInput{Session: session, HostInvocationID: executionID, AdapterInputID: "watchdog-input",
		ExecutionID: executionID, AssistantMessageID: executionID}
	if _, err := conversationfixture.Commit(ctx, journal.Store, chatID, []agent.ConversationChange{
		{Binding: &agent.NativeBinding{Session: session}}, {Input: &input},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := journal.Append(chatID, []eventlog.AppendInput{{
		Type: constants.ChatEventTypeExecutionWatchdogStopRequested, ExecutionID: executionID, MessageID: executionID,
		Data: marshalData(eventlog.WatchdogStopRequestedData{ExecutionID: executionID, ReasonCode: reason, LastProgressAt: 1000, RequestedAt: 2000}),
	}}); err != nil {
		t.Fatal(err)
	}
	key := agent.NativeResultKey{Session: session, InvocationID: "watchdog-cancelled-invocation"}
	if err := journal.Store.CommitNativeResult(ctx, agent.NativeResult{Key: key, Turn: acpmeta.NativeTurn{
		InvocationID: key.InvocationID, Origin: acpmeta.NativeTurnOriginHost, Status: acpmeta.NativeTurnCancelled,
		ConsumedInputIDs: []string{input.AdapterInputID},
	}}); err != nil {
		t.Fatal(err)
	}
	if err := manager.Start(ctx); err != nil {
		t.Fatal(err)
	}
	terminal, err := manager.readCommittedTerminal(ctx, chatID, executionID)
	if err != nil || terminal.Type != constants.ChatEventTypeExecutionFailed {
		t.Fatalf("recovered terminal = %+v, error = %v", terminal, err)
	}
	var data eventlog.ExecutionFinishedData
	if err := json.Unmarshal(terminal.Data, &data); err != nil || data.ErrorCode != reason ||
		data.ErrorParams["Confirmed"] != true || data.ErrorParams["Settled"] != true {
		t.Fatalf("original cancellation was not confirmed: %+v, %v", data, err)
	}
	manager.Close()
	if err := manager.Start(ctx); err != nil {
		t.Fatal(err)
	}
	if latest, err := journal.ReadLatestSequence(chatID); err != nil || latest != terminal.Sequence {
		t.Fatalf("reopening appended another terminal: latest=%d, first=%d, error=%v", latest, terminal.Sequence, err)
	}
}

func TestStartIsolatesCorruptChatLog(t *testing.T) {
	t.Parallel()
	logStore := newTestConversationJournal(t, t.TempDir())
	chatID := "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	logPath, err := logStore.LogPath(chatID)
	if err != nil {
		t.Fatalf("LogPath() error = %v", err)
	}
	if err := os.MkdirAll(filepath.Dir(logPath), 0o700); err != nil {
		t.Fatalf("MkdirAll() error = %v", err)
	}
	if err := os.WriteFile(
		logPath,
		[]byte("not-json\n"),
		0o600,
	); err != nil {
		t.Fatalf("write corrupt log: %v", err)
	}
	_, manager := newRecoveryTestService(t, logStore.Root())
	if err := manager.Start(context.Background()); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	health := manager.RecoveryHealth()
	if health.Isolated != 1 || len(health.Chats) != 1 ||
		health.Chats[0].State != constants.ChatRecoveryStateIsolated {
		t.Fatalf("RecoveryHealth() = %+v", health)
	}
}

func TestStartRebuildsMissingCurrentProjectionWithoutHistoricalRows(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	logStore := newTestConversationJournal(t, t.TempDir())
	chatID := "71717171717171717171717171717171"
	executionID := "72727272727272727272727272727272"
	records, err := logStore.Create(chatID, []eventlog.AppendInput{
		{
			Type: constants.ChatEventTypeCreated,
			Data: recoveryTestData(t, eventlog.ChatCreatedData{
				WakerID:            "73737373737373737373737373737373",
				WorkspaceDirectory: t.TempDir(),
				Title:              "重建当前投影",
			}),
		},
		{
			Type:        constants.ChatEventTypeExecutionCreated,
			ExecutionID: executionID,
			Data: recoveryTestData(t, eventlog.ExecutionCreatedData{
				RuntimeID: "codex",
				Model:     "gpt-5",
			}),
		},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
		{
			Type:        constants.ChatEventTypeExecutionCompleted,
			ExecutionID: executionID,
			Data: recoveryTestData(t, eventlog.ExecutionFinishedData{
				Status: constants.ExecutionStatusCompleted,
			}),
		},
	})
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	database, manager := newRecoveryTestService(t, logStore.Root())
	if err := manager.Start(ctx); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	chat, err := controllers.NewChatController(database).Get(ctx, chatID)
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	if chat.LatestSequence != records[len(records)-1].Sequence ||
		chat.ActiveExecutionID != "" || chat.LastRuntimeID != "codex" {
		t.Fatalf("rebuilt Chat = %+v", chat)
	}
	assertTableAbsent(t, database, "message_offsets")
	assertTableAbsent(t, database, "executions")
	health := manager.RecoveryHealth()
	if health.Missing != 1 || health.Rebuilt != 1 || health.Isolated != 0 {
		t.Fatalf("RecoveryHealth() = %+v", health)
	}
}

func TestStartReopensWithoutDerivedConversationIndex(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	logStore := newTestConversationJournal(t, t.TempDir())
	chatID := "81818181818181818181818181818181"
	wakerID := "82828282828282828282828282828282"
	workspaceDirectory := t.TempDir()
	records, err := logStore.Create(chatID, []eventlog.AppendInput{{
		Type: constants.ChatEventTypeCreated,
		Data: recoveryTestData(t, eventlog.ChatCreatedData{
			WakerID:            wakerID,
			WorkspaceDirectory: workspaceDirectory,
			Title:              "索引恢复",
		}),
	}})
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	indexPath, err := logStore.IndexPath(chatID)
	if err != nil {
		t.Fatalf("IndexPath() error = %v", err)
	}
	logStore.Store.Close()
	if err := os.Remove(indexPath); err != nil {
		t.Fatalf("Remove(index) error = %v", err)
	}
	database, manager := newRecoveryTestService(t, logStore.Root())
	if err := controllers.NewChatController(database).Create(ctx, models.Chat{
		ID:                 chatID,
		WakerID:            wakerID,
		WorkspaceDirectory: workspaceDirectory,
		Title:              "索引恢复",
		LatestSequence:     records[0].Sequence,
		CreatedAt:          records[0].RecordedAt,
		UpdatedAt:          records[0].RecordedAt,
	}); err != nil {
		t.Fatalf("Create projection error = %v", err)
	}

	if err := manager.Start(ctx); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	version, err := manager.logStore.(*conversationJournal).ReadVersion(ctx, chatID)
	if err != nil || version != records[0].Sequence {
		t.Fatalf("reopened version = %d, %v", version, err)
	}
	if health := manager.RecoveryHealth(); health.Isolated != 0 {
		t.Fatalf("recovered current log was isolated: %+v", health)
	}
}

func TestStartReplaysOnlyLaggingCurrentTailAndCancelsInterruptedExecution(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	logStore := newTestConversationJournal(t, t.TempDir())
	chatID := "11111111111111111111111111111111"
	executionID := "22222222222222222222222222222222"
	wakerID := "33333333333333333333333333333333"
	workingDirectory := t.TempDir()
	created, err := logStore.Create(chatID, []eventlog.AppendInput{{
		Type: constants.ChatEventTypeCreated,
		Data: recoveryTestData(t, eventlog.ChatCreatedData{
			WakerID:            wakerID,
			WorkspaceDirectory: workingDirectory,
			Title:              "恢复尾部",
		}),
	}})
	if err != nil {
		t.Fatalf("Create() error = %v", err)
	}
	database, manager := newRecoveryTestService(t, logStore.Root(), logStore.Store)
	chatController := controllers.NewChatController(database)
	if err := chatController.Create(ctx, models.Chat{
		ID:                 chatID,
		WakerID:            wakerID,
		WorkspaceDirectory: workingDirectory,
		Title:              "恢复尾部",
		LatestSequence:     created[0].Sequence,
		CreatedAt:          created[0].RecordedAt,
		UpdatedAt:          created[0].RecordedAt,
	}); err != nil {
		t.Fatalf("Create projection error = %v", err)
	}
	appended, err := logStore.Append(chatID, []eventlog.AppendInput{
		{
			Type: constants.ChatEventTypeTitleUpdated,
			Data: recoveryTestData(t, eventlog.ChatTitleUpdatedData{Title: "尾部新标题"}),
		},
		{
			Type:        constants.ChatEventTypeExecutionCreated,
			ExecutionID: executionID,
			Data: recoveryTestData(t, eventlog.ExecutionCreatedData{
				RuntimeID: "claude",
				Model:     "sonnet",
			}),
		},
		{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
	})
	if err != nil {
		t.Fatalf("Append() error = %v", err)
	}
	if err := manager.Start(ctx); err != nil {
		t.Fatalf("Start() error = %v", err)
	}
	recovered, err := logStore.ReadAll(chatID)
	if err != nil {
		t.Fatalf("ReadAll() error = %v", err)
	}
	terminal := recovered[len(recovered)-1]
	if terminal.Type != constants.ChatEventTypeExecutionCanceled ||
		terminal.Sequence != appended[len(appended)-1].Sequence+1 {
		t.Fatalf("terminal = %+v", terminal)
	}
	chat, err := chatController.Get(ctx, chatID)
	if err != nil {
		t.Fatalf("Get() error = %v", err)
	}
	if chat.Title != "尾部新标题" || chat.ActiveExecutionID != "" ||
		chat.LatestSequence != terminal.Sequence || chat.LastRuntimeID != "claude" {
		t.Fatalf("recovered Chat = %+v", chat)
	}
	manager.Close()
	if err := manager.Start(ctx); err != nil {
		t.Fatalf("second Start() error = %v", err)
	}
	afterSecondStart, err := logStore.ReadAll(chatID)
	if err != nil || len(afterSecondStart) != len(recovered) {
		t.Fatalf("second recovery records = %d, error = %v", len(afterSecondStart), err)
	}
}

func TestStartRecoversDurableNativeCompletionInOrdinaryChat(t *testing.T) {
	for _, name := range []string{"rebuild", "incremental", "unreadable-native-result", "corrupt-native-result"} {
		t.Run(name, func(t *testing.T) {
			ctx := t.Context()
			journal := newTestConversationJournal(t, t.TempDir())
			_, manager := newRecoveryTestService(t, journal.Root(), journal.Store)
			const chatID = "11111111111111111111111111111111"
			const executionID = "22222222222222222222222222222222"
			const userID = "33333333333333333333333333333333"
			const answer = "A complete original answer."
			_, err := journal.Create(chatID, []eventlog.AppendInput{
				{Type: constants.ChatEventTypeCreated, Data: marshalData(eventlog.ChatCreatedData{WakerID: "fixture", WorkspaceDirectory: t.TempDir()})},
				{Type: constants.ChatEventTypeUserMessageCreated, MessageID: userID, Data: marshalData(eventlog.MessageCreatedData{
					Role: constants.MessageRoleUser, Content: "An ordinary question.",
				})},
			})
			if err != nil {
				t.Fatal(err)
			}
			if name == "incremental" || name == "corrupt-native-result" {
				if err := manager.Start(ctx); err != nil {
					t.Fatal(err)
				}
				manager.Close()
			}
			if _, err := journal.Append(chatID, []eventlog.AppendInput{
				{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: executionID,
					Data: marshalData(eventlog.ExecutionCreatedData{UserMessageID: userID, RuntimeID: "codex"})},
				{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: executionID},
			}); err != nil {
				t.Fatal(err)
			}
			session := agent.NativeSessionKey{Provider: "codex", Subject: "fixture", SessionID: "ordinary-native"}
			input := agent.HostInput{Session: session, HostInvocationID: executionID, AdapterInputID: "ordinary-input",
				ExecutionID: executionID, AssistantMessageID: executionID}
			if _, err = conversationfixture.Commit(ctx, journal.Store, chatID, []agent.ConversationChange{
				{Binding: &agent.NativeBinding{Session: session}}, {Input: &input},
			}); err != nil {
				t.Fatal(err)
			}
			key := agent.NativeResultKey{Session: session, InvocationID: "ordinary-result"}
			if err := journal.Store.CommitNativeResult(ctx, agent.NativeResult{Key: key, StopReason: "end_turn",
				FinalMessage: &agent.NativeFinalMessage{ID: "assistant-answer", Text: answer}, Turn: acpmeta.NativeTurn{
					InvocationID: key.InvocationID, Origin: acpmeta.NativeTurnOriginHost, Status: acpmeta.NativeTurnCompleted,
					ConsumedInputIDs: []string{input.AdapterInputID},
				}}); err != nil {
				t.Fatal(err)
			}
			if name == "unreadable-native-result" {
				manager.recovery.logStore = &unreadableNativeRecoveryJournal{chatJournalStorage: manager.logStore}
			}
			if name == "corrupt-native-result" {
				dir := filepath.Join(journal.Root(), constants.NativeConversationDirectoryName)
				entries, err := os.ReadDir(dir)
				if err != nil || len(entries) != 1 {
					t.Fatalf("native fixture must own one shard: %v / %v", entries, err)
				}
				if err := os.WriteFile(filepath.Join(dir, entries[0].Name()), []byte("damaged terminal data\n"), 0o600); err != nil {
					t.Fatal(err)
				}
			}
			if err := manager.Start(ctx); err != nil {
				t.Fatal(err)
			}
			if name == "unreadable-native-result" {
				after, pending := manager.recovery.pendingSettlement(chatID)
				if !pending {
					t.Fatal("temporarily unreadable native evidence was treated as an interrupted execution")
				}
				if err := manager.repairDeferredSettlement(ctx, chatID, after); err != nil {
					t.Fatal(err)
				}
				if manager.RecoveringExecution(chatID, executionID) {
					t.Fatal("execution stayed pending after recovery")
				}
			}
			execution, err := manager.ReadExecution(ctx, chatID, executionID)
			if name == "corrupt-native-result" {
				if err != nil || execution.Status != constants.ExecutionStatusFailed ||
					execution.ErrorCode != status_error.ConversationInputUnconfirmed.Key() {
					t.Fatalf("unknown native outcome was not settled on the original identity: %+v / %v", execution, err)
				}
				binding, err := journal.Store.ReadBinding(ctx, chatID)
				if err != nil || binding != nil || manager.RecoveringExecution(chatID, executionID) {
					t.Fatalf("settled native owner retained its input gate: %+v / %v", binding, err)
				}
				version, err := journal.ReadLatestSequence(chatID)
				if err != nil {
					t.Fatal(err)
				}
				manager.Close()
				if err := manager.Start(ctx); err != nil {
					t.Fatal(err)
				}
				if after, err := journal.ReadLatestSequence(chatID); err != nil || after != version {
					t.Fatalf("restarting rewrote the unknown native outcome: %d / %v", after, err)
				}
				return
			}
			if err != nil || execution.Status != constants.ExecutionStatusCompleted {
				t.Fatalf("recovered execution = %+v, error = %v", execution, err)
			}
			messages, err := manager.ReadExecutionMessages(ctx, chatID, executionID)
			if err != nil || len(messages) != 2 || messages[1].Role != constants.MessageRoleAssistant || messages[1].Content != answer {
				t.Fatalf("recovered messages = %+v, error = %v", messages, err)
			}
			if name == "incremental" && manager.RecoveryHealth().Repaired != 1 {
				t.Fatalf("expected incremental recovery: %+v", manager.RecoveryHealth())
			}
		})
	}
}

func TestDeferredRecoveryLeavesSuccessorRunning(t *testing.T) {
	const chatID = "11111111111111111111111111111111"
	const originalID = "22222222222222222222222222222222"
	const successorID = "33333333333333333333333333333333"
	const wakerID = "fixture"
	ctx := t.Context()
	journal := newTestConversationJournal(t, t.TempDir())
	_, manager := newRecoveryTestService(t, journal.Root(), journal.Store)
	if _, err := journal.Create(chatID, []eventlog.AppendInput{{
		Type: constants.ChatEventTypeCreated,
		Data: marshalData(eventlog.ChatCreatedData{WakerID: wakerID, WorkspaceDirectory: t.TempDir()}),
	}}); err != nil {
		t.Fatal(err)
	}
	if err := manager.Start(ctx); err != nil {
		t.Fatal(err)
	}
	manager.Close()
	started := func(id string) []eventlog.AppendInput {
		return []eventlog.AppendInput{
			{Type: constants.ChatEventTypeExecutionCreated, ExecutionID: id, Data: marshalData(eventlog.ExecutionCreatedData{RuntimeID: "codex"})},
			{Type: constants.ChatEventTypeExecutionStarted, ExecutionID: id},
		}
	}
	if _, err := journal.Append(chatID, started(originalID)); err != nil {
		t.Fatal(err)
	}
	manager.queryIndexes.chatController = &failedRecoveryProjection{ChatController: manager.queryIndexes.chatController}
	if err := manager.Start(ctx); err != nil {
		t.Fatal(err)
	}
	attempt, pending := manager.recovery.pendingSettlement(chatID)
	if !pending || attempt.executionID != originalID {
		t.Fatalf("original recovery was not deferred: %+v", attempt)
	}
	original, err := manager.ReadExecution(ctx, chatID, originalID)
	if err != nil || original.Status != constants.ExecutionStatusCanceled {
		t.Fatalf("original terminal missing before successor admission: %+v, %v", original, err)
	}

	// 接纳门只覆盖原子接纳。释放后，后继原生执行仍可以正常运行。
	release, err := chatstorage.AcquireAdmission(manager.storage.Root(), wakerID, chatID)
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	admission, err := manager.LoadExecutionContext(ctx, chatID)
	if err != nil || admission.Chat.ActiveExecutionID != "" {
		t.Fatalf("successor could not see the old durable terminal: %+v, %v", admission.Chat, err)
	}
	if _, err := manager.CommitAcceptedTurn(ctx, StartedTurn{
		Chat: admission.Chat, Execution: models.Execution{ID: successorID, ChatID: chatID, Status: constants.ExecutionStatusRunning},
		Facts: started(successorID),
	}); err != nil {
		t.Fatal(err)
	}
	release()

	if err := manager.repairDeferredSettlement(ctx, chatID, attempt); err != nil {
		t.Fatal(err)
	}
	successor, err := manager.ReadExecution(ctx, chatID, successorID)
	if err != nil || successor.Status != constants.ExecutionStatusRunning {
		t.Fatalf("deferred recovery changed its live successor: %+v, %v", successor, err)
	}
}

// failedRecoveryProjection 模拟原终态写入后 SQLite 投影暂时失败。
type failedRecoveryProjection struct {
	// ChatController 保留真实 SQLite 投影。
	controllers.ChatController
	// failed 表示首次投影故障已注入。
	failed bool
}

func (p *failedRecoveryProjection) AdvanceProjection(ctx context.Context, chatID string, after int64, fields map[string]any) error {
	if !p.failed && fields["active_execution_id"] == "" {
		p.failed = true
		return status_error.DatabaseError
	}
	return p.ChatController.AdvanceProjection(ctx, chatID, after, fields)
}

// unreadableNativeRecoveryJournal 模拟一次原生终态读取故障，后续仍从同一权威存储查询。
type unreadableNativeRecoveryJournal struct {
	// chatJournalStorage 保留真实 Chat 与原生证据读取。
	chatJournalStorage
	// failed 表示已经注入第一次读取错误。
	failed bool
}

func (j *unreadableNativeRecoveryJournal) recoverNativeCompletion(ctx context.Context, chatID, executionID string) (bool, error) {
	if !j.failed {
		j.failed = true
		return false, status_error.ChatLogError
	}
	return j.chatJournalStorage.recoverNativeCompletion(ctx, chatID, executionID)
}

func newRecoveryTestService(t *testing.T, logDirectory string, stores ...*conversation.Store) (*gorm.DB, *service) {
	t.Helper()
	database, err := dbhelper.NewDB(conf.DB{
		Type:    conf.Sqlite,
		DBName:  filepath.Join(t.TempDir(), "recovery.db"),
		Migrate: true,
	})
	if err != nil {
		t.Fatalf("NewDB() error = %v", err)
	}
	sqlDB, err := database.DB.DB()
	if err != nil {
		t.Fatalf("DB() error = %v", err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })
	var store *conversation.Store
	if len(stores) > 0 {
		store = stores[0]
	}
	manager := newTestService(t, Config{
		Conversations:    store,
		StorageDirectory: logDirectory,
		QueryIndexes: QueryIndexDependencies{
			Chats:           controllers.NewChatController(database.DB),
			DeletionIntents: controllers.NewChatDeletionIntentController(database.DB),
			Transactions: controllers.NewTransactionController(
				dbhelper.NewGormTransactionManager(database.DB),
			),
		},
	})
	t.Cleanup(manager.Close)
	return database.DB, manager
}

func recoveryTestData(t *testing.T, value interface{}) json.RawMessage {
	t.Helper()
	data, err := eventlog.MarshalData(value)
	if err != nil {
		t.Fatalf("MarshalData() error = %v", err)
	}
	return data
}

func assertTableAbsent(t *testing.T, database *gorm.DB, table string) {
	t.Helper()
	if database.Migrator().HasTable(table) {
		t.Fatalf("table %q exists, want SQLite current projections only", table)
	}
}
