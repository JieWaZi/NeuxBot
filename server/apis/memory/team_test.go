package memory

import (
	"errors"
	"net/http/httptest"
	"path/filepath"
	"testing"

	"github.com/JieWaZi/NeuxBot/server/constants/status_error"
	"github.com/JieWaZi/NeuxBot/server/global"
	internalmemory "github.com/JieWaZi/NeuxBot/server/internal/memory"
	"github.com/JieWaZi/NeuxBot/server/repositories/controllers"
	"github.com/JieWaZi/NeuxBot/server/repositories/models"
	"github.com/gin-gonic/gin"
	"github.com/shrewx/ginx/pkg/conf"
	"github.com/shrewx/ginx/pkg/dbhelper"
)

func TestTeamMemoryUsesIndependentOwnerEvenWhenIDsMatch(t *testing.T) {
	database, err := dbhelper.NewDB(conf.DB{Type: conf.Sqlite, DBName: filepath.Join(t.TempDir(), "app.db"), Migrate: true})
	if err != nil {
		t.Fatal(err)
	}
	pool, err := database.DB.DB()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = pool.Close() })
	memories, err := internalmemory.NewService(internalmemory.ServiceConfig{DBPath: filepath.Join(t.TempDir(), "memory.db")})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(memories.Close)
	oldTeams, oldWakers, oldMemory := global.ChannelControllerManager, global.WakerControllerManager, global.MemoryService
	t.Cleanup(func() {
		global.ChannelControllerManager, global.WakerControllerManager, global.MemoryService = oldTeams, oldWakers, oldMemory
	})
	global.ChannelControllerManager = controllers.NewChannelController(database.DB)
	global.WakerControllerManager = controllers.NewWakerController(database.DB)
	global.MemoryService = memories

	const owner = "shared-id"
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("GET", "/", nil).WithContext(t.Context())
	if err := global.WakerControllerManager.Create(ctx, models.Waker{ID: owner, Name: "Partner"}); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{owner, "other-team"} {
		if err := global.ChannelControllerManager.Create(ctx, models.Channel{ID: id, Name: id, LeadWakerID: owner},
			[]models.ChannelMember{{ChannelID: id, WakerID: owner}}); err != nil {
			t.Fatal(err)
		}
	}
	body := MemoryMutationRequest{Content: "Save fixtures as plain text"}
	if _, err := (&CreateMemory{WakerID: owner, Body: body}).Output(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := (&CreateTeamMemory{TeamID: owner, Body: body}).Output(ctx); err != nil {
		t.Fatal(err)
	}
	list := func(id string) ListMemoriesResponse {
		t.Helper()
		value, err := (&ListTeamMemories{TeamID: id}).Output(ctx)
		if err != nil {
			t.Fatal(err)
		}
		return value.(ListMemoriesResponse)
	}
	page := list(owner)
	personal, err := (&ListMemories{WakerID: owner, PageNum: 1, PageSize: 1}).Output(ctx)
	if err != nil || page.TotalSize != 1 || personal.(ListMemoriesResponse).TotalSize != 1 || list("other-team").TotalSize != 0 {
		t.Fatalf("owners share records: team=%+v personal=%+v error=%v", page, personal, err)
	}
	memoryID := page.Resources[0].ID
	if personal.(ListMemoriesResponse).Resources[0].ID == memoryID {
		t.Fatal("deduplication crossed memory scopes")
	}
	if _, err := (&DeleteTeamMemory{TeamID: "other-team", MemoryID: memoryID}).Output(ctx); !errors.Is(err, status_error.MemoryNotFound) {
		t.Fatalf("another team could delete the entry: %v", err)
	}
	if _, err := (&UpdateTeamMemory{TeamID: owner, MemoryID: memoryID, Body: MemoryMutationRequest{Content: "Save fixtures as JSON"}}).Output(ctx); err != nil {
		t.Fatal(err)
	}
	core := true
	if _, err := (&SetTeamMemoryCore{TeamID: owner, MemoryID: memoryID, Body: SetMemoryCoreRequest{Core: &core}}).Output(ctx); err != nil {
		t.Fatal(err)
	}
	if err := memories.CleanupOrphanPartners(ctx, internalmemory.NewOwnerExistsResolver(global.WakerControllerManager, global.ChannelControllerManager)); err != nil {
		t.Fatal(err)
	}
	page = list(owner)
	if len(page.Resources) != 1 || !page.Resources[0].Core || page.Resources[0].Content != "Save fixtures as JSON" {
		t.Fatalf("team memory did not survive cleanup: %+v", page)
	}
}
