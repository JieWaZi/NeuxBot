package mainconversation

import (
	"context"
	"errors"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/internal/chatstorage"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
)

func TestDefaultWorkChangesOnlyForConfirmedCorruption(t *testing.T) {
	s, wakers, _, _, _ := newTestService(t)
	ctx := t.Context()
	const actor = "partner"
	if err := wakers.Create(ctx, models.Waker{ID: actor, Name: "Partner"}); err != nil {
		t.Fatal(err)
	}
	conv, err := s.Ensure(ctx, "waker", actor)
	if err != nil {
		t.Fatal(err)
	}
	first, err := s.ReserveConversationWork(ctx, conv, actor, DefaultWorkScope, false)
	if err != nil {
		t.Fatal(err)
	}
	for _, readErr := range []error{
		status_error.ChatNotFound, status_error.ChatLogError, status_error.DatabaseBusy,
		&chatstorage.LogReadError{Cause: status_error.ChatLogCorrupted},
		&chatstorage.LogReadError{ChatID: "another-chat", Cause: status_error.ChatLogCorrupted},
	} {
		work, _, err := s.ReserveUsableDefaultWork(ctx, conv, actor, false, func(context.Context, string) (models.Chat, error) {
			return models.Chat{}, readErr
		})
		want := readErr
		if errors.Is(readErr, status_error.ChatNotFound) {
			want = nil
		}
		if !errors.Is(err, want) || work != first {
			t.Fatalf("source change for %v: %+v %v", readErr, work, err)
		}
	}
	replacement, _, err := s.ReserveUsableDefaultWork(ctx, conv, actor, false, func(context.Context, string) (models.Chat, error) {
		return models.Chat{}, status_error.ChatLogCorrupted
	})
	if err != nil || replacement.WorkChatID == first.WorkChatID {
		t.Fatalf("confirmed corruption did not allocate a new source: %+v %v", replacement, err)
	}
	current, err := s.store.ReplaceDefaultWork(ctx, first)
	if err != nil || current != replacement {
		t.Fatalf("a stale retirement replaced the active source: %+v %v", current, err)
	}
}

func TestWorkSourceEntryAndDeletion(t *testing.T) {
	service, wakers, _, chats, _ := newTestService(t)
	ctx := context.Background()
	if err := wakers.Create(ctx, models.Waker{ID: "p", Name: "P"}); err != nil {
		t.Fatal(err)
	}
	w, err := service.ReserveWork(ctx, "waker", "p", "p", "managed")
	if err != nil {
		t.Fatal(err)
	}
	if err = service.ValidateWorkEntry(ctx, w.WorkChatID, false); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("ordinary send: %v", err)
	}
	if err = service.ValidateWorkEntry(ctx, "other", false); err != nil {
		t.Fatal(err)
	}
	if err = service.ValidateWorkEntry(ctx, "other", true); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("unknown tagged entry: %v", err)
	}
	receipt, _, err := service.PublishWithReceipt(ctx, w.WorkChatID, "execution", "call", "ready", "")
	if err != nil {
		t.Fatal(err)
	}
	if err := chats.Create(ctx, models.Chat{ID: w.WorkChatID, WakerID: "p", HiddenFromWakerHistory: true}); err != nil {
		t.Fatal(err)
	}
	if err := chats.Delete(ctx, w.WorkChatID); err != nil {
		t.Fatal(err)
	}
	if _, err := service.Source(ctx, "waker", "p", w.WorkChatID); err == nil {
		t.Fatal("deleted work still accessible")
	}
	kept, err := service.Message(ctx, w.ConversationID, receipt.ID)
	if err != nil || kept.Content != "ready" || kept.SourceChatID != w.WorkChatID {
		t.Fatalf("published history: %#v %v", kept, err)
	}
	next, err := service.ReserveWork(ctx, "waker", "p", "p", "managed")
	if err != nil || next.WorkChatID == w.WorkChatID {
		t.Fatalf("reopened deleted source: %#v %v", next, err)
	}
}

func TestTeamSourceLifetime(t *testing.T) {
	s, wakers, teams, _, _ := newTestService(t)
	ctx := context.Background()
	for _, id := range []string{"a", "b", "c"} {
		if err := wakers.Create(ctx, models.Waker{ID: id, Name: id}); err != nil {
			t.Fatal(err)
		}
	}
	members := []models.ChannelMember{{ChannelID: "t", WakerID: "a"}, {ChannelID: "t", WakerID: "b"}}
	if err := teams.Create(ctx, models.Channel{ID: "t", Name: "Team", LeadWakerID: "a"}, members); err != nil {
		t.Fatal(err)
	}
	w, err := s.ReserveWork(ctx, "team", "t", "a", "A")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.ReserveWork(ctx, "team", "t", "c", "A"); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("unexpected assignee: %v", err)
	}
	if err = teams.UpdateLead(ctx, "t", "b", 1); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Source(ctx, "team", "t", w.WorkChatID); err != nil {
		t.Fatal("retained historical source", err)
	}
	if _, err = s.ReserveWork(ctx, "team", "t", "a", "A"); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("old leader opened a new assignment: %v", err)
	}
	owned, err := teams.ListMainWorkChatIDs(ctx, "t")
	if err != nil || len(owned) != 1 || owned[0] != w.WorkChatID {
		t.Fatalf("team deletion ownership: %v %v", owned, err)
	}
	posted, _, err := s.PublishWithReceipt(ctx, w.WorkChatID, "e", "sent", "result", "")
	if err != nil {
		t.Fatal(err)
	}
	turn := w.Turn(models.MainConversation{ID: w.ConversationID, SubjectType: "team", SubjectID: "t"}, "e", "")
	rows, more, err := s.WorkMessages(ctx, turn, 0, 1)
	if err != nil || more || len(rows) != 1 || rows[0].ID != posted.ID {
		t.Fatalf("member public page: %#v %t %v", rows, more, err)
	}
	if err := teams.RemoveMember(ctx, "t", "a"); err != nil {
		t.Fatal(err)
	}
	if _, _, err := s.WorkMessages(ctx, turn, 0, 1); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("revoked team history: %v", err)
	}
	if _, _, err := s.Published(ctx, turn, "sent"); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("revoked member receipt: %v", err)
	}
	if _, err := s.Source(ctx, "team", "t", w.WorkChatID); err != nil {
		t.Fatal("user could not read historical source", err)
	}
	if _, _, err = s.PublishWithReceipt(ctx, w.WorkChatID, "exec", "call", "late", ""); !errors.Is(err, status_error.AgentOperationForbidden) {
		t.Fatalf("removed team member published: %v", err)
	}
	if err := teams.Delete(ctx, "t"); err != nil {
		t.Fatal(err)
	}
	if _, err = s.Source(ctx, "team", "t", w.WorkChatID); err == nil {
		t.Fatal("opened deleted team source")
	}
}
