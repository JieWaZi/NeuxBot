package knowledge

import (
	"context"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"testing"
)

func TestChatLibrariesUseActualChatProjectInsteadOfRequestedProject(t *testing.T) {
	s, general := newServiceFixture(t)
	ctx := context.Background()
	s.config.Chats = selectedChat{chat: models.Chat{WakerID: "waker", ProjectID: ""}}
	values, err := s.ChatLibraries(ctx, "actual-chat", "ignored-waker")
	if err != nil {
		t.Fatal(err)
	}
	if len(values) != 1 || values[0].Ref.KnowledgeBaseID != general.ID || !values[0].DirectIngestSupported {
		t.Fatal(values)
	}
}

func TestChatLibrariesAcceptsWorkspaceProject(t *testing.T) {
	s, _ := newServiceFixture(t)
	ctx := context.Background()
	if err := s.config.Projects.Create(ctx, models.Project{ID: "foreign-project", Name: "Foreign"}); err != nil {
		t.Fatal(err)
	}
	s.config.Chats = selectedChat{chat: models.Chat{WakerID: "waker", ProjectID: "foreign-project"}}
	if values, err := s.ChatLibraries(ctx, "actual-chat", "ignored"); err != nil || len(values) != 1 {
		t.Fatalf("workspace project denied knowledge: %+v %v", values, err)
	}
}
