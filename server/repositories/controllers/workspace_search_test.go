package controllers

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
	"gorm.io/gorm"
	"gorm.io/gorm/logger"
)

func TestWorkspaceSearch(t *testing.T) {
	db := newTestDB(t)
	for _, row := range []any{
		&models.Waker{ID: "w", Name: "One", RoleName: "Demo"},
		&models.Channel{ID: "t", Name: "demo team"},
		&models.Chat{ID: "c", Title: "demo chat", WakerID: "w"},
		&models.Chat{ID: "native", Title: "demo native", ChatMode: constants.ChatModeCLI},
		&models.Chat{ID: "hidden", Title: "demo hidden", HiddenFromWakerHistory: true, WakerID: "w"},
		&models.MainConversation{ID: "public", SubjectType: "team", SubjectID: "t", ScopeID: "public", Title: "demo thread", UpdatedAt: 5},
		&models.SkillPackage{ID: "skill", Name: "demo", Source: constants.SkillSourceZip},
		&models.SkillPackage{ID: "internal", Name: "demo hidden", Source: constants.SkillSourceZip, BuiltIn: true},
		&models.MCPConnector{ID: "mcp", Name: "demo server"},
		&models.WorkflowDefinition{ID: "flow", Title: "demo flow"},
		&models.AutomaticTask{ID: "task", AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{Name: "demo daily"}},
		&models.AutomaticTask{ID: "removed", WorkflowTriggerDetached: true, AutomaticTaskConfiguration: models.AutomaticTaskConfiguration{Name: "demo removed"}},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	log := &sqlPerformanceLog{Interface: logger.Discard}
	measured := db.Session(&gorm.Session{Logger: log})
	search := func(term string, offset, limit int) (WorkspaceSearchPage, error) {
		var page WorkspaceSearchPage
		err := NewTransactionController(dbhelper.NewGormTransactionManager(measured)).Transaction(t.Context(), func(ctx context.Context) error {
			var err error
			search := NewWorkspaceSearchController(measured)
			page, err = search.Search(ctx, term, offset, limit)
			if err == nil && term != "" {
				_, err = search.SearchTicketCandidates(ctx, term, 0, "", limit+1)
			}
			return err
		})
		return page, err
	}
	recent, err := search("", 0, 8)
	if err != nil || len(recent.Chats) != 2 || len(recent.Conversations) != 1 || log.Queries != 2 {
		t.Fatalf("recent: %+v %v queries=%d", recent, err, log.Queries)
	}
	log.Queries = 0
	page, err := search(" DEMO ", 0, 8)
	if err != nil || log.Queries != 9 {
		t.Fatalf("search: %v queries=%d", err, log.Queries)
	}
	for name, items := range map[string][]SearchEntry{"skill": page.Skills, "mcp": page.Connectors, "flow": page.Workflows, "task": page.Tasks, "w": page.Partners, "t": page.Teams, "public": page.Conversations} {
		if len(items) != 1 || items[0].ID != name || items[0].Title == "" {
			t.Errorf("%s: %+v", name, items)
		}
	}
	if len(page.Chats) != 2 || page.Conversations[0].TeamID != "t" {
		t.Fatalf("unexpected addresses: %+v", page)
	}
	other, err := search("%", 0, 8)
	if err != nil || len(other.Chats)+len(other.Tasks)+len(other.Skills) != 0 {
		t.Fatalf("literal term: %+v %v", other, err)
	}
	next, err := search("demo", 1, 1)
	if err != nil || len(next.Chats) != 1 || next.Chats[0].ID != page.Chats[1].ID {
		t.Fatalf("second page: %+v %v", next, err)
	}
}

func BenchmarkSQLWorkspaceSearch(b *testing.B) {
	for _, size := range []int{1000, 10000} {
		b.Run(fmt.Sprint(size), func(b *testing.B) {
			db := newTestDB(b).Session(&gorm.Session{Logger: logger.Discard})
			seedSQLPerformance(b, db, &models.Chat{}, size, map[string]string{"id": "'c'||n", "waker_id": "'w'||(n%100)", "updated_at": "n+1", "title": "CASE WHEN n%100=0 THEN '目标会话' ELSE '普通会话' END"})
			seedSQLPerformance(b, db, &models.AutomaticTask{}, size/10, map[string]string{"id": "'t'||n", "name": "'每日自动任务'||n"})
			seedSQLPerformance(b, db, &models.WorkTicket{OriginKind: constants.WorkTicketOriginMain}, size/10, map[string]string{"id": "'ticket'||n", "work_chat_id": "'c'||n"})
			for _, term := range []string{"", "目标", "无匹配"} {
				b.Run("query="+term, func(b *testing.B) {
					benchmarkSQLRead(b, db, func(ctx context.Context, db *gorm.DB) error {
						var page WorkspaceSearchPage
						err := NewTransactionController(dbhelper.NewGormTransactionManager(db)).Transaction(ctx, func(ctx context.Context) error {
							var err error
							search := NewWorkspaceSearchController(db)
							page, err = search.Search(ctx, term, 0, 8)
							if err == nil && term != "" {
								_, err = search.SearchTicketCandidates(ctx, term, 0, "", 9)
							}
							return err
						})
						if err == nil && ((term == "无匹配" && len(page.Chats) != 0) || (term != "无匹配" && len(page.Chats) != 9)) {
							b.Fatalf("unexpected matches: %d", len(page.Chats))
						}
						return err
					})
				})
			}
		})
	}
}

func TestWorkspaceSearchPlan(t *testing.T) {
	db := newTestDB(t)
	log := &repositoryQueryLog{Interface: logger.Discard}
	measured := db.Session(&gorm.Session{Logger: log})
	for _, term := range []string{"", "needle"} {
		log.Statements = nil
		err := NewTransactionController(dbhelper.NewGormTransactionManager(measured)).Transaction(t.Context(), func(ctx context.Context) error {
			_, err := NewWorkspaceSearchController(measured).Search(ctx, term, 0, 8)
			return err
		})
		if err != nil || len(log.Statements) == 0 {
			t.Fatalf("search: %v", err)
		}
		var steps []struct {
			// Detail 是 SQLite 查询计划的一步。
			Detail string
		}
		if err := db.Raw("EXPLAIN QUERY PLAN " + log.Statements[0]).Scan(&steps).Error; err != nil {
			t.Fatal(err)
		}
		plan := fmt.Sprint(steps)
		t.Logf("query=%q %s", term, plan)
		if term == "" && (!strings.Contains(plan, "idx_chat_visible_activity") || strings.Contains(plan, "TEMP B-TREE")) {
			t.Fatal(plan)
		}
		if term != "" && !strings.Contains(plan, "idx_chat_board_title") {
			t.Fatal(plan)
		}
	}
}
