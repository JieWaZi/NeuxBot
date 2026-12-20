package work_tickets

import (
	"context"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/internal/util"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/chat"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
)

type activityExecutionReader struct {
	// Module 留给活动读取之外的聊天服务方法。
	chat.Module
	// execution 是当前测试来源的日志状态。
	execution models.Execution
}

func (r *activityExecutionReader) ReadExecution(_ context.Context, _, _ string) (models.Execution, error) {
	return r.execution, nil
}

func setupActivityTest(t *testing.T) {
	t.Helper()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "activity.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	db := database.DB
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = connection.Close() })
	oldDB, oldTx, oldWakers, oldChats := global.DB, global.TransactionControllerManager, global.WakerControllerManager, global.ChatControllerManager
	oldConversations, oldMain := global.MainConversationControllerManager, global.MainConversationService
	oldChatService, oldTeams := global.ChatService, global.ChannelControllerManager
	t.Cleanup(func() {
		global.DB, global.TransactionControllerManager, global.WakerControllerManager, global.ChatControllerManager = oldDB, oldTx, oldWakers, oldChats
		global.MainConversationControllerManager, global.MainConversationService = oldConversations, oldMain
		global.ChatService, global.ChannelControllerManager = oldChatService, oldTeams
	})
	global.DB = db
	global.TransactionControllerManager = controllers.NewTransactionController(dbhelper.NewGormTransactionManager(db))
	global.WakerControllerManager = controllers.NewWakerController(db)
	global.ChatControllerManager = controllers.NewChatController(db)
	global.ChannelControllerManager = controllers.NewChannelController(db)
	global.MainConversationControllerManager = controllers.NewMainConversationController(db)
	global.MainConversationService = mainconversation.New(global.MainConversationControllerManager, global.TransactionControllerManager, global.WakerControllerManager, global.ChannelControllerManager)
}

func readActivity(t *testing.T, query ListWorkTicketActivity) []workTicketActivity {
	t.Helper()
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodGet, "/activity", nil)
	result, err := query.Output(ctx)
	if err != nil {
		t.Fatal(err)
	}
	return result.([]workTicketActivity)
}

