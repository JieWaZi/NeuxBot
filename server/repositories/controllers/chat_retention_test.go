package controllers

import (
	"slices"
	"strings"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"gorm.io/gorm"
)

func TestRetentionCandidatesStableCursorAndIndexedOwners(t *testing.T) {
	db := newTestDB(t)
	ctx := t.Context()
	control := NewChatController(db)
	for _, id := range []string{"a", "b", "boundary", "protected", "active", "unknown", "owned", "hidden", "waiting", "team", "worker", "auto", "creation", "onboarding"} {
		row := models.Chat{ID: id, WakerID: "partner", LatestSequence: 5, LastActivityAt: 10}
		switch id {
		case "boundary":
			row.LastActivityAt = 11
		case "unknown":
			row.LastActivityAt = 0
		case "active":
			row.ActiveExecutionID = "active"
		case "hidden":
			row.HiddenFromWakerHistory = true
		case "waiting":
			row.WaitingApproval = true
		case "protected":
			row.RetentionProtected = true
		}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
	}
	for _, owner := range []any{&models.Waker{ID: "partner", Name: "partner", OnboardingChatID: "onboarding", OnboardingStatus: "pending"}, &models.IMConversationLink{ID: "im", ChatID: "owned"}, &models.ChannelThread{ID: "t", LeadChatID: "team"}, &models.WorkflowCreationSession{ID: "wc", ChatID: "creation"}, &models.WorkflowNodeInstance{ID: "node", ChatID: "worker"}, &models.AutomaticRun{ID: "r", ChatID: "auto"}} {
		if err := db.Create(owner).Error; err != nil {
			t.Fatal(err)
		}
	}
	n, err := control.CountRetentionCandidates(ctx, 11)
	if err != nil || n != 2 {
		t.Fatalf("count=%d err=%v", n, err)
	}
	for i, after := range []string{"", "a", "b"} {
		rows, err := control.ListRetentionCandidates(ctx, 11, 10, after, 1)
		if err != nil {
			t.Fatal(err)
		}
		if i == 2 {
			if len(rows) != 0 {
				t.Fatal(rows)
			}
			break
		}
		if len(rows) != 1 || rows[0].ChatID != []string{"a", "b"}[i] || rows[0].Sequence != 5 {
			t.Fatal(rows)
		}
	}
	var plan []struct{ Detail string }
	query := db.ToSQL(func(tx *gorm.DB) *gorm.DB {
		return retentionCandidateQuery(tx, 11).Order("last_activity_at, id").Find(&[]models.Chat{})
	})
	if err := db.Raw("EXPLAIN QUERY PLAN " + query).Scan(&plan).Error; err != nil {
		t.Fatal(err)
	}
	var index bool
	for _, row := range plan {
		index = index || strings.Contains(row.Detail, "idx_chat_retention")
		if strings.Contains(row.Detail, "SCAN ") || strings.Contains(row.Detail, "TEMP B-TREE") {
			t.Fatalf("unindexed plan: %+v", plan)
		}
	}
	if !index {
		t.Fatalf("candidate index missing: %+v", plan)
	}
}

func TestRetentionIncludesExplicitCLIChatsWithoutPartners(t *testing.T) {
	db := newTestDB(t)
	ctx := t.Context()
	control := NewChatController(db)
	rows := []models.Chat{
		{ID: "direct", ChatMode: constants.ChatModeCLI, LatestSequence: 2, LastActivityAt: 10},
		{ID: "unassigned", LatestSequence: 2, LastActivityAt: 10},
		{ID: "old-direct", ChatMode: constants.ChatModeCLI, LatestSequence: 2},
		{ID: "old-unassigned", LatestSequence: 2},
	}
	if err := db.Create(&rows).Error; err != nil {
		t.Fatal(err)
	}
	candidates, err := control.ListRetentionCandidates(ctx, 11, 0, "", 20)
	if err != nil || len(candidates) != 1 || candidates[0].ChatID != "direct" {
		t.Fatalf("retention candidates: %+v, %v", candidates, err)
	}
	old, err := control.ListRetentionBackfill(ctx, "", 20)
	if err != nil || len(old) != 1 || old[0].ChatID != "old-direct" {
		t.Fatalf("backfill candidates: %+v, %v", old, err)
	}
}

func TestRetentionIncludesOnlyIdleTaskSources(t *testing.T) {
	db := newTestDB(t)
	ctx := t.Context()
	control := NewChatController(db)
	for _, id := range []string{"root", "delegated", "default", "foreign", "unbound", "active", "waiting", "queued", "returning", "subscribed", "parent", "old"} {
		row := models.Chat{ID: id, WakerID: "partner", LatestSequence: 5, LastActivityAt: 10, HiddenFromWakerHistory: true}
		scope := models.MainConversationRoutedScopePrefix + id + ":managed"
		switch id {
		case "delegated":
			scope = models.MainConversationDelegatedScopePrefix + id
		case "default":
			scope = models.MainConversationDefaultScope
		case "foreign":
			row.WakerID = "other"
		case "old":
			row.LastActivityAt = 0
		}
		if err := db.Create(&row).Error; err != nil {
			t.Fatal(err)
		}
		if id != "unbound" {
			work := models.MainConversationWork{WorkChatID: id, ConversationID: "main", WakerID: "partner", ScopeKey: scope}
			if err := db.Create(&work).Error; err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, row := range []any{
		&models.WorkTicket{ID: "root", WorkChatID: "root", Status: constants.WorkTicketStatusCompleted},
		&models.WorkTicket{ID: "delegated", WorkChatID: "delegated", Status: constants.WorkTicketStatusStopped},
		&models.WorkTicket{ID: "active", WorkChatID: "active", Status: constants.WorkTicketStatusActive, ParentTicketID: "parent"},
		&models.WorkTicket{ID: "parent", WorkChatID: "parent", Status: constants.WorkTicketStatusCompleted},
		&models.WorkTicket{ID: "waiting", WorkChatID: "waiting", Status: constants.WorkTicketStatusWaiting},
		&models.WorkTicket{ID: "returning", WorkChatID: "returning", Status: constants.WorkTicketStatusCompleted},
		&models.WorkTicket{ID: "subscribed", WorkChatID: "subscribed", Status: constants.WorkTicketStatusCompleted},
		&models.WorkTicketReport{ID: "pending", TicketID: "returning"},
		&models.WorkTicketEventSubscription{TicketID: "subscribed"},
		&models.MainConversationInput{PublicMessageID: "pending-input", WorkChatID: "queued", Status: constants.MainConversationInputQueued},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	rows, err := control.ListRetentionCandidates(ctx, 11, 0, "", 20)
	ids := make([]string, 0, len(rows))
	for _, row := range rows {
		ids = append(ids, row.ChatID)
	}
	if err != nil || !slices.Equal(ids, []string{"delegated", "root"}) {
		t.Fatalf("retention candidates: %v, %v", ids, err)
	}
	count, err := control.CountRetentionCandidates(ctx, 11)
	if err != nil || count != int64(len(ids)) {
		t.Fatalf("retention count: %d, %v", count, err)
	}
	old, err := control.ListRetentionBackfill(ctx, "", 20)
	if err != nil || len(old) != 1 || old[0].ChatID != "old" {
		t.Fatalf("backfill candidates: %+v, %v", old, err)
	}
}
