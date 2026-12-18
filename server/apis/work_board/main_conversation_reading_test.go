package work_board

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/apis/workspace_attention"
	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/chat/eventlog"
	"github.com/JieWaZi/NeuxBot/server/internal/notification/events"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"gorm.io/gorm/logger"
)

func TestAutomaticReportsUseOneWorkBoardReadingTarget(t *testing.T) {
	db := boardDatabase(t)
	ctx := t.Context()
	reader := constants.LocalReaderID
	wakerID, taskID := util.New(), util.New()
	for _, row := range []any{
		&models.Waker{ID: wakerID, Name: "报告伙伴"},
		&models.AutomaticTask{ID: taskID, WakerID: wakerID},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	addRun := func() models.AutomaticRun {
		t.Helper()
		run := models.AutomaticRun{
			ID: util.New(), TaskID: taskID, WakerID: wakerID, Source: constants.AutomaticRunSourceSchedule,
			OccurrenceKey: util.New(), Admission: constants.AutomaticRunAdmissionAccepted,
			ChatID: util.New(), ExecutionID: util.New(), ReportState: constants.AutomaticReportStatePending,
			Configuration: models.AutomaticTaskConfiguration{ReportDestination: constants.AutomaticReportDestinationMainConversation},
		}
		for _, row := range []any{
			&run,
			&models.Chat{ID: run.ChatID, WakerID: wakerID, HiddenFromWakerHistory: true, LatestReadableSequence: 3},
			&models.ChatReadCursor{ChatID: run.ChatID, ReaderID: reader},
			&models.ChatReadableMessage{ChatID: run.ChatID, MessageID: run.ExecutionID, ExecutionID: run.ExecutionID, OrderSequence: 3, Kind: "answer"},
		} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		return run
	}
	delivered, quiet, unavailable := addRun(), addRun(), addRun()
	checkLive := func(query string, want bool) {
		t.Helper()
		value, err := callBoard(t, &GetWorkBoardLiveTarget{}, query, nil, nil)
		if err != nil || value.(WorkBoardLiveTarget).Valid != want {
			t.Fatalf("live target %s = %+v, %v; want valid=%t", query, value, err, want)
		}
	}
	checkSourceLive := func(run models.AutomaticRun, want bool) {
		t.Helper()
		checkLive("?operation=completed&workKind=chat&workId="+run.ChatID+"&chatId="+run.ChatID+
			"&executionId="+run.ExecutionID+"&messageId="+run.ExecutionID, want)
	}
	checkTargets := func(want map[string]string) {
		t.Helper()
		value, err := callBoard(t, &GetWorkBoardViewTargets{}, "", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		targets := value.(WorkBoardViewTargets).Targets
		if len(targets) != len(want) {
			t.Fatalf("view targets = %+v, want %v", targets, want)
		}
		for _, target := range targets {
			if want[target.Work.ID] != target.ThroughMessageID {
				t.Fatalf("unexpected reading target %+v, want %v", target, want)
			}
		}
		value, err = callBoard(t, &GetWorkBoardSummary{}, "", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		summary := value.(WorkBoardSummary)
		if summary.AwaitingViewWorkCount != int64(len(want)) || summary.UnreadMessageCount != int64(len(want)) || len(summary.AwaitingViewPreview) != len(want) {
			t.Fatalf("summary did not match targets: %+v", summary)
		}
		for _, row := range summary.AwaitingViewPreview {
			if row.UnreadMessageCount != 1 || row.FirstUnreadMessageID != want[row.OwnerID] {
				t.Fatalf("wrong unread range: %+v, expected %v", row, want)
			}
		}
	}
	checkTargets(map[string]string{delivered.ChatID: delivered.ExecutionID, quiet.ChatID: quiet.ExecutionID, unavailable.ChatID: unavailable.ExecutionID})
	for _, run := range []models.AutomaticRun{delivered, quiet, unavailable} {
		checkSourceLive(run, false)
	}

	store := controllers.NewMainConversationController(db)
	previous := global.MainConversationControllerManager
	global.MainConversationControllerManager = store
	t.Cleanup(func() { global.MainConversationControllerManager = previous })
	service := mainconversation.New(store, global.TransactionControllerManager, controllers.NewWakerController(db), controllers.NewChannelController(db))
	message, err := service.PublishAutomaticReport(ctx, "waker", wakerID, wakerID, delivered.ID, "有新结果")
	if err != nil {
		t.Fatal(err)
	}
	checkLive("?operation=published&workKind=main_conversation&workId="+message.ConversationID+"&messageId="+message.ID, true)
	runs := controllers.NewAutomaticTaskController(db)
	boardEvents := global.EventHub.Subscribe("work-board", events.Resource{Kind: "global"})
	defer boardEvents.Close()
	href := "/chat/main/waker/" + wakerID + "?message=" + message.ID
	if err := runs.FinishReport(ctx, delivered.ID, constants.AutomaticReportStateDelivered, href); err != nil {
		t.Fatal(err)
	}
	if err := runs.FinishReport(ctx, quiet.ID, constants.AutomaticReportStateQuiet, ""); err != nil {
		t.Fatal(err)
	}
	if len(boardEvents.Events) != 2 {
		t.Fatalf("each report settlement should refresh the work board, got %d events", len(boardEvents.Events))
	}
	for range 2 {
		if event := <-boardEvents.Events; event.Type != "work-board.changed" {
			t.Fatalf("delivered or quiet run emitted an original result reminder: %+v", event)
		}
	}
	checkSourceLive(delivered, false)
	checkSourceLive(quiet, false)
	checkTargets(map[string]string{message.ConversationID: message.ID, unavailable.ChatID: unavailable.ExecutionID})
	if err := runs.FinishReport(ctx, unavailable.ID, constants.AutomaticReportStateUnavailable, ""); err != nil {
		t.Fatal(err)
	}
	if err := runs.FinishReport(ctx, unavailable.ID, constants.AutomaticReportStateUnavailable, ""); err != nil {
		t.Fatal(err)
	}
	if len(boardEvents.Events) != 1 {
		t.Fatalf("unavailable report should emit one fallback reminder, got %d events", len(boardEvents.Events))
	}
	live := <-boardEvents.Events
	var fallback models.WorkBoardLiveEvent
	if err := json.Unmarshal(live.Payload, &fallback); err != nil || live.Type != "work-board.live" ||
		fallback.Operation != "completed" || fallback.ChatID != unavailable.ChatID || fallback.MessageID != unavailable.ExecutionID ||
		fallback.ExecutionID != unavailable.ExecutionID {
		t.Fatalf("fallback lost original result identity: %+v %v", live, err)
	}
	checkSourceLive(unavailable, true)
	checkTargets(map[string]string{message.ConversationID: message.ID, unavailable.ChatID: unavailable.ExecutionID})
	if err := store.MarkRead(ctx, reader, message.ConversationID, message.ID, 0, constants.ReadingIntentAutomatic); err != nil {
		t.Fatal(err)
	}
	checkTargets(map[string]string{unavailable.ChatID: unavailable.ExecutionID})
	target := models.WorkViewTarget{
		Work:   models.WorkRef{Kind: constants.WorkOwnerKindChat, ID: unavailable.ChatID},
		ChatID: unavailable.ChatID, ThroughMessageID: unavailable.ExecutionID,
	}
	viewed, err := callBoard(t, &MarkWorkBoardViewed{}, "", nil, MarkWorkBoardViewedRequest{Targets: []models.WorkViewTarget{target}})
	if err != nil || viewed.(models.MarkViewedResult).Applied != 1 {
		t.Fatalf("mark the fallback result as viewed: %+v %v", viewed, err)
	}
	attention, err := callBoard(t, &workspace_attention.GetWorkspaceAttention{}, "", nil, nil)
	if err != nil || attention.(models.WorkspaceAttentionSnapshot).HasUnread {
		t.Fatalf("viewed or quiet automatic runs kept the attention indicator: %+v %v", attention, err)
	}

	value, err := callBoard(t, &ListWorkBoard{}, "?source=automatic&limit=10", nil, nil)
	if err != nil || len(value.(WorkBoardPage).Resources) != 3 {
		t.Fatalf("automatic history lost its run conversations: %+v %v", value, err)
	}
	for _, entry := range value.(WorkBoardPage).Resources {
		if entry.UnreadMessageCount != 0 {
			t.Fatalf("automatic history still marked a settled result unread: %+v", entry)
		}
	}
	followUp := util.New()
	if err := db.Create(&models.ChatReadableMessage{ChatID: delivered.ChatID, MessageID: followUp, ExecutionID: followUp, OrderSequence: 5, Kind: "answer"}).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&models.Chat{}).Where("id = ?", delivered.ChatID).UpdateColumn("latest_readable_sequence", 5).Error; err != nil {
		t.Fatal(err)
	}
	checkTargets(map[string]string{delivered.ChatID: followUp})
	delivered.ExecutionID = followUp
	checkSourceLive(delivered, true)
}

func TestMainConversationPublishedReportsUsePublicReadingBoundary(t *testing.T) {
	db := boardDatabase(t)
	ctx := t.Context()
	actor := models.Waker{ID: util.New(), Name: "报告伙伴"}
	other := models.Waker{ID: util.New(), Name: "其他伙伴"}
	if err := db.Create(&[]models.Waker{actor, other}).Error; err != nil {
		t.Fatal(err)
	}
	store := controllers.NewMainConversationController(db)
	service := mainconversation.New(store, global.TransactionControllerManager, controllers.NewWakerController(db), controllers.NewChannelController(db))
	previous := global.MainConversationService
	previousController := global.MainConversationControllerManager
	global.MainConversationService = service
	global.MainConversationControllerManager = store
	t.Cleanup(func() {
		global.MainConversationService = previous
		global.MainConversationControllerManager = previousController
	})
	public, err := service.Ensure(ctx, "waker", actor.ID)
	if err != nil {
		t.Fatal(err)
	}
	work, err := store.ReserveWork(ctx, public.ID, actor.ID, "test")
	if err != nil {
		t.Fatal(err)
	}
	source := models.Chat{
		ID: work.WorkChatID, WakerID: actor.ID, HiddenFromWakerHistory: true, LatestReadableSequence: 4,
		ActiveExecutionID: "active", WaitingApproval: true,
		PendingApprovals: []models.PendingApproval{{ApprovalID: "ask"}},
	}
	if err := db.Create(&source).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Create(&models.ChatReadableMessage{ChatID: source.ID, MessageID: "source-only", OrderSequence: 4, Kind: "answer"}).Error; err != nil {
		t.Fatal(err)
	}
	if _, err := service.AdmitUser(ctx, "waker", actor.ID, models.MainConversationInput{
		ConversationID: work.ConversationID, WorkChatID: work.WorkChatID,
		Input: workinput.Input{SubmissionID: "submission"}, PublicContent: "用户交办",
	}, func(context.Context) error { return nil }); err != nil {
		t.Fatal(err)
	}
	snapshot, err := callBoard(t, &workspace_attention.GetWorkspaceAttention{}, "", nil, nil)
	if err != nil || snapshot.(models.WorkspaceAttentionSnapshot).HasUnread {
		t.Fatalf("own message or hidden source became unread: %+v %v", snapshot, err)
	}
	publish := func(key string, wantReplay bool) models.MainConversationMessage {
		t.Helper()
		row, replay, err := service.PublishWithReceipt(ctx, source.ID, "active", key, key, "")
		if err != nil || replay != wantReplay {
			t.Fatalf("publish %q replay=%t: %v", key, replay, err)
		}
		return row
	}
	first := publish("first", false)
	if replay := publish("first", true); replay.ID != first.ID {
		t.Fatalf("replay changed identity: %+v", replay)
	}
	readAttention := func(want int64, message string, generation int64) {
		t.Helper()
		value, err := callBoard(t, &GetWorkBoardSummary{}, "", nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		summary := value.(WorkBoardSummary)
		if summary.UnreadMessageCount != want || summary.UnreadChatCount != 1 || summary.AwaitingViewWorkCount != 1 || len(summary.AwaitingViewPreview) != 1 {
			t.Fatalf("unexpected summary: %+v", summary)
		}
		item := summary.AwaitingViewPreview[0]
		if item.OwnerKind != "main_conversation" || item.OwnerID != public.ID || item.WakerID != actor.ID ||
			item.Title != actor.Name || item.ChatID != "" || item.FirstUnreadMessageID != message || item.UnreadMessageCount != want {
			t.Fatalf("report lost public identity: %+v", item)
		}
		summaries, health, err := global.WorkspaceAttention.ExecutorSummaries(ctx, constants.LocalReaderID, []string{actor.ID, other.ID})
		if err != nil || !health.Complete || len(summaries) != 2 || summaries[0].UnreadMessageCount != want || summaries[1].UnreadMessageCount != 0 ||
			summaries[0].PendingRequestCount != 1 || summaries[0].WaitingWorkCount != 1 {
			t.Fatalf("reading replaced pending approval or reached another subject: %+v %+v %v", summaries, health, err)
		}
		gotGeneration := summaries[0].MainConversationUnreadGeneration
		if gotGeneration == nil || *gotGeneration != generation || summaries[1].MainConversationUnreadGeneration != nil {
			t.Fatalf("the main unread generation was absent, stale, or on another subject: %+v", summaries)
		}
		payload, err := json.Marshal(summaries[0])
		if err != nil || !strings.Contains(string(payload), fmt.Sprintf(`"mainConversationUnreadGeneration":%d`, generation)) {
			t.Fatalf("unread generation is missing in JSON even though it was present in the snapshot: %s %v", payload, err)
		}
	}
	readAttention(1, first.ID, 0)
	snapshot, err = callBoard(t, &workspace_attention.GetWorkspaceAttention{}, "", nil, nil)
	if err != nil || !snapshot.(models.WorkspaceAttentionSnapshot).HasUnread {
		t.Fatalf("public report did not set the attention indicator: %+v %v", snapshot, err)
	}
	frozenValue, err := callBoard(t, &GetWorkBoardViewTargets{}, "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	frozen := frozenValue.(WorkBoardViewTargets)
	if len(frozen.Targets) != 1 || frozen.Targets[0].Work.Kind != "main_conversation" || frozen.Targets[0].ThroughMessageID != first.ID || frozen.Targets[0].ChatID != "" {
		t.Fatalf("unexpected frozen target: %+v", frozen)
	}
	second := publish("second", false)
	readAttention(2, first.ID, 0)
	result, err := callBoard(t, &MarkWorkBoardViewed{}, "", nil, MarkWorkBoardViewedRequest{Targets: frozen.Targets})
	if err != nil || result.(models.MarkViewedResult).Applied != 1 {
		t.Fatalf("mark frozen target: %+v %v", result, err)
	}
	readAttention(1, second.ID, 0)
	frozenValue, err = callBoard(t, &GetWorkBoardViewTargets{}, "", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	frozen = frozenValue.(WorkBoardViewTargets)
	if len(frozen.Targets) != 1 || frozen.Targets[0].ThroughMessageID != second.ID {
		t.Fatalf("fresh target did not reflect the second report: %+v", frozen)
	}
	if err := store.MarkUnread(ctx, constants.LocalReaderID, public.ID, second.ID, frozen.Targets[0].ObservedUnreadGeneration); err != nil {
		t.Fatal(err)
	}
	result, err = callBoard(t, &MarkWorkBoardViewed{}, "", nil, MarkWorkBoardViewedRequest{Targets: frozen.Targets})
	if err != nil || result.(models.MarkViewedResult) != (models.MarkViewedResult{SkippedConflict: 1}) {
		t.Fatalf("a stale work-board batch cleared another window's unread intent: %+v %v", result, err)
	}
	readAttention(1, second.ID, 1)

	ordinary := models.Chat{ID: util.New(), WakerID: other.ID, LatestReadableSequence: 3}
	for _, row := range []any{
		&ordinary,
		&models.ChatReadCursor{ReaderID: constants.LocalReaderID, ChatID: ordinary.ID, UnreadGeneration: 4},
		&models.ChatReadableMessage{ChatID: ordinary.ID, MessageID: "ordinary-report", OrderSequence: 3, Kind: "answer"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	value, err := callBoard(t, &workspace_attention.GetExecutorAttention{}, "?executorIds="+other.ID, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	summary := value.(workspace_attention.ExecutorAttentionResponse).Resources[0]
	payload, err := json.Marshal(summary)
	if err != nil || summary.UnreadMessageCount != 1 || strings.Contains(string(payload), "mainConversationUnreadGeneration") {
		t.Fatalf("ordinary unread affected the main conversation generation: %s %v", payload, err)
	}
}

func TestMainConversationBoardFindsTeamReportsThroughReadableIndex(t *testing.T) {
	trace := &boardReadTrace{Interface: logger.Discard}
	db := boardDatabase(t, trace)
	ctx := t.Context()
	team := models.Channel{ID: util.New(), Name: "有回报的团队"}
	if err := db.Create(&team).Error; err != nil {
		t.Fatal(err)
	}
	public, err := controllers.NewMainConversationController(db).Ensure(ctx, "team", team.ID)
	if err != nil {
		t.Fatal(err)
	}
	const userMessages = 500
	messages := make([]models.MainConversationMessage, 0, userMessages+2)
	for sequence := 1; sequence <= userMessages; sequence++ {
		messages = append(messages, models.MainConversationMessage{ID: fmt.Sprintf("%032x", sequence), ConversationID: public.ID, Role: "user", Sequence: int64(sequence)})
	}
	messages = append(messages,
		models.MainConversationMessage{ID: "first-report", ConversationID: public.ID, Role: "assistant", Sequence: userMessages + 1},
		models.MainConversationMessage{ID: "second-report", ConversationID: public.ID, Role: "assistant", Sequence: userMessages + 2},
	)
	if err := db.CreateInBatches(messages, 100).Error; err != nil {
		t.Fatal(err)
	}
	trace.statements = nil
	value, err := callBoard(t, &ListWorkBoard{}, "?mode=awaiting_view&source=team&limit=1", nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	page := value.(WorkBoardPage)
	if page.TotalSize != 1 || len(page.AwaitingView) != 1 || page.UnreadMessageCount != 2 {
		t.Fatalf("unexpected team work page: %+v", page)
	}
	entry := page.AwaitingView[0]
	if entry.ChannelID != team.ID || entry.WakerID != "" || entry.Title != team.Name || entry.FirstUnreadMessageID != "first-report" || entry.LatestReadableMessageID != "second-report" {
		t.Fatalf("team target lost its public identities: %+v", entry)
	}
	const mainMessages = "main_conversation_messages"
	rangeQueries := 0
	statements := append([]string(nil), trace.statements...)
	for _, sql := range statements {
		if !strings.Contains(sql, mainMessages) {
			continue
		}
		if strings.Contains(sql, "AS first,") {
			rangeQueries++
		}
		var plan []struct {
			// Detail 是当前 SQLite 查询计划步骤。
			Detail string
		}
		if err := db.Raw("EXPLAIN QUERY PLAN " + sql).Scan(&plan).Error; err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(sql, "sequence>reading.through_sequence") {
			continue
		}
		hasBoundedRange := false
		for _, step := range plan {
			if strings.Contains(step.Detail, "SCAN "+mainMessages) {
				t.Fatalf("board read scanned the public timeline: %+v", plan)
			}
			if strings.Contains(step.Detail, "SEARCH "+mainMessages+" USING INDEX idx_main_conversation_readable (conversation_id=? AND sequence>?)") ||
				strings.Contains(step.Detail, "SEARCH "+mainMessages+" USING COVERING INDEX idx_main_conversation_readable (conversation_id=? AND sequence>?)") {
				hasBoundedRange = true
			}
		}
		if !hasBoundedRange {
			t.Fatalf("board read did not seek the eligible publication index: %+v", plan)
		}
	}
	if rangeQueries != 1 {
		t.Fatalf("read %d boundary queries for one displayed row", rangeQueries)
	}
}

func TestExecutorAttentionPreviewsLatestVisibleMainMessage(t *testing.T) {
	db := boardDatabase(t)
	actor := models.Waker{ID: util.New(), Name: "侧栏伙伴"}
	if err := db.Create(&actor).Error; err != nil {
		t.Fatal(err)
	}
	store := controllers.NewMainConversationController(db)
	main, err := store.Ensure(t.Context(), "waker", actor.ID)
	if err != nil {
		t.Fatal(err)
	}
	messages := []models.MainConversationMessage{
		{ID: "older", ConversationID: main.ID, Sequence: 1, Role: "assistant", Content: "上一条"},
		{ID: "latest", ConversationID: main.ID, Sequence: 2, Role: "user", Content: "用户\n新的交办", CreatedAt: 123},
		{ID: "private", ConversationID: main.ID, Sequence: 3, Role: "user", DefaultConversation: true, Content: "仅在默认会话可见"},
		{ID: "pending", ConversationID: main.ID, Sequence: 4, Role: "user", AdmissionPending: true, Content: "等待接纳"},
		{ID: "removed", ConversationID: main.ID, Sequence: 5, Role: "assistant", RemovedAt: 125, Content: "已删除"},
	}
	if err := db.Create(&messages).Error; err != nil {
		t.Fatal(err)
	}
	read := func(want models.MainConversationPreview) {
		t.Helper()
		value, err := callBoard(t, &workspace_attention.GetExecutorAttention{}, "?executorIds="+actor.ID, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		preview := value.(workspace_attention.ExecutorAttentionResponse).Resources[0].MainConversationPreview
		if preview == nil || *preview != want {
			t.Fatalf("preview = %+v, want %+v", preview, want)
		}
	}
	read(models.MainConversationPreview{Text: "用户 新的交办", CreatedAt: 123})
	if err := store.RemoveMessage(t.Context(), main, "latest"); err != nil {
		t.Fatal(err)
	}
	read(models.MainConversationPreview{Text: "上一条", CreatedAt: messages[0].CreatedAt})
	receipt := models.MainConversationMessage{
		ID: "receipt", ConversationID: main.ID, Sequence: 6, Role: "assistant", CreatedAt: 130,
		AutomaticTaskReceipts: []eventlog.AutomaticTaskReceipt{{Name: "检查待审核的 PR"}},
	}
	if err := db.Create(&receipt).Error; err != nil {
		t.Fatal(err)
	}
	read(models.MainConversationPreview{Text: "检查待审核的 PR", CreatedAt: 130})
}