func TestActivitySharesOriginAndPermissionReadsAcrossDelegations(t *testing.T) {
	setupActivityTest(t)
	db := global.DB
	for _, record := range []any{
		&[]models.Waker{{ID: "lead", Name: "Lead"}, {ID: "member", Name: "Member"}},
		&models.Channel{ID: "team", Name: "Team", LeadWakerID: "lead"},
		&models.ChannelMember{ChannelID: "team", WakerID: "member"},
		&[]models.MainConversation{
			{ID: "origin", SubjectType: "team", SubjectID: "team"},
			{ID: "receiver", SubjectType: "waker", SubjectID: "member"},
		},
		&models.WorkTicket{
			ID: "root", OriginKind: constants.WorkTicketOriginMain, OriginID: "origin",
			OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead", Status: constants.WorkTicketStatusCompleted,
		},
	} {
		if err := db.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	const count = 24
	chats := make([]models.Chat, 0, count)
	sources := make([]models.MainConversationWork, 0, count)
	tickets := make([]models.WorkTicket, 0, count)
	for i := range count {
		id := fmt.Sprintf("delegation-%02d", i)
		chats = append(chats, models.Chat{ID: id, WakerID: "member", HiddenFromWakerHistory: true})
		sources = append(sources, models.MainConversationWork{WorkChatID: id, ConversationID: "receiver", WakerID: "member", ScopeKey: id})
		tickets = append(tickets, models.WorkTicket{
			ID: id, ParentTicketID: "root", OriginKind: constants.WorkTicketOriginMain, OriginID: "receiver",
			OwnerKind: "waker", OwnerID: "member", OwnerWakerID: "member", WorkChatID: id,
			DelegatorWakerID: "lead", Status: constants.WorkTicketStatusCompleted,
		})
	}
	for _, records := range []any{&chats, &sources, &tickets} {
		if err := db.Create(records).Error; err != nil {
			t.Fatal(err)
		}
	}
	queries := 0
	const name = "test:work_ticket_activity_queries"
	if err := db.Callback().Query().After("gorm:query").Register(name, func(*gorm.DB) { queries++ }); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = db.Callback().Query().Remove(name) })
	rows := readActivity(t, ListWorkTicketActivity{SubjectType: "team", SubjectID: "team"})
	if len(rows) != count+1 {
		t.Fatalf("expected the root and %d branches, got %d rows", count, len(rows))
	}
	for _, row := range rows {
		if row.ParentTicketID != "" && (row.WorkChatID != row.TicketID || row.SenderWakerID != "lead" || row.WorkSubjectID != "member") {
			t.Fatalf("delegated source or attribution changed: %+v", row)
		}
	}
	// 一批来源按表读取，不能为每个子单重新读 Chat、绑定、会话和伙伴。
	if queries > 16 {
		t.Fatalf("%d delegates used %d queries, expected at most 16", count, queries)
	}
	t.Logf("%d delegates used %d queries", count, queries)
	// 中间人撤权也必须收回下游来源入口，即使末端成员仍在团队中。
	for _, record := range []any{
		&models.Waker{ID: "leaf", Name: "Leaf"},
		&models.ChannelMember{ChannelID: "team", WakerID: "leaf"},
		&models.MainConversation{ID: "leaf-main", SubjectType: "waker", SubjectID: "leaf"},
		&models.MainConversationWork{WorkChatID: "leaf-work", ConversationID: "leaf-main", WakerID: "leaf", ScopeKey: "leaf"},
		&models.Chat{ID: "leaf-work", WakerID: "leaf", HiddenFromWakerHistory: true},
		&models.WorkTicket{ID: "leaf-ticket", ParentTicketID: tickets[0].ID, OriginKind: constants.WorkTicketOriginMain, OriginID: "leaf-main",
			OwnerKind: "waker", OwnerID: "leaf", OwnerWakerID: "leaf", WorkChatID: "leaf-work", DelegationContent: "private request", Status: constants.WorkTicketStatusCompleted},
	} {
		if err := db.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	query := ListWorkTicketActivity{SubjectType: "team", SubjectID: "team", TicketID: "leaf-ticket"}
	if detail := readActivity(t, query); len(detail) != 1 || detail[0].WorkChatID != "leaf-work" {
		t.Fatalf("missing authorized leaf: %+v", detail)
	}
	if err := db.Where("channel_id = ? AND waker_id = ?", "team", "member").Delete(&models.ChannelMember{}).Error; err != nil {
		t.Fatal(err)
	}
	for _, row := range readActivity(t, query) {
		if row.WorkChatID != "" || row.Content != "" || row.Title != "" {
			t.Fatalf("retained revoked descendant source: %+v", row)
		}
	}
	for _, row := range readActivity(t, ListWorkTicketActivity{SubjectType: "team", SubjectID: "team"}) {
		if row.ParentTicketID != "" && row.WorkChatID != "" {
			t.Fatalf("revoked team member still exposes a work source: %+v", row)
		}
	}
}

