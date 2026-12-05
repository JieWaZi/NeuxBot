package main_conversations

import (
	"encoding/json"
	"errors"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/JieWaZi/NeuxBot/server/services/mainconversation"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestMainConversationMessageWindowIsScopedAndBidirectional(t *testing.T) {
	db, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "timeline.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	connection, err := db.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	oldService, oldStore, oldTransactions, oldChats := global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager, global.ChatService
	t.Cleanup(func() {
		global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager, global.ChatService = oldService, oldStore, oldTransactions, oldChats
		_ = connection.Close()
	})
	store := controllers.NewMainConversationController(db.DB)
	tx := controllers.NewTransactionController(dbhelper.NewGormTransactionManager(db.DB))
	wakers, teams := controllers.NewWakerController(db.DB), controllers.NewChannelController(db.DB)
	service := mainconversation.New(store, tx, wakers, teams)
	global.MainConversationService, global.MainConversationControllerManager, global.TransactionControllerManager, global.ChatService = service, store, tx, nil
	ctx := t.Context()
	if err := wakers.Create(ctx, models.Waker{ID: "partner", Name: "合作伙伴"}); err != nil {
		t.Fatal(err)
	}
	if err := teams.Create(ctx, models.Channel{ID: "team", Name: "测试团队", LeadWakerID: "partner"}, []models.ChannelMember{{ChannelID: "team", WakerID: "partner"}}); err != nil {
		t.Fatal(err)
	}
	team, err := service.Ensure(ctx, "team", "team")
	if err != nil {
		t.Fatal(err)
	}
	other, err := service.Ensure(ctx, "waker", "partner")
	if err != nil {
		t.Fatal(err)
	}
	const threadID = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	thread, err := service.Ensure(mainconversation.SelectConversation(ctx, "team", "team", threadID), "team", "team")
	if err != nil {
		t.Fatal(err)
	}
	rows := []models.MainConversationMessage{
		{ID: "first", Sequence: 1, Role: "user"},
		{ID: "default", Sequence: 2, Role: "user", DefaultConversation: true, SourceChatID: "default-source"},
		{ID: "second", Sequence: 3, Role: "assistant"},
		{ID: "pending", Sequence: 4, Role: "user", AdmissionPending: true},
		{ID: "middle", Sequence: 5, Role: "user"},
		{ID: "deleted", Sequence: 6, Role: "assistant", RemovedAt: 1},
		{ID: "fourth", Sequence: 7, Role: "assistant"},
		{ID: "fifth", Sequence: 8, Role: "user"},
		{ID: "sixth", Sequence: 9, Role: "assistant"},
		{ID: "last", Sequence: 10, Role: "user"},
	}
	for i := range rows {
		rows[i].ConversationID = team.ID
	}
	rows = append(rows,
		models.MainConversationMessage{ID: "foreign", Sequence: 1, ConversationID: other.ID, Role: "user"},
		models.MainConversationMessage{ID: "thread", Sequence: 1, ConversationID: thread.ID, Role: "user"},
	)
	if err := db.DB.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	request, _ := gin.CreateTestContext(httptest.NewRecorder())
	request.Request = httptest.NewRequest("GET", "/", nil).WithContext(ctx)
	read := func(op GetMainConversation) MainConversationResponse {
		t.Helper()
		op.SubjectType, op.SubjectID = "team", "team"
		value, err := op.Output(request)
		if err != nil {
			t.Fatal(err)
		}
		return value.(MainConversationResponse)
	}
	requireRows := func(page MainConversationResponse, ids []string, older, newer bool, beforeCursor, afterCursor int64) {
		t.Helper()
		var actual []string
		for _, row := range page.Messages {
			actual = append(actual, row.ID)
		}
		if !slices.Equal(actual, ids) || page.HasMore != older || page.HasNewer == nil || *page.HasNewer != newer ||
			page.NextBeforeSequence != beforeCursor || page.NextAfterSequence != afterCursor {
			t.Fatalf("page rows=%v older=%t newer=%v before=%d after=%d", actual, page.HasMore, page.HasNewer, page.NextBeforeSequence, page.NextAfterSequence)
		}
	}

	around := read(GetMainConversation{AroundMessageID: "middle", Limit: 3})
	requireRows(around, []string{"second", "middle", "fourth"}, true, true, 3, 7)
	requireRows(read(GetMainConversation{AfterSequence: &around.NextAfterSequence, Limit: 3}), []string{"fifth", "sixth", "last"}, true, false, 8, 0)
	requireRows(read(GetMainConversation{AroundMessageID: "first", Limit: 3}), []string{"first", "second", "middle"}, false, true, 0, 5)
	requireRows(read(GetMainConversation{AroundMessageID: "last", Limit: 4}), []string{"fourth", "fifth", "sixth", "last"}, true, false, 7, 0)
	requireRows(read(GetMainConversation{AroundMessageID: "last", Limit: 1}), []string{"last"}, true, false, 10, 0)

	zero, removedBoundary, lastBoundary := int64(0), int64(6), int64(10)
	requireRows(read(GetMainConversation{AfterSequence: &zero, Limit: 3}), []string{"first", "second", "middle"}, false, true, 0, 5)
	requireRows(read(GetMainConversation{AfterSequence: &removedBoundary, Limit: 2}), []string{"fourth", "fifth"}, true, true, 7, 8)
	requireRows(read(GetMainConversation{AfterSequence: &lastBoundary, Limit: 2}), nil, false, false, 0, 0)
	for _, id := range []string{"missing", "pending", "deleted", "foreign", "thread", "default"} {
		empty := read(GetMainConversation{AroundMessageID: id})
		requireRows(empty, nil, false, false, 0, 0)
		if empty.ID != team.ID || empty.Messages == nil {
			t.Fatalf("missing target %q changed public identity or returned a null page", id)
		}
	}
	requireRows(read(GetMainConversation{AroundMessageID: "thread", ConversationID: threadID}), []string{"thread"}, false, false, 0, 0)
	requireRows(read(GetMainConversation{AroundMessageID: "middle", ConversationID: threadID}), nil, false, false, 0, 0)
	defaultPage := read(GetMainConversation{AroundMessageID: "default", DefaultConversation: true, Limit: 1})
	requireRows(defaultPage, []string{"default"}, true, true, 2, 2)

	history := read(GetMainConversation{Limit: 2})
	earlier := read(GetMainConversation{BeforeSequence: history.NextBeforeSequence, Limit: 2})
	if len(history.Messages) != 2 || history.Messages[0].ID != "sixth" || history.Messages[1].ID != "last" ||
		!history.HasMore || history.NextBeforeSequence != 9 || history.HasNewer != nil ||
		len(earlier.Messages) != 2 || earlier.Messages[0].ID != "fourth" || earlier.Messages[1].ID != "fifth" ||
		!earlier.HasMore || earlier.NextBeforeSequence != 7 || earlier.HasNewer != nil {
		t.Fatalf("original latest and earlier pages changed: %+v, %+v", history, earlier)
	}
	for _, item := range []struct {
		// page 是要核对 JSON 向新字段的响应。
		page MainConversationResponse
		// present 表示调用方请求了新定位契约。
		present bool
	}{{page: history}, {page: read(GetMainConversation{AroundMessageID: "missing"}), present: true}} {
		body, err := json.Marshal(item.page)
		if err != nil {
			t.Fatal(err)
		}
		var fields map[string]any
		if err := json.Unmarshal(body, &fields); err != nil {
			t.Fatal(err)
		}
		if value, present := fields["hasNewer"]; present != item.present || present && value != false {
			t.Fatalf("hasNewer presence or closed boundary changed: present=%t value=%v", present, value)
		}
	}
}

func TestMainConversationMessageWindowRejectsCombinedCursors(t *testing.T) {
	zero := int64(0)
	for _, test := range []struct {
		// op 保存框架已绑定的定位参数。
		op GetMainConversation
		// query 保留显式传入的零游标。
		query string
	}{
		{op: GetMainConversation{AroundMessageID: "message", BeforeSequence: 1}, query: "beforeSequence=1"},
		{op: GetMainConversation{AroundMessageID: "message"}, query: "beforeSequence=0"},
		{op: GetMainConversation{AfterSequence: &zero}, query: "beforeSequence=0"},
		{op: GetMainConversation{AroundMessageID: "message", AfterSequence: &zero}},
		{op: GetMainConversation{}, query: "aroundMessageId="},
	} {
		request, _ := gin.CreateTestContext(httptest.NewRecorder())
		request.Request = httptest.NewRequest("GET", "/?"+test.query, nil)
		if err := test.op.Validate(request); !errors.Is(err, status_error.BadRequest) {
			t.Fatalf("combined or blank cursor accepted: %v", err)
		}
	}
}
