package search

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/global"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func setupSearch(t testing.TB) *dbhelper.DB {
	t.Helper()
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "search.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	db := database.DB
	connection, err := db.DB()
	if err != nil {
		t.Fatal(err)
	}
	oldMain := global.MainConversationControllerManager
	oldSearch, oldTx := global.WorkspaceSearchManager, global.TransactionControllerManager
	t.Cleanup(func() {
		global.MainConversationControllerManager = oldMain
		global.WorkspaceSearchManager, global.TransactionControllerManager = oldSearch, oldTx
		_ = connection.Close()
	})
	global.MainConversationControllerManager = controllers.NewMainConversationController(db)
	global.WorkspaceSearchManager = controllers.NewWorkspaceSearchController(db)
	global.TransactionControllerManager = controllers.NewTransactionController(dbhelper.NewGormTransactionManager(db))
	return database
}

// TestSearchWorkspaceVisibleWork 验证分页只计入可打开且展示标题匹配的工单。
func TestSearchWorkspaceVisibleWork(t *testing.T) {
	db := setupSearch(t).DB
	for _, row := range []any{
		&models.Waker{ID: "one", Name: "Owner"},
		&models.MainConversation{ID: "root", SubjectType: "waker", SubjectID: "one"},
		&models.WorkTicket{ID: "parent", OriginKind: constants.WorkTicketOriginMain, OriginID: "root", OwnerWakerID: "one"},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 20; i++ {
		id := fmt.Sprintf("ticket-%02d", i)
		for _, row := range []any{
			&models.Chat{ID: id, WakerID: "one", HiddenFromWakerHistory: true, Title: "备用"},
			&models.WorkTicket{ID: id, ParentTicketID: "parent", OriginKind: constants.WorkTicketOriginMain, OriginID: "root", OwnerWakerID: "one", WorkChatID: id, DelegationContent: "标题\n正文", CreatedAt: 1},
		} {
			if err := db.Create(row).Error; err != nil {
				t.Fatal(err)
			}
		}
		if i < 9 {
			if err := db.Create(&models.MainConversationWork{ConversationID: "root", WakerID: "one", ScopeKey: id, WorkChatID: id}).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/v1/search", nil)
	read := func(term string, page int) WorkspaceResults {
		t.Helper()
		value, err := (&SearchWorkspace{Query: term, Page: page}).Output(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return value.(WorkspaceResults)
	}
	for _, term := range []string{"正文", "备用"} {
		if got := read(term, 0); got.HasMore || len(got.Work) != 0 {
			t.Fatalf("non-title match: %+v", got)
		}
	}
	first, last := read("标题", 0), read("标题", 1)
	if !first.HasMore || len(first.Work) != 8 || first.Work[0].ID != "ticket-08" || last.HasMore || len(last.Work) != 1 || last.Work[0].ID != "ticket-00" {
		t.Fatalf("first=%+v last=%+v", first, last)
	}
}

// BenchmarkSearchWorkspace 测量查询、结果组装和 JSON 编码，不含网络与客户端防抖。
func BenchmarkSearchWorkspace(b *testing.B) {
	db := setupSearch(b).DB
	chats := make([]models.Chat, 10000)
	tasks := make([]models.AutomaticTask, 1000)
	for i := range chats {
		title := "普通会话"
		if i%100 == 0 {
			title = "每周分析"
		}
		chats[i] = models.Chat{ID: fmt.Sprintf("%032d", i), WakerID: fmt.Sprintf("%032d", i%100), Title: title, UpdatedAt: int64(i + 1)}
	}
	for i := range tasks {
		tasks[i] = models.AutomaticTask{ID: fmt.Sprintf("%032d", i), AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{Name: "每周任务"}}
	}
	for _, rows := range []any{&chats, &tasks} {
		if err := db.CreateInBatches(rows, 50).Error; err != nil {
			b.Fatal(err)
		}
	}
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest(http.MethodGet, "/api/v1/search", nil)
	for _, term := range []string{"", "每周", "无匹配"} {
		b.Run("query="+term, func(b *testing.B) {
			op := SearchWorkspace{Query: term}
			samples := make([]time.Duration, b.N)
			b.ResetTimer()
			for i := range samples {
				start := time.Now()
				value, err := op.Output(ctx)
				if err != nil {
					b.Fatal(err)
				}
				if _, err := json.Marshal(value); err != nil {
					b.Fatal(err)
				}
				samples[i] = time.Since(start)
				result := value.(WorkspaceResults)
				if (term == "每周" && (len(result.Tasks) != 8 || len(result.Chats) != 8 || !result.HasMore)) || (term == "无匹配" && result.HasMore) {
					b.Fatal("invalid search window")
				}
			}
			b.StopTimer()
			sort.Slice(samples, func(i, j int) bool { return samples[i] < samples[j] })
			b.ReportMetric(float64(samples[(b.N-1)/2])/1e6, "p50-ms/op")
			b.ReportMetric(float64(samples[(b.N*95-1)/100])/1e6, "p95-ms/op")
		})
	}
}