func TestActivityDelegationTextFollowsWorkSourceAuthorization(t *testing.T) {
	setupActivityTest(t)
	db := global.DB

	wakers := []models.Waker{{ID: "sender", Name: "Sender"}, {ID: "receiver", Name: "Receiver"}, {ID: "other", Name: "Other"}}
	if err := db.Create(&wakers).Error; err != nil {
		t.Fatal(err)
	}
	source, err := global.MainConversationService.Ensure(t.Context(), "waker", "sender")
	if err != nil {
		t.Fatal(err)
	}
	receiver, err := global.MainConversationService.Ensure(t.Context(), "waker", "receiver")
	if err != nil {
		t.Fatal(err)
	}
	work, err := global.MainConversationService.ReserveWork(t.Context(), "waker", "receiver", "receiver", "test-delegation")
	if err != nil {
		t.Fatal(err)
	}
	const content = "Review the handoff\nCheck the second instruction too."
	tickets := []models.WorkTicket{
		{ID: "parent", OriginKind: constants.WorkTicketOriginMain, OriginID: source.ID, OwnerKind: "waker", OwnerID: "other", OwnerWakerID: "other", Transferred: true},
		{ID: "child", ParentTicketID: "parent", OriginKind: constants.WorkTicketOriginMain, OriginID: receiver.ID, OwnerKind: "waker", OwnerID: "receiver",
			OwnerWakerID: "receiver", DelegatorWakerID: "sender", WorkChatID: work.WorkChatID, DelegationContent: content,
			DelegationContext: "Private context", Status: constants.WorkTicketStatusActive},
	}
	if err := db.Create(&tickets).Error; err != nil {
		t.Fatal(err)
	}
	lookup := func(waker, ticketID string) []workTicketActivity {
		t.Helper()
		return readActivity(t, ListWorkTicketActivity{SubjectType: "waker", SubjectID: waker, TicketID: ticketID})
	}
	queued := lookup("receiver", "")
	if len(queued) != 1 || queued[0].State != "queued" || queued[0].WorkSubjectID != "receiver" || queued[0].Title != "Review the handoff" ||
		queued[0].WorkSubjectType != "waker" || queued[0].WorkChatID != "" {
		t.Fatalf("queued activity without a work chat: %+v", queued)
	}
	chat := models.Chat{ID: work.WorkChatID, WakerID: "receiver", HiddenFromWakerHistory: true, ActiveExecutionID: "run"}
	if err := db.Create(&chat).Error; err != nil {
		t.Fatal(err)
	}
	if err := db.Model(&tickets[1]).UpdateColumn("current_execution_id", chat.ActiveExecutionID).Error; err != nil {
		t.Fatal(err)
	}
	reader := &activityExecutionReader{execution: models.Execution{ChatID: chat.ID, ID: chat.ActiveExecutionID, Status: constants.ExecutionStatusPending}}
	global.ChatService = reader
	if pending := lookup("receiver", ""); len(pending) != 1 || pending[0].State != "pending" {
		t.Fatalf("accepted work must remain pending before the runtime starts: %+v", pending)
	}
	reader.execution.Status = constants.ExecutionStatusRunning
	list := lookup("receiver", "")
	if len(list) != 1 || list[0].Content != "" || list[0].Title != "Review the handoff" || list[0].SenderWakerID != "sender" || list[0].CreatedAt == 0 ||
		!list[0].Received || list[0].State != "running" {
		t.Fatalf("unexpected recipient activity: %+v", list)
	}
	for _, waker := range []string{"sender", "receiver"} {
		rows := lookup(waker, "child")
		if len(rows) != 1 || rows[0].Content != content || rows[0].WorkChatID != work.WorkChatID || rows[0].SenderWakerID != "sender" {
			t.Fatalf("unexpected authorized activity for %s: %+v", waker, rows)
		}
	}
	if rows := lookup("other", "child"); len(rows) != 0 {
		t.Fatalf("unrelated subject received activity: %+v", rows)
	}
	matches, err := SearchWorkDestinations(t.Context(), tickets, "handoff")
	if err != nil || len(matches) != 1 || matches[0].ID != chat.ID || matches[0].Title != "Review the handoff" || matches[0].WakerID != "receiver" {
		t.Fatalf("search destination: %+v %v", matches, err)
	}
	if err := db.Model(&chat).UpdateColumn("hidden_from_waker_history", false).Error; err != nil {
		t.Fatal(err)
	}
	if hidden, err := SearchWorkDestinations(t.Context(), tickets, "handoff"); err != nil || len(hidden) != 0 {
		t.Fatalf("unauthorized search destination: %+v %v", hidden, err)
	}
	if rows := lookup("sender", "child"); len(rows) != 1 || rows[0].Title != "" || rows[0].Content != "" || rows[0].WorkChatID != "" {
		t.Fatalf("activity exposed an unauthorized work source: %+v", rows)
	}
	if err := db.Model(&tickets[1]).UpdateColumn("delegator_waker_id", "").Error; err != nil {
		t.Fatal(err)
	}
	if rows := lookup("receiver", "child"); len(rows) != 1 || rows[0].SenderWakerID != "" {
		t.Fatalf("transferred legacy work attributed to a new owner: %+v", rows)
	}
}

