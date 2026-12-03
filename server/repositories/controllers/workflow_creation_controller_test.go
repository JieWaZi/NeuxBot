package controllers

import (
	"context"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestWorkflowCreationDeleteRelationshipContract(t *testing.T) {
	db := newTestDB(t)
	controller := NewWorkflowCreationController(db)
	transactions := NewTransactionController(dbhelper.NewGormTransactionManager(db))
	ctx := context.Background()
	for _, creation := range []models.WorkflowCreationSession{{ID: "creation-a", DefinitionID: "workflow-a", ChatID: "chat-a"}, {ID: "creation-b", DefinitionID: "workflow-a", ChatID: "chat-b"}, {ID: "creation-c", DefinitionID: "workflow-b", ChatID: "chat-c"}} {
		if err := controller.CreateCreationSession(ctx, creation); err != nil {
			t.Fatal(err)
		}
	}
	err := transactions.Transaction(ctx, func(ctx context.Context) error {
		if err := controller.DeleteCreationSessionsByChatID(ctx, "chat-a"); err != nil {
			return err
		}
		return status_error.WorkflowStateConflict
	})
	if err == nil {
		t.Fatal("expected deletion rollback")
	}
	if _, err := controller.GetCreationSession(ctx, "creation-a"); err != nil {
		t.Fatalf("rollback removed relationship: %v", err)
	}
	if err := controller.DeleteCreationSessionsByChatID(ctx, "chat-a"); err != nil {
		t.Fatal(err)
	}
	creationSessions, err := controller.ListCreationSessions(ctx, "workflow-a")
	if err != nil || len(creationSessions) != 1 || creationSessions[0].ID != "creation-b" {
		t.Fatalf("scoped deletion: %+v %v", creationSessions, err)
	}
	if _, err := controller.GetCreationSession(ctx, "creation-c"); err != nil {
		t.Fatalf("another workflow was modified: %v", err)
	}
	if err := controller.DeleteCreationSessionsByChatID(ctx, "chat-a"); err != nil {
		t.Fatalf("repeated cleanup: %v", err)
	}
}

func TestWorkflowCreationHistorySkipsDamagedDefaults(t *testing.T) {
	db := newTestDB(t)
	controller := NewWorkflowCreationController(db)
	ctx := t.Context()
	defaults := models.WorkflowExecutionDefaults{RuntimeID: "codex", Model: "fixture"}
	for _, id := range []string{"healthy", "invalid-json", "invalid-configuration", "null-configuration"} {
		session := models.WorkflowCreationSession{ID: id, DefinitionID: "workflow", ChatID: "chat-" + id, Defaults: defaults}
		if err := controller.CreateCreationSession(ctx, session); err != nil {
			t.Fatal(err)
		}
	}
	for id, stored := range map[string]string{"invalid-json": "{", "invalid-configuration": `{"runtimeId":42}`, "null-configuration": "null"} {
		if err := db.Exec("UPDATE workflow_creation_sessions SET defaults = ? WHERE id = ?", stored, id).Error; err != nil {
			t.Fatal(err)
		}
	}
	sessions, err := controller.ListCreationSessions(ctx, "workflow")
	if err != nil || len(sessions) != 1 || sessions[0].ChatID != "chat-healthy" || sessions[0].Defaults.RuntimeID != defaults.RuntimeID || sessions[0].Defaults.Model != defaults.Model {
		t.Fatalf("history lost the healthy creation session: %+v / %v", sessions, err)
	}
}

func TestWorkflowCreationConfirmationFencesSupersededInput(t *testing.T) {
	controller := NewWorkflowCreationController(newTestDB(t))
	ctx := t.Context()
	reserved := models.WorkflowCreationSession{ID: "creation", DefinitionID: "workflow", ActiveExecutionID: "old-execution", RequestID: "old-request"}
	if err := controller.CreateCreationSession(ctx, reserved); err != nil {
		t.Fatal(err)
	}
	current := reserved
	current.ActiveExecutionID, current.RequestID, current.Content = "current-execution", "current-request", "current payload"
	if err := controller.UpdateCreationSession(ctx, current); err != nil {
		t.Fatal(err)
	}
	reserved.ChatID, reserved.AcceptedExecutionID = "chat", reserved.ActiveExecutionID
	if changed, err := controller.AcceptCreationSession(ctx, reserved, ""); changed || err != status_error.WorkflowStateConflict {
		t.Fatalf("superseded input could be confirmed: changed=%v err=%v", changed, err)
	}
	current.ChatID, current.AcceptedExecutionID, current.Content = "chat", current.ActiveExecutionID, ""
	if changed, err := controller.AcceptCreationSession(ctx, current, ""); !changed || err != nil {
		t.Fatalf("exact input was not confirmed: changed=%v err=%v", changed, err)
	}
	if changed, err := controller.AcceptCreationSession(ctx, current, ""); changed || err != nil {
		t.Fatalf("duplicate confirmation changed the relationship: changed=%v err=%v", changed, err)
	}
	saved, err := controller.GetCreationSession(ctx, current.ID)
	if err != nil || saved.ChatID != current.ChatID || saved.AcceptedExecutionID != current.AcceptedExecutionID || saved.Content != "current payload" {
		t.Fatalf("confirmation rewrote the input: %+v / %v", saved, err)
	}
}
