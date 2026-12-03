package controllers

import (
	"context"
	"errors"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants"
	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/workinput"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func TestIndependentTeamTaskKeepsItsInitialWorkspaceProject(t *testing.T) {
	db := newTestDB(t)
	conversation := models.MainConversation{
		ID: "task", SubjectType: "team", SubjectID: "team", ScopeID: "task",
	}
	if err := db.Create(&conversation).Error; err != nil {
		t.Fatal(err)
	}
	for index, source := range []models.Chat{
		{ID: "work-first", WakerID: "member-one", ProjectID: "shared", ProjectName: "Website"},
		{ID: "work-followup", WakerID: "member-two", ProjectID: "other", ProjectName: "Research"},
	} {
		if err := db.Create(&source).Error; err != nil {
			t.Fatal(err)
		}
		if err := touchTeamConversation(db, models.MainConversationMessage{
			ConversationID: conversation.ID, SourceChatID: source.ID,
			Role: string(constants.MessageRoleUser), Content: source.ProjectName,
			CreatedAt: int64(index + 1),
		}); err != nil {
			t.Fatal(err)
		}
	}
	tasks, err := listTeamConversations(db, "team", 0, "", 10, nil)
	if err != nil || len(tasks) != 1 || tasks[0].ProjectID != "shared" ||
		tasks[0].ProjectName != "Website" || tasks[0].UpdatedAt != 2 {
		t.Fatalf("project or activity missing from team task projection: %+v %v", tasks, err)
	}
}

func TestPartnerHistoryClearsPublicInputsAndPreservesIndependentWork(t *testing.T) {
	ctx := t.Context()
	db := newTestDB(t)
	store := NewMainConversationController(db)
	conv, err := store.Ensure(ctx, "waker", "history-owner")
	if err != nil {
		t.Fatal(err)
	}
	work, err := store.ReserveWork(ctx, conv.ID, conv.SubjectID, models.MainConversationDefaultScope)
	if err != nil {
		t.Fatal(err)
	}
	independent, err := store.ReserveWork(ctx, conv.ID, conv.SubjectID, "ticket:independent")
	if err != nil {
		t.Fatal(err)
	}
	for _, row := range []any{
		&models.MainConversationMessage{ID: "existing", Sequence: 1, ConversationID: conv.ID, Role: "user", Content: "previous public input"},
		&models.MainConversationInput{PublicMessageID: "queued", ConversationID: conv.ID, WorkChatID: work.WorkChatID, PublicContent: "private default input", Input: workinput.Input{Content: "private default input"}, DefaultConversation: true, PrivateSource: true, Status: constants.MainConversationInputQueued, RequestHash: "stable"},
		&models.MainConversationInput{PublicMessageID: "independent", ConversationID: conv.ID, WorkChatID: independent.WorkChatID, PublicContent: "independent input", PrivateSource: true, Status: constants.MainConversationInputAccepted},
	} {
		if err := db.Create(row).Error; err != nil {
			t.Fatal(err)
		}
	}
	if err := store.GuardPartnerHistory(ctx, conv.ID); !errors.Is(err, status_error.ChatHasActiveExecution) {
		t.Fatalf("history allowed a queued input: %v", err)
	}
	if err := db.Model(&models.MainConversationInput{}).Where("public_message_id = ?", "queued").UpdateColumn("status", constants.MainConversationInputFailed).Error; err != nil {
		t.Fatal(err)
	}
	version, err := store.PartnerHistoryVersion(ctx, conv.ID)
	if err != nil || version != 1 {
		t.Fatalf("history version = %d, %v", version, err)
	}
	if err := store.transaction.Transaction(ctx, func(tx context.Context) error { return store.ClearPartnerHistory(tx, conv, version) }); err != nil {
		t.Fatal(err)
	}
	cleared, err := store.Get(ctx, conv.ID)
	if err != nil || cleared.HistoryGeneration != 1 {
		t.Fatalf("history generation = %+v, %v", cleared, err)
	}
	var row models.MainConversationMessage
	if err := db.Where("id = ?", "existing").First(&row).Error; err != nil || row.RemovedAt == 0 || row.Content != "" {
		t.Fatalf("public history = %+v, %v", row, err)
	}
	var inputs []models.MainConversationInput
	if err := db.Order("sequence").Find(&inputs).Error; err != nil || len(inputs) != 2 || !inputs[0].HistoryRemoved || inputs[0].Input.Content != "" || inputs[0].RequestHash != "stable" || inputs[1].HistoryRemoved || inputs[1].PublicContent != "independent input" {
		t.Fatalf("input history = %+v, %v", inputs, err)
	}
}