func TestActivityDelegationsFollowThePublicTurnThatSentThem(t *testing.T) {
	setupActivityTest(t)
	const main = constants.WorkTicketOriginMain
	confirmedAt := int64(1)
	for _, record := range []any{
		&models.Channel{ID: "team", Name: "Team", LeadWakerID: "lead"},
		&models.ChannelMember{ChannelID: "team", WakerID: "member"},
		&models.MainConversation{ID: "team-main", SubjectType: "team", SubjectID: "team"},
		&[]models.MainConversationMessage{
			{ID: "original", ConversationID: "team-main", Sequence: 1, Role: "user", Content: "Collect the news"},
			{ID: "follow-up", ConversationID: "team-main", Sequence: 2, Role: "user", Content: "Collect the news"},
		},
		&[]models.WorkTicketInput{
			{ExecutionID: "first-execution", MessageID: "original", SubmissionID: "first", TicketID: "original",
				OriginKind: main, OriginID: "team-main", ConfirmedAt: &confirmedAt},
			{ExecutionID: "next-execution", MessageID: "follow-up", SubmissionID: "second", TicketID: "original",
				OriginKind: main, OriginID: "team-main", ConfirmedAt: &confirmedAt},
			{ExecutionID: "wake-execution", MessageID: "private-wake", MainReplyMessageID: "follow-up", SubmissionID: "wake", TicketID: "original",
				OriginKind: main, OriginID: "team-main", ConfirmedAt: &confirmedAt},
		},
		&[]models.WorkTicket{
			{ID: "original", OriginKind: main, OriginID: "team-main", OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead"},
			{ID: "first", ParentTicketID: "original", ParentExecutionID: "first-execution", OwnerWakerID: "member",
				Status: constants.WorkTicketStatusBlocked, DelegationFailed: true},
			{ID: "second", ParentTicketID: "original", ParentExecutionID: "next-execution", OwnerWakerID: "member",
				Status: constants.WorkTicketStatusCompleted},
			{ID: "wake", ParentTicketID: "original", ParentExecutionID: "wake-execution", OwnerWakerID: "member",
				Status: constants.WorkTicketStatusCompleted},
			{ID: "nested", ParentTicketID: "second", ParentExecutionID: "private-execution", OwnerWakerID: "member",
				Status: constants.WorkTicketStatusCompleted},
			{ID: "legacy", ParentTicketID: "original", OwnerWakerID: "member", Status: constants.WorkTicketStatusCompleted},
		},
	} {
		if err := global.DB.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	tests := []struct {
		// page 是已加载的公开消息标识。
		page []string
		// links 按委派工单记录对应的公开消息。
		links map[string]string
	}{
		{[]string{"original"}, map[string]string{"first": "original", "legacy": "original"}},
		{[]string{"follow-up"}, map[string]string{"second": "follow-up", "wake": "follow-up", "nested": "follow-up"}},
		{[]string{"original", "follow-up"}, map[string]string{
			"first": "original", "legacy": "original", "second": "follow-up", "wake": "follow-up", "nested": "follow-up",
		}},
		{[]string{"private-wake"}, map[string]string{}},
	}
	for _, test := range tests {
		store := controllers.NewWorkTicketController(global.DB)
		candidates, err := store.ActivityCandidates(t.Context(), "team-main", "team", "team", test.page...)
		if err != nil {
			t.Fatal(err)
		}
		for _, candidate := range candidates {
			if candidate.ParentTicketID != "" && test.links[candidate.ID] == "" {
				t.Fatalf("page %v expanded an unrelated delegation: %s", test.page, candidate.ID)
			}
		}
		rows := readActivity(t, ListWorkTicketActivity{SubjectType: "team", SubjectID: "team", RootMessageIDs: test.page})
		links := make(map[string]string)
		for _, row := range rows {
			if row.ParentTicketID != "" {
				links[row.TicketID] = row.SourceMessageID
			}
		}
		if !maps.Equal(links, test.links) {
			t.Fatalf("page %v projected delegations %v, want %v", test.page, links, test.links)
		}
	}
}

func TestActivityUsesSelectedIndependentTeamConversation(t *testing.T) {
	setupActivityTest(t)
	const scope = "cf000000000000000000000000000001"
	const otherScope = "cf000000000000000000000000000002"
	for _, record := range []any{
		&[]models.Channel{{ID: "team", Name: "Team", LeadWakerID: "lead"}, {ID: "other", Name: "Other", LeadWakerID: "lead"}},
		&models.ChannelMember{ChannelID: "team", WakerID: "member"},
		&[]models.MainConversation{
			{ID: "team-main", SubjectType: "team", SubjectID: "team"},
			{ID: scope, ScopeID: scope, SubjectType: "team", SubjectID: "team"},
			{ID: otherScope, ScopeID: otherScope, SubjectType: "team", SubjectID: "other"},
		},
		&[]models.MainConversationMessage{
			{ID: "fixed-input", ConversationID: "team-main", Sequence: 1, Role: "user", Content: "Fixed work"},
			{ID: "independent-input", ConversationID: scope, Sequence: 1, Role: "user", Content: "Independent work"},
		},
		&[]models.WorkTicket{
			{ID: "fixed-input", OriginKind: constants.WorkTicketOriginMain, OriginID: "team-main", OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead"},
			{ID: "independent-input", OriginKind: constants.WorkTicketOriginMain, OriginID: scope, OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead"},
			{ID: "fixed-child", ParentTicketID: "fixed-input", OriginKind: constants.WorkTicketOriginMain, OriginID: "team-main", OwnerKind: "team", OwnerID: "team", OwnerWakerID: "member"},
			{ID: "independent-child", ParentTicketID: "independent-input", OriginKind: constants.WorkTicketOriginMain, OriginID: scope, OwnerKind: "team", OwnerID: "team", OwnerWakerID: "member"},
		},
	} {
		if err := global.DB.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	query := ListWorkTicketActivity{SubjectType: "team", SubjectID: "team", ConversationID: scope,
		RootMessageIDs: []string{"fixed-input", "independent-input"}}
	rows := readActivity(t, query)
	if len(rows) != 2 || rows[0].TicketID != "independent-child" || rows[0].SourceConversationID != scope || rows[0].Received || rows[1].TicketID != "independent-input" {
		t.Fatalf("selected conversation projected unrelated or incorrectly classified work: %+v", rows)
	}
	query.TicketID = "fixed-child"
	if rows := readActivity(t, query); len(rows) != 0 {
		t.Fatalf("another conversation's delegation was returned for this address: %+v", rows)
	}
	query.TicketID = "independent-child"
	if rows := readActivity(t, query); len(rows) != 1 || rows[0].SourceConversationID != scope {
		t.Fatalf("delegation detail lost the selected address: %+v", rows)
	}
	query.ConversationID = ""
	if rows := readActivity(t, query); len(rows) != 0 {
		t.Fatalf("the fixed conversation received an independently scoped delegation: %+v", rows)
	}
	query.ConversationID = otherScope
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest(http.MethodGet, "/activity", nil)
	if _, err := query.Output(request); !util.HasStatusCode(err, status_error.ChatNotFound) {
		t.Fatalf("a different team's conversation was accepted: %v", err)
	}
}

func TestSidebarActivityShowsActiveWorkAcrossTeamConversationsAndKeepsItsDestination(t *testing.T) {
	setupActivityTest(t)
	const scope = "cf000000000000000000000000000001"
	const main = constants.WorkTicketOriginMain
	const active = constants.WorkTicketStatusActive
	for _, record := range []any{
		&[]models.Waker{{ID: "lead", Name: "Lead"}, {ID: "receiver", Name: "Receiver"}},
		&[]models.Channel{{ID: "team", Name: "Team", LeadWakerID: "lead"}, {ID: "other", Name: "Other", LeadWakerID: "lead"}},
		&models.ChannelMember{ChannelID: "team", WakerID: "receiver"},
		&[]models.MainConversation{
			{ID: "team-main", SubjectType: "team", SubjectID: "team"},
			{ID: scope, ScopeID: scope, SubjectType: "team", SubjectID: "team"},
			{ID: "other-main", SubjectType: "team", SubjectID: "other"},
			{ID: "receiver-main", SubjectType: "waker", SubjectID: "receiver"},
		},
		&[]models.MainConversationWork{
			{ConversationID: "team-main", WorkChatID: "fixed-work", WakerID: "lead", ScopeKey: "first"},
			{ConversationID: scope, WorkChatID: "independent-work", WakerID: "lead", ScopeKey: "second"},
			{ConversationID: "receiver-main", WorkChatID: "received-work", WakerID: "receiver", ScopeKey: "child"},
		},
		&[]models.Chat{
			{ID: "fixed-work", Title: "Fixed work", WakerID: "lead", HiddenFromWakerHistory: true, ActiveExecutionID: "fixed-run", LastRuntimeID: "codex"},
			{ID: "independent-work", Title: "Independent work", WakerID: "lead", HiddenFromWakerHistory: true, ActiveExecutionID: "independent-run", WaitingApproval: true},
			{ID: "received-work", WakerID: "receiver", HiddenFromWakerHistory: true, ActiveExecutionID: "received-run", WaitingElicitation: true},
		},
		&[]models.WorkTicket{
			{ID: "fixed-input", OriginKind: main, OriginID: "team-main", OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead", WorkChatID: "fixed-work", CurrentExecutionID: "fixed-run", Status: active},
			{ID: "independent-input", OriginKind: main, OriginID: scope, OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead", WorkChatID: "independent-work", CurrentExecutionID: "independent-run", Status: active},
			{ID: "received", ParentTicketID: "independent-input", OriginKind: main, OriginID: "receiver-main", OwnerKind: "waker", OwnerID: "receiver", OwnerWakerID: "receiver", WorkChatID: "received-work", CurrentExecutionID: "received-run", Status: active},
			{ID: "unsettled", OriginKind: main, OriginID: scope, OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead", Status: active},
			{ID: "completed", OriginKind: main, OriginID: scope, OwnerKind: "team", OwnerID: "team", OwnerWakerID: "lead", CurrentExecutionID: "past-run", Status: constants.WorkTicketStatusCompleted},
			{ID: "unrelated", OriginKind: main, OriginID: "other-main", OwnerKind: "team", OwnerID: "other", OwnerWakerID: "lead", CurrentExecutionID: "unrelated-run", Status: active},
		},
	} {
		if err := global.DB.Create(record).Error; err != nil {
			t.Fatal(err)
		}
	}
	global.ChatService = &activityExecutionReader{execution: models.Execution{
		ID: "fixed-run", ChatID: "fixed-work", Status: constants.ExecutionStatusRunning,
	}}
	team := ListWorkTicketActivity{SubjectType: "team", SubjectID: "team", Sidebar: true}
	rows := readActivity(t, team)
	if len(rows) != 2 || rows[0].TicketID != "fixed-input" || rows[0].State != "running" || rows[0].RuntimeID != "codex" ||
		rows[1].TicketID != "independent-input" || rows[1].State != "waiting_approval" || rows[1].SourceConversationID != scope ||
		rows[1].WorkConversationID != scope || rows[1].WorkChatID != "independent-work" || rows[1].Received {
		t.Fatalf("unexpected primary activity for team sidebar: %+v", rows)
	}
	rows = readActivity(t, ListWorkTicketActivity{SubjectType: "waker", SubjectID: "receiver", Sidebar: true})
	if len(rows) != 1 || rows[0].TicketID != "received" || rows[0].State != "waiting_input" || !rows[0].Received ||
		rows[0].SourceConversationID != scope || rows[0].WorkSubjectID != "receiver" || rows[0].WorkConversationID != "" {
		t.Fatalf("delegated work left its recipient: %+v", rows)
	}
	team.Sidebar = false
	rows = readActivity(t, team)
	if len(rows) != 1 || rows[0].TicketID != "fixed-input" {
		t.Fatalf("fixed history included independent work: %+v", rows)
	}
	team.Sidebar, team.ConversationID = true, scope
	if !util.HasStatusCode(team.Validate(nil), status_error.BadRequest) {
		t.Fatal("sidebar aggregation accepted a separate conversation scope")
	}
}
